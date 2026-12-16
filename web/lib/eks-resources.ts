// Client-safe K8s resource types + pure parsing/aggregation.
// CRITICAL: this module must have NO server-only imports (no node:https, no @aws-sdk).
// eks-incluster.ts (server) imports from here; 'use client' pages import from here too,
// so the browser bundle never pulls in the server STS/HTTPS code.

export interface NodeCondition {
  type: string;
  status: string;
  reason: string;
  message: string;
}

export interface NodeTaint {
  key: string;
  value: string;
  effect: string;
}

export interface NodeRow {
  name: string; status: string; roles: string; version: string; instanceType: string; zone: string; age: string;
  // capacity/allocatable: cpu in cores, memory in MiB (0 when the API didn't report it).
  cpuCapacity: number; cpuAllocatable: number; memCapacity: number; memAllocatable: number;
  // ephemeral-storage capacity/allocatable in MiB (0 when the API didn't report it).
  diskCapacity: number; diskAllocatable: number;
  // Detail-only metadata for node drilldowns. Secrets are never included here.
  labels?: Record<string, string>;
  taints?: NodeTaint[];
  conditions?: NodeCondition[];
  /** v1 parity (node capacity card): the node's pod CIDR + creation timestamp. */
  podCIDR?: string;
  createdAt?: string;
  /** 'aws-api' = EC2/node-group view for a member cluster whose AmazonEKSViewPolicy entry
   *  cannot read the Kubernetes nodes API: no kubelet conditions/labels/taints, and the
   *  allocatable fields mirror instance-type capacity as an upper bound only — they are NOT
   *  kubelet allocatable, so reserved-% math must exclude these rows. Absent = nodes API. */
  source?: 'aws-api';
  instanceId?: string;
  /** aws-api rows whose instance type could not be resolved: capacity is unknown, not zero. */
  capacityUnknown?: boolean;
}
/** True for an EC2/node-group (AWS-API) node row — it has no kubelet Ready/Pressure data. */
export const isAwsApiNode = (n?: Pick<NodeRow, 'source'> | null): boolean => n?.source === 'aws-api';

/** Ready text: the kubelet status, or "EC2 running · Ready unknown" for an EC2/node-group row. */
export function nodeReadyText(n: Pick<NodeRow, 'status' | 'source'>): string {
  return isAwsApiNode(n) ? `${n.status} · Ready unknown` : n.status;
}

/** Fleet node counts with provenance: `nodesReady` is null (unknown) for an 'aws-api' cluster. */
export interface FleetNodeCountsLike {
  counts: { nodes: number; nodesReady: number | null; ec2Running?: number };
  nodesSource?: 'aws-api';
}
export interface FleetNodeTotals { k8sNodes: number; ready: number; ec2Nodes: number; ec2Running: number }

/** Sum fleet node counts, keeping EC2/node-group (no Ready condition) clusters separate. */
export function fleetNodeTotals(clusters: FleetNodeCountsLike[]): FleetNodeTotals {
  const t: FleetNodeTotals = { k8sNodes: 0, ready: 0, ec2Nodes: 0, ec2Running: 0 };
  for (const c of clusters) {
    if (c.nodesSource === 'aws-api' || c.counts.nodesReady == null) {
      t.ec2Nodes += c.counts.nodes;
      t.ec2Running += c.counts.ec2Running ?? 0;
    } else {
      t.k8sNodes += c.counts.nodes;
      t.ready += c.counts.nodesReady;
    }
  }
  return t;
}

/** "3/4 ready", "EC2 running 2 · Ready unknown", or both joined — never "0/N ready" for EC2 views. */
export function formatFleetNodeReady(t: FleetNodeTotals): string {
  const parts: string[] = [];
  if (t.k8sNodes > 0 || t.ec2Nodes === 0) parts.push(`${t.ready}/${t.k8sNodes} ready`);
  if (t.ec2Nodes > 0) parts.push(`EC2 running ${t.ec2Running} · Ready unknown`);
  return parts.join(' · ');
}

export interface PodRow {
  name: string; namespace: string; status: string; node: string; restarts: number; age: string;
  // summed container requests: cpu in cores, memory in MiB, ephemeral-storage in MiB.
  cpuRequest: number; memRequest: number; diskRequest: number;
  // for topology: pod IP (matches an ALB/NLB target IP) + owning workload (Deployment/etc.).
  podIP?: string; workload?: string;
  // Owner-kind workload identity `<Kind>/<name>` (eks-incluster.ts podWorkloadKey): the service graph's
  // join key. `workload` stays the display/join name of the other topology views.
  workloadKey?: string;
  uid?: string; podIPs?: string[]; hostNetwork?: boolean; createdAt?: string;
  controller?: { uid: string; name: string; kind: string };
  // v1 node-detail parity (gap L226): the pod's service account ('' when the API omits it).
  serviceAccount?: string;
  // metadata.labels (gap L229): the Service-selector join side. Non-secret metadata; omitted
  // when empty.
  labels?: Record<string, string>;
}

/** Parse a K8s CPU quantity to cores: "8"→8, "7910m"→7.91, ""/null→0. */
export function parseCpuCores(cpu: unknown): number {
  if (cpu == null || cpu === '') return 0;
  const s = String(cpu).trim();
  if (s.endsWith('m')) return (parseFloat(s) || 0) / 1000;
  return parseFloat(s) || 0;
}

/**
 * Parse a K8s memory quantity to MiB: "32986188Ki"→32213, "512Mi"→512, "2Gi"→2048.
 * K8s quantity semantics (P4 gate: codex): binary suffixes (Ki/Mi/Gi/Ti) are
 * 1024-based, decimal suffixes (k/K/M/G/T) are 1000-based BYTES, and a bare
 * number is plain BYTES — not MiB. ""/null/unparseable → 0.
 */
export function parseMem(mem: unknown): number {
  if (mem == null || mem === '') return 0;
  const s = String(mem).trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(Ki|Mi|Gi|Ti|k|K|M|G|T)?$/);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  const MI = 1024 * 1024;
  switch (m[2] ?? '') {
    case 'Ki': return Math.round(v / 1024);
    case 'Mi': return Math.round(v);
    case 'Gi': return Math.round(v * 1024);
    case 'Ti': return Math.round(v * 1024 * 1024);
    case 'k': case 'K': return Math.round((v * 1e3) / MI);
    case 'M': return Math.round((v * 1e6) / MI);
    case 'G': return Math.round((v * 1e9) / MI);
    case 'T': return Math.round((v * 1e12) / MI);
    default: return Math.round(v / MI); // bare quantity = bytes
  }
}

export interface NodeResourceAgg {
  name: string;
  instanceType: string;
  cpuAllocatable: number; cpuRequest: number; cpuPct: number;
  memAllocatable: number; memRequest: number; memPct: number;
  diskAllocatable: number; diskRequest: number; diskPct: number;
  podCount: number;
}

/** Terminal phases hold no scheduler reservation (Succeeded/Failed — kubectl parity). */
export function isTerminalPodPhase(status: unknown): boolean {
  return status === 'Succeeded' || status === 'Failed';
}

/**
 * Aggregate pod requests per node against node allocatable.
 * Pods are matched to a node by PodRow.node === NodeRow.name. reqPct is clamped 0..100
 * (0 when allocatable is 0/unknown). Nodes with no scheduled pods report zeros.
 */
/** Pods scheduled on a node: by name, and for EC2-view rows also by instance id (some
 *  clusters name nodes by instance id while the EC2 view names them by private DNS). */
export function nodePodKeys(n: NodeRow): string[] {
  return [n.name, ...(n.source === 'aws-api' && n.instanceId ? [n.instanceId] : [])].filter(Boolean);
}

export function aggregateNodeResources(nodes: NodeRow[], pods: PodRow[]): NodeResourceAgg[] {
  const byNode = new Map<string, { cpu: number; mem: number; disk: number; count: number }>();
  for (const p of pods) {
    if (!p.node) continue;
    // Terminal pods keep spec.nodeName + requests but release the reservation — including
    // them overstates Requested on Job/CronJob-churning clusters (kubectl describe node
    // excludes them). The scheduler-reservation claim requires the same exclusion.
    if (isTerminalPodPhase(p.status)) continue;
    const e = byNode.get(p.node) ?? { cpu: 0, mem: 0, disk: 0, count: 0 };
    e.cpu += p.cpuRequest || 0;
    e.mem += p.memRequest || 0;
    e.disk += p.diskRequest || 0;
    e.count += 1;
    byNode.set(p.node, e);
  }
  const pct = (req: number, alloc: number) => (alloc > 0 ? Math.min(100, Math.round((req / alloc) * 100)) : 0);
  // EC2-view rows carry no kubelet allocatable (it mirrors capacity, or is unknown), so they
  // are excluded here: a reserved-% over them would read as "fully free".
  return nodes.filter((n) => n.source !== 'aws-api').map((n) => {
    const e = byNode.get(n.name) ?? { cpu: 0, mem: 0, disk: 0, count: 0 };
    return {
      name: n.name,
      instanceType: n.instanceType,
      cpuAllocatable: n.cpuAllocatable, cpuRequest: e.cpu, cpuPct: pct(e.cpu, n.cpuAllocatable),
      memAllocatable: n.memAllocatable, memRequest: e.mem, memPct: pct(e.mem, n.memAllocatable),
      diskAllocatable: n.diskAllocatable, diskRequest: e.disk, diskPct: pct(e.disk, n.diskAllocatable),
      podCount: e.count,
    };
  });
}

/**
 * Count nodes per instanceType, blank → 'unknown', sorted by count desc
 * (ties broken by type name for stable output).
 */
export function instanceTypeDistribution(nodes: NodeRow[]): { type: string; count: number }[] {
  const m = new Map<string, number>();
  for (const n of nodes) {
    const type = n.instanceType || 'unknown';
    m.set(type, (m.get(type) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}
