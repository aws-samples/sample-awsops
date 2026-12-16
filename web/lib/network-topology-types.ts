// Client-safe types for the cross-account network topology projection
// (lib/network-topology.ts builds it; app/api/network-topology serves it).

export type NetKind = 'account' | 'region' | 'vpc' | 'az' | 'subnet' | 'tgw' | 'external'
  | 'igw' | 'nat' | 'vpce' | 'ec2' | 'alb' | 'nlb' | 'rds' | 'rds_proxy' | 'lambda' | 'more';
export type SubnetTier = 'public' | 'private' | 'unknown';

export interface NetNode {
  id: string; kind: NetKind; parent: string | null; label: string; sub?: string;
  accountId: string; region: string; resourceId?: string; tier?: SubnetTier;
  state?: string; count?: number; vpcKey?: string; outOfScope?: boolean;
  /** external VPC stubs only: true = the VPC has an inventory row and can be expanded; false =
   *  no row; absent = unknown because the fleet read was cut by its row limit. */
  inInventory?: boolean;
  /** external stubs for a non-VPC TGW attachment (peering, vpn, direct-connect-gateway, connect …). */
  attachmentType?: string;
}

/** Configuration relationships only; an edge never certifies routing or reachability. */
export interface NetEdge {
  id: string; kind: 'tgw' | 'peering'; source: string; target: string;
  recordId: string; crossAccount: boolean;
}

/** Aggregate inventory sweep ledger (account `self` job row) for one projected resource type. */
export interface NetCollectionSource {
  type: string;
  status: 'succeeded' | 'failed' | 'partial' | 'running' | 'missing' | 'unknown';
  lastSuccessAt: string | null;
  /** No success yet, or the last success is older than the inventory staleness threshold. */
  stale: boolean;
}

/** A selected VPC/type whose detail rows were cut by the read limit. */
export interface NetTruncatedScope { vpcId: string; type: string }

export interface NetworkTopology {
  level: 'fleet' | 'detail'; nodes: NetNode[]; edges: NetEdge[];
  omitted: { inactive: number; conflicting: number; resourcesCapped: number; stubsCapped: number };
  truncated: boolean; capturedAt: string | null;
  /** Detail-read cuts by selected VPC and type (empty when nothing was cut or the cut was fleet-only). */
  truncatedScopes: NetTruncatedScope[];
  /** Sweep ledger state for every projected type; any non-succeeded or stale entry is a gap. */
  collection: NetCollectionSource[];
}

export interface NetRow {
  resource_type: string; account_id: string; region: string | null;
  resource_id: string; data: Record<string, unknown>; captured_at?: string | null;
}

/** Aggregate (account `self`) job-ledger row of one projected type, as read alongside the rows. */
export interface NetLedgerRow { type: string; status: string; lastSuccessAt: string | null }

export const FLEET_TYPES = ['vpc', 'transit_gateway', 'transit_gateway_attachment', 'vpc_peering_connection'];
export const DETAIL_TYPES = ['subnet', 'route_table', 'internet_gateway', 'nat_gateway', 'vpc_endpoint', 'ec2', 'alb', 'nlb', 'rds', 'rds_proxy', 'lambda'];

export interface NetworkSelection { accounts: string[] | '__all__'; vpcs: string[] }

export const MAX_DETAIL_VPCS = 4;
export const MAX_TILES_PER_SUBNET = 12;
/** Detail mode: out-of-scope stubs drawn per Transit Gateway; the rest count in omitted.stubsCapped. */
export const MAX_STUBS_PER_TGW = 24;
