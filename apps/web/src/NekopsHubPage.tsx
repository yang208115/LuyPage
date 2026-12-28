import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  CalendarPlus,
  Globe,
  PlugZap,
  RefreshCw,
  Server,
  Stethoscope,
  Terminal,
} from 'lucide-react';
import type {
  NekopsAssetSnapshot,
  NekopsMonitorSnapshot,
  NekopsNodeSnapshot,
  NekopsSnapshot,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { computeSnapshotStaleNotice, useIntegrationsOverview } from './data';
import { directUpstreamRequest, useDirectUpstreamAction } from './lib/direct-upstream';
import { useSession } from './session';
import { ErrorNotice, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

export type NekopsHubTab = 'nodes' | 'monitors' | 'assets';

export function NekopsHubPage({
  initialTab = 'nodes',
  onOpenSettings,
  onOpenCommandPalette,
  onNotify,
}: {
  initialTab?: NekopsHubTab;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  onNotify: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const syncCmd = useCommand(send);
  const directCmd = useDirectUpstreamAction();
  const overview = useIntegrationsOverview();
  const nekopsConnection = overview.data?.connections.find(c => c.provider === 'nekops');
  const serverSnapshot = overview.data?.nekops ?? null;
  const [directSnapshot, setDirectSnapshot] = useState<NekopsSnapshot | null>(null);
  const [directLoading, setDirectLoading] = useState(false);

  const snapshot = serverSnapshot ?? directSnapshot;
  const directBaseUrl = safeWebsite(
    nekopsConnection?.browserUrl || serverSnapshot?.browserUrl || '',
  )?.replace(/\/+$/, '');

  const [tab, setTab] = useState<NekopsHubTab>(initialTab);
  const [inspectNode, setInspectNode] = useState<{ id: number; name: string } | null>(null);
  const [manualNodeId, setManualNodeId] = useState('');
  const [inspectKind, setInspectKind] = useState<'summary' | 'processes' | 'docker' | 'systemd'>(
    'summary',
  );
  const [inspectResult, setInspectResult] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (!serverSnapshot && directBaseUrl) {
      void loadDirectNekopsSummaryQuietly(directBaseUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverSnapshot, directBaseUrl]);

  async function loadDirectNekopsSummaryQuietly(baseUrl: string) {
    if (directLoading) return;
    setDirectLoading(true);
    try {
      const [ovRes, nodesRes, monRes, assetsRes] = await Promise.all([
        directUpstreamRequest<NekopsSnapshot['overview']>(baseUrl, '/api/v1/overview', {
          method: 'GET',
        }).catch(() => null),
        directUpstreamRequest<{ items?: Record<string, unknown>[] }>(baseUrl, '/api/v1/nodes', {
          method: 'GET',
        }).catch(() => null),
        directUpstreamRequest<{ items?: NekopsMonitorSnapshot[] }>(baseUrl, '/api/v1/monitors', {
          method: 'GET',
        }).catch(() => null),
        directUpstreamRequest<{
          items?: NekopsAssetSnapshot[];
          summary?: NekopsSnapshot['costSummary'];
        }>(baseUrl, '/api/v1/assets', { method: 'GET' }).catch(() => null),
      ]);

      if (!ovRes) return;
      const nodes: NekopsNodeSnapshot[] = Array.isArray(nodesRes?.items)
        ? nodesRes.items.map(n => {
            const m = (n.latestMetrics ?? null) as {
              cpuPercent?: number;
              memUsedBytes?: number;
              memTotalBytes?: number;
              diskUsedBytes?: number;
              diskTotalBytes?: number;
              netInBytesPerSec?: number;
              netOutBytesPerSec?: number;
              uptimeSec?: number;
            } | null;
            const caps = (n.capabilities ?? null) as { inspect?: boolean; shell?: boolean } | null;
            return {
              id: Number(n.id),
              nodeKey: String(n.nodeKey ?? ''),
              name: String(n.name ?? n.nodeKey ?? ''),
              status: (n.status as NekopsNodeSnapshot['status']) ?? 'offline',
              region: (n.region as string | null) ?? null,
              wsConnected: Boolean(n.wsConnected),
              canInspect: Boolean(caps?.inspect && n.wsConnected),
              canShell: Boolean(caps?.shell && n.wsConnected),
              lastSeenAt: (n.lastSeenAt as number | null) ?? null,
              cpuPercent: m?.cpuPercent !== undefined ? Math.round(m.cpuPercent * 10) / 10 : null,
              memUsedBytes: m?.memUsedBytes ?? null,
              memTotalBytes: m?.memTotalBytes ?? null,
              memPercent:
                m?.memUsedBytes !== undefined && m?.memTotalBytes
                  ? Math.round((m.memUsedBytes / m.memTotalBytes) * 1000) / 10
                  : null,
              diskUsedBytes: m?.diskUsedBytes ?? null,
              diskTotalBytes: m?.diskTotalBytes ?? null,
              diskPercent:
                m?.diskUsedBytes !== undefined && m?.diskTotalBytes
                  ? Math.round((m.diskUsedBytes / m.diskTotalBytes) * 1000) / 10
                  : null,
              netInBytesPerSec: m?.netInBytesPerSec ?? null,
              netOutBytesPerSec: m?.netOutBytesPerSec ?? null,
              uptimeSec: m?.uptimeSec ?? null,
            };
          })
        : [];
      const monitors = Array.isArray(monRes?.items) ? monRes.items : [];
      const assets = Array.isArray(assetsRes?.items) ? assetsRes.items : [];
      setDirectSnapshot({
        connectionId: nekopsConnection?.id ?? 'conn-nekops',
        connectionName: nekopsConnection?.name ?? 'NekOps',
        browserUrl: baseUrl,
        fetchedAt: new Date().toISOString(),
        overview: ovRes,
        nodes,
        monitors,
        assets,
        costSummary: assetsRes?.summary ?? {
          estimatedMonthlyCny: ovRes.assets?.estimatedMonthlyCny ?? 0,
          monthlyTotalByCurrency: {},
          expiringSoonCount: ovRes.assets?.expiringSoon ?? 0,
        },
      });
    } finally {
      setDirectLoading(false);
    }
  }

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleRefresh() {
    if (syncCmd.pending || directLoading) return;
    await syncCmd
      .execute('/api/integrations/connections/nekops/sync', 'POST', {})
      .catch(() => undefined);
    if (directBaseUrl) {
      await loadDirectNekopsSummaryQuietly(directBaseUrl);
    }
    invalidateAll();
    onNotify('已同步 NekOps 最新节点与台账状态');
  }

  async function handleRunInspect(target: { id: number; name: string }, kind = inspectKind) {
    if (!directBaseUrl || directCmd.pending) return;
    setInspectNode(target);
    setInspectKind(kind);
    const res = await directCmd.execute<Record<string, unknown>>(
      directBaseUrl,
      `/api/v1/ops/nodes/${target.id}/inspect`,
      {
        method: 'POST',
        body: { kind, lines: 80 },
      },
    );
    setInspectResult(res);
  }

  async function handleQuickRenew(asset: NekopsAssetSnapshot, months: number) {
    if (!directBaseUrl || directCmd.pending) return;
    const baseMs = Math.max(Date.now(), asset.expiresAt);
    const baseDate = new Date(baseMs);
    baseDate.setMonth(baseDate.getMonth() + months);
    await directCmd.execute(directBaseUrl, `/api/v1/assets/${asset.id}`, {
      method: 'PATCH',
      body: { expiresAt: baseDate.getTime() },
    });
    await syncCmd
      .execute('/api/integrations/connections/nekops/sync', 'POST', {})
      .catch(() => undefined);
    if (directBaseUrl) {
      await loadDirectNekopsSummaryQuietly(directBaseUrl);
    }
    invalidateAll();
    onNotify(`已通过浏览器直连将「${asset.name}」到期时间顺延 ${months === 12 ? '1 年' : `${months} 个月`}`);
  }

  if (!snapshot && !nekopsConnection) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-12">
        <Card className="glass-surface flex flex-col items-center gap-4 p-10 text-center">
          <PlugZap className="size-10 text-sky-500" />
          <div>
            <h1 className="text-lg font-bold">尚未连接 NekOps 运维平台</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              配置 NekOps 地址与专用只读 workload 凭据后，即可在此查看全部 VPS 负载、触发 Agent 实时巡检并统一管理域名/服务器续费台账。
            </p>
          </div>
          <Button onClick={onOpenSettings}>打开连接器设置</Button>
        </Card>
      </div>
    );
  }

  const staleNotice = computeSnapshotStaleNotice(
    serverSnapshot?.fetchedAt,
    nekopsConnection,
    serverSnapshot,
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              NekOps 运维与资产操作台
            </h1>
            {snapshot ? (
              <>
                <Badge variant="secondary" className="tabular-nums">
                  {snapshot.overview.nodes.online}/{snapshot.overview.nodes.total} 节点在线
                </Badge>
                <Badge variant="outline" className="tabular-nums">
                  月均支出 ≈ ¥{Math.round(snapshot.costSummary.estimatedMonthlyCny)}
                </Badge>
              </>
            ) : (
              <Badge variant="outline">浏览器 mTLS 直连待命模式</Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {snapshot
              ? `站点监控 ${snapshot.overview.monitors.up}/${snapshot.overview.monitors.total} 正常 · 即将到期资产 ${snapshot.costSummary.expiringSoonCount} 项`
              : '服务端只读摘要尚未就绪，您可直接使用下方浏览器管理员 mTLS 直连巡检节点或点击同步加载'}
            {staleNotice ? ` · ${staleNotice}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenCommandPalette}>
            全局命令
            <Kbd>⌘K</Kbd>
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncCmd.pending || directLoading}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw className={syncCmd.pending || directLoading ? 'size-3.5 spin' : 'size-3.5'} />
            同步
          </Button>
          {directBaseUrl ? (
            <a
              href={directBaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/80 px-3 text-xs font-medium text-foreground transition-colors hover:bg-popover"
            >
              NekOps 原生控制台
              <ArrowUpRight className="size-3.5" />
            </a>
          ) : null}
        </div>
      </header>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="NekOps 功能标签">
        {(
          [
            { id: 'nodes', label: `服务器节点 (${snapshot?.nodes.length ?? 0})` },
            { id: 'monitors', label: `站点与 SSL 监控 (${snapshot?.monitors.length ?? 0})` },
            { id: 'assets', label: `资产与续费台账 (${snapshot?.assets.length ?? 0})` },
          ] as const
        ).map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => {
              directCmd.clearError();
              setTab(item.id);
            }}
            className={cn(
              'rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
              tab === item.id
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-popover/70 text-muted-foreground hover:bg-popover hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <ErrorNotice error={syncCmd.error ?? directCmd.error} />

      {tab === 'nodes' && (
        <div className="flex flex-col gap-4">
          {(!snapshot || snapshot.nodes.length === 0) && directBaseUrl && (
            <Card className="glass-surface flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
              <div>
                <strong className="font-semibold text-foreground">浏览器原生 mTLS 直连节点巡检</strong>
                <p className="mt-0.5 text-muted-foreground">
                  即使服务端专用只读 workload 尚未在 NekOps 授权只读摘要，也可直接输入节点数字 ID 由当前浏览器携带管理员证书直连巡检。
                </p>
              </div>
              <form
                onSubmit={e => {
                  e.preventDefault();
                  const parsedId = Number(manualNodeId);
                  if (Number.isInteger(parsedId) && parsedId > 0) {
                    void handleRunInspect({ id: parsedId, name: `Node #${parsedId}` });
                  }
                }}
                className="flex items-center gap-2"
              >
                <Input
                  type="number"
                  min={1}
                  value={manualNodeId}
                  onChange={e => setManualNodeId(e.target.value)}
                  placeholder="节点 ID（如 1）"
                  className="w-36"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!manualNodeId.trim() || directCmd.pending}
                >
                  <Stethoscope className="size-3.5" />
                  直连巡检
                </Button>
              </form>
            </Card>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            {(snapshot?.nodes ?? []).map(node => (
              <Card key={node.id} className="glass-surface flex flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Server className="size-4 text-sky-500" />
                      <strong className="text-sm font-semibold">{node.name}</strong>
                      <Badge
                        variant={node.status === 'online' ? 'secondary' : 'destructive'}
                        className="text-[10px]"
                      >
                        {node.status}
                      </Badge>
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {node.nodeKey}
                      {node.region ? ` · ${node.region}` : ''}
                      {node.wsConnected ? ' · Agent 在线' : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!directBaseUrl || !node.canInspect || directCmd.pending}
                      title={node.canInspect ? '浏览器直连向节点 Agent 请求实时诊断快照' : '该节点未连接 Agent Inspect'}
                      onClick={() => void handleRunInspect({ id: node.id, name: node.name })}
                    >
                      <Stethoscope className="size-3.5" />
                      巡检
                    </Button>
                    {directBaseUrl ? (
                      <a
                        href={`${directBaseUrl}/nodes`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/70 px-2.5 text-xs hover:bg-popover"
                      >
                        <Terminal className="size-3.5" />
                        终端
                      </a>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-xl bg-background/45 p-2.5 text-xs tabular-nums">
                  <div>
                    <span className="text-muted-foreground">CPU：</span>
                    <strong>{node.cpuPercent !== null ? `${node.cpuPercent}%` : '—'}</strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground">内存：</span>
                    <strong>{node.memPercent !== null ? `${node.memPercent}%` : '—'}</strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground">磁盘：</span>
                    <strong>{node.diskPercent !== null ? `${node.diskPercent}%` : '—'}</strong>
                  </div>
                </div>
              </Card>
            ))}
          </div>

          {inspectNode && (
            <Card className="glass-surface flex flex-col gap-3 border-primary/35 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="size-4 text-primary" />
                  <strong className="text-sm font-semibold">
                    实时巡检快照：{inspectNode.name}
                  </strong>
                </div>
                <div className="flex items-center gap-2">
                  <NativeSelect
                    value={inspectKind}
                    onChange={e => {
                      const nextKind = e.target.value as typeof inspectKind;
                      void handleRunInspect(inspectNode, nextKind);
                    }}
                  >
                    <option value="summary">系统概览 (summary)</option>
                    <option value="processes">高占用进程 (processes)</option>
                    <option value="docker">Docker 容器 (docker)</option>
                    <option value="systemd">Systemd 服务 (systemd)</option>
                  </NativeSelect>
                  <Button size="sm" variant="ghost" onClick={() => setInspectNode(null)}>
                    关闭
                  </Button>
                </div>
              </div>
              <pre className="max-h-80 overflow-auto rounded-xl bg-background/80 p-3 font-mono text-[11px] leading-relaxed">
                {directCmd.pending
                  ? '正在通过浏览器直连向节点 Agent 请求实时巡检数据…'
                  : JSON.stringify(inspectResult, null, 2)}
              </pre>
            </Card>
          )}
        </div>
      )}

      {tab === 'monitors' && (
        <Card className="glass-surface p-4">
          <div className="flex flex-col gap-2">
            {(snapshot?.monitors ?? []).map(mon => (
              <div
                key={mon.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Globe className="size-3.5 text-sky-500" />
                    <strong className="font-semibold">{mon.name}</strong>
                    <Badge
                      variant={mon.status === 'up' ? 'secondary' : 'destructive'}
                      className="text-[10px]"
                    >
                      {mon.status.toUpperCase()}
                    </Badge>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{mon.url}</div>
                </div>
                <div className="flex items-center gap-2 tabular-nums">
                  {mon.lastLatencyMs !== null && (
                    <span className="text-muted-foreground">{mon.lastLatencyMs} ms</span>
                  )}
                  {mon.tlsDaysRemaining !== null && (
                    <Badge
                      variant={mon.tlsDaysRemaining <= 14 ? 'destructive' : 'outline'}
                      className="text-[10px]"
                    >
                      TLS 剩 {mon.tlsDaysRemaining} 天
                    </Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === 'assets' && (
        <Card className="glass-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">云服务、域名与订阅续费台账</h3>
            <span className="text-xs text-muted-foreground">
              数据与 NekOps 资产库实时双向同步，点击快捷续期后告警自动归档
            </span>
          </div>
          <div className="flex flex-col gap-2">
            {(snapshot?.assets ?? []).map(asset => (
              <div
                key={asset.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="font-semibold text-foreground">{asset.name}</strong>
                    <Badge variant="outline" className="text-[10px]">
                      {asset.assetType}
                    </Badge>
                    {asset.costAmount !== null && (
                      <span className="text-muted-foreground tabular-nums">
                        {asset.costAmount} {asset.currency} / {asset.billingCycle}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {asset.provider} · {asset.identifier} · 到期日{' '}
                    {new Date(asset.expiresAt).toISOString().slice(0, 10)}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <Badge
                    variant={
                      asset.daysRemaining <= 3
                        ? 'destructive'
                        : asset.daysRemaining <= 15
                          ? 'default'
                          : 'secondary'
                    }
                    className="tabular-nums"
                  >
                    {asset.daysRemaining < 0
                      ? `已过期 ${Math.abs(asset.daysRemaining)} 天`
                      : `剩余 ${asset.daysRemaining} 天`}
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!directBaseUrl || directCmd.pending}
                    onClick={() => void handleQuickRenew(asset, 1)}
                  >
                    <CalendarPlus className="size-3" />
                    +1月
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!directBaseUrl || directCmd.pending}
                    onClick={() => void handleQuickRenew(asset, 12)}
                  >
                    +1年
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
