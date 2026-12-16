// Pure namespaced service-graph builder for the K8s map (React-free, deterministic: sorted by id).
// Nodes: dns · gateway (Ingress / LoadBalancer Service) · service · datastore. Pods/Nodes are detail-only (serviceDetail).
// Never-misattribute rules (carried over from the former 4-column K8s map builder):
//  - Service→Pod comes ONLY from core Endpoints addresses: the targetRef pod identity (preferred) or a
//    same-namespace IP that resolves to exactly ONE non-hostNetwork Running/Pending pod. hostNetwork pods
//    carry the node IP, so an IP never identifies one of them; Succeeded/Failed pods never claim an IP, and a
//    pod of unknown phase blocks the IP instead of claiming it.
//  - READY addresses are the Service's backends (detail pod list, `podCount`). NotReady addresses still belong
//    to the Service: workload ownership (datastore and trace attribution) uses ready + notReady, so a Service
//    whose pods all fail readiness keeps its edges during an outage.
//  - Workloads are keyed by namespace + owner-kind identity (`PodRow.workloadKey` / `WorkloadRef.key`,
//    `<Kind>/<name>`, eks-incluster.ts podWorkloadKey), never by display name alone: a Deployment, a
//    StatefulSet and an ownerless pod sharing a name never merge. Rows without a key (older fixtures) join
//    only other keyless rows of the same display name.
//  - Service→datastore comes from DB refs on the linked pods' workloads, and from a type ExternalName Service
//    whose externalName is itself a managed datastore host; refs on workloads not behind any Service are
//    disclosed in `notes`, never attached elsewhere.
//  - A workload behind several Services attributes datastore and trace edges to ALL of them, except that a
//    headless Service (clusterIP None) next to exactly ONE non-headless Service yields to that one.
//  - Secret refs are names shown in the detail panel; they never create nodes or edges.
//  - Trace calls (k8s-trace-overlay.ts, already workload-level) attach only when each workload maps to
//    exactly ONE Service under the rule above (and a datastore host matches at most one node); anything else
//    is skipped and counted in `notes`, never guessed, and creates no node.
//  - A failed in-cluster kind (`failedKinds`) is never read as "empty": notes name the failed read instead of
//    blaming workloads, and `podCount` is null (unknown) when endpoints or pods could not be read.
// Datastore node ids (opaque to the layout and canvas):
//   resolved    ds:<type>:<account>:<region>:<resourceId>   type = inventory type (rds, rds_cluster, rds_proxy,
//               opensearch, elasticache, elasticache_replication_group); account = 'self' or 12 digits;
//               region = AWS region, '-' when the row has none. One node per inventory resource: the same
//               identifier in another region or account is a different node.
//   unresolved  ds:<kind>:<host>   kind = DbKind (rds, elasticache, opensearch, msk); host = lower-cased FQDN.
//               MSK broker hosts `b-<n>[-public].<cluster-host>` share ONE node keyed by the cluster host.
// The forms never collide: a host contains no ':', so an unresolved id has exactly three ':'-separated parts
// and a resolved id at least five. Every field of a node derives from its id plus sorted sets, so merging
// refs is independent of input order.
import type { ServiceRow, EndpointRow, IngressRow } from './eks-incluster';
import { nodePodKeys, nodeReadyText, type PodRow, type NodeRow } from './eks-resources';
import type { DbRef, SecretRef, WorkloadRef } from './eks-db-refs';
import type { DbResource } from './db-ref-resolve';
import type { TraceOverlay } from './k8s-trace-overlay';
import { extractManagedDbHosts, type DbKind } from './db-endpoint';
import { matchDnsToGateways, type DnsRecord } from './k8s-dns';

export type Evidence = 'trace' | 'config' | 'routing';
export type GKind = 'dns' | 'gateway' | 'service' | 'datastore';
export interface GNode {
  id: string; kind: GKind; label: string; namespace: string | null; sub?: string;
  status?: 'ok' | 'warn' | 'bad' | 'neutral'; meta: Record<string, unknown>;
}
export interface GEdge { id: string; source: string; target: string; evidence: Evidence[]; metric?: { rps?: number; errorRate?: number } }
export interface ServiceGraph {
  namespaces: { name: string; serviceIds: string[]; system: boolean }[];
  nodes: GNode[]; edges: GEdge[]; notes: string[];
}

export interface GraphInput {
  services: ServiceRow[]; endpoints: EndpointRow[]; pods: PodRow[]; nodes: NodeRow[]; ingresses: IngressRow[];
  dbRefs: (DbRef & { resource: DbResource | null })[]; secretRefs: SecretRef[];
  trace: TraceOverlay | null; dns: DnsRecord[];
  /** In-cluster kinds whose read failed (their lists above are empty, not known-empty). */
  failedKinds?: readonly string[];
}
export interface ServiceDetail {
  pods: PodRow[]; nodes: (NodeRow & { readyText: string })[];
  callers: GNode[]; callees: GNode[]; datastores: GNode[]; secretRefs: string[];
}

export const SYSTEM_NAMESPACES: ReadonlySet<string> = new Set(['kube-system', 'kube-public', 'kube-node-lease']);

// Strongest evidence first (trace-observed > config-inferred > routing-configured).
const EVIDENCE_ORDER: Evidence[] = ['trace', 'config', 'routing'];
/** Most CNAME/alias hops followed from a gateway back to a user-facing DNS name. */
const DNS_CHAIN_MAX_DEPTH = 4;
const svcId = (ns: string, name: string) => `svc:${ns}/${name}`;
/** Workload join key: namespace + owner-kind identity; keyless rows fall back to `?/<display name>`. */
const wlKey = (ns: string, w: Pick<WorkloadRef, 'name' | 'key'>) => `${ns}/${w.key ?? `?/${w.name}`}`;
const podWlKey = (p: PodRow): string | null =>
  p.workloadKey ? `${p.namespace}/${p.workloadKey}` : p.workload ? `${p.namespace}/?/${p.workload}` : null;
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const bareHost = (h: string) => h.trim().toLowerCase().replace(/\.+$/, '');
// Pod phases (PodRow.status = status.phase) that may hold an Endpoints IP; terminal pods never do.
const IP_CLAIMING_PHASES: ReadonlySet<string> = new Set(['Running', 'Pending']);
const TERMINAL_PHASES: ReadonlySet<string> = new Set(['Succeeded', 'Failed']);

/** Unresolved datastore id + label. MSK brokers of one cluster share the cluster host. */
function unresolvedDatastore(kind: DbKind, host: string): { id: string; label: string } {
  const h = host.toLowerCase();
  const label = kind === 'msk' ? h.replace(/^b-\d+(?:-public)?\./, '') : h;
  return { id: `ds:${kind}:${label}`, label };
}

interface Membership {
  /** svc id → pods behind its READY addresses (sorted by pod name): the backends. */
  ready: Map<string, PodRow[]>;
  /** svc id → pods behind its ready + notReady addresses (sorted by pod name): workload ownership. */
  members: Map<string, PodRow[]>;
  /** svc ids whose Endpoints object the control plane truncated (over 1000 addresses). */
  truncated: Set<string>;
}

function serviceMembership(input: GraphInput): Membership {
  const byName = new Map<string, PodRow>();
  const byIp = new Map<string, PodRow[]>();
  for (const p of input.pods) {
    byName.set(`${p.namespace}/${p.name}`, p);
    if (TERMINAL_PHASES.has(p.status)) continue; // a finished pod's status.podIP is history, not ownership
    for (const ip of new Set([p.podIP, ...(p.podIPs ?? [])])) {
      if (!ip) continue;
      const k = `${p.namespace}|${ip}`;
      byIp.set(k, [...(byIp.get(k) ?? []), p]);
    }
  }
  const resolve = (ns: string, targets: readonly { ip: string; pod?: string }[], into: Map<string, PodRow>) => {
    for (const t of targets) {
      if (t.pod) {
        const p = byName.get(`${ns}/${t.pod}`);
        if (p) into.set(p.name, p);
        continue;
      }
      const cands = byIp.get(`${ns}|${t.ip}`) ?? [];
      // Exactly one candidate, of a phase that can hold the IP; an unknown phase blocks instead of claiming.
      if (cands.length === 1 && !cands[0].hostNetwork && IP_CLAIMING_PHASES.has(cands[0].status)) into.set(cands[0].name, cands[0]);
    }
  };
  const sorted = (m: Map<string, PodRow>) => [...m.values()].sort((a, b) => cmp(a.name, b.name));
  const out: Membership = { ready: new Map(), members: new Map(), truncated: new Set() };
  const services = new Set(input.services.map((s) => svcId(s.namespace, s.name)));
  for (const ep of input.endpoints) {
    const id = svcId(ep.namespace, ep.name);
    if (!services.has(id)) continue;
    if (ep.truncated) out.truncated.add(id);
    const ready = new Map<string, PodRow>();
    resolve(ep.namespace, ep.targets, ready);
    const members = new Map(ready);
    resolve(ep.namespace, ep.notReady ?? [], members);
    if (ready.size) out.ready.set(id, sorted(ready));
    if (members.size) out.members.set(id, sorted(members));
  }
  return out;
}

/** Distinct workload keys of `pods` → display names (sorted by key). */
function workloadsOf(pods: PodRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of pods) {
    const k = podWlKey(p);
    if (k && p.workload) out.set(k, p.workload);
  }
  return new Map([...out.entries()].sort(([a], [b]) => cmp(a, b)));
}

function datastoreId(ref: DbRef & { resource: DbResource | null }): { id: string; resolved: boolean; label: string } {
  const r = ref.resource;
  if (r?.id) return { id: `ds:${r.type}:${r.accountId || '-'}:${r.region || '-'}:${r.id}`, resolved: true, label: r.id };
  return { ...unresolvedDatastore(ref.kind, ref.host), resolved: false };
}

export function buildServiceGraph(input: GraphInput): ServiceGraph {
  const nodes = new Map<string, GNode>();
  const edges = new Map<string, GEdge>();
  const addEdge = (source: string, target: string, ev: Evidence) => {
    const id = `${source}->${target}`;
    const e = edges.get(id);
    if (!e) edges.set(id, { id, source, target, evidence: [ev] });
    else if (!e.evidence.includes(ev)) e.evidence = EVIDENCE_ORDER.filter((x) => x === ev || e.evidence.includes(x));
  };
  const failed = new Set(input.failedKinds ?? []);
  // Workload ownership needs both endpoints and pods; either failing makes it unknown, not empty.
  const ownershipFailed = ['endpoints', 'pods'].filter((k) => failed.has(k));

  const membership = serviceMembership(input);
  const headless = new Set(input.services.filter((s) => s.clusterIP === 'None').map((s) => svcId(s.namespace, s.name)));
  const svcByWorkload = new Map<string, string[]>(); // ns/workload key → fronting svc ids
  for (const s of input.services) {
    const id = svcId(s.namespace, s.name);
    const pods = membership.ready.get(id) ?? [];
    const members = membership.members.get(id) ?? [];
    const workloads = workloadsOf(members);
    for (const k of workloads.keys()) svcByWorkload.set(k, [...(svcByWorkload.get(k) ?? []), id]);
    const target = s.type === 'ExternalName' ? s.externalName ?? '' : s.clusterIP;
    nodes.set(id, {
      id, kind: 'service', label: s.name, namespace: s.namespace, sub: target ? `${s.type} · ${target}` : s.type,
      status: 'neutral',
      meta: {
        ...s, podCount: ownershipFailed.length ? null : pods.length, notReadyCount: members.length - pods.length,
        workloads: [...new Set(workloads.values())].sort(cmp),
        ...(membership.truncated.has(id) ? { endpointsTruncated: true } : {}),
      },
    });
  }
  /** The Services a workload's datastore/trace edges attach to: a headless Service yields to exactly ONE
   *  non-headless Service fronting the same workload; otherwise every fronting Service. */
  const attributed = (fronts: string[]): string[] => {
    if (fronts.length < 2) return fronts;
    const regular = fronts.filter((id) => !headless.has(id));
    return regular.length === 1 ? regular : fronts;
  };

  let missingBackends = 0;
  for (const ing of input.ingresses) {
    const id = `gw:${ing.namespace}/${ing.name}`;
    const missing = new Set<string>();
    for (const b of ing.backends) {
      const target = svcId(ing.namespace, b.service);
      if (nodes.get(target)?.kind === 'service') addEdge(id, target, 'routing');
      else missing.add(b.service);
    }
    // A failed services read is disclosed by the caller; only a complete read proves a backend is missing.
    const absent = failed.has('services') ? [] : [...missing].sort(cmp);
    missingBackends += absent.length;
    nodes.set(id, {
      id, kind: 'gateway', label: ing.name, namespace: ing.namespace,
      sub: ing.lbHostname || ing.className || undefined, status: 'neutral',
      meta: { ...ing, ...(absent.length ? { missingBackends: absent } : {}) },
    });
  }

  // LoadBalancer Services with a provisioned hostname are gateways too. Ids: Ingress gateways are
  // `gw:<ns>/<name>`, LB Services `gw:lb:<ns>/<svcName>` (the extra `lb:` segment keeps them collision-free).
  const gatewayHosts: { id: string; host: string }[] = [];
  for (const ing of input.ingresses) if (ing.lbHostname) gatewayHosts.push({ id: `gw:${ing.namespace}/${ing.name}`, host: ing.lbHostname });
  for (const s of input.services) {
    if (s.type !== 'LoadBalancer' || !s.lbHostname) continue;
    const id = `gw:lb:${s.namespace}/${s.name}`;
    nodes.set(id, {
      id, kind: 'gateway', label: s.name, namespace: s.namespace, sub: s.lbHostname, status: 'neutral',
      meta: { name: s.name, namespace: s.namespace, lbHostname: s.lbHostname, source: 'service' },
    });
    addEdge(id, svcId(s.namespace, s.name), 'routing');
    gatewayHosts.push({ id, host: s.lbHostname });
  }
  // DNS → gateway by exact host equality only; records matching nothing create no nodes. Then CNAME/alias
  // chains: a record whose target is the NAME of an already-linked record links to it (dns → dns), exact
  // equality again, at most DNS_CHAIN_MAX_DEPTH hops, each name added once (cycles stop on their own).
  const addDns = (name: string) => {
    const id = `dns:${name}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind: 'dns', label: name, namespace: null, status: 'neutral', meta: { name } });
    return id;
  };
  let frontier = new Set<string>();
  for (const { record, gatewayHost } of matchDnsToGateways(input.dns ?? [], gatewayHosts.map((g) => g.host))) {
    const dnsName = bareHost(record.name);
    const dnsId = addDns(dnsName);
    frontier.add(dnsName);
    for (const g of gatewayHosts) {
      if (bareHost(g.host) === bareHost(gatewayHost)) addEdge(dnsId, g.id, 'routing');
    }
  }
  const linked = new Set(frontier);
  for (let depth = 1; depth < DNS_CHAIN_MAX_DEPTH && frontier.size > 0; depth++) {
    const next = new Set<string>();
    for (const record of input.dns ?? []) {
      const name = bareHost(record.name);
      const target = bareHost(record.target);
      if (!frontier.has(target) || name === target) continue;
      addEdge(addDns(name), `dns:${target}`, 'routing');
      if (!linked.has(name)) { linked.add(name); next.add(name); }
    }
    frontier = next;
  }

  /** Adds `host` to an existing datastore node (sorted, order-free) or creates the unresolved node. */
  const upsertUnresolved = (kind: DbKind, host: string): string => {
    const { id, label } = unresolvedDatastore(kind, host);
    const existing = nodes.get(id);
    if (existing) {
      const hosts = existing.meta.hosts as string[];
      if (!hosts.includes(host)) existing.meta.hosts = [...hosts, host].sort(cmp);
      if (cmp(kind, existing.meta.kind as string) < 0) existing.meta.kind = kind;
    } else {
      nodes.set(id, {
        id, kind: 'datastore', namespace: null, status: 'neutral', label, sub: kind,
        meta: { unresolved: true, kind, hosts: [host] },
      });
    }
    return id;
  };
  const datastoresWithHost = (host: string) =>
    [...nodes.values()].filter((n) => n.kind === 'datastore' && (n.meta.hosts as string[]).includes(host));

  let unlinkedRefs = 0;
  for (const ref of input.dbRefs) {
    const fronts = svcByWorkload.get(wlKey(ref.workload.namespace, ref.workload));
    if (!fronts) { unlinkedRefs++; continue; }
    const host = ref.host.toLowerCase();
    const { id, resolved, label } = datastoreId(ref);
    if (!resolved) upsertUnresolved(ref.kind, host);
    else {
      const existing = nodes.get(id);
      if (existing) {
        const hosts = existing.meta.hosts as string[];
        if (!hosts.includes(host)) existing.meta.hosts = [...hosts, host].sort(cmp);
        // `kind` is the only field not fixed by the id: keep the smallest so input order never matters.
        if (cmp(ref.kind, existing.meta.kind as string) < 0) existing.meta.kind = ref.kind;
      } else {
        const r = ref.resource!;
        nodes.set(id, {
          id, kind: 'datastore', namespace: null, status: 'neutral', label,
          sub: r.region ? `${r.type} · ${r.region}` : r.type,
          meta: { unresolved: false, kind: ref.kind, type: r.type, resourceId: r.id, region: r.region, accountId: r.accountId, hosts: [host] },
        });
      }
    }
    for (const s of attributed(fronts)) addEdge(s, id, 'config');
  }

  // ExternalName Services aliasing a managed datastore host: Service → that datastore (config evidence).
  // The host joins a node that already carries it (e.g. resolved from a workload ref) only when exactly one does.
  for (const s of input.services) {
    if (s.type !== 'ExternalName' || !s.externalName) continue;
    const host = s.externalName;
    const managed = extractManagedDbHosts(host);
    if (managed.length !== 1 || managed[0].host !== host) continue;
    const matches = datastoresWithHost(host);
    if (matches.length > 1) continue;
    const id = matches.length === 1 ? matches[0].id : upsertUnresolved(managed[0].kind, host);
    addEdge(svcId(s.namespace, s.name), id, 'config');
  }

  let unmappedTrace = input.trace?.available ? (input.trace.skipped ?? 0) : 0;
  const traceOmitted = input.trace?.available ? input.trace.omitted : 0;
  if (input.trace?.available) {
    const soleService = (w: WorkloadRef) => {
      const fronts = svcByWorkload.get(wlKey(w.namespace, w));
      const a = fronts ? attributed(fronts) : [];
      return a.length === 1 ? a[0] : null;
    };
    for (const c of input.trace.workloadCalls) {
      const source = soleService(c.fromWorkload);
      let target: string | null = null;
      let create: { kind: DbKind; host: string } | null = null; // a trace-only datastore: added only once the call is mapped
      if ('workload' in c.to) target = soleService(c.to.workload);
      else {
        const host = c.to.datastoreHost.toLowerCase();
        const matches = datastoresWithHost(host);
        const managed = extractManagedDbHosts(host);
        if (matches.length === 1) target = matches[0].id;
        else if (matches.length === 0 && managed.length === 1 && managed[0].host === host) {
          target = unresolvedDatastore(managed[0].kind, host).id;
          create = { kind: managed[0].kind, host };
        }
      }
      if (!source || !target) { unmappedTrace++; continue; }
      if (create) upsertUnresolved(create.kind, create.host);
      if (source !== target) addEdge(source, target, 'trace');
    }
  }

  const nsMap = new Map<string, string[]>();
  for (const n of nodes.values()) {
    if (n.namespace === null) continue;
    if (!nsMap.has(n.namespace)) nsMap.set(n.namespace, []);
    if (n.kind === 'service') nsMap.get(n.namespace)!.push(n.id);
  }
  const namespaces = [...nsMap.entries()].sort(([a], [b]) => cmp(a, b))
    .map(([name, ids]) => ({ name, serviceIds: ids.sort(cmp), system: SYSTEM_NAMESPACES.has(name) }));

  const notes: string[] = [];
  const failedRead = ownershipFailed.join(' and ');
  if (unlinkedRefs) {
    notes.push(ownershipFailed.length
      ? `${unlinkedRefs} datastore reference(s) are not shown: the Kubernetes ${failedRead} read failed, so the Services in front of their workloads are unknown.`
      : `${unlinkedRefs} datastore reference(s) from workloads not behind a Service are not shown.`);
  }
  if (unmappedTrace) {
    notes.push(ownershipFailed.length
      ? `${unmappedTrace} trace-observed call(s) are not shown: the Kubernetes ${failedRead} read failed, so their Services are unknown.`
      : `${unmappedTrace} trace-observed call(s) could not be mapped to exactly one Service or datastore and are not shown.`);
  }
  if (traceOmitted) notes.push(`The trace snapshot was only partially read (${traceOmitted} record(s) not inspected); trace-observed calls are not shown.`);
  if (missingBackends) notes.push(`${missingBackends} Ingress backend(s) name a Service that does not exist in its namespace; those routes are not shown.`);
  if (membership.truncated.size) {
    notes.push(`${membership.truncated.size} Service(s) have more than 1000 endpoints and Kubernetes truncated their Endpoints; their pod counts and workload links may be incomplete.`);
  }

  return { namespaces, nodes: [...nodes.values()].sort(byId), edges: [...edges.values()].sort(byId), notes };
}

/**
 * Namespace view filter, applied to the INPUT before `buildServiceGraph` so a hidden namespace
 * vanishes entirely: its Services, Ingresses, Endpoints, Pods, DB/Secret refs are dropped, and a
 * trace call with either end in a hidden namespace is dropped too (an edge to a hidden node is
 * never drawn, and never counted as "unmapped" in `notes`). Nodes and DNS are cluster-scoped and kept.
 */
export function filterGraphInputByNamespace(input: GraphInput, visible: (namespace: string) => boolean): GraphInput {
  const trace = input.trace?.available
    ? { ...input.trace, workloadCalls: input.trace.workloadCalls.filter((c) =>
      visible(c.fromWorkload.namespace) && (!('workload' in c.to) || visible(c.to.workload.namespace))) }
    : input.trace;
  return {
    ...input,
    services: input.services.filter((s) => visible(s.namespace)),
    endpoints: input.endpoints.filter((e) => visible(e.namespace)),
    pods: input.pods.filter((p) => visible(p.namespace)),
    ingresses: input.ingresses.filter((i) => visible(i.namespace)),
    dbRefs: input.dbRefs.filter((r) => visible(r.workload.namespace)),
    secretRefs: input.secretRefs.filter((r) => visible(r.workload.namespace)),
    trace,
  };
}

const EMPTY_DETAIL = (): ServiceDetail => ({ pods: [], nodes: [], callers: [], callees: [], datastores: [], secretRefs: [] });

export function serviceDetail(graph: ServiceGraph, input: GraphInput, serviceId: string): ServiceDetail {
  const svc = graph.nodes.find((n) => n.id === serviceId);
  if (!svc || svc.kind !== 'service' || svc.namespace === null) return EMPTY_DETAIL();
  const ns = svc.namespace;
  const byNodeId = new Map(graph.nodes.map((n) => [n.id, n]));

  const membership = serviceMembership(input);
  const pods = membership.ready.get(serviceId) ?? [];
  const placed = new Set(pods.map((p) => p.node).filter(Boolean));
  // nodePodKeys: by name, plus instance id for EC2-view (aws-api) rows named by private DNS.
  const nodes = input.nodes.filter((n) => nodePodKeys(n).some((k) => placed.has(k))).sort((a, b) => cmp(a.name, b.name))
    .map((n) => ({ ...n, readyText: nodeReadyText(n) }));

  const callers: GNode[] = []; const callees: GNode[] = []; const datastores: GNode[] = [];
  for (const e of graph.edges) {
    if (e.target === serviceId) { const n = byNodeId.get(e.source); if (n) callers.push(n); }
    if (e.source === serviceId) {
      const n = byNodeId.get(e.target);
      if (n) (n.kind === 'datastore' ? datastores : callees).push(n);
    }
  }

  const workloads = new Set(workloadsOf(membership.members.get(serviceId) ?? []).keys());
  const secretRefs = [...new Set(input.secretRefs
    .filter((r) => r.workload.namespace === ns && workloads.has(wlKey(ns, r.workload))).map((r) => r.secret))].sort(cmp);

  return { pods, nodes, callers: callers.sort(byId), callees: callees.sort(byId), datastores: datastores.sort(byId), secretRefs };
}
