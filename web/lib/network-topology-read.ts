// Bounded central-inventory read for the network topology projection. One statement
// (one MVCC snapshot) reads the fleet-level connection rows for every account, the
// aggregate sweep ledger for every projected type and, when VPCs are selected, their
// detail rows. Rows stay server-side: only the builder's named fields reach the response.
import { getPool } from './db';
import { DETAIL_TYPES, FLEET_TYPES, type NetLedgerRow, type NetRow, type NetTruncatedScope } from './network-topology-types';

export { DETAIL_TYPES, FLEET_TYPES };
export const FLEET_LIMIT = 20000, DETAIL_LIMIT = 8000;
const COLUMNS = 'resource_type, account_id, region, resource_id, data, captured_at';
const CONNECTION_TYPES_SQL = "'transit_gateway_attachment', 'vpc_peering_connection', 'transit_gateway'";
const STRUCTURAL_TYPES_SQL = "'subnet', 'route_table', 'internet_gateway', 'nat_gateway'";

export interface NetworkRead {
  rows: NetRow[];
  /** Either part hit its row limit. */
  truncated: boolean;
  /** The fleet part hit FLEET_LIMIT, so an absent VPC row is unknown rather than absent. */
  fleetTruncated: boolean;
  /** Selected VPC/type partitions that returned fewer rows than they hold. */
  truncatedScopes: NetTruncatedScope[];
  ledger: NetLedgerRow[];
}

const iso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;

export async function readNetworkRows(vpcIds: string[]): Promise<NetworkRead> {
  const ledgerTypes = vpcIds.length ? [...FLEET_TYPES, ...DETAIL_TYPES] : FLEET_TYPES;
  const params: unknown[] = [FLEET_TYPES];
  // Connections first so the cap trims plain VPC rows, never the links the view exists to show.
  const fleetOrder = vpcIds.length
    ? `ORDER BY CASE WHEN resource_type IN (${CONNECTION_TYPES_SQL}) THEN 0 WHEN resource_type = 'vpc' AND resource_id = ANY($3) THEN 1 ELSE 2 END, resource_type, account_id, region, resource_id`
    : `ORDER BY CASE WHEN resource_type IN (${CONNECTION_TYPES_SQL}) THEN 0 ELSE 1 END, resource_type, account_id, region, resource_id`;
  let sql = `(SELECT ${COLUMNS}, 'fleet' AS part, NULL::text AS scope_vpc, NULL::bigint AS scope_total FROM inventory_resources
    WHERE resource_type = ANY($1) ${fleetOrder} LIMIT ${FLEET_LIMIT + 1})`;
  if (vpcIds.length) {
    params.push(DETAIL_TYPES, vpcIds);
    // vpc_id alone is not unique across accounts; the builder re-scopes by account+region.
    // Structural rows (subnets, route tables, gateways) sort first so the cap trims tiles, not the
    // AZ/subnet skeleton. Within each band rows interleave round-robin over (selected VPC, type), so
    // a large VPC or an early type never starves the others, and every cut partition is named.
    const scoped = `(SELECT ${COLUMNS}, CASE WHEN data->>'vpc_id' = ANY($3) THEN data->>'vpc_id' ELSE (
          SELECT COALESCE(a->>'VpcId', a->>'vpc_id') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(data->'attachments') = 'array'
            THEN data->'attachments' ELSE '[]'::jsonb END) a
          WHERE COALESCE(a->>'VpcId', a->>'vpc_id') = ANY($3) ORDER BY 1 LIMIT 1) END AS scope_vpc
        FROM inventory_resources
        WHERE resource_type = ANY($2) AND (data->>'vpc_id' = ANY($3) OR (resource_type = 'internet_gateway' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(data->'attachments') = 'array'
            THEN data->'attachments' ELSE '[]'::jsonb END) a
          WHERE COALESCE(a->>'VpcId', a->>'vpc_id') = ANY($3))))) scoped`;
    sql += ` UNION ALL (SELECT ${COLUMNS}, 'detail' AS part, scope_vpc, scope_total FROM (
      SELECT ${COLUMNS}, scope_vpc,
        row_number() OVER (PARTITION BY scope_vpc, resource_type ORDER BY account_id, region, resource_id) AS scope_rank,
        count(*) OVER (PARTITION BY scope_vpc, resource_type) AS scope_total
      FROM ${scoped}) ranked
      ORDER BY (resource_type NOT IN (${STRUCTURAL_TYPES_SQL})), scope_rank, resource_type, scope_vpc, account_id, region, resource_id
      LIMIT ${DETAIL_LIMIT + 1})`;
    // Every selected (VPC, type) partition with its size, so a partition wholly past the cut is
    // still named. At most one row per selected VPC and detail type.
    sql += ` UNION ALL (SELECT resource_type, NULL::text, NULL::text, NULL::text, NULL::jsonb, NULL::timestamptz,
      'scope' AS part, scope_vpc, count(*) AS scope_total FROM ${scoped} GROUP BY scope_vpc, resource_type)`;
  }
  // The aggregate sweep ledger of every projected type, in the same snapshot as the rows.
  params.push(ledgerTypes);
  sql += ` UNION ALL (SELECT resource_type, account_id, NULL::text AS region, resource_type AS resource_id,
      jsonb_build_object('status', status) AS data, last_success_at AS captured_at, 'ledger' AS part,
      NULL::text AS scope_vpc, NULL::bigint AS scope_total
      FROM inventory_sync_runs WHERE account_id = 'self' AND resource_type = ANY($${params.length}))`;
  const result = await getPool().query(sql, params);
  const fleet: NetRow[] = [], detail: (NetRow & { scope: string; total: number })[] = [];
  const ledger: NetLedgerRow[] = [];
  const partitions: { vpcId: string; type: string; total: number }[] = [];
  type Raw = Omit<NetRow, 'captured_at'> & { part: string; captured_at: unknown; scope_vpc?: unknown; scope_total?: unknown };
  for (const r of result.rows as Raw[]) {
    const data = r.data && typeof r.data === 'object' ? r.data : {};
    if (r.part === 'scope') {
      partitions.push({ vpcId: typeof r.scope_vpc === 'string' ? r.scope_vpc : '', type: r.resource_type, total: Number(r.scope_total) });
      continue;
    }
    if (r.part === 'ledger') {
      ledger.push({ type: r.resource_type, status: typeof data.status === 'string' ? data.status : 'unknown', lastSuccessAt: iso(r.captured_at) });
      continue;
    }
    const row: NetRow = {
      resource_type: r.resource_type, account_id: r.account_id, region: r.region, resource_id: r.resource_id, data,
      captured_at: r.captured_at instanceof Date ? r.captured_at.toISOString() : typeof r.captured_at === 'string' ? r.captured_at : null,
    };
    if (r.part === 'detail') detail.push({ ...row, scope: typeof r.scope_vpc === 'string' ? r.scope_vpc : '', total: Number(r.scope_total) });
    else fleet.push(row);
  }
  const fleetTruncated = fleet.length > FLEET_LIMIT, detailTruncated = detail.length > DETAIL_LIMIT;
  const kept = detail.slice(0, DETAIL_LIMIT);
  const truncatedScopes: NetTruncatedScope[] = [];
  if (detailTruncated) {
    const returned = new Map<string, number>();
    for (const r of kept) returned.set(`${r.scope}|${r.resource_type}`, (returned.get(`${r.scope}|${r.resource_type}`) ?? 0) + 1);
    // Partition sizes come from the same snapshot; one that returned nothing is still named.
    for (const p of partitions) {
      if (!Number.isFinite(p.total) || (returned.get(`${p.vpcId}|${p.type}`) ?? 0) < p.total) truncatedScopes.push({ vpcId: p.vpcId, type: p.type });
    }
    truncatedScopes.sort((a, b) => a.vpcId.localeCompare(b.vpcId) || a.type.localeCompare(b.type));
  }
  return {
    rows: [...fleet.slice(0, FLEET_LIMIT), ...kept.map(({ scope: _s, total: _t, ...row }) => row)],
    truncated: fleetTruncated || detailTruncated, fleetTruncated, truncatedScopes, ledger,
  };
}
