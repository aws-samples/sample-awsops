import tempoContracts from '../../agent/fixtures/tempo-topology-contract.json';
import { TempoTraceSource } from './trace-source';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, Pool } from 'pg';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { publishServiceTopology } from './service-topology/store';
import { rebuildServiceTopology } from './service-topology/read-published';
import { rebuildGraph, rebuildInfraGraph, rebuildTraceGraph } from './graph-store';
import * as graphStore from './graph-store';
import { inventorySnapshot, inventoryAccounts, recordUnattempted, INFRA_TYPES, INFRA_PLACEMENT_ENRICHMENT } from './graph-inventory';
import { HOST_ONLY_TREND_TYPES } from './trend-utils';
import { readGraphState, writeGraphState } from './graph-state';
import { servicePublicationTransaction, graphTransaction, graphReadTransaction, GraphReadBusy, GraphReadDeadline } from './graph-transaction';
import type { ServiceGraphCall, SourceRead } from './trace-source';
const api = vi.hoisted(() => ({ pool: null as unknown }));
const producer = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/lib/datasources', () => ({ getDatasource: async () => ({ id: 7, kind: 'tempo' }), getDefaultDatasource: async () => ({ id: 7, kind: 'tempo' }), resolveConnConfig: async () => ({ endpoint: 'http://fixture.invalid' }) }));
vi.mock('@/lib/mcp-lambda-invoke', () => ({ invokeMcpLambdaTool: (...args: unknown[]) => producer.invoke(...args) }));
vi.mock('@/lib/auth', () => ({ verifyUser: async () => ({ sub: 'fixture' }) }));
vi.mock('@/lib/db', () => ({ getPool: () => api.pool }));
import { GET } from '../app/api/graph/route';
import { GET as readServiceView } from '../app/api/topology/route';
import { GET as inventoryGET } from '../app/api/inventory/[type]/route';

// Opt-in, disposable PG17 server only. The Unix socket is mounted in a private task directory;
// no host port, AWS endpoint, or product dependency is needed.
const socket = process.env.GRAPH_TEST_POSTGRES_SOCKET;
describe.skipIf(!socket)('inventory graph publication on PostgreSQL', () => {
  let pool: Pool;
  const migrations = resolve('../terraform/foundation/migrations');
  const flowTypes = ['route53', 'cloudfront', 'alb', 'nlb', 'target_group', 'waf', 'ec2',
    'lambda', 'ecs_task', 's3', 'subnet', 'apigatewayv2_api', 'apigatewayv2_integration', 'cloudfront_vpc_origin',
    // IP-target ownership enrichment (eni-owner.ts); absent ledgers only degrade publication.
    'eni', 'rds', 'rds_cluster', 'rds_proxy', 'vpc_endpoint', 'nat_gateway'];
  const requiredTypes = [...new Set([...flowTypes, ...INFRA_TYPES])];
  const now = Date.now();
  const recent = new Date(now - 60_000).toISOString();
  const old = new Date(now - 3_600_000).toISOString();
  beforeAll(async () => {
    const admin = new Pool({ host: socket, user: 'postgres', database: 'awsops' });
    const sentinel = await admin.query("SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=current_database()");
    if (sentinel.rows[0]?.marker !== 'awsops-disposable-graph-test') {
      await admin.end();
      throw new Error('Refusing graph fixtures without disposable database sentinel');
    }
    expect((await admin.query('SHOW server_version')).rows[0].server_version).toMatch(/^17\./);
    if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname='awsops_graph_task3'")).rowCount) {
      await admin.query('CREATE DATABASE awsops_graph_task3');
      await admin.query("COMMENT ON DATABASE awsops_graph_task3 IS 'awsops-disposable-graph-store-test'");
    }
    await admin.end();
    pool = new Pool({ host: socket, user: 'postgres', database: 'awsops_graph_task3' });
    const targetMarker = await pool.query("SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=current_database()");
    if (targetMarker.rows[0]?.marker !== 'awsops-disposable-graph-store-test')
      throw new Error('Refusing graph fixtures without target disposable database sentinel');
    api.pool = pool;
    await pool.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;
      CREATE SCHEMA IF NOT EXISTS sql_reader;
      DO $$ BEGIN CREATE ROLE awsops_web; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE awsops_worker; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE awsops_sql_reader LOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;`);
    const schema = readFileSync(resolve('../terraform/foundation/data/schema.sql'), 'utf8');
    for (const table of ['inventory_resources', 'inventory_sync_runs', 'inventory_snapshots', 'account_regions'])
      await pool.query(schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`))![0]);
    for (const suffix of ['_accounts.sql', '_accounts_all_regions.sql'])
      await pool.query(readFileSync(resolve(migrations, readdirSync(migrations).find(f => f.endsWith(suffix))!), 'utf8'));
    for (const suffix of ['_topology_graph.sql', '_topology_class.sql', '_inventory_sync_freshness.sql',
      '_inventory_sync_unknown_attrs.sql', '_topology_graph_collection_state.sql',
      '_topology_inventory_evidence.sql', '_graph_attempt_disclosure.sql', '_graph_read_indexes.sql', '_graph_projection_parity.sql', '_service_topology.sql'])
      await pool.query(readFileSync(resolve(migrations, readdirSync(migrations).find(f => f.endsWith(suffix))!), 'utf8'));
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    api.pool = pool;
    await pool.query(`TRUNCATE inventory_resources, inventory_sync_runs, topology_nodes, topology_edges, topology_graph_state, inventory_snapshots, accounts, account_regions;
      DROP TRIGGER IF EXISTS reject_publication ON topology_nodes;
      DROP TRIGGER IF EXISTS reject_publication ON topology_edges;
      DROP TRIGGER IF EXISTS reject_publication ON topology_graph_state;`);
    await pool.query(`INSERT INTO inventory_sync_runs
      (resource_type, status, started_at, finished_at, last_success_at, row_count, unknown_attribute_count)
      SELECT t, 'succeeded', $2, $2, $2, 0, 0 FROM unnest($1::text[]) t`, [requiredTypes, recent]);
    await hostParticipation();
  });
  afterAll(async () => { vi.restoreAllMocks(); await pool?.end(); });
  // Explicitly finish the fixture producer's host snapshots; ledger rows alone are not proof.
  async function hostParticipation() {
    await pool.query(`DELETE FROM inventory_snapshots WHERE account_id='self';
      INSERT INTO inventory_snapshots(account_id,resource_type,resource_count,captured_at)
      SELECT 'self',r.resource_type,count(i.resource_id),r.finished_at FROM inventory_sync_runs r
      LEFT JOIN inventory_resources i ON i.resource_type=r.resource_type AND i.account_id='self'
      WHERE r.account_id='self' AND r.status='succeeded' AND r.finished_at IS NOT NULL
      GROUP BY r.resource_type,r.finished_at`);
  }
  async function seed(cls: string, captured = recent, account = 'self') {
    const type = cls === 'flow' ? 'alb' : 'vpc';
    await pool.query(`INSERT INTO inventory_resources(resource_type, account_id, resource_id, data, captured_at)
      VALUES ($1,$2,'one','{"arn":"arn:alb","dns_name":"web.example.test"}',$3)`, [type, account, captured]);
    await pool.query(`INSERT INTO inventory_sync_runs(resource_type,status,started_at,finished_at,last_success_at,row_count,unknown_attribute_count)
      VALUES ($1,'succeeded',$2,$2,$2,1,0) ON CONFLICT(resource_type,account_id)
      DO UPDATE SET row_count=1`, [type, recent]);
    if (account !== 'self') {
      await pool.query(`INSERT INTO accounts(account_id,alias,external_id,all_regions)
        VALUES ($1,'fixture','fixture-only',true) ON CONFLICT(account_id) DO NOTHING`, [account]);
      // This is the real sync producer's per-account snapshot contract, not a member job ledger.
      await pool.query(`INSERT INTO inventory_snapshots(account_id,captured_at,resource_type,resource_count)
        SELECT $1,$2,t,CASE WHEN t=$3 THEN 1 ELSE 0 END FROM unnest($4::text[]) t`,
      [account, recent, type, requiredTypes.filter(t => !HOST_ONLY_TREND_TYPES.has(t))]);
    }
    await hostParticipation();
  }
  const build = (cls: string) => cls === 'flow' ? rebuildGraph(pool) : rebuildInfraGraph(pool);
  const state = (cls: string, account = 'self') => readGraphState(pool, account, cls as never);
  const trace = (items: ServiceGraphCall[] = [{ client: 'api', server: 'db', count: 7 }],
    status: SourceRead<ServiceGraphCall>['status'] = 'ok', target = pool) =>
    rebuildTraceGraph(target, [], undefined, [{
      available: async () => true,
      calls: async (mins, endMs = Date.now()) => ({ sourceId: 'metrics:test', items, status,
        reasons: [], windowStartMs: endMs - mins * 60_000, windowEndMs: endMs }),
    }]);

  it('isolates the longer transaction budget to manual service publication', async () => {
    const timeouts = async (c: import('pg').PoolClient) => (await c.query(
      "SELECT current_setting('statement_timeout') AS statement,current_setting('transaction_timeout') AS total"
    )).rows[0];
    expect(await servicePublicationTransaction(pool,timeouts)).toEqual({statement:'15s',total:'30s'});
    expect(await graphTransaction(pool,false,timeouts)).toEqual({statement:'2s',total:'4s'});
  });

  it('admits database bridge endpoints only for relations visible in the service lens', async () => {
    const id='335c9564-4a38-414e-9a12-d62f15ce9e99';
    await pool.query(`INSERT INTO service_topology_snapshots(snapshot_id,scope_key,version,built_at,batch_ids,gaps,content_digest)
      VALUES ($1,'self:all-regions:include-global',1,now(),'{}','{}','fixture')`,[id]);
    await pool.query(`INSERT INTO service_topology_entities(snapshot_id,id,kind,label,layers,claim,evidence_refs)
      VALUES ($1,'svc','service','orders','{trace}',false,'{}'),($1,'db','rds','db','{infra}',false,'{}')`,[id]);
    await pool.query(`INSERT INTO service_topology_relations(snapshot_id,id,source,target,kind,layer,confidence,evidence_refs)
      VALUES ($1,'bridge','svc','db','database-record','infra','observed','{}')`,[id]);
    const read=async()=>(await pool.query("SELECT sql_reader.service_topology_read($1,'service','','',0,15) doc",[id])).rows[0].doc;
    const hidden=await read();
    expect(hidden.entities.map((e:{id:string})=>e.id)).toEqual(['svc']);
    expect(hidden.relations).toHaveLength(0);
    await pool.query("UPDATE service_topology_relations SET layer='trace' WHERE snapshot_id=$1",[id]);
    const visible=await read();
    expect(visible.entities).toHaveLength(2);
    expect(visible.relations).toHaveLength(1);
  });

  it('withholds ok when a snapshot has no source references or cannot resolve them all', async () => {
    const id = 'c84553fb-52bf-4684-8056-51be30f7d117';
    const scope = 'self:all-regions:include-global';
    await pool.query(`INSERT INTO topology_source_batches
      (batch_id,scope_key,source_id,status,captured_at,stale,retained,capped,reasons)
      VALUES ('manifest-valid',$1,'trace','ok',now(),false,false,false,'{}')`, [scope]);
    await pool.query(`INSERT INTO service_topology_snapshots
      (snapshot_id,scope_key,version,built_at,batch_ids,gaps,content_digest) VALUES ($1,$2,1,now(),'{}','{}','test')`,[id,scope]);
    for (const [refs, gap] of [
      [[], 'manifest:empty_source_batches'],
      [['manifest-valid','unknown'], 'manifest:unresolved_source_batches'],
      [['manifest-valid'], null],
    ] as const) {
      await pool.query('UPDATE service_topology_snapshots SET batch_ids=$2 WHERE snapshot_id=$1',[id,refs]);
      const result = (await pool.query("SELECT sql_reader.service_topology_read($1,'service','','',0,15) AS doc",[id])).rows[0].doc;
      expect(result.status).toBe(gap ? 'partial' : 'ok');
      expect(result.gaps).toEqual(gap ? [gap] : []);
      expect(result.sources.length).toBe(refs.length ? 1 : 0);
    }
  });

  it('does not charge display-only listener rules to the saved flow rebuild', async () => {
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,region,data,captured_at)
      SELECT 'alb_listener_rule','rule-'||n,'fixture','{}',now() FROM generate_series(1,8200) n`);
    const result = await rebuildGraph(pool);
    expect(result.published).toBeGreaterThan(0);
    expect(result.reasons).not.toContain('snapshot_limit');
  });

  it('keeps the focus and its edges on every page without skipping neighbors', async () => {
    const id='20202020-1234-4123-8888-444444444444';
    await pool.query(`INSERT INTO service_topology_snapshots(snapshot_id,scope_key,version,built_at,batch_ids,gaps,content_digest)
      VALUES ($1,'self:all-regions:include-global',1,now(),'{}','{}','fixture')`,[id]);
    await pool.query(`INSERT INTO service_topology_entities(snapshot_id,id,kind,label,layers,claim,evidence_refs)
      SELECT $1,n::text,'service',n::text,'{trace}',false,'{}' FROM generate_series(0,203)n`,[id]);
    await pool.query(`INSERT INTO service_topology_relations(snapshot_id,id,source,target,kind,layer,confidence,evidence_refs)
      SELECT $1,n::text,'0',n::text,'calls','trace','observed','{}' FROM generate_series(1,203)n`,[id]);
    const read=async(offset:number)=>(await pool.query("SELECT sql_reader.service_topology_read($1,'service','','0',$2,15) doc",[id,offset])).rows[0].doc;
    const first=await read(0),second=await read(first.nextCursor);
    expect(first.entities).toHaveLength(200);
    expect(first.nextCursor).toBe(199);
    expect(second.entities.map((n:{id:string})=>n.id)).toContain('0');
    expect(second.relations).toHaveLength(4);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.relations,...second.relations].map(r=>r.target)).size).toBe(203);
  });

  it('discloses a single oversize trace pair without returning its payload', async () => {
    await trace();
    await pool.query(`UPDATE topology_edges SET rel='queries',meta=jsonb_build_object(
      'instance_observations',jsonb_build_array(jsonb_build_object('db_host',repeat('x',8200)))) WHERE class='trace'`);
    const result=await rebuildServiceTopology(pool);
    expect(result.partialInputs).toBe(true);
    const sources=(await pool.query("SELECT (sql_reader.service_topology_read($1,'service','','',0,15))->'sources' AS src",[result.snapshotId])).rows[0].src;
    expect(sources.find((m:{sourceId:string})=>m.sourceId==='trace')).toMatchObject({capped:true,reasons:expect.arrayContaining(['pair_size_limit'])});
  });

  it('publishes from actual Aurora-shaped rows, reuses an unchanged head and exposes the same bounded body to both reader roles', async () => {
    await trace();
    await build('infra');
    await build('flow');
    const first = await rebuildServiceTopology(pool);
    expect(first.outcome).toBe('published');
    expect(await rebuildServiceTopology(pool)).toMatchObject({ snapshotId: first.snapshotId, outcome: 'unchanged' });
    const tableOid = (await pool.query("SELECT 'public.service_topology_entities'::regclass::oid AS id")).rows[0].id;
    const views = [];
    expect((await pool.query("SELECT has_function_privilege('awsops_sql_reader','sql_reader.service_topology_read(uuid,text,text,text,integer,integer)','EXECUTE') AS allowed")).rows[0].allowed).toBe(false);
    expect((await pool.query("SELECT has_table_privilege('awsops_sql_reader','sql_reader.service_topology_entities','SELECT') AS allowed")).rows[0].allowed).toBe(false);
    for (const role of ['awsops_topology_reader', 'awsops_web']) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE ' + role);
        if (role === 'awsops_topology_reader') await c.query('SET LOCAL search_path=sql_reader,pg_catalog');
        // Data API longValue is bigint. Exercise the same explicit conversion used by inventory-read.
        const view = (await c.query("SELECT sql_reader.service_topology_read(NULL,'service','','',0,CAST($1::bigint AS integer)) AS body", [15])).rows[0].body;
        expect(view.snapshotId).toBe(first.snapshotId);
        expect(view.entities.map((n: any) => n.label).sort()).toEqual(['api','db']);
        expect(view.relations).toHaveLength(1);
        expect(view.relations[0]).toMatchObject({ metricCount: 7, kind: 'calls' });
        expect(view.gaps).toContain('nfm:not_collected');
        expect((await c.query("SELECT has_table_privilege(current_user,$1::oid,'INSERT') AS grant",[tableOid])).rows[0].grant).toBe(false);
        views.push(view);
      } finally { await c.query('ROLLBACK'); c.release(); }
    }
    expect(views[0]).toEqual(views[1]);
    const flag=process.env.TOPOLOGY_ENTITIES_ENABLED;
    try {
      process.env.TOPOLOGY_ENTITIES_ENABLED='true';
      const response=await readServiceView(new Request('http://localhost/api/topology?snapshot='+first.snapshotId));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(views[0]);
    } finally { if(flag===undefined) delete process.env.TOPOLOGY_ENTITIES_ENABLED; else process.env.TOPOLOGY_ENTITIES_ENABLED=flag; }

    await pool.query("UPDATE topology_graph_state SET status='partial' WHERE class='trace' AND account_id='self'");
    const revised=await rebuildServiceTopology(pool);
    expect(revised.snapshotId).not.toBe(first.snapshotId);
    expect((await pool.query('SELECT body_snapshot_id FROM service_topology_snapshots WHERE snapshot_id=$1',
      [revised.snapshotId])).rows[0].body_snapshot_id).toBe(first.snapshotId);
    const empty={entities:[],relations:[],sources:[],gaps:[]};
    await expect(publishServiceTopology(pool,empty,first.snapshotId,async()=>true)).rejects.toThrow('service_input_changed');
    await expect(publishServiceTopology(pool,empty,revised.snapshotId,async()=>true)).rejects.toThrow('unconfirmed_empty_projection');
    expect((await pool.query('SELECT snapshot_id FROM service_topology_heads')).rows[0].snapshot_id).toBe(revised.snapshotId);

  });
  it('publishes the same service relations when the infra graph adds structural and SG-reference edges', async () => {
    await pool.query(`INSERT INTO inventory_resources(resource_type, resource_id, data, captured_at) VALUES
      ('vpc','vpc-1','{}',$1), ('subnet','subnet-1','{"vpc_id":"vpc-1"}',$1),
      ('security_group','sg-a','{"group_id":"sg-a","vpc_id":"vpc-1"}',$1),
      ('security_group','sg-b',$2::jsonb,$1)`, [recent, JSON.stringify({ group_id: 'sg-b', vpc_id: 'vpc-1',
      ip_permissions: [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [{ GroupId: 'sg-a' }] }] })]);
    await pool.query(`UPDATE inventory_sync_runs SET row_count=CASE resource_type WHEN 'security_group' THEN 2 ELSE 1 END
      WHERE resource_type IN ('vpc','subnet','security_group')`);
    await hostParticipation();
    await trace();
    await build('infra');
    await build('flow');
    const context = await pool.query(`SELECT rel FROM topology_edges WHERE account_id='self' AND class='infra'
      AND rel IN ('infra:belongs_to_vpc','infra:sg_allows')`);
    expect(new Set(context.rows.map(r => r.rel))).toEqual(new Set(['infra:belongs_to_vpc', 'infra:sg_allows']));
    const published = await rebuildServiceTopology(pool);
    expect(published.outcome).toBe('published');
    const kinds = (await pool.query('SELECT DISTINCT kind FROM service_topology_relations WHERE snapshot_id=$1',
      [published.snapshotId])).rows.map(r => r.kind);
    expect(kinds).toContain('calls');
    expect(kinds).not.toContain('infra:belongs_to_vpc');
    expect(kinds).not.toContain('infra:sg_allows');
  });
  it('discovers configured ECS services with no trace and keeps identically named services in different clusters separate', async () => {
    const account='111111111111', region='us-east-1', base='arn:aws:ecs:'+region+':'+account+':cluster/';
    const original=process.env.HOST_ACCOUNT_ID;
    process.env.HOST_ACCOUNT_ID=account;
    try {
      await pool.query(`INSERT INTO inventory_sync_runs(resource_type,status,started_at,finished_at,last_success_at,row_count,unknown_attribute_count)
        VALUES ('ecs_service','succeeded',$1,$1,$1,2,0)`,[recent]);
      await pool.query("UPDATE inventory_sync_runs SET row_count=1 WHERE resource_type='ecs_task'");
      for (const name of ['blue','green']) {
        await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,account_id,region,data,captured_at)
          VALUES ('ecs_service',$1,'self',$2,jsonb_build_object('cluster_arn',$3::text),$4)`,[base+name+'/orders',region,base+name,recent]);
      }
      await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,account_id,region,data,captured_at)
        VALUES ('ecs_task','task-one','self',$1,$2::jsonb,$3)`,[region,JSON.stringify({cluster_arn:base+'blue',task_group:'service:orders',last_status:'RUNNING'}),recent]);
      await hostParticipation();
      const {snapshotId}=await rebuildServiceTopology(pool);
      const read=async(focus='')=>(await pool.query("SELECT sql_reader.service_topology_read($1,'service','',$2,0,15) AS view",[snapshotId,focus])).rows[0].view;
      const all=await read();
      expect(all.entities).toHaveLength(2);
      const blue=all.entities.find((e:any)=>e.evidenceRefs.some((r:string)=>r.includes('blue')));
      const green=all.entities.find((e:any)=>e.id!==blue.id);
      expect((await read(blue.id)).relations.map((r:any)=>r.kind)).toEqual(['member-of']);
      expect((await read(green.id)).relations).toEqual([]);
    } finally { if(original===undefined) delete process.env.HOST_ACCOUNT_ID; else process.env.HOST_ACCOUNT_ID=original; }
  });
  it('keeps one entity per AWS resource after the flow and infra graphs age past their freshness window', async () => {
    const region='us-east-1';
    const rows:[string,string,Record<string,unknown>][]=[
      ['vpc','vpc-1',{}],
      ['alb','web',{arn:'arn:aws:elasticloadbalancing:us-east-1:111111111111:loadbalancer/app/web/1',dns_name:'web.example.test',vpc_id:'vpc-1'}],
      ['lambda','worker',{arn:'arn:aws:lambda:us-east-1:111111111111:function:worker',vpc_id:'vpc-1',subnet_ids:['subnet-1']}],
      ['subnet','subnet-1',{vpc_id:'vpc-1'}],
    ];
    for (const [type,id,data] of rows)
      await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,account_id,region,data,captured_at)
        VALUES ($1,$2,'self',$3,$4::jsonb,$5)`,[type,id,region,JSON.stringify(data),recent]);
    await pool.query(`UPDATE inventory_sync_runs r SET row_count=(SELECT count(*) FROM inventory_resources i WHERE i.resource_type=r.resource_type)`);
    await hostParticipation();
    await build('flow');
    await build('infra');
    const count=async()=>{
      const {snapshotId}=await rebuildServiceTopology(pool);
      const read=async(lens:string)=>(await pool.query("SELECT sql_reader.service_topology_read($1,$2,'','',0,15) AS view",[snapshotId,lens])).rows[0].view;
      const evidence=await read('evidence'), service=await read('service');
      return {
        alb:evidence.entities.filter((e:any)=>e.kind==='alb').length,
        lambda:service.entities.filter((e:any)=>e.kind==='lambda').length,
        gaps:evidence.gaps as string[],
      };
    };
    const fresh=await count();
    expect(fresh).toMatchObject({alb:1,lambda:1});
    // Twenty minutes later the flow and infra graphs are stale while inventory (30 minutes) is still current.
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+20*60_000);
    const later=await count();
    expect(later).toMatchObject({alb:1,lambda:1});
    expect(later.gaps).toEqual(expect.arrayContaining(['flow:stale_or_unknown','infra:stale_or_unknown']));
  });

  it('discloses running ECS service tasks it cannot bind when the host account is not trusted', async () => {
    const cluster='arn:aws:ecs:us-east-1:111111111111:cluster/blue';
    const original=process.env.HOST_ACCOUNT_ID;
    delete process.env.HOST_ACCOUNT_ID;
    try {
      await pool.query(`INSERT INTO inventory_sync_runs(resource_type,status,started_at,finished_at,last_success_at,row_count,unknown_attribute_count)
        VALUES ('ecs_service','succeeded',$1,$1,$1,1,0)`,[recent]);
      await pool.query("UPDATE inventory_sync_runs SET row_count=1 WHERE resource_type='ecs_task'");
      await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,account_id,region,data,captured_at)
        VALUES ('ecs_service',$1,'self','us-east-1',jsonb_build_object('cluster_arn',$2::text),$3)`,[cluster+'/orders',cluster,recent]);
      await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,account_id,region,data,captured_at)
        VALUES ('ecs_task','task-one','self','us-east-1',$1::jsonb,$2)`,
      [JSON.stringify({cluster_arn:cluster,task_group:'service:orders',last_status:'RUNNING'}),recent]);
      await hostParticipation();
      const result=await rebuildServiceTopology(pool);
      expect(result.partialInputs).toBe(true);
      const view=(await pool.query("SELECT sql_reader.service_topology_read($1,'evidence','','',0,15) AS view",[result.snapshotId])).rows[0].view;
      expect(view.relations.filter((r:any)=>r.kind==='member-of')).toEqual([]);
      expect(view.gaps).toContain('inventory:ecs_membership_unverified');
    } finally { if(original===undefined) delete process.env.HOST_ACCOUNT_ID; else process.env.HOST_ACCOUNT_ID=original; }
  });

  it('retains trace rows while a legacy empty producer has no collection marker', async () => {
    await trace();
    const previous = await state('trace');
    producer.invoke.mockResolvedValue({ traces: [] });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(previous.attempted_at!).getTime() + 1);
    try {
      expect(await rebuildTraceGraph(pool, [new TempoTraceSource(7)]))
        .toMatchObject({ published: 0, retained: 1 });
    } finally { clock.mockRestore(); }
    expect(await state('trace')).toMatchObject({ status: 'partial', retainedPrevious: true,
      captured_at: previous.captured_at });
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
  });

  it.each(['flow', 'infra'])('%s discovers a first-empty member from real participation snapshots', async cls => {
    const account = '111122223333';
    await pool.query(`INSERT INTO accounts(account_id,alias,external_id,all_regions)
      VALUES ($1,'fixture','fixture-only',true)`, [account]);
    await pool.query(`INSERT INTO inventory_snapshots(account_id,captured_at,resource_type,resource_count)
      SELECT $1,$2,t,0 FROM unnest($3::text[]) t`,
    [account, recent, requiredTypes.filter(t => !HOST_ONLY_TREND_TYPES.has(t))]);
    expect((await pool.query('SELECT * FROM inventory_resources')).rowCount).toBe(0);
    await build(cls);
    expect(await state(cls, account)).toMatchObject({ status: 'empty', retainedPrevious: false });
    expect((await state(cls, account)).captured_at).not.toBeNull();
  });

  it('discovers an enabled member without inventing participation or empty proof', async () => {
    const account = '111122223333';
    await pool.query(`INSERT INTO accounts(account_id,alias,external_id,all_regions)
      VALUES ($1,'fixture','fixture-only',true)`, [account]);
    expect((await inventoryAccounts(pool, 'infra', INFRA_TYPES))?.accounts).toContain(account);
    await build('infra');
    expect((await state('infra', account)).status).not.toBe('empty');
    expect((await state('infra', account)).captured_at).toBeNull();
  });
  it('retains host publication when the aggregate ledger lacks host participation', async () => {
    await seed('infra'); await build('infra');
    const previous = await state('infra');
    await pool.query("DELETE FROM inventory_snapshots WHERE account_id='self'");
    expect(await build('infra')).toMatchObject({ published: 0, retained: 1 });
    expect(await state('infra')).toMatchObject({ status: 'unavailable', captured_at: previous.captured_at });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('proves only the current self infra slice while retaining an unproven member', async () => {
    const member = '111122223333';
    await seed('infra'); await seed('infra', recent, member);
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='vpc'");
    await build('infra');
    await pool.query('DELETE FROM inventory_snapshots WHERE account_id=$1', [member]);
    expect(await build('infra')).toMatchObject({ published: 1, retained: 1, selfInfraComplete: true });
    expect(await state('infra', member)).toMatchObject({ retainedPrevious: true, status: 'unavailable' });
    await pool.query("UPDATE inventory_resources SET captured_at=$1 WHERE account_id='self'", [old]);
    expect(await build('infra')).toMatchObject({ selfInfraComplete: false });
  });
  it.each(['discover', 'publish', 'trace_context'])('a %s deadline skips without writing a false collection failure', async phase => {
    await seed('infra'); await build('infra'); await trace();
    const cls = phase === 'trace_context' ? 'trace' : 'infra';
    const previous = await state(cls);
    const query = Client.prototype.query;
    vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, sql, ...args) {
      if ((phase === 'discover' && String(sql).includes('SELECT accounts.account_id'))
        || (phase === 'publish' && String(sql).includes('INSERT INTO topology_nodes'))
        || (phase === 'trace_context' && String(sql).includes("class = 'infra'")))
        throw new GraphReadDeadline(phase === 'publish' ? 'transaction' : 'acquire');
      return Reflect.apply(query, this, [sql, ...args]);
    });
    expect(await (phase === 'trace_context' ? trace() : build('infra')))
      .toMatchObject({ published: 0, skipped: 1, reasons: ['rebuild_deadline'] });
    expect(await state(cls)).toEqual(previous);
  });
  it('records an unattempted trace dependency without changing saved rows or capture', async () => {
    await trace(); const previous = await state('trace');
    expect(await graphStore.recordTraceDependencySkip(pool)).toMatchObject({ published: 0, retained: 1 });
    expect(await state('trace')).toMatchObject({ status: 'unavailable', sourceAttempted: false,
      failureReason: 'not_attempted', captured_at: previous.captured_at });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
  });
  it.each(['object', 'encoded', 'mixed_case', 'root_string'])('redacts stored graph secrets on full and subgraph reads (%s)', async shape => {
    const secret = 'FIXTURE_ORIGIN_SECRET_DO_NOT_EXPOSE', oidcSecret = 'FIXTURE_OIDC_SECRET_DO_NOT_EXPOSE';
    const origin = { Id: 'main', DomainName: 'origin.example.test',
      [shape === 'mixed_case' ? 'custom_headers' : 'CustomHeaders']: { Items: [{ HeaderName: 'X-Origin', HeaderValue: secret }] } };
    const action = { Type: 'authenticate-oidc', AuthenticateOidcConfig: {
      ClientId: 'public-client', [shape === 'mixed_case' ? 'client_secret' : 'ClientSecret']: oidcSecret } };
    const row = { domain_name: 'dist.example.test', origins: shape === 'encoded' ? JSON.stringify(JSON.stringify([origin])) : [origin],
      actions: shape === 'encoded' ? JSON.stringify([action]) : [action] };
    const meta = shape === 'root_string' ? JSON.stringify({ row }) : { row };
    await pool.query(`INSERT INTO topology_nodes(account_id,id,kind,label,meta,run_id,class)
      VALUES ('self','cf:legacy','cf','legacy',$1::jsonb,'old','flow')`, [JSON.stringify(meta)]);
    for (const suffix of ['', '&from=cf:legacy']) {
      const response = await GET(new Request(`http://localhost/api/graph?class=flow${suffix}`));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(secret); expect(text).not.toContain(oidcSecret);
      expect(text).toContain('origin.example.test'); expect(text).toContain('public-client');
    }
    expect(JSON.stringify((await pool.query("SELECT meta FROM topology_nodes WHERE id='cf:legacy'")).rows)).toContain(secret);
  });
  it('new graph writes omit origin/OIDC secrets while preserving routing fields', async () => {
    await seed('flow');
    const data = { id: 'dist-fixture', domain_name: 'dist.example.test', origins: [{ Id: 'main',
      DomainName: 'web.example.test', CustomHeaders: { Items: [{ HeaderName: 'X-Origin', HeaderValue: 'FIXTURE_WRITE_SECRET' }] } }],
      actions: [{ TargetGroupArn: 'tg-safe', AuthenticateOidcConfig: { ClientId: 'public-client', ClientSecret: 'FIXTURE_WRITE_OIDC' } }] };
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      VALUES ('cloudfront','dist-fixture',$1::jsonb,$2)`, [JSON.stringify(data), recent]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=1 WHERE resource_type='cloudfront'");
    await hostParticipation();
    expect(await build('flow')).toMatchObject({ published: 1 });
    const stored = JSON.stringify((await pool.query("SELECT meta FROM topology_nodes WHERE class='flow'")).rows);
    expect(stored).not.toContain('FIXTURE_WRITE_SECRET'); expect(stored).not.toContain('FIXTURE_WRITE_OIDC');
    expect(stored).toContain('web.example.test'); expect(stored).toContain('tg-safe');
    expect((await pool.query("SELECT * FROM topology_edges WHERE class='flow'")).rowCount).toBeGreaterThan(0);
  });
  it('generic inventory reads redact existing CloudFront secrets without changing snapshot evidence', async () => {
    const data = { domain_name: 'dist.example.test', origins: [{ DomainName: 'origin.example.test',
      CustomHeaders: { Items: [{ HeaderName: 'X-Origin', HeaderValue: 'FIXTURE_INVENTORY_SECRET' }] } }] };
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      VALUES ('cloudfront','legacy-dist',$1::jsonb,$2)`, [JSON.stringify(data), recent]);
    const response = await inventoryGET(new Request('http://localhost/api/inventory/cloudfront'), { params: Promise.resolve({ type: 'cloudfront' }) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.consistency).toBe('statement-snapshot');
    expect(body.rows[0]).toMatchObject({ resource_id: 'legacy-dist', account_id: 'self' });
    expect(JSON.stringify(body)).toContain('origin.example.test');
    expect(JSON.stringify(body)).not.toContain('FIXTURE_INVENTORY_SECRET');
    expect(JSON.stringify((await pool.query("SELECT data FROM inventory_resources WHERE resource_id='legacy-dist'")).rows))
      .toContain('FIXTURE_INVENTORY_SECRET');
  });
  it.each(['root', 'items_wrapper'])('malformed JSON-looking strings cannot leak through either public read path (%s)', async shape => {
    const malformed = '{"row":{"origins":[{"CustomHeaders":"FIXTURE_ROOT_SECRET"}]}, broken';
    const payload = shape === 'root' ? malformed : { row: { origins: { Items: malformed } } };
    await pool.query(`INSERT INTO topology_nodes(account_id,id,kind,label,meta,run_id,class)
      VALUES ('self','cf:broken','cf','{ordinary label',$1::jsonb,'old','flow')`, [JSON.stringify(payload)]);
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      VALUES ('cloudfront','broken',$1::jsonb,$2)`, [JSON.stringify(payload), recent]);
    for (const response of [
      await GET(new Request('http://localhost/api/graph?class=flow')),
      await inventoryGET(new Request('http://localhost/api/inventory/cloudfront'), { params: Promise.resolve({ type: 'cloudfront' }) }),
    ]) {
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('FIXTURE_ROOT_SECRET');
    }
  });

  it.each(tempoContracts)('Tempo producer $name preserves the graph unless empty is confirmed', async fixture => {
    await trace();
    const previous = await state('trace');
    const nodes = (await pool.query("SELECT id FROM topology_nodes WHERE class='trace' ORDER BY id")).rows;
    expect(nodes.length).toBeGreaterThan(0);
    producer.invoke.mockReset().mockResolvedValue(fixture.body);
    const source = new TempoTraceSource(7);
    const observed = vi.spyOn(source, 'recentSpans');
    await rebuildTraceGraph(pool, [source]);
    expect((await observed.mock.results[0].value).status).toBe(fixture.readStatus);
    const after = await state('trace');
    const remaining = (await pool.query("SELECT id FROM topology_nodes WHERE class='trace' ORDER BY id")).rows;
    if (fixture.readStatus === 'ok') {
      expect(after).toMatchObject({ status: 'empty', retainedPrevious: false });
      expect(remaining).toEqual([]);
    } else {
      expect(after).toMatchObject({ retainedPrevious: true, captured_at: previous.captured_at });
      expect(remaining).toEqual(nodes);
    }
  });

  it.each(['flow', 'infra'])('%s confirms host empty from a succeeded aggregate with member-only rows', async cls => {
    await seed(cls, recent, '111122223333');
    await build(cls);
    const result = await state(cls);
    expect(result).toMatchObject({ status: 'empty', retainedPrevious: false, stale: false });
    expect(result.sources).toContainEqual(expect.objectContaining({
      sourceId: `inventory:${cls === 'flow' ? 'alb' : 'vpc'}`, itemCount: 0, status: 'empty',
    }));
    expect((await pool.query("SELECT * FROM topology_nodes WHERE account_id='111122223333'")).rowCount).toBeGreaterThan(0);
  });
  it.each([
    ['flow', 1], ['flow', null], ['infra', 1], ['infra', null],
  ] as const)('%s preserves nonempty partial publication but retains unknown-attribute zero %s', async (cls, unknown) => {
    const type = cls === 'flow' ? 'alb' : 'vpc';
    await seed(cls);
    await build(cls);
    await pool.query("UPDATE inventory_resources SET resource_id='replacement'");
    await pool.query('UPDATE inventory_sync_runs SET unknown_attribute_count=$1 WHERE resource_type=$2', [unknown, type]);
    const result = await build(cls);
    expect(result).toMatchObject({ published: 1, retained: 0, degraded: 1 });
    const previous = await state(cls);
    expect(previous).toMatchObject({ status: 'partial', retainedPrevious: false, stale: true });
    const nodes = (await pool.query('SELECT id FROM topology_nodes WHERE class=$1', [cls])).rows;
    expect(nodes).toHaveLength(1);
    await pool.query('DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0');
    expect((await pool.query('SELECT row_count FROM inventory_sync_runs WHERE resource_type=$1', [type])).rows[0].row_count).toBe(0);
    expect(await build(cls)).toMatchObject({ published: 0, retained: 1 });
    expect(await state(cls)).toMatchObject({ status: 'partial', retainedPrevious: true, captured_at: previous.captured_at });
    expect((await pool.query('SELECT id FROM topology_nodes WHERE class=$1', [cls])).rows).toEqual(nodes);
    await pool.query('UPDATE inventory_sync_runs SET unknown_attribute_count=0');
    await hostParticipation();
    expect(await build(cls)).toMatchObject({ published: 1, retained: 0 });
    expect(await state(cls)).toMatchObject({ status: 'empty', retainedPrevious: false });
    expect((await pool.query('SELECT id FROM topology_nodes WHERE class=$1', [cls])).rows).toEqual([]);
  });
  it.each([2, null])('retains a prior graph when nonempty input cannot reconcile producer count %s', async count => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    await pool.query("UPDATE inventory_resources SET resource_id='replacement'");
    await pool.query("UPDATE inventory_sync_runs SET row_count=$1 WHERE resource_type='vpc'", [count]);
    expect(await build('infra')).toMatchObject({ published: 0, retained: 1 });
    expect(await state('infra')).toMatchObject({ status: 'partial', retainedPrevious: true, captured_at: previous.captured_at });
    expect((await state('infra')).sources).toContainEqual(expect.objectContaining({
      sourceId: 'inventory:vpc', reasons: expect.arrayContaining(['count_not_confirmed']),
    }));
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('reconciles the aggregate count across accounts rather than treating it as a host count', async () => {
    await seed('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type,account_id,resource_id,data,captured_at)
      VALUES ('vpc','111122223333','member','{}',$1)`, [recent]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='vpc'");
    await build('infra');
    expect(await state('infra')).toMatchObject({ status: 'ok', retainedPrevious: false });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE account_id='self' AND class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });

  it('ignores unrelated failed inventory sources without dropping contributing failure guards', async () => {
    await seed('infra');
    await pool.query(`INSERT INTO inventory_sync_runs(resource_type,status) VALUES ('iam_role','failed')`);
    expect((await build('infra')).nodes).toBeGreaterThan(0);
    expect(await state('infra')).toMatchObject({ status: 'ok', retainedPrevious: false });
    await pool.query(`UPDATE inventory_sync_runs SET status='failed' WHERE resource_type='vpc'`);
    expect(await build('infra')).toMatchObject({ published: 0, retained: 1 });
    expect(await state('infra')).toMatchObject({ status: 'error', retainedPrevious: true });
  });
  it('reports inventory_running only when a still-running producer withholds publication', async () => {
    await seed('infra');
    expect(await build('infra')).toMatchObject({ published: 1, reasons: [] });
    await pool.query(`UPDATE inventory_sync_runs SET status='running' WHERE resource_type='vpc'`);
    const waiting = await build('infra');
    expect(waiting).toMatchObject({ published: 0, retained: 1 });
    expect(waiting.reasons).toContain('inventory_running');
    await pool.query(`UPDATE inventory_sync_runs SET status='failed' WHERE resource_type='vpc'`);
    expect((await build('infra')).reasons).not.toContain('inventory_running');
  });
  it.each(['flow', 'infra'].flatMap(cls => ['failed', 'partial', 'running'].map(status => [cls, status])))(
    '%s member first publication includes aggregate %s with no member rows/history for that type', async (cls, status) => {
      await seed(cls, recent, '111122223333');
      await pool.query("UPDATE inventory_sync_runs SET status=$1 WHERE resource_type='lambda'", [status]);
      expect(await build(cls)).toMatchObject({ retained: 0 });
      const result = await state(cls, '111122223333');
      expect(result).toMatchObject({ stale: true, retainedPrevious: false, captured_at: null });
      expect(result.sources).toContainEqual(expect.objectContaining({
        sourceId: 'inventory:lambda', scope: 'account', producerStatus: status, itemCount: 0,
        status: status === 'failed' ? 'error' : 'partial',
      }));
      expect((await pool.query("SELECT * FROM topology_nodes WHERE account_id='111122223333'")).rowCount).toBe(0);
    });
  it.each(['flow', 'infra', 'trace'])('%s first failed collection does not invent a retained graph', async cls => {
    await pool.query("UPDATE inventory_sync_runs SET status='failed'");
    expect(await (cls === 'trace' ? trace([], 'error') : build(cls)))
      .toMatchObject({ published: 0, retained: 0, skipped: 1 });
    expect(await state(cls)).toMatchObject({ retainedPrevious: false, captured_at: null, status: 'error' });
  });
  it('reconciles fleet counts once for multiple accounts in one class pass', async () => {
    await seed('infra'); await seed('infra', recent, '111122223333');
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='vpc'");
    const query = Client.prototype.query;
    let scans = 0;
    vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, sql, ...args) {
      if (String(sql).includes('count(*)::int AS count')) scans++;
      return Reflect.apply(query, this, [sql, ...args]);
    });
    expect(await build('infra')).toMatchObject({ published: 2 });
    expect(scans).toBe(1);
  });
  it('retries a failed count read for the next account without losing the original failure', async () => {
    await seed('infra'); await seed('infra', recent, '111122223333');
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='vpc'");
    let blocked = false;
    const wrapped = { connect: async () => {
      const client = await pool.connect(), query = client.query.bind(client);
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: async (sql: string, args?: unknown[]) => {
          if (!blocked && sql.includes('count(*)::int AS count')) {
            blocked = true;
            const holder = await pool.connect();
            await holder.query('BEGIN; LOCK TABLE inventory_resources IN ACCESS EXCLUSIVE MODE');
            try { return await query(sql, args); }
            finally { await holder.query('ROLLBACK'); holder.release(); }
          }
          return query(sql, args);
        } };
    } };
    await expect(rebuildInfraGraph(wrapped as never)).resolves.toMatchObject({ published: 1, failed: 1, failureCode: '55P03' });
    expect(await state('infra', '111122223333')).toMatchObject({ status: 'ok', retainedPrevious: false });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE account_id='111122223333'")).rows)
      .toEqual([{ id: 'vpc:one' }]);
  });
  it('does not certify an omitted nonempty source as empty at the row cap', async () => {
    await seed('infra'); await build('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      SELECT 'ec2','i-'||n,'{}',$1 FROM generate_series(1,8193) n`, [recent]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=8193 WHERE resource_type='ec2'");
    expect(await build('infra')).toMatchObject({ retained: 1, published: 0 });
    expect((await state('infra')).sources).toContainEqual(expect.objectContaining({
      sourceId: 'inventory:vpc', status: 'partial', itemCount: null,
      reasons: expect.arrayContaining(['payload_truncated']),
    }));
  });
  it('publishes dense Route53 record-level input inside the byte and graph budgets', async () => {
    await seed('flow');
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      SELECT 'route53','host-'||n||'.example.test. A',
        jsonb_build_object('name','host-'||n||'.example.test.','type','A','private_zone',false,
          'alias_target',jsonb_build_object('DNSName','web.example.test')),$1
      FROM generate_series(1,2500) n`, [recent]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=2500 WHERE resource_type='route53'");
    await hostParticipation();
    const snapshot = await inventorySnapshot(pool, 'flow', 'self', flowTypes);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.rows).toHaveLength(2501);
    expect(Buffer.byteLength(JSON.stringify(snapshot.rows))).toBeLessThan(8 * 1024 * 1024);
    expect(await build('flow')).toMatchObject({ published: 1, retained: 0, nodes: 2501, edges: 2500 });
    expect((await state('flow')).sources).toContainEqual(expect.objectContaining({
      sourceId: 'inventory:route53', status: 'ok', itemCount: 2500,
    }));
    await pool.query("UPDATE inventory_sync_runs SET status='failed' WHERE resource_type='waf'");
    expect(await build('flow')).toMatchObject({ published: 0, retained: 1 });
    expect((await pool.query("SELECT count(*)::int AS n FROM topology_nodes WHERE class='flow'")).rows[0].n).toBe(2501);
  });
  it('discovers eligible first-empty accounts without scanning historical snapshot keys', async () => {
    await pool.query("INSERT INTO accounts(account_id,alias,external_id,all_regions) VALUES ('111122223333','fixture','fixture',true)");
    await pool.query("INSERT INTO inventory_snapshots(account_id,resource_type,resource_count,captured_at) VALUES ('999000000000','vpc',0,$1)", [recent]);
    expect(new Set((await inventoryAccounts(pool, 'infra', INFRA_TYPES))?.accounts)).toEqual(new Set(['self','111122223333']));
    await pool.query(`INSERT INTO topology_nodes(account_id,id,kind,label,run_id,class)
      VALUES ('999000000000','vpc:kept','vpc','Kept','old','infra')`);
    expect((await inventoryAccounts(pool, 'infra', INFRA_TYPES))?.accounts).toContain('999000000000');
  });
  it.each(['request','background','flow','infra','trace'])('reserves an auth connection while shedding excess %s work', async operation => {
    const limited = new Pool({ host: socket, user: 'postgres', database: 'awsops_graph_task3', max: 3 });
    let unlock!: () => void, announce!: () => void, entered = 0;
    const held = new Promise<void>(resolve => { unlock = resolve; });
    const ready = new Promise<void>(resolve => { announce = resolve; });
    const hold = async () => { if (++entered === 2) announce(); await held; };
    const jobs = [graphTransaction(limited, true, hold), graphReadTransaction(limited, hold)];
    try {
      await ready;
      if (operation === 'request' || operation === 'background') {
        await expect(operation === 'request' ? graphReadTransaction(limited, async () => {})
          : graphTransaction(limited, true, async () => {})).rejects.toBeInstanceOf(GraphReadBusy);
      } else {
        const result = operation === 'flow' ? await rebuildGraph(limited)
          : operation === 'infra' ? await rebuildInfraGraph(limited) : await trace(undefined, 'ok', limited);
        expect(result).toMatchObject({ published: 0, skipped: 1, reasons: ['rebuild_busy'] });
      }
      expect((await limited.query('SELECT 42 AS auth')).rows[0].auth).toBe(42);
    } finally { unlock(); await Promise.all(jobs); await limited.end(); }
  });
  it('does not reuse count proof after the producer ledger version changes', async () => {
    await seed('infra'); await build('infra');
    const previous = await state('infra');
    await pool.query("DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0");
    await hostParticipation();
    const query = Client.prototype.query;
    let changed = false;
    vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, sql, ...args) {
      const result = Reflect.apply(query, this, [sql, ...args]) as unknown as Promise<unknown>;
      if (!changed && String(sql).includes('count(*)::int AS count')) {
        changed = true;
        return result.then(async rows => {
          await pool.query("UPDATE inventory_sync_runs SET run_token='next-run' WHERE resource_type='vpc'");
          return rows;
        });
      }
      return result;
    });
    expect(await build('infra')).toMatchObject({ published: 0, retained: 1 });
    expect(await state('infra')).toMatchObject({ captured_at: previous.captured_at, retainedPrevious: true });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
    expect(await build('infra')).toMatchObject({ published: 1, retained: 0 });
  });
  it('skips a contended publication without holding a pool connection in a lock wait', async () => {
    await seed('infra');
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock($1)', [0x696e6672]);
    try {
      const result = await Promise.race([build('infra'), new Promise(resolve => setTimeout(() => resolve('waited'), 800))]);
      expect(result).toMatchObject({ published: 0, skipped: 1, reasons: ['publication_busy'] });
      expect((await pool.query('SELECT * FROM topology_nodes')).rowCount).toBe(0);
    } finally { await holder.query('ROLLBACK'); holder.release(); }
  });
  it('bounds an account snapshot and retains its graph with explicit truncation', async () => {
    await seed('infra');
    await build('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      SELECT 'vpc', 'vpc-'||n, '{}', $1 FROM generate_series(1,8192) n`, [recent]);
    expect(await build('infra')).toMatchObject({ published: 0, retained: 1, reasons: ['snapshot_limit'] });
    expect(await state('infra')).toMatchObject({ status: 'partial', retainedPrevious: true, inputTruncated: true });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('reads ledger and rows in one snapshot, then releases that connection before publication', async () => {
    await seed('infra');
    let changed = false;
    const wrapped = { connect: async () => {
      const client = await pool.connect();
      const query = client.query.bind(client);
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: async (sql: string, args?: unknown[]) => {
        const result = await query(sql, args);
        if (sql.includes('FROM inventory_sync_runs') && sql.includes('unknown_attribute_count') && !changed) {
          changed = true;
          const freeLock = await pool.query('SELECT pg_try_advisory_xact_lock($1) AS acquired', [0x696e6672]);
          expect(freeLock.rows[0].acquired).toBe(true);
          await pool.query(`DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0`);
        }
        return result;
      } };
    }, query: pool.query.bind(pool) };
    await rebuildInfraGraph(wrapped as never);
    expect(changed).toBe(true);
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
    expect(await state('infra')).toMatchObject({ status: 'ok', retainedPrevious: false });
  });
  it('does not leave trace publication waiting on a class lock in the web pool', async () => {
    await trace();
    const previous = await state('trace');
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock($1)', [0x74726163]);
    try {
      expect(await Promise.race([trace([]),
        new Promise(resolve => setTimeout(() => resolve('waited'), 800))]))
        .toMatchObject({ published: 0, skipped: 1, reasons: ['publication_busy'], nodes: 0, edges: 0 });
      expect(await state('trace')).toEqual(previous);
      expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
    } finally { await holder.query('ROLLBACK'); holder.release(); }
  });
  it('publishes a cap-sized trace in bounded batches with edge metadata and scoped sweeps', async () => {
    const items = Array.from({ length: 500 }, (_, i) => ({ client: `svc-${i % 200}`,
      server: `svc-${(i % 200 + 1 + Math.floor(i / 200)) % 200}`, count: 7 }));
    await seed('infra');
    await build('infra');
    let statements = 0, publicationStatements = 0;
    const delayed = { query: pool.query.bind(pool), connect: async () => {
      const client = await pool.connect();
      let publication = false;
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: async (sql: string, args?: unknown[]) => {
        statements++;
        if (sql === 'BEGIN') publication = true;
        if (publication) publicationStatements++;
        await new Promise(resolve => setTimeout(resolve, 8));
        return client.query(sql, args);
      } };
    } } as unknown as Pool;
    const start = performance.now();
    const result = await trace(items, 'ok', delayed);
    console.info('trace-cap', JSON.stringify({ nodes: result.nodes, edges: result.edges, statements, publicationStatements,
      elapsedMs: Math.round(performance.now() - start), delayPerStatementMs: 8 }));
    expect(result).toMatchObject({ published: 1, retained: 0, skipped: 0, degraded: 0, nodes: 200, edges: 500 });
    expect(publicationStatements).toBeLessThan(20); // Read transactions now also use the shared guard.
    expect(performance.now() - start).toBeLessThan(4000);
    expect((await pool.query("SELECT count(*)::int AS n FROM topology_nodes WHERE class='trace'")).rows[0].n).toBe(200);
    expect((await pool.query("SELECT count(*)::int AS n FROM topology_edges WHERE class='trace' AND meta='{\"spanCount\":0,\"metricCount\":7}'")).rows[0].n).toBe(500);
    await trace(items.map(item => ({ ...item, count: 9 })));
    expect((await pool.query("SELECT count(*)::int AS n FROM topology_edges WHERE class='trace' AND meta->>'metricCount'='9'")).rows[0].n).toBe(500);
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='infra'")).rowCount).toBe(1);
    expect(await trace([...items, { client: 'extra', server: 'svc-0', count: 1 }]))
      .toMatchObject({ published: 1, degraded: 1, nodes: 200, edges: 500 });
    expect(await state('trace')).toMatchObject({ status: 'partial', nodeDrops: 1, edgeDrops: 1, retainedPrevious: false });
  }, 10_000);
  it.each(['error', 'unavailable', 'partial', 'registry'] as const)('trace %s retains its prior graph and reports no publication', async status => {
    await trace();
    const previous = await state('trace');
    expect(await (status === 'registry' ? graphStore.recordTraceSourceFailure(pool) : trace([], status)))
      .toMatchObject({ published: 0, retained: 1, skipped: 0, nodes: 0, edges: 0 });
    expect(await state('trace')).toMatchObject({ status: status === 'registry' ? 'error' : status,
      stale: true, retainedPrevious: true, captured_at: previous.captured_at });
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
    if (status === 'registry') {
      const projected = (await pool.query("SELECT status,captured_at,details FROM sql_reader.topology_graph_state WHERE class='trace' AND account_id='self'")).rows[0];
      expect(projected).toMatchObject({ status: 'error', captured_at: previous.captured_at,
        details: { retainedPrevious: true, failureReason: 'source_read_failed' } });
      expect(projected.details.sources[0]).toMatchObject({ sourceId: 'trace:registry', reasons: ['registry_read_failed'] });
      expect(projected.details.sources[0].itemCount == null).toBe(true);
      const body = await (await GET(new Request('http://localhost/api/graph?class=trace'))).json();
      expect(body.collection.status).toBe('error');
      expect(body.nodes).toHaveLength(2);
    }
  });
  it('records a first registry failure without inventing saved data or query evidence', async () => {
    expect(await graphStore.recordTraceSourceFailure(pool)).toMatchObject({ published: 0, retained: 0, skipped: 1 });
    const result = await state('trace');
    expect(result).toMatchObject({ status: 'error', stale: true, captured_at: null,
      retainedPrevious: false, failureReason: 'source_read_failed' });
    expect(result.windowStartMs).toBeUndefined();
    expect(result.sources![0].itemCount == null).toBe(true);
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(0);
  });
  it('does not replace trace evidence when the infra-read admission is busy', async () => {
    await trace(); const previous = await state('trace');
    const nodes = (await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows;
    let connects = 0;
    const wrapped = { connect: async () => {
      if (++connects === 2) throw new GraphReadBusy('fixture admission busy');
      return pool.connect();
    } } as Pool;
    expect(await trace([{ client: 'replacement', server: 'other', count: 1 }], 'ok', wrapped))
      .toMatchObject({ published: 0, skipped: 1, reasons: ['rebuild_busy'] });
    expect(connects).toBe(2);
    expect(await state('trace')).toEqual(previous);
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows).toEqual(nodes);
  });
  it.each([['infra', 'lambda'], ['infra', 'ec2'], ['flow', 'route53']])('keeps %s/%s evidence distinct from an empty derived graph', async (cls, type) => {
    const data = cls === 'flow' ? { name: 'untracked.example.test', type: 'CNAME', records: ['external.example.test'], private_zone: false }
      : { vpc_id: null, vpc_subnet_ids: [], vpc_security_group_ids: [] };
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      VALUES ($1,'outside-vpc',$2::jsonb,$3)`, [type, JSON.stringify(data), recent]);
    await pool.query('UPDATE inventory_sync_runs SET row_count=1 WHERE resource_type=$1', [type]);
    await hostParticipation();
    expect(await build(cls)).toMatchObject({ published: 1, nodes: 0 });
    expect((await state(cls)).sources).toContainEqual(expect.objectContaining({ sourceId: `inventory:${type}`, status: 'ok', itemCount: 1 }));
    const body = await (await GET(new Request(`http://localhost/api/graph?class=${cls}`))).json();
    expect(body.collection.status).toBe('ok');
    expect(body.nodes).toHaveLength(0);
  });
  it('trace publishes degraded evidence and confirmed empty with distinct outcomes', async () => {
    expect(await trace(undefined, 'partial')).toMatchObject({ published: 1, degraded: 1, nodes: 2, edges: 1 });
    expect(await state('trace')).toMatchObject({ status: 'partial', retainedPrevious: false });
    expect(await trace([])).toMatchObject({ published: 1, degraded: 0, retained: 0, skipped: 0, nodes: 0, edges: 0 });
    expect(await state('trace')).toMatchObject({ status: 'empty', stale: false });
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(0);
  });
  it.each([0, -1000])('trace discloses superseded attempts (%s ms) without changing graph or state', async offset => {
    await trace();
    const previous = await state('trace');
    const attemptClock = vi.spyOn(Date, 'now').mockReturnValue(new Date(previous.attempted_at!).getTime() + offset);
    expect(await trace([])).toMatchObject({ published: 0, skipped: 1, reasons: ['superseded'] });
    attemptClock.mockRestore(); // Compare freshness with the real read clock, not an older attempt clock.
    expect(await state('trace')).toEqual(previous);
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
  });
  it.each(['raise', 'timeout'])('trace rolls back an edge write %s and records failure without renewing publication', async mode => {
    await trace();
    const previous = await state('trace');
    const nodes = (await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows;
    const edges = (await pool.query("SELECT * FROM topology_edges WHERE class='trace' ORDER BY id")).rows;
    await pool.query(`CREATE OR REPLACE FUNCTION reject_graph() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN ${mode === 'timeout' ? 'PERFORM pg_sleep(2.1); RETURN NEW;' : "RAISE EXCEPTION 'credential=do-not-expose';"} END $$;
      CREATE TRIGGER reject_publication BEFORE INSERT OR UPDATE ON topology_edges FOR EACH ROW EXECUTE FUNCTION reject_graph();`);
    await expect(trace([{ client: 'new', server: 'other', count: 3 }])).rejects.toThrow();
    expect(await state('trace')).toMatchObject({ status: 'error', stale: true, retainedPrevious: true,
      failureReason: 'publication_failed', captured_at: previous.captured_at });
    expect(JSON.stringify(await state('trace'))).not.toContain('credential');
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows).toEqual(nodes);
    expect((await pool.query("SELECT * FROM topology_edges WHERE class='trace' ORDER BY id")).rows).toEqual(edges);
  }, 10_000);
  it.each([
    ['helper', 'available'], ['helper', 'fatal'], ['idle', 'available'], ['idle-query', 'available'], ['rollback', 'available'],
    ...['cli', 'timer'].flatMap(mode => ['available', 'sql-error', 'fatal', 'connect-error'].map(recording => [mode, recording])),
  ])('fatal PG recovery through %s with %s failure recording survives in an isolated child', async (mode, recording) => {
    await trace();
    const previous = await state('trace');
    const nodes = (await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows;
    const edges = (await pool.query("SELECT * FROM topology_edges WHERE class='trace' ORDER BY id")).rows;
    const child = spawnSync(process.execPath, ['--experimental-vm-modules', 'lib/fixtures/graph-fatal-child.mjs', mode, recording],
      { encoding: 'utf8', timeout: 15_000, env: process.env });
    expect(child.status, child.stderr).toBe(0);
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.stderr).not.toMatch(/Unhandled|credential=|Connection terminated|uncaught/i);
    const result = JSON.parse(child.stdout);
    expect(result.removed).toBeGreaterThanOrEqual(recording === 'fatal' ? 2 : 1);
    const afterFailure = mode === 'timer' ? result.afterFailure : await state('trace');
    if (mode.startsWith('idle') || mode === 'rollback' || recording !== 'available') {
      expect(JSON.parse(JSON.stringify(afterFailure))).toEqual(JSON.parse(JSON.stringify(previous)));
    } else {
      expect(afterFailure).toMatchObject({ status: 'error', stale: true, retainedPrevious: true,
        failureReason: 'publication_failed' });
      expect(new Date(afterFailure.captured_at!).getTime()).toBe(new Date(previous.captured_at!).getTime());
    }
    if (mode === 'timer') {
      expect(result.scheduled).toEqual([['timeout', 60000], ['interval', 60000]]);
      expect(result.logs).toHaveLength(5); // first cycle fails at trace; overlap skips; next cycle succeeds
      expect(result.logs.at(-1)).toContain('"published":1');
      expect(result.closed).toBe(0); // timer keeps the shared pool open for the next cycle
      expect(await state('trace')).toMatchObject({ status: 'ok', retainedPrevious: false });
    } else {
      expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace' ORDER BY id")).rows).toEqual(nodes);
      expect((await pool.query("SELECT * FROM topology_edges WHERE class='trace' ORDER BY id")).rows).toEqual(edges);
    }
    if (mode === 'cli') expect(result).toMatchObject({ code: 1, closed: 1 });
    if (!mode.startsWith('idle') && mode !== 'rollback')
      expect(result).toMatchObject({ originalCode: '25P04', failureAttempts: 1 });
  }, 20_000);
  it('trace still rejects if even its failure state cannot be recorded', async () => {
    await trace();
    const previous = await state('trace');
    await pool.query(`CREATE OR REPLACE FUNCTION reject_graph() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'credential=do-not-expose'; END $$;
      CREATE TRIGGER reject_publication BEFORE INSERT OR UPDATE ON topology_graph_state FOR EACH ROW EXECUTE FUNCTION reject_graph();`);
    await expect(trace([])).rejects.toThrow();
    expect(await state('trace')).toEqual(previous);
    expect((await pool.query("SELECT * FROM topology_nodes WHERE class='trace'")).rowCount).toBe(2);
  });
  it.each([false, true])('refuses a missing or generic-only target marker (generic=%s)', async generic => {
    await trace();
    const previous = await state('trace');
    await pool.query(generic ? "COMMENT ON DATABASE awsops_graph_task3 IS 'awsops-disposable-graph-test'"
      : 'COMMENT ON DATABASE awsops_graph_task3 IS NULL');
    try {
      const child = spawnSync(process.execPath, ['--experimental-vm-modules', 'lib/fixtures/graph-fatal-child.mjs', 'helper'],
        { encoding: 'utf8', timeout: 15_000, env: process.env });
      expect(child.status).not.toBe(0);
      expect(child.stderr).toContain('disposable database');
      expect(await state('trace')).toEqual(previous);
    } finally { await pool.query("COMMENT ON DATABASE awsops_graph_task3 IS 'awsops-disposable-graph-store-test'"); }
  });
  it('sends neither oversized flow payloads nor oversized identifiers to the web process', async () => {
    await seed('flow');
    await pool.query(`UPDATE inventory_resources SET resource_id=repeat('x',100000),
      data=jsonb_build_object('name', repeat('p',100000))`);
    const snapshot = await inventorySnapshot(pool, 'flow', 'self', ['alb']);
    expect(snapshot.truncated).toBe(true);
    expect(JSON.stringify(snapshot.rows).length).toBeLessThan(2048);
  });
  it('does not transfer irrelevant infra raw payloads or confuse them with missing required attributes', async () => {
    await seed('infra');
    await pool.query(`UPDATE inventory_resources SET data=jsonb_build_object(
      'name','fixture','raw_unused',repeat('x',1000000))`);
    const snapshot = await inventorySnapshot(pool, 'infra', 'self', ['vpc']);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.rows[0].data).toEqual({ name: 'fixture' });
    expect((await build('infra')).published).toBe(1);
  });
  it('never withholds the infra graph for a failed optional placement source and places it once collected', async () => {
    await seed('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type, resource_id, data, captured_at)
      VALUES ('opensearch','search',$1::jsonb,$2)`, [JSON.stringify({ domain_name: 'search', vpc_options: { VPCId: 'one' } }), recent]);
    await pool.query("UPDATE inventory_sync_runs SET status='failed' WHERE resource_type='opensearch'");
    await hostParticipation();
    expect((await build('infra')).published).toBe(1);
    const kinds = async () => (await pool.query("SELECT kind FROM topology_nodes WHERE account_id='self' AND class='infra'")).rows.map(r => r.kind);
    expect(await kinds()).not.toContain('opensearch');
    await pool.query("UPDATE inventory_sync_runs SET status='succeeded', row_count=1 WHERE resource_type='opensearch'");
    await hostParticipation();
    expect((await build('infra')).published).toBe(1);
    expect(await kinds()).toContain('opensearch');
    const placed = await pool.query(`SELECT target FROM topology_edges WHERE account_id='self' AND class='infra'
      AND rel='infra:in_vpc' AND source LIKE 'opensearch:%'`);
    expect(placed.rows.map(r => r.target)).toEqual([expect.stringMatching(/^vpc:/)]);
  });
  it('publishes the infra graph when one security group references more groups than the per-row budget holds', async () => {
    await seed('infra');
    // About 2,000 referenced groups: the reduced rule set alone would exceed the 64KiB row limit.
    const pairs = Array.from({ length: 2000 }, (_, i) => ({ GroupId: `sg-${String(i).padStart(17, '0')}`, UserId: '111111111111' }));
    await pool.query(`INSERT INTO inventory_resources(resource_type, resource_id, data, captured_at)
      VALUES ('security_group','sg-wide',$1::jsonb,$2), ('security_group','sg-peer',$3::jsonb,$2)`, [
      JSON.stringify({ group_id: 'sg-wide', vpc_id: 'one', ip_permissions: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443,
        UserIdGroupPairs: [{ GroupId: 'sg-peer' }, ...pairs] }] }), recent,
      JSON.stringify({ group_id: 'sg-peer', vpc_id: 'one', ip_permissions: [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432,
        UserIdGroupPairs: [{ GroupId: 'sg-wide' }] }] })]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='security_group'");
    await hostParticipation();
    expect((await build('infra')).published).toBe(1);
    const wide = await pool.query(`SELECT meta FROM topology_nodes WHERE account_id='self' AND class='infra' AND id LIKE 'sg:%sg-wide'`);
    expect(wide.rows[0].meta).toMatchObject({ sgReferencesOmitted: true });
    // The bounded peer still contributes its own reference; the oversized side is left out.
    const refs = await pool.query(`SELECT source, target FROM topology_edges WHERE account_id='self' AND class='infra' AND rel='infra:sg_allows'`);
    expect(refs.rows).toEqual([{ source: expect.stringMatching(/sg-wide$/), target: expect.stringMatching(/sg-peer$/) }]);
  });
  it('projects unused flow fields before byte limits while preserving its real graph inputs', async () => {
    await seed('flow');
    await pool.query(`UPDATE inventory_resources SET data=data || jsonb_build_object(
      'raw_unused',repeat('x',1000000),'resource_id','spoofed','region','spoofed')`);
    const snapshot = await inventorySnapshot(pool, 'flow', 'self', ['alb']);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.rows[0].data).toEqual({ arn: 'arn:alb', dns_name: 'web.example.test' });
    expect((await build('flow')).published).toBe(1);
    const nodes = (await pool.query("SELECT id,meta FROM topology_nodes WHERE class='flow'")).rows;
    expect(nodes[0].id).toBe('alb:arn:alb');
    expect(nodes[0].meta.row.resource_id).toBe('one');
    expect(JSON.stringify(nodes)).not.toContain('raw_unused');
  });
  it('retains every row when aggregate projected input exceeds the byte budget', async () => {
    await seed('infra');
    await build('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      SELECT 'vpc','vpc-'||n,jsonb_build_object('name', repeat('a',60000)),$1
      FROM generate_series(1,150) n`, [recent]);
    const snapshot = await inventorySnapshot(pool, 'infra', 'self', ['vpc']);
    expect(snapshot.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(snapshot.rows))).toBeLessThan(8 * 1024 * 1024 + 100000);
    expect(await build('infra')).toMatchObject({ retained: 1, reasons: ['snapshot_limit'] });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('continues a small account after skipping an oversized first collection', async () => {
    await pool.query(`INSERT INTO inventory_resources(resource_type,account_id,resource_id,data,captured_at)
      SELECT 'vpc','self','vpc-'||n,'{}',$1 FROM generate_series(1,8193) n`, [recent]);
    await seed('infra', recent, '111122223333');
    await pool.query("UPDATE inventory_sync_runs SET row_count=8194 WHERE resource_type='vpc'");
    expect(await build('infra')).toMatchObject({ published: 1, retained: 0, skipped: 1, reasons: ['snapshot_limit'] });
    expect(await state('infra', '111122223333')).toMatchObject({ retainedPrevious: false, status: 'ok' });
  });
  it('projects skip/count reasons without widening reader metadata', async () => {
    const projection = readFileSync(resolve(migrations, readdirSync(migrations).find(f => f.endsWith('_graph_projection_parity.sql'))!), 'utf8');
    await pool.query(projection); await pool.query(projection);
    await pool.query(`INSERT INTO topology_graph_state(account_id,class,status,attempted_at,details)
      VALUES ('self','infra','unavailable',now(),$1)`, [{ sourceAttempted: false, lastSourceAttemptedAtMs: 1000,
      failureReason: 'not_attempted', secret: 'PRIVATE', sources: [{ sourceId: 'inventory:vpc',
        status: 'partial', producerStatus: 'succeeded', itemCount: 1, reasons: ['count_not_confirmed','PRIVATE'] }] }]);
    const row = (await pool.query('SELECT details FROM sql_reader.topology_graph_state')).rows[0];
    expect(row.details).toMatchObject({ sourceAttempted: false, failureReason: 'not_attempted' });
    expect(row.details.sources[0].reasons).toEqual(['count_not_confirmed']);
    expect(JSON.stringify(row)).not.toContain('PRIVATE');
    expect(row.details).not.toHaveProperty('lastSourceAttemptedAtMs');
  });

  it('does not overwrite a newer collection attempt with older skip evidence', async () => {
    await seed('infra'); await build('infra');
    const previous = await state('infra');
    await recordUnattempted(pool, 'infra', 0x696e6672, ['self'], old);
    expect(await state('infra')).toEqual(previous);
  });

  it('prioritizes accounts whose source reads were not attempted', async () => {
    const member = '111122223333';
    await seed('infra'); await seed('infra', recent, member);
    await pool.query(`INSERT INTO topology_graph_state(account_id,class,status,attempted_at,details)
      VALUES ('self','infra','ok',$1,'{}'),($2,'infra','unavailable',$1,'{"sourceAttempted":false}')`, [recent, member]);
    expect((await inventoryAccounts(pool, 'infra', INFRA_TYPES))?.accounts.slice(0, 2)).toEqual(['self', member]);
    await pool.query(`INSERT INTO topology_graph_state(account_id,class,status,attempted_at,details)
      SELECT account_id,'flow',status,attempted_at,details FROM topology_graph_state WHERE class='infra'`);
    expect((await inventoryAccounts(pool, 'flow', INFRA_TYPES))?.accounts[0]).toBe(member);
  });
  it.each(['flow', 'infra'])('rotates all accounts over repeated two-account %s passes', async cls => {
    const accounts = ['self', ...Array.from({ length: 6 }, (_, i) => `10000000000${i}`)];
    for (const account of accounts) await seed(cls, recent, account);
    await pool.query('UPDATE inventory_sync_runs SET row_count=$1 WHERE resource_type=$2',
      [accounts.length, cls === 'flow' ? 'alb' : 'vpc']);
    for (let pass = 0; pass < (cls === 'infra' ? 6 : 4); pass++) {
      let ticks = 0;
      const timer = vi.spyOn(performance, 'now').mockImplementation(() => ticks++ <= 2 ? 0 : 31_000);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + pass * 1000);
      try { expect(await build(cls)).toMatchObject({ published: 2, skipped: 5 }); }
      finally { timer.mockRestore(); clock.mockRestore(); }
    }
    const published = (await pool.query('SELECT DISTINCT account_id FROM topology_nodes WHERE class=$1', [cls]))
      .rows.map(row => row.account_id).sort();
    expect(published).toEqual([...accounts].sort());
  });
  it('continues later accounts after a source read fails and reports the first safe failure code', async () => {
    const member = '111122223333';
    await seed('infra'); await seed('infra', recent, member);
    await pool.query("UPDATE inventory_sync_runs SET row_count=2 WHERE resource_type='vpc'");
    const failure = Object.assign(new Error('fixture source failure'), { code: '42501' });
    const wrapped = { connect: async () => {
      const client = await pool.connect(), query = client.query.bind(client);
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: (sql: string, args?: unknown[]) => {
          if (sql.includes('WITH bounded') && args?.[0] === 'self') return Promise.reject(failure);
          return query(sql, args);
        } };
    } };
    await expect(rebuildInfraGraph(wrapped as never)).resolves.toMatchObject({ published: 1, failed: 1, failureCode: '42501' });
    expect(await state('infra', member)).toMatchObject({ status: 'ok', retainedPrevious: false });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE account_id=$1", [member])).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('records budget-skipped source reads without changing the saved graph', async () => {
    await seed('infra'); await build('infra');
    const previous = await state('infra');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(previous.attempted_at!).getTime() + 1000);
    const timer = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(31_000);
    try {
      expect(await build('infra')).toMatchObject({ skipped: 1, reasons: ['time_limit'] });
      expect(await state('infra')).toMatchObject({ status: 'unavailable', sourceAttempted: false,
        failureReason: 'not_attempted', retainedPrevious: true, captured_at: previous.captured_at });
      expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
    } finally { timer.mockRestore(); clock.mockRestore(); }
  });

  it('uses one per-pool rebuild admission slot and leaves request reads available', async () => {
    await seed('infra');
    let unblock!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    let once = false;
    const wrapped = { connect: async () => {
      const client = await pool.connect();
      const query = client.query.bind(client);
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: async (sql: string, args?: unknown[]) => {
        const result = await query(sql, args);
        if (sql.includes('FROM inventory_sync_runs') && !once) {
          once = true; entered(); await blocked;
        }
        return result;
      } };
    } };
    const first = rebuildInfraGraph(wrapped as never);
    await ready;
    try {
      expect(await rebuildInfraGraph(wrapped as never)).toMatchObject({ skipped: 1, reasons: ['rebuild_busy'] });
      expect((await rebuildGraph(wrapped as never)).reasons).not.toContain('rebuild_busy');
      expect((await pool.query('SELECT 42 AS value')).rows[0].value).toBe(42);
    } finally { unblock(); await first; }
  });
  it('discloses undiscovered accounts when the bounded account budget is exceeded', async () => {
    await pool.query(`INSERT INTO accounts(account_id,alias,external_id,all_regions)
      SELECT lpad(n::text,12,'0'),'fixture','fixture-only',true FROM generate_series(1,102) n;
      INSERT INTO inventory_resources(resource_type,account_id,resource_id,data,captured_at)
      SELECT 'vpc',lpad(n::text,12,'0'),'one','{}',now() FROM generate_series(1,102) n;
      UPDATE inventory_sync_runs SET row_count=102 WHERE resource_type='vpc'`);
    await pool.query(`INSERT INTO inventory_snapshots(account_id,captured_at,resource_type,resource_count)
      SELECT a.account_id,$1,t,CASE WHEN t='vpc' THEN 1 ELSE 0 END
      FROM accounts a CROSS JOIN unnest($2::text[]) t`,
    [recent, requiredTypes.filter(t => !HOST_ONLY_TREND_TYPES.has(t))]);
    const result = await build('infra');
    expect(result).toMatchObject({ published: 100, skipped: 1, accountsTruncated: true,
      selfInfraComplete: true, reasons: ['account_limit'] });
    expect((await pool.query('SELECT count(*)::int AS n FROM topology_graph_state')).rows[0].n).toBe(100);
  });
  it('rolls back graph expansion beyond its budget and discloses the retained snapshot', async () => {
    await seed('infra');
    await build('infra');
    await pool.query(`INSERT INTO inventory_resources(resource_type,resource_id,data,captured_at)
      SELECT 'ec2','instance-'||n,jsonb_build_object('security_group_ids',
        (SELECT jsonb_agg('sg-'||n||'-'||m) FROM generate_series(1,500) m)), $1
      FROM generate_series(1,9) n`, [recent]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=9 WHERE resource_type='ec2'");
    await hostParticipation();
    expect(await build('infra')).toMatchObject({ retained: 1, reasons: ['graph_limit'] });
    expect(await state('infra')).toMatchObject({ status: 'partial', retainedPrevious: true, graphTruncated: true });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE class='infra'")).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('bounds relation-lock waits and records a failed collection without sweeping', async () => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE inventory_resources IN ACCESS EXCLUSIVE MODE');
    try {
      const outcome = await Promise.race([
        build('infra').then(() => 'unexpected success', () => 'failed'),
        new Promise(resolve => setTimeout(() => resolve('waited'), 800)),
      ]);
      expect(outcome).toBe('failed');
      expect(await state('infra')).toMatchObject({ status: 'error', captured_at: previous.captured_at,
        retainedPrevious: true, failureReason: 'source_read_failed' });
    } finally { await holder.query('ROLLBACK'); holder.release(); }
  });
  it.each(['flow', 'infra'])('%s does not renew stale source data with a fresh publication', async cls => {
    await seed(cls, old);
    expect((await build(cls)).nodes).toBeGreaterThan(0);
    const result = await state(cls);
    expect(result).toMatchObject({ status: 'ok', stale: true });
    expect(result.sources).toEqual(expect.arrayContaining([expect.objectContaining({
      sourceId: `inventory:${cls === 'flow' ? 'alb' : 'vpc'}`, capturedAtMs: Date.parse(old),
      lastSuccessAtMs: Date.parse(recent), scope: 'account',
    })]));
  });
  it.each(['flow', 'infra'])('%s retains graph and original publication evidence after collection failure', async cls => {
    await seed(cls);
    await build(cls);
    const previous = await state(cls);
    await pool.query(`DELETE FROM inventory_resources;
      UPDATE inventory_sync_runs SET status='failed', finished_at=now();`);
    await build(cls);
    const result = await state(cls);
    expect(result).toMatchObject({ status: 'error', stale: true, retainedPrevious: true,
      captured_at: previous.captured_at, publishedSources: previous.publishedSources });
    expect((await pool.query('SELECT count(*)::int AS n FROM topology_nodes WHERE class=$1', [cls])).rows[0].n).toBeGreaterThan(0);
  });
  it('retains a vanished host infra source until explicit successful-empty evidence arrives', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    await pool.query(`INSERT INTO inventory_resources(resource_type, resource_id, data, captured_at) VALUES
      ('vpc','vpc-kept','{}',$1), ('subnet','subnet-lost','{"vpc_id":"vpc-kept"}',$1)`, [recent]);
    await pool.query(`INSERT INTO inventory_sync_runs
      (resource_type, status, started_at, finished_at, last_success_at, row_count, unknown_attribute_count)
      SELECT t, 'succeeded', $1, $1, $1, 1, 0 FROM unnest(ARRAY['vpc','subnet']) t
      ON CONFLICT(resource_type,account_id) DO UPDATE SET row_count=1`, [recent]);
    await hostParticipation();
    await build('infra');
    clock.mockImplementation(() => new Date().getTime()); // PostgreSQL publication uses its real clock.
    const previous = await state('infra');
    const nodes = (await pool.query("SELECT * FROM topology_nodes WHERE account_id='self' AND class='infra' ORDER BY id")).rows;
    expect(nodes.map(node => node.id)).toEqual(['subnet:subnet-lost', 'vpc:vpc-kept']);
    expect(previous).toMatchObject({ status: 'ok', stale: false, retainedPrevious: false });
    // Enrichment sources (rds_cluster, rds_proxy and the nested-placement types) are evaluated
    // separately, never published sources.
    const enrichment = ['rds_cluster', 'rds_proxy', ...INFRA_PLACEMENT_ENRICHMENT];
    expect(previous.publishedSources).toHaveLength(INFRA_TYPES.filter(type => !enrichment.includes(type)).length);

    await pool.query(`DELETE FROM inventory_resources WHERE resource_type='subnet';
      DELETE FROM inventory_sync_runs WHERE resource_type='subnet';`);
    for (const offset of [1_000, 2_000]) {
      clock.mockReturnValue(now + offset);
      await build('infra');
      expect((await pool.query("SELECT * FROM topology_nodes WHERE account_id='self' AND class='infra' ORDER BY id")).rows).toEqual(nodes);
      const result = await state('infra');
      expect(result).toMatchObject({ status: 'unavailable', stale: true, retainedPrevious: true,
        captured_at: previous.captured_at, publishedSources: previous.publishedSources });
      expect(new Date(result.attempted_at!).getTime()).toBe(now + offset);
      expect(result.sources).toContainEqual(expect.objectContaining({
        sourceId: 'inventory:subnet', status: 'unavailable', producerStatus: 'unknown', reasons: ['missing_ledger'],
      }));
    }

    await pool.query(`INSERT INTO inventory_sync_runs
      (resource_type, status, started_at, finished_at, last_success_at, row_count, unknown_attribute_count)
      VALUES ('subnet', 'succeeded', $1, $1, $1, 0, 0)`, [recent]);
    await hostParticipation();
    clock.mockReturnValue(now + 3_000);
    await build('infra');
    clock.mockImplementation(() => new Date().getTime());
    const confirmed = await state('infra');
    expect(confirmed).toMatchObject({ status: 'ok', stale: false, retainedPrevious: false });
    expect(new Date(confirmed.captured_at!).getTime()).toBeGreaterThan(new Date(previous.captured_at!).getTime());
    expect(confirmed.publishedSources).toContainEqual(expect.objectContaining({
      sourceId: 'inventory:subnet', status: 'empty', producerStatus: 'succeeded', itemCount: 0, reasons: [],
    }));
    expect((await pool.query("SELECT id FROM topology_nodes WHERE account_id='self' AND class='infra' ORDER BY id")).rows)
      .toEqual([{ id: 'vpc:vpc-kept' }]);
  });
  it.each(['flow', 'infra'])('%s publishes a confirmed successful zero and sweeps the old graph', async cls => {
    await seed(cls);
    await build(cls);
    await pool.query(`DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0;`);
    await hostParticipation();
    await build(cls);
    expect(await state(cls)).toMatchObject({ status: 'empty', stale: false, retainedPrevious: false });
    expect((await pool.query('SELECT * FROM topology_nodes WHERE class=$1', [cls])).rows).toEqual([]);
  });
  it.each([1, null])('missing rows with producer count %s are not a confirmed successful zero', async count => {
    await seed('infra');
    await build('infra');
    await pool.query('DELETE FROM inventory_resources');
    await pool.query("UPDATE inventory_sync_runs SET row_count=$1 WHERE resource_type='vpc'", [count]);
    await build('infra');
    expect(await state('infra')).toMatchObject({ status: 'partial', stale: true, retainedPrevious: true });
    expect((await pool.query('SELECT * FROM topology_nodes')).rowCount).toBeGreaterThan(0);
  });
  it.each(['partial', 'running', 'missing', 'unknown_attributes'])('does not sweep an empty %s collection', async mode => {
    await seed('infra');
    await build('infra');
    await pool.query('DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0');
    if (mode === 'missing') await pool.query('DELETE FROM inventory_sync_runs');
    else if (mode === 'unknown_attributes') await pool.query('UPDATE inventory_sync_runs SET unknown_attribute_count=NULL');
    else await pool.query('UPDATE inventory_sync_runs SET status=$1', [mode]);
    await build('infra');
    expect(await state('infra')).toMatchObject({ stale: true, retainedPrevious: true });
    expect((await pool.query('SELECT * FROM topology_nodes')).rowCount).toBeGreaterThan(0);
  });
  it('keeps unknown capture/ledger distinct from successful empty', async () => {
    await pool.query('DELETE FROM inventory_sync_runs');
    await build('flow');
    expect(await state('flow')).toMatchObject({ status: 'unavailable', stale: true });
    expect(await state('infra')).toMatchObject({ status: 'unknown', stale: true });
  });
  it('does not use fresh inventory to certify an old graph', async () => {
    await seed('infra');
    await build('infra');
    await pool.query(`UPDATE topology_graph_state SET captured_at=$1`, [old]);
    expect(await state('infra')).toMatchObject({ stale: true });
  });
  it('retains publication and records a failed write without leaking provider errors', async () => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    await pool.query(`CREATE OR REPLACE FUNCTION reject_graph() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'credential=do-not-expose'; END $$;
      CREATE TRIGGER reject_publication BEFORE INSERT OR UPDATE ON topology_nodes
      FOR EACH ROW EXECUTE FUNCTION reject_graph();`);
    const result = await build('infra');
    expect(result).toMatchObject({ failed: 1, failureCode: 'P0001' });
    expect(JSON.stringify(result)).not.toContain('credential');
    expect(await state('infra')).toMatchObject({ status: 'error', retainedPrevious: true,
      captured_at: previous.captured_at, publishedSources: previous.publishedSources });
    expect(JSON.stringify(await state('infra'))).not.toContain('credential');
  });
  it('older and equal attempts cannot replace graph or state', async () => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(old));
    await pool.query(`DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0`);
    await build('infra');
    vi.restoreAllMocks();
    expect(await state('infra')).toEqual(previous);
    await graphTransaction(pool, false, async client => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [0x696e6672]);
      expect(await writeGraphState(client, 'self', {
        status: 'error', publish: false, attemptedAt: new Date(previous.attempted_at!).toISOString(), details: {},
      }, 'infra' as never)).toBe(false);
    });
    expect((await pool.query('SELECT * FROM topology_nodes')).rowCount).toBeGreaterThan(0);
  });
  it('aggregate API scope is unknown; a vanished member keeps its own last-good graph', async () => {
    await seed('infra', recent, '111122223333');
    await build('infra');
    expect(await state('infra', '__all__')).toMatchObject({ status: 'unknown', stale: true, coverage: 'unknown' });
    await pool.query(`DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET status='failed'`);
    await build('infra');
    expect(await state('infra', '111122223333')).toMatchObject({ status: 'error', retainedPrevious: true });
  });
  it('confirms member emptiness from current participation snapshots, with only the real aggregate ledger', async () => {
    const account = '111122223333';
    await seed('infra', recent, account); await build('infra');
    await pool.query("DELETE FROM inventory_resources WHERE account_id=$1", [account]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=0 WHERE resource_type='vpc'");
    await pool.query("UPDATE inventory_snapshots SET resource_count=0 WHERE account_id=$1 AND resource_type='vpc'", [account]);
    await build('infra');
    expect(await state('infra', account)).toMatchObject({ status: 'empty', retainedPrevious: false });
    expect((await pool.query("SELECT * FROM topology_nodes WHERE account_id=$1", [account])).rows).toEqual([]);
    expect((await pool.query("SELECT * FROM inventory_sync_runs WHERE account_id<>'self'")).rows).toEqual([]);
  });
  it.each(['disabled', 'excluded', 'older_run'])('does not treat %s member snapshots as current participation', async reason => {
    const account = '111122223333';
    await seed('infra', recent, account); await build('infra');
    await pool.query("DELETE FROM inventory_resources WHERE account_id=$1", [account]);
    await pool.query("UPDATE inventory_sync_runs SET row_count=0 WHERE resource_type='vpc'");
    await pool.query("UPDATE inventory_snapshots SET resource_count=0 WHERE account_id=$1 AND resource_type='vpc'", [account]);
    if (reason === 'disabled') await pool.query('UPDATE accounts SET enabled=false WHERE account_id=$1', [account]);
    if (reason === 'excluded') await pool.query('UPDATE accounts SET all_regions=false WHERE account_id=$1', [account]);
    if (reason === 'older_run') await pool.query("UPDATE inventory_sync_runs SET started_at=started_at+interval '1 second', finished_at=finished_at+interval '2 seconds', last_success_at=last_success_at+interval '2 seconds' WHERE resource_type='vpc'");
    await build('infra');
    expect(await state('infra', account)).toMatchObject({ status: 'unavailable', retainedPrevious: true });
    expect((await pool.query("SELECT id FROM topology_nodes WHERE account_id=$1", [account])).rows).toEqual([{ id: 'vpc:one' }]);
  });
  it('discloses a missing infra source even with no rows or prior publication for that type', async () => {
    await seed('infra');
    await pool.query("DELETE FROM inventory_sync_runs WHERE resource_type='neptune_cluster'");
    await build('infra');
    expect((await state('infra')).sources).toContainEqual(expect.objectContaining({
      sourceId: 'inventory:neptune_cluster', status: 'unavailable', reasons: expect.arrayContaining(['missing_ledger']),
    }));
    expect(await state('infra')).toMatchObject({ retainedPrevious: false, captured_at: null });
  });
  it('does not infer member successful absence from the host aggregate ledger', async () => {
    await seed('infra', recent, '111122223333');
    await build('infra');
    await pool.query('DELETE FROM inventory_resources');
    await build('infra');
    expect(await state('infra', '111122223333')).toMatchObject({ stale: true, retainedPrevious: true });
    expect((await pool.query("SELECT * FROM topology_nodes WHERE account_id='111122223333'")).rowCount).toBeGreaterThan(0);
  });
  it('retains the graph and reports a source-read failure during ledger schema rollout', async () => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    await pool.query('ALTER TABLE inventory_sync_runs RENAME TO inventory_sync_runs_unavailable');
    try {
      await expect(build('infra')).rejects.toThrow();
      expect(await state('infra')).toMatchObject({ status: 'error', stale: true, retainedPrevious: true,
        failureReason: 'source_read_failed', captured_at: previous.captured_at });
      expect((await pool.query('SELECT * FROM topology_nodes')).rowCount).toBeGreaterThan(0);
    } finally { await pool.query('ALTER TABLE inventory_sync_runs_unavailable RENAME TO inventory_sync_runs'); }
  });
  it('API nodes and state stay on one snapshot across a concurrent publication', async () => {
    await seed('infra');
    await build('infra');
    const previous = await state('infra');
    api.pool = { connect: async () => {
      const client = await pool.connect();
      const query = client.query.bind(client);
      return { on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client), query: async (sql: string, args?: unknown[]) => {
        const result = await query(sql, args);
        if (sql.includes('FROM topology_graph_state')) {
          await pool.query('DELETE FROM inventory_resources; UPDATE inventory_sync_runs SET row_count=0');
          await hostParticipation();
          await build('infra');
        }
        return result;
      } };
    } };
    const body = await (await GET(new Request('http://localhost/api/graph?class=infra'))).json();
    expect(body.collection.captured_at).toBe(new Date(previous.captured_at!).toISOString());
    expect(body.nodes.length).toBeGreaterThan(0);
    expect((await pool.query('SELECT * FROM topology_nodes')).rows).toEqual([]);
  });
  it('API can read retained nodes before the state migration without an aborted transaction', async () => {
    await seed('infra');
    await build('infra');
    await pool.query('ALTER TABLE topology_graph_state RENAME TO topology_graph_state_unavailable');
    try {
      const response = await GET(new Request('http://localhost/api/graph?class=infra'));
      const body = await response.json();
      expect(response.status).toBe(200);
      expect(body.collection.status).toBe('unknown');
      expect(body.nodes.length).toBeGreaterThan(0);
    } finally { await pool.query('ALTER TABLE topology_graph_state_unavailable RENAME TO topology_graph_state'); }
  });
});
