import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  Info,
  RefreshCw,
} from 'lucide-react';
import type { HubTargetView, InboxItem, InboxQuery, InboxSource } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { useInbox, useIntegrationsOverview } from './data';
import { useSession } from './session';
import { EmptyState, ErrorNotice, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

const FILTER_TABS: { value: NonNullable<InboxQuery['filter']>; label: string }[] = [
  { value: 'active', label: '活跃事件' },
  { value: 'unread', label: '仅看未读' },
  { value: 'archived', label: '已归档' },
  { value: 'all', label: '全部记录' },
];

const SOURCE_OPTIONS: { value: InboxSource | ''; label: string }[] = [
  { value: '', label: '全部来源' },
  { value: 'nekops', label: 'NekOps 运维' },
  { value: 'luyca', label: 'LuyCA 证书' },
  { value: 'metapi', label: 'Metapi AI' },
  { value: 'github', label: 'GitHub 研发' },
  { value: 'cloudflare', label: 'Cloudflare' },
  { value: 'todos', label: '待办提醒' },
];

function SeverityIcon({ severity }: { severity: InboxItem['severity'] }) {
  switch (severity) {
    case 'critical':
      return <AlertCircle className="size-4 shrink-0 text-rose-500" />;
    case 'warning':
      return <AlertTriangle className="size-4 shrink-0 text-amber-500" />;
    case 'resolved':
      return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />;
    default:
      return <Info className="size-4 shrink-0 text-sky-500" />;
  }
}

export function InboxPage({
  onNavigateView,
  onOpenCommandPalette,
  onNotify,
}: {
  onNavigateView: (view: HubTargetView) => void;
  onOpenCommandPalette: () => void;
  onNotify: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const cmd = useCommand(send);
  const syncCmd = useCommand(send);

  const [filter, setFilter] = useState<NonNullable<InboxQuery['filter']>>('active');
  const [source, setSource] = useState<InboxSource | ''>('');

  const inboxQuery = useInbox({
    filter,
    ...(source ? { source } : {}),
  });
  const integrations = useIntegrationsOverview();

  const items = inboxQuery.data?.items ?? [];
  const counts = inboxQuery.data?.counts;

  function invalidateInbox() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
  }

  async function runAction(
    action: 'mark_read' | 'mark_unread' | 'archive' | 'unarchive' | 'mark_all_read' | 'archive_resolved',
    ids?: string[],
    toast?: string,
  ) {
    if (cmd.pending) return;
    await cmd.execute('/api/inbox/actions', 'POST', {
      action,
      ...(ids ? { ids } : {}),
    });
    invalidateInbox();
    if (toast) onNotify(toast);
  }

  async function handleRefreshAll() {
    if (syncCmd.pending) return;
    const enabledConns = (integrations.data?.connections ?? []).filter(c => c.enabled);
    for (const conn of enabledConns) {
      await syncCmd
        .execute(`/api/integrations/connections/${encodeURIComponent(conn.id)}/sync`, 'POST', {})
        .catch(() => undefined);
    }
    await inboxQuery.refetch();
    invalidateInbox();
    onNotify('已刷新全部接入服务告警状态');
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">统一消息中心</h1>
            {counts && counts.unread > 0 && (
              <Badge className="tabular-nums">{counts.unread} 未读</Badge>
            )}
            {counts && counts.critical > 0 && (
              <Badge variant="destructive" className="tabular-nums">
                {counts.critical} 紧急
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            聚合服务器离线、站点异常、证书/域名续费临期与逾期任务；紧急实时通知仍由企业微信负责
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {integrations.data?.github?.notifications && (
            <Button variant="outline" size="sm" onClick={()=>onNavigateView('hub-dev')}>
              GitHub 收件箱 · {integrations.data.github.notifications.length}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onOpenCommandPalette}>
            全局命令
            <Kbd>⌘K</Kbd>
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncCmd.pending}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCw className={syncCmd.pending ? 'size-3.5 spin' : 'size-3.5'} />
            同步状态
          </Button>
          {(counts?.unread ?? 0) > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={cmd.pending}
              onClick={() => void runAction('mark_all_read', undefined, '已全部标为已读')}
            >
              <CheckCheck className="size-3.5" />
              全部已读
            </Button>
          )}
          {(counts?.active ?? 0) > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={cmd.pending}
              onClick={() => void runAction('archive_resolved', undefined, '已归档已读与已恢复事件')}
            >
              <Archive className="size-3.5" />
              归档已处理
            </Button>
          )}
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="消息状态筛选">
          {FILTER_TABS.map(tab => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={filter === tab.value}
              onClick={() => setFilter(tab.value)}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
                filter === tab.value
                  ? 'bg-primary text-primary-foreground shadow-2xs'
                  : 'bg-popover/70 text-muted-foreground hover:bg-popover hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {SOURCE_OPTIONS.map(opt => (
            <button
              key={opt.value || 'all'}
              type="button"
              onClick={() => setSource(opt.value)}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs transition-colors',
                source === opt.value
                  ? 'border-primary/40 bg-primary/12 font-medium text-primary'
                  : 'border-border bg-popover/50 text-muted-foreground hover:text-foreground',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <ErrorNotice error={inboxQuery.error ?? cmd.error ?? syncCmd.error} retry={() => void inboxQuery.refetch()} />

      {inboxQuery.isPending ? (
        <Card className="glass-surface p-8 text-center text-sm text-muted-foreground" role="status">
          正在读取消息中心…
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          title="风平浪静，一切运转正常"
          description="当前没有待关注的服务器告警、临期证书或逾期任务。"
        />
      ) : (
        <div className="flex flex-col gap-2">
          {items.map(item => (
            <Card
              key={item.id}
              className={cn(
                'glass-surface flex flex-wrap items-start justify-between gap-3 border-border/75 px-4 py-3 transition-colors',
                !item.read && 'border-primary/35 bg-primary/[0.03]',
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div className="mt-0.5">
                  <SeverityIcon severity={item.severity} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!item.read && (
                      <span className="size-2 rounded-full bg-primary" aria-label="未读" />
                    )}
                    <strong className="text-sm font-semibold text-foreground">{item.title}</strong>
                    <Badge variant="outline" className="text-[10px] uppercase">
                      {item.source}
                    </Badge>
                    <time
                      dateTime={item.lastSeenAt}
                      className="text-[11px] text-muted-foreground"
                    >
                      {new Date(item.lastSeenAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      })}
                    </time>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {item.summary}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {item.targetView && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (!item.read) void runAction('mark_read', [item.id]);
                      onNavigateView(item.targetView!);
                    }}
                  >
                    前往处理
                  </Button>
                )}
                {(() => {
                  const safeUrl = item.targetUrl ? safeWebsite(item.targetUrl) : undefined;
                  return safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/70 px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      原平台
                      <ArrowUpRight className="size-3" />
                    </a>
                  ) : null;
                })()}
                {!item.archived ? (
                  <>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      title={item.read ? '标为未读' : '标为已读'}
                      aria-label={item.read ? '标为未读' : '标为已读'}
                      disabled={cmd.pending}
                      onClick={() =>
                        void runAction(item.read ? 'mark_unread' : 'mark_read', [item.id])
                      }
                    >
                      {item.read ? <Bell className="size-3.5" /> : <Check className="size-3.5" />}
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      title="归档"
                      aria-label="归档此消息"
                      disabled={cmd.pending}
                      onClick={() => void runAction('archive', [item.id])}
                    >
                      <Archive className="size-3.5" />
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={cmd.pending}
                    onClick={() => void runAction('unarchive', [item.id])}
                  >
                    取消归档
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
