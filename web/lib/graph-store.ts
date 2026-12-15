import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { FLOW_INPUT_KEY, FLOW_ENRICHMENT } from './flow-inventory-types';
import { buildFlowGraph, type FlowInput, type FlowKind } from './flow-topology';
import { buildInfraGraph, INFRA_CONTEXT_RELATIONS, type Row } from './infra-topology';
import type { TraceSource, TraceRead, TraceSpan, ServiceGraphCall, SourceRead } from './trace-source';
import { buildTraceGraph, type InfraNodeLike } from './trace-graph';
import { graphDiagnostic, inventorySourcesStale, writeGraphState, type GraphAttempt, type GraphClass } from './graph-state';
import { currentAccountId } from './account';
import { GraphReadBusy, GraphReadDeadline } from './graph-transaction';
import { redactInventorySecrets } from './inventory-redaction';
import { graphTransaction, inventoryAccounts, inventoryCounts, inventorySnapshot, inventoryAttempt, inventoryTypesForAccount, recordUnattempted, INFRA_TYPES, INFRA_PLACEMENT_ENRICHMENT, type InventoryRow } from './graph-inventory';
export { resolveInfraRef } from './trace-graph';

/** Structural (duck-typed) interface for a Prometheus/Mimir service-graph metrics source — matches
 *  trace-source.ts's `MetricsCallsSource` class without importing it directly, so tests can supply a
 *  plain stub. Contributes `calls` edges only (see graph_catalog.py's capability-driven design). */
interface MetricsCallsSourceLike {
  available(): Promise<boolean>;
  calls(windowMins: number, endMs?: number): Promise<SourceRead<ServiceGraphCall>>;
}

// ADR-010[legacy 043]: materialization runs off the request path in the gated instrumentation timer
// or manual runner, with shared graph admission reserving a pool slot for auth.
// Read/build per account with explicit budgets; only publication holds the class lock.
// EKS pods remain live-only. No worker job or cloud-side scheduling is introduced here.

// Metadata inputs are not inventory arrays. Cached flow labels are configuration facts, not live ownership proof.
// The saved flow class omits L7 display labels. Only their consumers should spend the inventory budget on them.
const TYPES = Object.keys(FLOW_INPUT_KEY).filter(type => type !== 'apigatewayv2_route' && type !== 'alb_listener_rule');
// Infra sources that only add DB endpoint nodes for trace binding, or optional placement
// (VPC endpoints, OpenSearch VPC domains, MSK brokers): their sweep never blocks publication.
const INFRA_ENRICHMENT: ReadonlySet<string> = new Set(['rds_cluster', 'rds_proxy', ...INFRA_PLACEMENT_ENRICHMENT]);
const FLOW_LOCK = 0x746f706f;   // 'topo' — flow rebuilds serialize on this key
const INFRA_LOCK = 0x696e6672;  // 'infr' — infra rebuilds use a DISTINCT key so the two can run concurrently
const TRACE_LOCK = 0x74726163;  // 'trac' — trace rebuilds use a DISTINCT key (class='trace' layer)
const NET_TYPES = ['vpc', 'subnet', 'security_group'];
// Trace-layer aggregation bounds — cap top-N nodes/edges; drops are logged (no silent truncation).
const TRACE_WINDOW_MINS = 60;
// Pinned to clickhouse_mcp's MAX_ROWS_CAP (1000): the adapter passes max_rows=cap and the shared
// ClickHouse tool hard-caps result rows at 1000, so a larger LIMIT would be a fiction the tool
// silently truncates. Widening the shared cap for a dormant layer isn't justified (M1).
const TRACE_SPAN_CAP = 1000;
const TRACE_NODE_CAP = 200;
const TRACE_EDGE_CAP = 500;

// Relationship label for a flow edge, derived from the endpoint node kinds (builder edges are untyped).
function relFor(sk: FlowKind | undefined, tk: FlowKind | undefined): string {
  if (sk === 'route53') return 'ROUTES_TO';
  if (sk === 'cloudfront') return tk === 'waf' ? 'PROTECTED_BY' : 'ORIGIN';
  if (sk === 'alb' || sk === 'nlb') return 'TARGETS';
  if (sk === 'tg') return 'TARGETS';
  // An ENI-owned load-balancer target continues into that load balancer.
  if (sk === 'target' && (tk === 'alb' || tk === 'nlb')) return 'TARGETS';
  return 'EDGE';
}

interface GNode { id: string; kind: string; label: string; meta?: Record<string, unknown> }
interface GEdge { source: string; target: string; rel: string; confidence: string; meta?: object }

/** Publication bound shared by every inventory class: past it nothing is published. */
export const GRAPH_LIMITS = { nodes: 4000, edges: 8000, bytes: 8 * 1024 * 1024 } as const;
const fitsLimits = (g: { nodes: unknown[]; edges: unknown[] }) => g.nodes.length <= GRAPH_LIMITS.nodes
  && g.edges.length <= GRAPH_LIMITS.edges && Buffer.byteLength(JSON.stringify(g)) <= GRAPH_LIMITS.bytes;
/** Optional infra families, dropped whole in this order when a graph would exceed the output bound,
 *  so context added on top of placement never pushes a graph that placement alone fits past it.
 *  The input side is bounded separately (graph-inventory-read MAX_SG_REFERENCE_BYTES). */
export const INFRA_OPTIONAL_FAMILIES = ['sg_allows', 'vpc_structure', 'placement_enrichment'] as const;
export function fitInfraGraph<N extends { id: string; kind: string }, E extends { source: string; target: string; rel: string }>(
  graph: { nodes: N[]; edges: E[] }): { nodes: N[]; edges: E[]; omitted: string[] } {
  let { nodes, edges } = graph;
  const omitted: string[] = [];
  const optionalKinds = new Set(INFRA_PLACEMENT_ENRICHMENT);
  for (const family of INFRA_OPTIONAL_FAMILIES) {
    if (fitsLimits({ nodes, edges })) break;
    const before = nodes.length + edges.length;
    if (family === 'sg_allows') edges = edges.filter(e => e.rel !== INFRA_CONTEXT_RELATIONS.sgAllows);
    else if (family === 'vpc_structure') edges = edges.filter(e => e.rel !== INFRA_CONTEXT_RELATIONS.vpc);
    else {
      const dropped = new Set(nodes.filter(n => optionalKinds.has(n.kind)).map(n => n.id));
      nodes = nodes.filter(n => !dropped.has(n.id));
      edges = edges.filter(e => !dropped.has(e.source) && !dropped.has(e.target));
    }
    // Only a family that actually had members is reported as omitted.
    if (nodes.length + edges.length < before) omitted.push(family);
  }
  return { nodes, edges, omitted };
}

export interface GraphRebuildResult {
  nodes: number; edges: number; published: number; retained: number; skipped: number;
  degraded: number; reasons: string[]; accountsTruncated?: boolean;
  failed?: number; failureCode?: string;
  selfInfraComplete?: boolean;
  selfInfraStatus?: typeof SELF_INFRA_STATES[number];
}
export const SELF_INFRA_STATES = ['complete', 'degraded', 'stale', 'retained', 'skipped', 'failed', 'unattempted'] as const;
export const GRAPH_REBUILD_REASONS: ReadonlySet<string> = new Set(['publication_busy', 'superseded', 'rebuild_busy', 'state_schema_missing',
  'account_limit', 'time_limit', 'skip_record_busy', 'skip_record_failed', 'snapshot_limit',
  'graph_limit', 'account_failed', 'rebuild_deadline', 'collection_ok', 'collection_empty', 'collection_partial',
  'collection_unavailable', 'collection_error', 'inventory_running']);

const emptyResult = (): GraphRebuildResult =>
  ({ nodes: 0, edges: 0, published: 0, retained: 0, skipped: 0, degraded: 0, reasons: [] });

const deferredReason = (error: unknown, busy: string) =>
  error instanceof GraphReadDeadline ? 'rebuild_deadline' : error instanceof GraphReadBusy ? busy : null;

// All classes share atomic state/row publication, bounded batches and nonwaiting locks.
async function writeGraph(pool: Pool, cls: GraphClass, lockKey: number, accountId: string,
  nodes: GNode[], edges: GEdge[], runId: string, attempt: GraphAttempt): Promise<GraphRebuildResult> {
  const publish = (value: GraphAttempt) => graphTransaction(pool, false, async client => {
    const locked = await client.query('SELECT pg_try_advisory_xact_lock($1) AS acquired', [lockKey]);
    if (!locked.rows[0]?.acquired) return { ...emptyResult(), skipped: 1, reasons: ['publication_busy'] };
    const retained = !value.publish && (await client.query(`SELECT
      EXISTS(SELECT 1 FROM topology_nodes WHERE account_id=$1 AND class=$2) OR
      EXISTS(SELECT 1 FROM topology_graph_state WHERE account_id=$1 AND class=$2 AND captured_at IS NOT NULL)
      AS retained`, [accountId, cls])).rows[0]?.retained === true;
    if (!await writeGraphState(client, accountId,
      { ...value, details: { ...value.details, retainedPrevious: retained } }, cls)) {
      console.warn('[graph] publication skipped', { class: cls, reason: 'superseded' });
      return { ...emptyResult(), skipped: 1, reasons: ['superseded'] };
    }
    if (!value.publish) return { ...emptyResult(), retained: retained ? 1 : 0, skipped: retained ? 0 : 1,
      reasons: cls === 'trace' ? [`collection_${value.status}`] : [] };
    await replaceGraph(client, cls, accountId, nodes, edges, runId);
    return { ...emptyResult(), nodes: nodes.length, edges: edges.length,
      published: 1, degraded: value.status === 'partial' ? 1 : 0 };
  });
  try { return await publish(attempt); }
  catch (error) {
    const deferred = deferredReason(error, 'publication_busy');
    if (deferred) return { ...emptyResult(), skipped: 1, reasons: [deferred] };
    // The failed transaction rolled back BOTH state and rows. Best-effort failure evidence
    // uses a fresh bounded transaction; a newer attempt still wins. Always propagate failure.
    await publish({ ...attempt, status: 'error', publish: false,
      details: { ...attempt.details, retainedPrevious: true, failureReason: 'publication_failed' } }).catch(() => {});
    throw error;
  }
}

/** Registry failure is attempt evidence, never permission to replace a trace generation. */
export function recordTraceSourceFailure(pool: Pool) {
  return writeGraph(pool, 'trace', TRACE_LOCK, 'self', [], [], randomUUID(), {
    status: 'error', attemptedAt: new Date(Date.now()).toISOString(), publish: false,
    details: { failureReason: 'source_read_failed',
      sources: [{ sourceId: 'trace:registry', status: 'error', reasons: ['registry_read_failed'] }] },
  });
}

/** Dependency was not usable; no telemetry query or observation count is invented. */
export async function recordTraceDependencySkip(pool: Pool) {
  try {
    const ready = await graphTransaction(pool, true, client =>
      client.query(`SELECT to_regclass('public.topology_graph_state') IS NOT NULL AS ready`));
    if (!ready.rows[0]?.ready) return { ...emptyResult(), skipped: 1, reasons: ['state_schema_missing'] };
  } catch (error) {
    const deferred = deferredReason(error, 'rebuild_busy');
    if (deferred) return { ...emptyResult(), skipped: 1, reasons: [deferred] };
    throw error;
  }
  return writeGraph(pool, 'trace', TRACE_LOCK, 'self', [], [], randomUUID(), {
    status: 'unavailable', attemptedAt: new Date(Date.now()).toISOString(), publish: false,
    details: { sources: [], sourceAttempted: false, failureReason: 'not_attempted' },
  });
}

// Duplicate calls for the same class skip; distinct class locks may progress independently.
const inventoryBusy = new WeakMap<Pool, Set<GraphClass>>();

async function replaceGraph(client: PoolClient, cls: GraphClass, account: string,
  nodes: GNode[], edges: GEdge[], runId: string) {
  // Batched writes keep the publication lock brief even at the bounded input limit.
  for (let offset = 0; offset < nodes.length; offset += 200) {
    await client.query(`INSERT INTO topology_nodes(account_id,id,kind,label,meta,run_id,class)
      SELECT $1,n.id,n.kind,n.label,coalesce(n.meta,'{}'::jsonb),$3,$2
      FROM jsonb_to_recordset($4::jsonb) AS n(id text,kind text,label text,meta jsonb)
      ON CONFLICT(account_id,id,class) DO UPDATE SET kind=EXCLUDED.kind,label=EXCLUDED.label,
        meta=EXCLUDED.meta,run_id=EXCLUDED.run_id,captured_at=now()`,
    [account, cls, runId, JSON.stringify(nodes.slice(offset, offset + 200).map(node =>
      ({ ...node, meta: redactInventorySecrets(node.meta) })))]);
  }
  // Trace and infra edges carry metadata (infra: SG-reference rule labels); flow keeps the
  // existing edge metadata. The column ships with topology_graph_state, which every rebuild checks.
  const withMeta = cls === 'trace' || cls === 'infra';
  for (let offset = 0; offset < edges.length; offset += 200) {
    await client.query(`INSERT INTO topology_edges(account_id,source,target,rel,confidence,run_id,class${withMeta ? ',meta' : ''})
      SELECT $1,e.source,e.target,e.rel,e.confidence,$3,$2${withMeta ? ",coalesce(e.meta,'{}'::jsonb)" : ''}
      FROM jsonb_to_recordset($4::jsonb) AS e(source text,target text,rel text,confidence text,meta jsonb)
      ON CONFLICT(account_id,source,target,rel,class) DO UPDATE SET confidence=EXCLUDED.confidence,
        run_id=EXCLUDED.run_id,captured_at=now()${withMeta ? ',meta=EXCLUDED.meta' : ''}`,
    [account, cls, runId, JSON.stringify(edges.slice(offset, offset + 200).map(edge =>
      ({ ...edge, meta: redactInventorySecrets(edge.meta) })))]);
  }
  await client.query('DELETE FROM topology_edges WHERE account_id=$1 AND class=$2 AND run_id<>$3', [account, cls, runId]);
  await client.query('DELETE FROM topology_nodes WHERE account_id=$1 AND class=$2 AND run_id<>$3', [account, cls, runId]);
}

async function rebuildInventory(pool: Pool, cls: GraphClass, lock: number, runId: string,
  types: string[], build: (rows: InventoryRow[], account: string, withheld: string[]) => { nodes: GNode[]; edges: GEdge[]; omitted?: string[] },
  enrichment: ReadonlySet<string> = new Set()): Promise<GraphRebuildResult> {
  const totals = emptyResult();
  if (cls === 'infra') { totals.selfInfraComplete = false; totals.selfInfraStatus = 'unattempted'; }
  const reason = (value: string) => { if (!totals.reasons.includes(value)) totals.reasons.push(value); };
  const active = inventoryBusy.get(pool) ?? new Set<GraphClass>();
  if (active.has(cls)) return { ...totals, skipped: 1, reasons: ['rebuild_busy'] };
  active.add(cls); inventoryBusy.set(pool, active);
  const runStartedAt = new Date(Date.now()).toISOString();
  const deadline = performance.now() + 30_000;
  let failed = 0, firstFailure: unknown;
  let counts: Awaited<ReturnType<typeof inventoryCounts>> | undefined;
  try {
    let accounts;
    try { accounts = await inventoryAccounts(pool, cls, types); }
    catch (error) {
      const deferred = deferredReason(error, 'rebuild_busy');
      if (deferred) return { ...totals, skipped: 1, reasons: [deferred] };
      await writeGraph(pool, cls, lock, 'self', [], [], runId, { attemptedAt: runStartedAt, status: 'error', publish: false,
        details: { sources: [], retainedPrevious: true, failureReason: 'source_read_failed' } }).catch(() => {});
      throw error;
    }
    if (!accounts) return { ...totals, skipped: 1, reasons: ['state_schema_missing'] };
    if (accounts.truncated) { totals.skipped++; totals.accountsTruncated = true; reason('account_limit'); }
    const selected = accounts.accounts;
    for (const [index, account] of selected.entries()) {
      // Reserve a bounded transaction for skip evidence instead of silently abandoning the tail.
      if (performance.now() >= deadline - 4_000) {
        totals.skipped += selected.length - index; reason('time_limit');
        try {
          if (!await recordUnattempted(pool, cls, lock, selected.slice(index), runStartedAt)) reason('skip_record_busy');
        } catch { reason('skip_record_failed'); }
        break;
      }
      const attemptedAt = new Date(Date.now()).toISOString();
      let attempt: GraphAttempt | undefined, publishing = false;
      try {
        const accountTypes = inventoryTypesForAccount(types, account);
        const snapshot = await inventorySnapshot(pool, cls, account, accountTypes,
          counts ??= await inventoryCounts(pool, types), [...enrichment]);
        const { withheldTypes, ...evaluated } = inventoryAttempt(snapshot, accountTypes, cls, account, attemptedAt, enrichment);
        attempt = evaluated;
        if (snapshot.truncated) reason('snapshot_limit');
        // A producer that is still writing withholds publication only until it finalizes; the
        // timer uses this reason to retry once after the run instead of waiting a full interval.
        const sources = Array.isArray(attempt.details.sources) ? attempt.details.sources as { producerStatus?: unknown }[] : [];
        if (!attempt.publish && sources.some(source => source?.producerStatus === 'running')) {
          reason('inventory_running');
        }
        // Withheld enrichment rows (stale/failed/partial ledgers) never feed ownership claims.
        const inputRows = withheldTypes.length
          ? snapshot.rows.filter(row => !withheldTypes.includes(row.resource_type)) : snapshot.rows;
        const built = attempt.publish ? build(inputRows, account, withheldTypes) : { nodes: [], edges: [] };
        const graph = { nodes: built.nodes, edges: built.edges };
        if (built.omitted?.length) {
          // Operator evidence only: the published placement graph is unchanged by this omission.
          attempt.details = { ...attempt.details, optionalOmitted: built.omitted };
          console.warn('[graph] optional families omitted to fit the publication bound', { class: cls, omitted: built.omitted });
        }
        if (!fitsLimits(graph)) {
          attempt.publish = false; attempt.status = 'partial';
          attempt.details = { ...attempt.details, retainedPrevious: true, graphTruncated: true };
          reason('graph_limit');
        }
        publishing = true;
        const outcome = await writeGraph(pool, cls, lock, account, graph.nodes, graph.edges, runId, attempt);
        if (cls === 'infra' && account === 'self') {
          totals.selfInfraStatus = outcome.retained ? 'retained' : outcome.skipped ? 'skipped'
            : outcome.degraded ? 'degraded' : inventorySourcesStale(attempt.details.sources) ? 'stale' : 'complete';
          totals.selfInfraComplete = outcome.published === 1 && totals.selfInfraStatus === 'complete';
        }
        for (const key of ['nodes', 'edges', 'published', 'retained', 'skipped', 'degraded'] as const) totals[key] += outcome[key];
        outcome.reasons.forEach(reason);
      } catch (error) {
        const deferred = deferredReason(error, 'rebuild_busy');
        if (cls === 'infra' && account === 'self') totals.selfInfraStatus = deferred ? 'skipped' : 'failed';
        if (deferred) {
          totals.skipped++; reason(deferred);
          await new Promise<void>(resolve => setImmediate(resolve)); continue;
        }
        if (!publishing) await writeGraph(pool, cls, lock, account, [], [], runId, { attemptedAt, status: 'error', publish: false,
          details: { sources: attempt?.details.sources ?? [], retainedPrevious: true,
            failureReason: attempt ? 'publication_failed' : 'source_read_failed' } }).catch(() => {});
        if (!failed) firstFailure = error;
        failed++; reason('account_failed');
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    // Keep successful account outcomes and only the first allow-listed diagnostic.
    // Entry points report failure; flow/infra progress and the trace dependency remain explicit.
    return failed ? { ...totals, failed, failureCode: JSON.parse(graphDiagnostic(cls, firstFailure)).code } : totals;
  } finally {
    active.delete(cls);
    if (!active.size) inventoryBusy.delete(pool);
  }
}

export async function rebuildGraph(pool: Pool, runId: string = randomUUID()) {
  return rebuildInventory(pool, 'flow', FLOW_LOCK, runId, TYPES, (rows, _account, withheld) => {
    // Withheld enrichment rows are absent, and the resolver also refuses inferences they guard.
    const input: FlowInput = { ownershipRead: { configurationOnly: true,
      ...(withheld.length ? { ownerIncomplete: withheld } : {}) } };
    for (const row of rows) {
      const key = FLOW_INPUT_KEY[row.resource_type as keyof typeof FLOW_INPUT_KEY];
      if (key) (input[key] ??= []).push({ ...(row.data as object ?? {}), resource_id: row.resource_id,
        region: row.region, captured_at: row.captured_at });
    }
    const graph = buildFlowGraph(input);
    const kinds = new Map(graph.nodes.map(node => [node.id, node.kind]));
    // L7 display labels remain live-only; persisted edges keep the existing traversal contract.
    return { nodes: graph.nodes, edges: graph.edges.map(edge => ({ source: edge.source, target: edge.target,
      rel: relFor(kinds.get(edge.source), kinds.get(edge.target)), confidence: edge.confidence })) };
  }, FLOW_ENRICHMENT);
}

export async function rebuildInfraGraph(pool: Pool, runId: string = randomUUID()) {
  return rebuildInventory(pool, 'infra', INFRA_LOCK, runId, INFRA_TYPES, (rows, account) => {
    const graph = buildInfraGraph({
      resources: rows.filter(row => !NET_TYPES.includes(row.resource_type)),
      vpcs: rows.filter(row => row.resource_type === 'vpc'),
      subnets: rows.filter(row => row.resource_type === 'subnet'),
      securityGroups: rows.filter(row => row.resource_type === 'security_group'),
    }, account);
    // Fit the published shape itself (with confidence), so the publication check below sees the same bytes.
    const fitted = fitInfraGraph({ nodes: graph.nodes, edges: graph.edges.map(edge => ({ source: edge.source,
      target: edge.target, rel: edge.rel, confidence: 'observed', ...(edge.meta ? { meta: edge.meta } : {}) })) });
    return { nodes: fitted.nodes, edges: fitted.edges, omitted: fitted.omitted };
  }, INFRA_ENRICHMENT);
}

// Trace collection and materialization share one explicit evidence window.
export async function rebuildTraceGraph(
  pool: Pool,
  sources: TraceSource[],
  runId: string = randomUUID(),
  metricsSources: MetricsCallsSourceLike[] = [],
  infraQualification?: 'degraded' | 'stale',
): Promise<GraphRebuildResult> {
  let schema;
  try {
    schema = await graphTransaction(pool, true, client =>
      client.query(`SELECT to_regclass('public.topology_graph_state') IS NOT NULL AS ready`));
  } catch (error) {
    const deferred = deferredReason(error, 'rebuild_busy');
    if (deferred) return { ...emptyResult(), skipped: 1, reasons: [deferred] };
    throw error;
  }
  if (schema.rows[0]?.ready !== true) return { ...emptyResult(), skipped: 1, reasons: ['state_schema_missing'] };
  const endMs = Date.now();
  const startMs = endMs - TRACE_WINDOW_MINS * 60_000;
  const failed = <T>(sourceId: string): SourceRead<T> => ({
    sourceId, items: [], status: 'error', reasons: ['source_failed'],
    windowStartMs: startMs, windowEndMs: endMs,
  });
  // Adapter status, not a separate readiness probe, distinguishes absent config from a failed read.
  const spanReads = await Promise.all(sources.map(async (source, i): Promise<TraceRead> => {
    try { return await source.recentSpans(TRACE_WINDOW_MINS, TRACE_SPAN_CAP, endMs); }
    catch { return failed<TraceSpan>(`trace:${i}`); }
  }));
  const metricReads = await Promise.all(metricsSources.map(async (source, i) => {
    try { return await source.calls(TRACE_WINDOW_MINS, endMs); }
    catch { return failed<ServiceGraphCall>(`metrics:${i}`); }
  }));
  const reads = [...spanReads, ...metricReads];
  const sourceDetails = reads.map((read) => ({
    sourceId: read.sourceId, status: read.status, reasons: read.reasons,
    itemCount: read.items.length, windowStartMs: read.windowStartMs, windowEndMs: read.windowEndMs,
  }));
  const hasFailure = reads.some((read) => read.status === 'error' || read.status === 'unavailable');
  const cannotSweep = reads.some((read) => read.canSweep === false);
  const partial = reads.some((read) => read.status === 'partial') || (cannotSweep && !hasFailure);
  const spans = spanReads.flatMap((read) => read.items.map((span) => ({ ...span, sourceId: span.sourceId ?? read.sourceId })));
  // Aggregate trace sources return span-pair edges beside their node rows; same sourceId stamping.
  const calls = [...spanReads.map((read) => ({ ...read, items: read.calls ?? [] })), ...metricReads]
    .flatMap((read) => read.items.map((call) => ({
      ...call,
      clientIdentity: { ...call.clientIdentity, sourceId: call.clientIdentity?.sourceId ?? read.sourceId },
      serverIdentity: { ...call.serverIdentity, sourceId: call.serverIdentity?.sourceId ?? read.sourceId },
    })));
  // Unproven empty/lost-data reads retain the prior generation. Valid nonempty
  // bounded reads continue through the existing atomic partial-snapshot publisher.
  if (!reads.length || hasFailure || cannotSweep || (partial && !spans.length && !calls.length)) {
    const status = reads.some((read) => read.status === 'error') ? 'error'
      : partial ? 'partial' : 'unavailable';
    return writeGraph(pool, 'trace', TRACE_LOCK, 'self', [], [], runId, {
      status, attemptedAt: new Date(endMs).toISOString(), publish: false,
      details: { sources: sourceDetails, retainedPrevious: true, windowStartMs: startMs, windowEndMs: endMs,
        ...(infraQualification ? { infraUnavailable: true } : {}) },
    });
  }
  if (infraQualification && !spans.length && !calls.length) {
    return writeGraph(pool, 'trace', TRACE_LOCK, 'self', [], [], runId, {
      status: 'partial', attemptedAt: new Date(endMs).toISOString(), publish: false,
      details: { sources: sourceDetails, infraUnavailable: true, windowStartMs: startMs, windowEndMs: endMs },
    });
  }
  let infraNodes: InfraNodeLike[] = [];
  let infraUnavailable = !!infraQualification;
  if (!infraQualification) try {
    const result = await graphTransaction(pool, true, client => client.query(
      `SELECT id, kind, meta FROM topology_nodes WHERE account_id = 'self' AND class = 'infra'`));
    infraNodes = result.rows as InfraNodeLike[];
  } catch (error) {
    const deferred = deferredReason(error, 'rebuild_busy');
    if (deferred) return { ...emptyResult(), skipped: 1, reasons: [deferred] };
    infraUnavailable = true;
  }
  const graph = buildTraceGraph(spans, calls, infraNodes, currentAccountId());
  // Node selection follows edge volume: the heaviest edges claim both endpoints first, so a kept
  // dependency (db/queue/workload) always keeps its caller and many low-volume dependencies cannot
  // evict the services that use them. Remaining capacity goes to the remaining nodes by volume.
  const weight = (edge: { meta: { spanCount: number; metricCount: number } }) => edge.meta.spanCount + edge.meta.metricCount;
  const volume = (meta: Record<string, unknown>) => Number(meta.spanCount ?? 0) + Number(meta.metricCount ?? 0);
  const byWeight = [...graph.edges].sort((a, b) => weight(b) - weight(a));
  const kept = new Set<string>();
  for (const edge of byWeight) {
    const need = Number(!kept.has(edge.source)) + Number(!kept.has(edge.target));
    if (need && kept.size + need <= TRACE_NODE_CAP) { kept.add(edge.source); kept.add(edge.target); }
  }
  for (const node of [...graph.nodes].sort((a, b) => volume(b.meta) - volume(a.meta))) {
    if (kept.size >= TRACE_NODE_CAP) break;
    kept.add(node.id);
  }
  const nodes = graph.nodes.filter((node) => kept.has(node.id));
  const edges = byWeight.filter((edge) => kept.has(edge.source) && kept.has(edge.target)).slice(0, TRACE_EDGE_CAP);
  const nodeDrops = graph.nodes.length - nodes.length;
  const edgeDrops = graph.edges.length - edges.length;
  const incomplete = partial || infraUnavailable || nodeDrops > 0 || edgeDrops > 0
    || graph.orphanSpans > 0 || graph.invalidSpans > 0 || graph.unresolvedMessaging > 0;
  const status = incomplete ? 'partial' : nodes.length ? 'ok' : 'empty';
  return writeGraph(pool, 'trace', TRACE_LOCK, 'self', nodes, edges, runId, {
    status, attemptedAt: new Date(endMs).toISOString(), publish: true,
    details: {
      sources: sourceDetails, retainedPrevious: false, windowStartMs: startMs, windowEndMs: endMs,
      nodeDrops, edgeDrops, orphanSpans: graph.orphanSpans, invalidSpans: graph.invalidSpans,
      unresolvedMessaging: graph.unresolvedMessaging,
      infraUnavailable,
    },
  });
}
