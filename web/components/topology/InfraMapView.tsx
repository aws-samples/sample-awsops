'use client';

// 5-column infra map (gap-audit L163): External | VPC | Subnet | Compute | NAT.
// Data = existing /api/inventory/[type] reads only; TGW→VPC edges come from synced attachment rows.
import { useEffect, useMemo, useState } from 'react';
import MapCanvas, { MapLegend } from '@/components/topology/MapCanvas';
import { buildInfraMap, type InvRow } from '@/lib/infra-map';
import { useActiveScope, scopeParams } from '@/lib/account-context';
import { useI18n } from '@/components/shell/LanguageProvider';
import { useTheme } from '@/lib/use-theme';

const TYPES = ['internet_gateway', 'transit_gateway', 'transit_gateway_attachment', 'vpc', 'subnet', 'ec2', 'alb', 'nlb', 'rds', 'nat_gateway'] as const;
type MapType = (typeof TYPES)[number];
const COLUMNS = [{ title: 'External' }, { title: 'VPC' }, { title: 'Subnet' }, { title: 'Compute' }, { title: 'NAT' }];
const LIMIT = 500;

interface InvPage { rows?: InvRow[] }

export default function InfraMapView({ query }: { query: string }) {
  const [scope] = useActiveScope();
  const { tt } = useI18n();
  // Only 'dark' is a dark theme (cobalt/teal are light variants) — same mapping as /topology.
  const theme = useTheme() === 'dark' ? 'dark' as const : 'light' as const;
  const [rows, setRows] = useState<Partial<Record<MapType, InvRow[]>> | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [capped, setCapped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setBusy(true);
    const scopeQ = scopeParams(scope);
    Promise.all(TYPES.map(async (t) => {
      try {
        const r = await fetch(`/api/inventory/${t}?limit=${LIMIT}&${scopeQ}`);
        if (!r.ok) throw new Error(String(r.status));
        const page: InvPage = await r.json();
        return [t, page.rows ?? []] as const;
      } catch {
        return [t, null] as const;
      }
    })).then((results) => {
      if (!live) return;
      const out: Partial<Record<MapType, InvRow[]>> = {};
      const fails: string[] = [];
      const caps: string[] = [];
      for (const [t, r] of results) {
        if (r === null) fails.push(t);
        else {
          out[t] = r;
          // InventoryPage carries no total — a full page means the type may be capped.
          if (r.length === LIMIT) caps.push(t);
        }
      }
      setRows(out);
      setFailed(fails);
      setCapped(caps);
      setBusy(false);
    });
    return () => { live = false; };
  }, [scope]);

  const graph = useMemo(() => rows && buildInfraMap({
    igw: rows.internet_gateway ?? [], tgw: rows.transit_gateway ?? [], vpc: rows.vpc ?? [],
    subnet: rows.subnet ?? [], ec2: rows.ec2 ?? [], alb: rows.alb ?? [], nlb: rows.nlb ?? [],
    rds: rows.rds ?? [], nat: rows.nat_gateway ?? [], tgwAttachment: rows.transit_gateway_attachment ?? [],
  }), [rows]);
  const unresolved = graph?.nodes.filter((n) => n.subnetUnresolved).length ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1 text-[11px] text-ink-500">
        {busy && <span>{tt('불러오는 중…')}</span>}
        {failed.length > 0 && <span className="text-red-600">{tt('조회 실패:')} {failed.join(', ')}</span>}
        {capped.length > 0 && <span className="text-amber-600">{tt('500행 초과로 일부만 표시:')} {capped.join(', ')}</span>}
        {unresolved > 0 && <span className="text-amber-600">{tt('서브넷 행을 불러오지 못해 VPC 아래 표시한 리소스')}: {unresolved}</span>}
        {graph && <span>{tt(`노드 ${graph.nodes.length.toLocaleString()} · 엣지 ${graph.edges.length.toLocaleString()}`)}</span>}
        {graph && <MapLegend graph={graph} theme={theme} />}
        {graph && graph.nodes.length === 0 && !busy && <span>{tt('표시할 네트워크 리소스가 없습니다 (인벤토리 sync 확인).')}</span>}
      </div>
      {graph && graph.nodes.length > 0 && (
        <MapCanvas graph={graph} columns={COLUMNS} query={query} theme={theme} />
      )}
    </div>
  );
}
