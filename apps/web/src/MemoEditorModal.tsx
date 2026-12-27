import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  Bold, CheckSquare, Code2, Eye, Heading2, Italic, Link2, List, Pencil, Pin, Save, Trash2,
} from 'lucide-react';
import {
  MAX_MEMO_CONTENT, MAX_MEMO_TITLE, memoInputSchema, type Memo, type MemoInput, type MutationResult,
} from '@luypage/contracts';
import { ApiError, useCommand } from './api';
import { useSession } from './session';
import { ConfirmDialog, ErrorNotice, Modal, useBeforeUnload } from './ui';
import { MemoMarkdown } from './MemoMarkdown';
import { memoDisplayTitle } from './memo-markdown';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

function fromMemo(memo?: Memo): MemoInput {
  return memo
    ? { title: memo.title, content: memo.content, pinned: memo.pinned }
    : { title: '', content: '', pinned: false };
}

export function applyMarkdownSnippet(
  textarea: HTMLTextAreaElement | null,
  current: string,
  prefix: string,
  suffix = '',
  placeholder = '',
  linePrefix = false,
): { nextValue: string; selectionStart: number; selectionEnd: number } {
  if (!textarea) {
    const inserted = `${prefix}${placeholder}${suffix}`;
    const nextValue = current ? `${current}\n${inserted}` : inserted;
    return { nextValue, selectionStart: nextValue.length, selectionEnd: nextValue.length };
  }
  const start = textarea.selectionStart ?? current.length;
  const end = textarea.selectionEnd ?? current.length;
  const selected = current.slice(start, end);

  if (linePrefix) {
    const lineStart = current.lastIndexOf('\n', start - 1) + 1;
    const before = current.slice(0, lineStart);
    const after = current.slice(lineStart);
    const nextValue = `${before}${prefix}${after}`;
    return {
      nextValue,
      selectionStart: start + prefix.length,
      selectionEnd: end + prefix.length,
    };
  }

  const body = selected || placeholder;
  const nextValue = `${current.slice(0, start)}${prefix}${body}${suffix}${current.slice(end)}`;
  const cursorStart = start + prefix.length;
  return {
    nextValue,
    selectionStart: cursorStart,
    selectionEnd: cursorStart + body.length,
  };
}

export function MemoToolbar({
  onInsert,
  disabled,
}: {
  onInsert: (prefix: string, suffix?: string, placeholder?: string, linePrefix?: boolean) => void;
  disabled?: boolean;
}) {
  const actions = [
    { label: '标题', icon: Heading2, run: () => onInsert('## ', '', '', true) },
    { label: '粗体', icon: Bold, run: () => onInsert('**', '**', '粗体内容') },
    { label: '斜体', icon: Italic, run: () => onInsert('*', '*', '斜体内容') },
    { label: '列表', icon: List, run: () => onInsert('- ', '', '', true) },
    { label: '待办', icon: CheckSquare, run: () => onInsert('- [ ] ', '', '', true) },
    { label: '代码', icon: Code2, run: () => onInsert('`', '`', 'code') },
    { label: '链接', icon: Link2, run: () => onInsert('[', '](https://example.com)', '链接文字') },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-muted/45 p-1" role="toolbar" aria-label="Markdown 格式工具">
      {actions.map(item => {
        const Icon = item.icon;
        return (
          <Button
            key={item.label}
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={item.label}
            title={item.label}
            onClick={item.run}
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <Icon className="size-3.5" />
            <span className="hidden sm:inline">{item.label}</span>
          </Button>
        );
      })}
    </div>
  );
}

export function MemoEditorModal({
  memo,
  initialMode = memo ? 'preview' : 'edit',
  onSaved,
  onDeleted,
  onClose,
  navigationGuard,
}: {
  memo?: Memo;
  initialMode?: 'edit' | 'preview';
  onSaved: (memo: Memo) => void;
  onDeleted?: () => void;
  onClose: () => void;
  navigationGuard?: RefObject<() => boolean>;
}) {
  const { send } = useSession();
  const command = useCommand(send);
  const deleteCommand = useCommand(send);
  const [input, setInput] = useState<MemoInput>(() => fromMemo(memo));
  const [original, setOriginal] = useState(() => JSON.stringify(fromMemo(memo)));
  const [version, setVersion] = useState(memo?.version);
  const [mode, setMode] = useState<'edit' | 'preview'>(initialMode);
  const [validation, setValidation] = useState<Error | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [latest, setLatest] = useState<Memo | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [readError, setReadError] = useState<Error | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const dirty = JSON.stringify(input) !== original;
  const busy = command.pending || deleteCommand.pending || readingLatest;
  useBeforeUnload(dirty);

  function mayLeave() {
    return !busy && (!dirty || window.confirm('放弃尚未保存的备忘录内容？'));
  }

  function close() {
    if (mayLeave()) onClose();
  }

  useEffect(() => {
    if (!navigationGuard) return;
    navigationGuard.current = mayLeave;
    return () => {
      navigationGuard.current = () => true;
    };
  });

  function update<K extends keyof MemoInput>(key: K, value: MemoInput[K]) {
    setInput(current => ({ ...current, [key]: value }));
    setValidation(null);
  }

  function insertMarkdown(prefix: string, suffix = '', placeholder = '', linePrefix = false) {
    const result = applyMarkdownSnippet(textareaRef.current, input.content, prefix, suffix, placeholder, linePrefix);
    update('content', result.nextValue);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(result.selectionStart, result.selectionEnd);
    });
  }

  async function save(event?: FormEvent) {
    event?.preventDefault();
    try {
      const parsed = memoInputSchema.safeParse(input);
      if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join('；'));
      setValidation(null);
      const payload = { ...parsed.data, ...(version !== undefined ? { version } : {}) };
      const result = await command.execute<MutationResult<Memo>>(
        memo ? `/api/memos/${encodeURIComponent(memo.id)}` : '/api/memos',
        memo ? 'PATCH' : 'POST',
        payload,
      );
      onSaved(result.data);
    } catch (cause) {
      if (!(cause instanceof ApiError)) {
        setValidation(cause instanceof Error ? cause : new Error('请检查输入内容。'));
      }
    }
  }

  async function readLatest() {
    if (!memo || readingLatest) return;
    setReadingLatest(true);
    setReadError(null);
    try {
      setLatest(await send<Memo>(`/api/memos/${encodeURIComponent(memo.id)}`));
    } catch (cause) {
      setReadError(cause instanceof Error ? cause : new Error('无法读取最新备忘录。'));
    } finally {
      setReadingLatest(false);
    }
  }

  const conflict = command.error instanceof ApiError && command.error.status === 409;

  return (
    <>
      <Modal
        title={memo ? memoDisplayTitle(input) : '新建备忘录'}
        subtitle={memo ? `上次更新于 ${new Date(memo.updatedAt).toLocaleString('zh-CN', { hour12: false })}` : '支持 Markdown 语法，内容将随账号同步。'}
        onClose={close}
        wide
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-border bg-muted/50 p-0.5" role="tablist" aria-label="备忘录视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'preview'}
              disabled={!memo && !input.content.trim()}
              onClick={() => setMode('preview')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors ${mode === 'preview' ? 'bg-popover text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground disabled:opacity-45'}`}
            >
              <Eye className="size-3.5" />
              预览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'edit'}
              onClick={() => setMode('edit')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors ${mode === 'edit' ? 'bg-popover text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <Pencil className="size-3.5" />
              编辑
            </button>
          </div>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-muted/35 px-3 py-1.5 text-xs font-medium text-foreground">
            <Pin className="size-3.5 text-amber-500" />
            <span>置顶备忘录</span>
            <Switch checked={input.pinned} disabled={busy} onChange={event => update('pinned', event.target.checked)} />
          </label>
        </div>

        <form
          onSubmit={event => void save(event)}
          onKeyDown={event => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
              event.preventDefault();
              void save();
            }
          }}
          className="flex flex-col gap-4"
        >
          {mode === 'preview' ? (
            <div className="min-h-56 rounded-2xl border border-border bg-card/65 p-4">
              <MemoMarkdown content={input.content} />
            </div>
          ) : (
            <fieldset disabled={busy} className="flex flex-col gap-3">
              <Field>
                <FieldLabel className="justify-between">
                  <span>标题</span>
                  <small className="font-normal text-muted-foreground">{[...input.title].length} / {MAX_MEMO_TITLE}</small>
                </FieldLabel>
                <Input
                  autoFocus={!memo}
                  name="title"
                  placeholder="可选，留空将自动提取正文首行"
                  value={input.title}
                  onChange={event => update('title', event.target.value)}
                />
              </Field>

              <Field>
                <FieldLabel className="justify-between">
                  <span>正文（Markdown）</span>
                  <small className="font-normal text-muted-foreground">{[...input.content].length} / {MAX_MEMO_CONTENT}</small>
                </FieldLabel>
                <MemoToolbar onInsert={insertMarkdown} disabled={busy} />
                <Textarea
                  ref={textareaRef}
                  autoFocus={!!memo}
                  name="content"
                  rows={10}
                  placeholder="记下想法、待办事项或常用片段，支持 # 标题、**粗体**、- [ ] 待办、代码块等 Markdown 语法…"
                  value={input.content}
                  onChange={event => update('content', event.target.value)}
                  className="font-mono text-[13px] leading-relaxed"
                />
              </Field>
            </fieldset>
          )}

          <ErrorNotice error={validation ?? command.error} />

          {conflict && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void readLatest()}>
                {readingLatest ? '正在读取…' : '读取最新内容'}
              </Button>
            </div>
          )}
          <ErrorNotice error={readError} retry={() => void readLatest()} />

          {latest && (
            <Alert>
              <AlertTitle>服务端最新版本（v{latest.version}）</AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                <p className="text-xs text-muted-foreground">
                  标题：{memoDisplayTitle(latest)} · 更新于 {new Date(latest.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                </p>
                <div className="max-h-32 overflow-y-auto rounded-lg border border-border bg-background/60 p-2 text-xs whitespace-pre-wrap">
                  {latest.content || '（空正文）'}
                </div>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const next = fromMemo(latest);
                      setInput(next);
                      setOriginal(JSON.stringify(next));
                      setVersion(latest.version);
                      setLatest(null);
                      command.clearError();
                    }}
                  >
                    使用最新版本覆盖当前草稿
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            {memo ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                className="text-destructive hover:text-destructive"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 data-icon="inline-start" />
                删除备忘录
              </Button>
            ) : <span />}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                {dirty ? '放弃' : '关闭'}
              </Button>
              {(mode === 'edit' || dirty) && (
                <Button type="submit" disabled={busy || (!dirty && !!memo)}>
                  <Save data-icon="inline-start" />
                  {command.pending ? '正在保存…' : '保存备忘录'}
                </Button>
              )}
            </div>
          </footer>
        </form>
      </Modal>

      {confirmDelete && memo && (
        <ConfirmDialog
          confirmation={{
            title: '删除这条备忘录？',
            description: `“${memoDisplayTitle(memo)}”将被永久删除，此操作无法恢复。`,
            label: '确认删除',
            danger: true,
            run: async () => {
              await deleteCommand.execute(`/api/memos/${encodeURIComponent(memo.id)}`, 'DELETE', {
                version: version ?? memo.version,
              });
              setConfirmDelete(false);
              onDeleted?.();
            },
          }}
          pending={deleteCommand.pending}
          error={deleteCommand.error}
          onClose={() => {
            setConfirmDelete(false);
            deleteCommand.clearError();
          }}
        />
      )}
    </>
  );
}
