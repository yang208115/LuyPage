import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowUpRight, Check, CheckSquare, Flame, Pin, Plus } from 'lucide-react';
import type { MutationResult, Todo, TodoWidgetFilter } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { localTodayIso, useWidgetTodos } from './data';
import { useSession } from './session';
import { ErrorNotice } from './ui';
import { cn } from '@/lib/utils';

export function formatDueBadge(dueDate: string | null, today: string): {
  label: string;
  overdue: boolean;
  isToday: boolean;
} | null {
  if (!dueDate) return null;
  if (dueDate < today) {
    return { label: `逾期 · ${dueDate.slice(5)}`, overdue: true, isToday: false };
  }
  if (dueDate === today) {
    return { label: '今日', overdue: false, isToday: true };
  }
  return { label: dueDate.slice(5), overdue: false, isToday: false };
}

export function TodosCard({
  editing,
  title: customTitle,
  filter = 'today',
  onOpenAll,
}: {
  editing: boolean;
  title?: string;
  filter?: TodoWidgetFilter;
  onOpenAll: () => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const cmd = useCommand(send);
  const query = useWidgetTodos(filter);
  const [quickTitle, setQuickTitle] = useState('');
  const [composing, setComposing] = useState(false);

  const today = localTodayIso();
  const items = query.data?.items ?? [];
  const counts = query.data?.counts;
  const heading =
    customTitle?.trim() ||
    (filter === 'today' ? '今日待办' : filter === 'high' ? '高优待办' : '待办事项');
  const badgeCount =
    filter === 'today'
      ? (counts?.today ?? 0) + (counts?.overdue ?? 0)
      : filter === 'high'
        ? (counts?.highPending ?? 0)
        : (counts?.pending ?? 0);

  function invalidateAllTodoQueries() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'todos'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleQuickAdd(e: FormEvent) {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || composing || cmd.pending || editing) return;
    await cmd.execute<MutationResult<Todo>>('/api/todos', 'POST', {
      title: trimmed,
      note: '',
      priority: filter === 'high' ? 'high' : 'normal',
      dueDate: filter === 'today' ? today : null,
      pinned: false,
    });
    setQuickTitle('');
    invalidateAllTodoQueries();
  }

  async function handleToggle(todo: Todo) {
    if (cmd.pending || editing) return;
    await cmd.execute<MutationResult<Todo>>(`/api/todos/${todo.id}`, 'PATCH', {
      version: todo.version,
      completed: !todo.completed,
    });
    invalidateAllTodoQueries();
  }

  return (
    <section className="home-memo home-tile glass-surface flex flex-col" aria-label={heading}>
      <header>
        <div className="home-memo-title">
          <CheckSquare size={15} className="shrink-0 text-sky-500" />
          <h2>{heading}</h2>
          {badgeCount > 0 && <span className="home-memo-count tabular-nums">{badgeCount}</span>}
          {(counts?.overdue ?? 0) > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-500">
              <AlertCircle size={10} />
              {counts?.overdue} 逾期
            </span>
          )}
        </div>
        <button type="button" disabled={editing} onClick={onOpenAll}>
          全部待办
          <ArrowUpRight size={14} />
        </button>
      </header>

      <form onSubmit={e => void handleQuickAdd(e)} className="mb-2 flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-border/60 bg-background/45 px-2.5 py-1.5 text-xs focus-within:border-primary/50 focus-within:bg-background/75">
          <Plus size={13} className="shrink-0 text-muted-foreground" />
          <input
            type="text"
            maxLength={200}
            disabled={editing || cmd.pending}
            value={quickTitle}
            onChange={e => setQuickTitle(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            placeholder={
              filter === 'today'
                ? '添加今日待办，回车速记…'
                : filter === 'high'
                  ? '添加高优先级任务，回车速记…'
                  : '添加待办事项，回车速记…'
            }
            aria-label={`快速添加${heading}`}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
      </form>

      <ErrorNotice error={query.error ?? cmd.error} retry={() => void query.refetch()} />

      {query.isPending ? (
        <p className="home-memo-status" role="status">正在加载待办…</p>
      ) : !query.error && !items.length ? (
        <div className="home-memo-empty">
          <p>
            {filter === 'today'
              ? '今天没有待处理的到期任务，保持轻松节奏~'
              : filter === 'high'
                ? '当前没有高优先级紧急事项。'
                : '把近期要跟进的续费、发版或日常任务记在这里。'}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
          {items.map(todo => {
            const due = formatDueBadge(todo.dueDate, today);
            return (
              <div
                key={todo.id}
                className="group flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-popover/60"
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={todo.completed}
                  aria-label={`完成待办：${todo.title}`}
                  disabled={editing || cmd.pending}
                  onClick={() => void handleToggle(todo)}
                  className={cn(
                    'grid size-4.5 shrink-0 place-items-center rounded-[6px] border transition-colors',
                    todo.completed
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/45 bg-background/50 hover:border-primary',
                  )}
                >
                  {todo.completed && <Check size={11} strokeWidth={2.5} />}
                </button>
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate text-[13px]',
                    todo.completed ? 'text-muted-foreground line-through' : 'text-foreground',
                  )}
                >
                  {todo.title}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {todo.pinned && <Pin size={11} className="text-amber-500" aria-label="已置顶" />}
                  {todo.priority === 'high' && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      <Flame size={10} />
                      高优
                    </span>
                  )}
                  {due && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
                        due.overdue
                          ? 'bg-rose-500/15 text-rose-500'
                          : due.isToday
                            ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                            : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {due.label}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
