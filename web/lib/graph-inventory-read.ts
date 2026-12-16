import type { Pool, PoolClient } from 'pg';
import { graphTransaction } from './graph-transaction';
import { inventoryStaleAfterMs, type GraphAttempt, type GraphClass } from './graph-state';
import type { Row } from './infra-topology';
import { HOST_ONLY_TREND_TYPES } from './trend-utils';
import { redactInventorySecrets } from './inventory-redaction';

/** Same SDK host-only scope used by the existing inventory producer/trend contract. */
export const inventoryTypesForAccount = (types: string[], account: string) =>
  account === 'self' ? types : types.filter(type => !HOST_ONLY_TREND_TYPES.has(type));

// These fields/types are the placement inputs consumed by buildInfraGraph and produced by
// sync_lambda. The placement-enrichment types sit outside the base list so the service-topology
// publisher's flow-class inventory read does not gain them as required sources.
export const INFRA_BASE_TYPES = ['vpc', 'subnet', 'security_group', 'ec2', 'lambda', 'rds',
  'alb', 'nlb', 'target_group', 'elasticache', 'route_table', 'nat_gateway', 'neptune_cluster',
  'rds_cluster', 'rds_proxy'];
/** Optional infra placement sources: a failed, stale or partial sweep withholds only that type. */
export const INFRA_PLACEMENT_ENRICHMENT = ['vpc_endpoint', 'opensearch', 'msk'];
export const INFRA_TYPES = [...INFRA_BASE_TYPES, ...INFRA_PLACEMENT_ENRICHMENT];
// endpoint/reader_endpoint/custom_endpoints are the dialable DB hosts trace spans bind to.
const INFRA_FIELDS = ['vpc_id', 'subnet_id', 'subnet_ids', 'vpc_subnet_ids', 'subnets',
  'availability_zones', 'security_groups', 'security_group_ids', 'vpc_security_group_ids',
  'vpc_security_groups', 'endpoint_address', 'endpoint', 'reader_endpoint', 'custom_endpoints',
  'group_name', 'title', 'name', 'tags'];
// Infra-only inputs, each reduced in SQL to the identifiers buildInfraGraph reads: SG rules keep
// only group references (no CIDRs or descriptions), OpenSearch/MSK keep only VPC, subnet and SG ids.
const INFRA_ONLY_FIELDS = ['owner_id', 'ip_permissions', 'ip_permissions_egress', 'vpc_options', 'provisioned'];
/** Per-field bound on a group's reduced SG-reference rules. A larger set is projected as JSON null
 *  (references unknown) so one group's optional context never withholds the core security_group
 *  source under the per-row and aggregate input budgets. */
export const MAX_SG_REFERENCE_BYTES = 8192;
// Flow joins and safe display fields consumed by buildFlowGraph; unused provider blobs
// must not exhaust the transfer budget or override authoritative identity columns.
const FLOW_FIELDS = [...INFRA_FIELDS, 'name', 'arn', 'dns_name', 'domain_name', 'aliases', 'origins', 'web_acl_id',
  'target_group_name', 'target_type', 'target_health_descriptions', 'load_balancer_arns',
  'vpc_id', 'scheme', 'private_zone', 'alias_target', 'records', 'type', 'last_status',
  'task_group', 'cluster_arn', 'attachments', 'origin_refs', 'api_id', 'integration_uri',
  'connection_type', 'tags', 'status', 'enabled', 'protocol', 'port', 'subnet_ids', 'security_groups',
  'load_balancer_arn', 'conditions', 'actions', 'is_default', 'target', 'route_key',
  // ENI ownership inputs (eni-owner.ts) and the RDS placement it disambiguates by.
  'interface_type', 'description', 'requester_id', 'requester_managed', 'attached_instance_id',
  'private_ip_address', 'private_ip_addresses', 'availability_zone', 'db_cluster_identifier'];
export type InventoryRow = Row & { resource_type: string; captured_at?: unknown; account_id: string };
type Run = Record<string, any>;
export const INVENTORY_ROW_CAP = 8192;
const ROW_BYTES = 64 * 1024;
const SNAPSHOT_BYTES = 8 * 1024 * 1024;

export async function inventoryAccounts(pool: Pool, cls: GraphClass, types: string[]) {
  return graphTransaction(pool, true, async client => {
    const schema = await client.query("SELECT to_regclass('public.topology_graph_state') IS NOT NULL AS ready");
    if (!schema.rows[0]?.ready) return null;
    // Bounded keys only; all accounts beyond the sentinel retain their prior publication.
    const result = await client.query(`SELECT accounts.account_id FROM (
      SELECT 'self'::text AS account_id
      UNION SELECT account_id FROM topology_nodes WHERE class=$1
      UNION SELECT account_id FROM topology_graph_state WHERE class=$1
      UNION SELECT account_id FROM inventory_resources WHERE resource_type=ANY($2)
      UNION SELECT account_id FROM inventory_sync_runs WHERE resource_type=ANY($2)
      UNION SELECT a.account_id FROM accounts a WHERE a.enabled AND NOT a.is_host
        AND a.account_id <> 'self' AND (a.all_regions OR EXISTS (
          SELECT 1 FROM account_regions ar WHERE ar.account_id=a.account_id AND ar.enabled))
    ) accounts LEFT JOIN topology_graph_state s ON s.account_id=accounts.account_id AND s.class=$1
    ORDER BY CASE WHEN $1='infra' AND accounts.account_id='self' THEN 0 ELSE 1 END,
      CASE WHEN s.details->>'sourceAttempted'='false' THEN
      CASE WHEN jsonb_typeof(s.details->'lastSourceAttemptedAtMs')='number'
        THEN (s.details->>'lastSourceAttemptedAtMs')::numeric END
      ELSE extract(epoch FROM s.attempted_at)*1000 END NULLS FIRST,
      (accounts.account_id='self') DESC, accounts.account_id LIMIT 101`, [cls, types]);
    return { accounts: result.rows.slice(0, 100).map(row => row.account_id as string),
      truncated: result.rows.length > 100 };
  });
}

/** One fleet reconciliation per class/pass. A changed ledger invalidates its proof. */
export async function inventoryCounts(pool: Pool, types: string[], verifyGeneration?: (client: PoolClient) => Promise<void>) {
  return graphTransaction(pool, true, async client => {
    await verifyGeneration?.(client);
    return inventoryCountsFromClient(client, types);
  });
}

async function inventoryCountsFromClient(client: PoolClient, types: string[]) {
  const runs = await client.query(`SELECT resource_type, xmin::text AS version
    FROM inventory_sync_runs WHERE account_id='self' AND status='succeeded' AND resource_type=ANY($1)`, [types]);
  const countTypes = runs.rows.map(run => run.resource_type);
  const counts = countTypes.length ? await client.query(`SELECT resource_type, count(*)::int AS count
    FROM inventory_resources WHERE resource_type=ANY($1) GROUP BY resource_type`, [countTypes]) : { rows: [] };
  const byType = new Map(counts.rows.map(row => [row.resource_type, row.count]));
  return new Map<string, { version: string; count: number }>(runs.rows.map(run =>
    [run.resource_type, { version: run.version, count: byType.get(run.resource_type) ?? 0 }]));
}

export async function inventorySnapshot(pool: Pool, cls: GraphClass, account: string, types: string[],
  proof?: Awaited<ReturnType<typeof inventoryCounts>>, enrichment: readonly string[] = [],
  verifyGeneration?: (client: PoolClient) => Promise<void>) {
  types = [...new Set(types)];
  const counts = proof ?? await inventoryCounts(pool, types, verifyGeneration);
  return graphTransaction(pool, true, async client => {
    await verifyGeneration?.(client);
    return inventorySnapshotFromClient(client, cls, account, types, counts, enrichment);
  });
}

async function inventorySnapshotFromClient(client: PoolClient, cls: GraphClass, account: string, types: string[],
  counts: Awaited<ReturnType<typeof inventoryCounts>>, enrichment: readonly string[] = []) {
  // Both classes use the already-supported flow envelope; bytes/time still bound the read.
  const rowCap = INVENTORY_ROW_CAP;

  const runs = await client.query(`SELECT account_id, resource_type, status, started_at,
    finished_at, last_success_at, row_count, unknown_attribute_count, xmin::text AS version
    FROM inventory_sync_runs WHERE account_id='self' AND resource_type=ANY($1)`, [types]);
  // sync() writes these per-account counts only for observed/probed participants after
  // pruning. The self-keyed job ledger alone cannot prove a member's empty result.
  const participation = await client.query(`
    SELECT DISTINCT ON (s.resource_type) s.resource_type,s.resource_count,s.captured_at
    FROM inventory_snapshots s WHERE s.account_id=$1 AND s.resource_type=ANY($2)
      AND ($1='self' OR EXISTS (SELECT 1 FROM accounts a WHERE a.account_id=$1 AND a.enabled
        AND (a.all_regions OR EXISTS (SELECT 1 FROM account_regions ar
          WHERE ar.account_id=a.account_id AND ar.enabled))))
    ORDER BY s.resource_type,s.captured_at DESC`, [account, types]);
  // Both classes project their consumed fields before SQL byte guards prevent oversized
  // provider payloads from reaching Node. Identity columns remain authoritative.
  // Enrichment types ($7) sort after core types so the shared row/byte caps cut them first.
  // Preserve core and ownership evidence before spending the remaining budget on route labels.
  const order = `CASE WHEN NOT (resource_type = ANY($7)) THEN 0
    WHEN resource_type = 'alb_listener_rule' THEN 3 WHEN resource_type = 'apigatewayv2_route' THEN 2
    ELSE 1 END, resource_type, region, resource_id`;
  const result = await client.query(`WITH bounded AS MATERIALIZED (
    SELECT account_id, resource_type, resource_id, region, captured_at,
      (SELECT coalesce(jsonb_object_agg(key,
        CASE WHEN key IN ('origins','actions') AND jsonb_typeof(value)='array' THEN
          (SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(item)='object' THEN
            CASE WHEN key='origins' THEN item - 'CustomHeaders' - 'custom_headers' - 'customHeaders'
              - 'OriginCustomHeaders' - 'origin_custom_headers'
            ELSE item #- '{AuthenticateOidcConfig,ClientSecret}' #- '{authenticate_oidc_config,client_secret}' END
            ELSE item END ORDER BY ordinal), '[]'::jsonb)
           FROM jsonb_array_elements(value) WITH ORDINALITY AS parts(item,ordinal))
        WHEN key='target_health_descriptions' AND jsonb_typeof(value)='array' THEN
          (SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(item)='object' THEN
            jsonb_strip_nulls(jsonb_build_object(
              'Target',jsonb_build_object('Id',item#>'{Target,Id}','Port',item#>'{Target,Port}'),
              'TargetHealth',jsonb_build_object('State',item#>'{TargetHealth,State}')))
            ELSE item END ORDER BY ordinal), '[]'::jsonb)
           FROM jsonb_array_elements(value) WITH ORDINALITY AS targets(item,ordinal))
        WHEN key IN ('ip_permissions','ip_permissions_egress') THEN CASE WHEN jsonb_typeof(value)='array' THEN
          (SELECT CASE WHEN octet_length(reduced::text) <= ${MAX_SG_REFERENCE_BYTES} THEN reduced ELSE 'null'::jsonb END FROM
          (SELECT coalesce(jsonb_agg(jsonb_build_object('IpProtocol',item->'IpProtocol','FromPort',item->'FromPort',
              'ToPort',item->'ToPort','UserIdGroupPairs',(SELECT coalesce(jsonb_agg(jsonb_build_object(
                'GroupId',pair->'GroupId','UserId',pair->'UserId') ORDER BY pn), '[]'::jsonb)
                FROM jsonb_array_elements(item->'UserIdGroupPairs') WITH ORDINALITY AS pairs(pair,pn)
                WHERE jsonb_typeof(pair)='object')) ORDER BY ordinal), '[]'::jsonb)
           FROM jsonb_array_elements(value) WITH ORDINALITY AS rules(item,ordinal)
           WHERE CASE WHEN jsonb_typeof(item->'UserIdGroupPairs')='array'
             THEN jsonb_array_length(item->'UserIdGroupPairs') > 0 ELSE false END) AS bounded(reduced))
          ELSE '[]'::jsonb END
        WHEN key='vpc_options' THEN CASE WHEN jsonb_typeof(value)='object' THEN jsonb_strip_nulls(jsonb_build_object(
          'VPCId',value->'VPCId','SubnetIds',value->'SubnetIds','SecurityGroupIds',value->'SecurityGroupIds'))
          ELSE 'null'::jsonb END
        WHEN key='provisioned' THEN CASE WHEN jsonb_typeof(value)='object' THEN jsonb_build_object('BrokerNodeGroupInfo',
          jsonb_strip_nulls(jsonb_build_object('ClientSubnets',value#>'{BrokerNodeGroupInfo,ClientSubnets}',
            'SecurityGroups',value#>'{BrokerNodeGroupInfo,SecurityGroups}')))
          ELSE 'null'::jsonb END
        ELSE value END), '{}'::jsonb)
       FROM jsonb_each(data) WHERE key=ANY($3)) AS data
    FROM inventory_resources WHERE account_id=$1 AND resource_type=ANY($2)
    ORDER BY ${order} LIMIT $4
  ), sized AS MATERIALIZED (
    SELECT *, octet_length(data::text)+octet_length(resource_id)+octet_length(region) AS bytes FROM bounded
  ), budgeted AS (
    SELECT *, sum(CASE WHEN bytes <= $5 THEN bytes ELSE 0 END)
      OVER (ORDER BY ${order}) AS total_bytes FROM sized
  ) SELECT account_id, resource_type,
    CASE WHEN bytes <= $5 AND total_bytes <= $6 THEN resource_id ELSE '' END AS resource_id,
    CASE WHEN bytes <= $5 AND total_bytes <= $6 THEN region ELSE '' END AS region, captured_at,
    CASE WHEN bytes <= $5 AND total_bytes <= $6 THEN data ELSE NULL END AS data,
    bytes > $5 OR total_bytes > $6 AS oversized
    FROM budgeted ORDER BY ${order}`,
  [account, types, cls === 'infra' ? [...INFRA_FIELDS, ...INFRA_ONLY_FIELDS] : FLOW_FIELDS, rowCap + 1, ROW_BYTES, SNAPSHOT_BYTES,
    [...enrichment]]);
  const rows = result.rows.map(row => ({ ...row, data: redactInventorySecrets(row.data) })) as InventoryRow[];
  const truncated = rows.length > rowCap || rows.some(row => row.oversized);
  let truncatedTypes: string[] = [];
  if (truncated) {
    // Diagnose omitted payload by type in the SAME snapshot; this never authorizes a sweep.
    const totals = await client.query(`SELECT resource_type, count(*)::int AS account_count
      FROM inventory_resources WHERE account_id=$1 AND resource_type=ANY($2) GROUP BY resource_type`, [account, types]);
    const valid = totals.rows.every(row => Number.isSafeInteger(row.account_count) && row.account_count >= 0);
    const counts = new Map(totals.rows.map(row => [row.resource_type, row.account_count]));
    const returned = rows.slice(0, rowCap).filter(row => !row.oversized);
    truncatedTypes = types.filter(type => !valid || (counts.get(type) ?? 0) > returned.filter(row => row.resource_type === type).length);
  }
  // sync_lambda marks the ledger running before changing rows, then finalizes it.
  // Only the identical ledger version can reuse this pass's reconciled count.
  // A matching aggregate still does not prove an unobserved member participated.
  const aggregateCounts = new Map<string, number>();
  for (const run of runs.rows) {
    const count = counts.get(run.resource_type);
    if (count && typeof run.version === 'string' && count.version === run.version)
      aggregateCounts.set(run.resource_type, count.count);
  }
  return { rows, types, runs: runs.rows as Run[],
    aggregateCounts, participation: participation.rows as Run[], truncated, truncatedTypes };
}

const stamp = (value: unknown): number | null => {
  const ms = typeof value === 'string' || value instanceof Date ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

interface InventorySource {
  sourceId: string;
  status: string;
  capturedAtMs: number | null;
  attemptedAtMs: number | null;
  lastSuccessAtMs: number | null;
  finishedAtMs: number | null;
  reasons: string[];
}
/** Enrichment sources only add ownership/endpoint detail to a graph built from its core sources.
 *  They never enter `details.sources`, so they cannot change the publication status, its
 *  freshness or any reader's reason vocabulary. A usable enrichment source must have a fully
 *  confirmed, fresh, untruncated ledger; anything else is withheld whole (`withheldTypes`) so a
 *  partial owner list never feeds an inference. Their evaluation is kept in the unprojected
 *  `details.enrichmentSources` for operators. */
export function inventoryAttempt(snapshot: Awaited<ReturnType<typeof inventorySnapshot>>, types: string[],
  cls: GraphClass, account: string, attemptedAt: string,
  enrichment: ReadonlySet<string> = new Set()): GraphAttempt & { withheldTypes: string[]; details: { sources: InventorySource[]; enrichmentSources?: InventorySource[] } } {
  const { rows, runs, aggregateCounts, participation, truncated } = snapshot;
  const withheldTypes: string[] = [];
  // Every source this class can collect in this account contributes a coverage result.
  const required = [...new Set([...snapshot.types, ...types])];
  const limitedTypes = new Set(snapshot.truncatedTypes ?? (truncated ? required : []));
  // Enrichment rows sort last, so a cap that cut only enrichment rows leaves core input whole.
  const coreTruncated = truncated && (limitedTypes.size === 0 || [...limitedTypes].some(type => !enrichment.has(type)));
  let safe = required.length > 0 && !coreTruncated;
  const staleAfterMs = inventoryStaleAfterMs();
  const evaluated = required.map(type => {
    const items = rows.filter(row => row.resource_type === type);
    const run = runs.find(row => row.resource_type === type && row.account_id === 'self');
    const point = participation.find(row => row.resource_type === type);
    const pointAt = stamp(point?.captured_at), started = stamp(run?.started_at), finished = stamp(run?.finished_at);
    const participated = run?.status === 'succeeded' && pointAt !== null
      && started !== null && finished !== null && started <= pointAt && pointAt <= finished
      && finished <= Date.now() && finished === stamp(run?.last_success_at)
      && Number.isSafeInteger(point?.resource_count) && point!.resource_count >= 0;
    const unknownScope = !participated;
    const captures = items.map(row => stamp(row.captured_at));
    const capturedAtMs = captures.length && captures.every(value => value !== null)
      ? Math.min(...captures as number[]) : null;
    const lastSuccessAtMs = stamp(run?.last_success_at);
    const producerStatus = ['succeeded', 'failed', 'partial', 'running'].includes(run?.status) ? run!.status : 'unknown';
    const validCount = Number.isSafeInteger(run?.row_count) && run!.row_count >= 0;
    const countConfirmed = validCount && aggregateCounts.get(type) === run!.row_count
      && participated && point!.resource_count === items.length;
    const confirmedEmpty = !unknownScope && countConfirmed;
    const unknownAttributes = !Number.isSafeInteger(run?.unknown_attribute_count) || run!.unknown_attribute_count !== 0;
    // Unknown attributes permit nonempty partial evidence, never affirmative empty proof.
    const blockers = !run ? ['missing_ledger'] : producerStatus === 'failed' ? ['source_failed']
      : producerStatus !== 'succeeded' ? ['incomplete_collection'] : unknownScope ? ['unknown_account_coverage']
      : items.length > 0 && !countConfirmed ? ['count_not_confirmed']
      : !items.length && (!confirmedEmpty || unknownAttributes) ? ['empty_not_confirmed']
      : !lastSuccessAtMs || (items.length > 0 && capturedAtMs === null) ? ['unknown_capture'] : [];
    const reasons = [...blockers, ...(run && unknownAttributes ? ['unknown_attributes'] : []),
      ...(limitedTypes.has(type) ? ['payload_truncated'] : [])];
    const status = producerStatus === 'failed' ? 'error'
      : producerStatus === 'running' || producerStatus === 'partial' ? 'partial'
      : producerStatus === 'unknown' || !lastSuccessAtMs || unknownScope ? 'unavailable'
      : reasons.length ? 'partial' : items.length ? 'ok' : 'empty';
    const source = { sourceId: `inventory:${type}`, scope: 'account',
      status, producerStatus, reasons, itemCount: limitedTypes.has(type) ? null : items.length, capturedAtMs, lastSuccessAtMs,
      attemptedAtMs: stamp(run?.started_at), finishedAtMs: stamp(run?.finished_at) };
    if (enrichment.has(type)) {
      const fresh = lastSuccessAtMs !== null && Date.now() - lastSuccessAtMs <= staleAfterMs;
      if (reasons.length || !fresh) withheldTypes.push(type);
      return { enrichment: true as const, type, source: { ...source, ...(fresh ? {} : { stale: true }) } };
    }
    if (blockers.length) safe = false;
    return { enrichment: false as const, type, source, items: items.length };
  });
  const sources = evaluated.filter(e => !e.enrichment).map(e => e.source);
  const enrichmentSources = evaluated.filter(e => e.enrichment).map(e => e.source);
  const coreRows = evaluated.reduce((n, e) => n + (e.enrichment ? 0 : e.items), 0);
  const status = sources.some(s => s.status === 'error') ? 'error'
    : !sources.length || sources.some(s => s.status === 'unavailable') ? 'unavailable'
    : coreTruncated || sources.some(s => s.status === 'partial') ? 'partial' : coreRows ? 'ok' : 'empty';
  return { status, attemptedAt, publish: safe, withheldTypes,
    details: { sources, ...(coreTruncated ? { inputTruncated: true } : {}),
      ...(enrichmentSources.length ? { enrichmentSources } : {}) } };
}
