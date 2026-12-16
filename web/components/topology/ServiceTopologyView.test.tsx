// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ServiceTopologyView from './ServiceTopologyView';

vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/components/shell/LanguageProvider', () => ({ useI18n: () => ({ tt: (s: string) => s }) }));
vi.mock('@/lib/use-theme', () => ({ useTheme: () => 'light' }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const view = (id: string) => Response.json({ snapshotId:id,builtAt:'2026-11-17T00:00:00Z',
  entities:[],relations:[],sources:[],gaps:[],omitted:{entities:0,relations:0},nextCursor:200 });

it('makes no request in an unsupported scope', () => {
  const fetcher=vi.fn(); vi.stubGlobal('fetch',fetcher);
  render(<ServiceTopologyView supported={false}/>);
  expect(screen.getByRole('status').textContent).toContain('현재 범위에서는');
  expect(fetcher).not.toHaveBeenCalled();
});

it('pins a subsequent page and clears the expired pin on refresh', async () => {
  const fetcher=vi.fn().mockResolvedValueOnce(view('generation-A')).mockResolvedValueOnce(new Response(null,{status:410}))
    .mockResolvedValueOnce(view('generation-B'));
  vi.stubGlobal('fetch',fetcher);
  render(<ServiceTopologyView supported/>);
  fireEvent.click(await screen.findByRole('button',{name:'다음'}));
  await screen.findByText('스냅샷이 만료되었습니다. 새로고침하세요.');
  const params=(index:number)=>new URL(fetcher.mock.calls[index][0],'http://local').searchParams;
  expect(params(1).get('snapshot')).toBe('generation-A');
  expect(params(1).get('cursor')).toBe('200');
  fireEvent.click(screen.getByRole('button',{name:'새로고침'}));
  await screen.findByRole('button',{name:'다음'});
  expect(params(2).has('snapshot')).toBe(false);
  expect(params(2).get('cursor')).toBe('0');
});

it('ignores a late response from a lens that has already been left', async () => {
  let resolveFirst!: (r:Response)=>void;
  const fetcher=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{resolveFirst=resolve;}))
    .mockResolvedValueOnce(new Response(null,{status:401}));
  vi.stubGlobal('fetch',fetcher);
  render(<ServiceTopologyView supported/>);
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button',{name:'인프라 배치'}));
  const login=await screen.findByRole('link',{name:'로그인'});
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async()=>resolveFirst(view('old')));
  expect(login.isConnected).toBe(true);
  expect(screen.queryByRole('button',{name:'다음'})).toBeNull();
});

const entity = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id, kind: 'service', label, layers: ['trace'], claim: false, region: null, sourceId: 'tempo:7',
  cluster: null, namespace: null, vpc: null, ownerReason: null, spanCount: 10, knownStatus: 10,
  errors: 0, durationSumMs: null, evidenceRefs: [], ...extra,
});
const baseline = ['kubernetes:live_ownership_unavailable', 'nfm:not_collected'];
const okTrace = { sourceId: 'trace', status: 'ok', stale: false, retained: false, capped: false, capturedAt: '2026-11-17T00:00:00Z', reasons: [] };
const body = (over: Record<string, unknown>) => ({
  contractVersion: 1, status: 'partial', snapshotId: '11111111-1111-4111-8111-111111111111',
  builtAt: '2026-11-17T00:00:00Z', entities: [entity('a', 'orders')], relations: [],
  sources: [okTrace], gaps: baseline, omitted: { entities: 0, relations: 0 }, nextCursor: null, ...over,
});
const serve = (...bodies: unknown[]) => {
  const fetcher = vi.fn();
  for (const b of bodies) fetcher.mockResolvedValueOnce(Response.json(b));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
};
const visible = () => Array.from(document.body.querySelectorAll('p'))
  .filter((p) => !p.closest('details')).map((p) => p.textContent ?? '');

it('reads the standing baseline gaps as a healthy publication, not as degraded coverage', async () => {
  serve(body({}));
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  expect(visible().join('|')).toContain('기본 수집 한계만 있습니다');
  expect(screen.queryByRole('region', { name: '수집 범위' })).toBeNull();
});

it('shows publication-time truncation outside the collapsed source list', async () => {
  serve(body({ gaps: [...baseline, 'projection_limit:entities_omitted=5000', 'projection_limit:relations_omitted=9000'] }));
  render(<ServiceTopologyView supported/>);
  const banner = await screen.findByRole('region', { name: '수집 범위' });
  expect(banner.textContent).toContain('발행 한도로 생략됨: 5000 노드 · 9000 관계');
  expect(screen.queryByText(/화면 한도:/)).toBeNull();
});

it('names a retained, stale or capped source and marks the elements it alone vouches for', async () => {
  serve(
    body({ gaps: [...baseline, 'trace:capped'], sources: [{ ...okTrace, status: 'partial', stale: true, retained: true,
      capped: true, capturedAt: '2026-10-01T00:00:00Z', reasons: ['unverified_publication'] }] }),
    body({ gaps: [...baseline, 'trace:capped'], sources: [{ ...okTrace, stale: true }] }),
  );
  render(<ServiceTopologyView supported/>);
  const banner = await screen.findByRole('region', { name: '수집 범위' });
  expect(banner.textContent).toContain('최신이 아닌 소스: trace · partial · 오래됨 · 이전 결과 · 상한 도달');
  expect(banner.textContent).toContain('추가 수집 공백: trace:capped');
  expect(visible().join('|')).not.toContain('기본 수집 한계만 있습니다');
  fireEvent.change(screen.getByRole('combobox', { name: '서비스 선택' }), { target: { value: 'a' } });
  const detail = await screen.findByText('orders', { selector: 'section strong' });
  expect(detail.parentElement?.textContent).toContain('최신 아님');
});

it('opens a single search match in focus so its relations are returned', async () => {
  const fetcher = serve(
    body({}),
    body({ entities: [entity('a', 'orders')] }),
    body({ entities: [entity('a', 'orders'), entity('b', 'payments')], relations: [
      { id: 'r', source: 'a', target: 'b', kind: 'calls', layer: 'trace', confidence: 'observed', evidenceRefs: [] }] }),
  );
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  fireEvent.change(screen.getByRole('textbox', { name: '서비스 검색' }), { target: { value: 'orders' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await screen.findByText('검색과 일치하는 노드가 하나뿐이라 그 노드와 연결 관계를 표시합니다.');
  const params = (i: number) => new URL(fetcher.mock.calls[i][0], 'http://local').searchParams;
  expect(params(1).get('q')).toBe('orders');
  expect(params(2).get('focus')).toBe('a');
  expect(params(2).get('q')).toBe('');
  expect(params(2).get('snapshot')).toBe('11111111-1111-4111-8111-111111111111');
  expect(screen.getByText(/orders →/).textContent).toContain('payments · calls');
});

it('tells a search with several matches that relations are not part of the result', async () => {
  serve(body({}), body({ entities: [entity('a', 'orders'), entity('b', 'orders-worker')] }));
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  fireEvent.change(screen.getByRole('textbox', { name: '서비스 검색' }), { target: { value: 'orders' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await screen.findByText(/검색 결과는 일치하는 노드만 표시하며/);
});

it('distinguishes same-named services by scope and discloses a truncated service list', async () => {
  const entities = [
    entity('a', 'orders', { cluster: 'arn:aws:eks:us-east-1:111111111111:cluster/blue', namespace: 'shop' }),
    entity('b', 'orders', { cluster: 'arn:aws:eks:us-east-1:111111111111:cluster/green', namespace: 'shop' }),
    entity('c', 'orders'),
    ...Array.from({ length: 57 }, (_, i) => entity('s' + String(i).padStart(2, '0'), 'svc-' + i)),
  ];
  serve(body({ entities }));
  render(<ServiceTopologyView supported/>);
  const select = await screen.findByRole('combobox', { name: '서비스 선택' });
  const options = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
  expect(options.filter((t) => t?.startsWith('orders'))).toEqual([
    'orders · blue/shop · tempo:7', 'orders · green/shop · tempo:7', 'orders · 범위 미확인 · tempo:7']);
  expect(options).toHaveLength(51);
  expect(screen.getByText(/서비스 선택 목록은 일부만 표시합니다:/).textContent).toContain('50 / 60');
});

it('keeps a merged resource current when its inventory type differs from the stale layer kind', async () => {
  const tg = entity('t', 'web-tg', { kind: 'tg', layers: ['flow', 'inventory'], region: 'us-east-1',
    evidenceRefs: [JSON.stringify(['flow', 'tg:web']), JSON.stringify(['inventory', JSON.stringify(['target_group', 'us-east-1', 'web'])])] });
  const lone = entity('f', 'web-alb', { kind: 'alb', layers: ['flow'], region: 'us-east-1', evidenceRefs: [JSON.stringify(['flow', 'alb:web'])] });
  const sources = [{ ...okTrace, sourceId: 'flow', stale: true }, { ...okTrace, sourceId: 'inventory:target_group' }];
  serve(body({ entities: [tg, lone], sources }), body({ entities: [tg, lone], sources }), body({ entities: [tg, lone], sources }));
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  const open = async (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: label + ' · ' + (label === 'web-tg' ? 'tg' : 'alb') }));
    return (await screen.findByText(label, { selector: 'section strong' })).parentElement?.textContent ?? '';
  };
  expect(await open('web-tg')).not.toContain('최신 아님');
  expect(await open('web-alb')).toContain('최신 아님');
});

it('does not claim a single match when the search page is bounded', async () => {
  const fetcher = serve(body({}), body({ entities: [entity('a', 'orders')], nextCursor: 200 }));
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  fireEvent.change(screen.getByRole('textbox', { name: '서비스 검색' }), { target: { value: 'orders' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  await screen.findByText(/검색 결과는 일치하는 노드만 표시하며/);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('검색과 일치하는 노드가 하나뿐이라 그 노드와 연결 관계를 표시합니다.')).toBeNull();
});

it('does not claim a single match on the last page of a multi-page search', async () => {
  const fetcher = serve(
    body({}),
    body({ entities: [entity('a', 'orders'), entity('b', 'orders-worker')], nextCursor: 200 }),
    body({ entities: [entity('c', 'orders-cron')], nextCursor: null }),
  );
  render(<ServiceTopologyView supported/>);
  await screen.findByText(/그래프 시점:/);
  fireEvent.change(screen.getByRole('textbox', { name: '서비스 검색' }), { target: { value: 'orders' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  fireEvent.click(await screen.findByRole('button', { name: '다음' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  await screen.findByRole('button', { name: 'orders-cron · service' });
  expect(new URL(fetcher.mock.calls[2][0], 'http://local').searchParams.get('cursor')).toBe('200');
  expect(screen.queryByText('검색과 일치하는 노드가 하나뿐이라 그 노드와 연결 관계를 표시합니다.')).toBeNull();
  expect(screen.getByText(/검색 결과는 일치하는 노드만 표시하며/)).toBeTruthy();
});
