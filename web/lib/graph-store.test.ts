import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { rebuildGraph, rebuildInfraGraph, fitInfraGraph, GRAPH_LIMITS } from './graph-store';
import { INFRA_TYPES } from './graph-inventory';

// ADR-010[legacy 043] Step 1 — Task 1: the topology_graph migration exists and declares the expected shape.
const MIG_DIR = join(process.cwd(), '..', 'terraform', 'foundation', 'migrations');

describe('topology_graph migration', () => {
  const file = readdirSync(MIG_DIR).find((f) => f.endsWith('_topology_graph.sql'));
  it('exists', () => { expect(file, 'topology_graph migration present').toBeTruthy(); });

  it('declares topology_nodes + topology_edges with the upsert keys + indexes', () => {
    const sql = readFileSync(join(MIG_DIR, file!), 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS topology_nodes/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS topology_edges/);
    expect(sql).toMatch(/PRIMARY KEY \(account_id, id\)/);              // node upsert key
    expect(sql).toMatch(/UNIQUE \(account_id, source, target, rel\)/);  // edge upsert key
    expect(sql).toMatch(/confidence/);                                  // observed|inferred carried
    expect(sql).toMatch(/run_id/);                                      // mark-sweep stamp
    expect(sql).toMatch(/topology_edges_source_idx/);
    expect(sql).toMatch(/topology_edges_target_idx/);
  });
});

// ADR-010[legacy 043] Step 2 — Task 1: the class-namespace migration (flow|infra) on the graph tables.
describe('topology_class migration', () => {
  const file = readdirSync(MIG_DIR).find((f) => f.endsWith('_topology_class.sql'));
  it('exists', () => { expect(file, 'topology_class migration present').toBeTruthy(); });

  it('adds class to both tables and puts class in the node PK + edge UNIQUE', () => {
    const sql = readFileSync(join(MIG_DIR, file!), 'utf8');
    expect(sql).toMatch(/ALTER TABLE topology_nodes ADD COLUMN IF NOT EXISTS class/);
    expect(sql).toMatch(/ALTER TABLE topology_edges ADD COLUMN IF NOT EXISTS class/);
    expect(sql).toMatch(/PRIMARY KEY \(account_id, id, class\)/);                   // node sweep is class-correct
    expect(sql).toMatch(/UNIQUE \(account_id, source, target, rel, class\)/);       // edge sweep is class-correct
    expect(sql).toMatch(/topology_edges_class_source_idx/);                         // traversal index
  });
});

function mockPool(invRows: unknown[]) {
  const calls: string[] = [];
  const params: unknown[][] = [];
  const finishedAt = new Date(Date.now() - 1000).toISOString();
  const resourceRows = (invRows as Record<string, unknown>[]).map(row => ({
    ...row, account_id: 'self', captured_at: row.captured_at ?? new Date().toISOString(),
  }));
  const types = ['route53', 'cloudfront', 'alb', 'nlb', 'target_group', 'waf', 'ec2', 'lambda',
    'ecs_task', 's3', 'subnet', 'apigatewayv2_api', 'apigatewayv2_integration', 'cloudfront_vpc_origin',
    ...INFRA_TYPES, ...resourceRows.map(row => (row as Record<string, unknown>).resource_type)];
  const snapshot = { inventory: resourceRows, runs: invRows.length ? [...new Set(types)].map(type => ({
    account_id: 'self', resource_type: type, status: 'succeeded', unknown_attribute_count: 0, version: 'fixture-run-v1',
    row_count: resourceRows.filter(row => (row as Record<string, unknown>).resource_type === type).length,
    started_at: finishedAt, finished_at: finishedAt, last_success_at: finishedAt,
  })) : [] };
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn((sql: string, p?: unknown[]) => {
      calls.push(String(sql)); if (p) params.push(p);
      const rows = sql.includes('to_regclass') ? [{ ready: true }]
        : sql.includes('pg_try_advisory') ? [{ acquired: true }]
        : sql.includes('UNION SELECT') ? [{ account_id: 'self' }]
        : sql.includes('WITH bounded') ? resourceRows
        : sql.includes('FROM inventory_sync_runs') ? snapshot.runs
        : sql.includes('FROM inventory_snapshots') ? snapshot.runs.map(run => ({
          resource_type: run.resource_type, resource_count: run.row_count, captured_at: run.finished_at }))
        : sql.includes('count(*)::int AS count') ? snapshot.runs.map(run => ({ resource_type: run.resource_type, count: run.row_count })) : [];
      return Promise.resolve({ rows, rowCount: 1 });
    }),
    release: vi.fn(),
  });
  const pool = {
    query: vi.fn(() => Promise.resolve({ rows: [{ ready: true }] })),
    connect: vi.fn(() => Promise.resolve(client)),
  };
  return { pool, client, calls, params };
}

describe('rebuildGraph', () => {
  it.each([['instance', 'i-cache'], ['ip', '10.0.1.10'], ['lambda', 'arn:lambda:cache']])(
    'tags every materialized %s target as cached configuration', async (type, id) => {
      const { pool, client } = mockPool([
        { resource_type: 'target_group', resource_id: 'tg-cache', region: 'us-east-1',
          data: { target_type: type, vpc_id: 'vpc-cache', target_health_descriptions: [{ Target: { Id: id } }] } },
      ]);
      await rebuildGraph(pool as never, 'CACHED_TARGET');
      const nodes = client.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO topology_nodes'))
        .flatMap(([, params]) => JSON.parse(String(params?.[3])));
      expect(nodes.find(node => node.kind === 'target').meta).toMatchObject({
        targetType: type, ownership_evidence: 'cached_configuration',
      });
    },
  );

  it('materializes ECS scope from the account-scoped synced subnet rows it actually requests', async () => {
    const inventory = [
      { resource_type: 'target_group', resource_id: 'tg-b', region: 'us-east-1', captured_at: new Date('2026-09-11T10:00:00Z'), data: {
        resource_id: 'spoofed', region: 'us-west-2',
        target_type: 'ip', vpc_id: 'vpc-b', target_health_descriptions: [{ Target: { Id: '10.0.1.10' } }],
      } },
      { resource_type: 'ecs_task', resource_id: 'task-b', region: 'us-east-1', captured_at: '2020-01-01T00:00:00Z', data: {
        cluster_arn: 'cluster/b', last_status: 'RUNNING', task_group: 'service:orders', attachments: [{ Details: [
          { Name: 'subnetId', Value: 'subnet-b' }, { Name: 'privateIPv4Address', Value: '10.0.1.10' },
        ] }],
      } },
      { resource_type: 'subnet', resource_id: 'subnet-b', region: 'us-east-1', data: { vpc_id: 'vpc-b' } },
    ];
    const { pool, client } = mockPool(inventory);
    await rebuildGraph(pool as never, 'ECS_SCOPE');
    const written = client.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO topology_nodes'))
      .flatMap(([, params]) => JSON.parse(String(params?.[3])));
    const target = written.find(node => node.kind === 'target');
    expect(target.label).toBe('orders');
    expect(target.id).toContain('tg-b');
    expect(target.meta).not.toHaveProperty('capturedAt');
    expect(target.meta).toMatchObject({
      resolved: 'ecs', region: 'us-east-1', vpcId: 'vpc-b', subnetId: 'subnet-b',
      ownership_evidence: 'cached_configuration', targetCapturedAt: '2026-09-11T10:00:00.000Z',
    });
  });

  const inv = [
    { resource_type: 'alb', resource_id: 'web', region: 'r', data: { arn: 'arn:alb', dns_name: 'x.elb.amazonaws.com' } },
    { resource_type: 'target_group', resource_id: 'arn:tg', region: 'r', data: { target_group_name: 'tg', target_type: 'ip', load_balancer_arns: ['arn:alb'], target_health_descriptions: [{ Target: { Id: '10.0.0.1' }, TargetHealth: { State: 'healthy' } }] } },
  ];

  it('publishes graph with batched upserts and an account/class-scoped sweep', async () => {
    const { pool, calls } = mockPool(inv);
    const res = await rebuildGraph(pool as never, 'RUN1');
    expect(calls[0]).toContain('BEGIN');
    expect(calls.some((s) => s.includes('pg_try_advisory_xact_lock'))).toBe(true);
    expect(calls.some((s) => s.includes('INSERT INTO topology_nodes') && s.includes('ON CONFLICT(account_id,id,class)'))).toBe(true);
    expect(calls.some((s) => s.includes('INSERT INTO topology_edges') && s.includes('ON CONFLICT(account_id,source,target,rel,class)'))).toBe(true);
    // class-scoped mark-sweep (class = $1 AND run_id <> $2) — never wipes the other class's rows
    expect(calls.some((s) => s.includes('DELETE FROM topology_edges') && s.includes('account_id=$1 AND class=$2 AND run_id<>$3'))).toBe(true);
    expect(calls.some((s) => s.includes('DELETE FROM topology_nodes') && s.includes('account_id=$1 AND class=$2 AND run_id<>$3'))).toBe(true);
    expect(calls.at(-1)).toContain('COMMIT');
    expect(res.nodes).toBeGreaterThan(0);
    expect(res.edges).toBeGreaterThan(0);
  });

  it("writes class='flow'", async () => {
    const { pool, params } = mockPool(inv);
    await rebuildGraph(pool as never, 'RUN1');
    expect(params.some((p) => p.includes('flow'))).toBe(true);
    expect(params.some((p) => p.includes('infra'))).toBe(false);
  });

  it('preserves the last-good graph on an empty/failed inventory read (NO sweep)', async () => {
    // empty inventory → empty build. Sweeping now would wipe the last-good materialized graph,
    // so rebuildGraph must skip the destructive delete entirely. (consensus gate MAJOR finding)
    const { pool, calls } = mockPool([]);
    const res = await rebuildGraph(pool as never, 'RUN_EMPTY');
    expect(res.nodes).toBe(0);
    expect(res.edges).toBe(0);
    expect(calls.some((s) => s.includes('DELETE FROM topology_edges'))).toBe(false);
    expect(calls.some((s) => s.includes('DELETE FROM topology_nodes'))).toBe(false);
  });

  it('rolls back on a write error and releases the client', async () => {
    const { pool, client } = mockPool(inv);
    const read = client.query.getMockImplementation()!;
    client.query.mockImplementation((sql: string, p?: unknown[]) => {
      if (String(sql).includes('INSERT INTO topology_nodes')) return Promise.reject(new Error('boom'));
      return read(sql, p);
    });
    await expect(rebuildGraph(pool as never, 'RUN2')).resolves.toMatchObject({ failed: 1, failureCode: 'unknown' });
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('ROLLBACK'));
    expect(client.release).toHaveBeenCalled();
  });
});

describe('rebuildInfraGraph', () => {
  const inv = [
    { resource_type: 'vpc', resource_id: 'vpc-1', region: 'r', data: { tags: { Name: 'mgmt-vpc' } } },
    { resource_type: 'security_group', resource_id: 'sg-1', region: 'r', data: { group_name: 'web-sg' } },
    { resource_type: 'alb', resource_id: 'my-lb', region: 'r', data: { vpc_id: 'vpc-1', security_groups: [{ GroupId: 'sg-1' }] } },
  ];

  it("upserts class='infra' with the class-scoped sweep (never wipes flow rows)", async () => {
    const { pool, calls, params } = mockPool(inv);
    const res = await rebuildInfraGraph(pool as never, 'RUNI');
    expect(params.some((p) => p.includes('infra'))).toBe(true);
    expect(params.some((p) => p.includes('flow'))).toBe(false);
    expect(calls.some((s) => s.includes('DELETE FROM topology_edges') && s.includes('account_id=$1 AND class=$2 AND run_id<>$3'))).toBe(true);
    expect(res.edges).toBeGreaterThan(0);
  });

  it('preserves the last-good infra graph on an empty/failed inventory (NO sweep)', async () => {
    const { pool, calls } = mockPool([]);
    const res = await rebuildInfraGraph(pool as never, 'RUNI2');
    expect(res.nodes).toBe(0);
    expect(calls.some((s) => s.includes('DELETE FROM topology_'))).toBe(false);
  });
});

describe('infra optional families and the publication bound', () => {
  const node = (id: string, kind = 'ec2') => ({ id, kind });
  const edge = (source: string, target: string, rel: string) => ({ source, target, rel });
  const placement = (n: number) => Array.from({ length: n }, (_, i) => edge(`ec2:i-${i}`, 'vpc:v', 'infra:in_vpc'));

  it('returns a graph that already fits unchanged', () => {
    const graph = { nodes: [node('vpc:v', 'vpc')], edges: [...placement(3), edge('sg:a', 'sg:b', 'infra:sg_allows')] };
    expect(fitInfraGraph(graph)).toEqual({ ...graph, omitted: [] });
  });

  it('drops SG-reference edges first, then structural VPC edges, never placement', () => {
    const sgAllows = Array.from({ length: 3000 }, (_, i) => edge(`sg:a${i}`, 'sg:b', 'infra:sg_allows'));
    const structure = Array.from({ length: 2000 }, (_, i) => edge(`subnet:s${i}`, 'vpc:v', 'infra:belongs_to_vpc'));
    const onlySg = fitInfraGraph({ nodes: [], edges: [...placement(6000), ...sgAllows] });
    expect(onlySg.omitted).toEqual(['sg_allows']);
    expect(onlySg.edges).toHaveLength(6000);
    const both = fitInfraGraph({ nodes: [], edges: [...placement(7000), ...sgAllows, ...structure] });
    expect(both.omitted).toEqual(['sg_allows', 'vpc_structure']);
    expect(both.edges.every(e => e.rel === 'infra:in_vpc')).toBe(true);
  });

  it('drops placement-enrichment nodes and their edges last', () => {
    const nodes = [...Array.from({ length: 3900 }, (_, i) => node(`ec2:i-${i}`)),
      ...Array.from({ length: 200 }, (_, i) => node(`opensearch:d${i}`, 'opensearch'))];
    const edges = [edge('opensearch:d0', 'vpc:v', 'infra:in_vpc'), ...placement(2)];
    const fitted = fitInfraGraph({ nodes, edges });
    // The graph had no SG-reference or structural edges, so only the enrichment family is reported.
    expect(fitted.omitted).toEqual(['placement_enrichment']);
    expect(fitted.nodes).toHaveLength(3900);
    expect(fitted.edges).toEqual(placement(2));
  });

  it('publishes the placement graph instead of withholding it when SG references overflow the bound', async () => {
    // 100 groups that each admit every other group: 9,900 directed SG-reference edges.
    const ids = Array.from({ length: 100 }, (_, i) => `sg-${String(i).padStart(3, '0')}`);
    const inv = [{ resource_type: 'vpc', resource_id: 'vpc-1', region: 'r', data: { owner_id: '111111111111' } },
      ...ids.map(id => ({ resource_type: 'security_group', resource_id: id, region: 'r', data: {
        group_id: id, vpc_id: 'vpc-1', owner_id: '111111111111',
        ip_permissions: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443,
          UserIdGroupPairs: ids.filter(peer => peer !== id).map(peer => ({ GroupId: peer, UserId: '111111111111' })) }],
      } }))];
    expect(ids.length * (ids.length - 1)).toBeGreaterThan(GRAPH_LIMITS.edges);
    const { pool, client } = mockPool(inv);
    const res = await rebuildInfraGraph(pool as never, 'FIT_INFRA');
    expect(res.reasons).not.toContain('graph_limit');
    expect(res.published).toBe(1);
    const edges = client.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO topology_edges'))
      .flatMap(([, params]) => JSON.parse(String(params?.[3])));
    expect(edges.some(e => e.rel === 'infra:sg_allows')).toBe(false);
    expect(edges.filter(e => e.rel === 'infra:belongs_to_vpc')).toHaveLength(100);
  });

  it('writes SG-reference rule labels as infra edge metadata', async () => {
    const inv = [{ resource_type: 'vpc', resource_id: 'vpc-1', region: 'r', data: {} },
      { resource_type: 'security_group', resource_id: 'sg-a', region: 'r', data: { group_id: 'sg-a', vpc_id: 'vpc-1' } },
      { resource_type: 'security_group', resource_id: 'sg-b', region: 'r', data: { group_id: 'sg-b', vpc_id: 'vpc-1',
        ip_permissions: [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [{ GroupId: 'sg-a' }] }] } }];
    const { pool, client } = mockPool(inv);
    await rebuildInfraGraph(pool as never, 'META_INFRA');
    const insert = client.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO topology_edges'));
    expect(String(insert?.[0])).toContain('meta=EXCLUDED.meta');
    const edges = JSON.parse(String(insert?.[1]?.[3]));
    expect(edges.find((e: { rel: string }) => e.rel === 'infra:sg_allows')).toMatchObject({
      source: 'sg:@self:r:sg-a', target: 'sg:@self:r:sg-b', meta: { via: ['ingress'], rules: ['tcp:5432'] },
    });
  });
});

// T2.5 — the empty-build guard is preserved for flow/infra (default allowEmpty=false), proving the
// trace layer's allowEmpty=true sweep (covered in graph-store-trace.test.ts) is an opt-in exception
// and does NOT regress the flow/infra "don't wipe a live graph on a transient empty fetch" guarantee.
describe('writeGraph empty-build guard (T2.5)', () => {
  it('flow empty build keeps its guard (no sweep) — allowEmpty defaults false', async () => {
    const { pool, calls } = mockPool([]);
    await rebuildGraph(pool as never, 'GUARD_FLOW');
    expect(calls.some((s) => s.includes('DELETE FROM topology_'))).toBe(false);
  });
  it('infra empty build keeps its guard (no sweep)', async () => {
    const { pool, calls } = mockPool([]);
    await rebuildInfraGraph(pool as never, 'GUARD_INFRA');
    expect(calls.some((s) => s.includes('DELETE FROM topology_'))).toBe(false);
  });
});
