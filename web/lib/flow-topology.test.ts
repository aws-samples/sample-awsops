import { describe, it, expect, vi } from 'vitest';
import { buildFlowGraph, filterFromEntry, TARGET_CAP, type FlowInput } from './flow-topology';

describe('ECS scope from synced attachment and subnet inventory', () => {
  const region = 'us-east-1', ip = '10.0.1.10';
  const attachment = (subnetId: string, address = ip) => ({ Type: 'ElasticNetworkInterface', Details: [
    { Name: 'subnetId', Value: subnetId }, { Name: 'privateIPv4Address', Value: address },
  ] });
  const task = {
    resource_id: 'arn:aws:ecs:us-east-1:123456789012:task/cluster-b/task-b', region,
    cluster_arn: 'arn:aws:ecs:us-east-1:123456789012:cluster/cluster-b', task_group: 'service:service-b',
    last_status: 'RUNNING', attachments: [attachment('subnet-b')],
  };
  const subnet = { resource_id: 'subnet-b', region, vpc_id: 'vpc-b' };
  const tg = {
    resource_id: 'tg-a', region, vpc_id: 'vpc-a', target_type: 'ip',
    target_health_descriptions: [{ Target: { Id: ip, Port: 80 } }],
  };
  const target = (input: FlowInput) => buildFlowGraph(input).nodes.find(n => n.kind === 'target')!;

  it('keeps complete membership outside persisted node metadata and display caps', () => {
    const graph = buildFlowGraph({ tg: [{ ...tg, target_health_descriptions: Array.from({ length: 25 }, (_, i) =>
      ({ Target: { Id: `10.0.1.${i + 1}`, Port: 443 } })) }], ownershipRead: { configurationOnly: true } });
    const node = graph.nodes.find(n => n.kind === 'target')!;
    expect(graph.targetMembers?.[node.id]).toHaveLength(25);
    expect(graph.targetMembers?.[node.id]?.[24]).toEqual({ id: '10.0.1.25' });
    const stored = JSON.parse(JSON.stringify(graph.nodes)).find((n: { id: string }) => n.id === node.id);
    expect(stored.meta).toMatchObject({ count: 25, membersTruncated: 5, ownership_evidence: 'cached_configuration' });
    expect(stored.meta.members).toHaveLength(20);
    expect(stored.meta.targetMembers).toBeUndefined();
    expect(stored.meta.memberIdentities).toBeUndefined();
  });

  it('keeps the first full membership when cross-region target IDs and display prefixes collide', () => {
    const prefix = Array.from({ length: 20 }, (_, i) => `10.0.1.${i + 1}`);
    const graph = buildFlowGraph({ tg: [region, 'us-west-2'].map((region, i) => ({
      ...tg, region, target_health_descriptions: [...prefix, `10.0.${i + 2}.21`]
        .map(Id => ({ Target: { Id, Port: 443 } })),
    })) });
    const nodes = graph.nodes.filter(n => n.kind === 'target');
    expect(nodes).toHaveLength(1);
    expect(nodes[0].meta).toMatchObject({ count: 21, membersTruncated: 1, members: prefix.map(id => `${id}:443`) });
    expect(graph.targetMembers?.[nodes[0].id]).toEqual([...prefix, '10.0.2.21'].map(id => ({ id })));
  });

  it('withholds exclusive ownership outside the enumerated EKS region', () => {
    const configured = buildFlowGraph({ tg: [{ ...tg, vpc_id: 'vpc-b',
      target_health_descriptions: [ip, '10.0.1.11'].map(Id => ({ Target: { Id } })) }],
      ecsTask: [task, { ...task, resource_id: 'other', task_group: 'service:other', attachments: [attachment('subnet-b', '10.0.1.11')] }], subnet: [subnet],
      ownershipRead: { eksRegions: ['ap-northeast-2'] } });
    const nodes = configured.nodes.filter(n => n.kind === 'target');
    expect(nodes.map(n => n.label)).toEqual(['service-b', 'other']);
    for (const node of nodes) {
      expect(node.meta).toMatchObject({ resolved: 'ambiguous', ambiguity: 'eks_not_enumerated',
        ownership_evidence: 'scope_unverified', candidate: { resolved: 'ecs', meta: { cluster: 'cluster-b', region, vpcId: 'vpc-b' } } });
      expect(node.meta?.cluster).toBeUndefined();
    }
  });
  it('checks enumeration per account when scoped coverage is present, and per region otherwise', () => {
    const memberTg = { ...tg, account_id: '111111111111' };
    const issue = (ownershipRead: Record<string, unknown>) =>
      target({ tg: [memberTg], ownershipRead }).meta?.ambiguity;
    // Another account's clusters in the same region do not enumerate this account.
    expect(issue({ eksRegions: [region], eksAccountRegions: [`123456789012|${region}`] })).toBe('eks_not_enumerated');
    expect(issue({ eksRegions: [region], eksAccountRegions: [] })).toBe('eks_not_enumerated');
    expect(issue({ eksRegions: [region], eksAccountRegions: [`111111111111|${region}`] })).not.toBe('eks_not_enumerated');
    // Field absent: today's region-only rule is unchanged.
    expect(issue({ eksRegions: [region] })).not.toBe('eks_not_enumerated');
    expect(issue({ eksRegions: ['ap-northeast-2'] })).toBe('eks_not_enumerated');
  });
  it('labels cached configuration without certifying exclusive ownership', () => {
    const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [task], subnet: [subnet],
      ownershipRead: { configurationOnly: true } });
    expect(node.meta).toMatchObject({ resolved: 'ecs', ownership_evidence: 'cached_configuration' });
  });
  it('discloses EKS not enumerated on configuration-only IP targets without importing host identities', () => {
    const node = target({ tg: [tg], ownershipRead: { configurationOnly: true } });
    expect(node.meta).toMatchObject({ ownership_reason: 'eks_not_enumerated', ownership_evidence: 'cached_configuration' });
    expect(node.meta?.cluster).toBeUndefined();
  });
  it('labels host ECS snapshot evidence as cached despite a fresh target-group capture', () => {
    const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b', captured_at: '2026-09-11T12:00:00Z' }],
      ecsTask: [{ ...task, captured_at: '2020-01-01T00:00:00Z' }],
      subnet: [{ ...subnet, captured_at: '2020-01-01T00:00:00Z' }] });
    expect(node.meta).toMatchObject({ resolved: 'ecs', ownership_evidence: 'cached_configuration',
      targetCapturedAt: '2026-09-11T12:00:00Z' });
    expect(node.meta).not.toHaveProperty('capturedAt');
  });
  it.each(['ecs', 'eks'])('withholds %s attribution when target-group evidence is incomplete', source => {
    const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ownershipRead: { targetGroup: 'failed' },
      ecsTask: source === 'ecs' ? [task] : [], subnet: [subnet],
      ipResolved: source === 'eks' ? { [`${region}|vpc-b|${ip}`]: { label: 'pod', resolved: 'eks' } } : undefined });
    expect(node.meta).toMatchObject({ resolved: 'ambiguous', ambiguity: 'target_group_inventory_incomplete' });
    expect(node.meta?.cluster).toBeUndefined();
  });
  it.each([
    [undefined, null], ['invalid', null], [123, null], [new Date('invalid'), null],
    ['2026-09-11T12:00:00Z', '2026-09-11T12:00:00Z'],
    [new Date('2026-09-11T12:00:00Z'), '2026-09-11T12:00:00.000Z'],
  ])('keeps only a valid target-group capture timestamp: %s', (captured_at, expected) => {
    const node = target({ tg: [{ ...tg, captured_at }] });
    expect(node.meta?.targetCapturedAt).toBe(expected);
    expect(node.meta).not.toHaveProperty('capturedAt');
  });
  it.each(['failed', 'capped'] as const)('distinguishes inventory %s from ownership conflict', state => {
    for (const type of ['ecsTask', 'subnet'] as const) {
      const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], subnet: [subnet],
        ecsTask: type === 'ecsTask' ? [] : [task], ownershipRead: { [type]: state },
        ipResolved: type === 'ecsTask' ? { [`${region}|vpc-b|${ip}`]: { label: 'pod', resolved: 'eks' } } : undefined });
      expect(node.meta).toMatchObject({ resolved: 'ambiguous', ambiguity: type === 'ecsTask'
        ? 'ecs_task_inventory_incomplete' : 'subnet_inventory_incomplete' });
    }
  });
  it.each(['vpc-b', 'vpc-other', 'unknown'])('honors unreadable EKS scopes with no enumerated IP: %s', scope => {
    const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [task], subnet: [subnet],
      ownershipRead: { eksUnknown: scope === 'unknown', eksScopes: [`${region}|${scope}|`] } });
    expect(node.meta?.resolved).toBe(scope === 'vpc-other' ? 'ecs' : 'ambiguous');
    if (scope !== 'vpc-other') expect(node.meta?.ambiguity).toBe('eks_inventory_incomplete');
  });

  it.each(['eks', 'ecs'])('preserves duplicate %s claims when the other source has one owner', source => {
    const pod = { label: 'shop/pod', resolved: 'eks' as const, meta: { region, vpcId: 'vpc-b' } };
    const node = target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], subnet: [subnet],
      ecsTask: source === 'ecs' ? [task, { ...task, resource_id: 'other-task' }] : [task],
      ipResolved: { [`${region}|vpc-b|${ip}`]: source === 'eks' ? null : pod } });
    expect(node.meta?.resolved).toBe('ambiguous');
  });

  it.each(['vpc-b', 'vpc-other'])('does not choose EKS over a contradictory scoped ECS claim: %s', podVpc => {
    const configured = buildFlowGraph({
      tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [task], subnet: [subnet],
      ipResolved: { [`${region}|${podVpc}|${ip}`]: {
        label: 'shop/pod', resolved: 'eks', meta: { cluster: 'eks-app', region, vpcId: podVpc },
      } },
    });
    const node = configured.nodes.find(n => n.kind === 'target')!;
    expect(node.meta?.resolved).toBe(podVpc === 'vpc-b' ? 'ambiguous' : 'ecs');
    if (podVpc === 'vpc-b') {
      expect(node.label).toBe(ip);
    }
  });

  it('does not attribute a VPC A target to the only same-IP task in VPC B', () => {
    const configured = buildFlowGraph({ tg: [tg], ecsTask: [task], subnet: [subnet] });
    expect(configured.nodes.find(n => n.kind === 'target')).toMatchObject({ label: ip });
    expect(configured.nodes.find(n => n.kind === 'target')?.meta?.resolved).toBeUndefined();
    expect(configured.nodes.find(n => n.kind === 'target')?.meta?.ecsService).toBeUndefined();
  });

  it('resolves a realistic same-VPC task without a top-level vpc_id', () => {
    expect(target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [task], subnet: [subnet] }))
      .toMatchObject({ label: 'service-b', meta: { resolved: 'ecs', region, vpcId: 'vpc-b', subnetId: 'subnet-b' } });
  });

  it.each([
    ['missing subnet inventory', {}, []],
    ['missing task region', { region: '' }, [subnet]],
    ['different task region', { region: 'us-west-2' }, [subnet]],
    ['missing subnet region', {}, [{ ...subnet, region: '' }]],
    ['missing subnet VPC', {}, [{ ...subnet, vpc_id: '' }]],
    ['conflicting subnet records', {}, [subnet, { ...subnet, vpc_id: 'vpc-c' }]],
    ['top-level VPC conflicts with attachment', { vpc_id: 'vpc-a' }, [subnet]],
    ['subnet identity on a different attachment', { attachments: [
      { Type: 'ElasticNetworkInterface', Details: [{ Name: 'subnetId', Value: 'subnet-b' }] },
      { Type: 'ElasticNetworkInterface', Details: [{ Name: 'privateIPv4Address', Value: ip }] },
    ] }, [subnet]],
    ['conflicting subnets in one attachment', { attachments: [{
      ...attachment('subnet-b'), Details: [...attachment('subnet-b').Details, { Name: 'subnetId', Value: 'subnet-c' }],
    }] }, [subnet, { resource_id: 'subnet-c', region, vpc_id: 'vpc-b' }]],
  ])('leaves scope unresolved for %s', (name, override, subnets) => {
    const node = target({
      tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [{ ...task, ...override }], subnet: subnets,
    });
    expect(node.label).toBe(ip);
    expect(node.meta?.resolved).toBe(name === 'different task region' ? undefined : 'ambiguous');
  });

  it.each([{ region: '' }, { vpc_id: '' }])('requires the target group scope too: %j', missing => {
    expect(target({ tg: [{ ...tg, vpc_id: 'vpc-b', ...missing }], ecsTask: [task], subnet: [subnet] }).meta?.resolved)
      .toBeUndefined();
  });

  it('uses the IP-bearing attachment instead of the first attachment subnet', () => {
    const attachments = [
      { Type: 'ElasticNetworkInterface', Details: [
        { Name: 'subnetId', Value: 'subnet-a' }, { Name: 'privateIPv4Address', Value: '10.9.9.9' },
      ] },
      attachment('subnet-b'),
    ];
    const subnets = [subnet, { resource_id: 'subnet-a', region, vpc_id: 'vpc-a' }];
    expect(target({ tg: [tg], ecsTask: [{ ...task, attachments }], subnet: subnets }).meta?.resolved).toBeUndefined();
    expect(target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [{ ...task, attachments }], subnet: subnets }).meta)
      .toMatchObject({ resolved: 'ecs', subnetId: 'subnet-b', vpcId: 'vpc-b' });
  });

  it.each([false, true])('selects only the matching scope for reused IPs, reversed=%s', reversed => {
    const tasks = [task, {
      ...task, resource_id: 'task-a', cluster_arn: 'cluster/cluster-a',
      task_group: 'service:service-a', attachments: [attachment('subnet-a')],
    }];
    if (reversed) tasks.reverse();
    expect(target({ tg: [tg], ecsTask: tasks, subnet: [subnet, { resource_id: 'subnet-a', region, vpc_id: 'vpc-a' }] }))
      .toMatchObject({ label: 'service-a', meta: { resolved: 'ecs', cluster: 'cluster-a', vpcId: 'vpc-a' } });
  });

  it.each(['RUNNING', 'running', 'STOPPED', 'DELETED', 'PENDING', 'DEPROVISIONING', '', undefined, 'unknown'])('arbitrates task status %s before claiming a reused IP', status => {
    for (const competitor of [false, true]) {
      const claims = [{ ...task, last_status: status }, ...(competitor ? [{ ...task, resource_id: 'task-other' }] : [])];
      const expected = ['STOPPED', 'DELETED'].includes(status ?? '') ? competitor ? 'ecs' : undefined
        : status?.toUpperCase() === 'RUNNING' && !competitor ? 'ecs' : 'ambiguous';
      for (const tasks of [claims, [...claims].reverse()]) {
        expect(target({ tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: tasks, subnet: [subnet] }).meta?.resolved).toBe(expected);
      }
    }
  });

  it('does not hide an unknown-scope same-IP competitor behind a known task', () => {
    expect(target({
      tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [task, { ...task, resource_id: 'unknown-task', attachments: [attachment('unknown')] }],
      subnet: [subnet],
    }).meta?.resolved).toBe('ambiguous');
  });

  it('accepts JSON-string attachments from inventory without losing scope proof', () => {
    expect(target({
      tg: [{ ...tg, vpc_id: 'vpc-b' }], ecsTask: [{ ...task, attachments: JSON.stringify(task.attachments) }], subnet: [subnet],
    }).meta).toMatchObject({ resolved: 'ecs', vpcId: 'vpc-b' });
  });
});

describe('scoped endpoint resolution for network correlation', () => {
  const tg = {
    resource_id: 'tg-scope', target_type: 'ip', region: 'us-east-1', vpc_id: 'vpc-a',
    target_health_descriptions: [{ Target: { Id: '10.0.1.10', Port: 80 }, TargetHealth: { State: 'healthy' } }],
  };
  it.each([{}, { region: 'us-east-1' }, { vpcId: 'vpc-a' }])('rejects legacy EKS ownership without complete scope: %j', meta => {
    const graph = buildFlowGraph({ tg: [tg], ipResolved: {
      '10.0.1.10': { label: 'unproven', resolved: 'eks', meta: { cluster: 'alpha', ...meta } },
    } });
    expect(graph.nodes.find(n => n.kind === 'target')?.meta?.resolved).toBeUndefined();
  });
  it('uses region/VPC-qualified pod IPs so identical private addresses do not cross clusters', () => {
    const graph = buildFlowGraph({
      tg: [tg], ipResolved: {
        'us-east-1|vpc-a|10.0.1.10': { label: 'shop/frontend', resolved: 'eks', meta: { cluster: 'alpha' } },
        'us-east-1|vpc-b|10.0.1.10': { label: 'other/frontend', resolved: 'eks', meta: { cluster: 'beta' } },
      },
    });
    expect(graph.nodes.find((n) => n.kind === 'target')).toMatchObject({ label: 'shop/frontend', meta: { cluster: 'alpha' } });
  });

  it('does not use an explicitly conflicting legacy IP resolution', () => {
    const graph = buildFlowGraph({
      tg: [tg], ipResolved: {
        '10.0.1.10': { label: 'wrong', resolved: 'eks', meta: { region: 'us-east-1', vpcId: 'vpc-b' } },
      },
    });
    expect(graph.nodes.find((n) => n.kind === 'target')?.meta?.resolved).toBeUndefined();
  });

  it('leaves an ECS IP ambiguous when different tasks share it across network scopes', () => {
    const graph = buildFlowGraph({
      tg: [tg], ecsTask: [
        { resource_id: 'task-a', last_status: 'RUNNING', cluster_arn: 'cluster/alpha', task_group: 'service:a', region: 'us-east-1',
          attachments: [{ Details: [{ Name: 'privateIPv4Address', Value: '10.0.1.10' }] }] },
        { resource_id: 'task-b', last_status: 'RUNNING', cluster_arn: 'cluster/beta', task_group: 'service:b', region: 'us-east-1',
          attachments: [{ Details: [{ Name: 'privateIPv4Address', Value: '10.0.1.10' }] }] },
      ],
    });
    expect(graph.nodes.find((n) => n.kind === 'target')?.meta?.resolved).toBe('ambiguous');
  });
});

// Fixtures in REAL Steampipe shape: flattened { resource_id, region, ...data } where nested
// jsonb columns keep AWS SDK PascalCase keys. alb/nlb resource_id = name; tg resource_id = arn.
const ALB_ARN = 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/web/abc';
const TG_ARN = 'arn:aws:elasticloadbalancing:ap-northeast-2:1:targetgroup/web-tg/def';
const WAF_ARN = 'arn:aws:wafv2:us-east-1:1:global/webacl/prod/xyz';
const ALB_ID = `alb:${ALB_ARN}`;

const alb = { resource_id: 'web', region: 'ap-northeast-2', arn: ALB_ARN, dns_name: 'internal-web-123.ap-northeast-2.elb.amazonaws.com', vpc_id: 'vpc-1' };
const waf = { resource_id: 'prod', region: 'us-east-1', arn: WAF_ARN };
const tg = {
  resource_id: TG_ARN, region: 'ap-northeast-2', target_group_name: 'web-tg', target_type: 'ip',
  load_balancer_arns: [ALB_ARN],
  target_health_descriptions: [
    { Target: { Id: '10.0.1.5', Port: 3000 }, TargetHealth: { State: 'healthy' } },
    { Target: { Id: '10.0.1.6', Port: 3000 }, TargetHealth: { State: 'unhealthy' } },
  ],
};

describe('buildFlowGraph — L7 routing labels (ALB rules + API GW routes)', () => {
  const albTg = { resource_id: TG_ARN, target_group_name: 'web-tg', target_type: 'ip', load_balancer_arns: [ALB_ARN], target_health_descriptions: [] };
  const FE_TG = 'arn:aws:elasticloadbalancing:ap-northeast-2:1:targetgroup/fe/xyz';
  const feTg = { resource_id: FE_TG, target_group_name: 'fe-tg', target_type: 'ip', load_balancer_arns: [ALB_ARN], target_health_descriptions: [] };

  it('labels the ALB→TG edge with the listener rule path + port (forward action)', () => {
    const rules = [
      { resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443, conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } }], actions: [{ Type: 'forward', TargetGroupArn: TG_ARN }] },
      { resource_id: 'r2', load_balancer_arn: ALB_ARN, port: 443, is_default: true, conditions: [], actions: [{ Type: 'forward', TargetGroupArn: FE_TG }] },
    ];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: rules });
    const apiEdge = g.edges.find((e) => e.source === ALB_ID && e.target === `tg:${TG_ARN}`);
    expect(apiEdge?.label).toContain('/api/*');
    expect(apiEdge?.label).toContain(':443');
    const feEdge = g.edges.find((e) => e.source === ALB_ID && e.target === `tg:${FE_TG}`);
    expect(feEdge?.label).toContain('default'); // empty-conditions forward default → 'default :443'
  });

  it('labels with the host-header for host-routed ALBs', () => {
    const rules = [{ resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443, conditions: [{ Field: 'host-header', HostHeaderConfig: { Values: ['atlantis.example.com'] } }], actions: [{ Type: 'forward', TargetGroupArn: TG_ARN }] }];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg], alb_listener_rule: rules });
    expect(g.edges.find((e) => e.target === `tg:${TG_ARN}`)?.label).toContain('atlantis.example.com');
  });

  it('does NOT label when the default rule is a fixed-response (no forward target)', () => {
    const rules = [{ resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443, is_default: true, conditions: [], actions: [{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '503' } }] }];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg], alb_listener_rule: rules });
    // the LB→TG edge exists via load_balancer_arns but carries NO label (no TG in the rule's actions)
    const e = g.edges.find((x) => x.source === ALB_ID && x.target === `tg:${TG_ARN}`);
    expect(e).toBeTruthy();
    expect(e?.label).toBeUndefined();
  });

  it('exposes structured listener rules on ALB→TG edges without changing labels', () => {
    const rules = [
      { resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443, priority: '10',
        conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } }, { Field: 'host-header', Values: ['App.example.com'] }],
        actions: [{ Type: 'forward', TargetGroupArn: TG_ARN }] },
      { resource_id: 'r2', load_balancer_arn: ALB_ARN, port: 443, priority: '20',
        conditions: [{ Field: 'http-header', HttpHeaderConfig: { HttpHeaderName: 'x-beta', Values: ['1'] } }],
        actions: [{ Type: 'forward', ForwardConfig: { TargetGroups: [{ TargetGroupArn: FE_TG }] } }] },
      { resource_id: 'r3', load_balancer_arn: ALB_ARN, port: 443, priority: 'default', is_default: true, conditions: [],
        actions: [{ Type: 'forward', TargetGroupArn: FE_TG }] },
      { resource_id: 'r4', load_balancer_arn: ALB_ARN, port: 443, priority: '5', conditions: [{ Field: 'path-pattern' }],
        actions: [{ Type: 'forward', TargetGroupArn: FE_TG }] },
    ];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: rules });
    const api = g.edges.find((e) => e.target === `tg:${TG_ARN}`), fe = g.edges.find((e) => e.target === `tg:${FE_TG}`);
    expect(api?.rules).toEqual([{ priority: 10, paths: ['/api/*'], hosts: ['App.example.com'], other: false }]);
    expect(fe?.rules).toEqual([
      { priority: 20, paths: [], hosts: [], other: true },
      { priority: 'default', paths: [], hosts: [], other: false },
      { priority: 5, paths: [], hosts: [], other: true }, // a condition without Values is undecidable
    ]);
    expect(api?.label).toBe('/api/*,App.example.com :443');
    expect(fe?.label).toBe('rule :443 | default :443 | rule :443');
    expect(api?.confidence).toBe('observed');
  });

  it('attaches no rules for an LB whose forward rules carry an unparseable priority, and none to NLB edges', () => {
    const rules = [{ resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443,
      conditions: [{ Field: 'path-pattern', Values: ['/api/*'] }], actions: [{ Type: 'forward', TargetGroupArn: TG_ARN }] }];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg], alb_listener_rule: rules });
    const e = g.edges.find((x) => x.target === `tg:${TG_ARN}`);
    expect(e?.label).toBe('/api/* :443');
    expect(e).not.toHaveProperty('rules');
    const mixed = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: [
      { ...rules[0], priority: '10' }, { resource_id: 'r2', load_balancer_arn: ALB_ARN, port: 443, priority: 'later',
        conditions: [{ Field: 'path-pattern', Values: ['/x/*'] }], actions: [{ Type: 'forward', TargetGroupArn: FE_TG }] }] });
    for (const t of [TG_ARN, FE_TG]) expect(mixed.edges.find((x) => x.target === `tg:${t}`)).not.toHaveProperty('rules'); // whole LB dropped
    const plain = buildFlowGraph({ alb: [alb], tg: [albTg] }).edges.find((x) => x.target === `tg:${TG_ARN}`);
    expect(plain).not.toHaveProperty('rules');
  });

  it('adds non-forward rules of the forwarding listener as undecidable rules, without changing labels (T7a)', () => {
    const rules = [
      { resource_id: 'r1', load_balancer_arn: ALB_ARN, port: 443, priority: '1',
        conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/old/*'] } }],
        actions: [{ Type: 'redirect', RedirectConfig: { Path: '/new/#{path}' } }] },
      { resource_id: 'r2', load_balancer_arn: ALB_ARN, port: 443, priority: '10',
        conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } }], actions: [{ Type: 'forward', TargetGroupArn: TG_ARN }] },
      { resource_id: 'r3', load_balancer_arn: ALB_ARN, port: 443, priority: 'default', is_default: true, conditions: [],
        actions: [{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '404' } }] },
      { resource_id: 'r4', load_balancer_arn: ALB_ARN, port: 80, priority: 'default', is_default: true, conditions: [],
        actions: [{ Type: 'redirect', RedirectConfig: { Protocol: 'HTTPS' } }] }, // another listener: not part of :443 evaluation
    ];
    const g = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: rules });
    const api = g.edges.find((e) => e.target === `tg:${TG_ARN}`), fe = g.edges.find((e) => e.target === `tg:${FE_TG}`);
    expect(api?.rules).toEqual([
      { priority: 10, paths: ['/api/*'], hosts: [], other: false },
      { priority: 1, paths: ['/old/*'], hosts: [], other: true },
      { priority: 'default', paths: [], hosts: [], other: true },
    ]);
    expect(fe).not.toHaveProperty('rules'); // no forward rule reaches it: the TG edge stays rule-less (partial data)
    expect(api?.label).toBe('/api/* :443');
    expect(fe?.label).toBeUndefined();
    const answeredOnly = buildFlowGraph({ alb: [alb], tg: [albTg], alb_listener_rule: [rules[2]] }); // no forward rule at all
    expect(answeredOnly.edges.find((e) => e.target === `tg:${TG_ARN}`)?.rules).toEqual([{ priority: 'default', paths: [], hosts: [], other: true }]);
    const badPriority = buildFlowGraph({ alb: [alb], tg: [albTg], alb_listener_rule: [rules[1], { ...rules[0], priority: 'soon' }] });
    expect(badPriority.edges.find((e) => e.target === `tg:${TG_ARN}`)?.rules) // order unknown, and the LB can answer itself
      .toEqual([{ priority: 'default', paths: [], hosts: [], other: true }]);
  });

  it('attaches no rules for an LB whose forward rules span more than one listener (T7a)', () => {
    const fwd = (id: string, port: number, tgArn: string, extra: Record<string, unknown> = {}) => ({ resource_id: id, load_balancer_arn: ALB_ARN,
      port, priority: 'default', is_default: true, conditions: [], actions: [{ Type: 'forward', TargetGroupArn: tgArn }], ...extra });
    const split = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: [fwd('r1', 80, TG_ARN), fwd('r2', 443, FE_TG)] });
    for (const t of [TG_ARN, FE_TG]) expect(split.edges.find((x) => x.target === `tg:${t}`)).not.toHaveProperty('rules');
    expect(split.edges.find((x) => x.target === `tg:${TG_ARN}`)?.label).toBe('default :80');
    const sameListener = buildFlowGraph({ alb: [alb], tg: [albTg, feTg], alb_listener_rule: [
      fwd('r1', 80, TG_ARN, { listener_arn: 'L1' }), fwd('r2', 443, FE_TG, { listener_arn: 'L1', priority: '5', is_default: false,
        conditions: [{ Field: 'path-pattern', Values: ['/x/*'] }] })] });
    expect(sameListener.edges.find((x) => x.target === `tg:${TG_ARN}`)?.rules).toHaveLength(1); // listener_arn identifies the listener
  });

  it('labels the API GW→Lambda edge with the route_key (path)', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'z6ktgdg69k.execute-api.ap-northeast-2.amazonaws.com' }] };
    const apigw = { resource_id: 'z6ktgdg69k', name: 'ttobak-api', api_endpoint: 'https://z6ktgdg69k.execute-api.ap-northeast-2.amazonaws.com', protocol_type: 'HTTP' };
    const integrations = [{ resource_id: 'i1', api_id: 'z6ktgdg69k', integration_type: 'AWS_PROXY', connection_type: 'INTERNET', integration_uri: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-api' }];
    const lambda = [{ resource_id: 'ttobak-api', arn: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-api' }];
    const routes = [{ resource_id: 'rt1', api_id: 'z6ktgdg69k', route_key: 'ANY /api/{proxy+}', target: 'integrations/i1' }];
    const g = buildFlowGraph({ cloudfront: [cf], apigatewayv2_api: [apigw], apigatewayv2_integration: integrations, lambda, apigatewayv2_route: routes });
    const e = g.edges.find((x) => x.source === 'apigw:z6ktgdg69k' && x.target === 'lambda:arn:aws:lambda:ap-northeast-2:1:function:ttobak-api');
    expect(e?.label).toBe('ANY /api/{proxy+}');
  });
});

describe('buildFlowGraph — API Gateway origins (CF→APIGW→Lambda/LB)', () => {
  const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'z6ktgdg69k.execute-api.ap-northeast-2.amazonaws.com' }] };
  const apigw = { resource_id: 'z6ktgdg69k', region: 'ap-northeast-2', name: 'ttobak-api', api_endpoint: 'https://z6ktgdg69k.execute-api.ap-northeast-2.amazonaws.com', protocol_type: 'HTTP' };

  it('resolves an execute-api origin → apigw node and follows AWS_PROXY integrations to Lambda (qualifier stripped)', () => {
    const integrations = [
      { resource_id: 'i1', api_id: 'z6ktgdg69k', integration_type: 'AWS_PROXY', connection_type: 'INTERNET', integration_uri: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-api:live' },
      { resource_id: 'i2', api_id: 'z6ktgdg69k', integration_type: 'AWS_PROXY', connection_type: 'INTERNET', integration_uri: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-qa' },
    ];
    const lambda = [
      { resource_id: 'ttobak-api', region: 'ap-northeast-2', arn: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-api' },
      { resource_id: 'ttobak-qa', region: 'ap-northeast-2', arn: 'arn:aws:lambda:ap-northeast-2:1:function:ttobak-qa' },
    ];
    const g = buildFlowGraph({ cloudfront: [cf], apigatewayv2_api: [apigw], apigatewayv2_integration: integrations, lambda });
    expect(g.edges.find((e) => e.source === 'cf:D1' && e.target === 'apigw:z6ktgdg69k')).toBeTruthy();
    // :live qualifier normalized → matches the unversioned synced lambda arn
    expect(g.edges.find((e) => e.source === 'apigw:z6ktgdg69k' && e.target === 'lambda:arn:aws:lambda:ap-northeast-2:1:function:ttobak-api')).toBeTruthy();
    expect(g.edges.find((e) => e.target === 'lambda:arn:aws:lambda:ap-northeast-2:1:function:ttobak-qa')).toBeTruthy();
    // no LB edge for an INTERNET (Lambda) integration
    expect(g.edges.find((e) => e.target.startsWith('alb:') || e.target.startsWith('nlb:'))).toBeUndefined();
  });

  it('a VPC_LINK integration whose uri is a listener ARN → apigw→ALB edge (listener→LB derivation)', () => {
    const listenerArn = `${ALB_ARN.replace(':loadbalancer/', ':listener/')}/9f8e7d`;
    const integrations = [{ resource_id: 'i1', api_id: 'z6ktgdg69k', integration_type: 'HTTP_PROXY', connection_type: 'VPC_LINK', connection_id: 'vl1', integration_uri: listenerArn }];
    const g = buildFlowGraph({ cloudfront: [cf], apigatewayv2_api: [apigw], apigatewayv2_integration: integrations, alb: [alb] });
    expect(g.edges.find((e) => e.source === 'apigw:z6ktgdg69k' && e.target === ALB_ID)).toBeTruthy();
  });

  it('execute-api origin with no synced api row → falls through to an unresolved origin node (no false apigw edge)', () => {
    const g = buildFlowGraph({ cloudfront: [cf] }); // no apigatewayv2_api
    expect(g.edges.find((e) => e.target.startsWith('apigw:'))).toBeUndefined();
    expect(g.nodes.find((n) => n.kind === 'origin')).toBeTruthy();
  });
});

describe('buildFlowGraph — CloudFront VPC origins (CF→internal ALB/NLB)', () => {
  it('resolves a Deployed VPC origin to its backing LB by (distribution,domain) (no unresolved node)', () => {
    const cf = { resource_id: 'E2', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'awsops-v2.example.com' }] };
    const vo = [{ resource_id: 'vo_6O65', region: 'global', status: 'Deployed', arn: ALB_ARN, origin_refs: [{ distribution_id: 'E2', domain: 'awsops-v2.example.com' }] }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], cloudfront_vpc_origin: vo });
    expect(g.edges.find((e) => e.source === 'cf:E2' && e.target === ALB_ID)).toBeTruthy();
    expect(g.nodes.find((n) => n.kind === 'origin')).toBeUndefined();
  });

  it('does NOT mislink a co-resident external origin on a VPC-origin distribution', () => {
    const cf = { resource_id: 'E2', region: 'us-east-1', origins: [
      { Id: 'o1', DomainName: 'awsops-v2.example.com' },   // the VPC origin → ALB
      { Id: 'o2', DomainName: 'cdn.partner.com' },           // an external custom origin → must NOT link to the LB
    ] };
    const vo = [{ resource_id: 'vo_6O65', region: 'global', status: 'Deployed', arn: ALB_ARN, origin_refs: [{ distribution_id: 'E2', domain: 'awsops-v2.example.com' }] }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], cloudfront_vpc_origin: vo });
    expect(g.edges.find((e) => e.source === 'cf:E2' && e.target === ALB_ID)).toBeTruthy();           // VPC origin linked
    expect(g.nodes.find((n) => n.kind === 'origin' && n.id === `origin:${cf.resource_id}:cdn.partner.com`)).toBeTruthy(); // external = unresolved node, no false edge
  });

  it('a Failed VPC origin is NOT resolved — falls through to the honest unresolved origin node', () => {
    const cf = { resource_id: 'E2', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'awsops-v2.example.com' }] };
    const vo = [{ resource_id: 'vo_bad', region: 'global', status: 'Failed', arn: ALB_ARN, origin_refs: [{ distribution_id: 'E2', domain: 'awsops-v2.example.com' }] }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], cloudfront_vpc_origin: vo });
    expect(g.edges.find((e) => e.source === 'cf:E2' && e.target === ALB_ID)).toBeUndefined();
    expect(g.nodes.find((n) => n.kind === 'origin')).toBeTruthy();
  });
});

describe('buildFlowGraph — CF→LB/WAF edges', () => {
  it('links CF→ALB when an origin DomainName matches alb.dns_name (case-insensitive)', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'INTERNAL-WEB-123.AP-NORTHEAST-2.ELB.AMAZONAWS.COM' }] };
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb] });
    expect(g.nodes.find((n) => n.id === 'cf:D1')).toBeTruthy();
    expect(g.nodes.find((n) => n.id === ALB_ID)).toBeTruthy();
    const e = g.edges.find((x) => x.source === 'cf:D1' && x.target === ALB_ID);
    expect(e).toBeTruthy();
    expect(e!.confidence).toBe('observed');
  });

  it('links CF→WAF by web_acl_id matched against waf.arn', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', web_acl_id: WAF_ARN, origins: [] };
    const g = buildFlowGraph({ cloudfront: [cf], waf: [waf] });
    expect(g.edges.find((x) => x.source === 'cf:D1' && x.target === 'waf:prod')).toBeTruthy();
  });

  it('labels the CF node with its custom domain (aliases) when present', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', domain_name: 'd1.cloudfront.net', aliases: { Items: ['app.example.com'] }, origins: [] };
    const g = buildFlowGraph({ cloudfront: [cf] });
    expect(g.nodes.find((n) => n.id === 'cf:D1')?.label).toBe('app.example.com');
  });

  it('resolves an S3 origin to the REAL synced bucket row (invType=s3 + row.arn from inventory)', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'my-site-123456789012.s3.ap-northeast-2.amazonaws.com' }] };
    const s3 = [{ resource_type: 's3', resource_id: 'my-site-123456789012', region: 'ap-northeast-2', arn: 'arn:aws:s3:::my-site-123456789012', creation_date: '2024-01-01' }];
    const g = buildFlowGraph({ cloudfront: [cf], s3 });
    const o = g.nodes.find((n) => n.kind === 'origin');
    expect(o?.label).toBe('my-site-123456789012');
    expect(o?.meta?.service).toBe('s3');
    expect(o?.meta?.invType).toBe('s3');
    expect((o?.meta?.row as { arn?: string })?.arn).toBe('arn:aws:s3:::my-site-123456789012');
    expect(o?.meta?.unresolved).toBeUndefined();
  });

  it('synthesizes a valid S3 ARN when the bucket is not in synced inventory (graceful fallback)', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'unsynced-bucket.s3.amazonaws.com' }] };
    const g = buildFlowGraph({ cloudfront: [cf] }); // no s3 input
    const o = g.nodes.find((n) => n.kind === 'origin');
    expect(o?.meta?.invType).toBe('s3');
    // partition-only S3 ARN form — no region/account segments
    expect((o?.meta?.row as { arn?: string })?.arn).toBe('arn:aws:s3:::unsynced-bucket');
    expect(o?.meta?.unresolved).toBeUndefined();
  });

  it('keeps a non-S3 unmatched origin as an unresolved origin node', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'example.com' }] };
    const g = buildFlowGraph({ cloudfront: [cf] });
    const o = g.nodes.find((n) => n.kind === 'origin');
    expect(o?.meta?.unresolved).toBe(true);
    expect(o?.meta?.service).toBeUndefined();
  });
});

describe('buildFlowGraph — custom-domain origin resolved via Route53 alias', () => {
  // A: a CloudFront custom-domain origin that Route53-aliases to a SYNCED, internet-facing LB →
  // real CF→LB edge. (A standard CF custom origin reaches the origin over the public internet, so
  // the edge is only drawn when the LB is internet-facing — see the internal-scheme test below.)
  it('links CF→LB when the origin custom domain Route53-aliases to a synced internet-facing LB', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'web-alb', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/web-alb/1', dns_name: 'web-123.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'web-123.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(true);
    // resolved to a real LB → no leftover unresolved origin node for svc.example.com
    expect(g.nodes.find((n) => n.kind === 'origin' && n.id === `origin:${cf.resource_id}:svc.example.com`)).toBeFalsy();
  });

  // PUBLIC-only: a record that exists ONLY in a PRIVATE hosted zone must NOT back a CF→LB edge
  // (a standard custom origin resolves over public DNS) — no false edge.
  it('does NOT resolve a private-zone record to a CF→LB edge', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'priv-lb.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: true, alias_target: { DNSName: 'priv-lb.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(false);
    // not resolvable (private) → plain unresolved, no resolvedTarget surfaced
    expect(g.nodes.find((n) => n.kind === 'origin')?.meta?.resolvedTarget).toBeUndefined();
  });

  // VPC origin guard: a KNOWN VPC origin whose backing LB isn't synced must NOT fall through to the
  // public Route53 path (a VPC origin isn't reached via public DNS) — no misleading public edge.
  it('does NOT draw a public Route53 edge for a known VPC origin whose backing LB is unsynced', () => {
    const cf = { resource_id: 'E2', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const vo = [{ resource_id: 'vo1', status: 'Deployed', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/missing/1', origin_refs: [{ distribution_id: 'E2', domain: 'svc.example.com' }] }];
    const alb = { resource_id: 'pub', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/pub/1', dns_name: 'pub.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'pub.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], cloudfront_vpc_origin: vo, alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:E2' && e.target === `alb:${alb.arn}`)).toBe(false);
  });

  // VpcOriginConfig path: a VPC origin detected only by the origin's VpcOriginConfig (no matched
  // cloudfront_vpc_origin row) must also be excluded from public Route53 resolution.
  it('does NOT draw a public Route53 edge for a VpcOriginConfig origin (no voArns)', () => {
    const cf = { resource_id: 'E3', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com', VpcOriginConfig: { VpcOriginId: 'vo-x' } }] };
    const alb = { resource_id: 'pub', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/pub/1', dns_name: 'pub.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'pub.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 }); // no cloudfront_vpc_origin
    expect(g.edges.some((e) => e.source === 'cf:E3' && e.target === `alb:${alb.arn}`)).toBe(false);
  });

  // all-status detection: a NON-Deployed VPC origin (excluded from edge-linking) with no
  // VpcOriginConfig must still be detected as a VPC origin → excluded from public Route53 resolution.
  it('does NOT draw a public Route53 edge for a non-Deployed VPC origin (detected via origin_refs)', () => {
    const cf = { resource_id: 'E4', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const vo = [{ resource_id: 'vo1', status: 'Deploying', origin_refs: [{ distribution_id: 'E4', domain: 'svc.example.com' }] }];
    const alb = { resource_id: 'pub', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/pub/1', dns_name: 'pub.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'pub.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], cloudfront_vpc_origin: vo, alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:E4' && e.target === `alb:${alb.arn}`)).toBe(false);
  });

  // UNKNOWN visibility (no private_zone field, e.g. pre-resync data) → conservative: no edge.
  it('does NOT resolve a record with unknown visibility (no private_zone field)', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'lb-u.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', alias_target: { DNSName: 'lb-u.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(false);
  });

  // chain: origin → r53 record → another r53 record → internet-facing LB (2 hops).
  it('follows a Route53 alias chain (2 hops) to a synced internet-facing LB', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'edge.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'lb-1.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [
      { resource_id: 'edge.example.com A', name: 'edge.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'svc.example.com.' } },
      { resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'lb-1.ap-northeast-2.elb.amazonaws.com.' } },
    ];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(true);
  });

  // reachability: a standard CF custom origin CANNOT reach an INTERNAL LB → no false edge; surface
  // the resolved target on an unresolved node instead.
  it('does NOT draw a CF→LB edge to an internal-scheme LB (unreachable) — surfaces it instead', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'int-alb', region: 'ap-northeast-2', scheme: 'internal', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/int-alb/1', dns_name: 'internal-x.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'internal-x.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(false);
    const o = g.nodes.find((n) => n.kind === 'origin' && n.id === `origin:${cf.resource_id}:svc.example.com`);
    expect(o?.meta?.resolvedTarget).toBe('internal-x.ap-northeast-2.elb.amazonaws.com');
  });

  // determinism: a record name with CONFLICTING alias targets (e.g. split-horizon public/private)
  // is ambiguous → not resolved (no order-dependent edge). Must be deterministic regardless of input order.
  it('does not resolve a record name with conflicting alias targets (deterministic)', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'lb-1.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [
      { resource_id: 'svc A pub', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'lb-1.ap-northeast-2.elb.amazonaws.com.' } },
      { resource_id: 'svc A priv', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'other-lb.ap-northeast-2.elb.amazonaws.com.' } },
    ];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(false); // ambiguous → no edge
  });

  // dualstack: an ELB ALIAS target carries a `dualstack.` prefix that the bare LB dns_name lacks —
  // must be stripped so the synced LB still matches (otherwise the LB is missed → unresolved).
  it('matches a synced LB when the Route53 alias target has a dualstack. prefix', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'demo3-1097511911.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com A', name: 'svc.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'dualstack.demo3-1097511911.ap-northeast-2.elb.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(true);
  });

  // CNAME: a record with no alias_target carries its target in `records` — follow it too.
  it('resolves a CNAME record (records[]) to a synced internet-facing LB', () => {
    const cf = { resource_id: 'D1', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'svc.example.com' }] };
    const alb = { resource_id: 'a', region: 'ap-northeast-2', scheme: 'internet-facing', arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/a/1', dns_name: 'cn-lb.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'svc.example.com CNAME', name: 'svc.example.com.', type: 'CNAME', private_zone: false, records: ['cn-lb.ap-northeast-2.elb.amazonaws.com'] }];
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb], route53: r53 });
    expect(g.edges.some((e) => e.source === 'cf:D1' && e.target === `alb:${alb.arn}`)).toBe(true);
  });

  // C: a CloudFront custom-domain origin whose Route53 alias points at a NON-synced (e.g. cross-region)
  // ELB → honest unresolved origin node, but its label/meta surfaces the resolved target.
  it('surfaces the resolved target on an unresolved node when the alias points to a non-synced ELB (cross-region)', () => {
    const cf = { resource_id: 'D2', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'grafana-internal.example.com' }] };
    const r53 = [{ resource_id: 'grafana-internal.example.com A', name: 'grafana-internal.example.com.', type: 'A', private_zone: false, alias_target: { DNSName: 'k8s-monitori-grafanan-xyz.elb.us-east-1.amazonaws.com.' } }];
    const g = buildFlowGraph({ cloudfront: [cf], route53: r53 }); // the target LB is NOT synced
    const o = g.nodes.find((n) => n.kind === 'origin' && n.id === `origin:${cf.resource_id}:grafana-internal.example.com`);
    expect(o).toBeTruthy();
    expect(o!.meta?.unresolved).toBe(true);
    expect(o!.meta?.resolvedTarget).toBe('k8s-monitori-grafanan-xyz.elb.us-east-1.amazonaws.com');
    expect(String(o!.label)).toContain('k8s-monitori-grafanan-xyz.elb.us-east-1.amazonaws.com'); // "→ target" surfaced
  });

  // a custom origin with NO Route53 record stays a plain unresolved node (no resolvedTarget).
  it('leaves a custom origin with no Route53 record as a plain unresolved node', () => {
    const cf = { resource_id: 'D3', region: 'ap-northeast-2', origins: [{ Id: 'o1', DomainName: 'cdn.partner.com' }] };
    const g = buildFlowGraph({ cloudfront: [cf], route53: [] });
    const o = g.nodes.find((n) => n.kind === 'origin' && n.id === `origin:${cf.resource_id}:cdn.partner.com`);
    expect(o?.meta?.unresolved).toBe(true);
    expect(o?.meta?.resolvedTarget).toBeUndefined();
  });
});

describe('buildFlowGraph — Route53 entry', () => {
  const cf = { resource_id: 'D1', region: 'us-east-1', domain_name: 'd111.cloudfront.net', aliases: { Items: ['app.example.com'] }, origins: [] };

  it('links Route53 ALIAS record → CloudFront when alias_target matches the CF domain', () => {
    const rec = { resource_id: 'app.example.com A', name: 'app.example.com.', type: 'A', alias_target: { DNSName: 'd111.cloudfront.net.' } };
    const g = buildFlowGraph({ route53: [rec], cloudfront: [cf] });
    const r53 = g.nodes.find((n) => n.kind === 'route53');
    expect(r53).toBeTruthy();
    expect(g.edges.find((x) => x.source === r53!.id && x.target === 'cf:D1')).toBeTruthy();
  });

  it('links Route53 → ALB when alias_target matches the LB dns_name', () => {
    const rec = { resource_id: 'direct.example.com A', name: 'direct.example.com.', type: 'A', alias_target: { DNSName: `${alb.dns_name}.` } };
    const g = buildFlowGraph({ route53: [rec], alb: [alb] });
    expect(g.edges.find((x) => x.source.startsWith('r53:') && x.target === ALB_ID)).toBeTruthy();
  });

  it('links Route53 → ALB when the alias carries the ELB `dualstack.` prefix', () => {
    const rec = { resource_id: 'ds.example.com A', name: 'ds.example.com.', type: 'A', alias_target: { DNSName: `dualstack.${alb.dns_name}.` } };
    const g = buildFlowGraph({ route53: [rec], alb: [alb] });
    expect(g.edges.find((x) => x.source === 'r53:ds.example.com A' && x.target === ALB_ID)).toBeTruthy();
  });

  it('skips Route53 records that resolve to nothing tracked (no orphan DNS clutter)', () => {
    const rec = { resource_id: 'ext.example.com CNAME', name: 'ext.example.com.', type: 'CNAME', alias_target: { DNSName: 'somewhere-external.example.org.' } };
    const g = buildFlowGraph({ route53: [rec], cloudfront: [cf] });
    expect(g.nodes.find((n) => n.kind === 'route53')).toBeFalsy();
  });

  it('VPC-origin distribution (public FQDN + VpcOriginConfig) → unresolved origin node, no false LB edge', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'awsops-v2.example.com', VpcOriginConfig: { VpcOriginId: 'vo_abc' } }] };
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb] });
    // no false CF→ALB edge (DomainName is the public FQDN, not the ALB dns_name)
    expect(g.edges.find((x) => x.target === ALB_ID)).toBeFalsy();
    // an explicit unresolved-origin node exists, linked from CF
    const origin = g.nodes.find((n) => n.kind === 'origin');
    expect(origin).toBeTruthy();
    expect(g.edges.find((x) => x.source === 'cf:D1' && x.target === origin!.id)).toBeTruthy();
  });

  it('plain origin matching nothing → unresolved origin node (no throw, no false edge)', () => {
    // a true non-S3, non-LB custom origin (an *.s3*.amazonaws.com domain would resolve to a bucket)
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: 'cdn.example.com' }] };
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb] });
    expect(g.nodes.find((n) => n.kind === 'origin')).toBeTruthy();
    expect(g.edges.find((x) => x.target === ALB_ID)).toBeFalsy();
  });
});

describe('buildFlowGraph — ALB→TG→target', () => {
  it('links ALB→TG via load_balancer_arns (matched by arn, not node name)', () => {
    const g = buildFlowGraph({ alb: [alb], tg: [tg] });
    expect(g.edges.find((x) => x.source === ALB_ID && x.target === `tg:${TG_ARN}`)).toBeTruthy();
  });

  it('GROUPS a TG\'s unresolved ip targets into one node (member IPs listed + aggregate health)', () => {
    const g = buildFlowGraph({ tg: [tg] });
    const targets = g.nodes.filter((n) => n.kind === 'target');
    expect(targets.length).toBe(1); // 2 IPs of one TG → one grouped node (only the IP differs)
    expect(targets[0].meta?.count).toBe(2);
    expect(targets[0].meta?.health).toBe('unhealthy'); // any-unhealthy → unhealthy aggregate
    expect(targets[0].meta?.members).toEqual(['10.0.1.5:3000', '10.0.1.6:3000']);
    expect(g.edges.filter((x) => x.source === `tg:${TG_ARN}` && x.target.startsWith('target:')).length).toBe(1);
  });

  it('TG with empty/garbage targets still yields a node and never throws', () => {
    const empty = { resource_id: 'arn:tg:empty', target_group_name: 'empty', load_balancer_arns: [], target_health_descriptions: [] };
    const garbage = { resource_id: 'arn:tg:bad', target_group_name: 'bad', target_health_descriptions: 'not-an-array' };
    const g = buildFlowGraph({ tg: [empty, garbage] });
    expect(g.nodes.find((n) => n.id === 'tg:arn:tg:empty')).toBeTruthy();
    expect(g.nodes.find((n) => n.id === 'tg:arn:tg:bad')).toBeTruthy();
  });

  it('collapses 100s of unresolved targets into ONE grouped node (member list display-capped, count accurate)', () => {
    const n = TARGET_CAP + 5;
    const many = {
      resource_id: 'arn:tg:big', target_group_name: 'big', target_type: 'ip',
      target_health_descriptions: Array.from({ length: n }, (_, i) => ({ Target: { Id: `10.0.0.${i}` }, TargetHealth: { State: 'healthy' } })),
    };
    const g = buildFlowGraph({ tg: [many] });
    const targets = g.nodes.filter((x) => x.kind === 'target' && x.id.startsWith('target:arn:tg:big'));
    expect(targets.length).toBe(1); // one grouped node, not N (no per-IP blow-up at 100s of replicas)
    expect(targets[0].meta?.count).toBe(n);
    expect((targets[0].meta?.members as string[]).length).toBe(TARGET_CAP); // member list display-capped
    expect(targets[0].meta?.membersTruncated).toBe(5);
    expect(targets[0].meta?.health).toBe('healthy');
    expect(g.nodes.find((x) => x.kind === 'more')).toBeUndefined(); // grouping supersedes the +N more node
  });

  it('resolved replicas (same EKS workload) collapse into one node with the member IPs', () => {
    const tgEks = {
      resource_id: 'arn:tg:eks', target_group_name: 'eks-tg', target_type: 'ip', region: 'us-east-1', vpc_id: 'vpc-a',
      target_health_descriptions: [
        { Target: { Id: '10.2.1.1', Port: 8080 }, TargetHealth: { State: 'healthy' } },
        { Target: { Id: '10.2.1.2', Port: 8080 }, TargetHealth: { State: 'healthy' } },
        { Target: { Id: '10.2.1.3', Port: 8080 }, TargetHealth: { State: 'healthy' } },
      ],
    };
    const ipResolved = {
      '10.2.1.1': { label: 'app/api', resolved: 'eks' as const, meta: { service: 'api', namespace: 'app', region: 'us-east-1', vpcId: 'vpc-a' } },
      '10.2.1.2': { label: 'app/api', resolved: 'eks' as const, meta: { service: 'api', namespace: 'app', region: 'us-east-1', vpcId: 'vpc-a' } },
      '10.2.1.3': { label: 'app/api', resolved: 'eks' as const, meta: { service: 'api', namespace: 'app', region: 'us-east-1', vpcId: 'vpc-a' } },
    };
    const g = buildFlowGraph({ tg: [tgEks], ipResolved });
    const targets = g.nodes.filter((x) => x.kind === 'target' && x.id.startsWith('target:arn:tg:eks'));
    expect(targets.length).toBe(1);
    expect(targets[0].label).toBe('app/api ×3');
    expect(targets[0].meta?.resolved).toBe('eks');
    expect(targets[0].meta?.members).toEqual(['10.2.1.1:8080', '10.2.1.2:8080', '10.2.1.3:8080']);
  });
});

describe('buildFlowGraph — backend resolution (instance/lambda)', () => {
  it('resolves an instance target to its EC2 Name', () => {
    const tgInst = { resource_id: 'arn:tg:inst', target_group_name: 'inst', target_type: 'instance',
      target_health_descriptions: [{ Target: { Id: 'i-0abc' }, TargetHealth: { State: 'healthy' } }] };
    const ec2 = { resource_id: 'i-0abc', name: 'web-server-1' };
    const g = buildFlowGraph({ tg: [tgInst], ec2: [ec2] });
    expect(g.nodes.find((n) => n.kind === 'target')?.label).toBe('web-server-1');
    expect(g.nodes.find((n) => n.kind === 'target')?.meta?.resolved).toBe('ec2');
  });

  it('resolves a lambda target to its function name', () => {
    const FN_ARN = 'arn:aws:lambda:ap-northeast-2:1:function:my-fn';
    const tgFn = { resource_id: 'arn:tg:fn', target_group_name: 'fn', target_type: 'lambda',
      target_health_descriptions: [{ Target: { Id: FN_ARN }, TargetHealth: { State: 'healthy' } }] };
    const lam = { resource_id: 'my-fn', arn: FN_ARN };
    const g = buildFlowGraph({ tg: [tgFn], lambda: [lam] });
    expect(g.nodes.find((n) => n.kind === 'target')?.label).toBe('my-fn');
  });

  it('leaves an ip target raw when unresolved', () => {
    const tgIp = { resource_id: 'arn:tg:ip', target_group_name: 'ip', target_type: 'ip',
      target_health_descriptions: [{ Target: { Id: '10.0.1.9' }, TargetHealth: { State: 'healthy' } }] };
    const g = buildFlowGraph({ tg: [tgIp] });
    expect(g.nodes.find((n) => n.kind === 'target')?.label).toBe('10.0.1.9');
  });

  it('resolves an ip target to an ECS service via synced ecsTask (attachments PascalCase)', () => {
    const tgIp = { resource_id: 'arn:tg:ip', target_group_name: 'ip', target_type: 'ip', region: 'ap-northeast-2', vpc_id: 'vpc-1',
      target_health_descriptions: [{ Target: { Id: '10.20.11.244' }, TargetHealth: { State: 'healthy' } }] };
    const task = { resource_id: 'arn:aws:ecs:ap-northeast-2:1:task/cl/abc', last_status: 'RUNNING', region: 'ap-northeast-2', cluster_arn: 'arn:aws:ecs:ap-northeast-2:1:cluster/prod', task_group: 'service:ai-trader-api',
      attachments: [{ Type: 'ElasticNetworkInterface', Details: [
        { Name: 'privateIPv4Address', Value: '10.20.11.244' }, { Name: 'subnetId', Value: 'subnet-1' },
      ] }] };
    const g = buildFlowGraph({ tg: [tgIp], ecsTask: [task],
      subnet: [{ resource_id: 'subnet-1', region: 'ap-northeast-2', vpc_id: 'vpc-1' }] });
    const t = g.nodes.find((n) => n.kind === 'target');
    expect(t?.label).toBe('ai-trader-api');
    expect(t?.meta?.resolved).toBe('ecs');
  });

  it('resolves an ip target to an EKS workload via ipResolved', () => {
    const tgIp = { resource_id: 'arn:tg:ip', target_group_name: 'ip', target_type: 'ip', region: 'us-east-1', vpc_id: 'vpc-a',
      target_health_descriptions: [{ Target: { Id: '10.0.1.9' }, TargetHealth: { State: 'healthy' } }] };
    const g = buildFlowGraph({ tg: [tgIp], ipResolved: { '10.0.1.9': { label: 'prod/checkout', resolved: 'eks', meta: { pod: 'checkout-abc', cluster: 'fsi', region: 'us-east-1', vpcId: 'vpc-a' } } } });
    const t = g.nodes.find((n) => n.kind === 'target');
    expect(t?.label).toBe('prod/checkout');
    expect(t?.meta?.resolved).toBe('eks');
    expect(t?.meta?.pod).toBe('checkout-abc');
  });
});

describe('buildFlowGraph — invariants', () => {
  it('same-named LBs in different regions stay distinct (ARN-keyed node id)', () => {
    const albA = { resource_id: 'web', region: 'ap-northeast-2', arn: ALB_ARN, dns_name: 'a.elb.amazonaws.com' };
    const albB = { resource_id: 'web', region: 'us-east-1', arn: 'arn:aws:elasticloadbalancing:us-east-1:1:loadbalancer/app/web/zzz', dns_name: 'b.elb.amazonaws.com' };
    const g = buildFlowGraph({ alb: [albA, albB] });
    expect(g.nodes.filter((n) => n.kind === 'alb').length).toBe(2);
  });

  it('no dangling edges; node dedup', () => {
    const g = buildFlowGraph({ alb: [alb, alb], tg: [tg] });
    expect(g.nodes.filter((n) => n.id === ALB_ID).length).toBe(1);
    for (const e of g.edges) {
      expect(g.nodes.find((n) => n.id === e.source), e.source).toBeTruthy();
      expect(g.nodes.find((n) => n.id === e.target), e.target).toBeTruthy();
    }
  });
});

describe('filterFromEntry', () => {
  const cf = { resource_id: 'D1', region: 'us-east-1', origins: [{ Id: 'o1', DomainName: alb.dns_name }] };
  const full = buildFlowGraph({ cloudfront: [cf], alb: [alb], tg: [tg] });

  it('returns the reachable subtree from an entry node', () => {
    const sub = filterFromEntry(full, 'cf:D1');
    expect(sub.nodes.find((n) => n.id === 'cf:D1')).toBeTruthy();
    expect(sub.nodes.find((n) => n.id === ALB_ID)).toBeTruthy();
    expect(sub.nodes.find((n) => n.id === `tg:${TG_ARN}`)).toBeTruthy();
    expect(sub.nodes.filter((n) => n.kind === 'target').length).toBe(1); // 2 IPs → 1 grouped target node
  });

  it('an LB entry yields only its downstream (ALB→TG→targets), not the CF above it', () => {
    const sub = filterFromEntry(full, ALB_ID);
    expect(sub.nodes.find((n) => n.id === 'cf:D1')).toBeFalsy();
    expect(sub.nodes.find((n) => n.id === `tg:${TG_ARN}`)).toBeTruthy();
  });

  it('null/absent entry returns the full graph', () => {
    expect(filterFromEntry(full, null).nodes.length).toBe(full.nodes.length);
    expect(filterFromEntry(full, 'nope:x').nodes.length).toBe(full.nodes.length);
  });
});

describe('ENI ownership for IP targets', () => {
  const region = 'ap-northeast-2', vpc = 'vpc-1';
  const NLB_ARN = 'arn:aws:elasticloadbalancing:ap-northeast-2:111122223333:loadbalancer/net/edge/aaaa000011112222';
  const INNER_ARN = 'arn:aws:elasticloadbalancing:ap-northeast-2:111122223333:loadbalancer/app/inner/50dc6c495c0c9188';
  const nlb = { resource_id: 'edge', region, arn: NLB_ARN, dns_name: 'edge.elb.amazonaws.com', vpc_id: vpc };
  const inner = { resource_id: 'inner', region, arn: INNER_ARN, dns_name: 'internal-inner.elb.amazonaws.com', vpc_id: vpc };
  const tg = (ips: string[]) => ({ resource_id: 'tg-edge', region, vpc_id: vpc, target_type: 'ip', load_balancer_arns: [NLB_ARN],
    target_health_descriptions: ips.map(Id => ({ Target: { Id, Port: 443 }, TargetHealth: { State: 'healthy' } })) });
  const elbEni = (ip: string) => ({ resource_id: `eni-${ip}`, region, vpc_id: vpc, private_ip_address: ip,
    private_ip_addresses: [{ PrivateIpAddress: ip, Primary: true }], description: 'ELB app/inner/50dc6c495c0c9188' });

  it('groups ALB-owned IPs into one target and continues the chain into that ALB', () => {
    const graph = buildFlowGraph({ nlb: [nlb], alb: [inner], tg: [tg(['10.0.1.5', '10.0.2.5'])],
      eni: [elbEni('10.0.1.5'), elbEni('10.0.2.5')], ownershipRead: { configurationOnly: true } });
    const targets = graph.nodes.filter(n => n.kind === 'target');
    expect(targets).toHaveLength(1);
    expect(targets[0].label).toBe('inner ×2');
    expect(targets[0].meta).toMatchObject({ resolved: 'alb', ownership_source: 'eni', ownership_confidence: 'observed',
      ownership_evidence: 'cached_configuration', owner: { kind: 'alb', resourceId: 'inner', arn: INNER_ARN } });
    // Existing veto markers survive, so configuration-only targets stay non-identity evidence.
    expect(targets[0].meta).toMatchObject({ ownership_reason: 'eks_not_enumerated' });
    expect(targets[0].meta).not.toHaveProperty('e2e_correlation_blocked');
    expect(graph.edges.some(e => e.source === targets[0].id && e.target === `alb:${INNER_ARN}`)).toBe(true);
    expect(filterFromEntry(graph, `nlb:${NLB_ARN}`).nodes.some(n => n.id === `alb:${INNER_ARN}`)).toBe(true);
  });

  it('keeps an ECS task attribution ahead of the ENI and never overrides read-gap ambiguity', () => {
    const ip = '10.0.1.5';
    const task = { resource_id: 'arn:aws:ecs:ap-northeast-2:1:task/c/t', region, cluster_arn: 'arn:aws:ecs:ap-northeast-2:1:cluster/c',
      task_group: 'service:api', last_status: 'RUNNING', attachments: [{ Type: 'ElasticNetworkInterface', Details: [
        { Name: 'subnetId', Value: 'subnet-a' }, { Name: 'privateIPv4Address', Value: ip }] }] };
    const base = { nlb: [nlb], alb: [inner], tg: [tg([ip])], eni: [elbEni(ip)], subnet: [{ resource_id: 'subnet-a', region, vpc_id: vpc }] };
    const ecs = buildFlowGraph({ ...base, ecsTask: [task] }).nodes.find(n => n.kind === 'target')!;
    expect(ecs.meta?.resolved).toBe('ecs');
    const gap = buildFlowGraph({ ...base, ownershipRead: { ecsTask: 'failed' } }).nodes.find(n => n.kind === 'target')!;
    expect(gap.meta).toMatchObject({ ambiguity: 'ecs_task_inventory_incomplete' });
    expect(gap.meta).not.toHaveProperty('owner');
  });

  it('blocks E2E identity use of inferred owners and refuses owners guarded by incomplete reads', () => {
    const ip = '10.0.3.4';
    const rdsTg = { ...tg([ip]), resource_id: 'tg-db' };
    const rdsEni = { resource_id: 'eni-r', region, vpc_id: vpc, private_ip_address: ip, requester_id: 'amazon-rds',
      description: 'RDSNetworkInterface', availability_zone: 'ap-northeast-2a', subnet_id: 'subnet-a',
      private_ip_addresses: [{ PrivateIpAddress: ip, Primary: true }] };
    const db = { resource_id: 'orders', region, vpc_id: vpc, availability_zone: 'ap-northeast-2a' };
    const inferred = buildFlowGraph({ nlb: [nlb], tg: [rdsTg], eni: [rdsEni], rds: [db] }).nodes.find(n => n.kind === 'target')!;
    expect(inferred.meta).toMatchObject({ resolved: 'rds', ownership_confidence: 'inferred', e2e_correlation_blocked: true });
    // A withheld or capped RDS Proxy read removes the proxy-subnet guard, so no RDS claim is made.
    const guarded = buildFlowGraph({ nlb: [nlb], tg: [rdsTg], eni: [rdsEni], rds: [db],
      ownershipRead: { ownerIncomplete: ['rds_proxy'] } }).nodes.find(n => n.kind === 'target')!;
    expect(guarded.meta).toMatchObject({ eni_owner_reason: 'owner_inventory_incomplete' });
    expect(guarded.meta).not.toHaveProperty('owner');
  });

  it('discloses why an ENI could not name a synced owner', () => {
    const graph = buildFlowGraph({ nlb: [nlb], tg: [tg(['10.0.1.5'])], eni: [elbEni('10.0.1.5')] });
    expect(graph.nodes.find(n => n.kind === 'target')!.meta).toMatchObject({ eni_owner_reason: 'owner_not_synced' });
  });
});

describe('buildFlowGraph — CloudFront origin id on origin edges', () => {
  it('keeps each origin Id on its own CloudFront→origin edge', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [
      { Id: 'api-dynamic', DomainName: alb.dns_name },
      { Id: 's3-static', DomainName: 'my-site-123456789012.s3.ap-northeast-2.amazonaws.com' },
    ] };
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb] });
    const toLb = g.edges.find((e) => e.source === 'cf:D1' && e.target === ALB_ID);
    const toS3 = g.edges.find((e) => e.source === 'cf:D1' && e.target.startsWith('origin:'));
    expect(toLb?.originIds).toEqual(['api-dynamic']);
    expect(toS3?.originIds).toEqual(['s3-static']);
  });

  it('merges ids of two origins that resolve to the same target into one edge', () => {
    const cf = { resource_id: 'D1', region: 'us-east-1', origins: [
      { Id: 'a', DomainName: alb.dns_name }, { Id: 'b', DomainName: alb.dns_name },
    ] };
    const g = buildFlowGraph({ cloudfront: [cf], alb: [alb] });
    const edges = g.edges.filter((e) => e.source === 'cf:D1' && e.target === ALB_ID);
    expect(edges).toHaveLength(1);
    expect(edges[0].originIds).toEqual(['a', 'b']);
    expect(edges[0].originConfidence).toEqual({ a: 'observed', b: 'observed' });
  });

  it('keeps per-origin confidence when a direct and a Route53-chain origin merge onto one LB edge', () => {
    const pub = { resource_id: 'web-alb', region: 'ap-northeast-2', scheme: 'internet-facing',
      arn: 'arn:aws:elasticloadbalancing:ap-northeast-2:1:loadbalancer/app/web-alb/1', dns_name: 'web-alb-1.ap-northeast-2.elb.amazonaws.com' };
    const r53 = [{ resource_id: 'Z api.example.com. A', name: 'api.example.com.', type: 'A', private_zone: false,
      alias_target: { DNSName: `dualstack.${pub.dns_name}.` } }];
    const direct = { Id: 'direct', DomainName: pub.dns_name }, chain = { Id: 'chain', DomainName: 'api.example.com' };
    for (const origins of [[direct, chain], [chain, direct]]) {
      const g = buildFlowGraph({ cloudfront: [{ resource_id: 'D1', region: 'us-east-1', origins }], alb: [pub], route53: r53 });
      const edges = g.edges.filter((e) => e.source === 'cf:D1');
      expect(edges).toHaveLength(1);
      expect(edges[0].originConfidence).toEqual({ direct: 'observed', chain: 'inferred' });
      // The L4 edge keeps its first-seen confidence; only the per-origin map is new.
      expect(edges[0].confidence).toBe(origins[0] === direct ? 'observed' : 'inferred');
    }
  });

  it('does not add originIds to non-CloudFront edges', () => {
    const lbTg = { resource_id: TG_ARN, target_group_name: 'web-tg', target_type: 'ip', load_balancer_arns: [ALB_ARN], target_health_descriptions: [] };
    const g = buildFlowGraph({ alb: [alb], tg: [lbTg] });
    const e = g.edges.find((x) => x.source === ALB_ID);
    expect(e).toBeTruthy();
    expect(e).not.toHaveProperty('originIds');
    expect(e).not.toHaveProperty('originConfidence');
  });
});

describe('buildFlowGraph — chain hops that used to drop silently', () => {
  const R = 'ap-northeast-2', A = '123456789012', VPC = 'vpc-a';
  const albArn = (n: string) => `arn:aws:elasticloadbalancing:${R}:${A}:loadbalancer/app/${n}/1`;
  const nlbArn = (n: string) => `arn:aws:elasticloadbalancing:${R}:${A}:loadbalancer/net/${n}/1`;
  const tgArn = (n: string) => `arn:aws:elasticloadbalancing:${R}:${A}:targetgroup/${n}/1`;
  const alb = (n: string, scheme = 'internet-facing') => ({ resource_id: n, arn: albArn(n), region: R, scheme, dns_name: `${n}-1.${R}.elb.amazonaws.com` });
  const nlb = (n: string) => ({ resource_id: n, arn: nlbArn(n), region: R, scheme: 'internet-facing', dns_name: `${n}-1.elb.${R}.amazonaws.com` });
  const tg = (n: string, lb: string, type: string, ids: string[]) => ({ resource_id: tgArn(n), target_group_name: n, target_type: type,
    region: R, vpc_id: VPC, load_balancer_arns: [lb],
    target_health_descriptions: ids.map((id) => ({ Target: { Id: id, Port: 80 }, TargetHealth: { State: 'healthy' } })) });

  it('an `alb` target group (NLB in front of an ALB) continues into the ALB it registers', () => {
    const g = buildFlowGraph({ nlb: [nlb('edge-nlb')], alb: [alb('app-alb', 'internal')],
      tg: [tg('nlb-to-alb', nlbArn('edge-nlb'), 'alb', [albArn('app-alb')]), tg('app-tg', albArn('app-alb'), 'instance', ['i-0abc'])] });
    const target = g.nodes.find((n) => n.id === `target:${tgArn('nlb-to-alb')}:alb:${albArn('app-alb')}`)!;
    expect(target).toMatchObject({ kind: 'target', label: alb('app-alb').dns_name, meta: { resolved: 'alb' } });
    expect(g.edges.some((e) => e.source === target.id && e.target === `alb:${albArn('app-alb')}`)).toBe(true);
    expect(filterFromEntry(g, `nlb:${nlbArn('edge-nlb')}`).nodes.some((n) => n.id.startsWith(`target:${tgArn('app-tg')}`))).toBe(true);
  });
  it('an `alb` target whose ALB is not synced is an unresolved target, not a raw resolved one', () => {
    const g = buildFlowGraph({ nlb: [nlb('edge-nlb')], tg: [tg('nlb-to-alb', nlbArn('edge-nlb'), 'alb', [albArn('elsewhere')])] });
    const target = g.nodes.find((n) => n.kind === 'target')!;
    expect(target.meta).toMatchObject({ unresolved: true });
    expect(target.meta).not.toHaveProperty('resolved');
  });

  it('a Lambda target registered by alias/version ARN resolves to the synced function', () => {
    const fn = `arn:aws:lambda:${R}:${A}:function:checkout`;
    const g = buildFlowGraph({ alb: [alb('fn-alb')], tg: [tg('fn-tg', albArn('fn-alb'), 'lambda', [`${fn}:live`])],
      lambda: [{ resource_id: 'checkout', arn: fn }] });
    expect(g.nodes.find((n) => n.kind === 'target')).toMatchObject({ label: 'checkout:live', meta: { resolved: 'lambda' } });
  });

  it('same-named WAF web ACLs in two accounts stay two nodes and each CloudFront links its own', () => {
    const acl = (acct: string) => ({ resource_id: 'default-acl', name: 'default-acl', region: 'global', account_id: acct,
      arn: `arn:aws:wafv2:us-east-1:${acct}:global/webacl/default-acl/${acct}` });
    const cf = (id: string, acct: string) => ({ resource_id: id, account_id: acct, domain_name: `${id}.cloudfront.net`, origins: [], web_acl_id: acl(acct).arn });
    const g = buildFlowGraph({ waf: [acl('111111111111'), acl('222222222222')], cloudfront: [cf('EA', '111111111111'), cf('EB', '222222222222')] });
    expect(g.nodes.filter((n) => n.kind === 'waf').map((n) => n.id).sort()).toEqual([`waf:${acl('111111111111').arn}`, `waf:${acl('222222222222').arn}`]);
    expect(g.edges.find((e) => e.source === 'cf:EB')?.target).toBe(`waf:${acl('222222222222').arn}`);
    expect(g.nodes.find((n) => n.kind === 'waf')?.label).toBe('default-acl');
  });

  describe('API Gateway backends that resolve to no synced node', () => {
    const api = { resource_id: 'abc123', name: 'orders-api', region: R };
    const ig = (over: Record<string, unknown>) => ({ resource_id: 'i1', api_id: 'abc123', integration_type: 'HTTP_PROXY', ...over });
    it.each([
      ['Cloud Map service discovery', { connection_type: 'VPC_LINK', integration_uri: `arn:aws:servicediscovery:${R}:${A}:service/srv-abc` }, 'servicediscovery:srv-abc'],
      ['an HTTP URL (host only)', { connection_type: 'INTERNET', integration_uri: 'https://user:pw@legacy.partner.example.org/orders?key=s3cr3t' }, 'legacy.partner.example.org'],
      ['an unsynced LB listener', { connection_type: 'VPC_LINK', integration_uri: `arn:aws:elasticloadbalancing:${R}:${A}:listener/app/gone-alb/1/2` }, 'elasticloadbalancing:gone-alb'],
    ])('%s → an unresolved backend node', (_, over, label) => {
      const g = buildFlowGraph({ apigatewayv2_api: [api], apigatewayv2_integration: [ig(over)],
        apigatewayv2_route: [{ api_id: 'abc123', route_key: 'GET /orders', target: 'integrations/i1' }] });
      const node = g.nodes.find((n) => n.id === 'apigw-backend:abc123:i1')!;
      expect(node).toMatchObject({ kind: 'origin', label, meta: { unresolved: true } });
      expect(JSON.stringify(node)).not.toContain('s3cr3t');
      expect(g.edges.find((e) => e.source === 'apigw:abc123')).toMatchObject({ target: node.id, label: 'GET /orders' });
    });
    it('a VPC link to a synced LB listener still links the LB (no extra node)', () => {
      const g = buildFlowGraph({ alb: [alb('in-alb', 'internal')], apigatewayv2_api: [api],
        apigatewayv2_integration: [ig({ connection_type: 'VPC_LINK', integration_uri: `arn:aws:elasticloadbalancing:${R}:${A}:listener/app/in-alb/1/9` })] });
      expect(g.edges.map((e) => e.target)).toEqual([`alb:${albArn('in-alb')}`]);
      expect(g.nodes.some((n) => n.id.startsWith('apigw-backend:'))).toBe(false);
    });
  });

  describe('Route53 entry records', () => {
    const cf = { resource_id: 'E1', domain_name: 'd1.cloudfront.net', aliases: { Items: ['app.example.com'] }, origins: [] };
    const rec = (name: string, over: Record<string, unknown>) => ({ resource_id: `Z1 ${name}. A `, name: `${name}.`, type: 'A', private_zone: false, ...over });
    it('a CNAME to a synced ALB is an entry', () => {
      const a = alb('web-alb');
      const g = buildFlowGraph({ alb: [a], route53: [rec('www.example.com', { type: 'CNAME', records: [a.dns_name] })] });
      expect(g.edges).toEqual([expect.objectContaining({ source: 'r53:Z1 www.example.com. A ', target: `alb:${a.arn}`, confidence: 'observed' })]);
    });
    it('an alias to another record is followed along the public chain (dashed: DNS-chain-derived)', () => {
      const g = buildFlowGraph({ cloudfront: [cf], route53: [rec('www.example.com', { alias_target: { DNSName: 'app.example.com.' } }),
        rec('app.example.com', { alias_target: { DNSName: 'd1.cloudfront.net.' } })] });
      expect(g.edges.find((e) => e.source === 'r53:Z1 www.example.com. A ')).toMatchObject({ target: 'cf:E1', confidence: 'inferred' });
      expect(g.edges.find((e) => e.source === 'r53:Z1 app.example.com. A ')).toMatchObject({ target: 'cf:E1', confidence: 'observed' });
    });
    it('a record that aliases an unsynced LB never links the CloudFront that lists its name as an alias', () => {
      const g = buildFlowGraph({ cloudfront: [cf], route53: [rec('app.example.com', { alias_target: { DNSName: `dualstack.old-alb-9.${R}.elb.amazonaws.com.` } })] });
      expect(g.nodes.some((n) => n.kind === 'route53')).toBe(false);
      expect(g.edges).toEqual([]);
    });
    it('a record with no target of its own still falls back to its name being a CF alias', () => {
      const g = buildFlowGraph({ cloudfront: [cf], route53: [rec('app.example.com', {})] });
      expect(g.edges.find((e) => e.source.startsWith('r53:'))?.target).toBe('cf:E1');
    });
  });

  it('attaching listener rules does not scan the edge list once per target group', () => {
    const N = 300, albs: Record<string, unknown>[] = [], tgs: Record<string, unknown>[] = [], rules: Record<string, unknown>[] = [];
    for (let i = 0; i < N; i++) {
      albs.push(alb(`lb${i}`));
      tgs.push(tg(`t${i}`, albArn(`lb${i}`), 'instance', ['i-1']));
      rules.push({ load_balancer_arn: albArn(`lb${i}`), listener_arn: `${albArn(`lb${i}`)}/l`, priority: '1',
        conditions: [{ Field: 'path-pattern', Values: ['/a/*'] }], actions: [{ Type: 'forward', TargetGroupArn: tgArn(`t${i}`) }] });
    }
    const find = vi.spyOn(Array.prototype, 'find');
    try {
      const g = buildFlowGraph({ alb: albs, tg: tgs, alb_listener_rule: rules });
      expect(g.edges.filter((e) => e.rules?.length)).toHaveLength(N);
      expect(find.mock.calls.length).toBeLessThan(N / 10); // was ≥ N: one linear edge scan per TG edge
    } finally { find.mockRestore(); }
  });
});

describe('buildFlowGraph — API Gateway routes as structured route data', () => {
  const api = { resource_id: 'a1', region: 'ap-northeast-2', name: 'shop-api', protocol_type: 'HTTP' };
  const fn = (name: string) => `arn:aws:lambda:ap-northeast-2:1:function:${name}`;
  const lambda = ['users', 'orders', 'spare'].map((n) => ({ resource_id: n, region: 'ap-northeast-2', arn: fn(n) }));
  const ig = (id: string, uri: string, extra: Record<string, unknown> = {}) =>
    ({ resource_id: id, api_id: 'a1', integration_type: 'AWS_PROXY', integration_uri: uri, ...extra });
  const route = (id: string, key: string, target: string) => ({ api_id: 'a1', route_id: id, route_key: key, target });
  const integrations = [ig('i1', fn('users')), ig('i2', fn('orders')), ig('i3', `${fn('users')}:live`), ig('i4', fn('spare')),
    ig('i5', 'https://legacy.example.com/v1', { integration_type: 'HTTP_PROXY' })];
  const routes = [route('r1', 'GET /users', 'integrations/i1'), route('r2', 'GET /orders', 'integrations/i2'),
    route('r3', 'POST /users', 'integrations/i3'), route('r4', 'ANY /legacy/{proxy+}', 'integrations/i5'),
    route('r5', 'GET /mock', '')];
  const edgeTo = (g: ReturnType<typeof buildFlowGraph>, name: string) => g.edges.find((e) => e.id === `apigw:a1->lambda:${fn(name)}`);

  it("puts each integration's route keys on its edge, merged when two integrations share a backend", () => {
    const g = buildFlowGraph({ apigatewayv2_api: [api], apigatewayv2_integration: integrations, apigatewayv2_route: routes, lambda });
    const others = [{ key: 'GET /mock', other: true }]; // a route with no integration target belongs to no edge
    expect(edgeTo(g, 'users')?.apiRoutes).toEqual([{ key: 'GET /users' }, { key: 'POST /users' }, ...others]);
    expect(edgeTo(g, 'orders')?.apiRoutes).toEqual([{ key: 'GET /orders' }, ...others]);
    expect(edgeTo(g, 'spare')?.apiRoutes).toEqual(others); // no route targets it: it receives nothing
    // An HTTP integration is drawn as an unresolved backend, and its route lands on that edge rather than `other`.
    expect(g.edges.find((e) => e.id === 'apigw:a1->apigw-backend:a1:i5')?.apiRoutes).toEqual([{ key: 'ANY /legacy/{proxy+}' }, ...others]);
    expect(edgeTo(g, 'users')?.label).toBe('GET /users | POST /users'); // the display label is unchanged
  });
  it('leaves route data absent when the API has no synced routes', () => {
    const g = buildFlowGraph({ apigatewayv2_api: [api], apigatewayv2_integration: integrations, lambda });
    expect(g.edges.filter((e) => e.source === 'apigw:a1').every((e) => e.apiRoutes === undefined)).toBe(true);
  });
});
