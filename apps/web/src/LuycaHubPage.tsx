import { useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  FileKey2,
  KeyRound,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { useIntegrationsOverview } from './data';
import { useDirectUpstreamAction } from './lib/direct-upstream';
import {
  downloadTextFile,
  generateBrowserEcdsaP256Csr,
  generateBrowserSshEd25519Keypair,
  validateLuycaDnsFence,
  validateLuycaIpFence,
} from './lib/webcrypto-pki';
import { useSession } from './session';
import { ErrorNotice, safeWebsite } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export type LuycaHubTab = 'ssh' | 'certs' | 'identities' | 'trust';

export function LuycaHubPage({
  initialTab = 'ssh',
  onOpenSettings,
  onOpenCommandPalette,
  onNotify,
}: {
  initialTab?: LuycaHubTab;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  onNotify: (msg: string) => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const syncCmd = useCommand(send);
  const directCmd = useDirectUpstreamAction();
  const overview = useIntegrationsOverview();
  const snapshot = overview.data?.luyca ?? null;

  const [tab, setTab] = useState<LuycaHubTab>(initialTab);

  // SSH Self-Service Signer State
  const [sshPrincipals, setSshPrincipals] = useState('yang,root');
  const [sshTtlHours, setSshTtlHours] = useState(12);
  const [sshCustomPubKey, setSshCustomPubKey] = useState('');
  const [useBrowserSshKey, setUseBrowserSshKey] = useState(true);
  const [sshResult, setSshResult] = useState<{
    certAuthorized: string;
    privateKeyPem?: string;
    publicKeyAuthorized: string;
  } | null>(null);
  const [sshGenerating, setSshGenerating] = useState(false);

  // WebCrypto TLS / Leaf Cert Signer State
  const [certTemplateId, setCertTemplateId] = useState('');
  const [certCommonName, setCertCommonName] = useState('app.int.lyuy.top');
  const [certDnsInput, setCertDnsInput] = useState('app.int.lyuy.top');
  const [certIpInput, setCertIpInput] = useState('');
  const [certLabel, setCertLabel] = useState('');
  const [certFenceError, setCertFenceError] = useState<string | null>(null);
  const [certResult, setCertResult] = useState<{
    privateKeyPem: string;
    csrPem: string;
    certificatePem?: string;
    fullChainPem?: string;
  } | null>(null);
  const [certGenerating, setCertGenerating] = useState(false);

  // Identity Management State
  const [idRole, setIdRole] = useState<'device' | 'workload' | 'personal' | 'admin'>('device');
  const [idName, setIdName] = useState('');
  const [idDesc, setIdDesc] = useState('');
  const [enrollResult, setEnrollResult] = useState<{
    identityName: string;
    enrollCommand: string;
    token: string;
  } | null>(null);

  function invalidateAll() {
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'integrations'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'inbox'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
  }

  async function copyText(text: string, label: string) {
    await navigator.clipboard.writeText(text);
    onNotify(`已复制${label}`);
  }

  async function handleRefresh() {
    if (syncCmd.pending) return;
    await syncCmd.execute('/api/integrations/connections/luyca/sync', 'POST', {});
    invalidateAll();
    onNotify('已同步 LuyCA 最新状态');
  }

  async function refreshSnapshotQuietly() {
    await syncCmd
      .execute('/api/integrations/connections/luyca/sync', 'POST', {})
      .catch(() => undefined);
    invalidateAll();
  }

  async function handleSignSsh(e: FormEvent) {
    e.preventDefault();
    if (!snapshot || sshGenerating || directCmd.pending) return;
    const principals = sshPrincipals
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (principals.length === 0) return;

    setSshGenerating(true);
    directCmd.clearError();
    try {
      let pubKey = sshCustomPubKey.trim();
      let privPem: string | undefined;
      if (useBrowserSshKey) {
        const kp = await generateBrowserSshEd25519Keypair(`luypage-${Date.now()}`);
        pubKey = kp.publicKeyAuthorized;
        privPem = kp.privateKeyOpenSshPem;
      }
      if (!pubKey) return;

      const targetBase = snapshot.serverExternalUrl || snapshot.browserUrl;
      const res = await directCmd.execute<{ certAuthorized: string }>(
        targetBase,
        '/api/v1/ssh/sign-user',
        {
          method: 'POST',
          headers: { 'X-LuyCA-Request': '1' },
          body: {
            publicKey: pubKey,
            principals,
            ttlHours: sshTtlHours,
          },
        },
      );
      setSshResult({
        certAuthorized: res.certAuthorized,
        privateKeyPem: privPem,
        publicKeyAuthorized: pubKey,
      });
      onNotify(`已通过浏览器 mTLS 直连签发 ${sshTtlHours} 小时临时 SSH 证书`);
    } finally {
      setSshGenerating(false);
    }
  }

  async function handleIssueCert(e: FormEvent) {
    e.preventDefault();
    if (!snapshot || certGenerating || directCmd.pending) return;

    const dnsNames = certDnsInput
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const ipAddresses = certIpInput
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    const fenceErr =
      validateLuycaDnsFence(dnsNames, snapshot.fence.permittedDnsDomains) ??
      validateLuycaIpFence(ipAddresses, snapshot.fence.permittedIpRanges);
    if (fenceErr) {
      setCertFenceError(fenceErr);
      return;
    }
    setCertFenceError(null);

    const effectiveTemplate =
      certTemplateId ||
      snapshot.templates.find(t => t.category === 'server_tls')?.id ||
      snapshot.templates[0]?.id ||
      'server_tls';

    setCertGenerating(true);
    directCmd.clearError();
    try {
      const csrBundle = await generateBrowserEcdsaP256Csr(
        certCommonName.trim() || dnsNames[0] || 'luypage-cert',
      );
      // Always expose the local CSR + private key in memory even if direct upstream requires admin mTLS
      setCertResult({
        privateKeyPem: csrBundle.privateKeyPem,
        csrPem: csrBundle.csrPem,
      });

      const targetBase = snapshot.serverExternalUrl || snapshot.browserUrl;
      const res = await directCmd.execute<{
        certificate?: { certPem?: string; fullChainPem?: string };
        certificatePem?: string;
        fullChainPem?: string;
      }>(targetBase, '/api/v1/admin/certificates/issue', {
        method: 'POST',
        headers: { 'X-LuyCA-Request': '1' },
        body: {
          templateId: effectiveTemplate,
          csrPem: csrBundle.csrPem,
          dnsNames,
          ipAddresses,
          label: certLabel.trim(),
        },
      });

      const certPem = res.certificatePem ?? res.certificate?.certPem;
      const chainPem = res.fullChainPem ?? res.certificate?.fullChainPem;
      setCertResult({
        privateKeyPem: csrBundle.privateKeyPem,
        csrPem: csrBundle.csrPem,
        certificatePem: certPem,
        fullChainPem: chainPem,
      });
      await refreshSnapshotQuietly();
      onNotify('证书已通过浏览器原生 mTLS 直连完成零落盘签发');
    } finally {
      setCertGenerating(false);
    }
  }

  async function handleCreateIdentity(e: FormEvent) {
    e.preventDefault();
    if (!snapshot || !idName.trim() || directCmd.pending) return;
    const targetBase = snapshot.serverExternalUrl || snapshot.browserUrl;
    await directCmd.execute(targetBase, '/api/v1/admin/identities', {
      method: 'POST',
      headers: { 'X-LuyCA-Request': '1' },
      body: {
        role: idRole,
        name: idName.trim(),
        description: idDesc.trim(),
      },
    });
    setIdName('');
    setIdDesc('');
    await refreshSnapshotQuietly();
    onNotify('已通过浏览器 mTLS 直连创建 SPIFFE 身份');
  }

  async function handleEnrollToken(identityId: string, identityName: string) {
    if (!snapshot || directCmd.pending) return;
    const targetBase = snapshot.serverExternalUrl || snapshot.browserUrl;
    const res = await directCmd.execute<{ token: string; enrollCommand: string }>(
      targetBase,
      `/api/v1/admin/identities/${encodeURIComponent(identityId)}/enroll-token`,
      {
        method: 'POST',
        headers: { 'X-LuyCA-Request': '1' },
        body: { ttlMinutes: 30 },
      },
    );
    setEnrollResult({
      identityName,
      token: res.token,
      enrollCommand: res.enrollCommand,
    });
    onNotify(`已为 ${identityName} 生成 30 分钟一次性注册令牌`);
  }

  async function handleRevokeIdentity(identityId: string, identityName: string) {
    if (!snapshot || directCmd.pending) return;
    if (
      !window.confirm(
        `确定级联注销身份「${identityName}」吗？名下子服务与有效证书将被立即拉入 Ed25519 签名黑名单并推送到全网节点！`,
      )
    ) {
      return;
    }
    const targetBase = snapshot.serverExternalUrl || snapshot.browserUrl;
    await directCmd.execute(
      targetBase,
      `/api/v1/admin/identities/${encodeURIComponent(identityId)}/revoke`,
      {
        method: 'POST',
        headers: { 'X-LuyCA-Request': '1' },
        body: { reason: '从 LuyPage 工作台浏览器直连手动执行级联注销' },
      },
    );
    await refreshSnapshotQuietly();
    onNotify(`已级联注销 ${identityName} 并更新签名黑名单`);
  }

  if (!snapshot) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-12">
        <Card className="glass-surface flex flex-col items-center gap-4 p-10 text-center">
          <PlugZap className="size-10 text-emerald-500" />
          <div>
            <h1 className="text-lg font-bold">尚未连接 LuyCA 证书中心</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              配置 LuyCA 地址（如 https://ca.int.lyuy.top）后，即可在此自助签发 12h SSH 证书、生成 WebCrypto 零落盘内网绿锁证书并管理 SPIFFE 节点身份。
            </p>
          </div>
          <Button onClick={onOpenSettings}>打开连接器设置</Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              LuyCA 证书与统一身份台
            </h1>
            <Badge variant="secondary" className="tabular-nums">
              黑名单 v{snapshot.revocationVersion}
            </Badge>
            <Badge variant="outline">
              {snapshot.accessLevel === 'admin' ? '完整管理模式' : '公开信任 / 自助模式'}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            信任域 {snapshot.trustDomain} · 名称约束围栏：
            {snapshot.fence.permittedDnsDomains.join(' / ') || '无'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenCommandPalette}>
            全局命令
            <Kbd>⌘K</Kbd>
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={syncCmd.pending}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw className={syncCmd.pending ? 'size-3.5 spin' : 'size-3.5'} />
            同步
          </Button>
          {(() => {
            const safeBrowserUrl = safeWebsite(snapshot.browserUrl);
            return safeBrowserUrl ? (
              <a
                href={safeBrowserUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-popover/80 px-3 text-xs font-medium text-foreground transition-colors hover:bg-popover"
              >
                LuyCA 原生控制台
                <ArrowUpRight className="size-3.5" />
              </a>
            ) : null;
          })()}
        </div>
      </header>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="LuyCA 功能标签">
        {(
          [
            { id: 'ssh', label: '12h SSH 登录证书' },
            { id: 'certs', label: `证书与 WebCrypto 签发 (${snapshot.certificates.length})` },
            { id: 'identities', label: `SPIFFE 身份中心 (${snapshot.identities.length})` },
            { id: 'trust', label: 'Trust Center 信任分发' },
          ] as const
        ).map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => {
              directCmd.clearError();
              setTab(item.id);
            }}
            className={cn(
              'rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors',
              tab === item.id
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-popover/70 text-muted-foreground hover:bg-popover hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <ErrorNotice error={syncCmd.error ?? directCmd.error} />

      {tab === 'ssh' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="glass-surface flex flex-col gap-3.5 p-5">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-emerald-500" />
              <h2 className="text-sm font-semibold">自助签发临时 SSH 登录证书</h2>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              使用浏览器内置 WebCrypto 本地生成临时 Ed25519 密钥对，仅将公钥发送至 LuyCA 签发短周期证书，私钥全程零落盘、零上云。
            </p>

            <form onSubmit={e => void handleSignSsh(e)} className="flex flex-col gap-3">
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">允许登录用户名 (Principals)</label>
                  <Input
                    required
                    value={sshPrincipals}
                    onChange={e => setSshPrincipals(e.target.value)}
                    placeholder="yang,root"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">有效时长（1–24 小时）</label>
                  <Input
                    type="number"
                    min={1}
                    max={24}
                    value={sshTtlHours}
                    onChange={e => setSshTtlHours(Number(e.target.value) || 12)}
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={useBrowserSshKey}
                  onChange={e => setUseBrowserSshKey(e.target.checked)}
                />
                在浏览器内存中自动生成全新临时 Ed25519 密钥对（推荐）
              </label>

              {!useBrowserSshKey && (
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground">粘贴现有本机 SSH 公钥 (.pub)</label>
                  <Textarea
                    rows={3}
                    required
                    value={sshCustomPubKey}
                    onChange={e => setSshCustomPubKey(e.target.value)}
                    placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA..."
                    className="font-mono text-xs"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void copyText(
                      `luyca ssh login --server ${snapshot.serverExternalUrl} --principals ${sshPrincipals}`,
                      'CLI 登录命令',
                    )
                  }
                >
                  <Terminal className="size-3.5" />
                  复制 CLI 命令
                </Button>
                <Button type="submit" disabled={sshGenerating || directCmd.pending}>
                  <KeyRound className="size-4" />
                  {sshGenerating || directCmd.pending ? '正在直连签发…' : `立即签发 ${sshTtlHours}h 证书`}
                </Button>
              </div>
            </form>
          </Card>

          <Card className="glass-surface flex flex-col gap-3 p-5">
            <h2 className="text-sm font-semibold">签发结果与安装脚本</h2>
            {!sshResult ? (
              <div className="flex flex-1 flex-col items-center justify-center py-10 text-center text-xs text-muted-foreground">
                签发成功后，可在此一键下载临时私钥与 `-cert.pub` 证书，或复制单行命令写入 `~/.ssh/`。
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap gap-2">
                  {sshResult.privateKeyPem && (
                    <Button
                      size="sm"
                      onClick={() =>
                        downloadTextFile('id_luyca_ed25519', sshResult.privateKeyPem!)
                      }
                    >
                      <Download className="size-3.5" />
                      下载临时私钥
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      downloadTextFile(
                        'id_luyca_ed25519-cert.pub',
                        `${sshResult.certAuthorized.trim()}\n`,
                      )
                    }
                  >
                    <Download className="size-3.5" />
                    下载 SSH 证书
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void copyText(sshResult.certAuthorized, 'SSH 证书内容')}
                  >
                    <Copy className="size-3.5" />
                    复制证书
                  </Button>
                </div>
                <Textarea
                  readOnly
                  rows={5}
                  value={sshResult.certAuthorized}
                  className="font-mono text-[11px]"
                />
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'certs' && (
        <div className="flex flex-col gap-4">
          <Card className="glass-surface flex flex-col gap-3.5 p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileKey2 className="size-4 text-sky-500" />
                <h2 className="text-sm font-semibold">WebCrypto 浏览器零落盘证书签发（ECDSA P-256）</h2>
              </div>
              <span className="text-xs text-muted-foreground">
                允许域名：{snapshot.fence.permittedDnsDomains.join(', ') || '按 CA 策略'}
              </span>
            </div>

            {certFenceError && (
              <p className="rounded-xl bg-rose-500/12 px-3 py-2 text-xs text-rose-500">
                {certFenceError}
              </p>
            )}

            <form onSubmit={e => void handleIssueCert(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">签发模板</label>
                <NativeSelect
                  value={certTemplateId}
                  onChange={e => setCertTemplateId(e.target.value)}
                >
                  {snapshot.templates.length > 0 ? (
                    snapshot.templates.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({Math.round(t.ttlHours / 24)}d)
                      </option>
                    ))
                  ) : (
                    <option value="server_tls">内网 HTTPS 服务端证书</option>
                  )}
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">Common Name</label>
                <Input
                  required
                  value={certCommonName}
                  onChange={e => setCertCommonName(e.target.value)}
                  placeholder="page.int.lyuy.top"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">DNS SANs（逗号分隔）</label>
                <Input
                  value={certDnsInput}
                  onChange={e => setCertDnsInput(e.target.value)}
                  placeholder="page.int.lyuy.top"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground">IP SANs / 备注标签</label>
                <div className="flex gap-1.5">
                  <Input
                    value={certIpInput}
                    onChange={e => setCertIpInput(e.target.value)}
                    placeholder="192.168.123.10"
                  />
                  <Button type="submit" disabled={certGenerating || directCmd.pending}>
                    {certGenerating ? '生成中…' : '签发'}
                  </Button>
                </div>
              </div>
            </form>

            {certResult && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
                <span>
                  {certResult.fullChainPem || certResult.certificatePem
                    ? '证书已签发！私钥仅驻留在当前浏览器内存，离开页面即销毁，请立即下载保存：'
                    : '已在浏览器内存生成私钥与 CSR（若连接器未配置管理员写权限，可下载 CSR 到原控制台签发）：'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    onClick={() =>
                      downloadTextFile(`${certCommonName || 'cert'}.key.pem`, certResult.privateKeyPem)
                    }
                  >
                    <Download className="size-3.5" />
                    下载私钥 (.key)
                  </Button>
                  {certResult.fullChainPem && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        downloadTextFile(
                          `${certCommonName || 'cert'}.fullchain.pem`,
                          certResult.fullChainPem!,
                        )
                      }
                    >
                      <Download className="size-3.5" />
                      下载完整证书链
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void copyText(certResult.csrPem, 'CSR PEM')}
                  >
                    <Copy className="size-3.5" />
                    复制 CSR
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <Card className="glass-surface overflow-hidden p-4">
            <h3 className="mb-3 text-sm font-semibold">有效叶证书台账（{snapshot.certificates.length}）</h3>
            {snapshot.certificates.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {snapshot.accessLevel === 'public'
                  ? '当前为公开只读模式，配置管理凭据后可同步完整证书列表。'
                  : '暂无已签发的有效叶证书。'}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {snapshot.certificates.map(cert => (
                  <div
                    key={cert.serialHex}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <strong className="font-semibold text-foreground">
                          {cert.commonName || cert.label || cert.serialHex.slice(0, 12)}
                        </strong>
                        <Badge variant="outline" className="text-[10px]">
                          {cert.templateId}
                        </Badge>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {[...cert.dnsNames, ...cert.ipAddresses].join(', ') || `序列号 ${cert.serialHex}`}
                      </div>
                    </div>
                    <Badge
                      variant={cert.daysRemaining <= 7 ? 'destructive' : 'secondary'}
                      className="tabular-nums"
                    >
                      剩余 {cert.daysRemaining} 天
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'identities' && (
        <div className="flex flex-col gap-4">
          <Card className="glass-surface flex flex-col gap-3 p-5">
            <h2 className="text-sm font-semibold">新建 SPIFFE 节点 / 终端身份</h2>
            <form onSubmit={e => void handleCreateIdentity(e)} className="flex flex-wrap gap-2">
              <NativeSelect
                className="w-36"
                value={idRole}
                onChange={e => setIdRole(e.target.value as typeof idRole)}
              >
                <option value="device">device (服务器节点)</option>
                <option value="workload">workload (子服务)</option>
                <option value="personal">personal (个人设备)</option>
                <option value="admin">admin (管理终端)</option>
              </NativeSelect>
              <Input
                required
                className="min-w-[180px] flex-1"
                value={idName}
                onChange={e => setIdName(e.target.value)}
                placeholder="身份名称，例如 sg-vps 或 luypage-workload"
              />
              <Input
                className="min-w-[180px] flex-1"
                value={idDesc}
                onChange={e => setIdDesc(e.target.value)}
                placeholder="用途备注（可选）"
              />
              <Button type="submit" disabled={!idName.trim() || directCmd.pending}>
                <Plus className="size-4" />
                创建身份
              </Button>
            </form>

            {enrollResult && (
              <div className="flex flex-col gap-2 rounded-xl border border-primary/35 bg-primary/8 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <strong>「{enrollResult.identityName}」一次性注册命令（30 分钟内有效）：</strong>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void copyText(enrollResult.enrollCommand, 'luyca enroll 注册命令')}
                  >
                    <Copy className="size-3.5" />
                    一键复制命令
                  </Button>
                </div>
                <code className="block overflow-x-auto rounded-lg bg-background/80 p-2 font-mono text-[11px]">
                  {enrollResult.enrollCommand}
                </code>
              </div>
            )}
          </Card>

          <Card className="glass-surface p-4">
            <h3 className="mb-3 text-sm font-semibold">SPIFFE 身份列表（{snapshot.identities.length}）</h3>
            {snapshot.identities.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                暂无已同步的身份列表（公开模式下不返回身份清单）。
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {snapshot.identities.map(ident => (
                  <div
                    key={ident.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/65 bg-popover/45 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <strong className="font-semibold">{ident.name}</strong>
                        <Badge variant="secondary" className="text-[10px]">
                          {ident.role}
                        </Badge>
                        {ident.status !== 'active' && (
                          <Badge variant="destructive" className="text-[10px]">
                            {ident.status}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                        {ident.spiffeUri}
                      </div>
                    </div>

                    {ident.status === 'active' && (
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={directCmd.pending}
                          onClick={() => void handleEnrollToken(ident.id, ident.name)}
                        >
                          注册令牌
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={directCmd.pending}
                          onClick={() => void handleRevokeIdentity(ident.id, ident.name)}
                          className="text-destructive hover:text-destructive"
                        >
                          <ShieldAlert className="size-3.5" />
                          级联注销
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'trust' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="glass-surface flex flex-col gap-3 p-5">
            <h2 className="text-sm font-semibold">双根与中间 CA 健康度</h2>
            <div className="flex flex-col gap-2">
              {snapshot.cas.map(caItem => (
                <div
                  key={caItem.id}
                  className="flex items-center justify-between rounded-xl border border-border/65 bg-popover/50 px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <div className="font-semibold text-foreground">{caItem.commonName}</div>
                    <div className="text-[11px] text-muted-foreground">
                      到期：{caItem.notAfter.slice(0, 10)}
                    </div>
                  </div>
                  <Badge variant="secondary" className="tabular-nums">
                    <Check className="mr-1 size-3 text-emerald-500" />
                    剩余 {caItem.daysRemaining} 天
                  </Badge>
                </div>
              ))}
            </div>
            {(() => {
              const safeBase = safeWebsite(snapshot.browserUrl)?.replace(/\/+$/, '');
              return safeBase ? (
                <div className="flex flex-wrap gap-2 pt-2">
                  <a
                    href={`${safeBase}/api/v1/public/tls-root.crt`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-popover px-3 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="size-3.5" />
                    下载 Luy TLS Root CA (.crt)
                  </a>
                  <a
                    href={`${safeBase}/api/v1/public/tls-chain.pem`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-popover px-3 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="size-3.5" />
                    下载完整 TLS 证书链
                  </a>
                </div>
              ) : null;
            })()}
          </Card>

          <Card className="glass-surface flex flex-col gap-3 p-5">
            <h2 className="text-sm font-semibold">SSH CA 信任快捷配置</h2>
            {!snapshot.sshCa ? (
              <p className="text-xs text-muted-foreground">未检测到 SSH CA 公开信息。</p>
            ) : (
              <div className="flex flex-col gap-3 text-xs">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      服务端 `TrustedUserCAKeys` 公钥 ({snapshot.sshCa.userCaFingerprint.slice(0, 20)}…)
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => void copyText(snapshot.sshCa!.userCaPublicKey, 'SSH User CA 公钥')}
                    >
                      <Copy className="size-3" />
                      复制
                    </Button>
                  </div>
                  <code className="block truncate rounded-lg bg-background/70 p-2 font-mono text-[11px]">
                    {snapshot.sshCa.userCaPublicKey}
                  </code>
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      客户端 `~/.ssh/known_hosts` 免警告信任行
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        void copyText(snapshot.sshCa!.knownHostsLine, '@cert-authority known_hosts 行')
                      }
                    >
                      <Copy className="size-3" />
                      复制
                    </Button>
                  </div>
                  <code className="block truncate rounded-lg bg-background/70 p-2 font-mono text-[11px]">
                    {snapshot.sshCa.knownHostsLine}
                  </code>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
