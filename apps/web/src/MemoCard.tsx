import { ArrowUpRight, Pin, Plus, StickyNote } from 'lucide-react';
import type { Memo } from '@luypage/contracts';
import { useHomepageMemos } from './data';
import { memoDisplayTitle, memoExcerpt } from './memo-markdown';
import { ErrorNotice } from './ui';
import { Button } from '@/components/ui/button';

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export function MemoCard({
  editing,
  title: customTitle,
  onlyPinned = false,
  onOpenAll,
  onCreate,
  onSelect,
}: {
  editing: boolean;
  title?: string;
  onlyPinned?: boolean;
  onOpenAll: () => void;
  onCreate: () => void;
  onSelect: (memo: Memo) => void;
}) {
  const query = useHomepageMemos(onlyPinned);
  const memos = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const heading = customTitle?.trim() || (onlyPinned ? '置顶备忘录' : '备忘录');

  return (
    <section className="home-memo home-tile glass-surface" aria-label={heading}>
      <header>
        <div className="home-memo-title">
          <StickyNote size={15} className="shrink-0 text-amber-500" />
          <h2>{heading}</h2>
          {total > 0 && <span className="home-memo-count tabular-nums">{total}</span>}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={editing}
            onClick={onCreate}
            className="h-auto px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground"
          >
            <Plus size={13} />
            记一笔
          </Button>
          <button type="button" disabled={editing} onClick={onOpenAll}>
            全部备忘录
            <ArrowUpRight size={14} />
          </button>
        </div>
      </header>

      <ErrorNotice error={query.error} retry={() => void query.refetch()} />

      {query.isPending ? (
        <p className="home-memo-status" role="status">正在读取备忘录…</p>
      ) : !query.error && !memos.length ? (
        <div className="home-memo-empty">
          <p>
            {onlyPinned
              ? '还没有置顶的备忘录，可将重要排障记录或笔记置顶显示在这里。'
              : '随手记下灵感、配置或常用片段，支持 Markdown 预览。'}
          </p>
          <button type="button" disabled={editing} onClick={onCreate}>
            <Plus size={14} />
            写第一条备忘录
          </button>
        </div>
      ) : (
        <div className="home-memo-list">
          {memos.map(memo => {
            const itemTitle = memoDisplayTitle(memo);
            const excerpt = memoExcerpt(memo.content, 88);
            return (
              <button
                key={memo.id}
                type="button"
                disabled={editing}
                onClick={() => onSelect(memo)}
                className="home-memo-item"
              >
                <div className="home-memo-item-head">
                  <span className="home-memo-item-title">
                    {memo.pinned && <Pin size={12} className="shrink-0 text-amber-500" aria-label="已置顶" />}
                    <span>{itemTitle}</span>
                  </span>
                  <time dateTime={memo.updatedAt}>{formatShortTime(memo.updatedAt)}</time>
                </div>
                {excerpt && <p className="home-memo-item-excerpt">{excerpt}</p>}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
