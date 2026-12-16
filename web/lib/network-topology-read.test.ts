import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ getPool: () => ({ query }) }));
import { DETAIL_LIMIT, DETAIL_TYPES, FLEET_TYPES, readNetworkRows } from './network-topology-read';

const R = 'ap-northeast-2';
const detail = (type: string, id: string, vpc: string, total: number) => ({ resource_type: type, account_id: 'self', region: R,
  resource_id: id, data: { vpc_id: vpc }, captured_at: null, part: 'detail', scope_vpc: vpc, scope_total: String(total) });
const scope = (type: string, vpc: string, total: number) => ({ resource_type: type, account_id: null, region: null,
  resource_id: null, data: null, captured_at: null, part: 'scope', scope_vpc: vpc, scope_total: String(total) });

describe('readNetworkRows', () => {
  beforeEach(() => query.mockReset().mockResolvedValue({ rows: [] }));

  it('reads the aggregate sweep ledger of every projected type in the same statement', async () => {
    query.mockResolvedValue({ rows: [
      { resource_type: 'subnet', account_id: 'self', region: null, resource_id: 'subnet', data: { status: 'failed' },
        captured_at: new Date('2026-12-15T10:00:00Z'), part: 'ledger', scope_vpc: null, scope_total: null },
      { resource_type: 'vpc', account_id: 'self', region: null, resource_id: 'vpc', data: {}, captured_at: null, part: 'ledger' },
    ] });
    const out = await readNetworkRows(['vpc-aaaaaaaa']);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("FROM inventory_sync_runs WHERE account_id = 'self' AND resource_type = ANY($4)");
    expect(params[3]).toEqual([...FLEET_TYPES, ...DETAIL_TYPES]);
    expect(out.ledger).toEqual([
      { type: 'subnet', status: 'failed', lastSuccessAt: '2026-12-15T10:00:00.000Z' },
      { type: 'vpc', status: 'unknown', lastSuccessAt: null },
    ]);
    // Ledger rows never reach the builder as inventory rows.
    expect(out.rows).toEqual([]);
  });

  it('names each selected VPC and type the detail cap cut, and strips the helper columns', async () => {
    // a: 7990 ALBs returned of 9000; b: 10 subnets complete; the cut row is b's first EC2, so b/ec2 returned none.
    const rows = [
      ...Array.from({ length: 7990 }, (_, i) => detail('alb', `alb-${i}`, 'vpc-aaaaaaaa', 9000)),
      ...Array.from({ length: 10 }, (_, i) => detail('subnet', `subnet-${i}`, 'vpc-bbbbbbbb', 10)),
      detail('ec2', 'i-0', 'vpc-bbbbbbbb', 3),
      scope('alb', 'vpc-aaaaaaaa', 9000), scope('subnet', 'vpc-bbbbbbbb', 10), scope('ec2', 'vpc-bbbbbbbb', 3),
    ];
    query.mockResolvedValue({ rows });
    const out = await readNetworkRows(['vpc-aaaaaaaa', 'vpc-bbbbbbbb']);
    expect(out.truncated).toBe(true);
    expect(out.fleetTruncated).toBe(false);
    expect(out.rows).toHaveLength(DETAIL_LIMIT);
    expect(out.truncatedScopes).toEqual([{ vpcId: 'vpc-aaaaaaaa', type: 'alb' }, { vpcId: 'vpc-bbbbbbbb', type: 'ec2' }]);
    expect(Object.keys(out.rows[0]).sort()).toEqual(['account_id', 'captured_at', 'data', 'region', 'resource_id', 'resource_type']);
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain('row_number() OVER (PARTITION BY scope_vpc, resource_type');
    expect(sql).toContain('count(*) OVER (PARTITION BY scope_vpc, resource_type) AS scope_total');
  });

  it('names a partition wholly past the cut, even when structural rows alone fill the cap', async () => {
    // 8001 subnets fill the cap, so no tile row of either VPC is returned at all.
    const rows = [
      ...Array.from({ length: 8001 }, (_, i) => detail('subnet', `subnet-${i}`, 'vpc-aaaaaaaa', 8100)),
      scope('subnet', 'vpc-aaaaaaaa', 8100), scope('ec2', 'vpc-aaaaaaaa', 40), scope('rds', 'vpc-bbbbbbbb', 2),
    ];
    query.mockResolvedValue({ rows });
    const out = await readNetworkRows(['vpc-aaaaaaaa', 'vpc-bbbbbbbb']);
    expect(out.truncatedScopes).toEqual([{ vpcId: 'vpc-aaaaaaaa', type: 'ec2' }, { vpcId: 'vpc-aaaaaaaa', type: 'subnet' },
      { vpcId: 'vpc-bbbbbbbb', type: 'rds' }]);
    // Partition-size rows never reach the builder as inventory rows.
    expect(out.rows).toHaveLength(DETAIL_LIMIT);
    expect(out.rows.every(r => r.resource_type === 'subnet')).toBe(true);
    expect(String(query.mock.calls[0][0])).toContain("'scope' AS part, scope_vpc, count(*) AS scope_total");
  });

  it('reports no truncated scope when only the fleet part was cut', async () => {
    const fleet = Array.from({ length: 20001 }, (_, i) => ({ resource_type: 'vpc', account_id: 'self', region: R,
      resource_id: `vpc-${String(i).padStart(8, '0')}`, data: {}, captured_at: null, part: 'fleet' }));
    query.mockResolvedValue({ rows: [...fleet, detail('ec2', 'i-0', 'vpc-aaaaaaaa', 1)] });
    const out = await readNetworkRows(['vpc-aaaaaaaa']);
    expect(out).toMatchObject({ truncated: true, fleetTruncated: true, truncatedScopes: [] });
    expect(out.rows).toHaveLength(20001);
  });

  it('reads the fleet ledger only when no VPC is selected', async () => {
    await readNetworkRows([]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain('LIMIT 8001');
    expect(params).toEqual([FLEET_TYPES, FLEET_TYPES]);
  });
});
