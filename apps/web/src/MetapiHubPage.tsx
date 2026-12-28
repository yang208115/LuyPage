import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bot,
  Flame,
  HeartPulse,
  PlugZap,
  RefreshCw,
  Search,
  Wallet,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { useIntegrationsOverview } from './data';
import { useSession } from './session';
import { ErrorNotice, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

export type MetapiHubTab = 'sites' | 'routes' | 'accounts';

function formatCompact(num: number): string {
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

export function MetapiHubPage({
  initialTab = 'sites',
  onOpenSettings,
  onOpenCommandPalette,
  onNotify,
}: {
  initialTab?: MetapiHubTab;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  onNotify: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const syncCmd = useCommand(send);
  const actionCmd = useCommand(send);
  const overview = useIntegrationsOverview();
  const snapshot = overview.data?.metapi ?? null;

  const [tab, setTab] = useState<MetapiHubTab>(initialTab);
  const [routeFilter, setRouteFilter] = useState('');

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleSync() {
    if (syncCmd.pending) return;
    await syncCmd.execute('/api/integrations/connections/metapi/sync', 'POST', {});
    invalidateAll();
    onNotify('已同步 Metapi 最新网关统计与路由状态');
  }

  async function handleRefreshAllHealth() {
    if (actionCmd.pending) return;
    await actionCmd.execute('/api/integrations/metapi/accounts/refresh-health', 'POST', {});
    invalidateAll();
    onNotify('已触发全部上游账号健康度检测并刷新快照');
  }

  async function handleRefreshBalance(accountId: number, name: string) {
    if (actionCmd.pending) return;
    await actionCmd.execute(`/api/integrations/metapi/accounts/${accountId}/balance`, 'POST', {});
    invalidateAll();
    onNotify(`已刷新账号「${name}」余额`);
  }

  async function handleClearCooldown(routeId: number, modelPattern: string) {
    if (actionCmd.pending) return;
    await actionCmd.execute(
      `/api/integrations/metapi/routes/${routeId}/clear-cooldown`,
      'POST',
      {},
    );
    invalidateAll();
    onNotify(`已解除路由「${modelPattern}」的冷却惩罚`);
  }

  const filteredRoutes = useMemo(() => {
    const routes = snapshot?.routes ?? [];
    const q = routeFilter.trim().toLowerCase();
    if (!q) return routes;
    return routes.filter(r =>
      `${r.modelPattern} ${r.displayName ?? ''} ${r.siteNames.join(' ')}`
        .toLowerCase()
        .includes(q),
    );
  }, [routeFilter, snapshot?.routes]);

  if (!snapshot) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-12">
        <Card className="glass-surface flex flex-col items-center gap-4 p-10 text-center">
          <PlugZap className="size-10 text-violet-500" />
          <div>
            <h1 className="text-lg font-bold">尚未连接 Metapi AI 网关</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              配置 Metapi 地址（如 http://127.0.0.1:4000）与管理员 Bearer Token 后，即可在工作台实时追踪 24h 模型账单、TTFT 延迟、一键解除冷却渠道并刷新上游余额。
            </p>
          </div>
          <Button onClick={onOpenSettings}>打开连接器设置</Button>
        </Card>
      </div>
    );
  }

  const w = snapshot.window24h;
  const maxTimelineReq = Math.max(1, ...snapshot.timeline.map(b => b.requests));
  const safeBrowserUrl = safeWebsite(snapshot.browserUrl);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              Metapi AI 网关与模型路由台
            </h1>
            <Badge variant="secondary" className="tabular-nums">
              24h ${w.costUsd.toFixed(3)}
            </Badge>
            {w.liveQps > 0 && (
              <Badge variant="outline" className="tabular-nums">
                实时 {w.liveQps} QPS
              </Badge>
            )}
            {snapshot.coolingChannelsTotal > 0 && (
              <Badge variant="destructive" className="tabular-nums">
                {snapshot.coolingChannelsTotal} 渠道冷却中
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            最近 24 小时共 {w.requests.toLocaleString()} 次调用 · 消耗 {formatCompact(w.tokens)} Tokens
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
            disabled={actionCmd.pending}
            onClick={() => void handleRefreshAllHealth()}
          >
            <HeartPulse className="size-3.5 text-rose-500" />
            巡检全部账号
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncCmd.pending}
            onClick={() => void handleSync()}
          >
            <RefreshCw className={syncCmd.pending ? 'size-3.5 spin' : 'size-3.5'} />
            同步
          </Button>
          {safeBrowserUrl && (
            <a
              href={safeBrowserUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/80 px-3 text-xs font-medium text-foreground transition-colors hover:bg-popover"
            >
              Metapi 控制台
              <ArrowUpRight className="size-3.5" />
            </a>
          )}
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="glass-surface flex flex-col gap-1 p-4">
          <span className="text-xs text-muted-foreground">24h 账单支出</span>
          <strong className="text-xl font-bold tabular-nums text-foreground">
            ${w.costUsd.toFixed(4)}
          </strong>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            累计 {formatCompact(w.tokens)} Tokens
          </span>
        </Card>
        <Card className="glass-surface flex flex-col gap-1 p-4">
          <span className="text-xs text-muted-foreground">请求与成功率</span>
          <strong className="text-xl font-bold tabular-nums text-foreground">
            {w.successRate !== null ? `${w.successRate.toFixed(1)}%` : '—'}
          </strong>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            成功 {w.success.toLocaleString()} · 失败 {w.failed.toLocaleString()}
          </span>
        </Card>
        <Card className="glass-surface flex flex-col gap-1 p-4">
          <span className="text-xs text-muted-foreground">平均首字延迟 (TTFT)</span>
          <strong className="text-xl font-bold tabular-nums text-foreground">
            {w.avgFirstByteMs !== null ? `${Math.round(w.avgFirstByteMs)} ms` : '—'}
          </strong>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            平均完整耗时 {w.avgLatencyMs !== null ? `${Math.round(w.avgLatencyMs)} ms` : '—'}
          </span>
        </Card>
        <Card className="glass-surface flex flex-col gap-1 p-4">
          <span className="text-xs text-muted-foreground">上游渠道状态</span>
          <strong
            className={cn(
              'text-xl font-bold tabular-nums',
              snapshot.coolingChannelsTotal > 0 ? 'text-amber-500' : 'text-emerald-500',
            )}
          >
            {snapshot.coolingChannelsTotal > 0
              ? `${snapshot.coolingChannelsTotal} 冷却中`
              : '全部就绪'}
          </strong>
          <span className="text-[11px] text-muted-foreground">
            {snapshot.sites.length} 个站点 · {snapshot.routes.length} 条模型路由
          </span>
        </Card>
      </div>

      {snapshot.timeline.length > 0 && (
        <Card className="glass-surface flex flex-col gap-2.5 p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <Activity className="size-3.5 text-violet-500" />
              24 小时请求与异常分布
            </span>
            <span className="text-[11px] text-muted-foreground">
              紫色为正常吞吐，琥珀色代表该时段存在失败请求
            </span>
          </div>
          <div className="flex h-16 items-end gap-1.5 pt-1">
            {snapshot.timeline.map((bucket, idx) => {
              const pct =
                bucket.requests === 0
                  ? 8
                  : Math.max(12, Math.round((bucket.requests / maxTimelineReq) * 100));
              return (
                <div
                  key={`${bucket.from}-${idx}`}
                  title={`${bucket.from}\n请求: ${bucket.requests} (失败 ${bucket.failed})\nTokens: ${formatCompact(bucket.tokens)}`}
                  className={cn(
                    'min-w-0 flex-1 rounded-t-sm transition-all',
                    bucket.requests === 0
                      ? 'bg-muted/60'
                      : bucket.failed > 0
                        ? 'bg-amber-500/85'
                        : 'bg-violet-500/85',
                  )}
                  style={{ height: `${pct}%` }}
                />
              );
            })}
          </div>
        </Card>
      )}

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Metapi 管理标签">
        {(
          [
            { id: 'sites', label: `上游站点健康 (${snapshot.sites.length})` },
            { id: 'routes', label: `模型路由与冷却 (${snapshot.routes.length})` },
            { id: 'accounts', label: `账号与余额 (${snapshot.accounts.length})` },
          ] as const
        ).map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => {
              actionCmd.clearError();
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

      <ErrorNotice error={syncCmd.error ?? actionCmd.error} />

      {tab === 'sites' && (
        <div className="grid gap-3 md:grid-cols-2">
          {snapshot.sites.length === 0 ? (
            <Card className="glass-surface col-span-full p-8 text-center text-xs text-muted-foreground">
              暂无上游站点统计记录。
            </Card>
          ) : (
            snapshot.sites.map(site => (
              <Card key={site.id} className="glass-surface flex flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Bot className="size-4 text-violet-500" />
                      <strong className="text-sm font-semibold">{site.name}</strong>
                      <Badge variant="outline" className="text-[10px]">
                        {site.platform}
                      </Badge>
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      活跃账号 {site.activeAccounts} · 就绪渠道 {site.readyChannels}
                    </div>
                  </div>
                  <Badge
                    variant={site.coolingChannels > 0 ? 'destructive' : 'secondary'}
                    className="text-[10px] tabular-nums"
                  >
                    {site.coolingChannels > 0 ? `${site.coolingChannels} 冷却中` : '健康'}
                  </Badge>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-xl bg-background/45 p-2.5 text-xs tabular-nums">
                  <div>
                    <span className="text-muted-foreground">请求：</span>
                    <strong>{site.requests.toLocaleString()}</strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground">成功率：</span>
                    <strong>
                      {site.successRate !== null ? `${site.successRate.toFixed(1)}%` : '—'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground">消费：</span>
                    <strong>${site.cost.toFixed(3)}</strong>
                  </div>
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === 'routes' && (
        <Card className="glass-surface flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={routeFilter}
                onChange={e => setRouteFilter(e.target.value)}
                placeholder="筛选模型名称或上游站点…"
                className="pl-8 text-xs"
              />
            </div>
            <span className="text-xs text-muted-foreground">
              当上游恢复后，可在此一键清除该模型路由下的渠道冷却状态
            </span>
          </div>

          <div className="flex flex-col gap-2">
            {filteredRoutes.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                没有找到匹配的模型路由。
              </p>
            ) : (
              filteredRoutes.map(route => (
                <div
                  key={route.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-mono font-semibold text-foreground">
                        {route.displayName || route.modelPattern}
                      </strong>
                      <Badge variant="outline" className="text-[10px]">
                        {route.routingStrategy}
                      </Badge>
                      {!route.enabled && (
                        <Badge variant="destructive" className="text-[10px]">
                          已禁用
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      匹配 {route.modelPattern} · 可用渠道 {route.enabledChannelCount}/
                      {route.channelCount} · 站点：{route.siteNames.join(', ') || '自动匹配'}
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionCmd.pending}
                    onClick={() => void handleClearCooldown(route.id, route.modelPattern)}
                  >
                    <Flame className="size-3.5 text-amber-500" />
                    解除冷却
                  </Button>
                </div>
              ))
            )}
          </div>
        </Card>
      )}

      {tab === 'accounts' && (
        <Card className="glass-surface flex flex-col gap-2 p-4">
          {snapshot.accounts.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              暂无已同步的上游账号信息。
            </p>
          ) : (
            snapshot.accounts.map(acc => (
              <div
                key={acc.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <strong className="font-semibold text-foreground">{acc.name}</strong>
                    <Badge variant="outline" className="text-[10px]">
                      {acc.siteName}
                    </Badge>
                    <Badge
                      variant={acc.status === 'active' ? 'secondary' : 'destructive'}
                      className="text-[10px]"
                    >
                      {acc.status}
                    </Badge>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono font-semibold tabular-nums">
                    <Wallet className="size-3.5 text-emerald-500" />
                    {acc.balance !== null ? `$${acc.balance.toFixed(2)}` : '未查询'}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionCmd.pending}
                    onClick={() => void handleRefreshBalance(acc.id, acc.name)}
                  >
                    刷新余额
                  </Button>
                </div>
              </div>
            ))
          )}
        </Card>
      )}
    </div>
  );
}
