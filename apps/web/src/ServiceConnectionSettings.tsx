import { useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cloud,
  GitPullRequest,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  verifyWorkloadClientCredentials,
  type ConnectionAuthMode,
  type CustomHttpMetricField,
  type MutationResult,
  type ServiceConnection,
  type ServiceCredentialsInput,
  type WorkloadPolicySummary,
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
import { cn } from '@/lib/utils';

type SingletonProvider = 'luyca' | 'nekops' | 'metapi' | 'sub2api' | 'github' | 'cloudflare';

const SINGLETON_PROVIDER_META: Record<
  SingletonProvider,
  {
    title: string;
    defaultName: string;
    defaultUrl: string;
    defaultBrowserUrl: string;
    defaultAuthMode: ConnectionAuthMode;
    description: string;
    icon: typeof ShieldCheck;
  }
> = {
  luyca: {
    title: 'LuyCA 私有证书中心',
    defaultName: 'LuyCA',
    defaultUrl: 'https://ca.int.lyuy.top',
    defaultBrowserUrl: 'https://ca.int.lyuy.top',
    defaultAuthMode: 'none',
    description:
      '支持公开信任页免凭据聚合，或配置专用只读 workload 证书同步统计摘要（严禁向服务端上传 admin/personal 私钥；SSH 与证书签发走浏览器原生 mTLS 直连）。',
    icon: ShieldCheck,
  },
  nekops: {
    title: 'NekOps 运维与资产平台',
    defaultName: 'NekOps',
    defaultUrl: 'https://127.0.0.1:5896',
    defaultBrowserUrl: 'https://ops.int.lyuy.top',
    defaultAuthMode: 'mtls_workload',
    description:
      '推荐由服务端受控挂载专用只读 workload 证书（零私钥上传）拉取节点、监控与续费台账摘要；节点 Agent 实时巡检与资产续期由浏览器携带个人管理员 mTLS 证书直连。',
    icon: Server,
  },
  metapi: {
    title: 'Metapi AI 模型聚合网关',
    defaultName: 'Metapi',
    defaultUrl: 'http://127.0.0.1:4000',
    defaultBrowserUrl: 'http://127.0.0.1:4000',
    defaultAuthMode: 'bearer',
    description:
      '填入 Metapi AUTH_TOKEN，实时同步 24h 模型账单、TTFT 首字延迟与站点渠道状态，支持一键解除冷却与刷新余额。',
    icon: Bot,
  },
  sub2api: {
    title: 'Sub2API AI 网关',
    defaultName: 'Sub2API',
    defaultUrl: '',
    defaultBrowserUrl: '',
    defaultAuthMode: 'header',
    description:
      '填写站点根地址和管理员 API Key。全站用量与账号统计需要 dashboard.read，查看账号明细还需 accounts.read。',
    icon: Bot,
  },
  github: {
    title: 'GitHub 收件箱',
    defaultName: 'GitHub',
    defaultUrl: 'https://api.github.com',
    defaultBrowserUrl: 'https://github.com',
    defaultAuthMode: 'bearer',
    description:
      '使用经典 PAT（notifications 权限）同步未读通知，可单条标记已读并写回 GitHub。细粒度令牌不支持通知接口。',
    icon: GitPullRequest,
  },
  cloudflare: {
    title: 'Cloudflare 域名与云服务',
    defaultName: 'Cloudflare',
    defaultUrl: 'https://api.cloudflare.com/client/v4',
    defaultBrowserUrl: 'https://dash.cloudflare.com',
    defaultAuthMode: 'bearer',
    description:
      '域名需要 Zone Read 和 Zone Analytics Read。Workers、D1 用量需要目标账户的 Account Analytics Read，D1 Read 可选，用于显示库名。',
    icon: Cloud,
  },
};

/**
 * Client-side zero-leakage preflight check executed in the browser BEFORE any HTTP request
 * is dispatched to `/api/integrations/connections` (P0-#01).
 *
 * Fail-closed rules:
 * - If overview policy is still loading, failed (e.g. 503), or lacks BOTH `expectedTrustDomain` and
 *   `expectedIdentityId`, manual client certificate/private-key upload is UNCONDITIONALLY BLOCKED
 *   so an unpinned workload or high-privilege private key can NEVER be sent over the network.
 */
export async function preflightConnectorCredentialsBeforeUpload(
  authMode: ConnectionAuthMode,
  credentials: ServiceCredentialsInput,
  workloadPolicy?: WorkloadPolicySummary,
  hasExistingSavedClientCert = false,
  overviewReady = true,
): Promise<void> {
  const hasCert = Boolean(credentials.clientCertPem?.trim());
  const hasKey = Boolean(credentials.clientKeyPem?.trim());

  if (authMode !== 'mtls_cert') {
    if (hasCert || hasKey) {
      throw new Error('当前认证模式无需上传客户端证书或私钥，已自动清空私钥并拦截发送。');
    }
    if (authMode === 'mtls_workload') {
      if (!overviewReady || !workloadPolicy) {
        throw new Error('尚未从服务端加载到受控 workload 挂载状态，请刷新概览后再保存。');
      }
      if (!workloadPolicy.hasServerMountedCert) {
        throw new Error(
          '服务端尚未挂载专用只读 workload 证书（LUYPAGE_WORKLOAD_CERT_PATH），请先在 VPS 挂载证书或改用其他模式。',
        );
      }
    }
    return;
  }

  // Always validate any pasted cert first (immediately catches admin/personal/CA/expired/missing-KeyUsage)
  // and THEN enforce trusted server policy presence + exact trustDomain & identityId binding!
  const pinnedDomain = workloadPolicy?.expectedTrustDomain?.trim() || '';
  const pinnedId = workloadPolicy?.expectedIdentityId?.trim() || '';
  const hasTrustedPinnedPolicy = overviewReady && Boolean(pinnedDomain && pinnedId);

  if (!hasCert && !hasKey) {
    if (!hasExistingSavedClientCert) {
      throw new Error('请同时粘贴专用只读 workload 客户端证书与配套私钥 PEM（优先推荐使用服务端受控挂载模式）。');
    }
    if (!hasTrustedPinnedPolicy) {
      throw new Error(
        '当前无法获取服务端可信 workload 身份绑定策略（概览加载失败或未配置唯一身份 ID），已禁止提交 mTLS 变更。',
      );
    }
    return;
  }

  if (hasCert !== hasKey) {
    throw new Error('客户端证书与客户端私钥必须成对完整填写，禁止单独发送单边材料。');
  }

  if (!hasTrustedPinnedPolicy) {
    // Still run basic role check to provide accurate reason if admin/personal was pasted, then always throw!
    await verifyWorkloadClientCredentials({
      clientCertPem: credentials.clientCertPem,
      clientKeyPem: credentials.clientKeyPem,
    });
    throw new Error(
      '尚未加载到服务端可信专用 workload 身份策略（信任域与 LUYPAGE_WORKLOAD_IDENTITY_ID 必须齐全），无法确认该证书归属当前实例，已清空私钥并停止提交。',
    );
  }

  await verifyWorkloadClientCredentials(
    {
      clientCertPem: credentials.clientCertPem,
      clientKeyPem: credentials.clientKeyPem,
    },
    {
      expectedTrustDomain: pinnedDomain,
      expectedIdentityId: pinnedId,
      requirePinnedIdentity: true,
    },
  );
}

function ProviderConnectorForm({
  provider,
  existing,
  workloadPolicy,
  overviewReady,
  onSaved,
}: {
  provider: SingletonProvider;
  existing: ServiceConnection | undefined;
  workloadPolicy?: WorkloadPolicySummary;
  overviewReady: boolean;
  onSaved: (msg: string) => void;
}) {
  const meta = SINGLETON_PROVIDER_META[provider];
  const Icon = meta.icon;
  const { send, session } = useSession();
  const client = useQueryClient();
  const saveCmd = useCommand(send);
  const syncCmd = useCommand(send);

  const [name, setName] = useState(existing?.name ?? meta.defaultName);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? meta.defaultUrl);
  const [browserUrl, setBrowserUrl] = useState(existing?.browserUrl ?? meta.defaultBrowserUrl);
  const [authMode, setAuthMode] = useState<ConnectionAuthMode>(
    existing?.authMode ?? meta.defaultAuthMode,
  );
  const [pollIntervalSec, setPollIntervalSec] = useState(existing?.pollIntervalSec ?? 120);
  const [monitorCi,setMonitorCi] = useState(existing?.config.monitorCi ?? !!existing?.config.repos?.length);
  const [cfAccount,setCfAccount] = useState(existing?.config.cloudflareAccountId ?? '');
  const [quotaAlerts,setQuotaAlerts] = useState(existing?.config.freeQuotaAlerts ?? true);
  const [githubReposInput, setGithubReposInput] = useState(
    existing?.config?.repos?.join(', ') ?? '',
  );
  const [bearerToken, setBearerToken] = useState('');
  const [headerName, setHeaderName] = useState('');
  const [headerValue, setHeaderValue] = useState('');
  const [clientCertPem, setClientCertPem] = useState('');
  const [clientKeyPem, setClientKeyPem] = useState('');
  const [caCertPem, setCaCertPem] = useState('');
  const [showCredFields, setShowCredFields] = useState(!existing);
  const [localPreflightError, setLocalPreflightError] = useState<Error | null>(null);

  // If overview fails while a private key was pasted into memory, purge the private key immediately
  useEffect(() => {
    if (!overviewReady && clientKeyPem) {
      setClientKeyPem('');
    }
  }, [overviewReady, clientKeyPem]);

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function handleSaveAndSync(e: React.FormEvent) {
    e.preventDefault();
    if (saveCmd.pending || syncCmd.pending) return;
    setLocalPreflightError(null);

    const credentialsPayload: ServiceCredentialsInput = {};
    if (authMode === 'bearer' && bearerToken.trim()) {
      credentialsPayload.bearerToken = bearerToken.trim();
    }
    if (authMode === 'header') {
      if (provider === 'sub2api' && headerValue.trim()) credentialsPayload.headerName = 'x-api-key';
      else if (headerName.trim()) credentialsPayload.headerName = headerName.trim();
      if (headerValue.trim()) credentialsPayload.headerValue = headerValue.trim();
    }
    if (authMode === 'mtls_cert') {
      if (clientCertPem.trim()) credentialsPayload.clientCertPem = clientCertPem.trim();
      if (clientKeyPem.trim()) credentialsPayload.clientKeyPem = clientKeyPem.trim();
    }
    if (caCertPem.trim()) {
      credentialsPayload.caCertPem = caCertPem.trim();
    }

    // CRITICAL (P0-01): Validate certificate role, pinned workload ID, expiry, EKU & keypair match
    // locally in the browser BEFORE any network call! Immediately wipe private key from state on failure.
    try {
      await preflightConnectorCredentialsBeforeUpload(
        authMode,
        {
          clientCertPem,
          clientKeyPem,
          caCertPem,
        },
        workloadPolicy,
        Boolean(existing?.authMode === 'mtls_cert' && existing.hasCredentials.clientCert),
        overviewReady,
      );
    } catch (err) {
      setClientKeyPem('');
      setLocalPreflightError(
        err instanceof Error ? err : new Error('客户端证书本地安全预检未通过，已拦截发送'),
      );
      return;
    }

    const repos =
      provider === 'github'
        ? githubReposInput
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        : undefined;

    await saveCmd.execute<MutationResult<ServiceConnection>>(
      '/api/integrations/connections',
      'PUT',
      {
        provider,
        name: name.trim() || meta.defaultName,
        baseUrl: baseUrl.trim(),
        browserUrl: browserUrl.trim() || baseUrl.trim(),
        authMode,
        config: provider === 'github' ? { githubInbox:true, monitorCi, ...(monitorCi && repos?.length ? {repos} : {}) }
          : provider === 'cloudflare' ? {freeQuotaAlerts: quotaAlerts, ...(cfAccount.trim() ? {cloudflareAccountId:cfAccount.trim()} : {})} : {},
        enabled: true,
        pollIntervalSec,
        ...(Object.keys(credentialsPayload).length > 0 ? { credentials: credentialsPayload } : {}),
        ...(existing ? { version: existing.version } : {}),
      },
    );

    setBearerToken('');
    setHeaderValue('');
    setClientCertPem('');
    setClientKeyPem('');
    setCaCertPem('');
    setShowCredFields(false);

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

  const hasSavedCreds =
    !!existing &&
    (existing.hasCredentials.clientCert ||
      existing.hasCredentials.caCert ||
      existing.hasCredentials.bearerToken ||
      existing.hasCredentials.customHeader);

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
                      ? '部分权限模式'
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
      <ErrorNotice error={localPreflightError ?? saveCmd.error ?? syncCmd.error} />

      <form onSubmit={e => void handleSaveAndSync(e)} className="flex flex-col gap-3">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">API 拉取地址</label>
            <Input
              required
              value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)}
              placeholder={meta.defaultUrl || 'https://sub2api.example.com'}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">浏览器控制台跳转地址</label>
            <Input
              value={browserUrl}
              onChange={e => setBrowserUrl(e.target.value)}
              placeholder={meta.defaultBrowserUrl || '留空使用站点根地址'}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-[minmax(130px,0.75fr)_minmax(240px,1.55fr)_minmax(120px,0.7fr)]">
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
              disabled={provider === 'sub2api'}
              value={authMode}
              onChange={e => {
                const nextMode = e.target.value as ConnectionAuthMode;
                setAuthMode(nextMode);
                setLocalPreflightError(null);
                if (nextMode !== 'mtls_cert') {
                  setClientCertPem('');
                  setClientKeyPem('');
                }
                setShowCredFields(true);
              }}
            >
              <option value="none">无客户端凭据（公开接口）</option>
              {(provider === 'luyca' || provider === 'nekops') && (
                <option value="mtls_workload">
                  服务端挂载专用只读 workload 证书（推荐 · 零私钥上传）
                </option>
              )}
              <option value="bearer">Bearer Token</option>
              <option value="header">{provider === 'sub2api' ? '管理员 API Key' : '自定义请求头 (API Key)'}</option>
              <option value="mtls_cert">手动粘贴专用 workload 证书 (浏览器本地预检)</option>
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

        {provider === 'cloudflare' && (
          <div className="grid gap-3 text-xs">
            <label className="grid gap-1">账户 ID（可选，默认从域名自动识别）
              <Input value={cfAccount} onChange={e=>setCfAccount(e.target.value)} placeholder="指定单个 Cloudflare 账户" />
            </label>
            <label className="flex gap-2"><input type="checkbox" checked={quotaAlerts} onChange={e=>setQuotaAlerts(e.target.checked)} />
              按免费方案在 80% 和 95% 时提醒，付费账户可关闭</label>
          </div>
        )}
        {provider === 'github' && (
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={monitorCi} onChange={e=>setMonitorCi(e.target.checked)} />
            额外监控默认分支 CI 失败（需要相应仓库的 Actions 读取权限）</label>
        )}
        {provider === 'github' && monitorCi && (
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">
              重点监控仓库（最多 8 个，逗号分隔 `owner/repo`，留空则自动拉取最近推送的 6 个仓库）
            </label>
            <Input
              value={githubReposInput}
              onChange={e => setGithubReposInput(e.target.value)}
              placeholder="例如：lyuy/LuyPage, lyuy/nekops, lyuy/luyca"
            />
          </div>
        )}

        {hasSavedCreds && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5" />
              已加密保存：
              {[
                existing.hasCredentials.clientCert && 'mTLS 客户端证书+私钥',
                existing.hasCredentials.caCert && '自定义 Root CA',
                existing.hasCredentials.bearerToken && 'Bearer Token',
                existing.hasCredentials.customHeader && (provider === 'sub2api' ? '管理员 API Key' : '自定义 Header'),
              ]
                .filter(Boolean)
                .join('、')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => setShowCredFields(v => !v)}
            >
              <KeyRound className="size-3" />
              {showCredFields ? '收起凭据输入' : '更换凭据'}
            </Button>
          </div>
        )}

        {(showCredFields || !existing) &&
          (authMode !== 'none' || provider === 'luyca' || provider === 'nekops') && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-background/40 p-3">
            {authMode === 'mtls_workload' && (
              <p className="rounded-lg bg-primary/8 px-3 py-2 text-xs text-foreground">
                将直接使用服务端容器受控挂载的专用只读 workload 身份
                {workloadPolicy?.expectedIdentityId ? ` (${workloadPolicy.expectedIdentityId})` : ''}
                ，浏览器无需上传任何客户端私钥。
                {workloadPolicy && !workloadPolicy.hasServerMountedCert
                  ? '（提示：当前服务端尚未检测到 LUYPAGE_WORKLOAD_CERT_PATH 挂载文件）'
                  : ''}
              </p>
            )}
            {authMode === 'bearer' && (
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">Bearer Token</label>
                <Input
                  type="password"
                  value={bearerToken}
                  onChange={e => setBearerToken(e.target.value)}
                  placeholder={
                    existing?.hasCredentials.bearerToken ? '留空保留原已加密 Token' : '输入访问令牌'
                  }
                />
              </div>
            )}

            {provider === 'sub2api' ? (
              <label className="grid gap-1 text-xs text-muted-foreground">
                管理员 API Key
                <Input
                  required={!existing?.hasCredentials.customHeader}
                  type="password"
                  autoComplete="new-password"
                  value={headerValue}
                  onChange={e => setHeaderValue(e.target.value)}
                  placeholder={existing ? '留空保留原已加密密钥' : '输入 Sub2API 管理员 API Key'}
                />
              </label>
            ) : authMode === 'header' && (
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Header 名称</label>
                  <Input
                    value={headerName}
                    onChange={e => setHeaderName(e.target.value)}
                    placeholder="例如 X-API-Key"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Header 值</label>
                  <Input
                    type="password"
                    value={headerValue}
                    onChange={e => setHeaderValue(e.target.value)}
                    placeholder={
                      existing?.hasCredentials.customHeader ? '留空保留原已加密密钥' : '输入密钥'
                    }
                  />
                </div>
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

            {(provider === 'luyca' || provider === 'nekops' || authMode === 'mtls_cert') && (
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
            )}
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

function parseMetricsInput(raw: string): CustomHttpMetricField[] {
  return raw
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map(line => {
      const [labelPart = '', pathPart = '', unitPart = ''] = line.split('|').map(s => s.trim());
      return {
        label: labelPart || pathPart,
        path: pathPart || labelPart,
        ...(unitPart ? { unit: unitPart } : {}),
      };
    })
    .filter(item => item.label && /^[A-Za-z0-9_.-]{1,120}$/.test(item.path));
}

function serializeMetricsInput(fields: CustomHttpMetricField[] | undefined): string {
  if (!fields || fields.length === 0) return '';
  return fields.map(f => (f.unit ? `${f.label} | ${f.path} | ${f.unit}` : `${f.label} | ${f.path}`)).join('\n');
}

function CustomHttpConnectorsSection({
  connections,
  onSaved,
}: {
  connections: ServiceConnection[];
  onSaved: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const saveCmd = useCommand(send);
  const syncCmd = useCommand(send);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [browserUrl, setBrowserUrl] = useState('');
  const [authMode, setAuthMode] = useState<ConnectionAuthMode>('none');
  const [bearerToken, setBearerToken] = useState('');
  const [headerName, setHeaderName] = useState('');
  const [headerValue, setHeaderValue] = useState('');
  const [metricsText, setMetricsText] = useState('在线设备 | devices_online | 台\n拦截率 | blocked_percentage | %');

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (saveCmd.pending || syncCmd.pending) return;

    const credentials: Record<string, string> = {};
    if (authMode === 'bearer' && bearerToken.trim()) credentials.bearerToken = bearerToken.trim();
    if (authMode === 'header' && headerName.trim() && headerValue.trim()) {
      credentials.headerName = headerName.trim();
      credentials.headerValue = headerValue.trim();
    }

    const customMetrics = parseMetricsInput(metricsText);
    const created = await saveCmd.execute<MutationResult<ServiceConnection>>(
      '/api/integrations/connections',
      'PUT',
      {
        provider: 'custom_http',
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        browserUrl: browserUrl.trim() || baseUrl.trim(),
        authMode,
        config: customMetrics.length > 0 ? { customMetrics } : {},
        enabled: true,
        pollIntervalSec: 120,
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
      },
    );

    setCreating(false);
    setName('');
    setBaseUrl('');
    setBrowserUrl('');
    setBearerToken('');
    setHeaderValue('');

    try {
      await syncCmd.execute(
        `/api/integrations/connections/${encodeURIComponent(created.data.id)}/sync`,
        'POST',
        {},
      );
      onSaved(`自定义连接器「${created.data.name}」已创建并完成同步`);
    } catch {
      onSaved(`自定义连接器「${created.data.name}」已保存（首次拉取失败，请检查 JSON 地址）`);
    }
    invalidateAll();
  }

  async function handleSyncOne(conn: ServiceConnection) {
    if (syncCmd.pending) return;
    await syncCmd.execute(
      `/api/integrations/connections/${encodeURIComponent(conn.id)}/sync`,
      'POST',
      {},
    );
    invalidateAll();
    onSaved(`已刷新「${conn.name}」JSON 指标`);
  }

  async function handleDeleteOne(conn: ServiceConnection) {
    if (saveCmd.pending) return;
    if (!window.confirm(`确定移除自定义连接器「${conn.name}」吗？`)) return;
    await saveCmd.execute(
      `/api/integrations/connections/${encodeURIComponent(conn.id)}`,
      'DELETE',
      { version: conn.version },
    );
    invalidateAll();
    onSaved(`已移除「${conn.name}」`);
  }

  return (
    <Card className="flex flex-col gap-3 border-border/80 bg-popover/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-cyan-500/12 text-cyan-600 dark:text-cyan-400">
            <Webhook className="size-4" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <strong className="text-sm font-semibold">自定义 HTTP/JSON 状态连接器</strong>
              <Badge variant="outline" className="text-[10px]">
                {connections.length} 个已配置
              </Badge>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              零代码接入任意返回 JSON 的自建服务（如 AdGuard Home、Immich、QBittorrent、自定义探针），然后在桌面添加「通用 JSON 状态卡」。
            </p>
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant={creating ? 'ghost' : 'outline'}
          onClick={() => setCreating(v => !v)}
        >
          <Plus className="size-3.5" />
          {creating ? '取消新增' : '新增 JSON 接口'}
        </Button>
      </div>

      <ErrorNotice error={saveCmd.error ?? syncCmd.error} />

      {connections.length > 0 && (
        <div className="flex flex-col gap-2">
          {connections.map(conn => (
            <div
              key={conn.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-background/55 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="font-semibold text-foreground">{conn.name}</strong>
                  <Badge
                    variant={conn.lastStatus === 'ok' ? 'secondary' : conn.lastStatus === 'error' ? 'destructive' : 'outline'}
                    className="text-[10px]"
                  >
                    {conn.lastStatus === 'ok' ? '正常' : conn.lastStatus === 'error' ? '拉取失败' : '待同步'}
                  </Badge>
                  {conn.config.customMetrics && conn.config.customMetrics.length > 0 && (
                    <span className="text-[11px] text-muted-foreground">
                      映射字段：{serializeMetricsInput(conn.config.customMetrics).replace(/\n/g, ' · ')}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {conn.baseUrl}
                  {conn.lastError ? ` · 错误：${conn.lastError}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncCmd.pending}
                  onClick={() => void handleSyncOne(conn)}
                >
                  <RefreshCw className={syncCmd.pending ? 'size-3 spin' : 'size-3'} />
                  同步
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`删除 ${conn.name}`}
                  disabled={saveCmd.pending}
                  onClick={() => void handleDeleteOne(conn)}
                  className="text-destructive hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {creating && (
        <form
          onSubmit={e => void handleCreate(e)}
          className="flex flex-col gap-2.5 rounded-xl border border-border/65 bg-background/50 p-3"
        >
          <div className="grid gap-3 sm:grid-cols-[minmax(130px,0.75fr)_minmax(240px,1.55fr)_minmax(120px,0.7fr)]">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground">服务名称</label>
              <Input
                required
                maxLength={40}
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="例如 AdGuard Home"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground">JSON 接口地址</label>
              <Input
                required
                value={baseUrl}
                onChange={e => setBaseUrl(e.target.value)}
                placeholder="http://192.168.123.1:3000/control/stats"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground">控制台跳转地址（可选）</label>
              <Input
                value={browserUrl}
                onChange={e => setBrowserUrl(e.target.value)}
                placeholder="http://192.168.123.1:3000"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-[minmax(130px,0.75fr)_minmax(240px,1.55fr)_minmax(120px,0.7fr)]">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-muted-foreground">认证方式</label>
              <NativeSelect
                value={authMode}
                onChange={e => setAuthMode(e.target.value as ConnectionAuthMode)}
              >
                <option value="none">无认证</option>
                <option value="bearer">Bearer Token</option>
                <option value="header">自定义 Header</option>
              </NativeSelect>
            </div>
            {authMode === 'bearer' && (
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label className="text-xs text-muted-foreground">Bearer Token</label>
                <Input
                  type="password"
                  value={bearerToken}
                  onChange={e => setBearerToken(e.target.value)}
                  placeholder="输入访问令牌"
                />
              </div>
            )}
            {authMode === 'header' && (
              <>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Header 名称</label>
                  <Input
                    value={headerName}
                    onChange={e => setHeaderName(e.target.value)}
                    placeholder="X-API-Key"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">Header 值</label>
                  <Input
                    type="password"
                    value={headerValue}
                    onChange={e => setHeaderValue(e.target.value)}
                    placeholder="输入密钥"
                  />
                </div>
              </>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground">
              指标提取规则（每行一条：`显示标签 | json.dot.path | 单位`，最多 6 条；留空则自动提取顶层前 4 个字段）
            </label>
            <Textarea
              rows={3}
              value={metricsText}
              onChange={e => setMetricsText(e.target.value)}
              className="font-mono text-xs"
            />
          </div>

          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={saveCmd.pending || syncCmd.pending}>
              {saveCmd.pending || syncCmd.pending ? '正在创建并测试…' : '创建并拉取'}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

export type SettingsProviderFilter = 'all' | SingletonProvider | 'custom_http';

const PROVIDER_FILTER_ITEMS: { id: SettingsProviderFilter; label: string }[] = [
  { id: 'all', label: '全部服务' },
  { id: 'luyca', label: 'LuyCA' },
  { id: 'nekops', label: 'NekOps' },
  { id: 'metapi', label: 'Metapi' },
  { id: 'sub2api', label: 'Sub2API' },
  { id: 'github', label: 'GitHub' },
  { id: 'cloudflare', label: 'Cloudflare' },
  { id: 'custom_http', label: '自定义 HTTP' },
];

export function ServiceConnectionSettings({
  onNotify,
  initialProvider = 'all',
}: {
  onNotify: (message: string) => void;
  initialProvider?: SettingsProviderFilter;
}) {
  const overview = useIntegrationsOverview();
  const [activeFilter, setActiveFilter] = useState<SettingsProviderFilter>(initialProvider);
  const connections = overview.data?.connections ?? [];
  const customConnections = connections.filter(c => c.provider === 'custom_http');

  useEffect(() => {
    setActiveFilter(initialProvider);
  }, [initialProvider]);

  function statusDotColor(provider: SettingsProviderFilter): string | null {
    if (provider === 'all') return null;
    if (provider === 'custom_http') {
      if (customConnections.length === 0) return null;
      return customConnections.some(c => c.lastStatus === 'error')
        ? 'bg-destructive'
        : 'bg-emerald-500';
    }
    const hit = connections.find(c => c.provider === provider);
    if (!hit || !hit.enabled) return null;
    if (hit.lastStatus === 'ok') return 'bg-emerald-500';
    if (hit.lastStatus === 'degraded') return 'bg-amber-500';
    if (hit.lastStatus === 'error') return 'bg-destructive';
    return 'bg-muted-foreground/50';
  }

  const builtinProviders = (Object.keys(SINGLETON_PROVIDER_META) as SingletonProvider[]).filter(
    p => activeFilter === 'all' || activeFilter === p,
  );

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">基础设施与研发服务连接器</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            配置 LuyCA、NekOps、Metapi、Sub2API、GitHub、Cloudflare 或自定义 JSON 接口，在工作台查看最新状态。
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="按服务筛选连接器"
        >
          {PROVIDER_FILTER_ITEMS.map(item => {
            const active = activeFilter === item.id;
            const dot = statusDotColor(item.id);
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveFilter(item.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-primary/40 bg-primary/12 text-primary'
                    : 'border-border bg-card/70 text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {dot && <span className={cn('size-1.5 rounded-full', dot)} aria-hidden="true" />}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <ErrorNotice error={overview.error} retry={() => void overview.refetch()} />
      {builtinProviders.map(provider => {
        const existing = connections.find(c => c.provider === provider);
        return (
          <ProviderConnectorForm
            key={`${provider}-${existing?.version ?? 0}`}
            provider={provider}
            existing={existing}
            workloadPolicy={overview.data?.workloadPolicy}
            overviewReady={!overview.isPending && !overview.isError && Boolean(overview.data)}
            onSaved={onNotify}
          />
        );
      })}
      {(activeFilter === 'all' || activeFilter === 'custom_http') && (
        <CustomHttpConnectorsSection connections={customConnections} onSaved={onNotify} />
      )}
    </section>
  );
}
