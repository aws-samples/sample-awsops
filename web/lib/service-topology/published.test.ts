import { expect, it } from 'vitest';
import { projectPublished, type GraphRow } from './published';
import type { Layer, Manifest } from './snapshot';
const source = (layer: Layer): Manifest => ({
  source: layer,
  generation: 'run',
  status: 'ok',
  capturedAt: '2026-01-01T12:00:00Z',
  attemptedAt: null,
  window: null,
  stale: false,
  retained: false,
  capped: false,
});
const row = (layer: Layer, id: string): GraphRow => ({
  layer,
  id,
  kind: 'rds',
  label: 'orders',
  nativeKind: 'rds',
  nativeId: 'orders',
  region: 'us-west-2',
});
it('merges qualified configuration identities, preserves claim separation and rewrites only actual pairs', () => {
  const rows = [
    row('inventory', 'one'),
    row('infra', 'two'),
    row('trace', 'db'),
    { ...row('trace', 'runtime'), kind: 'runtime' },
  ];
  const sources = ['inventory', 'infra', 'trace'].map((l) => source(l as Layer));
  const snap = projectPublished(
    rows,
    [
      {
        layer: 'trace',
        source: 'runtime',
        target: 'db',
        rel: 'calls',
        confidence: 'observed',
        meta: { spanCount: 17 },
      },
    ],
    sources,
  );
  expect(snap.entities).toHaveLength(3);
  expect(snap.entities.find((e) => e.layers.length === 2)?.layers).toEqual(['infra', 'inventory']);
  expect(snap.entities.find((e) => e.kind === 'runtime')?.claim).toBe(true);
  expect(snap.relations[0].spanCount).toBe(17);
  // A stale source keeps the native key it read; only the currency claim weakens, and the layer is
  // disclosed as non-current through its gap instead of splitting the resource into two entities.
  const stale = projectPublished(
    rows,
    [],
    sources.map((s) => ({ ...s, stale: true })),
  );
  expect(stale.entities).toHaveLength(3);
  expect(stale.entities.find((e) => e.layers.length === 2)?.layers).toEqual(['infra', 'inventory']);
  expect(stale.gaps).toEqual(
    expect.arrayContaining(['inventory:stale_or_unknown', 'infra:stale_or_unknown', 'trace:stale_or_unknown']),
  );
});

it.each([
  ['stale', { stale: true }],
  ['partial', { status: 'partial' as const }],
  ['capped', { capped: true }],
  ['retained', { retained: true }],
])('keeps one native entity and discloses the flow layer when its manifest is %s', (name, over) => {
  const alb = (layer: 'flow' | 'inventory', id: string, vpc?: string, cluster?: string): GraphRow => ({
    layer,
    id,
    kind: 'alb',
    label: layer === 'flow' ? 'web.example.test' : 'web',
    region: 'us-east-1',
    nativeKind: 'alb',
    nativeId: 'web',
    vpc,
    cluster,
  });
  const flow = { ...source('flow'), ...over },
    inventory = { ...source('inventory'), sourceId: 'inventory:alb' };
  // The publisher emits flow/infra/trace rows before inventory rows; check that order and its reverse.
  for (const order of ['flow-first', 'inventory-first']) {
    const rows = [alb('flow', 'alb:arn', 'vpc-old', 'old-cluster'), alb('inventory', '["alb","us-east-1","web"]', 'vpc-new')];
    const snap = projectPublished(order === 'flow-first' ? rows : rows.reverse(), [], [flow, inventory]);
    expect(snap.entities).toHaveLength(1);
    expect(snap.entities[0].layers).toEqual(['flow', 'inventory']);
    // The current inventory row supplies placement; the non-current flow row supplies none of it,
    // not even the field the current row lacks.
    expect(snap.entities[0]).toMatchObject({ vpc: 'vpc-new', cluster: null, label: 'web' });
    expect(snap.gaps).toContain('flow:' + (name === 'partial' ? 'partial' : name === 'stale' ? 'stale_or_unknown' : name));
  }
  // With both sources current, a later row fills only what the first lacked.
  const healthy = projectPublished(
    [alb('flow', 'alb:arn', undefined, 'blue'), alb('inventory', '["alb","us-east-1","web"]', 'vpc-new')],
    [],
    [source('flow'), inventory],
  );
  expect(healthy.entities[0]).toMatchObject({ vpc: 'vpc-new', cluster: 'blue', label: 'web.example.test' });
  // With no current layer, the first non-current row's placement is kept (the entity is shown as not current).
  const none = projectPublished(
    [alb('flow', 'alb:arn', 'vpc-old'), alb('inventory', '["alb","us-east-1","web"]')],
    [],
    [flow, { ...inventory, stale: true }],
  );
  expect(none.entities[0].vpc).toBe('vpc-old');
});

it('connects each trace pair only to its exact host infra endpoints and never fans out same-service dependencies', () => {
  const account = '111111111111',
    region = 'us-west-2';
  const rows: GraphRow[] = [{ layer: 'trace', kind: 'service', id: 's', label: 'checkout' }];
  const links: import('./published').GraphLink[] = [];
  for (const suffix of ['a', 'b']) {
    const instance = 'i-' + suffix.repeat(8),
      db = 'orders-' + suffix,
      host = db + '.internal';
    rows.push(
      {
        layer: 'infra',
        kind: 'ec2',
        id: 'instance-' + suffix,
        label: instance,
        nativeKind: 'ec2',
        nativeId: instance,
        region,
      },
      {
        layer: 'infra',
        kind: 'rds',
        id: 'rds-' + suffix,
        label: db,
        nativeKind: 'rds',
        nativeId: db,
        region,
        hosts: [host],
      },
      { layer: 'trace', kind: 'db', id: 'reported-' + suffix, label: host, hosts: [host] },
    );
    links.push({
      layer: 'trace',
      source: 's',
      target: 'reported-' + suffix,
      rel: 'queries',
      confidence: 'observed',
      pairs: [
        {
          account,
          region,
          instance_ref: 'instance-' + suffix,
          database_ref: 'rds-' + suffix,
          instance_id: instance,
          db_host: host,
          source_id: 'tempo:1',
          provenance: 'trace_span',
          observed_at_ms: 1500,
        },
      ],
    });
  }
  const sources = [source('infra'), { ...source('trace'), window: { start: 1000, end: 2000 } }];
  const view = projectPublished(rows, links, sources, account);
  const names = new Map(view.entities.map((e) => [e.id, e.label]));
  const pairs = view.relations
    .filter((r) => r.kind === 'instance-database')
    .map((r) => [names.get(r.source), names.get(r.target)])
    .sort();
  expect(pairs).toEqual([
    ['i-aaaaaaaa', 'orders-a'],
    ['i-bbbbbbbb', 'orders-b'],
  ]);
  expect(view.relations.filter((r) => r.kind === 'database-record')).toHaveLength(2);
  expect(projectPublished(rows, links, sources, '222222222222').relations).toHaveLength(2);
  expect(
    projectPublished(
      rows,
      links,
      sources.map((s) => ({ ...s, retained: true })),
      account,
    ).relations,
  ).toHaveLength(2);
});

it('bounds a large publication deterministically, retains service priority and discloses removed pairs', async () => {
  const { boundPublication } = await import('./publication-limit');
  const rows:GraphRow[]=[row('trace','db-a'),row('trace','db-b'),{layer:'trace',id:'s',kind:'service',label:'orders'}];
  const original = projectPublished(rows,[{layer:'trace',source:'s',target:'db-b',rel:'queries',confidence:'observed'}],[source('trace')]);
  const bounded=boundPublication(original,{nodes:1,edges:1,bytes:4096});
  expect(bounded.entities.map(e=>e.kind)).toEqual(['service']);
  expect(bounded.relations).toHaveLength(0);
  expect(bounded.gaps).toContain('projection_limit:entities_omitted=2');
  expect(bounded.gaps).toContain('projection_limit:relations_omitted=1');
  expect(original.entities).toHaveLength(3);
});


it.each(['route_table','neptune_cluster'])('merges a qualified %s placement and inventory record', kind => {
  const inputs = [row('inventory','one'),row('infra','two')].map(r => ({...r,kind,nativeKind:kind}));
  const snap = projectPublished(inputs, [], [source('inventory'),source('infra')]);
  expect(snap.entities).toHaveLength(1);
  expect(snap.entities[0]).toMatchObject({kind,layers:['infra','inventory']});
});


it.each(['cloudfront','route53','waf','apigatewayv2_api'])('joins scoped %s flow and inventory evidence', kind => {
  const rows = [row('inventory','inventory-id'),row('flow','flow-id')].map(r => ({ ...r,kind,nativeKind:kind }));
  const sources = [source('inventory'),source('flow')];
  expect(projectPublished(rows,[],sources).entities).toHaveLength(1);
  expect(projectPublished([rows[0],{...rows[1],region:'another-region'}],[],sources).entities).toHaveLength(2);
});

it('keeps the infra context relations and optional placement sources out of the service topology', async () => {
  const { SERVICE_INVENTORY_TYPES, SERVICE_EXCLUDED_RELATIONS } = await import('./read-published');
  const { INFRA_PLACEMENT_ENRICHMENT } = await import('../graph-inventory-read');
  for (const optional of INFRA_PLACEMENT_ENRICHMENT.filter((t) => t !== 'vpc_endpoint')) {
    expect(SERVICE_INVENTORY_TYPES).not.toContain(optional);
  }
  expect([...SERVICE_EXCLUDED_RELATIONS].sort()).toEqual(['infra:belongs_to_vpc', 'infra:sg_allows']);
});
