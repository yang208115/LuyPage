import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowUpRight, PlugZap, RefreshCw, Settings2 } from 'lucide-react';
import type { ServiceConnection, Sub2apiSnapshot } from '@luypage/contracts';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import { useCommand } from './api';
import { computeSnapshotStaleNotice } from './data';
import { useSession } from './session';
import { ErrorNotice, safeWebsite } from './ui';

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const statusLabels = new Map([
  ['active', '正常'], ['inactive', '已停用'], ['error', '异常'],
  ['rate_limited', '限流'], ['overloaded', '过载'], ['paused', '暂停调度'],
]);

function AccountList({ items }: { items: NonNullable<Sub2apiSnapshot['accountList']> }) {
  const [query, setQuery] = useState('');
  const [issuesOnly, setIssuesOnly] = useState(false);
  const visible = items.filter(item => {
    if (issuesOnly && item.status === 'active') return false;
    return `${item.name} ${item.platform} ${statusLabels.get(item.status) ?? item.status}`
      .toLowerCase().includes(query.trim().toLowerCase());
  });
  return (
    <Card className="glass-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Input
          aria-label="搜索账号"
          placeholder="搜索账号、平台或状态"
          className="h-8 w-full sm:w-64"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={issuesOnly} onChange={e => setIssuesOnly(e.target.checked)} />
          隐藏正常账号
        </label>
      </div>
      <ul className="max-h-96 divide-y divide-border/60 overflow-y-auto">
        {visible.map(item => (
          <li key={item.id} className="flex items-center gap-2 py-3 text-sm">
            <strong className="min-w-0 truncate" title={item.name}>{item.name}</strong>
            <Badge variant="outline">{item.platform}</Badge>
            <span className={cn('ml-auto shrink-0 text-xs font-medium',
              item.status === 'active' ? 'text-emerald-700 dark:text-emerald-400'
                : item.status === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400',
            )}>{statusLabels.get(item.status) ?? item.status}</span>
          </li>
        ))}
      </ul>
      {!visible.length && <p className="py-5 text-center text-sm text-muted-foreground">
        {items.length ? '没有符合条件的账号' : '暂无可见账号'}
      </p>}
    </Card>
  );
}

function ModelUsage({ models }: { models: NonNullable<Sub2apiSnapshot['models']> }) {
  return (
    <Card className="glass-surface p-4">
      <p className="mb-3 text-xs text-muted-foreground">{models.startDate} 至 {models.endDate}</p>
      <div className="max-h-96 overflow-auto">
        <table className="w-full text-right text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr><th className="text-left">模型</th><th>请求</th><th>Tokens</th><th>实际扣费</th></tr>
          </thead>
          <tbody>
            {models.items.map(row => (
              <tr key={row.model} className="border-t border-border/60">
                <th className="max-w-28 break-all py-3 pr-2 text-left">{row.model}</th>
                <td>{row.requests.toLocaleString()}</td>
                <td title={row.tokens.toLocaleString()}>{compact.format(row.tokens)}</td>
                <td>${row.actualCost.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!models.items.length && <p className="py-5 text-center text-sm">该时段暂无模型调用</p>}
    </Card>
  );
}

export function Sub2apiHubPage({
  connection, snapshot, onOpenSettings, onOpenCommandPalette, onNotify,
}: {
  connection?: ServiceConnection;
  snapshot: Sub2apiSnapshot | null;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  onNotify: (message: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const sync = useCommand(send);
  const [tab, setTab] = useState<'accounts' | 'models'>('accounts');

  async function refresh() {
    if (sync.pending) return;
    try {
      const result = await sync.execute<{ connection: ServiceConnection }>(
        '/api/integrations/connections/sub2api/sync', 'POST', {},
      );
      onNotify(result.connection.lastError ?? '已同步 Sub2API 全站用量与账号状态');
    } catch {
      // The command error is displayed inline, alongside any retained snapshot.
    } finally {
      await client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    }
  }

  const syncButton = connection?.enabled && (
    <Button variant="outline" size="sm" disabled={sync.pending} onClick={() => void refresh()}>
      <RefreshCw className={sync.pending ? 'size-3.5 spin' : 'size-3.5'} />同步
    </Button>
  );
  if (!snapshot) {
    return (
      <Card className="glass-surface flex flex-col items-center gap-4 p-8 text-center">
        <PlugZap className="size-10 text-violet-500" />
        <h1 className="text-lg font-bold">{connection ? 'Sub2API 暂无数据' : '尚未连接 Sub2API'}</h1>
        <p className="text-sm text-muted-foreground">
          {connection?.lastError || '配置站点地址和管理员 API Key，即可查看全站用量、模型扣费和账号状态。'}
        </p>
        <ErrorNotice error={sync.error} />
        <div className="flex items-center gap-2">{syncButton}<Button onClick={onOpenSettings}>打开连接器设置</Button></div>
      </Card>
    );
  }

  const { stats, accounts, trend, models, accountList } = snapshot;
  const url = safeWebsite(snapshot.browserUrl);
  const stale = computeSnapshotStaleNotice(snapshot.fetchedAt, connection);
  const peak = Math.max(1, ...(trend ?? []).map(day => day.requests));
  const metrics = [
    ['今日实际扣费', `$${stats.todayActualCost.toFixed(4)}`, `标准计费 $${stats.todayCost.toFixed(4)}`],
    ['今日请求', stats.todayRequests.toLocaleString(), `累计 ${compact.format(stats.totalRequests)} 次`],
    ['今日 Tokens', compact.format(stats.todayTokens), `累计 ${compact.format(stats.totalTokens)} Tokens`],
    ['正常账号', `${accounts.normal} / ${accounts.total}`,
      `异常 ${accounts.error} · 限流 ${accounts.limited} · 过载 ${accounts.overloaded}`],
  ] as const;

  return (
    <div className="flex min-w-0 flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight">Sub2API 全站用量与账号状态</h1>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {connection?.name ?? snapshot.connectionName} · {new Date(snapshot.fetchedAt).toLocaleString('zh-CN')} 同步
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button className="hidden sm:inline-flex" variant="outline" size="sm" onClick={onOpenCommandPalette}>
            全局命令<Kbd>⌘K</Kbd>
          </Button>
          {syncButton}
          <Button variant="outline" size="icon-sm" aria-label="Sub2API 连接设置" onClick={onOpenSettings}>
            <Settings2 />
          </Button>
          {url && <a href={url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
            Sub2API 控制台 <ArrowUpRight className="size-3.5" />
          </a>}
        </div>
      </header>
      <ErrorNotice error={sync.error} />
      {(connection?.lastError || stale || stats.stale) && (
        <p role="status" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {[stale, stats.stale && '上游统计有延迟', connection?.lastError].filter(Boolean).join(' · ')}
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {metrics.map(([label, value, detail]) => (
          <Card className="glass-surface grid content-start gap-1 p-3 tabular-nums sm:p-4" key={label}>
            <span className="text-xs text-muted-foreground">{label}</span>
            <strong className="break-all text-lg sm:text-xl">{value}</strong>
            <span className="text-[11px] text-muted-foreground sm:text-xs">{detail}</span>
          </Card>
        ))}
      </div>
      <Card className="glass-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <h2 className="flex items-center gap-1.5 font-semibold">
            <Activity className="size-4 text-violet-500" />每日请求量
          </h2>
          <span className="text-muted-foreground">
            今日活跃用户 {stats.activeUsers} / {stats.totalUsers}
            {stats.rpm !== null && ` · ${stats.rpm} RPM`}
            {stats.tpm !== null && ` · ${compact.format(stats.tpm)} TPM`}
          </span>
        </div>
        {trend?.length ? (
          <div className="mt-4 flex items-end gap-1.5 sm:gap-3">
            {trend.map(day => (
              <div key={day.date} className="min-w-0 flex-1 text-center text-[10px] tabular-nums sm:text-xs"
                title={`${day.date} · ${day.requests} 次请求 · ${day.tokens} Tokens`}>
                {compact.format(day.requests)}
                <div className="my-1 rounded-t-md bg-violet-500/75"
                  style={{ height: Math.max(2, day.requests / peak * 64) }} />
                <span className="text-muted-foreground">{day.date.slice(5).replace('-', '/')}</span>
              </div>
            ))}
          </div>
        ) : <p className="py-4 text-center text-xs">{trend ? '暂无请求记录' : '请求趋势暂不可用'}</p>}
      </Card>

      <div className="flex gap-2" role="group" aria-label="Sub2API 明细">
        <Button size="sm" variant={tab === 'accounts' ? 'default' : 'secondary'} aria-pressed={tab === 'accounts'} onClick={() => setTab('accounts')}>
          账号状态{accountList && ` (${accountList.length})`}
        </Button>
        <Button size="sm" variant={tab === 'models' ? 'default' : 'secondary'} aria-pressed={tab === 'models'} onClick={() => setTab('models')}>
          模型用量{models && ` (${models.items.length})`}
        </Button>
      </div>
      {tab === 'accounts'
        ? accountList ? <AccountList items={accountList} /> : <p className="text-sm">账号明细暂不可用，请检查账号读取权限。</p>
        : models ? <ModelUsage models={models} /> : <p className="text-sm">模型用量暂不可用。</p>}
    </div>
  );
}
