import { useState } from 'react';
import { Cloud, RefreshCw, Settings2 } from 'lucide-react';
import { CF_FREE_LIMITS, type CloudflareAccountUsage } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useSession } from './session';
import { useIntegrationsOverview } from './data';
import { useCommand } from './api';
import { ErrorNotice } from './ui';

const number = (n: number | null) =>
  n === null ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
function bytes(n: number | null) {
  if (n === null) return '—';
  const i = Math.max(0, Math.min(4, Math.floor(Math.log10(n || 1) / 3)));
  return number(n / 1000 ** i) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i];
}
function Trend({ values, hour, label }: { values: number[]; hour: number; label: string }) {
  const peak = Math.max(...values, 1);
  return (
    <div className="flex h-8 w-36 items-end gap-0.5" aria-label={label}>
      {values.map((v, i) => (
        <span
          key={i}
          title={i + ' 时 UTC · ' + number(v)}
          className="flex-1 rounded-sm bg-orange-500"
          style={{
            height: Math.max(6, (v / peak) * 100) + '%',
            opacity: i > hour ? 0.08 : v ? 1 : 0.28,
          }}
        />
      ))}
    </div>
  );
}
function Quota({ account }: { account: CloudflareAccountUsage }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {(Object.keys(CF_FREE_LIMITS) as (keyof typeof CF_FREE_LIMITS)[]).map((k) => {
        const { limit, title } = CF_FREE_LIMITS[k];
        const value = account.totals[k];
        const pct = value === null ? null : (value / limit) * 100;
        const fmt = k === 'storage' ? bytes : number;
        return (
          <Card className="glass-surface flex min-w-0 flex-col gap-2 p-4" key={k}>
            <p className="text-xs text-muted-foreground">{title}</p>
            <strong className="break-all text-xl tabular-nums">{fmt(value)}</strong>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              {pct !== null && (
                <div
                  style={{ width: Math.min(pct, 100) + '%' }}
                  className={
                    'h-full rounded-full ' +
                    (pct >= 95 ? 'bg-rose-500' : pct >= 80 ? 'bg-orange-500' : 'bg-sky-500')
                  }
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {pct === null
                ? '暂无可用数据'
                : number(pct) + '% · 剩余 ' + fmt(Math.max(0, limit - value!))}
            </p>
          </Card>
        );
      })}
    </div>
  );
}
const tabs = ['总览', 'Workers', 'D1', '域名'] as const;
export function CloudflareHubPage({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { session, send } = useSession(),
    client = useQueryClient(),
    overview = useIntegrationsOverview(),
    sync = useCommand(send);
  const [tab, setTab] = useState<(typeof tabs)[number]>('总览');
  const [accountId, select] = useState('');
  const conn = overview.data?.connections.find((c) => c.provider === 'cloudflare');
  const data = overview.data?.cloudflare;
  const accounts = data?.accounts ?? [];
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const hour = data ? new Date(data.fetchedAt).getUTCHours() : 0;
  const traffic = data?.traffic24h;
  const permissionProblems = account?.warnings?.filter((w) => w.includes('无权限')) ?? [];
  const message =
    permissionProblems.length === 3 &&
    accounts.length === 1 &&
    data?.subsetStates?.traffic24h === 'complete' &&
    !data.zonesTruncated
      ? '域名流量已同步。读取 Workers 和 D1 用量需要为当前令牌添加该账户的 Account Analytics Read 权限。'
      : conn?.lastError;
  const summary = tab === '总览';
  async function refresh() {
    try {
      await sync.execute('/api/integrations/connections/cloudflare/sync', 'POST', {});
    } catch {
      /* ErrorNotice shows the error */
    } finally {
      await Promise.all(
        ['integrations', 'inbox', 'global-search'].map((k) =>
          client.invalidateQueries({ queryKey: ['private', session.user.id, k] }),
        ),
      );
    }
  }
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold">
            <Cloud className="text-orange-500" />
            Cloudflare 云服务台
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            {data
              ? '上次同步 ' + new Date(data.fetchedAt).toLocaleString('zh-CN')
              : '连接后可查看域名和账户用量'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onOpenSettings}>
            <Settings2 />
            连接设置
          </Button>
          {conn?.enabled && (
            <Button size="sm" disabled={sync.pending} onClick={() => void refresh()}>
              <RefreshCw className={sync.pending ? 'spin' : ''} />
              同步
            </Button>
          )}
        </div>
      </header>
      <ErrorNotice error={sync.error ?? overview.error} />
      {overview.isPending && <p role="status">正在读取云服务…</p>}
      {!data && !overview.isPending && (
        <Card className="glass-surface p-6 text-sm">
          {conn?.lastError ||
            (conn?.enabled ? '请同步以读取最新数据' : '请在连接设置中启用 Cloudflare。')}
        </Card>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1 rounded-xl border bg-background/60 p-1">
              {tabs.map((t) => (
                <Button
                  size="sm"
                  key={t}
                  aria-pressed={t === tab}
                  variant={t === tab ? 'default' : 'ghost'}
                  onClick={() => setTab(t)}
                >
                  {t}
                </Button>
              ))}
            </div>
            {tab !== '域名' && accounts.length > 1 && (
              <select
                aria-label="Cloudflare 账户"
                className="max-w-full rounded-lg border bg-background p-2 text-sm"
                value={account?.id}
                onChange={(e) => select(e.target.value)}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {message && (
            <p
              role="status"
              className="rounded-xl border border-amber-500/30 bg-amber-400/10 p-3 text-xs leading-5"
            >
              {message}
            </p>
          )}
          {tab !== '域名' &&
            (account ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-1">
                  <h2 className="text-sm font-semibold">
                    {account.name} · {data.fetchedAt.slice(0, 10)} UTC
                  </h2>
                  <span className="text-xs text-muted-foreground">
                    按免费方案估算 · 每日 UTC 00:00 重置 · 存储取最近 24 小时内最新小时峰值
                  </span>
                </div>
                {summary && <Quota account={account} />}
                {tab === 'Workers' && (
                  <Card className="glass-surface gap-0 overflow-x-auto p-4">
                    <h2 className="mb-3 text-sm font-semibold">今日有调用的 Workers</h2>
                    {!account.workers?.length ? (
                      <p className="py-4 text-sm">
                        {account.workers ? '今日暂无调用记录' : '暂时无法读取 Workers 分析'}
                      </p>
                    ) : (
                      <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
                        <thead>
                          <tr>
                            {['Worker', '请求', '错误率', '累计 CPU', '每小时请求 · UTC'].map((x) => (
                              <th key={x} className="py-3 pr-5">
                                {x}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {account.workers.map((w) => (
                            <tr key={w.name} className="border-t">
                              <td className="py-4 pr-4 font-medium">{w.name}</td>
                              <td>{number(w.requests)}</td>
                              <td>
                                {w.requests ? number((w.errors / w.requests) * 100) + '%' : '—'} ·{' '}
                                {number(w.errors)} 次
                              </td>
                              <td>{number(w.cpuMs)} ms</td>
                              <td>
                                <Trend values={w.hourly} hour={hour} label="每小时请求" />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </Card>
                )}
                {tab === 'D1' && (
                  <Card className="glass-surface gap-0 overflow-x-auto p-4">
                    <h2 className="mb-3 text-sm font-semibold">D1 数据库</h2>
                    {!account.databases.length ? (
                      <p className="py-4 text-sm">
                        {account.totals.reads === null ? '暂时无法读取 D1 分析' : '暂无数据库活动'}
                      </p>
                    ) : (
                      <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
                        <thead>
                          <tr>
                            {['数据库', '读取行数', '写入行数', '存储', '每小时读写行数 · UTC'].map(
                              (x) => (
                                <th key={x} className="py-3 pr-5">
                                  {x}
                                </th>
                              ),
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {account.databases.map((d) => (
                            <tr key={d.id} className="border-t">
                              <td className="py-4 pr-4 font-medium" title={d.id}>
                                {d.name}
                              </td>
                              <td>{number(d.rowsRead)}</td>
                              <td>{number(d.rowsWritten)}</td>
                              <td>{bytes(d.bytes)}</td>
                              <td>
                                {d.rowsRead === null ? (
                                  '—'
                                ) : (
                                  <Trend values={d.hourly} hour={hour} label="每小时读写行数" />
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </Card>
                )}
              </>
            ) : (
              <p className="text-sm">尚未识别账户，请同步或在连接设置填写账户 ID。</p>
            ))}
          {(summary || tab === '域名') && (
            <Card className="glass-surface flex flex-col gap-4 p-5">
              <h2 className="text-sm font-semibold">
                全部域名 · 近 24 小时{' '}
                {data.subsetStates?.traffic24h === 'failed' ? '（上次成功数据）' : ''}
              </h2>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {[
                  ['HTTP 请求', number(traffic?.requests ?? null)],
                  ['流量', bytes(traffic?.bytes ?? null)],
                  [
                    '缓存流量占比',
                    traffic?.cacheHitPercent != null ? number(traffic.cacheHitPercent) + '%' : '—',
                  ],
                  ['威胁数', number(traffic?.threats ?? null)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <div className="text-xs text-muted-foreground">{label}</div>
                    <strong className="text-lg">{value}</strong>
                  </div>
                ))}
              </div>
              <div className="divide-y border-t">
                {data.zones.map((z) => (
                  <div className="flex items-center gap-2 py-3 text-xs" key={z.id}>
                    <span
                      className={
                        'size-2 rounded-full ' +
                        (z.status === 'active' ? 'bg-emerald-500' : 'bg-amber-500')
                      }
                    />
                    <strong className="mr-auto break-all">{z.name}</strong>
                    {z.planName} · {z.status === 'active' ? '正常' : z.status}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
