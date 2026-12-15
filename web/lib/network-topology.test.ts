import { describe, expect, it } from 'vitest';
import { buildNetworkTopology } from './network-topology';
import { DETAIL_TYPES, MAX_STUBS_PER_TGW, type NetRow, type NetworkSelection } from './network-topology-types';

const A = '111111111111', B = '222222222222', C = '333333333333', R = 'ap-northeast-2';
const row = (resource_type: string, account_id: string, region: string, resource_id: string,
  data: Record<string, unknown>, captured_at = '2026-11-06T10:00:00Z'): NetRow =>
  ({ resource_type, account_id, region, resource_id, data, captured_at });
const vpc = (acct: string, id: string, name: string, extra: Record<string, unknown> = {}) =>
  row('vpc', acct, R, id, { owner_id: acct === 'self' ? A : acct, name, cidr_block: '10.0.0.0/16', ...extra });
const att = (acct: string, id: string, tgw: string, tgwOwner: string, vpcId: string, vpcOwner: string, state = 'available') =>
  row('transit_gateway_attachment', acct, R, id, { transit_gateway_id: tgw, transit_gateway_owner_id: tgwOwner,
    attached_resource_type: 'vpc', attached_resource_id: vpcId, resource_owner_id: vpcOwner, state });
const build = (rows: NetRow[], selection: NetworkSelection = { accounts: '__all__', vpcs: [] }, hostAccountId: string | null = A) =>
  buildNetworkTopology(rows, { hostAccountId, aliases: { [A]: 'host', [B]: 'member' }, selection });

const fleet = [
  vpc('self', 'vpc-aaaaaaaa', 'hub'),
  vpc(B, 'vpc-bbbbbbbb', 'spoke'),
  row('transit_gateway', 'self', R, 'tgw-0123456789abcdef0', { owner_id: A, state: 'available', name: 'core-tgw' }),
  // The TGW owner (host) sees both attachments; the member sees its own one again.
  att('self', 'tgw-attach-0000000000000000a', 'tgw-0123456789abcdef0', A, 'vpc-aaaaaaaa', A),
  att('self', 'tgw-attach-0000000000000000b', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B),
  att(B, 'tgw-attach-0000000000000000b', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B),
];

describe('buildNetworkTopology', () => {
  it('dedupes a cross-account TGW attachment seen by both owner and member', () => {
    const t = build(fleet);
    expect(t.level).toBe('fleet');
    expect(t.nodes.filter((n) => n.kind === 'tgw')).toHaveLength(1);
    const edges = t.edges.filter((e) => e.kind === 'tgw');
    expect(edges).toHaveLength(2);
    const cross = edges.find((e) => e.recordId === 'tgw-attach-0000000000000000b')!;
    expect(cross.crossAccount).toBe(true);
    expect(cross.source).toBe(`vpc:${B}/${R}/vpc-bbbbbbbb`);
    expect(cross.target).toBe(`tgw:${A}/${R}/tgw-0123456789abcdef0`);
  });

  it('withholds an attachment id with conflicting resource ids', () => {
    const t = build([...fleet, att(B, 'tgw-attach-0000000000000000a', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B)]);
    expect(t.edges.some((e) => e.recordId === 'tgw-attach-0000000000000000a')).toBe(false);
    expect(t.omitted.conflicting).toBe(1);
  });

  it('draws only available attachments and active peerings', () => {
    const t = build([
      vpc('self', 'vpc-aaaaaaaa', 'hub'), vpc(B, 'vpc-bbbbbbbb', 'spoke'),
      att('self', 'tgw-attach-0000000000000000c', 'tgw-0123456789abcdef0', A, 'vpc-aaaaaaaa', A, 'pending'),
      row('vpc_peering_connection', 'self', R, 'pcx-11111111', { status_code: 'deleted',
        requester_owner_id: A, requester_region: R, requester_vpc_id: 'vpc-aaaaaaaa',
        accepter_owner_id: B, accepter_region: R, accepter_vpc_id: 'vpc-bbbbbbbb' }),
    ]);
    expect(t.edges).toHaveLength(0);
    expect(t.omitted.inactive).toBe(2);
  });

  it('draws an active cross-account peering once even when both sides collected it', () => {
    const pcx = { status_code: 'active', requester_owner_id: A, requester_region: R, requester_vpc_id: 'vpc-aaaaaaaa',
      accepter_owner_id: B, accepter_region: R, accepter_vpc_id: 'vpc-bbbbbbbb' };
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub'), vpc(B, 'vpc-bbbbbbbb', 'spoke'),
      row('vpc_peering_connection', 'self', R, 'pcx-11111111', pcx), row('vpc_peering_connection', B, R, 'pcx-11111111', pcx)]);
    expect(t.edges).toEqual([expect.objectContaining({ kind: 'peering', recordId: 'pcx-11111111', crossAccount: true })]);
  });

  it('keys a RAM-shared VPC by owner_id', () => {
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'shared'), row('vpc', B, R, 'vpc-aaaaaaaa', { owner_id: A, name: 'shared' })]);
    expect(t.nodes.filter((n) => n.kind === 'vpc').map((n) => n.id)).toEqual([`vpc:${A}/${R}/vpc-aaaaaaaa`]);
  });

  it('maps self rows to the host account id, or keeps self without a host', () => {
    expect(build([vpc('self', 'vpc-aaaaaaaa', 'hub')]).nodes.map((n) => n.id)).toContain(`account:${A}`);
    const t = build([row('vpc', 'self', R, 'vpc-aaaaaaaa', { name: 'hub' })], undefined, null);
    expect(t.nodes.map((n) => n.id)).toContain('account:self');
    expect(t.nodes.map((n) => n.id)).toContain(`vpc:self/${R}/vpc-aaaaaaaa`);
  });

  it('renders out-of-scope peers as external stubs', () => {
    const t = build(fleet, { accounts: [A], vpcs: [] });
    expect(t.nodes.some((n) => n.id === `account:${B}`)).toBe(false);
    const stub = t.nodes.find((n) => n.id === `external:${B}/${R}/vpc-bbbbbbbb`)!;
    expect(stub).toMatchObject({ kind: 'external', label: 'spoke', outOfScope: true, parent: null, vpcKey: `${B}/${R}/vpc-bbbbbbbb` });
    expect(t.edges.some((e) => e.source === stub.id)).toBe(true);
  });

  it('renders a TGW owned by an account without inventory as an out-of-scope stub', () => {
    const C = '333333333333';
    const t = build([vpc(B, 'vpc-bbbbbbbb', 'spoke'),
      att(B, 'tgw-attach-0000000000000000d', 'tgw-0fedcba9876543210', C, 'vpc-bbbbbbbb', B)]);
    expect(t.nodes.some((n) => n.id === `account:${C}`)).toBe(false);
    expect(t.nodes.find((n) => n.id === `tgw:${C}/${R}/tgw-0fedcba9876543210`)).toMatchObject({ parent: null, outOfScope: true });
  });

  it('renders a VPC whose owner never collected inventory as an expandable stub, not an account box', () => {
    const C = '333333333333';
    const t = build([vpc(B, 'vpc-bbbbbbbb', 'spoke'), row('vpc', B, R, 'vpc-cccccccc', { owner_id: C, name: 'shared-from-c' })]);
    expect(t.nodes.some((n) => n.id === `account:${C}`)).toBe(false);
    expect(t.nodes.find((n) => n.id === `external:${C}/${R}/vpc-cccccccc`)).toMatchObject({ kind: 'external', inInventory: true, label: 'shared-from-c' });
  });

  it('marks whether an external stub exists in inventory', () => {
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub'), ...fleet.slice(2),
      att('self', 'tgw-attach-0000000000000000e', 'tgw-0123456789abcdef0', A, 'vpc-eeeeeeee', '333333333333')], { accounts: [A], vpcs: [] });
    expect(t.nodes.find((n) => n.id === `external:${B}/${R}/vpc-bbbbbbbb`)?.inInventory).toBe(false);
    const known = build(fleet, { accounts: [A], vpcs: [] });
    expect(known.nodes.find((n) => n.id === `external:${B}/${R}/vpc-bbbbbbbb`)?.inInventory).toBe(true);
    expect(t.nodes.find((n) => n.id === `external:333333333333/${R}/vpc-eeeeeeee`)?.inInventory).toBe(false);
  });

  describe('detail level', () => {
    const vpcKey = `${A}/${R}/vpc-aaaaaaaa`;
    const subnet = (id: string, az: string) => row('subnet', 'self', R, id, { vpc_id: 'vpc-aaaaaaaa', availability_zone: az, name: id, cidr_block: '10.0.1.0/24' });
    const rt = (id: string, assoc: Record<string, unknown>[], routes: Record<string, unknown>[]) =>
      row('route_table', 'self', R, id, { vpc_id: 'vpc-aaaaaaaa', associations: assoc, routes });
    const base = [
      ...fleet,
      subnet('subnet-pub', `${R}a`), subnet('subnet-priv', `${R}a`), subnet('subnet-none', `${R}c`),
      rt('rtb-pub', [{ SubnetId: 'subnet-pub' }], [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0123' }]),
      rt('rtb-priv', [{ SubnetId: 'subnet-priv' }], [{ DestinationCidrBlock: '0.0.0.0/0', NatGatewayId: 'nat-0123' }]),
      row('internet_gateway', 'self', R, 'igw-0123', { attachments: [{ VpcId: 'vpc-aaaaaaaa' }] }),
      row('rds', 'self', R, 'db-one', { vpc_id: 'vpc-aaaaaaaa' }),
    ];

    it('classifies subnet tiers from route tables', () => {
      const t = build(base, { accounts: '__all__', vpcs: [vpcKey] });
      const tier = (id: string) => t.nodes.find((n) => n.id === `subnet:${A}/${R}/${id}`)?.tier;
      expect(t.level).toBe('detail');
      expect(tier('subnet-pub')).toBe('public');
      expect(tier('subnet-priv')).toBe('private');
      expect(tier('subnet-none')).toBe('unknown');
    });

    it('nests detail resources and caps tiles per subnet', () => {
      const ec2 = Array.from({ length: 14 }, (_, i) => row('ec2', 'self', R, `i-${String(i).padStart(17, '0')}`,
        { vpc_id: 'vpc-aaaaaaaa', subnet_id: 'subnet-priv', name: `web-${i}`, instance_state: 'running' }));
      const t = build([...base, ...ec2], { accounts: '__all__', vpcs: [vpcKey] });
      const parentOf = (id: string) => t.nodes.find((n) => n.id === id)?.parent;
      const subnetId = `subnet:${A}/${R}/subnet-priv`;
      expect(t.nodes.filter((n) => n.kind === 'ec2' && n.parent === subnetId)).toHaveLength(12);
      expect(t.nodes.find((n) => n.id === `more:${subnetId}`)).toMatchObject({ kind: 'more', count: 2, parent: subnetId });
      expect(t.omitted.resourcesCapped).toBe(2);
      expect(parentOf(subnetId)).toBe(`az:${vpcKey}/${R}a`);
      expect(parentOf(`az:${vpcKey}/${R}a`)).toBe(`vpc:${vpcKey}`);
      expect(parentOf(`igw:${A}/${R}/igw-0123`)).toBe(`vpc:${vpcKey}`);
      expect(parentOf(`rds:${A}/${R}/db-one`)).toBe(`vpc:${vpcKey}`);
      // Unselected VPCs are not expanded; the TGW-connected member VPC becomes a stub.
      expect(t.nodes.some((n) => n.id === `vpc:${B}/${R}/vpc-bbbbbbbb`)).toBe(false);
      expect(t.nodes.some((n) => n.id === `external:${B}/${R}/vpc-bbbbbbbb`)).toBe(true);
    });

    it('orders parents before children', () => {
      const t = build(base, { accounts: '__all__', vpcs: [vpcKey] });
      const seen = new Set<string>();
      for (const n of t.nodes) {
        if (n.parent) expect(seen.has(n.parent), n.id).toBe(true);
        seen.add(n.id);
      }
    });

    it('attributes participant-collected tiles to the collecting account in a shared VPC', () => {
      const t = build([...base, row('subnet', B, R, 'subnet-pub', { vpc_id: 'vpc-aaaaaaaa', availability_zone: `${R}a`, name: 'subnet-pub' }),
        row('vpc', B, R, 'vpc-aaaaaaaa', { owner_id: A, name: 'hub' }),
        row('ec2', B, R, 'i-0000000000000000b', { vpc_id: 'vpc-aaaaaaaa', subnet_id: 'subnet-pub', name: 'member-web' })],
        { accounts: '__all__', vpcs: [vpcKey] });
      const tileNode = t.nodes.find((n) => n.resourceId === 'i-0000000000000000b')!;
      expect(tileNode).toMatchObject({ id: `ec2:${B}/${R}/i-0000000000000000b`, accountId: B, vpcKey, parent: `subnet:${A}/${R}/subnet-pub` });
    });

    it('groups shared subnets by AZ id so owner and participant copies share one column', () => {
      const t = build([...base,
        row('subnet', 'self', R, 'subnet-shared', { vpc_id: 'vpc-aaaaaaaa', availability_zone: `${R}a`, availability_zone_id: 'apne2-az1', name: 'shared' }),
        row('vpc', B, R, 'vpc-aaaaaaaa', { owner_id: A, name: 'hub' }),
        row('subnet', B, R, 'subnet-shared', { vpc_id: 'vpc-aaaaaaaa', availability_zone: `${R}c`, availability_zone_id: 'apne2-az1', name: 'shared' })],
        { accounts: '__all__', vpcs: [vpcKey] });
      const azs = t.nodes.filter((n) => n.kind === 'az' && n.id.endsWith('apne2-az1'));
      expect(azs).toHaveLength(1);
      expect(azs[0].label).toBe(`${R}a`);
      expect(t.nodes.find((n) => n.id === `subnet:${A}/${R}/subnet-shared`)?.parent).toBe(azs[0].id);
    });

    it('treats IPv6 IGW default routes as public and blackhole routes as not public', () => {
      const t = build([...base,
        subnet('subnet-v6', `${R}a`), subnet('subnet-bh', `${R}a`),
        rt('rtb-v6', [{ SubnetId: 'subnet-v6' }], [{ DestinationIpv6CidrBlock: '::/0', GatewayId: 'igw-0123', State: 'active' }]),
        rt('rtb-bh', [{ SubnetId: 'subnet-bh' }], [{ DestinationCidrBlock: '0.0.0.0/0', GatewayId: 'igw-0123', State: 'blackhole' }])],
        { accounts: '__all__', vpcs: [vpcKey] });
      const tier = (id: string) => t.nodes.find((n) => n.id === `subnet:${A}/${R}/${id}`)?.tier;
      expect(tier('subnet-v6')).toBe('public');
      expect(tier('subnet-bh')).toBe('private');
    });
  });

  it('lets the freshest copy of a link decide whether it is live', () => {
    const live = { ...att('self', 'tgw-attach-0000000000000000f', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B), captured_at: '2026-11-06T12:00:00Z' };
    const stale = { ...att(B, 'tgw-attach-0000000000000000f', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B, 'pending'), captured_at: '2026-11-06T09:00:00Z' };
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub'), vpc(B, 'vpc-bbbbbbbb', 'spoke'), stale, live]);
    expect(t.edges.some((e) => e.recordId === 'tgw-attach-0000000000000000f')).toBe(true);
    expect(t.omitted.inactive).toBe(0);
  });

  it('reports the oldest captured_at of fleet rows', () => {
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub'), { ...vpc(B, 'vpc-bbbbbbbb', 'spoke'), captured_at: '2026-11-06T08:00:00Z' }]);
    expect(t.capturedAt).toBe('2026-11-06T08:00:00.000Z');
  });

  it('includes detail rows and Date values in capturedAt', () => {
    const rows = [...fleet, row('subnet', 'self', R, 'subnet-old', { vpc_id: 'vpc-aaaaaaaa', availability_zone: `${R}a` },
      new Date('2026-11-05T01:00:00Z') as unknown as string)];
    expect(build(rows, { accounts: '__all__', vpcs: [`${A}/${R}/vpc-aaaaaaaa`] }).capturedAt).toBe('2026-11-05T01:00:00.000Z');
    expect(build(rows, { accounts: '__all__', vpcs: [] }).capturedAt).toBe('2026-11-06T10:00:00.000Z');
  });
  it('identifies the host from its own VPC rows when the registry has no host row', () => {
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub')], undefined, null);
    expect(t.nodes.find((n) => n.resourceId === 'vpc-aaaaaaaa')).toMatchObject({ kind: 'vpc', id: `vpc:${A}/${R}/vpc-aaaaaaaa` });
    expect(t.nodes.some((n) => n.id === `account:${A}`)).toBe(true);
  });

  it('does not guess a host when self-collected VPCs name several owners', () => {
    const t = build([vpc('self', 'vpc-aaaaaaaa', 'hub'), vpc('self', 'vpc-cccccccc', 'shared', { owner_id: C })], undefined, null);
    expect(t.nodes.some((n) => n.kind === 'account')).toBe(false);
    expect(t.nodes.every((n) => n.kind === 'external' && n.outOfScope)).toBe(true);
  });

  it('shows a RAM-shared VPC that a selected participant account lists', () => {
    const t = build([vpc(B, 'vpc-cccccccc', 'shared-from-c', { owner_id: C }), vpc('self', 'vpc-aaaaaaaa', 'hub')], { accounts: [B], vpcs: [] });
    const shared = t.nodes.find((n) => n.resourceId === 'vpc-cccccccc');
    expect(shared).toMatchObject({ kind: 'external', id: `external:${C}/${R}/vpc-cccccccc`, outOfScope: true, inInventory: true });
    // The unselected host's own VPC stays out of view.
    expect(t.nodes.some((n) => n.resourceId === 'vpc-aaaaaaaa')).toBe(false);
  });

  it('expands a RAM-shared VPC with the participant account\'s own resources', () => {
    const t = build([
      vpc(B, 'vpc-cccccccc', 'shared-from-c', { owner_id: C }),
      row('subnet', B, R, 'subnet-c1', { vpc_id: 'vpc-cccccccc', availability_zone: `${R}a`, owner_id: C }),
      row('ec2', B, R, 'i-0123456789abcdef0', { vpc_id: 'vpc-cccccccc', subnet_id: 'subnet-c1' }),
    ], { accounts: [B], vpcs: [`${C}/${R}/vpc-cccccccc`] });
    expect(t.level).toBe('detail');
    expect(t.nodes.find((n) => n.resourceId === 'vpc-cccccccc')).toMatchObject({ kind: 'vpc' });
    const subnet = t.nodes.find((n) => n.resourceId === 'subnet-c1')!;
    expect(subnet.kind).toBe('subnet');
    expect(t.nodes.find((n) => n.resourceId === 'i-0123456789abcdef0')).toMatchObject({ kind: 'ec2', parent: subnet.id });
  });

  it('reads and tiles RDS Proxy rows in an expanded VPC', () => {
    expect(DETAIL_TYPES).toContain('rds_proxy');
    const t = build([
      vpc('self', 'vpc-aaaaaaaa', 'hub'),
      row('subnet', 'self', R, 'subnet-a', { vpc_id: 'vpc-aaaaaaaa', availability_zone: `${R}a` }),
      row('rds_proxy', 'self', R, 'orders-proxy', { vpc_id: 'vpc-aaaaaaaa', vpc_subnet_ids: ['subnet-a'], engine_family: 'POSTGRESQL', status: 'available' }),
    ], { accounts: '__all__', vpcs: [`${A}/${R}/vpc-aaaaaaaa`] });
    expect(t.nodes.find((n) => n.resourceId === 'orders-proxy')).toMatchObject({ kind: 'rds_proxy', sub: 'POSTGRESQL', state: 'available' });
  });

  it('leaves inInventory unknown when the fleet read was cut', () => {
    const rows = [vpc('self', 'vpc-aaaaaaaa', 'hub'), att(B, 'tgw-attach-0000000000000000b', 'tgw-0123456789abcdef0', A, 'vpc-bbbbbbbb', B)];
    const cut = buildNetworkTopology(rows, { hostAccountId: A, aliases: {}, selection: { accounts: '__all__', vpcs: [] }, truncated: true, fleetTruncated: true });
    const stub = cut.nodes.find((n) => n.resourceId === 'vpc-bbbbbbbb')!;
    expect(stub).not.toHaveProperty('inInventory');
    // A complete read may still say the row is absent.
    expect(build(rows).nodes.find((n) => n.resourceId === 'vpc-bbbbbbbb')).toMatchObject({ inInventory: false });
  });

  it('bounds external stubs per TGW in detail mode and counts the rest', () => {
    const rows: NetRow[] = [vpc('self', 'vpc-aaaaaaaa', 'hub'), att('self', 'tgw-attach-hub', 'tgw-0123456789abcdef0', A, 'vpc-aaaaaaaa', A)];
    for (let i = 0; i < 300; i++) {
      const v = `vpc-${(0x10000000 + i).toString(16)}`;
      rows.push(row('vpc', C, R, v, { owner_id: C }), att(C, `tgw-attach-${i}`, 'tgw-0123456789abcdef0', A, v, C));
    }
    const t = build(rows, { accounts: [A], vpcs: [`${A}/${R}/vpc-aaaaaaaa`] });
    expect(t.nodes.filter((n) => n.kind === 'external')).toHaveLength(MAX_STUBS_PER_TGW);
    expect(t.omitted.stubsCapped).toBe(300 - MAX_STUBS_PER_TGW);
  });

  describe('non-VPC TGW attachments', () => {
    const base = [
      vpc('self', 'vpc-aaaaaaaa', 'hub'),
      row('transit_gateway', 'self', R, 'tgw-0123456789abcdef0', { owner_id: A, state: 'available' }),
      att('self', 'tgw-attach-0000000000000000a', 'tgw-0123456789abcdef0', A, 'vpc-aaaaaaaa', A),
    ];
    const other = (acct: string, id: string, tgw: string, tgwOwner: string, type: string, resId: string, resOwner: string, state = 'available') =>
      row('transit_gateway_attachment', acct, R, id, { transit_gateway_id: tgw, transit_gateway_owner_id: tgwOwner,
        attached_resource_type: type, attached_resource_id: resId, resource_owner_id: resOwner, state });

    it('draws an unresolved peering and a VPN as typed external stubs', () => {
      const t = build([...base,
        other('self', 'tgw-attach-0000000000000000p', 'tgw-0123456789abcdef0', A, 'peering', 'tgw-0fedcba9876543210', C),
        other('self', 'tgw-attach-0000000000000000v', 'tgw-0123456789abcdef0', A, 'vpn', 'vpn-0123456789abcdef0', A)]);
      const tgw = `tgw:${A}/${R}/tgw-0123456789abcdef0`;
      expect(t.nodes.find((n) => n.id === `external:tgw:${C}/tgw-0fedcba9876543210`)).toMatchObject({ attachmentType: 'peering', outOfScope: true });
      expect(t.nodes.find((n) => n.id === 'external:attachment:tgw-attach-0000000000000000v')).toMatchObject({ attachmentType: 'vpn', outOfScope: true });
      expect(t.edges.filter((e) => e.source === tgw && e.kind === 'tgw').map((e) => e.recordId).sort())
        .toEqual(['tgw-attach-0000000000000000p', 'tgw-attach-0000000000000000v']);
    });

    it('draws a peering between two collected TGWs once, as TGW to TGW', () => {
      const t = build([...base,
        row('transit_gateway', B, R, 'tgw-0bbbbbbbbbbbbbbbb', { owner_id: B, state: 'available' }),
        vpc(B, 'vpc-bbbbbbbb', 'spoke'),
        other('self', 'tgw-attach-0000000000000000p', 'tgw-0123456789abcdef0', A, 'peering', 'tgw-0bbbbbbbbbbbbbbbb', B),
        other(B, 'tgw-attach-0000000000000000p', 'tgw-0bbbbbbbbbbbbbbbb', B, 'peering', 'tgw-0123456789abcdef0', A)]);
      const peering = t.edges.filter((e) => e.recordId === 'tgw-attach-0000000000000000p');
      expect(peering).toHaveLength(1);
      expect([peering[0].source, peering[0].target].sort())
        .toEqual([`tgw:${A}/${R}/tgw-0123456789abcdef0`, `tgw:${B}/${R}/tgw-0bbbbbbbbbbbbbbbb`]);
      expect(t.nodes.some((n) => n.kind === 'external')).toBe(false);
    });

    it('merges both sides of a peering when only one peer TGW row was synced', () => {
      // B collected the attachment but its own TGW row is missing (e.g. that sweep failed).
      const t = build([...base,
        other('self', 'tgw-attach-0000000000000000p', 'tgw-0123456789abcdef0', A, 'peering', 'tgw-0bbbbbbbbbbbbbbbb', B),
        other(B, 'tgw-attach-0000000000000000p', 'tgw-0bbbbbbbbbbbbbbbb', B, 'peering', 'tgw-0123456789abcdef0', A)]);
      expect(t.omitted.conflicting).toBe(0);
      const peering = t.edges.filter((e) => e.recordId === 'tgw-attach-0000000000000000p');
      expect(peering).toHaveLength(1);
      expect([peering[0].source, peering[0].target]).toContain(`tgw:${A}/${R}/tgw-0123456789abcdef0`);
    });

    it('withholds a peering record whose two copies name different TGW pairs', () => {
      const t = build([...base,
        other('self', 'tgw-attach-0000000000000000p', 'tgw-0123456789abcdef0', A, 'peering', 'tgw-0bbbbbbbbbbbbbbbb', B),
        other(B, 'tgw-attach-0000000000000000p', 'tgw-0bbbbbbbbbbbbbbbb', B, 'peering', 'tgw-0cccccccccccccccc', C)]);
      expect(t.edges.some((e) => e.recordId === 'tgw-attach-0000000000000000p')).toBe(false);
      expect(t.omitted.conflicting).toBe(1);
    });

    it('counts a deleted non-VPC attachment as inactive instead of drawing it', () => {
      const t = build([...base, other('self', 'tgw-attach-0000000000000000v', 'tgw-0123456789abcdef0', A, 'vpn', 'vpn-0123456789abcdef0', A, 'deleted')]);
      expect(t.edges.some((e) => e.recordId === 'tgw-attach-0000000000000000v')).toBe(false);
      expect(t.omitted.inactive).toBe(1);
    });
  });

  describe('collection state', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    const opts = (ledger?: { type: string; status: string; lastSuccessAt: string | null }[], vpcs: string[] = []) =>
      ({ hostAccountId: A, aliases: {}, selection: { accounts: '__all__' as const, vpcs }, ledger, now, staleAfterMs: 30 * 60_000 });

    it('reports every fleet type, with a missing ledger row as missing and an old success as stale', () => {
      const t = buildNetworkTopology(fleet, opts([
        { type: 'vpc', status: 'succeeded', lastSuccessAt: '2026-12-15T11:50:00Z' },
        { type: 'transit_gateway', status: 'succeeded', lastSuccessAt: '2026-12-15T10:00:00Z' },
        { type: 'transit_gateway_attachment', status: 'partial', lastSuccessAt: '2026-12-15T11:55:00Z' },
      ]));
      expect(t.collection).toEqual([
        { type: 'vpc', status: 'succeeded', lastSuccessAt: '2026-12-15T11:50:00.000Z', stale: false },
        { type: 'transit_gateway', status: 'succeeded', lastSuccessAt: '2026-12-15T10:00:00.000Z', stale: true },
        { type: 'transit_gateway_attachment', status: 'partial', lastSuccessAt: '2026-12-15T11:55:00.000Z', stale: false },
        { type: 'vpc_peering_connection', status: 'missing', lastSuccessAt: null, stale: true },
      ]);
    });

    it('adds the detail types when a VPC is expanded, and says unknown without a ledger read', () => {
      const t = buildNetworkTopology(fleet, opts(undefined, [`${A}/${R}/vpc-aaaaaaaa`]));
      expect(t.collection.map((c) => c.type)).toContain('rds_proxy');
      expect(t.collection).toHaveLength(4 + DETAIL_TYPES.length);
      expect(t.collection.every((c) => c.status === 'unknown' && c.stale)).toBe(true);
    });

    it('treats a future success time as stale', () => {
      const t = buildNetworkTopology(fleet, opts([{ type: 'vpc', status: 'succeeded', lastSuccessAt: '2026-12-16T00:00:00Z' }]));
      expect(t.collection[0]).toMatchObject({ type: 'vpc', stale: true });
    });
  });

  it('returns truncated detail scopes only in detail mode', () => {
    const scopes = [{ vpcId: 'vpc-aaaaaaaa', type: 'ec2' }];
    const sel = (vpcs: string[]) => ({ hostAccountId: A, aliases: {}, selection: { accounts: '__all__' as const, vpcs }, truncated: true, truncatedScopes: scopes });
    expect(buildNetworkTopology(fleet, sel([`${A}/${R}/vpc-aaaaaaaa`])).truncatedScopes).toEqual(scopes);
    expect(buildNetworkTopology(fleet, sel([])).truncatedScopes).toEqual([]);
  });
});
