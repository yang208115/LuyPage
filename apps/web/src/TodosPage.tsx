import { useEffect, useState, type FormEvent } from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  Flame,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { MutationResult, Todo, TodoPriority, TodoStatusFilter } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { localTodayIso, useTodos } from './data';
import { useSession } from './session';
import { formatDueBadge } from './TodosCard';
import { EmptyState, ErrorNotice } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const STATUS_TABS: { value: TodoStatusFilter; label: string }[] = [
  { value: 'pending', label: '待处理' },
  { value: 'today', label: '今日 & 逾期' },
  { value: 'completed', label: '已完成' },
  { value: 'all', label: '全部' },
];

export function TodosPage({
  initialQuery = '',
  onOpenCommandPalette,
  onNotify,
}: {
  initialQuery?: string;
  onOpenCommandPalette: () => void;
  onNotify: (message: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const cmd = useCommand(send);

  const [status, setStatus] = useState<TodoStatusFilter>('pending');
  const [highOnly, setHighOnly] = useState(false);
  const [searchInput, setSearchInput] = useState(initialQuery);
  const [committedQuery, setCommittedQuery] = useState(initialQuery);

  const [newTitle, setNewTitle] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [newPriority, setNewPriority] = useState<TodoPriority>('normal');
  const [newNote, setNewNote] = useState('');
  const [showNewNote, setShowNewNote] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editPriority, setEditPriority] = useState<TodoPriority>('normal');

  useEffect(() => {
    setSearchInput(initialQuery);
    setCommittedQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (searchInput === committedQuery) return;
    const timer = window.setTimeout(() => setCommittedQuery(searchInput), 150);
    return () => window.clearTimeout(timer);
  }, [searchInput, committedQuery]);

  const today = localTodayIso();
  const todosQuery = useTodos({
    status,
    priority: highOnly ? 'high' : undefined,
    q: committedQuery || undefined,
    todayDate: today,
    limit: 200,
  });

  const items = todosQuery.data?.items ?? [];
  const counts = todosQuery.data?.counts;

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'todos'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || cmd.pending) return;
    await cmd.execute<MutationResult<Todo>>('/api/todos', 'POST', {
      title: trimmed,
      note: newNote.trim(),
      priority: newPriority,
      dueDate: newDueDate || null,
      pinned: false,
    });
    setNewTitle('');
    setNewNote('');
    setShowNewNote(false);
    invalidateAll();
    onNotify('已添加待办事项');
  }

  async function handleToggle(todo: Todo) {
    if (cmd.pending) return;
    await cmd.execute<MutationResult<Todo>>(`/api/todos/${todo.id}`, 'PATCH', {
      version: todo.version,
      completed: !todo.completed,
    });
    invalidateAll();
  }

  async function handleTogglePin(todo: Todo) {
    if (cmd.pending) return;
    await cmd.execute<MutationResult<Todo>>(`/api/todos/${todo.id}`, 'PATCH', {
      version: todo.version,
      pinned: !todo.pinned,
    });
    invalidateAll();
  }

  function startEdit(todo: Todo) {
    cmd.clearError();
    setEditingId(todo.id);
    setEditTitle(todo.title);
    setEditNote(todo.note);
    setEditDueDate(todo.dueDate ?? '');
    setEditPriority(todo.priority);
  }

  async function handleSaveEdit(e: FormEvent, todo: Todo) {
    e.preventDefault();
    if (!editTitle.trim() || cmd.pending) return;
    await cmd.execute<MutationResult<Todo>>(`/api/todos/${todo.id}`, 'PATCH', {
      version: todo.version,
      title: editTitle.trim(),
      note: editNote,
      dueDate: editDueDate || null,
      priority: editPriority,
    });
    setEditingId(null);
    invalidateAll();
    onNotify('待办已更新');
  }

  async function handleDelete(todo: Todo) {
    if (cmd.pending) return;
    await cmd.execute(`/api/todos/${todo.id}`, 'DELETE', { version: todo.version });
    invalidateAll();
    onNotify('已删除待办事项');
  }

  async function handleClearCompleted() {
    if (!counts?.completed || cmd.pending) return;
    if (!window.confirm(`确定清理全部 ${counts.completed} 条已完成的待办事项吗？`)) return;
    const res = await cmd.execute<MutationResult<{ deleted: number }>>(
      '/api/todos/clear-completed',
      'POST',
      {},
    );
    invalidateAll();
    onNotify(`已清理 ${res.data.deleted} 条已完成待办`);
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">待办事项</h1>
            {counts && (
              <Badge variant="secondary" className="tabular-nums">
                {counts.pending} 待办
              </Badge>
            )}
            {(counts?.overdue ?? 0) > 0 && (
              <Badge variant="destructive" className="tabular-nums">
                {counts?.overdue} 逾期
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            轻量个人任务清单，带截止日期的待办会自动同步标记在工作空间日历上
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenCommandPalette}>
            <Search className="size-3.5" />
            全局命令
            <Kbd>⌘K</Kbd>
          </Button>
          {(counts?.completed ?? 0) > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={cmd.pending}
              onClick={() => void handleClearCompleted()}
            >
              <Sparkles className="size-3.5" />
              清理已完成（{counts?.completed}）
            </Button>
          )}
        </div>
      </header>

      <Card className="glass-surface border-border/70 p-4">
        <form onSubmit={e => void handleCreate(e)} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="min-w-[220px] flex-1"
              maxLength={200}
              placeholder="准备做什么？例如：更新 tw-vps 节点证书、续费域名…"
              aria-label="新建待办标题"
              value={newTitle}
              onChange={e => setNewTitle(e.target.value)}
            />
            <Input
              type="date"
              aria-label="截止日期"
              className="w-40"
              value={newDueDate}
              onChange={e => setNewDueDate(e.target.value)}
            />
            <NativeSelect
              aria-label="优先级"
              className="w-28"
              value={newPriority}
              onChange={e => setNewPriority(e.target.value as TodoPriority)}
            >
              <option value="normal">普通优先级</option>
              <option value="high">🔥 高优先级</option>
            </NativeSelect>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowNewNote(v => !v)}
            >
              备注
            </Button>
            <Button type="submit" disabled={!newTitle.trim() || cmd.pending}>
              <Plus className="size-4" />
              添加待办
            </Button>
          </div>
          {showNewNote && (
            <Textarea
              rows={2}
              maxLength={2000}
              placeholder="补充任务细节、命令或链接（可选）…"
              value={newNote}
              onChange={e => setNewNote(e.target.value)}
            />
          )}
        </form>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="待办状态筛选">
          {STATUS_TABS.map(tab => {
            const count =
              tab.value === 'pending'
                ? counts?.pending
                : tab.value === 'today'
                  ? (counts?.today ?? 0) + (counts?.overdue ?? 0)
                  : tab.value === 'completed'
                    ? counts?.completed
                    : undefined;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={status === tab.value}
                onClick={() => setStatus(tab.value)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
                  status === tab.value
                    ? 'bg-primary text-primary-foreground shadow-2xs'
                    : 'bg-popover/70 text-muted-foreground hover:bg-popover hover:text-foreground',
                )}
              >
                <span>{tab.label}</span>
                {count !== undefined && (
                  <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[10px] tabular-nums dark:bg-white/15">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={highOnly}
            onClick={() => setHighOnly(v => !v)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
              highOnly
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                : 'border-border bg-popover/60 text-muted-foreground hover:text-foreground',
            )}
          >
            <Flame className="size-3.5" />
            仅看高优
          </button>
        </div>

        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            placeholder="搜索待办标题或备注…"
            aria-label="搜索待办事项"
            className="pl-8"
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
          />
        </div>
      </div>

      <ErrorNotice error={todosQuery.error ?? cmd.error} retry={() => void todosQuery.refetch()} />

      {todosQuery.isPending ? (
        <Card className="glass-surface p-8 text-center text-sm text-muted-foreground" role="status">
          正在加载待办列表…
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          title={committedQuery ? '没有找到匹配的待办' : '当前筛选下没有待办事项'}
          description={
            committedQuery
              ? '换个关键词试试，或清空筛选条件。'
              : '可以在上方输入框随时记下要处理的任务。'
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          {items.map(todo => {
            const due = formatDueBadge(todo.dueDate, today);
            const isEditing = editingId === todo.id;

            if (isEditing) {
              return (
                <Card key={todo.id} className="glass-surface border-primary/40 p-4">
                  <form onSubmit={e => void handleSaveEdit(e, todo)} className="flex flex-col gap-3">
                    <div className="flex flex-wrap gap-2">
                      <Input
                        className="min-w-[200px] flex-1"
                        required
                        maxLength={200}
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                      />
                      <Input
                        type="date"
                        className="w-40"
                        value={editDueDate}
                        onChange={e => setEditDueDate(e.target.value)}
                      />
                      <NativeSelect
                        className="w-28"
                        value={editPriority}
                        onChange={e => setEditPriority(e.target.value as TodoPriority)}
                      >
                        <option value="normal">普通优先级</option>
                        <option value="high">🔥 高优先级</option>
                      </NativeSelect>
                    </div>
                    <Textarea
                      rows={2}
                      maxLength={2000}
                      placeholder="备注详情（可选）"
                      value={editNote}
                      onChange={e => setEditNote(e.target.value)}
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setEditingId(null)}
                      >
                        <X className="size-3.5" />
                        取消
                      </Button>
                      <Button type="submit" size="sm" disabled={cmd.pending || !editTitle.trim()}>
                        <Check className="size-3.5" />
                        保存
                      </Button>
                    </div>
                  </form>
                </Card>
              );
            }

            return (
              <Card
                key={todo.id}
                className="glass-surface group flex items-start justify-between gap-3 border-border/70 px-4 py-3 transition-colors hover:border-border"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={todo.completed}
                    aria-label={`切换完成状态：${todo.title}`}
                    disabled={cmd.pending}
                    onClick={() => void handleToggle(todo)}
                    className={cn(
                      'mt-0.5 grid size-5 shrink-0 place-items-center rounded-[7px] border transition-colors',
                      todo.completed
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-muted-foreground/45 bg-background/60 hover:border-primary',
                    )}
                  >
                    {todo.completed && <Check size={13} strokeWidth={2.5} />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'text-sm font-medium',
                          todo.completed ? 'text-muted-foreground line-through' : 'text-foreground',
                        )}
                      >
                        {todo.title}
                      </span>
                      {todo.pinned && (
                        <Badge variant="secondary" className="gap-1 text-[10px]">
                          <Pin className="size-2.5 text-amber-500" />
                          置顶
                        </Badge>
                      )}
                      {todo.priority === 'high' && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          <Flame className="size-3" />
                          高优
                        </span>
                      )}
                      {due && (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
                            due.overdue
                              ? 'bg-rose-500/15 text-rose-500'
                              : due.isToday
                                ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                                : 'bg-muted text-muted-foreground',
                          )}
                        >
                          <Calendar className="size-3" />
                          {due.label}
                        </span>
                      )}
                    </div>
                    {todo.note && (
                      <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                        {todo.note}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1 opacity-85 transition-opacity group-hover:opacity-100">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={todo.pinned ? '取消置顶' : '置顶待办'}
                    title={todo.pinned ? '取消置顶' : '置顶待办'}
                    disabled={cmd.pending}
                    onClick={() => void handleTogglePin(todo)}
                  >
                    {todo.pinned ? (
                      <PinOff className="size-3.5 text-amber-500" />
                    ) : (
                      <Pin className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`编辑 ${todo.title}`}
                    disabled={cmd.pending}
                    onClick={() => startEdit(todo)}
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`删除 ${todo.title}`}
                    disabled={cmd.pending}
                    onClick={() => void handleDelete(todo)}
                    className="text-destructive hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
