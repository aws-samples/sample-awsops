// Pure request-flow graph builder — reactflow-independent. Builds a front-door flow:
//   Route53 → CloudFront → ALB/NLB → TargetGroup → target (instance|ip|lambda), + CF→WAF.
// Reads already-synced inventory rows flattened as { resource_id, region, ...data }.
//
// IMPORTANT (Steampipe shape): jsonb COLUMN names are snake_case, but NESTED struct keys are
// PascalCase (AWS SDK shape) — origins[].DomainName, target_health_descriptions[].Target.Id /
// .TargetHealth.State. alb/nlb resource_id is the LB *name*, so joins that use ARNs
// (tg.load_balancer_arns, cloudfront.web_acl_id) must index by the payload `arn` field.
//
// Edges carry `confidence`: directly-observed links are 'observed' (solid). 'inferred' (dashed) is
// used for DERIVED links — Spec 2's env→RDS edges AND Route53-alias-chain-resolved CF→LB edges —
// the renderer keys stroke style off this field.
import { eniOwnerResolver } from './eni-owner';

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : String(v));
const targetCaptureTime = (value: unknown): string | null => value instanceof Date
  ? Number.isFinite(value.getTime()) ? value.toISOString() : null
  : typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

/** Coerce a jsonb value that may arrive as an array or a JSON string into an array. */
function arr(v: unknown): Row[] {
  if (Array.isArray(v)) return v as Row[];
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  return [];
}
// string-array coercion (e.g. listener-rule condition Values)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);

export type FlowKind = 'route53' | 'cloudfront' | 'alb' | 'nlb' | 'tg' | 'target' | 'waf' | 'origin' | 'more' | 'apigw' | 'lambda';
export type Confidence = 'observed' | 'inferred';
export interface FlowNode { id: string; kind: FlowKind; label: string; meta?: Record<string, unknown> }
export interface FlowEdge { id: string; source: string; target: string; confidence: Confidence; label?: string;
  /** CloudFront origins[].Id values this CloudFront→origin edge was built from (merged on dedup). */
  originIds?: string[];
  /** Per origin Id: the confidence of THAT origin's resolution (the weaker one wins on dedup). The edge's own
   *  `confidence` stays first-seen, so a direct and a Route53-chain origin merged onto one LB keep apart here. */
  originConfidence?: Record<string, Confidence>;
  /** ALB→TG edges: the forward listener rules reaching this TG (structured form of `label`), followed by the LB's
   *  redirect/fixed-response rules on the same listener and its forward rules to unsynced TGs (both `other: true`;
   *  weight-0 targets of a weighted forward are not forward targets). A single catch-all `other` rule when the LB
   *  forwards nowhere, or its rule order is unknown while it can answer requests itself. Absent when the LB has no
   *  synced rules, another TG of it has forward rules but this one has none, or its rule order is otherwise unknown
   *  (an unparseable priority, forward rules on more than one listener). */
  rules?: FlowRule[];
  /** ALB→TG edges: every synced forward rule naming this TG gives it weight 0, so it receives no requests. */
  receivesNothing?: boolean;
  /** API Gateway→backend edges: the API's routes whose integration is this edge (structured form of `label`), followed
   *  by its routes that reach no drawn backend (`other: true`: an integration without an edge, or no integration
   *  target). Empty when no route targets this edge; absent when the API has no synced routes. */
  apiRoutes?: FlowApiRoute[] }
/** One API Gateway route: its `route_key` as synced (`$default`, or `METHOD /path`). */
export interface FlowApiRoute { key: string; other?: true }
/** One ALB listener rule: path-pattern/host-header Values; `other` = any other condition (or one without Values). */
export interface FlowRule { priority: number | 'default'; paths: string[]; hosts: string[]; other: boolean }
export interface FlowGraph {
  nodes: FlowNode[]; edges: FlowEdge[];
  /** Complete ordered membership by original target node ID; never persisted in node.meta. */
  /** `workload` = the member's own owner-derived workload name (EKS members), never the group's. */
  targetMembers?: Record<string, { id: string; pod?: string; namespace?: string; workload?: string }[]>;
}

export interface FlowInput {
  route53?: Row[]; cloudfront?: Row[]; alb?: Row[]; nlb?: Row[]; tg?: Row[]; waf?: Row[];
  ec2?: Row[]; lambda?: Row[]; ecsTask?: Row[];
  // Existing synced subnets corroborate an ECS IP's own ENI attachment VPC (tasks lack vpc_id).
  subnet?: Row[];
  // s3 buckets (resource_id = bucket name, carries arn) — lets a CloudFront S3 origin resolve to
  // the REAL bucket resource (full row + ARN) instead of a synthesized placeholder.
  s3?: Row[];
  // API Gateway v2 (HTTP API) — resource_id = api_id. A CloudFront execute-api origin resolves to
  // an apigw node; its integrations chain to Lambda (synced) and/or VPC_LINK→ALB/NLB→TG→ECS.
  apigatewayv2_api?: Row[];
  apigatewayv2_integration?: Row[];
  // CloudFront VPC origins (SDK-sourced; Steampipe omits VpcOriginConfig). Each row: resource_id =
  // vo_id, arn = backing ALB/NLB ARN, status, distribution_ids[] (which CF distributions use it).
  cloudfront_vpc_origin?: Row[];
  // L7 routing labels: ALB listener rules (SDK-sourced: load_balancer_arn, port, conditions[],
  // actions[] → path/host → TG) label the LB→TG edge; API GW routes (route_key + target=
  // 'integrations/<id>') label the apigw→backend edge.
  alb_listener_rule?: Row[];
  apigatewayv2_route?: Row[];
  // ENI ownership (eni-owner.ts): an IP target that is neither an EKS pod nor an ECS task resolves
  // to the synced resource owning that IP's ENI (ELB, Lambda, RDS, VPC endpoint, NAT, EC2).
  eni?: Row[]; rds?: Row[]; rds_cluster?: Row[]; rds_proxy?: Row[]; vpc_endpoint?: Row[]; nat_gateway?: Row[];
  // EKS: canonical region|VPC|IP keys, or legacy IP keys with matching region/VPC metadata.
  // ECS also requires attachment/subnet scope. Missing TG scope never proves ownership.
  ipResolved?: Record<string, { label: string; resolved: 'eks' | 'ecs'; meta?: Record<string, unknown> } | null>;
  ownershipRead?: {
    targetGroup?: 'failed' | 'capped'; ecsTask?: 'failed' | 'capped'; subnet?: 'failed' | 'capped';
    eksScopes?: string[]; eksUnknown?: boolean; eksRegions?: string[]; configurationOnly?: boolean;
    /** Scoped EKS listings: enumerated `account|region` pairs (host = `self`). When present it
     *  replaces the region-only `eksRegions` check, so one account cannot cover another. */
    eksAccountRegions?: string[];
    /** ENI-ownership inputs (eni and owner types) whose read was withheld, capped or failed. */
    ownerIncomplete?: string[];
  };
}

/** ECS IP identity must be scoped by its own attachment, never by the TG it happens to match. */
function ecsIpMap(tasks: Row[], subnets: Row[]): Map<string, { label: string; resolved: 'ecs'; meta: Record<string, unknown> } | null> {
  const map = new Map<string, { label: string; resolved: 'ecs'; meta: Record<string, unknown> } | null>();
  const unknownScope = new Set<string>();
  const subnetVpcs = new Map<string, Set<string>>();
  for (const subnet of subnets) {
    const region = str(subnet.region), id = str(subnet.resource_id), vpc = str(subnet.vpc_id);
    if (!region || !id) continue;
    const key = `${region}|${id}`;
    const vpcs = subnetVpcs.get(key) ?? new Set<string>();
    vpcs.add(vpc); // Empty/conflicting VPCs also prevent corroboration.
    subnetVpcs.set(key, vpcs);
  }
  for (const t of tasks) {
    const status = str(t.last_status).toUpperCase();
    if (status === 'STOPPED' || status === 'DELETED') continue; // Terminal tasks no longer own their ENI addresses.
    const region = str(t.region);
    const group = str(t.task_group);
    const svc = group.startsWith('service:') ? group.slice(8) : group;
    const taskId = str(t.resource_id).split('/').pop() || str(t.resource_id);
    for (const att of arr(t.attachments)) {
      const details = arr(att.Details);
      const subnetIds = new Set(details.filter(d => str(d.Name) === 'subnetId').map(d => str(d.Value)));
      const subnetId = subnetIds.size === 1 ? [...subnetIds][0] : '';
      const vpcs = subnetId ? subnetVpcs.get(`${region}|${subnetId}`) : undefined;
      const vpcId = vpcs?.size === 1 ? [...vpcs][0] : '';
      for (const d of details) {
        if (str(d.Name) === 'privateIPv4Address' && d.Value) {
          const ip = str(d.Value);
          if (!region || !vpcId || (t.vpc_id && str(t.vpc_id) !== vpcId)) {
            unknownScope.add(`${region}|${ip}`);
            continue;
          }
          const key = scopedTargetIp(region, vpcId, ip);
          if (map.get(key) === null) continue;
          const cluster = str(t.cluster_arn).split('/').pop();
          const previous = map.get(key);
          if (status !== 'RUNNING' || previous && (previous.meta.task !== taskId || previous.meta.cluster !== cluster
            || previous.meta.subnetId !== subnetId)) {
            map.set(key, null);
            continue;
          }
          map.set(key, { label: svc || taskId, resolved: 'ecs', meta: {
            ecsService: svc, task: taskId, cluster, region, vpcId, subnetId,
          } });
        }
      }
    }
  }
  // A competing task whose VPC is unknown cannot be ruled out by selecting a scoped candidate.
  for (const key of map.keys()) {
    const [region, , ip] = key.split('|');
    if (unknownScope.has(`${region}|${ip}`) || unknownScope.has(`|${ip}`)) map.set(key, null);
  }
  for (const key of unknownScope) {
    const [region, ip] = key.split('|'); map.set(scopedTargetIp(region, '', ip), null);
  }
  return map;
}

/** Qualify private addresses before resolving them across multiple VPCs. */
export const scopedTargetIp = (region: string, vpcId: string, ip: string): string => `${region}|${vpcId}|${ip}`;

/** CloudFront `aliases` jsonb → string[] (PascalCase {Items:[...]} or a plain array). */
function aliasesOf(c: Row): string[] {
  const a = c.aliases;
  if (Array.isArray(a)) return a.map(str);
  if (a && typeof a === 'object' && Array.isArray((a as Row).Items)) return ((a as Row).Items as unknown[]).map(str);
  return [];
}

/** Normalize a DNS name for matching (drop trailing dot, lowercase). */
const dns = (v: unknown): string => str(v).replace(/\.$/, '').toLowerCase();

/** Max targets rendered per target group before collapsing the rest into a "+N more" node. */
export const TARGET_CAP = 20;

/** A CloudFront origin domain that is an S3 endpoint → the bucket name, else null.
 *  Matches virtual-hosted REST + website endpoints: <bucket>.s3.<region>.amazonaws.com,
 *  <bucket>.s3.amazonaws.com, <bucket>.s3-<region>.amazonaws.com, ...s3-website... */
function s3Bucket(domain: string): string | null {
  const m = domain.match(/^(.+?)\.s3[.-][^/]*amazonaws\.com$/i);
  return m ? m[1] : null;
}

/** A CloudFront origin DomainName that is an API Gateway execute-api host → the api id, else null. */
function executeApiId(domain: string): string | null {
  const m = domain.match(/^([a-z0-9]+)\.execute-api\.[^.]+\.amazonaws\.com$/i);
  return m ? m[1] : null;
}

/** API GW integration_uri → the UNVERSIONED Lambda function ARN (strips a :alias/:version qualifier
 *  and the arn:aws:apigateway:..:lambda:path/.../functions/<fnArn>/invocations wrapper), else null. */
function lambdaArnFromIntegration(uri: string): string | null {
  let a = uri;
  const wrapped = uri.match(/\/functions\/(arn:aws:lambda:[^/]+)\/invocations/i);
  if (wrapped) a = wrapped[1];
  if (!/^arn:aws:lambda:/i.test(a)) return null;
  const parts = a.split(':'); // arn:aws:lambda:<region>:<acct>:function:<name>[:<qualifier>]
  return parts.length > 7 ? parts.slice(0, 7).join(':') : a;
}

/** Display label of an API GW integration that resolves to no synced node: a URL's host, an ELB listener's LB name,
 *  an ARN's service + last resource segment (never query strings or credentials), else the integration type. */
function integrationLabel(uri: string, type: string): string {
  const listener = uri.match(/^arn:aws[^:]*:elasticloadbalancing:[^:]*:[^:]*:listener\/(?:app|net)\/([^/]+)\//i);
  if (listener) return `elasticloadbalancing:${listener[1]}`;
  if (/^arn:/i.test(uri)) {
    const parts = uri.split(':'), resource = parts.slice(5).join(':');
    return `${parts[2] || 'arn'}:${(resource.split('/').pop() || resource).slice(0, 128)}`;
  }
  try { if (/^https?:\/\//i.test(uri)) return new URL(uri).host; } catch { /* not a URL */ }
  return type || 'integration';
}

/** An ELBv2 LISTENER arn → the load-balancer arn (':listener/'→':loadbalancer/', drop the listener
 *  id segment), else null. Guarded: only transforms a real listener ARN (never an arbitrary uri). */
function lbArnFromListener(uri: string): string | null {
  if (!/^arn:aws:elasticloadbalancing:[^:]*:[^:]*:listener\/(app|net)\/[^/]+\/[^/]+\/[^/]+$/i.test(uri)) return null;
  return uri.replace(':listener/', ':loadbalancer/').replace(/\/[^/]+$/, '');
}

/** A TG row's load_balancer_arns: an array of plain ARN strings (not objects), or its JSON string. */
function tgLbArns(t: Row): string[] {
  const v = t.load_balancer_arns;
  if (Array.isArray(v)) return (v as unknown[]).map(str);
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try { const p = JSON.parse(v); return Array.isArray(p) ? (p as unknown[]).map(str) : []; } catch { return []; }
  }
  return [];
}

/** A jsonb array (or its JSON string); null when it is present but not an array (unreadable). */
function arrayOrNull(v: unknown): Row[] | null {
  if (v == null) return [];
  if (Array.isArray(v)) return v as Row[];
  if (typeof v !== 'string') return null;
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : null; } catch { return null; }
}
/** ELBv2 caps a path-pattern/host-header value at 128 characters; a longer one is unreadable (never compiled). */
const MAX_RULE_VALUE = 128;

/** Path-pattern/host-header Values of one listener-rule row; any other (or unreadable) condition sets `other`. */
function parseRule(r: Row, priority: FlowRule['priority']): FlowRule {
  const rule: FlowRule = { priority, paths: [], hosts: [], other: false };
  const conditions = arrayOrNull(r.conditions);
  if (!conditions || (priority !== 'default' && !conditions.length)) rule.other = true; // unreadable or condition-less non-default
  for (const c of conditions ?? []) {
    const field = str(c.Field);
    const config = field === 'path-pattern' ? c.PathPatternConfig : field === 'host-header' ? c.HostHeaderConfig : undefined;
    const values = ((config as Row | undefined)?.Values) ?? c.Values;
    const ok = (field === 'path-pattern' || field === 'host-header') && Array.isArray(values) && values.length > 0
      && values.every((v) => typeof v === 'string' && v !== '' && v.length <= MAX_RULE_VALUE);
    if (!ok) { rule.other = true; continue; }
    (field === 'path-pattern' ? rule.paths : rule.hosts).push(...(values as string[]));
  }
  return rule;
}

export function buildFlowGraph(input: FlowInput): FlowGraph {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const targetMembers: NonNullable<FlowGraph['targetMembers']> = {};
  const ids = new Set<string>();
  const edgeIds = new Set<string>();
  const edgeById = new Map<string, FlowEdge>(); // O(1) lookup for label/origin merges and TG rule attachment

  const addNode = (id: string, kind: FlowKind, label: string, meta?: Record<string, unknown>) => {
    if (id.endsWith(':') || ids.has(id)) return; // skip empty resource_id + dedup
    ids.add(id);
    nodes.push({ id, kind, label, ...(meta ? { meta } : {}) });
  };
  // label (optional): L7 routing detail on an edge — ALB path/host + port, or API GW route_key.
  // Edges dedup by source->target, so a 2nd edge between the same pair only adds its label.
  const addEdge = (source: string, target: string, confidence: Confidence = 'observed', label?: string, originId?: string) => {
    if (!ids.has(source) || !ids.has(target)) return; // both endpoints must be real nodes
    const id = `${source}->${target}`;
    if (edgeIds.has(id)) {
      const e = (label || originId) ? edgeById.get(id) : undefined;
      if (e && label) e.label = e.label ? `${e.label} | ${label}` : label;
      if (e && originId && !e.originIds?.includes(originId)) e.originIds = [...(e.originIds ?? []), originId];
      if (e && originId) {
        const prev = e.originConfidence && Object.hasOwn(e.originConfidence, originId) ? e.originConfidence[originId] : undefined;
        e.originConfidence = { ...e.originConfidence, [originId]: prev === 'inferred' ? 'inferred' : confidence };
      }
      return;
    }
    edgeIds.add(id);
    const edge: FlowEdge = { id, source, target, confidence, ...(label ? { label } : {}),
      ...(originId ? { originIds: [originId], originConfidence: { [originId]: confidence } } : {}) };
    edges.push(edge);
    edgeById.set(id, edge);
  };

  // 1) nodes first so edge endpoint checks resolve.
  // LB node ids are keyed by the globally-unique ARN (resource_id is just the name, which can
  // collide across regions); the name/dns_name is the display label.
  const lbId = (kind: 'alb' | 'nlb', r: Row) => `${kind}:${str(r.arn) || str(r.resource_id)}`;

  // meta.row carries the fields supplied by the caller: the persisted publisher uses a
  // bounded projection, while the live page can provide additional inventory detail.
  for (const c of input.cloudfront ?? []) {
    const al = aliasesOf(c);
    addNode(`cf:${str(c.resource_id)}`, 'cloudfront', al[0] || str(c.name) || str(c.resource_id), { row: c, invType: 'cloudfront', ...(al.length ? { aliases: al } : {}) });
  }
  for (const a of input.alb ?? []) addNode(lbId('alb', a), 'alb', str(a.dns_name) || str(a.resource_id), { row: a, invType: 'alb' });
  for (const n of input.nlb ?? []) addNode(lbId('nlb', n), 'nlb', str(n.dns_name) || str(n.resource_id), { row: n, invType: 'nlb' });
  // WAF inventory is keyed by ACL name, which repeats across accounts/regions (one IaC module per account). A name
  // shared by several synced ACLs is keyed by each ACL's ARN instead, so every CloudFront links its own ACL.
  const wafNames = new Map<string, number>();
  for (const w of input.waf ?? []) wafNames.set(str(w.resource_id), (wafNames.get(str(w.resource_id)) ?? 0) + 1);
  const wafId = (w: Row) => `waf:${(wafNames.get(str(w.resource_id)) ?? 0) > 1 && w.arn ? str(w.arn) : str(w.resource_id)}`;
  for (const w of input.waf ?? []) addNode(wafId(w), 'waf', str(w.resource_id), { row: w, invType: 'waf' });
  for (const t of input.tg ?? []) addNode(`tg:${str(t.resource_id)}`, 'tg', str(t.target_group_name) || str(t.resource_id), { targetType: str(t.target_type), row: t, invType: 'target_group' });
  for (const a of input.apigatewayv2_api ?? []) addNode(`apigw:${str(a.resource_id)}`, 'apigw', str(a.name) || str(a.resource_id), { row: a, invType: 'apigatewayv2_api' });

  // Indexes for joins (LB by dns_name for CF origins, by arn for TG load_balancer_arns).
  const lbByDns = new Map<string, string>();   // lowercased dns_name → node id
  const lbByArn = new Map<string, string>();    // lb arn → node id
  const wafByArn = new Map<string, string>();   // waf arn → node id
  for (const a of input.alb ?? []) {
    if (a.dns_name) lbByDns.set(str(a.dns_name).toLowerCase(), lbId('alb', a));
    if (a.arn) lbByArn.set(str(a.arn), lbId('alb', a));
  }
  for (const n of input.nlb ?? []) {
    if (n.dns_name) lbByDns.set(str(n.dns_name).toLowerCase(), lbId('nlb', n));
    if (n.arn) lbByArn.set(str(n.arn), lbId('nlb', n));
  }
  for (const w of input.waf ?? []) if (w.arn) wafByArn.set(str(w.arn), wafId(w));
  const lbLabelByArn = new Map<string, string>(); // lb arn → display label (dns_name, else name)
  for (const lb of [...(input.alb ?? []), ...(input.nlb ?? [])]) if (lb.arn) lbLabelByArn.set(str(lb.arn), str(lb.dns_name) || str(lb.resource_id));

  // Backend resolution (Spec 1 slice): instance targets → EC2 name, lambda targets → function name.
  // (ip targets → ECS task / EKS deployment is Spec 2 — needs ENI/pod-IP data not synced here.)
  const ec2ById = new Map<string, string>();    // instance-id → EC2 Name (or id)
  const lambdaByArn = new Map<string, string>(); // function arn → function name
  for (const e of input.ec2 ?? []) ec2ById.set(str(e.resource_id), str(e.name) || str(e.resource_id));
  for (const l of input.lambda ?? []) if (l.arn) lambdaByArn.set(str(l.arn), str(l.resource_id) || str(l.arn));
  const ecsByIp = ecsIpMap(input.ecsTask ?? [], input.subnet ?? []);
  const eniOwners = eniOwnerResolver(input, new Set(input.ownershipRead?.ownerIncomplete ?? []));
  // S3 buckets by NAME (resource_id) — join key for resolving CloudFront S3 origins to the real
  // bucket row. Bucket names are globally unique, so this is region-agnostic (a us-east-1 bucket
  // fronted by an ap-northeast-2 app still matches). Depends on the s3 inventory pk being 'name'.
  const s3ByName = new Map<string, Row>();
  for (const b of input.s3 ?? []) s3ByName.set(str(b.resource_id), b);
  // API Gateway nodes that actually exist (api_id) — an execute-api origin links only when synced.
  const apigwIds = new Set<string>();
  for (const a of input.apigatewayv2_api ?? []) apigwIds.add(str(a.resource_id));
  // Lambda row by UNVERSIONED arn — to lazily create the lambda nodes an apigw integration references.
  const lambdaRowByArn = new Map<string, Row>();
  for (const l of input.lambda ?? []) if (l.arn) lambdaRowByArn.set(str(l.arn), l);
  // CloudFront VPC origins: distribution id → backing LB arn(s). DEPLOYED only — a Failed VPC origin
  // falls through to the honest unresolved-origin node (no misleading solid edge). NOTE: VpcOriginConfig
  // is intentionally NOT read from the Steampipe origins jsonb (the SDK omits it); the join is the
  // SDK-sourced distribution_ids membership keyed on the distribution id (= cloudfront resource_id).
  // keyed by (distribution id | origin domain) so ONLY the actual VPC-origin origin links to the LB —
  // a co-resident external/custom origin on the same distribution does NOT get a false CF→LB edge.
  const voByDistDomain = new Map<string, string[]>();
  // ALL-status VPC-origin (dist|domain) keys — used ONLY to DETECT that an origin is a VPC origin
  // (so it's excluded from public Route53 resolution). Deployed-only would let a Deploying/Failed
  // VPC origin slip into the public path; detection must be status-agnostic. Edge LINKING still uses
  // voByDistDomain (Deployed + arn only).
  const vpcOriginKeys = new Set<string>();
  for (const v of input.cloudfront_vpc_origin ?? []) {
    for (const ref of arr(v.origin_refs)) vpcOriginKeys.add(`${str(ref.distribution_id)}|${str(ref.domain)}`);
    if (str(v.status) !== 'Deployed' || !v.arn) continue;
    for (const ref of arr(v.origin_refs)) {
      const k = `${str(ref.distribution_id)}|${str(ref.domain)}`;
      (voByDistDomain.get(k) ?? voByDistDomain.set(k, []).get(k)!).push(str(v.arn));
    }
  }

  // L7 ALB rule label: (lbArn|tgArn) → "<path|host> :<port>". Only FORWARD actions (with a TG)
  // produce a label — a fixed-response/redirect default rule has no TG, so it labels nothing.
  const ruleLabelByLbTg = new Map<string, string>();
  for (const r of input.alb_listener_rule ?? []) {
    const lbArn = str(r.load_balancer_arn); if (!lbArn) continue;
    const port = str(r.port);
    const vals: string[] = [];
    for (const c of arr(r.conditions)) {
      if (str(c.Field) === 'path-pattern') vals.push(...strs(((c.PathPatternConfig as Row)?.Values) ?? c.Values));
      else if (str(c.Field) === 'host-header') vals.push(...strs(((c.HostHeaderConfig as Row)?.Values) ?? c.Values));
    }
    const routing = vals.length ? vals.join(',') : (r.is_default ? 'default' : '');
    const label = `${routing || 'rule'}${port ? ` :${port}` : ''}`;
    const tgArns = new Set<string>();
    for (const a of arr(r.actions)) {
      if (a.TargetGroupArn) tgArns.add(str(a.TargetGroupArn));
      for (const tg of arr((a.ForwardConfig as Row)?.TargetGroups)) if (tg.TargetGroupArn) tgArns.add(str(tg.TargetGroupArn));
    }
    for (const tgArn of tgArns) {
      const key = `${lbArn}|${tgArn}`;
      ruleLabelByLbTg.set(key, ruleLabelByLbTg.has(key) ? `${ruleLabelByLbTg.get(key)} | ${label}` : label);
    }
  }

  // Structured form of the same rules (lbArn|tgArn → rules) for path matching. Kept apart from the label loop above so
  // labels stay byte-identical. Rule order is only known within one listener, and the listener a request arrives on is
  // assumed to be the single forwarding one (Route 53-direct and VPC-origin entries are taken as HTTPS; CloudFront's
  // OriginProtocolPolicy is not used to pick a listener). A listener without forward rules is ignored only when every
  // one of its rules is a redirect to HTTPS (the :80 → HTTPS redirect, which lands back on the forwarding listener).
  // A redirect/fixed-response rule on the forwarding listener answers the request at the LB, so it is appended to every
  // TG edge with forward rules as an undecidable (`other`) rule; a TG edge without forward rules stays rule-less
  // (partial rule data). A listener is keyed by `listener_arn`, else port; a rule with neither has an unknown listener
  // (never ignorable). The LB's rule order is unknown when its forward rules span more than one listener or one of
  // them has an unknown listener, an evaluated rule has an unparseable priority, or a non-ignorable listener has no
  // forward rule. Such an LB gets no rules — unless it can answer requests itself (a non-forward rule that is not an
  // ignorable HTTPS redirect): then every TG edge gets one catch-all undecidable rule, so even a lone TG is not
  // claimed. An LB with no forward rule gets that catch-all too, unless all its rules are ignorable HTTPS redirects.
  const rulesByLbTg = new Map<string, FlowRule[]>();
  const unorderedLbs = new Set<string>();
  const lbCatchAll = new Set<string>(); // LBs whose every TG edge carries the catch-all undecidable rule
  const forwardListeners = new Map<string, Set<string>>(); // lbArn → listener keys carrying forward rules
  // lbArn → its redirect/fixed-response rules (rule null = unparseable priority; https = a redirect to HTTPS).
  const nonForward = new Map<string, { listener: string; rule: FlowRule | null; https: boolean }[]>();
  const forwardTgs = new Map<string, Set<string>>(); // lbArn → every TG ARN a forward rule sends to (synced or not)
  const zeroWeightTgs = new Map<string, Set<string>>(); // lbArn → TG ARNs some weighted forward gives weight 0
  for (const r of input.alb_listener_rule ?? []) {
    const lbArn = str(r.load_balancer_arn); if (!lbArn) continue;
    const listener = str(r.listener_arn) || (str(r.port) ? `port:${str(r.port)}` : '');
    const tgArns = new Set<string>();
    let weightUnreadable = false;
    const actions = arrayOrNull(r.actions) ?? []; // unreadable actions forward nowhere known: an undecidable rule
    for (const a of actions) {
      const weighted = arr((a.ForwardConfig as Row)?.TargetGroups);
      // A weighted forward sends nothing to a weight-0 target (the number 0 or the string "0"); an absent Weight keeps
      // the target; any other non-positive-integer Weight keeps it too but makes the rule undecidable.
      // ForwardConfig supersedes the top-level TargetGroupArn.
      if (weighted.length) {
        for (const tg of weighted) {
          if (!tg.TargetGroupArn) continue;
          const w = tg.Weight, arn = str(tg.TargetGroupArn);
          if (w === 0 || w === '0') { (zeroWeightTgs.get(lbArn) ?? zeroWeightTgs.set(lbArn, new Set()).get(lbArn)!).add(arn); continue; }
          if (!(w == null || (typeof w === 'number' && Number.isSafeInteger(w) && w > 0) || (typeof w === 'string' && /^[1-9]\d*$/.test(w)))) {
            weightUnreadable = true;
          }
          tgArns.add(arn);
        }
      } else if (a.TargetGroupArn) tgArns.add(str(a.TargetGroupArn));
    }
    const rawPriority = str(r.priority).trim();
    const n = /^\d+$/.test(rawPriority) ? Number(rawPriority) : NaN;
    const priority: FlowRule['priority'] | null = r.is_default === true || rawPriority.toLowerCase() === 'default' ? 'default'
      : Number.isSafeInteger(n) && n > 0 ? n : null;
    if (!tgArns.size) {
      const https = actions.length > 0 && actions.some((a) => str(a.Type) === 'redirect' && str((a.RedirectConfig as Row)?.Protocol) === 'HTTPS')
        && actions.every((a) => ['redirect', 'authenticate-oidc', 'authenticate-cognito'].includes(str(a.Type)));
      const list = nonForward.get(lbArn) ?? nonForward.set(lbArn, []).get(lbArn)!;
      list.push({ listener, rule: priority === null ? null : { ...parseRule(r, priority), other: true }, https });
      continue;
    }
    (forwardListeners.get(lbArn) ?? forwardListeners.set(lbArn, new Set()).get(lbArn)!).add(listener);
    for (const tgArn of tgArns) (forwardTgs.get(lbArn) ?? forwardTgs.set(lbArn, new Set()).get(lbArn)!).add(tgArn);
    if (priority === null) { unorderedLbs.add(lbArn); continue; }
    const rule = parseRule(r, priority);
    if (weightUnreadable) rule.other = true;
    for (const tgArn of tgArns) {
      const key = `${lbArn}|${tgArn}`;
      (rulesByLbTg.get(key) ?? rulesByLbTg.set(key, []).get(key)!).push({ ...rule, paths: [...rule.paths], hosts: [...rule.hosts] });
    }
  }
  // A forward rule to a TG with no synced LB→TG edge sends requests somewhere the graph does not show: its rules
  // leave the per-TG lists and act like a non-forward rule (undecidable when it matches) on the synced TG edges.
  const syncedLbTg = new Set<string>();
  for (const t of input.tg ?? []) for (const lbArn of tgLbArns(t)) syncedLbTg.add(`${lbArn}|${str(t.resource_id)}`);
  const unsyncedRules = new Map<string, FlowRule[]>();
  for (const [key, list] of [...rulesByLbTg]) {
    if (syncedLbTg.has(key)) continue;
    const lbArn = key.slice(0, key.lastIndexOf('|'));
    const into = unsyncedRules.get(lbArn) ?? unsyncedRules.set(lbArn, []).get(lbArn)!;
    for (const x of list) into.push({ ...x, other: true });
    rulesByLbTg.delete(key);
  }
  for (const lbArn of new Set([...forwardListeners.keys(), ...nonForward.keys()])) {
    const fwd = forwardListeners.get(lbArn) ?? new Set<string>(), answers = nonForward.get(lbArn) ?? [];
    const unsynced = [...(forwardTgs.get(lbArn) ?? [])].some((tg) => !syncedLbTg.has(`${lbArn}|${tg}`));
    // Non-forward rules that matter: all but those on a known, non-forwarding listener that only redirects to HTTPS.
    const byListener = new Map<string, typeof answers>();
    for (const x of answers) (byListener.get(x.listener) ?? byListener.set(x.listener, []).get(x.listener)!).push(x);
    const relevant = [...byListener].filter(([l, xs]) => l === '' || fwd.has(l) || !xs.every((x) => x.https)).flatMap(([, xs]) => xs);
    if (!fwd.size) { if (relevant.length) lbCatchAll.add(lbArn); continue; } // the synced rules forward nowhere
    if (fwd.size > 1 || fwd.has('') || relevant.some((x) => !fwd.has(x.listener) || !x.rule)) unorderedLbs.add(lbArn);
    if (unorderedLbs.has(lbArn)) { if (relevant.length || unsynced) lbCatchAll.add(lbArn); continue; }
    const extra = [...relevant.map((x) => x.rule!), ...(unsyncedRules.get(lbArn) ?? [])];
    if (!extra.length) continue;
    const own = [...rulesByLbTg].filter(([key]) => key.slice(0, key.lastIndexOf('|')) === lbArn);
    if (!own.length) { lbCatchAll.add(lbArn); continue; } // every forward rule goes to an unsynced TG
    for (const [, list] of own) for (const x of extra) list.push({ ...x, paths: [...x.paths], hosts: [...x.hosts] });
  }

  // L7 API GW route label: integrationId → route_key(s). route.target = 'integrations/<id>'.
  // keyed by api_id:integration_id — integration ids are API-scoped, so a bare id can collide across APIs.
  const routeKeyByIntegration = new Map<string, string>();
  for (const r of input.apigatewayv2_route ?? []) {
    const m = str(r.target).match(/^integrations\/(.+)$/);
    if (!m) continue;
    const id = `${str(r.api_id)}:${m[1]}`; const rk = str(r.route_key);
    if (rk) routeKeyByIntegration.set(id, routeKeyByIntegration.has(id) ? `${routeKeyByIntegration.get(id)} | ${rk}` : rk);
  }

  // CloudFront indexes for Route53 alias targets: by distribution domain (d111.cloudfront.net)
  // and by custom-domain alias (the CNAMEs on the distribution).
  const cfByDomain = new Map<string, string>(); // cloudfront domain_name → cf node id
  const cfByAlias = new Map<string, string>();  // custom-domain alias → cf node id
  for (const c of input.cloudfront ?? []) {
    const cfId = `cf:${str(c.resource_id)}`;
    if (c.domain_name) cfByDomain.set(dns(c.domain_name), cfId);
    for (const a of aliasesOf(c)) cfByAlias.set(dns(a), cfId);
  }

  // Route53 alias map: record name → its alias_target DNSName (both normalized). Lets a CloudFront
  // CUSTOM-domain origin (not a raw *.elb.amazonaws.com) be resolved to the LB it ultimately points
  // at — the gap that left grafana-internal.example.com-style origins target-less.
  // Normalize a DNS name AND strip a leading `dualstack.` — but ONLY when the result is an ELB host
  // (the `dualstack.` prefix is an ELB ALIAS convention; a literal `dualstack.`-prefixed non-ELB
  // hostname must not be mangled, which would break a later chain-hop lookup).
  // ELB hosts come in two shapes: ALB `<name>.<region>.elb.amazonaws.com` (region BEFORE elb) and
  // NLB `<name>.elb.<region>.amazonaws.com` (region AFTER elb) — accept both.
  const isElbHost = (h: string): boolean => /\.elb\.(?:[a-z0-9-]+\.)?amazonaws\.com$/i.test(h);
  const bareDns = (v: unknown): string => {
    const d = dns(v);
    const stripped = d.replace(/^dualstack\./, '');
    return stripped !== d && isElbHost(stripped) ? stripped : d;
  };
  // Build name → alias_target, but ONLY from PUBLIC-zone records (private_zone === false). A standard
  // CloudFront custom origin resolves its origin over PUBLIC DNS, so a private-zone record can't back
  // a reachable CF→LB edge; private_zone===true (private) or undefined (visibility unknown — e.g. an
  // older sync before the private_zone column) is skipped → the origin stays honestly unresolved.
  // Also drop AMBIGUOUS names (same name → conflicting targets) so resolution is DETERMINISTIC.
  const r53Targets = new Map<string, Set<string>>();
  for (const r of input.route53 ?? []) {
    if (r.private_zone !== false) continue; // public-only (skips private + unknown)
    const name = dns(r.name) || dns(r.resource_id);
    const aliasT = (r.alias_target && typeof r.alias_target === 'object') ? (r.alias_target as Row) : {};
    // ALIAS records carry alias_target.DNSName; CNAME/other records carry the target in `records[]`
    // (string values, or {Value} objects defensively).
    let target = bareDns(aliasT.DNSName);
    if (!target) {
      const recs = arr(r.records);
      const first = recs.length ? (typeof recs[0] === 'string' ? recs[0] : str((recs[0] as Row).Value)) : '';
      target = bareDns(first);
    }
    if (name && target && name !== target) (r53Targets.get(name) ?? r53Targets.set(name, new Set()).get(name)!).add(target);
  }
  const r53AliasByName = new Map<string, string>();
  for (const [name, targets] of r53Targets) if (targets.size === 1) r53AliasByName.set(name, [...targets][0]);

  // LB dns_names that are internet-facing. A STANDARD (non-VPC) CloudFront custom origin reaches its
  // origin over the public internet, so a Route53-resolved CF→LB edge is only honest for these — an
  // internal LB is unreachable from a standard custom origin (the VPC-origin path returned earlier).
  const internetFacingLbDns = new Set<string>();
  for (const lb of [...(input.alb ?? []), ...(input.nlb ?? [])]) {
    if (lb.dns_name && str(lb.scheme).toLowerCase() === 'internet-facing') internetFacingLbDns.add(str(lb.dns_name).toLowerCase());
  }
  // Follow the alias chain (≤4 hops, cycle-guarded) → TERMINAL DNS name, or null if the domain isn't
  // a known Route53 record. The terminal may be a synced LB dns_name (→ real CF→LB edge) or a
  // non-synced (e.g. cross-region) ELB host (→ surfaced as the unresolved origin's resolved target).
  const resolveViaR53 = (domain: string): string | null => {
    let cur = domain, hops = 0;
    const seen = new Set<string>();
    while (r53AliasByName.has(cur)) {
      // cycle (A→B→A) or hop-limit exhaustion → the terminal is untrustworthy; return null rather
      // than a mid-chain record name (which would surface as a misleading resolved target).
      if (hops >= 4 || seen.has(cur)) return null;
      seen.add(cur);
      cur = r53AliasByName.get(cur)!;
      hops++;
    }
    return cur === domain ? null : cur; // terminated outside the map; null if nothing resolved
  };

  // 2) Route53 → CloudFront / LB. Records are the true front door (custom domain). A record's own target is its
  // ALIAS target, else its CNAME value (`records[]`); it links to the CF distribution domain or LB dns_name it names,
  // else (dashed, DNS-chain-derived) to the one the public alias chain from that target ends at. Only a record with
  // no target of its own falls back to its name being a CF custom-domain alias: a record that names another target
  // routes there, not to the distribution that merely lists the name. Records that resolve to nothing we track are
  // skipped (no orphan DNS clutter).
  const trackedDns = (d: string) => cfByDomain.get(d) || lbByDns.get(d);
  for (const r of input.route53 ?? []) {
    const aliasT = (r.alias_target && typeof r.alias_target === 'object') ? (r.alias_target as Row) : {};
    const recs = arr(r.records);
    const cname = recs.length ? (typeof recs[0] === 'string' ? recs[0] : str((recs[0] as Row).Value)) : '';
    // CF domains carry no dualstack prefix; ELB targets usually do (`dualstack.<lb dns>.`) — bareDns strips it for ELBs only.
    const own = bareDns(aliasT.DNSName) || bareDns(cname);
    // clean record name (r.resource_id is the composite "name TYPE"); used for label + alias match.
    const recName = dns(r.name) || dns(r.resource_id);
    let downstream: string | undefined, confidence: Confidence = 'observed';
    if (own) {
      downstream = trackedDns(own);
      const term = downstream ? null : resolveViaR53(own);
      if (term && trackedDns(term)) { downstream = trackedDns(term); confidence = 'inferred'; }
    } else downstream = cfByAlias.get(recName);              // no target of its own: name == a CF custom-domain alias
    if (!downstream) continue;
    const rid = `r53:${str(r.resource_id) || recName}`;
    addNode(rid, 'route53', recName || str(r.resource_id), { recordType: str(r.type), row: r, invType: 'route53' });
    addEdge(rid, downstream, confidence);
  }

  // 3) CloudFront → origins (ALB/NLB by DNS, or unresolved origin node) + CF→WAF.
  for (const c of input.cloudfront ?? []) {
    const cfId = `cf:${str(c.resource_id)}`;
    const wafArn = str(c.web_acl_id);
    if (wafArn && wafByArn.has(wafArn)) addEdge(cfId, wafByArn.get(wafArn)!);

    arr(c.origins).forEach((o, i) => {
      const domain = str(o.DomainName);
      const originId = str(o.Id) || undefined; // joins a cache behavior's targetOriginId to this edge
      const lbId = lbByDns.get(domain.toLowerCase());
      if (lbId) { addEdge(cfId, lbId, 'observed', undefined, originId); return; }
      // API Gateway execute-api origin → apigw node (ONLY when the api is synced; otherwise fall
      // through so the origin is still represented as an honest unresolved node, not dropped).
      const apiId = executeApiId(domain);
      if (apiId && apigwIds.has(apiId)) { addEdge(cfId, `apigw:${apiId}`, 'observed', undefined, originId); return; }
      // CloudFront VPC origin: this specific origin (distribution id + its domain) → backing ALB/NLB
      // via the SDK-sourced cloudfront_vpc_origin. Domain-scoped so a co-resident external origin
      // on the same distribution is NOT mislinked.
      const voArns = voByDistDomain.get(`${str(c.resource_id)}|${domain}`);
      if (voArns) {
        let linked = false;
        for (const arn of voArns) { const id = lbByArn.get(arn); if (id) { addEdge(cfId, id, 'observed', undefined, originId); linked = true; } }
        if (linked) return;
        // Known VPC origin but backing LB not synced: it is NOT reached via public DNS, so do NOT
        // fall through to the Route53 public-resolution path below (that would draw a misleading
        // public CF→LB edge) — leave it as the honest unresolved VPC-origin node.
      }
      // A VPC origin is ANY origin with VpcOriginConfig (Steampipe path) OR a matched cloudfront_vpc_origin
      // (SDK path) — both are private, NOT reached via public DNS. Detect via EITHER so a non-Deployed or
      // SDK-omitted VPC origin can't slip into public Route53 resolution.
      const isVpcOrigin = vpcOriginKeys.has(`${str(c.resource_id)}|${domain}`)
        || (!!o.VpcOriginConfig && typeof o.VpcOriginConfig === 'object');
      // Custom-domain origin → resolve via the Route53 alias chain. Lands on a SYNCED LB → draw the
      // real CF→LB edge (A). Lands on a non-synced (e.g. cross-region) ELB → fall through to an
      // unresolved node but surface the resolved target so the chain is still legible (C).
      // Skipped for VPC origins — those aren't public-DNS paths.
      let resolvedTarget: string | null = null;
      if (domain && !isVpcOrigin) {
        const term = resolveViaR53(dns(domain));
        if (term) {
          const lid = lbByDns.get(term);
          // Draw the edge ONLY to a synced, internet-facing LB (a standard custom origin can't reach
          // an internal LB). DNS-chain-derived → 'inferred' (dashed). Otherwise surface the target.
          if (lid && internetFacingLbDns.has(term)) { addEdge(cfId, lid, 'inferred', undefined, originId); return; }
          resolvedTarget = term;
        }
      }
      // Otherwise: honest unresolved-origin node, never a false LB edge.
      const vpc = (o.VpcOriginConfig && typeof o.VpcOriginConfig === 'object') ? ' (VPC origin)' : '';
      const oid = `origin:${str(c.resource_id)}:${domain || i}`;
      // S3 origin → resolve to the REAL bucket resource (full row + ARN), not a placeholder.
      // Join the synced s3 inventory by bucket name; if the bucket isn't synced (e.g. >cap, or a
      // not-yet-synced cross-region bucket), synthesize a minimal row with the canonical S3 ARN
      // (arn:aws:s3:::<bucket> — partition-only, no region/account) so ARN copy / Ask-AI still work.
      // Keep service:'s3' in BOTH branches (the Database/S3 icon is keyed on meta.service).
      const bucket = domain ? s3Bucket(domain) : null;
      if (bucket) {
        const row = s3ByName.get(bucket) ?? { resource_id: bucket, name: bucket, arn: `arn:aws:s3:::${bucket}` };
        addNode(oid, 'origin', bucket, { service: 's3', bucket, domain, invType: 's3', row });
      } else {
        const label = resolvedTarget ? `${domain} → ${resolvedTarget}` : `${domain || 'origin'}${vpc}`;
        addNode(oid, 'origin', label, { unresolved: true, ...(resolvedTarget ? { resolvedTarget } : {}) });
      }
      addEdge(cfId, oid, 'observed', undefined, originId);
    });
  }

  // 3b) API Gateway → backend. AWS_PROXY integration_uri → Lambda node (created lazily — only the
  // Lambdas an apigw actually fronts). VPC_LINK (private) integration whose integration_uri is an
  // ELBv2 listener ARN → the existing ALB/NLB node (so apigw→ALB→TG→ECS chains). connection_type is
  // the authoritative VPC_LINK signal; the listener→LB transform is guarded to a real listener ARN.
  // Each integration records the edge it drew, so the route pass in 3c maps routes onto exactly these edges.
  const integrationEdge = new Map<string, string>(); // api_id:integration_id → apigw→backend edge id
  for (const ig of input.apigatewayv2_integration ?? []) {
    const apiId = str(ig.api_id);
    if (!apigwIds.has(apiId)) continue;
    const apigwNode = `apigw:${apiId}`;
    const drawn = (target: string) => {
      addEdge(apigwNode, target, 'observed', routeKey);
      if (edgeIds.has(`${apigwNode}->${target}`)) integrationEdge.set(`${apiId}:${str(ig.resource_id)}`, `${apigwNode}->${target}`);
    };
    const routeKey = routeKeyByIntegration.get(`${apiId}:${str(ig.resource_id)}`); // route path(s) → this integration
    const uri = str(ig.integration_uri);
    const lArn = lambdaArnFromIntegration(uri);
    if (lArn) {
      const node = `lambda:${lArn}`;
      const row = lambdaRowByArn.get(lArn);
      addNode(node, 'lambda', row ? str(row.resource_id) || lArn : lArn.split(':function:')[1] || lArn,
        row ? { row, invType: 'lambda' } : { arn: lArn });
      drawn(node);
      continue;
    }
    if (str(ig.connection_type) === 'VPC_LINK') {
      const derived = lbArnFromListener(uri);
      const id = derived ? lbByArn.get(derived) : undefined;
      if (id) { drawn(id); continue; }
    }
    // Any other backend (Cloud Map service discovery, an HTTP URL, an unsynced LB listener, an AWS service
    // integration) is an honest unresolved node, never a silent leaf. Only the URL host / ARN service is kept.
    const backend = `apigw-backend:${apiId}:${str(ig.resource_id)}`;
    addNode(backend, 'origin', integrationLabel(uri, str(ig.integration_type)), { unresolved: true,
      integrationType: str(ig.integration_type), ...(str(ig.connection_type) ? { connectionType: str(ig.connection_type) } : {}) });
    drawn(backend);
  }

  // 3c) Structured API Gateway routes for path matching (the label above keeps the display form). Each integration
  // maps to the apigw→backend edge 3b drew for it, unresolved backends included. Two integrations onto one backend
  // share its edge, so both sets of routes land on it; a route whose integration drew no edge is `other`.
  const apiRouteTable = new Map<string, { own: Map<string, FlowApiRoute[]>; other: string[] }>(); // api node id → routes
  for (const r of input.apigatewayv2_route ?? []) {
    const apiId = str(r.api_id), key = str(r.route_key);
    if (!apigwIds.has(apiId) || !key) continue;
    const t = apiRouteTable.get(`apigw:${apiId}`) ?? apiRouteTable.set(`apigw:${apiId}`, { own: new Map(), other: [] }).get(`apigw:${apiId}`)!;
    const m = str(r.target).match(/^integrations\/(.+)$/);
    const edgeId = m ? integrationEdge.get(`${apiId}:${m[1]}`) : undefined;
    if (edgeId) (t.own.get(edgeId) ?? t.own.set(edgeId, []).get(edgeId)!).push({ key });
    else t.other.push(key);
  }
  for (const e of edges) {
    const t = apiRouteTable.get(e.source);
    if (t) e.apiRoutes = [...(t.own.get(e.id) ?? []), ...t.other.map((key) => ({ key, other: true as const }))];
  }

  // 4) ALB/NLB → TG (via load_balancer_arns) and TG → targets (target_health_descriptions).
  for (const t of input.tg ?? []) {
    const tgId = `tg:${str(t.resource_id)}`;
    const lbArns = tgLbArns(t);
    for (const lbArn of lbArns) {
      const lbId = lbByArn.get(lbArn);
      if (lbId) addEdge(lbId, tgId, 'observed', ruleLabelByLbTg.get(`${lbArn}|${str(t.resource_id)}`));
      const rules: FlowRule[] | undefined = !lbId ? undefined
        : lbCatchAll.has(lbArn) ? [{ priority: 'default', paths: [], hosts: [], other: true }]
        : unorderedLbs.has(lbArn) ? undefined : rulesByLbTg.get(`${lbArn}|${str(t.resource_id)}`);
      const e = rules ? edgeById.get(`${lbId}->${tgId}`) : undefined;
      if (e && !e.rules) e.rules = rules;
      // A synced TG that forward rules only ever give weight 0 receives no requests (blue/green standby).
      if (lbId && !rules && !lbCatchAll.has(lbArn) && zeroWeightTgs.get(lbArn)?.has(str(t.resource_id))
        && !forwardTgs.get(lbArn)?.has(str(t.resource_id))) {
        const z = edgeById.get(`${lbId}->${tgId}`);
        if (z && !z.rules) z.receivesNothing = true;
      }
    }

    // GROUP targets by resolved workload: an ASG / EKS replicas / ECS tasks behind a TG are ONE
    // workload differing only by IP — collapse them into a single node with the member IPs listed
    // (scales to 100s of replicas without a per-IP node blow-up). A single target keeps its old
    // per-target shape (label/id/port) so 1:1 cases render exactly as before.
    const thds = arr(t.target_health_descriptions);
    const ttype = str(t.target_type);
    interface Grp { key: string; groupLabel: string; resolved: string; meta: Record<string, unknown>; members: { id: string; port: unknown; health: string; label: string; pod?: string; namespace?: string; workload?: string }[] }
    const groups = new Map<string, Grp>();
    thds.forEach((thd, i) => {
      const target = (thd.Target && typeof thd.Target === 'object') ? (thd.Target as Row) : {};
      const health = (thd.TargetHealth && typeof thd.TargetHealth === 'object') ? (thd.TargetHealth as Row) : {};
      const targetId = str(target.Id) || `unknown-${i}`;
      // group key + the per-member label + (for multi) the group label. Resolve instance→EC2,
      // lambda→function, ip→EKS/ECS workload.
      let key = 'ip', mlabel = targetId, groupLabel = 'targets', resolved = '', meta: Record<string, unknown> = {};
      if (ttype === 'instance') { resolved = ec2ById.has(targetId) ? 'ec2' : ''; key = 'ec2'; mlabel = ec2ById.get(targetId) || targetId; groupLabel = 'EC2 instances'; }
      else if (ttype === 'lambda') {
        // A Lambda target may be registered by alias/version ARN (`…:function:name:live`): resolve the function itself.
        const fn = lambdaArnFromIntegration(targetId) ?? targetId, qualifier = fn !== targetId ? targetId.slice(fn.length + 1) : '';
        resolved = lambdaByArn.has(fn) ? 'lambda' : ''; key = `lambda:${targetId}`;
        mlabel = lambdaByArn.has(fn) ? `${lambdaByArn.get(fn)}${qualifier ? `:${qualifier}` : ''}` : targetId; groupLabel = mlabel;
      } else if (ttype === 'alb') {
        // An `alb` target group (NLB in front of an ALB) registers the ALB itself: Target.Id is the ALB ARN.
        const lbNode = lbByArn.get(targetId);
        key = `alb:${targetId}`; mlabel = groupLabel = lbLabelByArn.get(targetId) || targetId;
        if (lbNode) resolved = 'alb'; else meta = { unresolved: true };
      }
      else if (ttype === 'ip') {
        const scopedPod = input.ipResolved?.[scopedTargetIp(str(t.region), str(t.vpc_id), targetId)];
        const pod = scopedPod !== undefined ? scopedPod : input.ipResolved?.[targetId];
        const inScope = (candidate: typeof pod) => candidate && t.region && t.vpc_id
          && ((candidate === scopedPod && candidate.resolved === 'eks')
            || (candidate.meta?.region === t.region && candidate.meta?.vpcId === t.vpc_id))
          && !(candidate.meta?.region && t.region && candidate.meta.region !== t.region)
          && !(candidate.meta?.vpcId && t.vpc_id && candidate.meta.vpcId !== t.vpc_id);
        const task = ecsByIp.get(scopedTargetIp(str(t.region), str(t.vpc_id), targetId));
        const reads = input.ownershipRead;
        const issue = reads?.targetGroup ? 'target_group_inventory_incomplete'
          : reads?.ecsTask ? 'ecs_task_inventory_incomplete'
          : reads?.subnet ? 'subnet_inventory_incomplete'
          : !reads?.configurationOnly && reads?.eksUnknown ? 'eks_inventory_incomplete'
          : !reads?.configurationOnly && (reads?.eksAccountRegions
            ? !reads.eksAccountRegions.includes(`${str(t.account_id)}|${str(t.region)}`)
            : reads?.eksRegions && !reads.eksRegions.includes(str(t.region)))
            ? 'eks_not_enumerated'
          : !reads?.configurationOnly && reads?.eksScopes?.includes(scopedTargetIp(str(t.region), str(t.vpc_id), ''))
            ? 'eks_inventory_incomplete' : undefined;
        const contradiction = pod === null || task === null
          || ecsByIp.get(scopedTargetIp(str(t.region), '', targetId)) === null
          || ecsByIp.get(scopedTargetIp('', '', targetId)) === null
          || inScope(pod) && pod?.resolved === 'eks' && inScope(task);
        const candidate = contradiction ? undefined : inScope(pod) ? pod : inScope(task) ? task : undefined;
        const r = issue ? undefined : candidate;
        if (issue || contradiction) {
          resolved = 'ambiguous'; key = `ambiguous:${issue ?? 'ownership_unverified'}`;
          meta = { ambiguity: issue ?? 'ownership_unverified' };
          if (issue === 'eks_not_enumerated' && candidate) {
            key = `context:${candidate.resolved}:${str(candidate.meta?.cluster)}/${candidate.label}`;
            mlabel = groupLabel = candidate.label;
            meta = { ...meta, ownership_evidence: 'scope_unverified',
              candidate: { ...candidate, meta: { ...candidate.meta } } };
          }
        }
        // group key includes cluster so same-named workloads in different clusters don't merge
        if (r) { resolved = r.resolved; key = `${r.resolved}:${str(r.meta?.cluster ?? '')}/${r.label}`; mlabel = r.label; groupLabel = r.label; meta = { ...r.meta }; }
        if (reads?.configurationOnly) meta.ownership_reason = 'eks_not_enumerated';
        // Neither a pod nor a task: the ENI holding this IP names its owner. Read gaps and
        // contradictions above keep precedence, so this never overrides an ambiguity verdict.
        if (!issue && !contradiction && !candidate) {
          const hit = eniOwners.resolve(str(t.region), str(t.vpc_id), targetId);
          if (hit && 'owner' in hit) {
            const o = hit.owner;
            resolved = o.kind; key = `eni:${o.kind}:${o.resourceId}`; mlabel = groupLabel = o.label;
            // Existing markers (e.g. ownership_reason) are kept, so E2E ownership vetoes still apply;
            // an inferred owner is never identity evidence for E2E correlation.
            meta = { ...meta, owner: { kind: o.kind, resourceId: o.resourceId, ...(o.arn ? { arn: o.arn } : {}) },
              ownership_source: 'eni', ownership_confidence: o.confidence, ownership_evidence: 'cached_configuration',
              ...(o.confidence === 'inferred' ? { e2e_correlation_blocked: true } : {}) };
          } else if (hit) meta = { ...meta, eni_owner_reason: hit.reason };
        }
      }
      let g = groups.get(key);
      if (!g) { g = { key, groupLabel, resolved, meta, members: [] }; groups.set(key, g); }
      g.members.push({ id: targetId, port: target.Port ?? null, health: str(health.State) || 'unknown', label: mlabel,
        ...(resolved === 'eks' ? { pod: str(meta.pod), namespace: str(meta.namespace), workload: str(meta.workload) } : {}) });
    });
    for (const g of groups.values()) {
      const total = g.members.length;
      const healthy = g.members.filter((m) => m.health === 'healthy').length;
      // aggregate state for the node color: all-healthy → healthy; any unhealthy → unhealthy; else the worst non-healthy.
      const aggHealth = total === healthy ? 'healthy' : g.members.some((m) => m.health === 'unhealthy') ? 'unhealthy' : (g.members.find((m) => m.health !== 'healthy')?.health || 'unknown');
      const single = total === 1;
      const nodeId = `target:${str(t.resource_id)}:${g.key}`;
      if (!Object.hasOwn(targetMembers, nodeId)) targetMembers[nodeId] = g.members.map(({ id, pod, namespace, workload }) => ({
        id, ...(g.resolved === 'eks' ? { pod, namespace, workload } : {}),
      }));
      addNode(nodeId, 'target', single ? g.members[0].label : `${g.groupLabel} ×${total}`, {
        targetType: ttype,
        health: aggHealth,
        ...(single ? { id: g.members[0].id, port: g.members[0].port }
                   : { count: total, healthSummary: `${healthy}/${total} healthy`,
                       // member IP[:port] list (display-capped; count stays accurate)
                       members: g.members.slice(0, TARGET_CAP).map((m) => {
                         const address = ttype === 'ip' && m.id.includes(':') ? `[${m.id}]` : m.id;
                         return m.port == null ? address : `${address}:${m.port}`;
                       }),
                       ...(g.resolved === 'eks' ? { memberIdentities: g.members.slice(0, TARGET_CAP)
                         .map(({ id, pod, namespace }) => ({ id, pod, namespace })) } : {}),
                       ...(total > TARGET_CAP ? { membersTruncated: total - TARGET_CAP } : {}) }),
        ...(g.resolved ? { resolved: g.resolved } : {}),
        ...g.meta,
        // This dates the target-group row, not independently captured task/subnet/pod evidence.
        targetCapturedAt: targetCaptureTime(t.captured_at),
        ...(input.ownershipRead?.configurationOnly || g.resolved === 'ecs' ? { ownership_evidence: 'cached_configuration' } : {}),
      });
      addEdge(tgId, nodeId);
      // An ENI-owned ELB target continues the chain into that LB (e.g. NLB → TG → ALB → TG → …).
      const owner = g.meta.owner as { kind?: string; arn?: string } | undefined;
      if ((owner?.kind === 'alb' || owner?.kind === 'nlb') && owner.arn) {
        const lbNode = lbByArn.get(owner.arn);
        if (lbNode && lbNode !== nodeId) addEdge(nodeId, lbNode);
      }
      // An `alb`-type target continues into the ALB it registers.
      if (ttype === 'alb' && g.resolved === 'alb') addEdge(nodeId, lbByArn.get(g.members[0].id)!);
    }
  }

  return { nodes, edges, targetMembers };
}

/**
 * BFS-reachable subtree from an entry node over outgoing edges. A CloudFront id yields its whole
 * downstream; an LB id yields ALB→TG→targets only (not the CF above it). null / unknown id → full graph.
 */
export function filterFromEntry(graph: FlowGraph, entryId: string | null): FlowGraph {
  if (!entryId || !graph.nodes.some((n) => n.id === entryId)) return graph;
  const out = new Map<string, FlowEdge[]>();
  for (const e of graph.edges) {
    const list = out.get(e.source);
    if (list) list.push(e); else out.set(e.source, [e]);
  }
  const keep = new Set<string>([entryId]);
  const queue = [entryId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of out.get(cur) ?? []) if (!keep.has(e.target)) { keep.add(e.target); queue.push(e.target); }
  }
  return {
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    edges: graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
  };
}
