import { describe, it, expect } from 'vitest';
import { buildInfraGraph, idsFrom } from './infra-topology';
import { infraNodeId } from './graph-identity';

describe('idsFrom', () => {
  it('handles string | {GroupId} | {SubnetId} | availability_zones[].SubnetId arrays', () => {
    expect(idsFrom(['sg-1', 'sg-2'])).toEqual(['sg-1', 'sg-2']);
    expect(idsFrom([{ GroupId: 'sg-3' }])).toEqual(['sg-3']);
    expect(idsFrom([{ SubnetId: 'subnet-a' }, { SubnetId: 'subnet-b' }])).toEqual(['subnet-a', 'subnet-b']);
    expect(idsFrom('subnet-x')).toEqual(['subnet-x']);
    expect(idsFrom(null)).toEqual([]);
  });
});

describe('buildInfraGraph', () => {
  const vpcs = [{ resource_type: 'vpc', resource_id: 'vpc-1', data: { tags: { Name: 'mgmt-vpc' } } }];
  const subnets = [{ resource_type: 'subnet', resource_id: 'subnet-a', data: { vpc_id: 'vpc-1', tags: { Name: 'app-a' } } }];
  const securityGroups = [
    { resource_type: 'security_group', resource_id: 'sg-1', data: { group_name: 'web-sg' } },
    { resource_type: 'security_group', resource_id: 'sg-def', data: { group_name: 'default' } },
  ];

  it('emits resource -> vpc/subnet/sg edges with the infra rel ontology', () => {
    const resources = [{
      resource_type: 'alb', resource_id: 'my-lb',
      data: { vpc_id: 'vpc-1', availability_zones: [{ SubnetId: 'subnet-a' }], security_groups: [{ GroupId: 'sg-1' }] },
    }];
    const g = buildInfraGraph({ resources, vpcs, subnets, securityGroups });
    const rid = 'alb:my-lb';
    expect(g.nodes.find((n) => n.id === rid)?.kind).toBe('alb');
    expect(g.nodes.find((n) => n.id === 'vpc:vpc-1')?.label).toBe('mgmt-vpc');   // inventory name wins
    expect(g.nodes.find((n) => n.id === 'subnet:subnet-a')?.label).toBe('app-a');
    expect(g.edges.filter((e) => e.source === rid).map((e) => e.rel).sort()).toEqual(['infra:in_subnet', 'infra:in_vpc', 'infra:uses_sg']);
    // The subnet's own VPC membership is a distinct structural rel, never a placement member.
    expect(g.edges.filter((e) => e.source !== rid).map((e) => [e.source, e.rel, e.target]))
      .toEqual([['subnet:subnet-a', 'infra:belongs_to_vpc', 'vpc:vpc-1']]);
    expect(g.edges.find((e) => e.rel === 'infra:uses_sg')?.target).toBe('sg:sg-1');
  });

  it('flags the default security group on its node meta', () => {
    const g = buildInfraGraph({ resources: [], vpcs, subnets, securityGroups });
    expect(g.nodes.find((n) => n.id === 'sg:sg-def')?.meta?.default).toBe(true);
    expect(g.nodes.find((n) => n.id === 'sg:sg-1')?.meta?.default).toBe(false);
  });

  it.each([{ availability_zones: ['ap-northeast-2a', 'ap-northeast-2b'] }, { availability_zones: 'ap-northeast-2a' }])(
    'does not turn Neptune availability-zone names into subnet identities: %j', ({ availability_zones }) => {
      const g = buildInfraGraph({ resources: [{ resource_type: 'neptune_cluster', resource_id: 'graph-db',
        data: { availability_zones, db_subnet_group: 'database-subnets',
          vpc_security_groups: [{ VpcSecurityGroupId: 'sg-1' }] } }],
      vpcs: [], subnets: [], securityGroups });
      expect(g.nodes.filter(node => node.kind === 'subnet')).toEqual([]);
      expect(g.edges.map(edge => [edge.rel, edge.target])).toEqual([['infra:uses_sg', 'sg:sg-1']]);
    });

  it('uses only explicit subnet identifiers from load-balancer availability-zone objects', () => {
    const g = buildInfraGraph({ resources: [{ resource_type: 'alb', resource_id: 'lb',
      data: { availability_zones: [{ ZoneName: 'ap-northeast-2a', SubnetId: 'subnet-a' },
        { ZoneName: 'ap-northeast-2b' }, { GroupId: 'sg-not-a-subnet' }, 'ap-northeast-2c', null] } }],
    vpcs: [], subnets: [], securityGroups: [] });
    expect(g.edges.map(edge => [edge.rel, edge.target])).toEqual([['infra:in_subnet', 'subnet:subnet-a']]);
  });

  it('preserves ElastiCache placement from the actual producer SecurityGroupId shape', () => {
    const region = 'ap-northeast-2';
    const source = infraNodeId('elasticache', 'cache', 'self', region);
    const target = infraNodeId('sg', 'sg-1', 'self', region);
    const g = buildInfraGraph({ resources: [{ account_id: 'self', region, resource_type: 'elasticache', resource_id: 'cache',
      data: { security_groups: [{ SecurityGroupId: 'sg-1', Status: 'active' }] } }],
    vpcs: [], subnets: [], securityGroups });
    expect(g.nodes.find(node => node.id === source)?.kind).toBe('elasticache');
    expect(g.edges).toContainEqual({ id: `infra:uses_sg:${source}->${target}`,
      source, target, rel: 'infra:uses_sg' });
  });

  it('preserves RDS security-group relationships from the inventory producer shape', () => {
    const region = 'ap-northeast-2';
    const source = infraNodeId('rds', 'orders-db', 'self', region);
    const g = buildInfraGraph({
      resources: [{
        account_id: 'self', region, resource_type: 'rds', resource_id: 'orders-db',
        data: {
          db_instance_identifier: 'orders-db', vpc_id: 'vpc-1',
          endpoint_address: 'orders-db.example.rds.amazonaws.com',
          vpc_security_groups: [
            { VpcSecurityGroupId: 'sg-1', Status: 'active' },
            { VpcSecurityGroupId: 'sg-def', Status: 'active' },
          ],
        },
      }],
      vpcs, subnets, securityGroups,
    });
    expect(g.edges.filter((e) => e.rel === 'infra:uses_sg')).toEqual(['sg-1', 'sg-def'].map(id => {
      const target = infraNodeId('sg', id, 'self', region);
      return { id: `infra:uses_sg:${source}->${target}`, source, target, rel: 'infra:uses_sg' };
    }));
    expect(g.nodes.find((n) => n.id === source)?.meta?.host).toBe('orders-db.example.rds.amazonaws.com');
  });

  it('preserves every Lambda vpc_subnet_ids relationship and deduplicates overlapping fields', () => {
    const g = buildInfraGraph({
      resources: [{
        resource_type: 'lambda', resource_id: 'orders-handler',
        data: {
          name: 'orders-handler', vpc_id: 'vpc-1',
          vpc_subnet_ids: ['subnet-a', 'subnet-b', 'subnet-b'],
          vpc_security_group_ids: ['sg-1'], subnet_ids: ['subnet-a'],
        },
      }],
      vpcs, subnets, securityGroups,
    });
    expect(g.edges.filter((e) => e.rel === 'infra:in_subnet').map((e) => [e.source, e.target])).toEqual([
      ['lambda:orders-handler', 'subnet:subnet-a'],
      ['lambda:orders-handler', 'subnet:subnet-b'],
    ]);
    expect(g.edges.filter((e) => e.rel === 'infra:uses_sg').map((e) => e.target)).toEqual(['sg:sg-1']);
    const nodeIds = new Set(g.nodes.map((n) => n.id));
    expect(g.edges.every((e) => nodeIds.has(e.source) && nodeIds.has(e.target))).toBe(true);
  });

  it('skips resources with no network context (not part of the infra graph)', () => {
    const resources = [{ resource_type: 'route53', resource_id: 'r1', data: { name: 'x.example.com' } }];
    const g = buildInfraGraph({ resources, vpcs: [], subnets: [], securityGroups: [] });
    expect(g.nodes.find((n) => n.id === 'route53:r1')).toBeUndefined();
    expect(g.edges).toHaveLength(0);
  });

  it('stamps meta.host from data.endpoint_address (M2 trace-topology bridge)', () => {
    const resources = [{
      resource_type: 'rds', resource_id: 'db-1',
      data: { vpc_id: 'vpc-1', endpoint_address: 'db-1.abc123.us-east-1.rds.amazonaws.com' },
    }];
    const g = buildInfraGraph({ resources, vpcs, subnets: [], securityGroups: [] });
    expect(g.nodes.find((n) => n.id === 'rds:db-1')?.meta?.host).toBe('db-1.abc123.us-east-1.rds.amazonaws.com');
  });

  it('omits meta.host when the resource has no endpoint_address', () => {
    const resources = [{ resource_type: 'alb', resource_id: 'my-lb', data: { vpc_id: 'vpc-1' } }];
    const g = buildInfraGraph({ resources, vpcs, subnets: [], securityGroups: [] });
    expect(g.nodes.find((n) => n.id === 'alb:my-lb')?.meta).not.toHaveProperty('host');
  });

  it('keeps same-named regional RDS instances and their VPCs separate', () => {
    const resources = ['us-east-1', 'ap-northeast-2'].map((region, i) => ({
      account_id: 'self', resource_type: 'rds', resource_id: 'app-db', region,
      data: { vpc_id: `vpc-${i}`, endpoint_address: `app-db.${region}.example.test` },
    }));
    const graph = buildInfraGraph({ resources, vpcs: [], subnets: [], securityGroups: [] });
    expect(graph.nodes.filter(n => n.kind === 'rds')).toHaveLength(2);
    for (const [i, row] of resources.entries()) {
      const id = infraNodeId('rds', 'app-db', 'self', row.region);
      expect(graph.nodes.find(n => n.id === id)?.meta).toMatchObject({
        host: row.data.endpoint_address, region: row.region, legacyId: 'rds:app-db',
      });
      expect(graph.edges.filter(e => e.source === id)).toEqual([{
        id: `infra:in_vpc:${id}->${infraNodeId('vpc', `vpc-${i}`, 'self', row.region)}`,
        source: id, target: infraNodeId('vpc', `vpc-${i}`, 'self', row.region), rel: 'infra:in_vpc',
      }]);
    }
  });

  it('keeps reused network IDs and same-named Lambda functions separate by account and region', () => {
    const resources = ['111122223333', '222233334444'].flatMap(account_id =>
      ['us-east-1', 'ap-northeast-2'].map(region => ({
        account_id, region, resource_type: 'lambda', resource_id: 'handler',
        data: { vpc_id: 'vpc-shared', vpc_subnet_ids: ['subnet-shared'], vpc_security_group_ids: ['sg-shared'] },
      })));
    const graph = buildInfraGraph({ resources, vpcs: [], subnets: [], securityGroups: [] });
    expect(graph.nodes.filter(n => n.kind === 'lambda')).toHaveLength(4);
    expect(graph.nodes.filter(n => n.kind === 'vpc')).toHaveLength(4);
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    for (const edge of graph.edges) {
      expect(byId.get(edge.source)?.meta?.inventoryAccount).toBe(byId.get(edge.target)?.meta?.inventoryAccount);
      expect(byId.get(edge.source)?.meta?.region).toBe(byId.get(edge.target)?.meta?.region);
    }
  });

  it('preserves scoped inventory labels and the default-SG expansion marker', () => {
    const network = { account_id: 'self', region: 'us-east-1' };
    const graph = buildInfraGraph({
      resources: [{ ...network, resource_type: 'rds', resource_id: 'db', data: { vpc_id: 'vpc-1', security_group_ids: ['sg-def'] } }],
      vpcs: vpcs.map(v => ({ ...v, ...network })), subnets: [],
      securityGroups: securityGroups.map(g => ({ ...g, ...network })),
    });
    expect(graph.nodes.find(n => n.id === infraNodeId('vpc', 'vpc-1', 'self', network.region))?.label).toBe('mgmt-vpc');
    expect(graph.nodes.find(n => n.id === infraNodeId('sg', 'sg-def', 'self', network.region))?.meta?.default).toBe(true);
  });
});

describe('network context and nested placement', () => {
  it('marks a group whose reduced rule set the snapshot read left out', () => {
    const g = buildInfraGraph({ resources: [], vpcs: [], subnets: [], securityGroups: [
      { resource_type: 'security_group', resource_id: 'sg-wide', region: 'r', data: { ip_permissions: null, ip_permissions_egress: [] } },
      { resource_type: 'security_group', resource_id: 'sg-ok', region: 'r', data: { ip_permissions: [] } },
    ] });
    expect(g.nodes.find(n => n.id.endsWith('sg-wide'))?.meta).toMatchObject({ sgReferencesOmitted: true });
    expect(g.nodes.find(n => n.id.endsWith('sg-ok'))?.meta?.sgReferencesOmitted).toBeUndefined();
  });
  const A = '111111111111', R = 'ap-northeast-2';
  const inv = (resource_type: string, resource_id: string, data: Record<string, unknown>) =>
    ({ resource_type, resource_id, account_id: A, region: R, data });
  const id = (kind: string, raw: string) => infraNodeId(kind, raw, A, R);
  const vpcs = [inv('vpc', 'vpc-aaaaaaaa', {})];
  const subnets = [inv('subnet', 'subnet-a', { vpc_id: 'vpc-aaaaaaaa' })];
  const pair = (GroupId: string, UserId = A) => ({ GroupId, UserId });
  const sg = (gid: string, ingress: unknown[] = [], egress: unknown[] = []) =>
    inv('security_group', gid, { vpc_id: 'vpc-aaaaaaaa', owner_id: A, group_name: gid, ip_permissions: ingress, ip_permissions_egress: egress });

  it('places OpenSearch VPC domains, MSK brokers and VPC endpoints from their synced shapes', () => {
    const g = buildInfraGraph({ vpcs, subnets, securityGroups: [sg('sg-app')], resources: [
      inv('opensearch', 'search', { vpc_options: { VPCId: 'vpc-aaaaaaaa', SubnetIds: ['subnet-a'], SecurityGroupIds: ['sg-app'] } }),
      inv('msk', 'orders', { provisioned: { BrokerNodeGroupInfo: { ClientSubnets: ['subnet-a'], SecurityGroups: ['sg-app'] } } }),
      inv('vpc_endpoint', 'vpce-0123456789abcdef0', { vpc_id: 'vpc-aaaaaaaa', subnet_ids: ['subnet-a'] }),
      // A public OpenSearch domain has no VPC options: nothing to place.
      inv('opensearch', 'public-search', { vpc_options: null }),
    ] });
    const out = (raw: string, kind: string) => g.edges.filter((e) => e.source === id(kind, raw)).map((e) => [e.rel, e.target]).sort();
    expect(out('search', 'opensearch')).toEqual([['infra:in_subnet', id('subnet', 'subnet-a')], ['infra:in_vpc', id('vpc', 'vpc-aaaaaaaa')], ['infra:uses_sg', id('sg', 'sg-app')]]);
    expect(out('orders', 'msk')).toEqual([['infra:in_subnet', id('subnet', 'subnet-a')], ['infra:uses_sg', id('sg', 'sg-app')]]);
    expect(out('vpce-0123456789abcdef0', 'vpc_endpoint')).toEqual([['infra:in_subnet', id('subnet', 'subnet-a')], ['infra:in_vpc', id('vpc', 'vpc-aaaaaaaa')]]);
    expect(g.nodes.some((n) => n.meta?.resourceId === 'public-search')).toBe(false);
  });

  it('draws one SG reference edge per allowed direction from ingress and mirrored egress rules', () => {
    const g = buildInfraGraph({ vpcs, subnets, resources: [], securityGroups: [
      sg('sg-app', [], [{ IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [pair('sg-db')] }]),
      sg('sg-db', [
        { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, UserIdGroupPairs: [pair('sg-app')] },
        { IpProtocol: '-1', UserIdGroupPairs: [pair('sg-app')] },
        // Self references, cross-account peers and groups outside this input draw nothing.
        { IpProtocol: 'tcp', FromPort: 1, ToPort: 65535, UserIdGroupPairs: [pair('sg-db'), pair('sg-peer', '999999999999'), pair('sg-unknown')] },
      ]),
    ] });
    const allows = g.edges.filter((e) => e.rel === 'infra:sg_allows');
    expect(allows).toEqual([{ id: `infra:sg_allows:${id('sg', 'sg-app')}->${id('sg', 'sg-db')}`, source: id('sg', 'sg-app'),
      target: id('sg', 'sg-db'), rel: 'infra:sg_allows', meta: { via: ['egress', 'ingress'], rules: ['all', 'tcp:5432'] } }]);
    expect(g.nodes.some((n) => n.id === id('sg', 'sg-unknown') || n.id === id('sg', 'sg-peer'))).toBe(false);
  });

  it('bounds the rule labels kept on one SG reference edge', () => {
    const rules = Array.from({ length: 20 }, (_, i) => ({ IpProtocol: 'tcp', FromPort: 1000 + i, ToPort: 1000 + i, UserIdGroupPairs: [pair('sg-app')] }));
    const g = buildInfraGraph({ vpcs, subnets, resources: [], securityGroups: [sg('sg-app'), sg('sg-db', rules)] });
    const meta = g.edges.find((e) => e.rel === 'infra:sg_allows')!.meta as { rules: string[]; rulesOmitted: number };
    expect(meta.rules).toHaveLength(16);
    expect(meta.rulesOmitted).toBe(4);
  });

  it('connects an SG-only resource and a subnet to their VPC through structural edges', () => {
    const g = buildInfraGraph({ vpcs, subnets, securityGroups: [sg('sg-app')], resources: [
      inv('elasticache', 'cache-1', { security_groups: [{ SecurityGroupId: 'sg-app', Status: 'active' }] })] });
    const out = new Map<string, string[]>();
    for (const e of g.edges) out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
    const seen = new Set([id('elasticache', 'cache-1')]); const stack = [...seen];
    while (stack.length) for (const t of out.get(stack.pop()!) ?? []) if (!seen.has(t)) { seen.add(t); stack.push(t); }
    expect(seen.has(id('vpc', 'vpc-aaaaaaaa'))).toBe(true);
    expect(g.edges.filter((e) => e.rel === 'infra:belongs_to_vpc').map((e) => e.source).sort())
      .toEqual([id('sg', 'sg-app'), id('subnet', 'subnet-a')]);
    // Structural edges never count as VPC placement members.
    expect(g.edges.filter((e) => e.rel === 'infra:in_vpc')).toEqual([]);
  });
});
