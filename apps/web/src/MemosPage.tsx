import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  ChevronDown, ChevronLeft, Columns2, Eye, LoaderCircle, Pencil, Pin, PinOff, Plus, RefreshCw,
  Save, Search, ShieldCheck, StickyNote, Trash2, X,
} from 'lucide-react';
import {
  MAX_MEMO_CONTENT, MAX_MEMO_TITLE, memoInputSchema, type Memo, type MemoInput, type MutationResult,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, useCommand } from './api';
import { useMemos } from './data';
import { useSession } from './session';
import { ConfirmDialog, EmptyState, ErrorNotice, useBeforeUnload, type Confirmation } from './ui';
import { applyMarkdownSnippet, MemoToolbar } from './MemoEditorModal';
import { MemoMarkdown } from './MemoMarkdown';
import { memoDisplayTitle, memoExcerpt } from './memo-markdown';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

type EditorMode = 'edit' | 'split' | 'preview';

function toInput(memo?: Memo | null): MemoInput {
  return memo ? { title: memo.title, content: memo.content, pinned: memo.pinned } : { title: '', content: '', pinned: false };
}

export function MemosPage({
  initialQuery = '',
  onOpenCommandPalette,
  onNotify,
  navigationGuard,
}: {
  initialQuery?: string;
  onOpenCommandPalette: () => void;
  onNotify: (message: string) => void;
  navigationGuard: RefObject<() => boolean>;
}) {
  const { session, send, expired } = useSession();
  const client = useQueryClient();
  const saveCommand = useCommand(send);
  const quickCommand = useCommand(send);
  const [searchInput, setSearchInput] = useState(initialQuery);
  const [committedQuery, setCommittedQuery] = useState(initialQuery);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | 'new' | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [draft, setDraft] = useState<MemoInput>(() => toInput(null));
  const [original, setOriginal] = useState(() => JSON.stringify(toInput(null)));
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);
  const [mode, setMode] = useState<EditorMode>('split');
  const [validation, setValidation] = useState<Error | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [latestMemo, setLatestMemo] = useState<Memo | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [readError, setReadError] = useState<Error | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setSearchInput(initialQuery);
    setCommittedQuery(initialQuery);
  }, [initialQuery]);
  useEffect(() => {
    if (searchInput === committedQuery) return;
    const timer = window.setTimeout(() => setCommittedQuery(searchInput), 150);
    return () => window.clearTimeout(timer);
  }, [searchInput, committedQuery]);

  const memosQuery = useMemos({ q: committedQuery || undefined, pinned: pinnedOnly ? true : undefined, limit: 50 });
  const items = useMemo(
    () => [...new Map((memosQuery.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()],
    [memosQuery.data],
  );
  const total = memosQuery.data?.pages[0]?.total ?? 0;
  const pinnedTotal = memosQuery.data?.pages[0]?.pinnedTotal ?? 0;

  const selectedMemo = selectedId && selectedId !== 'new' ? items.find(item => item.id === selectedId) ?? null : null;
  const dirty = selectedId !== null && JSON.stringify(draft) !== original;
  const busy = saveCommand.pending || quickCommand.pending || readingLatest;
  useBeforeUnload(dirty);

  function mayLeave() {
    return !busy && (!dirty || window.confirm('当前备忘录尚未保存，确定放弃修改吗？'));
  }

  useEffect(() => {
    navigationGuard.current = mayLeave;
    return () => {
      navigationGuard.current = () => true;
    };
  });

  // Select first memo automatically on initial load if none selected
  useEffect(() => {
    if (selectedId === null && items.length > 0) {
      const first = items[0]!;
      const initial = toInput(first);
      setSelectedId(first.id);
      setDraft(initial);
      setOriginal(JSON.stringify(initial));
      setEditingVersion(first.version);
      setLatestMemo(null);
    }
  }, [items, selectedId]);

  function openNew() {
    if (!mayLeave()) return;
    const empty = toInput(null);
    setSelectedId('new');
    setDraft(empty);
    setOriginal(JSON.stringify(empty));
    setEditingVersion(undefined);
    setValidation(null);
    setLatestMemo(null);
    setReadError(null);
    saveCommand.clearError();
    if (mode === 'preview') setMode('split');
    setMobileDetail(true);
  }

  function selectMemo(memo: Memo) {
    if (memo.id === selectedId) {
      setMobileDetail(true);
      return;
    }
    if (!mayLeave()) return;
    const next = toInput(memo);
    setSelectedId(memo.id);
    setDraft(next);
    setOriginal(JSON.stringify(next));
    setEditingVersion(memo.version);
    setValidation(null);
    setLatestMemo(null);
    setReadError(null);
    saveCommand.clearError();
    setMobileDetail(true);
  }

  function invalidateMemos() {
    return client.invalidateQueries({ queryKey: ['private', session.user.id, 'memos'] });
  }

  function updateDraft<K extends keyof MemoInput>(key: K, value: MemoInput[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    setValidation(null);
  }

  function insertMarkdown(prefix: string, suffix = '', placeholder = '', linePrefix = false) {
    const result = applyMarkdownSnippet(textareaRef.current, draft.content, prefix, suffix, placeholder, linePrefix);
    updateDraft('content', result.nextValue);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(result.selectionStart, result.selectionEnd);
    });
  }

  async function save() {
    try {
      const parsed = memoInputSchema.safeParse(draft);
      if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join('；'));
      setValidation(null);
      const isCreate = selectedId === 'new' || !selectedMemo;
      const result = await saveCommand.execute<MutationResult<Memo>>(
        isCreate ? '/api/memos' : `/api/memos/${encodeURIComponent(selectedMemo.id)}`,
        isCreate ? 'POST' : 'PATCH',
        isCreate ? parsed.data : { ...parsed.data, version: editingVersion ?? selectedMemo.version },
      );
      const saved = toInput(result.data);
      setSelectedId(result.data.id);
      setDraft(saved);
      setOriginal(JSON.stringify(saved));
      setEditingVersion(result.data.version);
      setLatestMemo(null);
      onNotify('备忘录已保存');
      await invalidateMemos();
    } catch (cause) {
      if (!(cause instanceof ApiError)) {
        setValidation(cause instanceof Error ? cause : new Error('请检查备忘录内容。'));
      }
    }
  }

  async function togglePinQuick(memo: Memo) {
    if (memo.id === selectedId && dirty) {
      updateDraft('pinned', !draft.pinned);
      return;
    }
    try {
      const result = await quickCommand.execute<MutationResult<Memo>>(`/api/memos/${encodeURIComponent(memo.id)}`, 'PATCH', {
        title: memo.title,
        content: memo.content,
        pinned: !memo.pinned,
        version: memo.version,
      });
      if (memo.id === selectedId) {
        const next = toInput(result.data);
        setDraft(next);
        setOriginal(JSON.stringify(next));
        setEditingVersion(result.data.version);
      }
      onNotify(result.data.pinned ? '已置顶备忘录' : '已取消置顶');
      await invalidateMemos();
    } catch {
      /* ErrorNotice displays command error. */
    }
  }

  function confirmDelete(memo: Memo) {
    quickCommand.clearError();
    setConfirmation({
      title: '删除这条备忘录？',
      description: `“${memoDisplayTitle(memo)}”将被永久删除，此操作无法恢复。`,
      label: '确认删除',
      danger: true,
      run: async () => {
        await quickCommand.execute(`/api/memos/${encodeURIComponent(memo.id)}`, 'DELETE', {
          version: memo.id === selectedId && editingVersion !== undefined ? editingVersion : memo.version,
        });
        setConfirmation(null);
        if (memo.id === selectedId) {
          const empty = toInput(null);
          setSelectedId(null);
          setDraft(empty);
          setOriginal(JSON.stringify(empty));
          setEditingVersion(undefined);
          setMobileDetail(false);
        }
        onNotify('备忘录已删除');
        await invalidateMemos();
      },
    });
  }

  async function readLatest() {
    if (!selectedMemo || readingLatest) return;
    setReadingLatest(true);
    setReadError(null);
    try {
      setLatestMemo(await send<Memo>(`/api/memos/${encodeURIComponent(selectedMemo.id)}`));
    } catch (cause) {
      setReadError(cause instanceof Error ? cause : new Error('无法读取最新备忘录。'));
    } finally {
      setReadingLatest(false);
    }
  }

  const conflict = saveCommand.error instanceof ApiError && saveCommand.error.status === 409;

  return (
    <div className="flex flex-col gap-5">
      {/* Heading */}
      <section className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">备忘录</h1>
            {memosQuery.data && (
              <Badge variant="secondary" className="rounded-full px-2.5 tabular-nums">
                {total}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            随手记录灵感、待办与文档片段，支持 Markdown 实时排版预览与多端同步。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="hidden sm:inline-flex text-muted-foreground"
            onClick={onOpenCommandPalette}
          >
            <Search data-icon="inline-start" />
            快速跳转
            <Kbd aria-hidden="true" className="ml-1">⌘K</Kbd>
          </Button>
          <Badge variant="outline" className="hidden lg:inline-flex gap-1 bg-card/70 text-muted-foreground backdrop-blur-sm">
            <ShieldCheck className="size-3 text-emerald-500" />
            仅你可见
          </Badge>
          <Button onClick={openNew} disabled={busy || expired}>
            <Plus data-icon="inline-start" />
            新建备忘录
          </Button>
        </div>
      </section>

      <ErrorNotice error={memosQuery.error} retry={() => void memosQuery.refetch()} />
      {!confirmation && <ErrorNotice error={quickCommand.error} />}

      {/* Master-detail Workspace */}
      <div className="grid gap-4 lg:grid-cols-[330px_minmax(0,1fr)] lg:items-start">
        {/* Left List Pane */}
        <Card className={cn('glass-surface flex flex-col gap-3 p-3 shadow-none', mobileDetail && 'hidden lg:flex')}>
          <div className="flex items-center gap-2">
            <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-input bg-card/85 px-3 shadow-2xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <input
                type="search"
                aria-label="搜索备忘录"
                placeholder="搜索标题或正文（按 / 聚焦）"
                value={searchInput}
                onChange={event => setSearchInput(event.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="清空备忘录搜索"
                  onClick={() => setSearchInput('')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
              <Kbd aria-hidden="true">/</Kbd>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-9 shrink-0"
              aria-label="刷新备忘录"
              disabled={memosQuery.isFetching}
              onClick={() => void memosQuery.refetch()}
            >
              <RefreshCw className={memosQuery.isFetching ? 'spin' : ''} />
            </Button>
          </div>

          <div className="flex items-center gap-1.5" role="group" aria-label="备忘录筛选">
            <button
              type="button"
              aria-pressed={!pinnedOnly}
              onClick={() => setPinnedOnly(false)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                !pinnedOnly
                  ? 'border-primary/35 bg-primary/12 text-primary'
                  : 'border-border bg-card/60 text-muted-foreground hover:bg-card hover:text-foreground',
              )}
            >
              全部
            </button>
            <button
              type="button"
              aria-pressed={pinnedOnly}
              onClick={() => setPinnedOnly(true)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                pinnedOnly
                  ? 'border-primary/35 bg-primary/12 text-primary'
                  : 'border-border bg-card/60 text-muted-foreground hover:bg-card hover:text-foreground',
              )}
            >
              <Pin className="size-3" />
              已置顶 ({pinnedTotal})
            </button>
          </div>

          {memosQuery.isPending ? (
            <div className="flex flex-col gap-2 py-1" aria-label="正在加载备忘录" aria-busy="true">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="flex flex-col gap-2 rounded-xl border border-border/60 p-3">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                </div>
              ))}
            </div>
          ) : !items.length ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-10 text-center">
              <StickyNote className="size-7 text-muted-foreground" strokeWidth={1.6} />
              <p className="text-sm font-medium text-foreground">
                {committedQuery || pinnedOnly ? '没有匹配的备忘录' : '还没有备忘录'}
              </p>
              <p className="text-xs text-muted-foreground">
                {committedQuery || pinnedOnly ? '试试更换关键词或切换筛选条件。' : '点击右上角“新建备忘录”写下第一条。'}
              </p>
              {!committedQuery && !pinnedOnly && (
                <Button size="sm" variant="outline" className="mt-1" onClick={openNew}>
                  <Plus data-icon="inline-start" />
                  新建备忘录
                </Button>
              )}
            </div>
          ) : (
            <div className="flex max-h-[65dvh] flex-col gap-1.5 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
              {items.map(memo => {
                const active = memo.id === selectedId;
                const title = memoDisplayTitle(memo);
                const excerpt = memoExcerpt(memo.content, 72);
                return (
                  <div
                    key={memo.id}
                    className={cn(
                      'group relative flex flex-col gap-1 rounded-xl border p-3 transition-colors',
                      active
                        ? 'border-primary/40 bg-primary/10 shadow-2xs'
                        : 'border-border/70 bg-card/65 hover:bg-card',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => selectMemo(memo)}
                      className="flex min-w-0 flex-col gap-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-2 pr-12">
                        <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
                          {memo.pinned && <Pin className="size-3.5 shrink-0 text-amber-500" aria-label="已置顶" />}
                          <span className="truncate">{title}</span>
                        </span>
                      </div>
                      {excerpt && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{excerpt}</p>
                      )}
                      <time dateTime={memo.updatedAt} className="text-[11px] text-muted-foreground/85">
                        {new Date(memo.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
                      </time>
                    </button>
                    <div className="absolute top-2.5 right-2 flex items-center gap-0.5 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-7 rounded-lg text-muted-foreground hover:text-foreground"
                        aria-label={memo.pinned ? `取消置顶：${title}` : `置顶：${title}`}
                        title={memo.pinned ? '取消置顶' : '置顶'}
                        disabled={busy}
                        onClick={() => void togglePinQuick(memo)}
                      >
                        {memo.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-7 rounded-lg text-muted-foreground hover:text-destructive"
                        aria-label={`删除：${title}`}
                        title="删除"
                        disabled={busy}
                        onClick={() => confirmDelete(memo)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}

              {memosQuery.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  disabled={memosQuery.isFetching}
                  onClick={() => void memosQuery.fetchNextPage()}
                >
                  {memosQuery.isFetching ? <LoaderCircle className="spin" data-icon="inline-start" /> : <ChevronDown data-icon="inline-start" />}
                  {memosQuery.isFetching ? '正在加载…' : '加载更多备忘录'}
                </Button>
              )}
            </div>
          )}
        </Card>

        {/* Right Editor / Preview Pane */}
        <Card className={cn('glass-surface flex min-h-[540px] flex-col gap-3 p-4 shadow-none', !mobileDetail && selectedId === null && 'hidden lg:flex', !mobileDetail && selectedId !== null && 'hidden lg:flex')}>
          {selectedId === null ? (
            <EmptyState
              title="随时记录你的每一条备忘"
              description="选择左侧备忘录查看或编辑，或者新建一条支持 Markdown 的备忘录。"
              action={openNew}
              label="新建备忘录"
            />
          ) : (
            <form
              onSubmit={event => {
                event.preventDefault();
                void save();
              }}
              onKeyDown={event => {
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                  event.preventDefault();
                  void save();
                }
              }}
              className="flex flex-1 flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-3">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="lg:hidden"
                    onClick={() => setMobileDetail(false)}
                  >
                    <ChevronLeft data-icon="inline-start" />
                    列表
                  </Button>
                  <div className="inline-flex rounded-xl border border-border bg-muted/50 p-0.5" role="tablist" aria-label="编辑器视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'edit'}
                      onClick={() => setMode('edit')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                        mode === 'edit' ? 'bg-popover text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Pencil className="size-3.5" />
                      编辑
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'split'}
                      onClick={() => setMode('split')}
                      className={cn(
                        'hidden sm:inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                        mode === 'split' ? 'bg-popover text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Columns2 className="size-3.5" />
                      分栏
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'preview'}
                      onClick={() => setMode('preview')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                        mode === 'preview' ? 'bg-popover text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Eye className="size-3.5" />
                      预览
                    </button>
                  </div>
                  {dirty && <Badge variant="default" className="text-[11px]">未保存</Badge>}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant={draft.pinned ? 'secondary' : 'outline'}
                    size="sm"
                    disabled={busy}
                    aria-pressed={draft.pinned}
                    onClick={() => updateDraft('pinned', !draft.pinned)}
                  >
                    <Pin className={cn('size-3.5', draft.pinned && 'text-amber-500')} data-icon="inline-start" />
                    {draft.pinned ? '已置顶' : '置顶'}
                  </Button>
                  {selectedMemo && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      className="text-destructive hover:text-destructive"
                      onClick={() => confirmDelete(selectedMemo)}
                    >
                      <Trash2 className="size-3.5" data-icon="inline-start" />
                      删除
                    </Button>
                  )}
                  <Button type="submit" size="sm" disabled={busy || expired || (!dirty && selectedId !== 'new')}>
                    <Save className="size-3.5" data-icon="inline-start" />
                    {saveCommand.pending ? '正在保存…' : '保存'}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label="备忘录标题"
                    placeholder="标题（可选，留空自动提取正文首行）"
                    maxLength={MAX_MEMO_TITLE}
                    value={draft.title}
                    disabled={busy}
                    onChange={event => updateDraft('title', event.target.value)}
                    className="text-base font-semibold"
                  />
                </div>
                {mode !== 'preview' && <MemoToolbar onInsert={insertMarkdown} disabled={busy} />}
              </div>

              <ErrorNotice error={validation ?? saveCommand.error} />

              {conflict && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void readLatest()}>
                    {readingLatest ? '正在读取…' : '读取最新备忘录'}
                  </Button>
                </div>
              )}
              <ErrorNotice error={readError} retry={() => void readLatest()} />

              {latestMemo && (
                <Alert>
                  <AlertTitle>服务端最新版本（v{latestMemo.version}）</AlertTitle>
                  <AlertDescription className="flex flex-col gap-2">
                    <p className="text-xs text-muted-foreground">
                      标题：{memoDisplayTitle(latestMemo)} · 更新于 {new Date(latestMemo.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-start"
                      onClick={() => {
                        const next = toInput(latestMemo);
                        setDraft(next);
                        setOriginal(JSON.stringify(next));
                        setEditingVersion(latestMemo.version);
                        setLatestMemo(null);
                        saveCommand.clearError();
                      }}
                    >
                      加载最新版本并放弃草稿
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              <div className={cn('grid min-h-[340px] flex-1 gap-3', mode === 'split' ? 'sm:grid-cols-2' : 'grid-cols-1')}>
                {mode !== 'preview' && (
                  <div className="flex min-h-[320px] flex-col gap-1">
                    <Textarea
                      ref={textareaRef}
                      aria-label="备忘录正文"
                      placeholder="在这里写下 Markdown 备忘录…"
                      value={draft.content}
                      disabled={busy}
                      onChange={event => updateDraft('content', event.target.value)}
                      className="min-h-[320px] flex-1 resize-y font-mono text-[13px] leading-relaxed"
                    />
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>快捷键：⌘/Ctrl + S 保存</span>
                      <span className="tabular-nums">{[...draft.content].length} / {MAX_MEMO_CONTENT}</span>
                    </div>
                  </div>
                )}
                {mode !== 'edit' && (
                  <div className="min-h-[320px] overflow-y-auto rounded-xl border border-border bg-card/70 p-4">
                    <MemoMarkdown content={draft.content} />
                  </div>
                )}
              </div>
            </form>
          )}
        </Card>
      </div>

      {confirmation && (
        <ConfirmDialog
          confirmation={confirmation}
          pending={quickCommand.pending}
          error={quickCommand.error}
          onClose={() => {
            setConfirmation(null);
            quickCommand.clearError();
          }}
        />
      )}
    </div>
  );
}
