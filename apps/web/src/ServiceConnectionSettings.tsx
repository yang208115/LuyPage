import { useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  ConnectionAuthMode,
  MutationResult,
  ServiceConnection,
  ServiceProvider,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { useIntegrationsOverview } from './data';
import { useSession } from './session';
import { ErrorNotice } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';

const PROVIDER_META: Record<
  ServiceProvider,
  {
    title: string;
    defaultName: string;
    defaultUrl: string;
    description: string;
    icon: typeof ShieldCheck;
  }
> = {
  luyca: {
    title: 'LuyCA 私有证书中心',
    defaultName: 'LuyCA',
    defaultUrl: 'https://ca.int.lyuy.top',
    description:
      '支持公开信任页免凭据聚合，或配置只读 workload / 个人 mTLS 证书开启 SSH 签发与证书列表同步。私钥由 LUYPAGE_MASTER_KEY 经 AES-256-GCM 加密存储。',
    icon: ShieldCheck,
  },
  nekops: {
    title: 'NekOps 运维与资产平台',
    defaultName: 'NekOps',
    defaultUrl: 'https://127.0.0.1:5896',
    description:
      '同步服务器节点负载、站点 HTTPS 探测及 VPS/域名/订阅续费台账，支持在工作台一键触发 Agent 实时巡检。',
    icon: Server,
  },
};

function ProviderConnectorForm({
  provider,
  existing,
  onSaved,
}: {
  provider: ServiceProvider;
  existing: ServiceConnection | undefined;
  onSaved: (msg: string) => void;
}) {
  const meta = PROVIDER_META[provider];
  const Icon = meta.icon;
  const { send, session } = useSession();
  const client = useQueryClient();
  const saveCmd = useCommand(send);
  const syncCmd = useCommand(send);

  const [name, setName] = useState(existing?.name ?? meta.defaultName);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? meta.defaultUrl);
  const [browserUrl, setBrowserUrl] = useState(existing?.browserUrl ?? meta.defaultUrl);
  const [authMode, setAuthMode] = useState<ConnectionAuthMode>(
    existing?.authMode ?? (provider === 'luyca' ? 'none' : 'mtls_cert'),
  );
  const [pollIntervalSec, setPollIntervalSec] = useState(existing?.pollIntervalSec ?? 120);
  const [bearerToken, setBearerToken] = useState('');
  const [clientCertPem, setClientCertPem] = useState('');
  const [clientKeyPem, setClientKeyPem] = useState('');
  const [caCertPem, setCaCertPem] = useState('');
  const [showPemFields, setShowPemFields] = useState(!existing);

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleSaveAndSync(e: React.FormEvent) {
    e.preventDefault();
    if (saveCmd.pending || syncCmd.pending) return;

    const credentialsPayload: Record<string, string> = {};
    if (bearerToken.trim()) credentialsPayload.bearerToken = bearerToken.trim();
    if (clientCertPem.trim()) credentialsPayload.clientCertPem = clientCertPem.trim();
    if (clientKeyPem.trim()) credentialsPayload.clientKeyPem = clientKeyPem.trim();
    if (caCertPem.trim()) credentialsPayload.caCertPem = caCertPem.trim();

    await saveCmd.execute<MutationResult<ServiceConnection>>(
      '/api/integrations/connections',
      'PUT',
      {
        provider,
        name: name.trim() || meta.defaultName,
        baseUrl: baseUrl.trim(),
        browserUrl: browserUrl.trim() || baseUrl.trim(),
        authMode,
        enabled: true,
        pollIntervalSec,
        ...(Object.keys(credentialsPayload).length > 0 ? { credentials: credentialsPayload } : {}),
        ...(existing ? { version: existing.version } : {}),
      },
    );

    setBearerToken('');
    setClientCertPem('');
    setClientKeyPem('');
    setCaCertPem('');
    setShowPemFields(false);

    try {
      await syncCmd.execute(`/api/integrations/connections/${provider}/sync`, 'POST', {});
      onSaved(`${meta.title} 已保存并同步成功`);
    } catch {
      onSaved(`${meta.title} 配置已保存（首次连通测试未通过，请检查下方错误提示）`);
    }
    invalidateAll();
  }

  async function handleManualSync() {
    if (!existing || syncCmd.pending) return;
    await syncCmd.execute(`/api/integrations/connections/${provider}/sync`, 'POST', {});
    invalidateAll();
    onSaved(`${existing.name} 数据已刷新`);
  }

  async function handleDelete() {
    if (!existing || saveCmd.pending) return;
    if (!window.confirm(`确定移除 ${existing.name} 连接器及本地缓存快照吗？`)) return;
    await saveCmd.execute(`/api/integrations/connections/${provider}`, 'DELETE', {
      version: existing.version,
    });
    invalidateAll();
    onSaved(`已移除 ${existing.name} 连接`);
  }

  return (
    <Card className="flex flex-col gap-3.5 border-border/80 bg-popover/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Icon className="size-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold">{meta.title}</strong>
              {existing ? (
                <Badge
                  variant={
                    existing.lastStatus === 'ok'
                      ? 'secondary'
                      : existing.lastStatus === 'error'
                        ? 'destructive'
                        : 'outline'
                  }
                  className="text-[10px]"
                >
                  {existing.lastStatus === 'ok'
                    ? '已连通'
                    : existing.lastStatus === 'degraded'
                      ? '公开只读模式'
                      : existing.lastStatus === 'error'
                        ? '同步异常'
                        : '待同步'}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[10px]">
                  未配置
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {meta.description}
            </p>
          </div>
        </div>

        {existing && (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={syncCmd.pending}
              onClick={() => void handleManualSync()}
            >
              <RefreshCw className={syncCmd.pending ? 'size-3.5 spin' : 'size-3.5'} />
              立即同步
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`移除 ${existing.name}`}
              disabled={saveCmd.pending}
              onClick={() => void handleDelete()}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        )}
      </div>

      {existing?.lastError && (
        <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
          上次同步提示：{existing.lastError}
        </p>
      )}
      <ErrorNotice error={saveCmd.error ?? syncCmd.error} />

      <form onSubmit={e => void handleSaveAndSync(e)} className="flex flex-col gap-3">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">服务端拉取地址（内网 / 本机）</label>
            <Input
              required
              value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)}
              placeholder={meta.defaultUrl}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">浏览器跳转地址（控制台深链）</label>
            <Input
              value={browserUrl}
              onChange={e => setBrowserUrl(e.target.value)}
              placeholder={meta.defaultUrl}
            />
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">显示名称</label>
            <Input
              required
              maxLength={40}
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">认证方式</label>
            <NativeSelect
              aria-label={`${meta.title}认证方式`}
              value={authMode}
              onChange={e => {
                setAuthMode(e.target.value as ConnectionAuthMode);
                setShowPemFields(true);
              }}
            >
              <option value="none">无客户端凭据（公开接口）</option>
              <option value="mtls_cert">LuyCA mTLS 客户端证书 (PEM)</option>
              <option value="bearer">Bearer Token</option>
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">自动同步间隔（秒）</label>
            <Input
              type="number"
              min={30}
              max={86400}
              value={pollIntervalSec}
              onChange={e => setPollIntervalSec(Number(e.target.value) || 120)}
            />
          </div>
        </div>

        {existing && (existing.hasCredentials.clientCert || existing.hasCredentials.caCert || existing.hasCredentials.bearerToken) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5" />
              已加密保存：
              {[
                existing.hasCredentials.clientCert && 'mTLS 客户端证书+私钥',
                existing.hasCredentials.caCert && '自定义 Root CA',
                existing.hasCredentials.bearerToken && 'Bearer Token',
              ]
                .filter(Boolean)
                .join('、')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => setShowPemFields(v => !v)}
            >
              <KeyRound className="size-3" />
              {showPemFields ? '收起凭据输入' : '更换凭据'}
            </Button>
          </div>
        )}

        {(showPemFields || !existing) && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-background/40 p-3">
            {authMode === 'bearer' && (
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">Bearer Token</label>
                <Input
                  type="password"
                  value={bearerToken}
                  onChange={e => setBearerToken(e.target.value)}
                  placeholder={existing?.hasCredentials.bearerToken ? '留空保留原已加密 Token' : '输入访问令牌'}
                />
              </div>
            )}

            {authMode === 'mtls_cert' && (
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">客户端证书 PEM (cert.pem)</label>
                  <Textarea
                    rows={3}
                    value={clientCertPem}
                    onChange={e => setClientCertPem(e.target.value)}
                    placeholder="-----BEGIN CERTIFICATE-----..."
                    className="font-mono text-[11px]"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">客户端私钥 PEM (key.pem)</label>
                  <Textarea
                    rows={3}
                    value={clientKeyPem}
                    onChange={e => setClientKeyPem(e.target.value)}
                    placeholder="-----BEGIN PRIVATE KEY-----..."
                    className="font-mono text-[11px]"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground">
                服务端 HTTPS 根证书 PEM（可选，内网 `int.lyuy.top` 绿锁请粘贴 `luy-tls-root-ca.crt`）
              </label>
              <Textarea
                rows={2}
                value={caCertPem}
                onChange={e => setCaCertPem(e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----..."
                className="font-mono text-[11px]"
              />
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={saveCmd.pending || syncCmd.pending}>
            {saveCmd.pending || syncCmd.pending ? '正在保存并测试连接…' : '保存并同步'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function ServiceConnectionSettings({
  onNotify,
}: {
  onNotify: (message: string) => void;
}) {
  const overview = useIntegrationsOverview();
  const connections = overview.data?.connections ?? [];

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">自建基础设施连接器</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          连接 LuyCA 与 NekOps 后，首页组件、全局命令面板与统一消息中心会自动同步最新状态
        </p>
      </div>
      <ErrorNotice error={overview.error} retry={() => void overview.refetch()} />
      {(['luyca', 'nekops'] as const).map(provider => {
        const existing = connections.find(c => c.provider === provider);
        return (
          <ProviderConnectorForm
            key={`${provider}-${existing?.version ?? 0}`}
            provider={provider}
            existing={existing}
            onSaved={onNotify}
          />
        );
      })}
    </section>
  );
}
