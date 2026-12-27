import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Folder, Home, LayoutGrid, Monitor, Moon, Plus, Search, Settings2, SlidersHorizontal, Star, StickyNote, Sun,
  Trash2, X,
} from 'lucide-react';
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

export function CommandPalette({
  open,
  onClose,
  entries,
}: {
  open: boolean;
  onClose: () => void;
  entries: CommandEntry[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const { mode, setTheme } = useTheme();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      setQuery('');
      setActiveIndex(0);
      if (!element.open) element.showModal();
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } else if (element.open) {
      element.close();
    }
  }, [open]);

  const allEntries = useMemo<CommandEntry[]>(() => {
    const themeOptions: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
      { value: 'system', label: '主题：跟随系统', icon: <Monitor className="size-4" /> },
      { value: 'light', label: '主题：浅色模式', icon: <Sun className="size-4" /> },
      { value: 'dark', label: '主题：深色模式', icon: <Moon className="size-4" /> },
    ];
    return [
      ...entries,
      ...themeOptions.map(option => ({
        id: `theme:${option.value}`,
        group: '外观主题',
        label: option.label,
        hint: mode === option.value ? '当前' : undefined,
        icon: option.icon,
        keywords: `theme dark light system 主题 深色 浅色 ${option.value}`,
        run: () => setTheme(option.value),
      })),
    ];
  }, [entries, mode, setTheme]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return allEntries;
    return allEntries.filter(entry =>
      `${entry.label} ${entry.group} ${entry.hint ?? ''} ${entry.keywords ?? ''}`.toLowerCase().includes(term),
    );
  }, [allEntries, query]);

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
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          onClose();
        }
      }}
      onKeyDown={onKeyDown}
      className="modal m-auto mt-[12vh] w-[min(560px,calc(100vw-24px))] overflow-hidden rounded-[22px] p-0 text-popover-foreground"
    >
      <div className="flex items-center gap-3 border-b border-border/80 px-4 py-3.5">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="搜索网站、分组或操作…"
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
      <div className="max-h-[55vh] overflow-y-auto p-2">
        {!grouped.length ? (
          <p className="py-10 text-center text-sm text-muted-foreground">没有找到匹配的操作或分组</p>
        ) : (
          grouped.map(([group, items]) => (
            <div key={group} className="mb-2 last:mb-0">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">{group}</div>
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
                        selected ? 'bg-primary/10 text-primary font-medium' : 'text-foreground hover:bg-accent/70',
                      )}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                        {item.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.hint && <span className="text-xs text-muted-foreground">{item.hint}</span>}
                      {item.href && <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
      <div className="flex items-center justify-between border-t border-border bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-2">
          <Kbd>↑↓</Kbd> 选择
          <Kbd>Enter</Kbd> 确认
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
  all: <LayoutGrid className="size-4" />,
  pinned: <Star className="size-4" />,
  trash: <Trash2 className="size-4" />,
  add: <Plus className="size-4" />,
  layout: <SlidersHorizontal className="size-4" />,
  settings: <Settings2 className="size-4" />,
  folder: <Folder className="size-4" />,
  memo: <StickyNote className="size-4" />,
};
