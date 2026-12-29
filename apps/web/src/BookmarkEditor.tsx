import { useEffect, useState, type FormEvent, type RefObject } from 'react';
import { Check, Link2, Plus, Save, Star } from 'lucide-react';
import {
  bookmarkInputSchema, nameInputSchema, normalizeUrl, type Bookmark, type BookmarkInput, type Group, type MutationResult, type Tag,
} from '@luypage/contracts';
import { ApiError, useCommand } from './api';
import { useSession } from './session';
import { BUILTIN_ICONS, ErrorNotice, Modal, safeWebsite, useBeforeUnload } from './ui';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const emptyInput = (groupId: string | null, pinned = false): BookmarkInput => ({
  url: '',
  title: '',
  note: '',
  groupId,
  tagIds: [],
  pinned,
  icon: { type: 'auto', key: null },
});

function fromBookmark(bookmark: Bookmark): BookmarkInput {
  return {
    url: bookmark.url,
    title: bookmark.title,
    note: bookmark.note,
    groupId: bookmark.groupId,
    tagIds: [...bookmark.tagIds],
    pinned: bookmark.pinned,
    icon: { ...bookmark.icon },
  };
}

export function BookmarkEditor({
  bookmark,
  quickAdd,
  latest,
  groupId = null,
  defaultPinned = false,
  groups,
  tags,
  onSaved,
  onRefresh,
  onClose,
  onTrashView,
  navigationGuard,
}: {
  bookmark?: Bookmark;
  quickAdd?: Pick<Bookmark, 'url' | 'title'>;
  latest?: Bookmark;
  groupId?: string | null;
  defaultPinned?: boolean;
  groups: Group[];
  tags: Tag[];
  onSaved: () => void;
  onRefresh: () => void;
  onClose: () => void;
  onTrashView: () => void;
  navigationGuard?: RefObject<() => boolean>;
}) {
  const { send } = useSession();
  const command = useCommand(send);
  const tagCommand = useCommand(send);
  const [input, setInput] = useState<BookmarkInput>(() => bookmark
    ? fromBookmark(bookmark)
    : { ...emptyInput(groupId, defaultPinned), ...quickAdd });
  const [original, setOriginal] = useState(() => JSON.stringify(input));
  const [version, setVersion] = useState(bookmark?.version);
  const [validation, setValidation] = useState<Error | null>(null);
  const [newTag, setNewTag] = useState('');
  const [createdTags, setCreatedTags] = useState<Tag[]>([]);
  const [compared, setCompared] = useState<Bookmark | null>(null);
  const [comparisonError, setComparisonError] = useState<Error | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const allTags = [...tags, ...createdTags.filter(tag => !tags.some(existing => existing.id === tag.id))];
  const dirty = JSON.stringify(input) !== original || newTag.trim().length > 0;
  useBeforeUnload(dirty);
  const busy = command.pending || tagCommand.pending;

  function mayLeave() {
    return !busy && (!dirty || window.confirm('放弃尚未保存的收藏草稿？'));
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

  function update<K extends keyof BookmarkInput>(key: K, value: BookmarkInput[K]) {
    setInput(current => ({ ...current, [key]: value }));
    setValidation(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      const parsed = bookmarkInputSchema.safeParse(input);
      if (!parsed.success) throw new Error(parsed.error.issues.map(issue => issue.message).join('；'));
      if (newTag.trim()) throw new Error('请先创建新标签，或清空新标签输入后再保存。');
      setValidation(null);
      const payload = { ...parsed.data, ...(version !== undefined ? { version } : {}) };
      const createPath = quickAdd ? '/api/bookmarks/quick-add' : '/api/bookmarks';
      await command.execute<MutationResult<Bookmark>>(
        bookmark ? `/api/bookmarks/${encodeURIComponent(bookmark.id)}` : createPath,
        bookmark ? 'PATCH' : 'POST',
        payload,
      );
      onSaved();
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.status === 409) onRefresh();
      } else {
        setValidation(cause instanceof Error ? cause : new Error('请检查输入。'));
      }
    }
  }

  async function createTag() {
    const parsedName = nameInputSchema.shape.name.safeParse(newTag);
    if (!parsedName.success) {
      setValidation(new Error(parsedName.error.issues.map(issue => issue.message).join('；')));
      return;
    }
    const name = parsedName.data;
    if (input.tagIds.length >= 20) {
      setValidation(new Error('每条收藏最多选择 20 个标签。'));
      return;
    }
    try {
      const result = await tagCommand.execute<MutationResult<Tag>>('/api/tags', 'POST', { name });
      setCreatedTags(current => [...current, result.data]);
      update('tagIds', [...input.tagIds, result.data.id]);
      setNewTag('');
      onRefresh();
    } catch {
      /* The command keeps its error and retry identity. */
    }
  }

  const conflict = command.error instanceof ApiError && command.error.status === 409;
  const duplicate = command.error instanceof ApiError && command.error.code === 'DUPLICATE_URL';
  const details = command.error instanceof ApiError ? command.error.details : null;
  const existingId = details && typeof details === 'object' && 'id' in details && typeof details.id === 'string' ? details.id : bookmark?.id;
  const latestRecord = compared?.id === existingId ? compared : latest;

  async function compareLatest() {
    if (!existingId || comparisonLoading) return;
    setComparisonLoading(true);
    setComparisonError(null);
    try {
      setCompared(await send<Bookmark>(`/api/bookmarks/${encodeURIComponent(existingId)}`));
    } catch (cause) {
      setComparisonError(cause instanceof Error ? cause : new Error('无法读取已有收藏，请重试。'));
    } finally {
      setComparisonLoading(false);
    }
  }

  return (
    <Modal title={bookmark ? '编辑收藏' : '添加收藏'} subtitle="留住一个好网站，下次一眼就找到。" onClose={close} wide>
      <form onSubmit={event => void save(event)} className="flex flex-col gap-4">
        <fieldset disabled={busy}>
          <FieldGroup>
            <Field>
              <FieldLabel>
                <span>网站地址</span>
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">必填</span>
              </FieldLabel>
              <div className="relative flex items-center">
                <Link2 className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
                <Input
                  autoFocus
                  name="url"
                  type="text"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://example.com"
                  className="pl-9"
                  value={input.url}
                  onChange={event => update('url', event.target.value)}
                  onBlur={() => {
                    try {
                      if (input.url.trim()) update('url', normalizeUrl(input.url).url);
                    } catch {
                      /* Validate on submit. */
                    }
                  }}
                />
              </div>
              <FieldDescription>仅支持 HTTP / HTTPS；未填写协议时会补全 https://。</FieldDescription>
            </Field>

            <Field>
              <FieldLabel>标题</FieldLabel>
              <Input
                name="title"
                value={input.title}
                onChange={event => update('title', event.target.value)}
                placeholder="留空将使用网站域名"
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel>分组</FieldLabel>
                <NativeSelect aria-label="分组" value={input.groupId ?? ''} onChange={event => update('groupId', event.target.value || null)}>
                  <option value="">未分组</option>
                  {groups.map(group => (
                    <option key={group.id} value={group.id}>{group.name}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field className="justify-end">
                <label className="flex h-9 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 text-xs font-medium text-foreground">
                  <span className="flex items-center gap-1.5">
                    <Star size={14} className="text-amber-500" />
                    设为常用收藏
                  </span>
                  <Switch checked={input.pinned} onChange={event => update('pinned', event.target.checked)} />
                </label>
              </Field>
            </div>

            <Field>
              <FieldLabel className="justify-between">
                <span>备注</span>
                <small className="font-normal text-muted-foreground">{[...input.note].length} / 2000</small>
              </FieldLabel>
              <Textarea
                name="note"
                rows={3}
                value={input.note}
                onChange={event => update('note', event.target.value)}
                placeholder="记录它的用途或特别之处…"
              />
            </Field>

            <Field>
              <FieldLabel className="justify-between">
                <span>标签</span>
                <small className="font-normal text-muted-foreground">已选 {input.tagIds.length} / 20</small>
              </FieldLabel>
              <div className="flex flex-wrap gap-1.5">
                {allTags.length ? (
                  allTags.map(tag => {
                    const chosen = input.tagIds.includes(tag.id);
                    return (
                      <button
                        type="button"
                        key={tag.id}
                        aria-pressed={chosen}
                        onClick={() =>
                          update('tagIds', chosen ? input.tagIds.filter(id => id !== tag.id) : [...input.tagIds, tag.id])
                        }
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors',
                          chosen
                            ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                            : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                        )}
                      >
                        {chosen && <Check size={12} />}
                        {tag.name}
                      </button>
                    );
                  })
                ) : (
                  <small className="text-xs text-muted-foreground">还没有标签，可以直接在下方创建。</small>
                )}
              </div>
              <div className="mt-1 flex gap-2">
                <Input
                  aria-label="新标签名称"
                  placeholder="新标签名称"
                  value={newTag}
                  onChange={event => setNewTag(event.target.value)}
                />
                <Button type="button" variant="outline" disabled={!newTag.trim()} onClick={() => void createTag()}>
                  <Plus data-icon="inline-start" />
                  创建标签
                </Button>
              </div>
            </Field>

            <Field>
              <FieldLabel>卡片图标</FieldLabel>
              <div className="grid grid-cols-5 gap-2 sm:grid-cols-7">
                <button
                  type="button"
                  aria-pressed={input.icon.type === 'auto'}
                  onClick={() => update('icon', { type: 'auto', key: null })}
                  className={cn(
                    'flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-xs transition-colors',
                    input.icon.type === 'auto'
                      ? 'border-primary bg-primary/10 font-medium text-primary'
                      : 'border-border bg-background text-muted-foreground hover:bg-accent',
                  )}
                >
                  <span className="text-sm font-semibold">Aa</span>
                  <span className="text-[10px]">自动图标</span>
                </button>
                {BUILTIN_ICONS.map(({ key, label, icon: Icon }) => {
                  const chosen = input.icon.type === 'builtin' && input.icon.key === key;
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-label={`${label}图标`}
                      aria-pressed={chosen}
                      onClick={() => update('icon', { type: 'builtin', key })}
                      className={cn(
                        'flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-xs transition-colors',
                        chosen
                          ? 'border-primary bg-primary/10 font-medium text-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent',
                      )}
                    >
                      <Icon size={18} />
                      <span className="text-[10px]">{label}</span>
                    </button>
                  );
                })}
              </div>
              <FieldDescription>在设置中开启自动网站图标后生效；关闭或获取失败时使用默认图标。</FieldDescription>
            </Field>
          </FieldGroup>
        </fieldset>

        <ErrorNotice error={validation || command.error || tagCommand.error} />

        {conflict && (
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
            <div className="flex flex-wrap gap-2">
              {existingId && (
                <Button type="button" variant="outline" size="sm" disabled={comparisonLoading} onClick={() => void compareLatest()}>
                  {comparisonLoading ? '正在读取…' : duplicate ? '查看已有收藏' : '查看最新数据'}
                </Button>
              )}
              {command.error instanceof ApiError && /TRASH/i.test(command.error.code) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!dirty || window.confirm('前往回收站将放弃当前草稿，是否继续？')) onTrashView();
                  }}
                >
                  前往回收站恢复
                </Button>
              )}
            </div>
            <ErrorNotice error={comparisonError} />
            {latestRecord && (duplicate || latestRecord.version !== version) && (
              <details open={compared !== null} className="rounded-lg border border-border bg-card p-3">
                <summary className="cursor-pointer font-medium text-foreground">
                  {duplicate ? '已保存的收藏' : '其他设备上的最新内容'}
                </summary>
                <div className="mt-2 flex flex-col gap-1.5 text-muted-foreground">
                  <p className="font-medium text-foreground">{latestRecord.title}</p>
                  <p className="wrap-anywhere">{latestRecord.url}</p>
                  <p>{latestRecord.note || '没有备注'}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {safeWebsite(latestRecord.url) && (
                      <a
                        className="text-primary underline underline-offset-4"
                        href={safeWebsite(latestRecord.url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        打开已有收藏
                      </a>
                    )}
                    {!duplicate && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (window.confirm('放弃当前草稿，使用最新记录重新编辑？')) {
                            const next = fromBookmark(latestRecord);
                            setInput(next);
                            setOriginal(JSON.stringify(next));
                            setVersion(latestRecord.version);
                            command.clearError();
                            setCompared(null);
                          }
                        }}
                      >
                        使用最新内容重新编辑
                      </Button>
                    )}
                  </div>
                </div>
              </details>
            )}
          </div>
        )}

        <footer className="sticky bottom-0 z-10 -mx-6 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-popover/75 px-6 py-4 backdrop-blur-md">
          <span className="mr-auto text-xs text-muted-foreground">{dirty ? '草稿尚未保存' : '仅你可见'}</span>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy}>
            <Save data-icon="inline-start" />
            {command.pending ? '正在保存…' : '保存收藏'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
