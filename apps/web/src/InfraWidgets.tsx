import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CreditCard,
  HardDrive,
  KeyRound,
  PlugZap,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type {
  LuycaSnapshot,
  NekopsNodeSnapshot,
  NekopsSnapshot,
  ServiceConnection,
} from '@luypage/contracts';
import { computeSnapshotStaleNotice } from './data';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

function formatRate(bytesPerSec: number | null): string {
  if (bytesPerSec === null || !Number.isFinite(bytesPerSec)) return '—';
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatUptime(sec: number | null): string {
  if (sec === null || sec <= 0) return '—';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  if (days > 0) return `${days}天 ${hours}h`;
  const mins = Math.floor((sec % 3600) / 60);
  return `${hours}h ${mins}m`;
}

function UnconfiguredServiceState({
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

export function LuycaOverviewCard({
  snapshot,
  connection,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: LuycaSnapshot | null;
  connection?: ServiceConnection;
  editing: boolean;
  onOpenHub: (tab?: 'ssh' | 'certs' | 'identities') => void;
  onConfigure: () => void;
}) {
  const staleNotice = computeSnapshotStaleNotice(snapshot?.fetchedAt, connection);
  const minCaDays =
    snapshot && snapshot.cas.length > 0
      ? Math.min(...snapshot.cas.map(c => c.daysRemaining))
      : null;

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="LuyCA 证书概览">
      <header>
        <div className="home-memo-title">
          <ShieldCheck size={15} className="shrink-0 text-emerald-500" />
          <h2>LuyCA 证书与身份</h2>
          {snapshot && (
            <span className="home-memo-count tabular-nums">v{snapshot.revocationVersion}</span>
          )}
          {staleNotice && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
              {staleNotice}
            </span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={() => onOpenHub('certs')}>
          CA 操作台
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot ? (
        <UnconfiguredServiceState
          title="LuyCA"
          description="接入家庭 PVE 双根 PKI，查看证书有效期并一键签发 12h SSH 登录证书"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">有效证书</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                {snapshot.stats ? snapshot.stats.activeCertificates : snapshot.cas.length}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">活跃身份</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                {snapshot.stats ? snapshot.stats.activeIdentities : '公开模式'}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">
                {snapshot.stats ? '临期证书' : 'CA 寿命'}
              </div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  (snapshot.stats?.expiringSoonCount ?? 0) > 0
                    ? 'text-amber-500'
                    : 'text-emerald-500',
                )}
              >
                {snapshot.stats
                  ? snapshot.stats.expiringSoonCount
                  : minCaDays !== null
                    ? `${minCaDays}天`
                    : '正常'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-popover/50 px-3 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-foreground">
                围栏：{snapshot.fence.permittedDnsDomains.join(' · ') || snapshot.trustDomain}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {snapshot.sshCa
                  ? `SSH CA 已就绪 (${snapshot.sshCa.userCaFingerprint.slice(0, 18)}…)`
                  : `信任域 ${snapshot.trustDomain}`}
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={editing}
              onClick={() => onOpenHub('ssh')}
              className="h-7 shrink-0 rounded-lg px-2.5 text-xs"
            >
              <KeyRound className="size-3.5" />
              12h SSH 证书
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

export function NekopsOverviewCard({
  snapshot,
  connection,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: NekopsSnapshot | null;
  connection?: ServiceConnection;
  editing: boolean;
  onOpenHub: () => void;
  onConfigure: () => void;
}) {
  const ov = snapshot?.overview;
  const staleNotice = computeSnapshotStaleNotice(snapshot?.fetchedAt, connection);
  const hasOffline = (ov?.nodes.offline ?? 0) > 0 || (ov?.nodes.critical ?? 0) > 0;

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="服务器集群概览">
      <header>
        <div className="home-memo-title">
          <Server
            size={15}
            className={cn('shrink-0', hasOffline ? 'text-rose-500' : 'text-sky-500')}
          />
          <h2>服务器集群</h2>
          {ov && (
            <span className="home-memo-count tabular-nums">
              {ov.nodes.online}/{ov.nodes.total} 在线
            </span>
          )}
          {staleNotice && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
              {staleNotice}
            </span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={onOpenHub}>
          运维台
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot || !ov ? (
        <UnconfiguredServiceState
          title="NekOps"
          description="接入 NekOps 运维中枢，实时汇总节点在线率、站点探测与告警"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">异常/离线</div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  ov.nodes.offline + ov.nodes.critical + ov.nodes.warning > 0
                    ? 'text-rose-500'
                    : 'text-emerald-500',
                )}
              >
                {ov.nodes.offline + ov.nodes.critical + ov.nodes.warning}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">站点监控</div>
              <div className="mt-0.5 text-base font-bold tabular-nums text-foreground">
                {ov.monitors.up}/{ov.monitors.total}
              </div>
            </div>
            <div className="rounded-xl bg-background/45 px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">SSL 临期</div>
              <div
                className={cn(
                  'mt-0.5 text-base font-bold tabular-nums',
                  ov.monitors.expiringCerts > 0 ? 'text-amber-500' : 'text-foreground',
                )}
              >
                {ov.monitors.expiringCerts}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 overflow-hidden">
            {snapshot.nodes.slice(0, 6).map(node => (
              <button
                key={node.id}
                type="button"
                disabled={editing}
                onClick={onOpenHub}
                className="inline-flex items-center gap-1.5 rounded-full border border-border/65 bg-popover/60 px-2.5 py-1 text-xs transition-colors hover:bg-popover"
              >
                <span
                  className={cn(
                    'size-2 rounded-full',
                    node.status === 'online'
                      ? 'bg-emerald-500'
                      : node.status === 'warning'
                        ? 'bg-amber-500'
                        : 'bg-rose-500',
                  )}
                />
                <span className="max-w-24 truncate font-medium">{node.name}</span>
                {node.cpuPercent !== null && (
                  <span className="text-[10px] tabular-nums text-muted-foreground">
                    {Math.round(node.cpuPercent)}%
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function MetricBar({ label, percent }: { label: string; percent: number | null }) {
  const safe = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  const color =
    safe >= 90 ? 'bg-rose-500' : safe >= 75 ? 'bg-amber-500' : 'bg-sky-500';
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums text-foreground">
          {percent === null ? '—' : `${percent.toFixed(1)}%`}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/70">
        <div className={cn('h-full rounded-full transition-all', color)} style={{ width: `${safe}%` }} />
      </div>
    </div>
  );
}

export function NekopsNodeCard({
  snapshot,
  nodeKey,
  customTitle,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: NekopsSnapshot | null;
  nodeKey?: string;
  customTitle?: string;
  editing: boolean;
  onOpenHub: (node?: NekopsNodeSnapshot) => void;
  onConfigure: () => void;
}) {
  const node =
    snapshot?.nodes.find(n => (nodeKey ? n.nodeKey === nodeKey : true)) ??
    snapshot?.nodes[0] ??
    null;
  const heading = customTitle?.trim() || node?.name || (nodeKey ? `节点 ${nodeKey}` : '单节点监控');

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label={heading}>
      <header>
        <div className="home-memo-title">
          <HardDrive size={15} className="shrink-0 text-indigo-500" />
          <h2>{heading}</h2>
          {node && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium',
                node.status === 'online'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : node.status === 'warning'
                    ? 'bg-amber-500/15 text-amber-600'
                    : 'bg-rose-500/15 text-rose-500',
              )}
            >
              {node.status === 'online' ? '在线' : node.status === 'offline' ? '离线' : '告警'}
            </span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={() => onOpenHub(node ?? undefined)}>
          {node?.canInspect ? '实时巡检' : '详情'}
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot ? (
        <UnconfiguredServiceState
          title="NekOps"
          description="连接 NekOps 后可为任意 VPS 单独放置实时资源卡片"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : !node ? (
        <div className="home-memo-empty">
          <p>暂无匹配的服务器节点数据。</p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          <div className="grid grid-cols-3 gap-2.5">
            <MetricBar label="CPU" percent={node.cpuPercent} />
            <MetricBar label="内存" percent={node.memPercent} />
            <MetricBar label="磁盘" percent={node.diskPercent} />
          </div>
          <div className="flex items-center justify-between rounded-xl bg-background/45 px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Activity size={12} className="text-sky-500" />
              ↓ {formatRate(node.netInBytesPerSec)} · ↑ {formatRate(node.netOutBytesPerSec)}
            </span>
            <span className="tabular-nums">运行 {formatUptime(node.uptimeSec)}</span>
          </div>
        </div>
      )}
    </section>
  );
}

export function NekopsRenewalsCard({
  snapshot,
  editing,
  onOpenHub,
  onConfigure,
}: {
  snapshot: NekopsSnapshot | null;
  editing: boolean;
  onOpenHub: () => void;
  onConfigure: () => void;
}) {
  const upcoming = (snapshot?.assets ?? []).filter(a => a.enabled).slice(0, 4);

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label="财务与续费提醒">
      <header>
        <div className="home-memo-title">
          <CreditCard size={15} className="shrink-0 text-amber-500" />
          <h2>资产与续费</h2>
          {snapshot && (
            <span className="home-memo-count tabular-nums">
              ≈ ¥{Math.round(snapshot.costSummary.estimatedMonthlyCny)}/月
            </span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={onOpenHub}>
          全部台账
          <ArrowUpRight size={14} />
        </button>
      </header>

      {!snapshot ? (
        <UnconfiguredServiceState
          title="NekOps 资产台账"
          description="复用 NekOps 资产与订阅台账，自动提醒即将到期的 VPS、域名与会员"
          editing={editing}
          onConfigure={onConfigure}
        />
      ) : upcoming.length === 0 ? (
        <div className="home-memo-empty">
          <p>暂无登记的云资产或订阅到期提醒。</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
          {upcoming.map(asset => {
            const urgent = asset.daysRemaining <= 3;
            const warn = asset.daysRemaining <= 15;
            return (
              <button
                key={asset.id}
                type="button"
                disabled={editing}
                onClick={onOpenHub}
                className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-popover/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-foreground">
                    {asset.name}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {asset.provider} · {asset.identifier}
                  </div>
                </div>
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
                    urgent
                      ? 'bg-rose-500/15 text-rose-500'
                      : warn
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        : 'bg-muted text-muted-foreground',
                  )}
                >
                  {warn && <AlertTriangle size={11} />}
                  {asset.daysRemaining < 0
                    ? `已过期 ${Math.abs(asset.daysRemaining)} 天`
                    : `剩 ${asset.daysRemaining} 天`}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
