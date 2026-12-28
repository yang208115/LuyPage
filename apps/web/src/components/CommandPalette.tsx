import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  Bookmark,
  Bot,
  CheckSquare,
  Cloud,
  CreditCard,
  Folder,
  GitPullRequest,
  Globe,
  Home,
  Layers,
  LayoutGrid,
  Monitor,
  Moon,
  Plus,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  StickyNote,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { HubTargetView } from '@luypage/contracts';
import { useGlobalSearch } from '@/data';
import { safeWebsite } from '@/ui';
import { Kbd } from '@/components/ui/kbd';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';
import { useTheme, type ThemeMode } from '@/theme';

export interface CommandEntry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  keywords?: string;
  href?: string;
  run?: () => void;
}

type PrefixMode = 'all' | 'action' | 'tagGroup' | 'memo' | 'todo' | 'resource';

function parsePrefixQuery(raw: string): { mode: PrefixMode; term: string } {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('>')) {
    return { mode: 'action', term: trimmed.slice(1).trim() };
  }
  if (trimmed.startsWith('@')) {
    return { mode: 'resource', term: trimmed.slice(1).trim() };
  }
  if (trimmed.startsWith('#')) {
    return { mode: 'tagGroup', term: trimmed.slice(1).trim() };
  }
  if (/^m:/i.test(trimmed)) {
    return { mode: 'memo', term: trimmed.slice(2).trim() };
  }
  if (/^t:/i.test(trimmed)) {
    return { mode: 'todo', term: trimmed.slice(2).trim() };
  }
  return { mode: 'all', term: trimmed.trim() };
}

export function CommandPalette({
  open,
  onClose,
  entries,
  onOpenMemos,
  onOpenTodos,
  onOpenHub,
  onQuickCreateTodo,
}: {
  open: boolean;
  onClose: () => void;
  entries: CommandEntry[];
  onOpenMemos?: (q?: string) => void;
  onOpenTodos?: (q?: string) => void;
  onOpenHub?: (view: Exclude<HubTargetView, 'todos'>) => void;
  onQuickCreateTodo?: (title: string) => Promise<void> | void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [debouncedTerm, setDebouncedTerm] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const { mode: themeMode, setTheme } = useTheme();

  const parsed = useMemo(() => parsePrefixQuery(query), [query]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedTerm(parsed.term), 120);
    return () => window.clearTimeout(timer);
  }, [parsed.term]);

  const remoteSearch = useGlobalSearch(
    debouncedTerm,
    open && parsed.mode !== 'action' && parsed.mode !== 'tagGroup',
  );

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      setQuery('');
      setDebouncedTerm('');
      setActiveIndex(0);
      if (!element.open) element.showModal();
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } else if (element.open) {
      element.close();
    }
  }, [open]);

  const dynamicEntries = useMemo<CommandEntry[]>(() => {
    const data = remoteSearch.data;
    if (!data) return [];

    const existingHrefs = new Set(entries.map(e => e.href).filter(Boolean));
    const list: CommandEntry[] = [];

    if (parsed.mode === 'all' || parsed.mode === 'resource') {
      for (const res of data.resources ?? []) {
        const icon =
          res.resourceType === 'node' ? (
            <Server className="size-4 text-sky-500" />
          ) : res.resourceType === 'asset' ? (
            <CreditCard className="size-4 text-amber-500" />
          ) : res.resourceType === 'monitor' ? (
            <Globe className="size-4 text-indigo-500" />
          ) : res.resourceType === 'model' ? (
            <Bot className="size-4 text-violet-500" />
          ) : res.resourceType === 'repo' || res.resourceType === 'pr' ? (
            <GitPullRequest className="size-4 text-indigo-500" />
          ) : res.resourceType === 'zone' ? (
            <Cloud className="size-4 text-orange-500" />
          ) : (
            <ShieldCheck className="size-4 text-emerald-500" />
          );
        const groupName =
          res.source === 'luyca'
            ? 'LuyCA 证书与身份'
            : res.source === 'nekops'
              ? 'NekOps 节点与资产'
              : res.source === 'metapi'
                ? 'Metapi AI 模型路由'
                : res.source === 'github'
                  ? 'GitHub 仓库与 PR'
                  : 'Cloudflare 托管域名';
        const externalHref =
          res.source === 'cloudflare' && res.targetUrl ? safeWebsite(res.targetUrl) : undefined;
        list.push({
          id: `search-res:${res.id}`,
          group: groupName,
          label: res.title,
          hint: res.subtitle,
          icon,
          keywords: `${res.source} ${res.resourceType} ${res.title} ${res.subtitle}`,
          ...(externalHref
            ? { href: externalHref }
            : { run: () => onOpenHub?.(res.targetView) }),
        });
      }
    }

    if (parsed.mode === 'all' || parsed.mode === 'todo') {
      for (const todo of data.todos) {
        list.push({
          id: `search-todo:${todo.id}`,
          group: '待办事项',
          label: todo.title,
          hint: todo.completed ? '已完成' : todo.dueDate ? `截止 ${todo.dueDate}` : todo.priority === 'high' ? '高优' : '待办',
          icon: <CheckSquare className="size-4 text-sky-500" />,
          keywords: `todo 待办 ${todo.title}`,
          run: () => onOpenTodos?.(todo.title),
        });
      }
    }

    if (parsed.mode === 'all' || parsed.mode === 'memo') {
      for (const memo of data.memos) {
        const displayTitle = memo.title.trim() || memo.content.split('\n')[0]?.slice(0, 40) || '无标题备忘录';
        list.push({
          id: `search-memo:${memo.id}`,
          group: '备忘录',
          label: displayTitle,
          hint: memo.pinned ? '置顶笔记' : '笔记',
          icon: <StickyNote className="size-4 text-amber-500" />,
          keywords: `memo 备忘录 笔记 ${displayTitle} ${memo.content}`,
          run: () => onOpenMemos?.(displayTitle),
        });
      }
    }

    if (parsed.mode === 'all') {
      for (const bm of data.bookmarks) {
        const href = safeWebsite(bm.url);
        if (href && existingHrefs.has(href) && !parsed.term) continue;
        list.push({
          id: `search-bm:${bm.id}`,
          group: '网站收藏',
          label: bm.title || bm.url,
          hint: bm.url,
          icon: <Bookmark className="size-4 text-indigo-500" />,
          keywords: `bookmark 收藏 ${bm.title} ${bm.url} ${bm.note}`,
          href,
        });
      }
    }

    return list;
  }, [entries, onOpenMemos, onOpenTodos, parsed.mode, parsed.term, remoteSearch.data]);

  const allEntries = useMemo<CommandEntry[]>(() => {
    const themeOptions: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
      { value: 'system', label: '主题：跟随系统', icon: <Monitor className="size-4" /> },
      { value: 'light', label: '主题：浅色模式', icon: <Sun className="size-4" /> },
      { value: 'dark', label: '主题：深色模式', icon: <Moon className="size-4" /> },
    ];
    const themes: CommandEntry[] = themeOptions.map(option => ({
      id: `theme:${option.value}`,
      group: '外观主题',
      label: option.label,
      hint: themeMode === option.value ? '当前' : undefined,
      icon: option.icon,
      keywords: `theme dark light system 主题 深色 浅色 ${option.value}`,
      run: () => setTheme(option.value),
    }));

    if (parsed.mode === 'action') {
      return [...entries.filter(e => !e.href && e.group !== '我的分组' && e.group !== '标签筛选'), ...themes];
    }
    if (parsed.mode === 'tagGroup') {
      return entries.filter(e => e.group === '我的分组' || e.group === '标签筛选');
    }
    if (parsed.mode === 'memo') {
      return dynamicEntries;
    }
    if (parsed.mode === 'resource') {
      return dynamicEntries;
    }
    if (parsed.mode === 'todo') {
      const quickCreate: CommandEntry[] =
        parsed.term && onQuickCreateTodo
          ? [
              {
                id: 'quick-create-todo',
                group: '快速创建',
                label: `新建待办：「${parsed.term}」`,
                hint: '回车立即添加',
                icon: <Plus className="size-4 text-primary" />,
                keywords: parsed.term,
                run: () => {
                  void onQuickCreateTodo(parsed.term);
                },
              },
            ]
          : [];
      return [...quickCreate, ...dynamicEntries];
    }

    return [...entries, ...dynamicEntries, ...themes];
  }, [dynamicEntries, entries, onQuickCreateTodo, parsed.mode, parsed.term, setTheme, themeMode]);

  const filtered = useMemo(() => {
    const term = parsed.term.toLowerCase();
    if (!term) return allEntries;
    return allEntries.filter(entry => {
      if (entry.id === 'quick-create-todo') return true;
      return `${entry.label} ${entry.group} ${entry.hint ?? ''} ${entry.keywords ?? ''}`
        .toLowerCase()
        .includes(term);
    });
  }, [allEntries, parsed.term]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  function activate(entry: CommandEntry) {
    onClose();
    if (entry.href) {
      window.open(entry.href, '_blank', 'noopener,noreferrer');
      return;
    }
    entry.run?.();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (!filtered.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(i => (i + 1) % filtered.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(i => (i - 1 + filtered.length) % filtered.length);
    } else if (event.key === 'Enter') {
      const target = filtered[activeIndex];
      if (target) {
        event.preventDefault();
        activate(target);
      }
    }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, CommandEntry[]>();
    for (const item of filtered) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [filtered]);

  if (!open) {
    return <dialog ref={dialog} className="hidden" aria-hidden="true" />;
  }

  return (
    <dialog
      ref={dialog}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      aria-label="快速命令面板"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if ('closedBy' in HTMLDialogElement.prototype) return;
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        ) {
          onClose();
        }
      }}
      onKeyDown={onKeyDown}
      className="modal m-auto mt-[10vh] w-[min(600px,calc(100vw-24px))] overflow-hidden rounded-[22px] p-0 text-popover-foreground"
    >
      <div className="flex items-center gap-3 border-b border-border/80 px-4 py-3.5">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="搜索空间、节点、证书、收藏…（> 命令 · @ 基础设施 · # 分组 · m: 笔记 · t: 待办）"
          aria-label="命令面板搜索"
          className="h-7 min-w-0 flex-1 bg-transparent text-base text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <button
          type="button"
          aria-label="关闭命令面板"
          onClick={onClose}
          className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="max-h-[56vh] overflow-y-auto p-2">
        {!grouped.length ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            没有找到匹配项，可尝试输入 <Kbd>t: 待办内容</Kbd> 直接创建任务
          </p>
        ) : (
          grouped.map(([group, items]) => (
            <div key={group} className="mb-2 last:mb-0">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
                {group}
              </div>
              <div className="flex flex-col gap-0.5">
                {items.map(item => {
                  const idx = filtered.indexOf(item);
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => activate(item)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors',
                        selected
                          ? 'bg-primary/10 font-medium text-primary'
                          : 'text-foreground hover:bg-accent/70',
                      )}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                        {item.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.hint && (
                        <span className="max-w-44 truncate text-xs text-muted-foreground">
                          {item.hint}
                        </span>
                      )}
                      {item.href && <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-2">
          <Kbd>↑↓</Kbd> 选择
          <Kbd>Enter</Kbd> 确认
          <span className="hidden sm:inline">· 支持 &gt; 命令 / m: 笔记 / t: 待办</span>
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>Esc</Kbd> 关闭
        </span>
      </div>
    </dialog>
  );
}

export function buildGroupCommandEntry(
  id: string | null,
  name: string,
  count: number | undefined,
  run: () => void,
): CommandEntry {
  return {
    id: `group:${id ?? 'ungrouped'}`,
    group: '我的分组',
    label: name,
    hint: count !== undefined ? `${count} 个网站` : undefined,
    icon: (
      <span
        className="size-2.5 rounded-full"
        style={{ backgroundColor: groupAccentColor(id ?? 'ungrouped') }}
        aria-hidden="true"
      />
    ),
    keywords: `group 分组 ${name}`,
    run,
  };
}

export const COMMAND_ICONS = {
  home: <Home className="size-4" />,
  workspace: <Layers className="size-4" />,
  all: <LayoutGrid className="size-4" />,
  pinned: <Star className="size-4" />,
  trash: <Trash2 className="size-4" />,
  add: <Plus className="size-4" />,
  layout: <SlidersHorizontal className="size-4" />,
  settings: <Settings2 className="size-4" />,
  folder: <Folder className="size-4" />,
  memo: <StickyNote className="size-4" />,
  todo: <CheckSquare className="size-4" />,
  inbox: <Bell className="size-4" />,
  ca: <ShieldCheck className="size-4" />,
  ops: <Server className="size-4" />,
  ai: <Bot className="size-4" />,
  dev: <GitPullRequest className="size-4" />,
};
