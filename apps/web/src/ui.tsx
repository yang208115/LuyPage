import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  AlertCircle, ArrowUpRight, Bookmark, BookOpen, Code2, Compass, Folder, Globe2, Heart, Image, Layers3, Music2,
  Palette, Search, ShieldCheck, Sparkles, Terminal, X, type LucideIcon,
} from 'lucide-react';
import type { Bookmark as BookmarkData } from '@luypage/contracts';
import { ApiError } from './api';
import { SessionNotice } from './session';
import { AutomaticIcon } from './AutomaticIcon';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

export const BUILTIN_ICONS: { key: string; label: string; icon: LucideIcon }[] = [
  { key: 'globe', label: '网站', icon: Globe2 }, { key: 'code', label: '开发', icon: Code2 },
  { key: 'book', label: '阅读', icon: BookOpen }, { key: 'palette', label: '设计', icon: Palette },
  { key: 'terminal', label: '终端', icon: Terminal }, { key: 'music', label: '音乐', icon: Music2 },
  { key: 'heart', label: '喜欢', icon: Heart }, { key: 'compass', label: '探索', icon: Compass },
  { key: 'layers', label: '工具', icon: Layers3 }, { key: 'image', label: '图片', icon: Image },
  { key: 'sparkles', label: '灵感', icon: Sparkles }, { key: 'shield', label: '安全', icon: ShieldCheck },
];

export function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return '网址'; }
}

export function safeWebsite(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function BookmarkIcon({ bookmark, className }: { bookmark: BookmarkData; className?: string }) {
  const entry = BUILTIN_ICONS.find(icon => icon.key === bookmark.icon.key);
  const Glyph = entry?.icon;
  const hostname = domainOf(bookmark.url);
  const accent = groupAccentColor(hostname || bookmark.title || 'site');
  return (
    <span
      className={cn('glass-icon-shell size-11', className)}
      aria-hidden="true"
    >
      <AutomaticIcon bookmark={bookmark}>
        <span className="glass-icon-core text-sm" style={{ '--icon-accent': accent } as CSSProperties}>
          {bookmark.icon.type === 'builtin' && Glyph ? (
            <Glyph size={17} strokeWidth={2} />
          ) : (
            <span>{hostname.charAt(0).toUpperCase() || '↗'}</span>
          )}
        </span>
      </AutomaticIcon>
    </span>
  );
}

export function useBeforeUnload(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
}

export function Modal({ title, subtitle, children, onClose, wide = false, className = '' }: {
  title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const label = useId();
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className={cn('modal', wide && 'wide', className)}
      aria-labelledby={label}
      onClick={event => {
        if ('closedBy' in HTMLDialogElement.prototype) return;
        const target = event.currentTarget;
        if (event.target !== target) return;
        const rect = target.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          close.current();
        }
      }}
      onCancel={event => {
        event.preventDefault();
        close.current();
      }}
    >
      <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border/80 bg-popover/75 px-6 py-4 backdrop-blur-md">
        <div className="min-w-0">
          <h2 id={label} className="text-lg font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {subtitle && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>}
        </div>
        <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-lg text-muted-foreground" aria-label="关闭弹窗" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
        <SessionNotice />
        {children}
      </div>
    </dialog>
  );
}

export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const conflict = error instanceof ApiError && error.status === 409;
  return (
    <Alert variant="destructive" role="alert">
      <AlertCircle />
      <div className="min-w-0 flex-1">
        <AlertTitle>{conflict ? '内容有冲突，尚未保存' : '操作未完成'}</AlertTitle>
        <AlertDescription>
          <p>{error instanceof Error ? error.message : '请稍后重试。'}</p>
          {conflict && <p>当前输入仍保留。请查看最新数据后再决定如何修改，不会自动覆盖其他设备的更改。</p>}
          {error instanceof ApiError && error.requestId && <small className="font-mono text-[11px] opacity-80">请求编号：{error.requestId}</small>}
          {retry && (
            <div className="mt-2">
              <Button variant="outline" size="sm" onClick={retry}>重新加载</Button>
            </div>
          )}
        </AlertDescription>
      </div>
    </Alert>
  );
}

export function EmptyState({ type = 'bookmarks', title, description, action, label }: {
  type?: 'bookmarks' | 'search' | 'group'; title: string; description: string; action?: () => void; label?: string;
}) {
  const Icon = type === 'search' ? Search : type === 'group' ? Folder : Bookmark;
  return (
    <Card className="flex min-h-72 flex-col items-center justify-center gap-4 border-dashed px-6 py-12 text-center shadow-none">
      <div className="relative flex size-16 items-center justify-center rounded-2xl bg-secondary text-primary">
        <Icon className="size-7" strokeWidth={1.6} />
        <ArrowUpRight className="absolute -right-1 -top-1 size-4 rounded-full bg-card p-0.5 text-muted-foreground shadow-xs" />
      </div>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">{description}</p>
      </div>
      {action && <Button onClick={action}>{label}</Button>}
    </Card>
  );
}

export function LoadingCards() {
  return (
    <div className="card-grid" aria-label="正在加载收藏" aria-busy="true">
      {Array.from({ length: 8 }, (_, i) => (
        <Card key={i} className="flex h-36 flex-col items-center justify-center gap-3 p-4 shadow-none">
          <Skeleton className="size-10 rounded-xl" />
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-2.5 w-2/5" />
        </Card>
      ))}
    </div>
  );
}

export interface Confirmation {
  title: string; description: string; label: string; danger?: boolean; run: () => Promise<void>;
}

export function ConfirmDialog({ confirmation, pending, error, onClose }: {
  confirmation: Confirmation; pending: boolean; error: unknown; onClose: () => void;
}) {
  return (
    <Modal title={confirmation.title} onClose={() => { if (!pending) onClose(); }}>
      <p className="text-sm leading-relaxed text-muted-foreground wrap-anywhere">{confirmation.description}</p>
      <ErrorNotice error={error} />
      <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        <Button variant="outline" disabled={pending} onClick={onClose}>取消</Button>
        <Button
          variant={confirmation.danger ? 'destructive' : 'default'}
          disabled={pending}
          onClick={() => void confirmation.run().catch(() => undefined)}
        >
          {pending ? '正在处理…' : confirmation.label}
        </Button>
      </footer>
    </Modal>
  );
}
