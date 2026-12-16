// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace() {}, push() {} }), useSearchParams: () => nav.params }));
vi.mock('@/components/shell/LanguageProvider', () => ({ useI18n: () => ({ lang: 'ko', tt: (s: string) => s }) }));
vi.mock('@/components/topology/NetworkDiagram', () => ({ default: () => null }));
import NetworkTopologyPage from './page';
import type { NetworkTopology } from '@/lib/network-topology-types';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); nav.params = new URLSearchParams(); });

const topology = (extra: Partial<NetworkTopology>): NetworkTopology => ({
  level: 'detail', nodes: [], edges: [], truncated: true, capturedAt: null,
  omitted: { inactive: 0, conflicting: 0, resourcesCapped: 0, stubsCapped: 3 },
  truncatedScopes: [{ vpcId: 'vpc-aaaaaaaa', type: 'alb' }],
  collection: [
    { type: 'vpc', status: 'succeeded', lastSuccessAt: '2026-12-15T11:50:00.000Z', stale: false },
    { type: 'subnet', status: 'failed', lastSuccessAt: null, stale: true },
    { type: 'route_table', status: 'succeeded', lastSuccessAt: '2026-12-14T00:00:00.000Z', stale: true },
    { type: 'nat_gateway', status: 'missing', lastSuccessAt: null, stale: true },
    // A sweep in progress after a recent success still shows that success's rows.
    { type: 'ec2', status: 'running', lastSuccessAt: '2026-12-15T11:55:00.000Z', stale: false },
    { type: 'alb', status: 'running', lastSuccessAt: null, stale: true },
  ],
  ...extra,
});

const mount = async (body: unknown) => {
  nav.params = new URLSearchParams('vpcs=111111111111/ap-northeast-2/vpc-aaaaaaaa');
  vi.stubGlobal('fetch', async (url: string) => Response.json(String(url).startsWith('/api/accounts') ? { accounts: [] } : body));
  await act(async () => { render(<NetworkTopologyPage />); });
};

it('names the collection gaps, the cut detail scopes and the capped stubs', async () => {
  await mount(topology({}));
  expect(screen.getByText(/수집이 완료되지 않았거나 오래된 인벤토리 유형/).textContent)
    .toContain('subnet (failed), route_table (stale), nat_gateway (missing), alb (stale)');
  expect(screen.getByText(/수집이 완료되지 않았거나 오래된 인벤토리 유형/).textContent).not.toMatch(/\bvpc \(|ec2 \(/);
  expect(screen.getByText(/읽기 한도로 일부만 불러온 VPC·유형/).textContent).toContain('vpc-aaaaaaaa alb');
  expect(screen.getByText(/표시 한도로 생략한 외부 연결/).textContent).toContain('3');
});

it('shows no gap notices when every source succeeded recently', async () => {
  await mount(topology({ truncated: false, truncatedScopes: [], omitted: { inactive: 0, conflicting: 0, resourcesCapped: 0, stubsCapped: 0 },
    collection: [{ type: 'vpc', status: 'succeeded', lastSuccessAt: '2026-12-15T11:50:00.000Z', stale: false }] }));
  expect(screen.queryByText(/수집이 완료되지 않았거나 오래된 인벤토리 유형/)).toBeNull();
  expect(screen.queryByText(/읽기 한도로 일부만 불러온 VPC·유형/)).toBeNull();
  expect(screen.queryByText(/표시 한도로 생략한 외부 연결/)).toBeNull();
});
