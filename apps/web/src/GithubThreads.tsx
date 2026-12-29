import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { GithubThread } from '@luypage/contracts';
import { Check, Inbox } from 'lucide-react';
import { useSession } from './session';
import { useCommand } from './api';
import { ErrorNotice, safeWebsite } from './ui';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
const reasons: Record<string, string> = {
  assign: '指派给我',
  author: '我发起的',
  comment: '参与讨论',
  review_requested: '请求审查',
  mention: '提及我',
  team_mention: '提及团队',
  subscribed: '关注',
  ci_activity: '构建动态',
};
export function GithubThreads({ items, failed }: { items: GithubThread[]; failed: boolean }) {
  const [repo, select] = useState('');
  const [filter, setFilter] = useState('全部');
  const { send, session } = useSession();
  const client = useQueryClient();
  const cmd = useCommand(send);
  const canRead = session.authMode !== 'mtls' || session.role === 'admin';
  const repos = [...new Set(items.map((i) => i.repository))].sort();
  const selected = repos.includes(repo) ? repo : '';
  const visible = items.filter(
    (i) => (!selected || selected === i.repository) && (filter === '全部' || filter === i.kind),
  );
  async function read(thread: GithubThread) {
    try {
      await cmd.execute('/api/integrations/github/notifications/' + thread.id + '/read', 'POST', {});
      await client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    } catch {
      /* ErrorNotice keeps the failed thread visible. */
    }
  }
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {['全部', 'PR', 'Issue', 'Actions', '其他'].map((k) => (
            <Button
              key={k}
              size="sm"
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
              variant={filter === k ? 'secondary' : 'ghost'}
            >
              {k}
            </Button>
          ))}
        </div>
        <select
          aria-label="按仓库筛选"
          className="max-w-full rounded-lg border bg-background px-3 py-2 text-xs"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">全部仓库</option>
          {repos.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </div>
      <ErrorNotice error={cmd.error} />
      <Card className="glass-surface divide-y gap-0 px-4 py-1">
        {!visible.length && (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Inbox size={18} />
            {failed ? '暂时无法读取通知' : items.length ? '没有符合筛选条件的未读通知' : '没有未读通知'}
          </p>
        )}
        {visible.map((item) => (
          <div key={item.id} className="flex flex-wrap items-center gap-3 py-4">
            <div className="min-w-0 flex-1 basis-52">
              <div className="flex flex-wrap items-center gap-2 break-all text-xs text-muted-foreground">
                <span className="font-semibold text-primary">{item.kind}</span>
                {item.repository} · {reasons[item.reason] ?? item.reason}
              </div>
              <a
                className="mt-1 block break-words text-sm font-semibold hover:underline"
                href={safeWebsite(item.url) ?? 'https://github.com/notifications'}
                target="_blank"
                rel="noreferrer"
              >
                {item.title}
              </a>
            </div>
            <time className="text-xs text-muted-foreground">
              {new Date(item.updatedAt).toLocaleString('zh-CN')}
            </time>
            {canRead && (
              <Button variant="outline" size="sm" disabled={cmd.pending} onClick={() => void read(item)}>
                <Check />
                标为已读
              </Button>
            )}
          </div>
        ))}
      </Card>
      <p className="text-xs text-muted-foreground">
        {canRead ? '标为已读会同步到 GitHub。' : '当前身份仅可查看，请使用管理员身份标记已读。'}
      </p>
    </div>
  );
}
