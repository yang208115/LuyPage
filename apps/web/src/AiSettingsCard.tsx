import { useEffect, useState } from 'react';
import { Check, LoaderCircle, Sparkles, Trash2 } from 'lucide-react';
import type { AiSettings, AiTestResult } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useAiSettings } from './data';
import { useSession } from './session';
import { ErrorNotice } from './ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

const PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
] as const;

export function AiSettingsCard({
  onBusy,
  onOrganize,
}: {
  onBusy?: (busy: boolean) => void;
  onOrganize?: () => void;
}) {
  const { session, send } = useSession();
  const queryClient = useQueryClient();
  const settingsQuery = useAiSettings(true);
  const settings = settingsQuery.data;

  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [initialized, setInitialized] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [savedNotice, setSavedNotice] = useState('');
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);

  const busy = saving || testing || clearing;

  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);

  useEffect(() => {
    if (!settings || initialized) return;
    setBaseUrl(settings.baseUrl || '');
    setModel(settings.model || '');
    setInitialized(true);
  }, [settings, initialized]);

  async function refreshSettings(next?: AiSettings) {
    if (next) {
      queryClient.setQueryData(['private', session.user.id, 'ai-settings'], next);
    } else {
      await queryClient.invalidateQueries({ queryKey: ['private', session.user.id, 'ai-settings'] });
    }
  }

  async function handleTest() {
    setTesting(true);
    setError(null);
    setTestResult(null);
    setSavedNotice('');
    try {
      const result = await send<AiTestResult>('/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: baseUrl.trim() || undefined,
          model: model.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      setTestResult(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('连接测试失败。'));
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    setTestResult(null);
    setSavedNotice('');
    try {
      const next = await send<AiSettings>('/api/ai/settings', {
        method: 'PUT',
        body: JSON.stringify({
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      setApiKey('');
      setBaseUrl(next.baseUrl);
      setModel(next.model);
      await refreshSettings(next);
      setSavedNotice('AI 模型配置已保存');
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('保存 AI 配置失败。'));
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    if (!window.confirm('确认清除已保存的 AI 接口配置和 API Key？')) return;
    setClearing(true);
    setError(null);
    setTestResult(null);
    setSavedNotice('');
    try {
      await send<{ cleared: true }>('/api/ai/settings', {
        method: 'DELETE',
        body: JSON.stringify({}),
      });
      setBaseUrl('');
      setModel('');
      setApiKey('');
      await refreshSettings({
        configured: false,
        baseUrl: '',
        model: '',
        hasApiKey: false,
        apiKeyHint: null,
        updatedAt: null,
      });
      setSavedNotice('AI 配置已清除');
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('清除配置失败。'));
    } finally {
      setClearing(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4 shadow-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Sparkles size={16} className="text-primary" />
          AI 整理模型
        </h3>
        <Badge variant={settings?.configured ? 'default' : 'secondary'}>
          {settingsQuery.isPending ? '读取中…' : settings?.configured ? '已配置' : '未配置'}
        </Badge>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        接入兼容 OpenAI 协议的模型接口（如 OpenAI、DeepSeek、OpenRouter 或中转站），用于智能归类分组与生成标签。
      </p>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-muted-foreground">快捷预设：</span>
        {PRESETS.map(preset => (
          <Button
            key={preset.id}
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            disabled={busy}
            onClick={() => {
              setBaseUrl(preset.baseUrl);
              if (!model.trim()) setModel(preset.model);
              setError(null);
              setTestResult(null);
            }}
          >
            {preset.label}
          </Button>
        ))}
      </div>

      <fieldset disabled={busy || settingsQuery.isPending}>
        <FieldGroup className="gap-3">
          <Field>
            <FieldLabel htmlFor="ai-base-url">接口地址 (Base URL)</FieldLabel>
            <Input
              id="ai-base-url"
              type="url"
              placeholder="https://api.openai.com/v1"
              value={baseUrl}
              onChange={event => setBaseUrl(event.target.value)}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="ai-api-key">API Key</FieldLabel>
            <Input
              id="ai-api-key"
              type="password"
              autoComplete="off"
              placeholder={
                settings?.hasApiKey
                  ? `已保存（${settings.apiKeyHint ?? '••••'}），留空保持不变`
                  : 'sk-...'
              }
              value={apiKey}
              onChange={event => setApiKey(event.target.value)}
            />
            <FieldDescription>密钥仅保存在当前账号的服务端配置中，不会下发回浏览器或包含在导出文件中。</FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="ai-model">模型名称</FieldLabel>
            <Input
              id="ai-model"
              type="text"
              placeholder="gpt-4o-mini / deepseek-chat"
              value={model}
              onChange={event => setModel(event.target.value)}
            />
          </Field>
        </FieldGroup>
      </fieldset>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        仅当你手动发起 AI 整理时，才会将所选范围内收藏的标题、域名路径与备注发送至上述接口。
      </p>

      {testResult && (
        <Alert variant="success" role="status">
          <Check />
          <div className="flex flex-col gap-0.5">
            <AlertTitle>连接成功</AlertTitle>
            <AlertDescription>
              模型 {testResult.model} 响应正常（耗时 {testResult.latencyMs} ms）。
            </AlertDescription>
          </div>
        </Alert>
      )}

      {savedNotice && (
        <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400" role="status">
          {savedNotice}
        </p>
      )}

      <ErrorNotice error={error || settingsQuery.error} />

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || settingsQuery.isPending || !baseUrl.trim() || !model.trim()}
          onClick={() => void handleTest()}
        >
          {testing && <LoaderCircle className="spin" data-icon="inline-start" />}
          {testing ? '测试中…' : '测试连接'}
        </Button>

        <Button
          type="button"
          size="sm"
          disabled={busy || settingsQuery.isPending || !baseUrl.trim() || !model.trim()}
          onClick={() => void handleSave()}
        >
          {saving && <LoaderCircle className="spin" data-icon="inline-start" />}
          {saving ? '保存中…' : '保存 AI 配置'}
        </Button>

        {settings?.configured && onOrganize && (
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onOrganize}>
            <Sparkles data-icon="inline-start" />
            开始 AI 整理
          </Button>
        )}

        {settings?.configured && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={busy}
            onClick={() => void handleClear()}
          >
            <Trash2 data-icon="inline-start" />
            清除配置
          </Button>
        )}
      </div>
    </Card>
  );
}
