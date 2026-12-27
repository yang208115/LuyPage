import { useEffect, useMemo, useState } from 'react';
import { LoaderCircle, Plus, Search, Star, X } from 'lucide-react';
import type { Bookmark, HomepageFolder } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useBookmarks } from './data';
import { useSession } from './session';
import { BookmarkIcon, domainOf, ErrorNotice, Modal } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

type FilterTab = 'all' | 'pinned' | 'ungrouped' | string;

export function PinnedPickerModal({
  folders,
  counts,
  onAddNew,
  onClose,
}: {
  folders: HomepageFolder[];
  counts?: { active: number; pinned: number };
  onAddNew: () => void;
  onClose: () => void;
}) {
  const { session, send } = useSession();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<FilterTab>('all');
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(searchText.trim()), 150);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const query = useBookmarks(
    {
      groupId: filter === 'all' || filter === 'pinned' ? undefined : filter,
      pinned: filter === 'pinned' ? true : undefined,
      q: debouncedQ || undefined,
      sort: 'manual',
      limit: 50,
    },
    false,
    true,
  );

  const items = useMemo(
    () => [...new Map((query.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()],
    [query.data],
  );

  const groupNameById = useMemo(
    () => new Map(folders.map(folder => [folder.id, folder.name])),
    [folders],
  );

  async function togglePin(bookmark: Bookmark) {
    if (pendingIds.has(bookmark.id)) return;
    setError(null);
    setPendingIds(current => new Set([...current, bookmark.id]));
    try {
      await send(`/api/bookmarks/${encodeURIComponent(bookmark.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          url: bookmark.url,
          title: bookmark.title,
          note: bookmark.note,
          groupId: bookmark.groupId,
          tagIds: bookmark.tagIds,
          icon: bookmark.icon,
          pinned: !bookmark.pinned,
          version: bookmark.version,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['private', session.user.id] });
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('更新常用状态失败，请重试。'));
    } finally {
      setPendingIds(current => {
        const next = new Set(current);
        next.delete(bookmark.id);
        return next;
      });
    }
  }

  return (
    <Modal
      wide
      title="挑选常用网站"
      subtitle="按分组或关键词查找已有收藏，点击即可加入或移出主页「常用收藏」。"
      onClose={onClose}
    >
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="搜索收藏"
            placeholder="搜索标题、网址或备注…"
            value={searchText}
            onChange={event => setSearchText(event.target.value)}
            className="pl-9 pr-8"
          />
          {searchText && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchText('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="按分组筛选">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          onClick={() => setFilter('all')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors',
            filter === 'all'
              ? 'border-primary/40 bg-primary/12 font-semibold text-primary'
              : 'border-border bg-card/70 text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <span>全部</span>
          {counts && <span className="tabular-nums opacity-75">{counts.active}</span>}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={filter === 'pinned'}
          onClick={() => setFilter('pinned')}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors',
            filter === 'pinned'
              ? 'border-primary/40 bg-primary/12 font-semibold text-primary'
              : 'border-border bg-card/70 text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <Star className="size-3 fill-amber-400 text-amber-500" />
          <span>已设为常用</span>
          {counts && <span className="tabular-nums opacity-75">{counts.pinned}</span>}
        </button>

        {folders.map(folder => {
          const tabValue = folder.id ?? 'ungrouped';
          const active = filter === tabValue;
          const color = groupAccentColor(tabValue);
          return (
            <button
              key={tabValue}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(tabValue)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors',
                active
                  ? 'border-primary/40 bg-primary/12 font-semibold text-primary'
                  : 'border-border bg-card/70 text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
              <span className="max-w-28 truncate">{folder.name}</span>
              <span className="tabular-nums opacity-75">{folder.count}</span>
            </button>
          );
        })}
      </div>

      <ErrorNotice error={error || query.error} retry={() => void query.refetch()} />

      {query.isPending ? (
        <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" role="status">
          <LoaderCircle className="size-4 spin" />
          <span>正在加载收藏…</span>
        </div>
      ) : !items.length ? (
        <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
          {debouncedQ ? '没有找到匹配的收藏，换个关键词试试吧。' : filter === 'pinned' ? '还没有设为常用的网站。' : '该分组下暂无收藏。'}
        </div>
      ) : (
        <div className="grid max-h-[48vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {items.map(item => {
            const busy = pendingIds.has(item.id);
            const groupName = item.groupId ? groupNameById.get(item.groupId) : '未分组';
            return (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={item.pinned}
                onClick={() => void togglePin(item)}
                className={cn(
                  'flex items-center gap-3 rounded-xl border p-2.5 text-left transition-colors disabled:opacity-60',
                  item.pinned
                    ? 'border-primary/40 bg-primary/10 hover:bg-primary/15'
                    : 'border-border bg-card/70 hover:bg-accent/70',
                )}
              >
                <BookmarkIcon bookmark={item} className="size-9 rounded-xl" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate">{domainOf(item.url)}</span>
                    {(filter === 'all' || filter === 'pinned') && groupName && (
                      <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                        {groupName}
                      </Badge>
                    )}
                  </span>
                </span>
                <span className="shrink-0">
                  {busy ? (
                    <LoaderCircle className="size-4 spin text-primary" />
                  ) : (
                    <Star
                      className={cn(
                        'size-4 transition-colors',
                        item.pinned ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground/50',
                      )}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {query.hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetching ? '正在加载…' : '加载更多'}
          </Button>
        </div>
      )}

      <footer className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <Button variant="outline" onClick={onAddNew}>
          <Plus data-icon="inline-start" />
          新建网址并设为常用
        </Button>
        <Button onClick={onClose}>完成</Button>
      </footer>
    </Modal>
  );
}
