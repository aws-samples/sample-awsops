// ADR-010[legacy 043] Step 2 — single source for the RESOURCE-RELATIONSHIP (infra) graph ontology.
// Pure TS (no I/O), mirroring how flow-topology.ts is the single source for the traffic-flow graph.
// Emits resource -> vpc/subnet/sg placement edges from synced inventory. The materializer
// (graph-store.rebuildInfraGraph) and any future consumer reuse this — no rule duplication.
import { infraNodeId } from './graph-identity';

export type Row = Record<string, unknown>;
export interface InfraNode { id: string; kind: string; label: string; meta?: Record<string, unknown> }
export interface InfraEdge { id: string; source: string; target: string; rel: string; meta?: Record<string, unknown> }
export interface InfraGraph { nodes: InfraNode[]; edges: InfraEdge[] }
// inventory rows: { resource_type, resource_id, region, data:{...} } (data carries vpc_id / subnet / sg ids)
export interface InfraInput { resources: Row[]; vpcs: Row[]; subnets: Row[]; securityGroups: Row[] }
export const INFRA_CONTEXT_KINDS = ['vpc', 'subnet', 'sg'] as const;
export const INFRA_PLACEMENT_RELATIONS = {
  vpc: 'infra:in_vpc', subnet: 'infra:in_subnet', sg: 'infra:uses_sg',
} as const;
/** Network-context structure and configured SG references. Deliberately distinct from the
 *  placement rels: consumers count `infra:in_vpc` sources as VPC members. */
export const INFRA_CONTEXT_RELATIONS = {
  /** subnet / security group → the VPC it belongs to */
  vpc: 'infra:belongs_to_vpc',
  /** SG → SG a configured rule references, in the allowed traffic direction (not reachability) */
  sgAllows: 'infra:sg_allows',
} as const;
const MAX_SG_RULE_LABELS = 16;

const str = (v: unknown): string => (v == null ? '' : String(v));
/** jsonb arrays can arrive decoded or as a JSON string. */
const jsonList = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
};
/** Inventory kinds whose endpoints a trace span's db host can name (trace-graph.ts). */
export const DB_ENDPOINT_KINDS: ReadonlySet<string> = new Set(['rds', 'rds_cluster', 'rds_proxy']);

// Producer shapes include EC2 GroupId, RDS VpcSecurityGroupId, ElastiCache SecurityGroupId and LB SubnetId.
export function idsFrom(v: unknown): string[] {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v])
    .map((x) => {
      if (typeof x === 'string') return x;
      const o = (x ?? {}) as Record<string, unknown>;
      return str(o.GroupId ?? o.group_id ?? o.VpcSecurityGroupId ?? o.SecurityGroupId ?? o.SubnetId ?? o.subnet_id ?? o.Id);
    })
    .filter(Boolean);
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** Placement nested in provider objects: OpenSearch VPC domains and provisioned MSK brokers. */
function nestedPlacement(kind: string, d: Record<string, unknown>) {
  if (kind === 'opensearch') {
    const o = obj(d.vpc_options);
    return { vpc: str(o.VPCId ?? o.vpc_id), subnets: idsFrom(o.SubnetIds ?? o.subnet_ids), sgs: idsFrom(o.SecurityGroupIds ?? o.security_group_ids) };
  }
  if (kind === 'msk') {
    const b = obj(obj(d.provisioned).BrokerNodeGroupInfo);
    return { vpc: '', subnets: idsFrom(b.ClientSubnets), sgs: idsFrom(b.SecurityGroups) };
  }
  return { vpc: '', subnets: [] as string[], sgs: [] as string[] };
}
const ruleLabel = (p: Record<string, unknown>) => {
  const proto = str(p.IpProtocol ?? p.ip_protocol);
  if (!proto || proto === '-1') return 'all';
  const from = str(p.FromPort ?? p.from_port), to = str(p.ToPort ?? p.to_port);
  return !from ? proto : from === to || !to ? `${proto}:${from}` : `${proto}:${from}-${to}`;
};

// human name for an inventory row (Name tag / group_name / title), else its id.
function nameOf(row: Row): string {
  const d = (row.data ?? {}) as Record<string, unknown>;
  const tags = (d.tags ?? {}) as Record<string, unknown>;
  return str(tags.Name ?? d.group_name ?? d.title ?? d.name ?? row.resource_id);
}

export function buildInfraGraph(input: InfraInput, account = 'self'): InfraGraph {
  const nodes = new Map<string, InfraNode>();
  const edges = new Map<string, InfraEdge>();
  const scope = (row: Row) => ({
    account: str(row.account_id) || account,
    region: str(row.region) || undefined,
  });
  const identity = (kind: string, id: string, row: Row) => {
    const s = scope(row);
    return infraNodeId(kind, id, s.account, s.region);
  };
  const metadata = (kind: string, id: string, row: Row) => {
    const s = scope(row);
    return { invType: kind === 'sg' ? 'security_group' : kind, resourceId: id,
      legacyId: `${kind}:${id}`, inventoryAccount: s.account, ...(s.region ? { region: s.region } : {}) };
  };
  const addNode = (id: string, kind: string, label: string, meta?: Record<string, unknown>) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, label, meta });
  };
  const addEdge = (source: string, target: string, rel: string, meta?: Record<string, unknown>) => {
    const id = `${rel}:${source}->${target}`;
    if (!edges.has(id)) edges.set(id, { id, source, target, rel, ...(meta ? { meta } : {}) });
    return edges.get(id)!;
  };
  const vpcOf = (vpcId: string, row: Row) => {
    const target = identity('vpc', vpcId, row);
    addNode(target, 'vpc', vpcId, metadata('vpc', vpcId, row));
    return target;
  };

  // 1) network nodes from inventory first, so their real names + default-SG flag win over id fallbacks.
  for (const v of input.vpcs) addNode(identity('vpc', str(v.resource_id), v), 'vpc', nameOf(v),
    metadata('vpc', str(v.resource_id), v));
  for (const s of input.subnets) addNode(identity('subnet', str(s.resource_id), s), 'subnet', nameOf(s), {
    ...metadata('subnet', str(s.resource_id), s),
    vpc: str((s.data as Row)?.vpc_id) || undefined,
  });
  for (const g of input.securityGroups) {
    addNode(identity('sg', str(g.resource_id), g), 'sg', nameOf(g), {
      ...metadata('sg', str(g.resource_id), g),
      default: str((g.data as Row)?.group_name) === 'default',
      // The snapshot read projects an oversized rule set as null: this group's references are unknown.
      ...((g.data as Row)?.ip_permissions === null || (g.data as Row)?.ip_permissions_egress === null
        ? { sgReferencesOmitted: true } : {}),
    });
  }

  const sgIds = new Set(input.securityGroups.map(g => identity('sg', str(g.resource_id), g)));
  // 1b) structure: each subnet and SG belongs to its VPC, so an SG-only resource still reaches it.
  for (const s of input.subnets) {
    const vpcId = str((s.data as Row)?.vpc_id);
    if (vpcId) addEdge(identity('subnet', str(s.resource_id), s), vpcOf(vpcId, s), INFRA_CONTEXT_RELATIONS.vpc);
  }
  for (const g of input.securityGroups) {
    const vpcId = str((g.data as Row)?.vpc_id);
    if (vpcId) addEdge(identity('sg', str(g.resource_id), g), vpcOf(vpcId, g), INFRA_CONTEXT_RELATIONS.vpc);
  }
  // 1c) configured SG references, drawn only between SGs of this input (never an invented peer):
  // an ingress rule on B naming A and an egress rule on A naming B both mean "A may send to B".
  for (const g of input.securityGroups) {
    const d = (g.data ?? {}) as Record<string, unknown>;
    const own = str(g.resource_id), ownId = identity('sg', own, g);
    const owner = str(d.owner_id);
    for (const [key, via] of [['ip_permissions', 'ingress'], ['ip_permissions_egress', 'egress']] as const) {
      for (const p of jsonList(d[key])) {
        const perm = obj(p);
        for (const pair of jsonList(perm.UserIdGroupPairs ?? perm.user_id_group_pairs)) {
          const peer = str(obj(pair).GroupId ?? obj(pair).group_id);
          const peerAccount = str(obj(pair).UserId ?? obj(pair).user_id);
          if (!peer || peer === own || (peerAccount && owner && peerAccount !== owner)) continue;
          const peerId = identity('sg', peer, g);
          if (!sgIds.has(peerId)) continue;
          const [from, to] = via === 'ingress' ? [peerId, ownId] : [ownId, peerId];
          const edge = addEdge(from, to, INFRA_CONTEXT_RELATIONS.sgAllows, { via: [], rules: [] });
          const meta = edge.meta as { via: string[]; rules: string[]; rulesOmitted?: number };
          if (!meta.via.includes(via)) meta.via.push(via);
          const label = ruleLabel(perm);
          if (meta.rules.includes(label)) continue;
          if (meta.rules.length < MAX_SG_RULE_LABELS) meta.rules.push(label);
          else meta.rulesOmitted = (meta.rulesOmitted ?? 0) + 1;
        }
      }
    }
  }
  for (const e of edges.values()) if (e.rel === INFRA_CONTEXT_RELATIONS.sgAllows) {
    const meta = e.meta as { via: string[]; rules: string[] };
    meta.via.sort(); meta.rules.sort();
  }

  // 2) resource nodes + placement edges (only resources that actually carry network context)
  for (const r of input.resources) {
    const d = (r.data ?? {}) as Record<string, unknown>;
    const nested = nestedPlacement(str(r.resource_type), d);
    const vpcId = str(d.vpc_id) || nested.vpc;
    // Load balancers expose subnet IDs in AZ objects; Neptune's AZ names are not subnet IDs.
    const lbSubnets = Array.isArray(d.availability_zones) ? d.availability_zones.flatMap(zone =>
      zone && typeof zone === 'object' ? idsFrom(zone.SubnetId ?? zone.subnet_id) : []) : [];
    const subnetIds = [...new Set([...idsFrom(d.subnet_id), ...idsFrom(d.subnet_ids), ...idsFrom(d.vpc_subnet_ids), ...idsFrom(d.subnets), ...lbSubnets, ...nested.subnets])];
    const resourceSgs = [...new Set([...idsFrom(d.security_groups), ...idsFrom(d.security_group_ids), ...idsFrom(d.vpc_security_group_ids), ...idsFrom(d.vpc_security_groups), ...nested.sgs])];
    if (!vpcId && subnetIds.length === 0 && resourceSgs.length === 0) continue;
    const kind = str(r.resource_type), rawId = str(r.resource_id);
    const rid = identity(kind, rawId, r);
    // meta.host/hosts bridge this node to the trace-topology layer's db-node infra_ref
    // (trace-graph.ts resolveInfraRef): rds instances carry endpoint_address; rds clusters carry
    // writer/reader/custom endpoints and rds proxies their endpoint. Other types carry none.
    const dbHosts = DB_ENDPOINT_KINDS.has(kind) ? [...new Set([d.endpoint_address, d.endpoint, d.reader_endpoint,
      ...jsonList(d.custom_endpoints)].map(str).filter(Boolean))] : [];
    const host = dbHosts[0];
    addNode(rid, kind, nameOf(r), {
      ...metadata(kind, rawId, r),
      ...(host ? { host } : {}),
      ...(dbHosts.length > 1 ? { hosts: dbHosts } : {}),
    });
    const placement = (kind: string, id: string, rel: string) => {
      const target = identity(kind, id, r);
      addNode(target, kind, id, metadata(kind, id, r));
      addEdge(rid, target, rel);
    };
    if (vpcId) placement('vpc', vpcId, INFRA_PLACEMENT_RELATIONS.vpc);
    for (const sid of subnetIds) placement('subnet', sid, INFRA_PLACEMENT_RELATIONS.subnet);
    for (const gid of resourceSgs) placement('sg', gid, INFRA_PLACEMENT_RELATIONS.sg);
  }

  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
