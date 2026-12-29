import { GithubThreads } from './GithubThreads';
import { useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  CircleDot,
  Clock,
  GitBranch,
  GitPullRequest,
  PlugZap,
  RefreshCw,
} from 'lucide-react';
import type { GithubPrItem, GithubRepoStatus } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { useIntegrationsOverview } from './data';
import { useSession } from './session';
import { ErrorNotice, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';

export type DevHubTab = 'notifications' | 'prs' | 'repos' | 'issues';

function CiBadge({ status }: { status: GithubRepoStatus['ciStatus'] }) {
  switch (status) {
    case 'success':
      return (
        <Badge variant="secondary" className="gap-1 text-[10px] text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="size-3" />
          CI 通过
        </Badge>
      );
    case 'failure':
      return (
        <Badge variant="destructive" className="gap-1 text-[10px]">
          <AlertCircle className="size-3" />
          CI 失败
        </Badge>
      );
    case 'in_progress':
      return (
        <Badge variant="outline" className="gap-1 text-[10px] text-amber-600 dark:text-amber-400">
          <Clock className="size-3" />
          运行中
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-[10px] text-muted-foreground">
          无工作流记录
        </Badge>
      );
  }
}

function PrListSection({
  title,
  emptyText,
  items,
}: {
  title: string;
  emptyText: string;
  items: GithubPrItem[];
}) {
  return (
    <Card className="glass-surface flex flex-col gap-2.5 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-foreground">
          {title}（{items.length}）
        </h2>
      </div>
      {items.length === 0 ? (
        <p className="py-5 text-center text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((pr) => {
            const href = safeWebsite(pr.htmlUrl);
            return (
              <div
                key={pr.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <GitPullRequest className="size-3.5 shrink-0 text-indigo-500" />
                    <strong className="truncate font-semibold text-foreground">{pr.title}</strong>
                    {pr.draft && (
                      <Badge variant="outline" className="text-[10px]">
                        Draft
                      </Badge>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {pr.repoFullName}#{pr.number} · @{pr.author} · 更新于{' '}
                    {new Date(pr.updatedAt).toLocaleDateString('zh-CN')}
                  </div>
                </div>
                {href && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border bg-popover/80 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-popover"
                  >
                    查看 PR
                    <ArrowUpRight className="size-3" />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function DevHubPage({
  initialTab = 'notifications',
  onOpenSettings,
  onOpenCommandPalette,
  onNotify,
}: {
  initialTab?: DevHubTab;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  onNotify: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const syncCmd = useCommand(send);
  const overview = useIntegrationsOverview();
  const snapshot = overview.data?.github ?? null;

  const [chosen, setTab] = useState<DevHubTab>(initialTab);
  const threads = snapshot?.notifications;
  const tab =
    !threads && chosen === 'notifications'
      ? 'prs'
      : threads && (chosen !== 'repos' || !snapshot?.monitorCi)
        ? 'notifications'
        : chosen;
  const connection = overview.data?.connections.find((c) => c.provider === 'github');

  async function handleRefresh() {
    if (syncCmd.pending) return;
    try {
      await syncCmd.execute('/api/integrations/connections/github/sync', 'POST', {});
    } catch {
      await overview.refetch();
      return;
    }
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
    onNotify('已刷新 GitHub 数据');
  }

  if (overview.isPending) return <p role="status">正在读取 GitHub 通知…</p>;
  if (!snapshot) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-12">
        <Card className="glass-surface flex flex-col items-center gap-4 p-10 text-center">
          <PlugZap className="size-10 text-indigo-500" />
          <div>
            <h1 className="text-lg font-bold">
              {connection?.enabled ? '等待首次同步' : '尚未连接 GitHub 收件箱'}
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              {connection?.lastError || '使用带 notifications 权限的经典 PAT，同步未读通知和已读状态。'}
            </p>
          </div>
          <ErrorNotice error={syncCmd.error ?? overview.error} />
          {connection?.enabled && (
            <Button disabled={syncCmd.pending} onClick={() => void handleRefresh()}>
              同步
            </Button>
          )}
          <Button onClick={onOpenSettings}>打开连接器设置</Button>
        </Card>
      </div>
    );
  }

  const failedCiCount = snapshot.repos.filter((r) => r.ciStatus === 'failure').length;
  const safeBrowserUrl = safeWebsite(snapshot.browserUrl) ?? 'https://github.com';

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">GitHub 收件箱</h1>
            <Badge variant="secondary">@{snapshot.username}</Badge>
            {snapshot.reviewRequestedPrs.length > 0 && (
              <Badge className="tabular-nums">{snapshot.reviewRequestedPrs.length} 待审 PR</Badge>
            )}
            {failedCiCount > 0 && (
              <Badge variant="destructive" className="tabular-nums">
                {failedCiCount} 仓库 CI 失败
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {threads
              ? snapshot.subsetStates?.notifications === 'failed' &&
                !snapshot.subsetFetchedAt?.notifications
                ? '尚未完成首次同步'
                : '上次同步 ' +
                  new Date(snapshot.subsetFetchedAt?.notifications ?? snapshot.fetchedAt).toLocaleString(
                    'zh-CN',
                  )
              : '当前为旧版研发视图，请在连接设置中启用 GitHub 通知。'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenSettings}>
            连接设置
          </Button>
          <Button variant="outline" size="sm" onClick={onOpenCommandPalette}>
            全局命令
            <Kbd>⌘K</Kbd>
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncCmd.pending}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw className={syncCmd.pending ? 'size-3.5 spin' : 'size-3.5'} />
            同步
          </Button>
          <a
            href={threads ? 'https://github.com/notifications' : safeBrowserUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/80 px-3 text-xs font-medium text-foreground transition-colors hover:bg-popover"
          >
            打开 GitHub
            <ArrowUpRight className="size-3.5" />
          </a>
        </div>
      </header>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="GitHub 研发标签">
        {(threads
          ? ([
              { id: 'notifications', label: '未读通知 (' + threads.length + ')' },
              ...(snapshot.monitorCi
                ? [{ id: 'repos', label: '仓库 CI (' + snapshot.repos.length + ')' } as const]
                : []),
            ] as const)
          : ([
              {
                id: 'prs',
                label: `Pull Requests (${snapshot.reviewRequestedPrs.length + snapshot.authoredPrs.length})`,
              },
              { id: 'repos', label: `仓库与 Actions CI (${snapshot.repos.length})` },
              { id: 'issues', label: `我的 Issues (${snapshot.assignedIssues.length})` },
            ] as const)
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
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

      <ErrorNotice error={syncCmd.error ?? overview.error} />
      {connection?.lastError && (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
          {connection.lastError}
        </p>
      )}
      {tab === 'notifications' && threads && (
        <GithubThreads items={threads} failed={snapshot.subsetStates?.notifications === 'failed'} />
      )}

      {tab === 'prs' && (
        <div className="flex flex-col gap-4">
          <PrListSection
            title="待我 Review 的 Pull Requests"
            emptyText="当前没有请求你审查的未合并 PR。"
            items={snapshot.reviewRequestedPrs}
          />
          <PrListSection
            title="我发起的活跃 Pull Requests"
            emptyText="当前没有由你发起的活跃 PR。"
            items={snapshot.authoredPrs}
          />
        </div>
      )}

      {tab === 'repos' && (
        <div className="grid gap-3 md:grid-cols-2">
          {snapshot.repos.length === 0 ? (
            <Card className="glass-surface col-span-full p-8 text-center text-xs text-muted-foreground">
              暂无关注仓库列表，可在连接器设置中配置重点仓库（owner/repo）。
            </Card>
          ) : (
            snapshot.repos.map((repo) => {
              const repoHref = safeWebsite(repo.htmlUrl);
              const ciHref = safeWebsite(repo.ciUrl ?? '') ?? repoHref;
              return (
                <Card key={repo.fullName} className="glass-surface flex flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <GitBranch className="size-4 shrink-0 text-indigo-500" />
                        <strong className="truncate text-sm font-semibold">{repo.fullName}</strong>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        默认分支 {repo.defaultBranch}
                        {repo.ciWorkflowName ? ` · 工作流 ${repo.ciWorkflowName}` : ''}
                      </div>
                    </div>
                    <CiBadge status={repo.ciStatus} />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                    <span className="text-muted-foreground tabular-nums">
                      Open Issues: {repo.openIssuesCount}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {ciHref && (
                        <a
                          href={ciHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-popover/75 px-2.5 text-xs hover:bg-popover"
                        >
                          Actions
                          <ArrowUpRight className="size-3" />
                        </a>
                      )}
                      {repoHref && (
                        <a
                          href={repoHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-popover/75 px-2.5 text-xs hover:bg-popover"
                        >
                          仓库
                          <ArrowUpRight className="size-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })
          )}
        </div>
      )}

      {tab === 'issues' && (
        <Card className="glass-surface flex flex-col gap-2 p-4">
          {snapshot.assignedIssues.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              当前没有分配给你的未关闭 Issue。
            </p>
          ) : (
            snapshot.assignedIssues.map((issue) => {
              const href = safeWebsite(issue.htmlUrl);
              return (
                <div
                  key={issue.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <CircleDot className="size-3.5 shrink-0 text-emerald-500" />
                      <strong className="truncate font-semibold text-foreground">{issue.title}</strong>
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {issue.repoFullName}#{issue.number} · 更新于{' '}
                      {new Date(issue.updatedAt).toLocaleDateString('zh-CN')}
                    </div>
                  </div>
                  {href && (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border bg-popover/80 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-popover"
                    >
                      打开 Issue
                      <ArrowUpRight className="size-3" />
                    </a>
                  )}
                </div>
              );
            })
          )}
        </Card>
      )}
    </div>
  );
}
