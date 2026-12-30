import { RefreshCw, Router } from 'lucide-react';
import type { SubscriptionTrafficSnapshot } from '@luypage/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorNotice } from './ui';

const GIB = 1024 ** 3;

function gib(bytes: number | null): string {
  return bytes === null ? '--' : `${(bytes / GIB).toFixed(2)} GiB`;
}

export function SubscriptionTrafficPanel({
  snapshot,
  error,
  pending,
  onRefresh,
}: {
  snapshot: SubscriptionTrafficSnapshot | null;
  error: unknown;
  pending: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card className="glass-surface p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-xl bg-cyan-500/12 text-cyan-600 dark:text-cyan-400">
            <Router className="size-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">订阅剩余流量</h2>
            <p className="text-[11px] text-muted-foreground">
              {snapshot ? `同步于 ${new Date(snapshot.fetchedAt).toLocaleString('zh-CN')}` : '读取 sub-store'}
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" disabled={pending} onClick={onRefresh}>
          <RefreshCw className={pending ? 'size-3.5 animate-spin' : 'size-3.5'} />刷新
        </Button>
      </div>
      <ErrorNotice error={error} />
      {!snapshot && pending ? (
        <p className="py-4 text-center text-sm text-muted-foreground">正在读取订阅流量…</p>
      ) : !snapshot ? null : snapshot.items.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">暂无订阅</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {snapshot.items.map(item => (
            <div key={item.name} className="rounded-xl border border-border/60 bg-background/35 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <strong className="truncate text-sm" title={item.name}>{item.name}</strong>
                {item.error ? <Badge variant="destructive">无法获取</Badge> : (
                  <span className="text-xs font-medium tabular-nums text-cyan-700 dark:text-cyan-300">
                    {item.remainingPercent!.toFixed(1)}%
                  </span>
                )}
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-cyan-500 transition-all"
                  style={{ width: `${Math.max(0, Math.min(100, item.remainingPercent ?? 0))}%` }}
                />
              </div>
              <p className="mt-2 text-xs tabular-nums text-muted-foreground">
                {item.error ? item.error : `剩余 ${gib(item.remainingBytes)} / ${gib(item.totalBytes)}`}
              </p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
