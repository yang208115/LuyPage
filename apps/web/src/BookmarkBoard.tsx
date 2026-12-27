import type { CSSProperties, ReactNode } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpRight, ArrowUpToLine, Check, ChevronDown, ChevronRight, GripVertical,
  MoreHorizontal, Pencil, Plus, RotateCcw, Star, Trash2,
} from 'lucide-react';
import type { Bookmark, Group, LayoutIndex, LayoutOperation } from '@luypage/contracts';
import { BookmarkIcon, domainOf, safeWebsite } from './ui';
import { relativePlacement, type MoveDirection } from './layout';
import { isContextMenuKey, useContextMenu, type ContextMenuItem } from './ContextMenu';
import { bookmarkMenuItems } from './bookmark-context-menu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

export interface CardActions {
  editing?: boolean;
  locked?: boolean;
  selecting?: boolean;
  selected: Set<string>;
  trash?: boolean;
  onSelect: (bookmark: Bookmark) => void;
  onEdit: (bookmark: Bookmark) => void;
  onPin: (bookmark: Bookmark) => void;
  onTrash: (bookmark: Bookmark) => void;
  onRestore: (bookmark: Bookmark) => void;
  onDelete: (bookmark: Bookmark) => void;
}

export function BookmarkCard({ bookmark, actions, handle, controls }: {
  bookmark: Bookmark;
  actions: CardActions;
  handle?: ReactNode;
  controls?: ReactNode;
}) {
  const menu = useContextMenu();
  const menuItems: ContextMenuItem[] = actions.trash
    ? [
        { label: '恢复收藏', icon: RotateCcw, run: () => actions.onRestore(bookmark) },
        { label: '永久删除', icon: Trash2, danger: true, divider: true, run: () => actions.onDelete(bookmark) },
      ]
    : bookmarkMenuItems(
        bookmark,
        action => (action === 'edit' ? actions.onEdit(bookmark) : action === 'pin' ? actions.onPin(bookmark) : actions.onTrash(bookmark)),
        menu.notify,
        actions.locked,
      );
  const selected = actions.selected.has(bookmark.id);
  const domain = domainOf(bookmark.url);
  const content = (
    <div className="flex w-full min-w-0 items-center gap-3">
      <BookmarkIcon bookmark={bookmark} className="size-[46px] rounded-[13px]" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <strong className="truncate text-[14px] font-semibold text-foreground" title={bookmark.title}>
          {bookmark.title}
        </strong>
        <span className="truncate text-xs text-muted-foreground" title={domain}>
          {domain}
        </span>
      </div>
    </div>
  );
  const href = safeWebsite(bookmark.url);

  return (
    <article
      className={cn(
        'bookmark-card glass-surface group/card relative flex h-full min-w-0 flex-col rounded-[18px] transition-[transform,background-color,box-shadow,border-color,--gl] duration-200',
        selected
          ? 'is-selected border-primary/70 ring-2 ring-primary/25'
          : 'hover:-translate-y-0.5 hover:bg-popover/90 active:scale-[0.985]',
        actions.editing && 'is-editing border-dashed hover:translate-y-0',
      )}
      onContextMenu={event => {
        if (!actions.editing && !actions.selecting) menu.open(event, bookmark.title, menuItems);
      }}
      onKeyDown={event => {
        if (!actions.editing && !actions.selecting && isContextMenuKey(event)) menu.open(event, bookmark.title, menuItems);
      }}
    >
      {actions.selecting ? (
        <button
          type="button"
          className="flex flex-1 items-center gap-2.5 rounded-[18px] p-3 text-left"
          aria-pressed={selected}
          aria-label={`选择${bookmark.title}`}
          onClick={() => actions.onSelect(bookmark)}
        >
          <span
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded border',
              selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card',
            )}
          >
            {selected && <Check size={12} />}
          </span>
          {content}
        </button>
      ) : actions.editing || actions.trash || !href ? (
        <div className="flex flex-1 items-center p-3">{content}</div>
      ) : (
        <a
          className="flex flex-1 items-center rounded-[18px] p-3 pr-14 no-underline"
          href={href}
          target="_blank"
          rel="noreferrer"
          title={`${bookmark.title}\n${bookmark.url}`}
        >
          {content}
        </a>
      )}

      {actions.editing ? (
        <>
          <div className="absolute right-2 top-2">{handle}</div>
          {controls}
        </>
      ) : actions.trash ? (
        <div className="flex items-center justify-end gap-1.5 border-t border-border/70 px-3 py-2">
          <Button variant="outline" size="sm" className="h-7 rounded-lg px-2.5 text-xs" onClick={() => actions.onRestore(bookmark)}>
            <RotateCcw data-icon="inline-start" />
            恢复
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-lg px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
            aria-label={`永久删除${bookmark.title}`}
            onClick={() => actions.onDelete(bookmark)}
          >
            <Trash2 data-icon="inline-start" />
            永久删除
          </Button>
        </div>
      ) : !actions.selecting && (
        <>
          <button
            type="button"
            aria-label={bookmark.pinned ? `取消常用${bookmark.title}` : `设为常用${bookmark.title}`}
            title={bookmark.pinned ? '取消常用' : '设为常用'}
            onClick={() => actions.onPin(bookmark)}
            className={cn(
              'absolute right-2.5 bottom-2 z-10 grid size-6 place-items-center rounded-md transition-colors hover:bg-accent',
              bookmark.pinned ? 'text-amber-500' : 'text-muted-foreground/45 hover:text-amber-500',
            )}
          >
            <Star size={14} className={bookmark.pinned ? 'fill-amber-400 text-amber-500' : undefined} />
          </button>
          <details className="card-menu card-hover-actions absolute right-2 top-2 z-10">
            <summary
              aria-label={`${bookmark.title}的更多操作`}
              className="grid size-[26px] list-none place-items-center rounded-lg bg-popover/80 text-muted-foreground shadow-2xs transition-colors hover:bg-popover hover:text-foreground"
            >
              <MoreHorizontal size={15} />
            </summary>
            <div className="glass-surface absolute right-0 top-7 z-20 flex w-36 flex-col gap-0.5 rounded-xl p-1.5 text-popover-foreground">
              <button
                type="button"
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent"
                onClick={() => actions.onEdit(bookmark)}
              >
                <Pencil size={13} />
                编辑收藏
              </button>
              <button
                type="button"
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent"
                onClick={() => actions.onPin(bookmark)}
              >
                <Star size={13} />
                {bookmark.pinned ? '取消常用' : '设为常用'}
              </button>
              <button
                type="button"
                className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-destructive/10"
                onClick={() => actions.onTrash(bookmark)}
              >
                <Trash2 size={13} />
                移入回收站
              </button>
            </div>
          </details>
        </>
      )}
    </article>
  );
}

function MoveButtons({ ids, id, label, onMove, disabled }: {
  ids: string[];
  id: string;
  label: string;
  onMove: (direction: MoveDirection) => void;
  disabled?: boolean;
}) {
  const buttons = [
    { value: 'start', label: '移至最前', icon: ArrowUpToLine },
    { value: 'previous', label: '前移', icon: ArrowUp },
    { value: 'next', label: '后移', icon: ArrowDown },
    { value: 'end', label: '移至最后', icon: ArrowDownToLine },
  ] as const;
  return (
    <div className="flex flex-wrap gap-1">
      {buttons.map(({ value, label: actionLabel, icon: Icon }) => (
        <Button
          key={value}
          variant="ghost"
          size="icon-sm"
          className="size-7"
          title={actionLabel}
          aria-label={`${label}${actionLabel}`}
          disabled={disabled || !relativePlacement(ids, id, value)}
          onClick={() => onMove(value)}
        >
          <Icon />
        </Button>
      ))}
    </div>
  );
}

function SortableCard({ bookmark, actions, kind, groupId, index, groups, onMove }: {
  bookmark: Bookmark;
  actions: CardActions;
  kind: 'bookmark' | 'pinned';
  groupId: string | null;
  index: LayoutIndex;
  groups: Group[];
  onMove: (operation: LayoutOperation) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: `${kind}:${bookmark.id}`,
    disabled: !actions.editing || actions.locked,
    data: { kind, id: bookmark.id, groupId },
  });
  const ids = kind === 'pinned' ? index.pinnedOrder : index.groups.find(group => group.groupId === groupId)?.bookmarkIds ?? [];
  function move(direction: MoveDirection) {
    const placement = relativePlacement(ids, bookmark.id, direction);
    if (placement) {
      onMove(kind === 'pinned' ? { type: 'pinned', id: bookmark.id, placement } : { type: 'bookmark', id: bookmark.id, groupId, placement });
    }
  }
  return (
    <div
      ref={setNodeRef}
      className={cn('min-w-0', isDragging && 'z-20 opacity-60')}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <BookmarkCard
        bookmark={bookmark}
        actions={actions}
        handle={
          <Button
            ref={setActivatorNodeRef}
            variant="ghost"
            size="icon-sm"
            className="size-7 cursor-grab touch-none text-muted-foreground"
            {...attributes}
            {...listeners}
            aria-label={`拖动${bookmark.title}${kind === 'pinned' ? '的常用入口' : ''}`}
            disabled={actions.locked}
          >
            <GripVertical />
          </Button>
        }
        controls={
          <details className="order-controls border-t border-border px-3 py-2 text-xs">
            <summary className="flex list-none items-center gap-1.5 font-medium text-muted-foreground">
              <span>调整位置</span>
              <span className="ml-auto tabular-nums">{ids.indexOf(bookmark.id) + 1}/{ids.length}</span>
              <ChevronDown size={13} />
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              <MoveButtons ids={ids} id={bookmark.id} label={bookmark.title} onMove={move} disabled={actions.locked} />
              {kind === 'bookmark' && (
                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                  <span>移动到分组</span>
                  <NativeSelect
                    aria-label={`将${bookmark.title}移动到分组`}
                    value={groupId ?? ''}
                    disabled={actions.locked}
                    className="h-8 text-xs"
                    onChange={event =>
                      onMove({
                        type: 'bookmark',
                        id: bookmark.id,
                        groupId: event.target.value || null,
                        placement: { edge: 'end' },
                      })
                    }
                  >
                    <option value="">未分组</option>
                    {groups.map(group => (
                      <option value={group.id} key={group.id}>{group.name}</option>
                    ))}
                  </NativeSelect>
                </label>
              )}
            </div>
          </details>
        }
      />
    </div>
  );
}

function GroupSection({ groupId, name, index, groups, records, actions, collapsed, onCollapse, onMove, onAdd, onLoadMore, hasMore }: {
  groupId: string | null;
  name: string;
  index: LayoutIndex;
  groups: Group[];
  records: Map<string, Bookmark>;
  actions: CardActions;
  collapsed: boolean;
  onCollapse: () => void;
  onMove: (operation: LayoutOperation) => void;
  onAdd: () => void;
  onLoadMore: () => void;
  hasMore: boolean;
}) {
  const sort = useSortable({
    id: `group:${groupId ?? 'ungrouped'}`,
    disabled: !actions.editing || groupId === null || actions.locked,
    data: { kind: 'group', id: groupId },
  });
  const drop = useDroppable({
    id: `drop:${groupId ?? 'ungrouped'}`,
    disabled: !actions.editing || actions.locked,
    data: { kind: 'drop', groupId },
  });
  const ids = index.groups.find(group => group.groupId === groupId)?.bookmarkIds ?? [];
  const loaded = ids.flatMap(id => {
    const value = records.get(id);
    return value ? [value] : [];
  });

  function moveGroup(direction: MoveDirection) {
    if (!groupId) return;
    const placement = relativePlacement(index.groupOrder, groupId, direction);
    if (placement) onMove({ type: 'group', id: groupId, placement });
  }

  return (
    <section
      ref={sort.setNodeRef}
      className={cn('bookmark-section flex flex-col gap-3', drop.isOver && 'drop-over', sort.isDragging && 'opacity-60')}
      style={{ transform: CSS.Transform.toString(sort.transform), transition: sort.transition }}
    >
      <header className="flex items-center gap-2 pb-1">
        {actions.editing && groupId && (
          <Button
            ref={sort.setActivatorNodeRef}
            variant="ghost"
            size="icon-sm"
            className="size-7 cursor-grab touch-none text-muted-foreground"
            {...sort.attributes}
            {...sort.listeners}
            aria-label={`拖动分组${name}`}
            disabled={actions.locked}
          >
            <GripVertical />
          </Button>
        )}
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 text-left text-sm font-semibold text-foreground hover:text-primary"
          aria-expanded={!collapsed}
          onClick={onCollapse}
          disabled={actions.locked}
        >
          <span
            className="size-[9px] shrink-0 rounded-full"
            style={{
              backgroundColor: groupAccentColor(groupId ?? 'ungrouped'),
              boxShadow: `0 0 0 3px color-mix(in srgb, ${groupAccentColor(groupId ?? 'ungrouped')} 18%, transparent)`,
            }}
            aria-hidden="true"
          />
          <h2 className="truncate text-sm font-semibold">{name}</h2>
          <Badge variant="secondary" className="rounded-full px-2 text-[11px] tabular-nums">{ids.length}</Badge>
          {collapsed ? <ChevronRight className="size-4 text-muted-foreground" /> : <ChevronDown className="size-4 text-muted-foreground" />}
        </button>
        <div className="ml-auto flex items-center gap-1">
          {actions.editing && groupId ? (
            <MoveButtons ids={index.groupOrder} id={groupId} label={`分组${name}`} onMove={moveGroup} disabled={actions.locked} />
          ) : (
            !actions.editing && (
              <Button variant="ghost" size="icon-sm" className="size-7 text-muted-foreground" aria-label={`添加收藏到${name}`} onClick={onAdd}>
                <Plus />
              </Button>
            )
          )}
        </div>
      </header>
      <div ref={drop.setNodeRef} className={actions.editing ? 'group-drop-zone min-h-20' : ''}>
        {collapsed ? (
          actions.editing && (
            <div className="empty-drop flex min-h-20 items-center justify-center rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
              拖到这里展开并移入“{name}”
            </div>
          )
        ) : (
          <>
            <SortableContext items={ids.map(id => `bookmark:${id}`)} strategy={rectSortingStrategy}>
              <div className="card-grid">
                {loaded.map(bookmark => (
                  <SortableCard
                    key={bookmark.id}
                    bookmark={bookmark}
                    actions={actions}
                    kind="bookmark"
                    groupId={groupId}
                    index={index}
                    groups={groups}
                    onMove={onMove}
                  />
                ))}
              </div>
            </SortableContext>
            {!ids.length && (
              <div className="empty-drop flex min-h-20 flex-wrap items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/40 p-4 text-xs text-muted-foreground">
                {actions.editing ? (
                  '拖动卡片到这里，放入这个分组'
                ) : (
                  <>
                    <span>这个分组还没有网站。</span>
                    <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onAdd}>
                      <Plus data-icon="inline-start" />
                      添加收藏
                    </Button>
                  </>
                )}
              </div>
            )}
            {loaded.length < ids.length && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-xs text-muted-foreground">
                <span>已展示 {loaded.length} / {ids.length} 条；排序包含尚未加载的收藏</span>
                {hasMore && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onLoadMore}>
                    加载更多收藏
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const collisionDetection: CollisionDetection = args => {
  const kind = args.active.data.current?.kind;
  const droppableContainers = args.droppableContainers.filter(container => {
    const target = container.data.current?.kind;
    return kind === 'group'
      ? target === 'group' && container.data.current?.id !== null
      : kind === 'pinned'
        ? target === 'pinned'
        : target === 'bookmark' || target === 'drop';
  });
  const filtered = { ...args, droppableContainers };
  const hits = pointerWithin(filtered);
  if (hits.length) {
    const cards = hits.filter(hit => droppableContainers.find(container => container.id === hit.id)?.data.current?.kind !== 'drop');
    return cards.length ? cards : hits;
  }
  return args.pointerCoordinates ? [] : closestCenter(filtered);
};

export function BookmarkBoard({
  index,
  groups,
  records,
  actions,
  onMove,
  onCollapse,
  onAdd,
  onLoadMore,
  hasMore,
  onPinnedMore,
  hasPinnedMore,
  collapsedOverride,
}: {
  index: LayoutIndex;
  groups: Group[];
  records: Bookmark[];
  actions: CardActions;
  onMove: (operation: LayoutOperation) => void;
  onCollapse: (id: string) => void;
  onAdd: (groupId: string | null) => void;
  onLoadMore: () => void;
  hasMore: boolean;
  onPinnedMore: () => void;
  hasPinnedMore: boolean;
  collapsedOverride?: string[];
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 7 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const byId = new Map(records.map(bookmark => [bookmark.id, bookmark]));
  const groupsById = new Map(groups.map(group => [group.id, group]));
  const collapsed = collapsedOverride ?? index.preferences.collapsedGroupIds;
  const preferences = index.preferences;
  const style = {
    '--desktop-cols': preferences.desktopColumns === 'auto' ? 5 : preferences.desktopColumns,
    '--mobile-cols': preferences.mobileColumns === 'auto' ? 2 : preferences.mobileColumns,
  } as CSSProperties;

  function finish(event: DragEndEvent) {
    if (!actions.editing || actions.locked || !event.over || event.active.id === event.over.id) return;
    const source = event.active.data.current;
    const target = event.over.data.current;
    if (!source || !target || typeof source.id !== 'string') return;
    if (source.kind === 'group' && target.kind === 'group' && typeof target.id === 'string') {
      const after = index.groupOrder.indexOf(source.id) < index.groupOrder.indexOf(target.id);
      onMove({ type: 'group', id: source.id, placement: after ? { afterId: target.id } : { beforeId: target.id } });
    } else if (source.kind === 'pinned' && target.kind === 'pinned' && typeof target.id === 'string') {
      const after = index.pinnedOrder.indexOf(source.id) < index.pinnedOrder.indexOf(target.id);
      onMove({ type: 'pinned', id: source.id, placement: after ? { afterId: target.id } : { beforeId: target.id } });
    } else if (source.kind === 'bookmark' && (target.kind === 'bookmark' || target.kind === 'drop')) {
      const targetGroup = typeof target.groupId === 'string' ? target.groupId : null;
      const ids = index.groups.find(group => group.groupId === targetGroup)?.bookmarkIds ?? [];
      if (target.kind === 'drop') {
        onMove({ type: 'bookmark', id: source.id, groupId: targetGroup, placement: { edge: 'end' } });
      } else if (typeof target.id === 'string') {
        const after = source.groupId === targetGroup && ids.indexOf(source.id) < ids.indexOf(target.id);
        onMove({ type: 'bookmark', id: source.id, groupId: targetGroup, placement: after ? { afterId: target.id } : { beforeId: target.id } });
      }
    }
  }

  return (
    <div
      className={cn(
        'board flex flex-col gap-8',
        `density-${preferences.density}`,
        `desktop-${preferences.desktopColumns}`,
        `mobile-${preferences.mobileColumns}`,
      )}
      style={style}
    >
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragEnd={finish}
        accessibility={{
          screenReaderInstructions: { draggable: '按空格开始拖动，方向键移动，空格放下，Escape 取消。也可使用卡片的调整位置按钮。' },
        }}
        onDragOver={({ active, over }) => {
          const target = over?.data.current;
          if (active.data.current?.kind === 'bookmark' && typeof target?.groupId === 'string' && collapsed.includes(target.groupId) && !actions.locked) {
            onCollapse(target.groupId);
          }
        }}
      >
        {index.pinnedOrder.length > 0 && (
          <section className="bookmark-section flex flex-col gap-3">
            <header className="flex items-center gap-2 pb-1">
              <Star size={15} className="fill-amber-400 text-amber-500" />
              <h2 className="text-sm font-semibold text-foreground">常用收藏</h2>
              <Badge variant="secondary" className="rounded-full px-2 text-[11px] tabular-nums">{index.pinnedOrder.length}</Badge>
              <span className="ml-auto text-xs text-muted-foreground">同步显示在主页常用区</span>
            </header>
            <SortableContext items={index.pinnedOrder.map(id => `pinned:${id}`)} strategy={rectSortingStrategy}>
              <div className="card-grid">
                {index.pinnedOrder.flatMap(id => {
                  const bookmark = byId.get(id);
                  return bookmark
                    ? [
                        <SortableCard
                          key={id}
                          bookmark={bookmark}
                          actions={actions}
                          kind="pinned"
                          groupId={bookmark.groupId}
                          index={index}
                          groups={groups}
                          onMove={onMove}
                        />,
                      ]
                    : [];
                })}
              </div>
            </SortableContext>
            {hasPinnedMore && (
              <div className="flex justify-center">
                <Button variant="link" size="sm" onClick={onPinnedMore}>加载更多常用收藏</Button>
              </div>
            )}
          </section>
        )}
        <SortableContext items={index.groupOrder.map(id => `group:${id}`)} strategy={verticalListSortingStrategy}>
          {[...index.groupOrder, null].map(groupId => (
            <GroupSection
              key={groupId ?? 'ungrouped'}
              groupId={groupId}
              name={groupId === null ? '未分组' : groupsById.get(groupId)?.name ?? '分组'}
              index={index}
              groups={groups}
              records={byId}
              actions={actions}
              collapsed={groupId !== null && collapsed.includes(groupId)}
              onCollapse={() => {
                if (groupId) onCollapse(groupId);
              }}
              onMove={onMove}
              onAdd={() => onAdd(groupId)}
              onLoadMore={onLoadMore}
              hasMore={hasMore}
            />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  );
}
