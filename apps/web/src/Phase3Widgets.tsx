import { useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Cloud,
  ExternalLink,
  GitPullRequest,
  Globe,
  Network,
  PlugZap,
  Plus,
  Settings2,
  Trash2,
  Webhook,
} from 'lucide-react';
import type {
  CloudflareSnapshot,
  CustomHttpSnapshot,
  CustomServiceLink,
  GithubSnapshot,
  MetapiSnapshot,
  ServiceConnection,
  WorkspaceWidgetConfig,
} from '@luypage/contracts';
import { Modal, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

function formatCompactNumber(num: number): string {
  if (!Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function UnconfiguredServiceCardState({
  title,
  description,
  editing,
  onConfigure,
}: {
  title: string;
  description: string;
  editing: boolean;
  onConfigure: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 py-4 text-center">
      <PlugZap className="size-6 text-muted-foreground" />
      <div>
        <div className="text-xs font-medium text-foreground">尚未连接 {title}</div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={editing} onClick={onConfigure}>
        配置连接器
      </Button>
    </div>
  );
}

export function MetapiUsageCard({
  snapshot,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: MetapiSnapshot | null;
  editing: boolean;
  onOpenHub: () => void;
  onConfigure: () => void;
}) {
  const timeline = snapshot?.timeline ?? [];
  const maxReq = Math.max(1, ...timeline.map(b => b.requests));

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="Metapi AI 网关用量">
      <header>
        <div className="home-memo-title">
          <Bot size={15} className="shrink-0 text-violet-500" />
          <h2>Metapi AI 网关</h2>
          {snapshot && snapshot.window24h.liveQps > 0 && (
            <span className="home-memo-count tabular-nums">{snapshot.window24h.liveQps} QPS</span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={onOpenHub}>
          AI 网关台
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot ? (
        <UnconfiguredServiceCardState
          title="Metapi"
          description="接入自建 Metapi 模型聚合网关，实时追踪 24h 账单、TTFT 延迟与渠道健康度"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">24h 消费</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                ${snapshot.window24h.costUsd.toFixed(2)}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">24h 请求</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                {formatCompactNumber(snapshot.window24h.requests)}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">
                {snapshot.coolingChannelsTotal > 0 ? '冷却渠道' : '首字 TTFT'}
              </div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  snapshot.coolingChannelsTotal > 0 ? 'text-amber-500' : 'text-emerald-500',
                )}
              >
                {snapshot.coolingChannelsTotal > 0
                  ? snapshot.coolingChannelsTotal
                  : snapshot.window24h.avgFirstByteMs !== null
                    ? `${Math.round(snapshot.window24h.avgFirstByteMs)}ms`
                    : '正常'}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 rounded-xl border border-border/60 bg-popover/45 px-2.5 py-2">
            {timeline.length > 0 ? (
              <div
                className="flex h-8 items-end gap-1"
                aria-label="最近 24 时段请求量趋势"
              >
                {timeline.slice(-24).map((bucket, idx) => {
                  const pct = bucket.requests === 0 ? 10 : Math.max(14, Math.round((bucket.requests / maxReq) * 100));
                  const hasFailure = bucket.failed > 0;
                  return (
                    <span
                      key={`${bucket.from}-${idx}`}
                      title={`${bucket.from} · ${bucket.requests} 请求${bucket.failed ? ` (${bucket.failed} 失败)` : ''}`}
                      className={cn(
                        'min-w-0 flex-1 rounded-t-xs transition-all',
                        bucket.requests === 0
                          ? 'bg-muted/60'
                          : hasFailure
                            ? 'bg-amber-500/80'
                            : 'bg-violet-500/80',
                      )}
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="py-1 text-[11px] text-muted-foreground">暂无时段流量采样</div>
            )}
            <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
              <span>Tokens：{formatCompactNumber(snapshot.window24h.tokens)}</span>
              <span>
                成功率：
                {snapshot.window24h.successRate !== null
                  ? `${snapshot.window24h.successRate.toFixed(1)}%`
                  : '—'}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export function GithubActivityCard({
  snapshot,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: GithubSnapshot | null;
  editing: boolean;
  onOpenHub: () => void;
  onConfigure: () => void;
}) {
  const topPrs = snapshot
    ? [...snapshot.reviewRequestedPrs, ...snapshot.authoredPrs].slice(0, 2)
    : [];
  const failedCiCount = snapshot
    ? snapshot.repos.filter(r => r.ciStatus === 'failure').length
    : 0;

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="GitHub 收件箱">
      <header>
        <div className="home-memo-title">
          <GitPullRequest
            size={15}
            className={cn('shrink-0', failedCiCount > 0 ? 'text-rose-500' : 'text-indigo-500')}
          />
          <h2>GitHub 收件箱</h2>
          {snapshot && <span className="home-memo-count">@{snapshot.username}</span>}
        </div>
        <button type="button" disabled={editing} onClick={onOpenHub}>
          打开
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot ? (
        <UnconfiguredServiceCardState
          title="GitHub"
          description="使用经典令牌同步未读通知，可选监控仓库 CI"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : snapshot.notifications ? (
        <div className="grid gap-2 text-xs">
          <strong>{snapshot.subsetStates?.notifications === 'failed' ? '通知同步失败' : snapshot.notifications.length + ' 条未读'}</strong>
          {snapshot.notifications.slice(0,3).map(n=><button key={n.id} disabled={editing} className="truncate text-left" onClick={onOpenHub}>{n.repository} · {n.title}</button>)}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col justify-between gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">待审 PR</div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  snapshot.reviewRequestedPrs.length > 0 ? 'text-amber-500' : 'text-foreground',
                )}
              >
                {snapshot.reviewRequestedPrs.length}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">我的 PR / Issue</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                {snapshot.authoredPrs.length} / {snapshot.assignedIssues.length}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">CI 异常</div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  failedCiCount > 0 ? 'text-rose-500' : 'text-emerald-500',
                )}
              >
                {failedCiCount}
              </div>
            </div>
          </div>

          {topPrs.length > 0 ? (
            <div className="flex flex-col gap-1 overflow-hidden">
              {topPrs.map(pr => {
                const href = safeWebsite(pr.htmlUrl);
                return href && !editing ? (
                  <a
                    key={pr.id}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-2 rounded-xl bg-popover/45 px-2.5 py-1.5 text-xs transition-colors hover:bg-popover"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      <span className="text-muted-foreground">{pr.repoFullName}#{pr.number}</span>{' '}
                      {pr.title}
                    </span>
                    <ArrowUpRight size={12} className="shrink-0 text-muted-foreground" />
                  </a>
                ) : (
                  <div
                    key={pr.id}
                    className="truncate rounded-xl bg-popover/45 px-2.5 py-1.5 text-xs text-foreground"
                  >
                    {pr.repoFullName}#{pr.number} {pr.title}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5 overflow-hidden">
              {snapshot.repos.slice(0, 4).map(repo => (
                <button
                  key={repo.fullName}
                  type="button"
                  disabled={editing}
                  onClick={onOpenHub}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border/65 bg-popover/60 px-2.5 py-1 text-xs transition-colors hover:bg-popover"
                >
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      repo.ciStatus === 'success'
                        ? 'bg-emerald-500'
                        : repo.ciStatus === 'failure'
                          ? 'bg-rose-500'
                          : repo.ciStatus === 'in_progress'
                            ? 'bg-amber-500'
                            : 'bg-muted-foreground/50',
                    )}
                  />
                  <span className="max-w-28 truncate font-medium">
                    {repo.fullName.split('/')[1] ?? repo.fullName}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function CloudflareOverviewCard({
  onOpenHub,
  snapshot,
  editing,
  onConfigure,
}: {
  onOpenHub: () => void;
  snapshot: CloudflareSnapshot | null;
  editing: boolean;
  onConfigure: () => void;
}) {
  const dashHref = safeWebsite(snapshot?.browserUrl ?? '') ?? 'https://dash.cloudflare.com';

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="Cloudflare 云服务">
      <header>
        <div className="home-memo-title">
          <Cloud size={15} className="shrink-0 text-orange-500" />
          <h2><button disabled={editing} onClick={onOpenHub}>Cloudflare 云服务</button></h2>
          {snapshot && (
            <span className="home-memo-count tabular-nums">
              {snapshot.activeZonesCount}/{snapshot.zonesCount} 活跃
            </span>
          )}
        </div>
        {editing ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            CF 控制台
            <ArrowUpRight size={14} />
          </span>
        ) : (
          <a
            href={dashHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            CF 控制台
            <ArrowUpRight size={14} />
          </a>
        )}
      </header>

      {!snapshot ? (
        <UnconfiguredServiceCardState
          title="Cloudflare"
          description="接入只读 API Token，查看托管域名活跃状态、24h 请求流量、缓存命中与安全拦截"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          {snapshot.traffic24h ? (
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl bg-background/45 px-2.5 py-2">
                <div className="text-[11px] text-muted-foreground">24h 请求</div>
                <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                  {formatCompactNumber(snapshot.traffic24h.requests)}
                </div>
              </div>
              <div className="rounded-xl bg-background/45 px-2.5 py-2">
                <div className="text-[11px] text-muted-foreground">24h 流量</div>
                <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                  {formatBytes(snapshot.traffic24h.bytes)}
                </div>
              </div>
              <div className="rounded-xl bg-background/45 px-2.5 py-2">
                <div className="text-[11px] text-muted-foreground">缓存 / 拦截</div>
                <div className="mt-0.5 text-xs font-bold tabular-nums text-foreground">
                  {snapshot.traffic24h.cacheHitPercent !== null
                    ? `${snapshot.traffic24h.cacheHitPercent}%`
                    : '—'}{' '}
                  · {snapshot.traffic24h.threats}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-background/45 px-3 py-2 text-xs text-muted-foreground">
              已同步 {snapshot.zonesCount} 个托管域名（授予 Analytics 权限后可显示 24h 流量统计）
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 overflow-hidden">
            {snapshot.zones.slice(0, 6).map(zone => (
              <span
                key={zone.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-border/65 bg-popover/60 px-2.5 py-1 text-xs"
              >
                <span
                  className={cn(
                    'size-2 rounded-full',
                    zone.status === 'active' ? 'bg-emerald-500' : 'bg-amber-500',
                  )}
                />
                <span className="max-w-28 truncate font-medium">{zone.name}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const HOMELAB_PRESET_LINKS: CustomServiceLink[] = [
  {
    id: 'srv-pve',
    name: 'PVE 虚拟化',
    lanUrl: 'https://192.168.123.10:8006',
    wanUrl: 'https://pve.int.lyuy.top',
    badge: 'PVE',
  },
  {
    id: 'srv-router',
    name: 'iStoreOS 软路由',
    lanUrl: 'http://192.168.123.1',
    wanUrl: 'https://router.int.lyuy.top',
    badge: '网关',
  },
  {
    id: 'srv-l2y',
    name: 'l2y 协作空间',
    lanUrl: 'https://l2y.int.lyuy.top',
    wanUrl: 'https://l2y.lyuy.top',
    badge: 'AI',
  },
  {
    id: 'srv-nekronxt',
    name: 'NekroNXT',
    lanUrl: 'http://192.168.123.20:8080',
    wanUrl: 'https://nxt.int.lyuy.top',
    badge: 'Bot',
  },
];

export function CustomShortcutGroupCard({
  widgetId,
  config,
  editing,
  onSaveConfig,
}: {
  widgetId: string;
  config?: WorkspaceWidgetConfig;
  editing: boolean;
  onSaveConfig?: (patch: Partial<WorkspaceWidgetConfig>) => void;
}) {
  const storageKey = `luypage:netmode:${widgetId}`;
  const [mode, setMode] = useState<'lan' | 'wan'>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'lan' || saved === 'wan') return saved;
    } catch {
      /* ignore storage errors */
    }
    return config?.networkMode ?? 'lan';
  });
  const [manageOpen, setManageOpen] = useState(false);

  const links = config?.links ?? [];
  const heading = config?.title?.trim() || '自建服务快捷组';

  function toggleMode(next: 'lan' | 'wan') {
    setMode(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      /* ignore storage errors */
    }
  }

  return (
    <>
      <section className="home-memo home-tile glass-surface flex flex-col" aria-label={heading}>
        <header>
          <div className="home-memo-title">
            <Network size={15} className="shrink-0 text-teal-500" />
            <h2>{heading}</h2>
          </div>
          <div className="flex items-center gap-1">
            <div
              className="inline-flex rounded-full border border-border/75 bg-background/55 p-0.5 text-[11px]"
              role="group"
              aria-label="内外网地址切换"
            >
              <button
                type="button"
                disabled={editing}
                aria-pressed={mode === 'lan'}
                onClick={() => toggleMode('lan')}
                className={cn(
                  'rounded-full px-2 py-0.5 transition-colors',
                  mode === 'lan'
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                内网
              </button>
              <button
                type="button"
                disabled={editing}
                aria-pressed={mode === 'wan'}
                onClick={() => toggleMode('wan')}
                className={cn(
                  'rounded-full px-2 py-0.5 transition-colors',
                  mode === 'wan'
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                公网
              </button>
            </div>
            {onSaveConfig && (
              <button
                type="button"
                aria-label={`配置${heading}`}
                title="编辑自建服务列表"
                onClick={() => setManageOpen(true)}
                className="inline-flex size-6 items-center justify-center rounded-lg text-muted-foreground hover:bg-popover/70 hover:text-foreground"
              >
                <Settings2 size={13} />
              </button>
            )}
          </div>
        </header>

        {links.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 py-3 text-center">
            <Globe className="size-5 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              添加 PVE、iStoreOS、NAS、l2y 等自建服务，一键切换局域网直连与公网域名
            </p>
            {onSaveConfig && (
              <div className="flex flex-wrap justify-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setManageOpen(true)}>
                  <Plus className="size-3.5" />
                  添加服务入口
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onSaveConfig({ links: HOMELAB_PRESET_LINKS })}
                >
                  载入常用模板
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
            {links.map(link => {
              const rawUrl = mode === 'wan' && link.wanUrl?.trim() ? link.wanUrl : link.lanUrl;
              const safeHref = safeWebsite(rawUrl);
              const inner = (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {link.name}
                      </span>
                      {link.badge && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[9px]">
                          {link.badge}
                        </Badge>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {rawUrl.replace(/^https?:\/\//, '')}
                    </div>
                  </div>
                  <ExternalLink size={12} className="shrink-0 text-muted-foreground" />
                </>
              );

              return safeHref && !editing ? (
                <a
                  key={link.id}
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-1.5 rounded-xl border border-border/60 bg-popover/50 px-2.5 py-2 transition-colors hover:bg-popover"
                >
                  {inner}
                </a>
              ) : (
                <div
                  key={link.id}
                  className="flex items-center justify-between gap-1.5 rounded-xl border border-border/60 bg-popover/40 px-2.5 py-2 opacity-75"
                >
                  {inner}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {manageOpen && onSaveConfig && (
        <ShortcutGroupConfigModal
          initialTitle={config?.title ?? ''}
          initialMode={config?.networkMode ?? mode}
          initialLinks={links}
          onSave={patch => {
            onSaveConfig(patch);
            if (patch.networkMode) toggleMode(patch.networkMode);
            setManageOpen(false);
          }}
          onClose={() => setManageOpen(false)}
        />
      )}
    </>
  );
}

function ShortcutGroupConfigModal({
  initialTitle,
  initialMode,
  initialLinks,
  onSave,
  onClose,
}: {
  initialTitle: string;
  initialMode: 'lan' | 'wan';
  initialLinks: CustomServiceLink[];
  onSave: (patch: Partial<WorkspaceWidgetConfig>) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [defaultMode, setDefaultMode] = useState<'lan' | 'wan'>(initialMode);
  const [items, setItems] = useState<CustomServiceLink[]>(initialLinks);
  const [newName, setNewName] = useState('');
  const [newLan, setNewLan] = useState('');
  const [newWan, setNewWan] = useState('');
  const [newBadge, setNewBadge] = useState('');
  const [formErr, setFormErr] = useState('');

  function handleAddLink(e: FormEvent) {
    e.preventDefault();
    const safeLan = safeWebsite(newLan.trim());
    if (!newName.trim() || !safeLan) {
      setFormErr('请填写服务名称以及有效的 http/https 内网地址');
      return;
    }
    const trimmedWan = newWan.trim();
    if (trimmedWan && !safeWebsite(trimmedWan)) {
      setFormErr('公网地址必须是有效的 http/https 链接');
      return;
    }
    setFormErr('');
    setItems(prev => [
      ...prev,
      {
        id: `lnk-${crypto.randomUUID().slice(0, 8)}`,
        name: newName.trim(),
        lanUrl: safeLan,
        ...(trimmedWan ? { wanUrl: safeWebsite(trimmedWan) } : {}),
        ...(newBadge.trim() ? { badge: newBadge.trim() } : {}),
      },
    ]);
    setNewName('');
    setNewLan('');
    setNewWan('');
    setNewBadge('');
  }

  return (
    <Modal
      title="配置内外网智能快捷入口组"
      subtitle="为自建设备与服务同时登记局域网 IP 与公网/内网穿透域名"
      onClose={onClose}
      wide
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">分组卡片标题</label>
            <Input
              maxLength={40}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="例如：家庭实验室 PVE & 路由"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">默认地址模式</label>
            <div className="flex h-9 items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={defaultMode === 'lan' ? 'default' : 'outline'}
                onClick={() => setDefaultMode('lan')}
              >
                默认内网直连
              </Button>
              <Button
                type="button"
                size="sm"
                variant={defaultMode === 'wan' ? 'default' : 'outline'}
                onClick={() => setDefaultMode('wan')}
              >
                默认公网域名
              </Button>
            </div>
          </div>
        </div>

        <form
          onSubmit={handleAddLink}
          className="flex flex-col gap-2.5 rounded-2xl border border-border/75 bg-popover/50 p-3.5"
        >
          <div className="text-xs font-semibold text-foreground">新增服务入口</div>
          {formErr && <p className="text-xs text-rose-500">{formErr}</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              placeholder="名称（如 PVE 节点）"
              maxLength={32}
              value={newName}
              onChange={e => setNewName(e.target.value)}
            />
            <Input
              placeholder="角标（可选，如 PVE / NAS）"
              maxLength={16}
              value={newBadge}
              onChange={e => setNewBadge(e.target.value)}
            />
            <Input
              placeholder="内网地址 https://192.168.123.10:8006"
              value={newLan}
              onChange={e => setNewLan(e.target.value)}
            />
            <div className="flex gap-1.5">
              <Input
                placeholder="公网地址（可选）https://pve.lyuy.top"
                value={newWan}
                onChange={e => setNewWan(e.target.value)}
              />
              <Button type="submit" size="sm" variant="outline" className="shrink-0">
                <Plus className="size-3.5" />
                添加
              </Button>
            </div>
          </div>
        </form>

        <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
          {items.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              暂未添加入口，可在上方填写或点击「载入常用模板」。
            </p>
          ) : (
            items.map(item => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-border/65 bg-background/55 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <strong>{item.name}</strong>
                    {item.badge && (
                      <Badge variant="secondary" className="text-[10px]">
                        {item.badge}
                      </Badge>
                    )}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    内网：{item.lanUrl}
                    {item.wanUrl ? ` · 公网：${item.wanUrl}` : ''}
                  </div>
                </div>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`删除 ${item.name}`}
                  onClick={() => setItems(prev => prev.filter(x => x.id !== item.id))}
                  className="text-destructive hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setItems(HOMELAB_PRESET_LINKS)}
          >
            填充示例模板
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                onSave({
                  ...(title.trim() ? { title: title.trim() } : { title: undefined }),
                  networkMode: defaultMode,
                  links: items,
                })
              }
            >
              保存入口配置
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function CustomHttpMetricCard({
  snapshot,
  connection,
  customTitle,
  editing,
  onConfigure,
}: {
  snapshot: CustomHttpSnapshot | undefined;
  connection: ServiceConnection | undefined;
  customTitle?: string;
  editing: boolean;
  onConfigure: () => void;
}) {
  const heading = customTitle?.trim() || connection?.name || snapshot?.connectionName || '自定义状态卡';
  const safeHref = safeWebsite(snapshot?.browserUrl ?? connection?.browserUrl ?? '');

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label={heading}>
      <header>
        <div className="home-memo-title">
          <Webhook size={15} className="shrink-0 text-cyan-500" />
          <h2>{heading}</h2>
          {connection?.lastStatus === 'error' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-500">
              <AlertTriangle size={10} />
              异常
            </span>
          ) : snapshot ? (
            <span className="home-memo-count tabular-nums">HTTP {snapshot.httpStatus}</span>
          ) : null}
        </div>
        {safeHref && !editing ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            打开
            <ArrowUpRight size={14} />
          </a>
        ) : (
          <button type="button" disabled={editing} onClick={onConfigure}>
            设置
            <Activity size={13} />
          </button>
        )}
      </header>

      {!connection && !snapshot ? (
        <UnconfiguredServiceCardState
          title="自定义 HTTP/JSON"
          description="在设置中添加任意自建服务 JSON 状态接口，无需写代码即可映射桌面指标卡片"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : !snapshot || snapshot.metrics.length === 0 ? (
        <div className="home-memo-empty">
          <p>{connection?.lastError ? `拉取失败：${connection.lastError}` : '等待首次 JSON 指标同步…'}</p>
        </div>
      ) : (
        <div
          className={cn(
            'grid flex-1 gap-2',
            snapshot.metrics.length <= 2
              ? 'grid-cols-2'
              : snapshot.metrics.length <= 4
                ? 'grid-cols-2'
                : 'grid-cols-3',
          )}
        >
          {snapshot.metrics.slice(0, 6).map(metric => (
            <div
              key={`${metric.path}-${metric.label}`}
              className="flex flex-col justify-center rounded-xl bg-background/45 px-2.5 py-2"
            >
              <div className="truncate text-[11px] text-muted-foreground">{metric.label}</div>
              <div className="mt-0.5 truncate text-sm font-bold tabular-nums text-foreground">
                {metric.value}
                {metric.unit ? (
                  <span className="ml-0.5 text-[11px] font-normal text-muted-foreground">
                    {metric.unit}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
