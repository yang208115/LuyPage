import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, Check, FolderInput, LoaderCircle, RefreshCw, Settings2, Sparkles, Tags, X,
} from 'lucide-react';
import {
  AI_DEFAULT_BATCH_SIZE,
  AI_MAX_INSTRUCTION_LENGTH,
  nameKey,
  type AiGroupTarget,
  type AiOrganizeApplyResult,
  type AiOrganizePlan,
  type AiOrganizeScope,
  type AiOrganizeSuggestion,
  type AiTagTarget,
  type Bookmark,
  type Group,
} from '@luypage/contracts';
import { useCommand } from './api';
import { useAiSettings } from './data';
import { useSession } from './session';
import { domainOf, ErrorNotice, Modal } from './ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const QUICK_INSTRUCTIONS = [
  '优先归入现有分组，尽量少建新分组',
  '按技术栈、工具用途和内容领域细化标签',
  '保持标签精炼，每条最多建议 2 个核心标签',
];

type Phase = 'setup' | 'preview' | 'done';

interface EditableItem {
  suggestion: AiOrganizeSuggestion;
  included: boolean;
  group: AiGroupTarget;
  addTags: AiTagTarget[];
}

function encodeGroupValue(group: AiGroupTarget): string {
  if (group.mode === 'keep') return 'keep';
  if (group.mode === 'ungrouped') return 'ungrouped';
  if (group.mode === 'existing') return `existing:${group.id}`;
  return `new:${group.name}`;
}

function decodeGroupValue(value: string, groups: Group[]): AiGroupTarget {
  if (value === 'keep') return { mode: 'keep' };
  if (value === 'ungrouped') return { mode: 'ungrouped' };
  if (value.startsWith('existing:')) {
    const id = value.slice('existing:'.length);
    const group = groups.find(item => item.id === id);
    return group ? { mode: 'existing', id: group.id, name: group.name } : { mode: 'keep' };
  }
  if (value.startsWith('new:')) {
    return { mode: 'new', name: value.slice('new:'.length) };
  }
  return { mode: 'keep' };
}

function stripGroupDisplayName(group: AiGroupTarget): AiOrganizeApplyItemGroup {
  if (group.mode === 'keep') return { mode: 'keep' };
  if (group.mode === 'ungrouped') return { mode: 'ungrouped' };
  if (group.mode === 'existing') return { mode: 'existing', id: group.id };
  return { mode: 'new', name: group.name };
}

type AiOrganizeApplyItemGroup =
  | { mode: 'keep' }
  | { mode: 'ungrouped' }
  | { mode: 'existing'; id: string }
  | { mode: 'new'; name: string };

export function AiOrganizerModal({
  groups,
  counts,
  initialScope,
  initialGroupId,
  selectedBookmarks,
  onOpenSettings,
  onRefresh,
  onClose,
}: {
  groups: Group[];
  counts?: { active: number; ungrouped: number };
  initialScope?: AiOrganizeScope;
  initialGroupId?: string;
  selectedBookmarks: Bookmark[];
  onOpenSettings: () => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { send } = useSession();
  const applyCommand = useCommand(send);
  const settingsQuery = useAiSettings(true);
  const aiSettings = settingsQuery.data;

  const defaultScope: AiOrganizeScope = initialScope
    ?? (selectedBookmarks.length > 0
      ? 'selected'
      : initialGroupId && initialGroupId !== 'ungrouped'
        ? 'group'
        : (counts?.ungrouped ?? 0) > 0
          ? 'ungrouped'
          : 'all');

  const [phase, setPhase] = useState<Phase>('setup');
  const [scope, setScope] = useState<AiOrganizeScope>(defaultScope);
  const [groupId, setGroupId] = useState<string>(
    initialGroupId && initialGroupId !== 'ungrouped' ? initialGroupId : (groups[0]?.id ?? ''),
  );
  const [assignGroups, setAssignGroups] = useState(true);
  const [allowNewGroups, setAllowNewGroups] = useState(true);
  const [assignTags, setAssignTags] = useState(true);
  const [allowNewTags, setAllowNewTags] = useState(true);
  const [instruction, setInstruction] = useState('');

  const [analyzing, setAnalyzing] = useState(false);
  const [planError, setPlanError] = useState<Error | null>(null);
  const [plan, setPlan] = useState<AiOrganizePlan | null>(null);
  const [editableItems, setEditableItems] = useState<EditableItem[]>([]);
  const [applyResult, setApplyResult] = useState<AiOrganizeApplyResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function runAnalyze() {
    if (analyzing) return;
    setPlanError(null);
    applyCommand.clearError();
    const controller = new AbortController();
    abortRef.current = controller;
    setAnalyzing(true);
    try {
      const result = await send<AiOrganizePlan>('/api/ai/organize/plan', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          scope,
          ...(scope === 'group' ? { groupId } : {}),
          ...(scope === 'selected' ? { bookmarkIds: selectedBookmarks.map(item => item.id) } : {}),
          limit: AI_DEFAULT_BATCH_SIZE,
          assignGroups,
          allowNewGroups,
          assignTags,
          allowNewTags,
          instruction: instruction.trim(),
        }),
      });
      setPlan(result);
      setEditableItems(
        result.items.map(item => ({
          suggestion: item,
          included: true,
          group: item.suggestedGroup,
          addTags: item.addTags,
        })),
      );
      setPhase('preview');
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setPlanError(cause instanceof Error ? cause : new Error('AI 分析未能完成，请重试。'));
    } finally {
      abortRef.current = null;
      setAnalyzing(false);
    }
  }

  function cancelAnalyze() {
    abortRef.current?.abort();
    abortRef.current = null;
    setAnalyzing(false);
  }

  const actionableItems = useMemo(
    () =>
      editableItems.filter(
        item => item.included && (item.group.mode !== 'keep' || item.addTags.length > 0),
      ),
    [editableItems],
  );

  const pendingNewCollections = useMemo(() => {
    const newGroupNames = new Map<string, string>();
    const newTagNames = new Map<string, string>();
    for (const item of actionableItems) {
      if (item.group.mode === 'new') {
        const key = nameKey(item.group.name);
        if (!newGroupNames.has(key)) newGroupNames.set(key, item.group.name);
      }
      for (const tag of item.addTags) {
        if (tag.mode === 'new') {
          const key = nameKey(tag.name);
          if (!newTagNames.has(key)) newTagNames.set(key, tag.name);
        }
      }
    }
    return { groups: [...newGroupNames.values()], tags: [...newTagNames.values()] };
  }, [actionableItems]);

  async function applyPlan() {
    if (!actionableItems.length || applyCommand.pending) return;
    try {
      const outcome = await applyCommand.execute<AiOrganizeApplyResult>('/api/ai/organize/apply', 'POST', {
        items: actionableItems.map(item => ({
          bookmarkId: item.suggestion.bookmarkId,
          version: item.suggestion.version,
          group: stripGroupDisplayName(item.group),
          addTags: item.addTags.map(tag =>
            tag.mode === 'existing' ? { mode: 'existing', id: tag.id } : { mode: 'new', name: tag.name },
          ),
        })),
      });
      setApplyResult(outcome);
      setPhase('done');
      onRefresh();
    } catch {
      /* Preserve current selection and operation ID on failure for safe retry. */
    }
  }

  const busy = analyzing || applyCommand.pending;
  const allIncluded = editableItems.length > 0 && editableItems.every(item => item.included);

  const scopeOptions: { value: AiOrganizeScope; label: string; hint: string; available: boolean }[] = [
    {
      value: 'ungrouped',
      label: '未分组收藏',
      hint: counts ? `${counts.ungrouped} 条` : '自动归类',
      available: true,
    },
    ...(selectedBookmarks.length > 0
      ? [
          {
            value: 'selected' as const,
            label: '当前已选',
            hint: `${selectedBookmarks.length} 条`,
            available: true,
          },
        ]
      : []),
    {
      value: 'group',
      label: '指定分组',
      hint: groups.length ? `${groups.length} 个分组可选` : '暂无分组',
      available: groups.length > 0,
    },
    {
      value: 'all',
      label: '全部收藏',
      hint: counts ? `${counts.active} 条` : '全库整理',
      available: true,
    },
  ];

  return (
    <Modal
      wide
      title="AI 整理收藏"
      subtitle="根据标题、网址与备注自动建议分组和标签，预览确认后再写入。"
      onClose={() => {
        if (analyzing) cancelAnalyze();
        if (!applyCommand.pending) onClose();
      }}
    >
      {settingsQuery.isPending ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
          <LoaderCircle className="size-4 spin" />
          <span>正在读取 AI 配置…</span>
        </div>
      ) : !aiSettings?.configured ? (
        <div className="flex flex-col gap-4 py-2">
          <ErrorNotice error={settingsQuery.error} retry={() => void settingsQuery.refetch()} />
          <Card className="flex flex-col items-start gap-3 p-5 shadow-none">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Sparkles className="size-4 text-primary" />
              <span>尚未配置 AI 模型</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              请先在设置中填写兼容 OpenAI 协议的接口地址、API Key 和模型名称，之后即可一键整理分组与标签。
            </p>
            <Button onClick={onOpenSettings}>
              <Settings2 data-icon="inline-start" />
              前往配置 AI 模型
            </Button>
          </Card>
        </div>
      ) : phase === 'setup' ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/60 px-3.5 py-2.5 text-xs">
            <span className="flex items-center gap-2 text-muted-foreground">
              <Sparkles className="size-3.5 text-primary" />
              <span>当前模型：</span>
              <Badge variant="secondary">{aiSettings.model}</Badge>
            </span>
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={busy} onClick={onOpenSettings}>
              修改模型配置
            </Button>
          </div>

          <fieldset disabled={busy}>
            <FieldGroup>
              <Field>
                <FieldLabel>整理范围</FieldLabel>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {scopeOptions.map(option => {
                    const active = scope === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        disabled={!option.available}
                        aria-pressed={active}
                        onClick={() => setScope(option.value)}
                        className={cn(
                          'flex flex-col items-start gap-0.5 rounded-xl border p-2.5 text-left transition-colors disabled:opacity-45',
                          active
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border bg-card/70 text-foreground hover:bg-accent',
                        )}
                      >
                        <strong className="text-xs font-semibold">{option.label}</strong>
                        <span className="text-[11px] text-muted-foreground">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </Field>

              {scope === 'group' && groups.length > 0 && (
                <Field>
                  <FieldLabel htmlFor="ai-scope-group">选择分组</FieldLabel>
                  <NativeSelect
                    id="ai-scope-group"
                    value={groupId}
                    onChange={event => setGroupId(event.target.value)}
                  >
                    {groups.map(group => (
                      <option key={group.id} value={group.id}>
                        {group.name}（{group.count} 条）
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              )}

              <Card className="flex flex-col gap-3 p-3.5 shadow-none">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <strong className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <FolderInput className="size-3.5 text-primary" />
                      自动归类分组
                    </strong>
                    <p className="text-[11px] text-muted-foreground">优先匹配已有分组，减少分散</p>
                  </div>
                  <Switch
                    aria-label="自动归类分组"
                    checked={assignGroups}
                    onChange={event => setAssignGroups(event.target.checked)}
                  />
                </div>
                {assignGroups && (
                  <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                    <span>允许建议新建分组</span>
                    <Switch
                      aria-label="允许建议新建分组"
                      checked={allowNewGroups}
                      onChange={event => setAllowNewGroups(event.target.checked)}
                    />
                  </label>
                )}

                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                  <div className="min-w-0">
                    <strong className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Tags className="size-3.5 text-primary" />
                      自动打标签
                    </strong>
                    <p className="text-[11px] text-muted-foreground">仅增量补充新标签，保留已有标签</p>
                  </div>
                  <Switch
                    aria-label="自动打标签"
                    checked={assignTags}
                    onChange={event => setAssignTags(event.target.checked)}
                  />
                </div>
                {assignTags && (
                  <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                    <span>允许建议新建标签</span>
                    <Switch
                      aria-label="允许建议新建标签"
                      checked={allowNewTags}
                      onChange={event => setAllowNewTags(event.target.checked)}
                    />
                  </label>
                )}
              </Card>

              <Field>
                <FieldLabel htmlFor="ai-instruction">自定义整理要求（可选）</FieldLabel>
                <Textarea
                  id="ai-instruction"
                  maxLength={AI_MAX_INSTRUCTION_LENGTH}
                  placeholder="例如：把前端与 AI 工具分开归类，标签尽量简短使用中文…"
                  value={instruction}
                  onChange={event => setInstruction(event.target.value)}
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {QUICK_INSTRUCTIONS.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => setInstruction(prompt)}
                      className="rounded-full border border-border bg-card/80 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
                <FieldDescription>
                  单次最多分析 {AI_DEFAULT_BATCH_SIZE} 条收藏；若范围内超过该数量，应用后可继续整理下一批。
                </FieldDescription>
              </Field>
            </FieldGroup>
          </fieldset>

          <ErrorNotice error={planError} />

          <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {analyzing ? (
              <>
                <span className="mr-auto flex items-center gap-2 text-xs text-primary" role="status">
                  <LoaderCircle className="size-3.5 spin" />
                  正在调用 {aiSettings.model} 分析收藏…
                </span>
                <Button variant="outline" onClick={cancelAnalyze}>
                  取消分析
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={onClose}>
                  取消
                </Button>
                <Button
                  disabled={
                    (!assignGroups && !assignTags) ||
                    (scope === 'group' && !groupId) ||
                    (scope === 'selected' && selectedBookmarks.length === 0)
                  }
                  onClick={() => void runAnalyze()}
                >
                  <Sparkles data-icon="inline-start" />
                  开始 AI 分析
                </Button>
              </>
            )}
          </footer>
        </div>
      ) : phase === 'preview' && plan ? (
        <div className="flex flex-col gap-3.5">
          <Alert variant="default" role="status">
            <Sparkles className="text-primary" />
            <div className="min-w-0 flex-1">
              <AlertTitle>AI 整理方案已生成</AlertTitle>
              <AlertDescription>
                <p>{plan.summary}</p>
                <p className="text-[11px] text-muted-foreground">
                  范围内共 {plan.totalInScope} 条 · 本次分析 {plan.analyzedCount} 条 · 建议调整 {plan.items.length} 条 · 无需改动 {plan.unchangedCount} 条
                </p>
              </AlertDescription>
            </div>
          </Alert>

          {!editableItems.length ? (
            <Card className="flex flex-col items-center gap-2 py-8 text-center shadow-none">
              <p className="text-sm font-medium text-foreground">当前没有需要调整的收藏</p>
              <p className="text-xs text-muted-foreground">
                所选收藏暂无可补充的分组或标签建议，你可以调整范围或自定义要求后重新分析。
              </p>
            </Card>
          ) : (
            <>
              {(pendingNewCollections.groups.length > 0 || pendingNewCollections.tags.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
                  <span className="font-medium text-primary">将自动创建：</span>
                  {pendingNewCollections.groups.map(name => (
                    <Badge key={`ng:${name}`} variant="outline" className="border-primary/35 bg-card/80">
                      分组 · {name}
                    </Badge>
                  ))}
                  {pendingNewCollections.tags.map(name => (
                    <Badge key={`nt:${name}`} variant="secondary">
                      #{name}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 px-1 text-xs">
                <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={allIncluded}
                    onChange={event =>
                      setEditableItems(current =>
                        current.map(item => ({ ...item, included: event.target.checked })),
                      )
                    }
                  />
                  <span>全选建议（已选 {actionableItems.length} / {editableItems.length} 条）</span>
                </label>
              </div>

              <div className="flex max-h-[45vh] flex-col gap-2.5 overflow-y-auto pr-1">
                {editableItems.map((item, idx) => {
                  const { suggestion } = item;
                  const newGroupOptions =
                    suggestion.suggestedGroup.mode === 'new' ? [suggestion.suggestedGroup.name] : [];

                  return (
                    <Card
                      key={suggestion.bookmarkId}
                      className={cn(
                        'flex flex-col gap-2 p-3 shadow-none transition-opacity',
                        !item.included && 'opacity-55',
                      )}
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 shrink-0 accent-primary"
                          aria-label={`选择 ${suggestion.title}`}
                          checked={item.included}
                          onChange={event =>
                            setEditableItems(current =>
                              current.map((entry, i) =>
                                i === idx ? { ...entry, included: event.target.checked } : entry,
                              ),
                            )
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <strong className="truncate text-sm font-medium text-foreground">
                              {suggestion.title}
                            </strong>
                            <span className="text-[11px] text-muted-foreground">
                              {domainOf(suggestion.url)}
                            </span>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                            <Badge variant="outline" className="text-muted-foreground">
                              {suggestion.currentGroupName ?? '未分组'}
                            </Badge>
                            <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                            <NativeSelect
                              aria-label={`调整 ${suggestion.title} 的分组`}
                              className="h-7 w-auto min-w-32 text-xs"
                              value={encodeGroupValue(item.group)}
                              onChange={event => {
                                const nextGroup = decodeGroupValue(event.target.value, groups);
                                setEditableItems(current =>
                                  current.map((entry, i) =>
                                    i === idx ? { ...entry, group: nextGroup } : entry,
                                  ),
                                );
                              }}
                            >
                              <option value="keep">保持不变</option>
                              <option value="ungrouped">设为未分组</option>
                              {newGroupOptions.map(name => (
                                <option key={`new:${name}`} value={`new:${name}`}>
                                  新建分组：{name}
                                </option>
                              ))}
                              {groups.map(group => (
                                <option key={group.id} value={`existing:${group.id}`}>
                                  {group.name}
                                </option>
                              ))}
                            </NativeSelect>
                            {item.group.mode === 'new' && (
                              <Badge variant="default" className="text-[10px]">
                                新分组
                              </Badge>
                            )}
                          </div>

                          {item.addTags.length > 0 && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-muted-foreground">新增标签：</span>
                              {item.addTags.map(tag => (
                                <span
                                  key={`${tag.mode}:${tag.name}`}
                                  className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/8 px-2 py-0.5 text-[11px] text-primary"
                                >
                                  <span>+{tag.name}</span>
                                  {tag.mode === 'new' && (
                                    <span className="rounded bg-primary/15 px-1 text-[10px] font-medium">新</span>
                                  )}
                                  <button
                                    type="button"
                                    aria-label={`移除标签 ${tag.name}`}
                                    onClick={() =>
                                      setEditableItems(current =>
                                        current.map((entry, i) =>
                                          i === idx
                                            ? {
                                                ...entry,
                                                addTags: entry.addTags.filter(
                                                  t => !(t.mode === tag.mode && t.name === tag.name),
                                                ),
                                              }
                                            : entry,
                                        ),
                                      )
                                    }
                                    className="rounded-full p-0.5 hover:bg-primary/20"
                                  >
                                    <X className="size-2.5" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                            {suggestion.reason}
                          </p>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </>
          )}

          <ErrorNotice error={applyCommand.error} />

          <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Button
              variant="outline"
              disabled={applyCommand.pending}
              onClick={() => {
                applyCommand.clearError();
                setPhase('setup');
              }}
            >
              <RefreshCw data-icon="inline-start" />
              重新分析
            </Button>
            <Button variant="outline" disabled={applyCommand.pending} onClick={onClose}>
              取消
            </Button>
            {editableItems.length > 0 && (
              <Button
                disabled={applyCommand.pending || actionableItems.length === 0}
                onClick={() => void applyPlan()}
              >
                {applyCommand.pending && <LoaderCircle className="spin" data-icon="inline-start" />}
                {applyCommand.pending ? '正在应用…' : `确认应用（${actionableItems.length} 条）`}
              </Button>
            )}
          </footer>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {applyResult && (
            <Alert variant={applyResult.failed ? 'warning' : 'success'} role="status">
              <Check />
              <div className="flex flex-col gap-1.5">
                <AlertTitle>
                  整理完成：成功 {applyResult.succeeded} 条
                  {applyResult.failed > 0 ? `，失败 ${applyResult.failed} 条` : ''}
                </AlertTitle>
                <AlertDescription>
                  <p>
                    新建分组 {applyResult.createdGroups.length} 个，新建标签 {applyResult.createdTags.length} 个。
                  </p>
                  {applyResult.failed > 0 && (
                    <ul className="list-disc pl-4">
                      {applyResult.items
                        .filter(item => !item.success)
                        .map(item => {
                          const title =
                            plan?.items.find(s => s.bookmarkId === item.bookmarkId)?.title ?? item.bookmarkId;
                          return (
                            <li key={item.bookmarkId}>
                              {title}：{item.message || item.code || '未能应用'}
                            </li>
                          );
                        })}
                    </ul>
                  )}
                </AlertDescription>
              </div>
            </Alert>
          )}

          <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {plan && plan.totalInScope > plan.analyzedCount && (
              <Button
                variant="outline"
                onClick={() => {
                  setPlan(null);
                  setEditableItems([]);
                  setApplyResult(null);
                  setPhase('setup');
                }}
              >
                继续整理下一批
              </Button>
            )}
            <Button onClick={onClose}>完成</Button>
          </footer>
        </div>
      )}
    </Modal>
  );
}
