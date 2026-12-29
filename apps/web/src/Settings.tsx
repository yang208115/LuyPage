import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  Folder,
  Image,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Palette,
  PlugZap,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Tags,
} from 'lucide-react';
import { useCommand } from './api';
import { useIntegrationsOverview, useWorkspace } from './data';
import { BookmarkletSettings } from './BookmarkletSettings';
import { AiSettingsCard } from './AiSettingsCard';
import {
  ServiceConnectionSettings,
  type SettingsProviderFilter,
} from './ServiceConnectionSettings';
import { TransferSettings } from './TransferSettings';
import { useSession } from './session';
import { resolveLoginDevice } from './login-device';
import { ErrorNotice } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useTheme, type ThemeMode } from '@/theme';

export type SettingsSection =
  | 'integrations'
  | 'appearance'
  | 'ai'
  | 'transfer'
  | 'account';

export function Settings({
  initialSection = 'integrations',
  initialProvider = 'all',
  onBackHome,
  onOpenCommandPalette,
  onManage,
  onLayout,
  onOrganize,
  onNotify,
}: {
  initialSection?: SettingsSection;
  initialProvider?: SettingsProviderFilter;
  onBackHome: () => void;
  onOpenCommandPalette: () => void;
  onManage: (type: 'groups' | 'tags') => void;
  onLayout: () => void;
  onOrganize?: () => void;
  onNotify?: (message: string) => void;
}) {
  const { session, logout, send } = useSession();
  const { bootstrap, freshLayout, refresh } = useWorkspace(true, false);
  const integrations = useIntegrationsOverview();
  const { mode, systemScheme, setTheme } = useTheme();
  const command = useCommand(send);

  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [transferBusy, setTransferBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [iconBusy, setIconBusy] = useState(false);
  const [pendingIcons, setPendingIcons] = useState<boolean | null>(null);
  const [iconError, setIconError] = useState<Error | null>(null);
  const [connNotice, setConnNotice] = useState('');
  const busy = transferBusy || aiBusy || iconBusy;

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  function handleConnNotify(msg: string) {
    setConnNotice(msg);
    onNotify?.(msg);
  }

  async function toggleIcons(enabled: boolean) {
    setIconBusy(true);
    setPendingIcons(enabled);
    setIconError(null);
    try {
      const layout = await freshLayout();
      await command.execute('/api/layout', 'PUT', {
        baseRevision: layout.revision,
        operations: [],
        preferences: { ...layout.preferences, autoIcons: enabled },
      });
      await refresh();
      onNotify?.(enabled ? '已开启自动获取网站图标' : '已关闭自动获取网站图标');
    } catch (cause) {
      setIconError(cause instanceof Error ? cause : new Error('设置保存失败。'));
    } finally {
      setIconBusy(false);
      setPendingIcons(null);
    }
  }

  const enabledConnectionsCount =
    integrations.data?.connections.filter(c => c.enabled).length ?? 0;

  const sections: {
    id: SettingsSection;
    label: string;
    description: string;
    icon: ReactNode;
    badge?: number | string;
  }[] = [
    {
      id: 'integrations',
      label: '服务连接器',
      description: 'LuyCA、NekOps、Metapi、Sub2API、GitHub 与云服务',
      icon: <PlugZap className="size-4" />,
      badge: enabledConnectionsCount > 0 ? enabledConnectionsCount : undefined,
    },
    {
      id: 'appearance',
      label: '外观与收藏',
      description: '主题配色、网站图标、分组与标签结构',
      icon: <Palette className="size-4" />,
    },
    {
      id: 'ai',
      label: 'AI 整理助手',
      description: '模型网关密钥与书签自动分类建议',
      icon: <Sparkles className="size-4" />,
    },
    {
      id: 'transfer',
      label: '导入与导出',
      description: '浏览器 HTML / JSON 书签迁移与备份',
      icon: <ArrowLeftRight className="size-4" />,
    },
    {
      id: 'account',
      label: '账号与会话安全',
      description: '当前 mTLS 身份凭据、受控策略与登出',
      icon: <ShieldCheck className="size-4" />,
    },
  ];

  const themeOptions: { value: ThemeMode; label: string; hint: string; icon: ReactNode }[] = [
    {
      value: 'system',
      label: '跟随系统',
      hint: `当前系统为${systemScheme === 'dark' ? '深色' : '浅色'}`,
      icon: <Monitor size={16} />,
    },
    { value: 'light', label: '浅色模式', hint: '明亮清爽的毛玻璃界面', icon: <Sun size={16} /> },
    { value: 'dark', label: '深色模式', hint: '夜间低眩光沉稳观感', icon: <Moon size={16} /> },
  ];

  const workloadPolicy = integrations.data?.workloadPolicy;
  const loginDevice = resolveLoginDevice(session, integrations.data?.luyca);

  return (
    <div className="flex flex-col gap-6">
      {/* Page Header */}
      <section className="flex flex-wrap items-start justify-between gap-3 pt-1">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">系统设置</h1>
            {session.authMode === 'mtls' && session.role && (
              <Badge variant="secondary" className="rounded-full px-2.5">
                mTLS · {session.role}
              </Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            管理外部服务连接器、AI 助手、主题外观、书签备份与当前身份会话。浏览器主页和日常工作台的背景可在各自的「主页设置」中调整。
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
            <Kbd aria-hidden="true" className="ml-1">
              ⌘K
            </Kbd>
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={onBackHome}>
            <ArrowLeft data-icon="inline-start" />
            返回工作台
          </Button>
        </div>
      </section>

      {/* Master-Detail Layout */}
      <div className="grid items-start gap-5 lg:grid-cols-[232px_minmax(0,1fr)]">
        {/* Left Navigation Rail (Sticky on Desktop, Horizontal Scroll Pills on Mobile/Tablet) */}
        <nav
          aria-label="设置分类"
          className="glass-surface flex gap-1.5 overflow-x-auto rounded-2xl p-2 [scrollbar-width:none] lg:sticky lg:top-6 lg:flex-col lg:overflow-visible"
        >
          {sections.map(section => {
            const active = activeSection === section.id;
            return (
              <button
                key={section.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveSection(section.id)}
                className={cn(
                  'flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors lg:w-full',
                  active
                    ? 'bg-popover font-semibold text-primary shadow-[0_2px_10px_rgba(37,99,235,0.12)]'
                    : 'text-[var(--ink-secondary)] hover:bg-popover/60 hover:text-foreground',
                )}
              >
                <span className={cn('shrink-0', active ? 'text-primary' : 'text-muted-foreground')}>
                  {section.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] leading-snug">{section.label}</span>
                  <span className="mt-0.5 hidden truncate text-[11px] font-normal text-muted-foreground lg:block">
                    {section.description}
                  </span>
                </span>
                {section.badge !== undefined && (
                  <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                    {section.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active Section Content Pane */}
        <div className="flex min-w-0 flex-col gap-4">
          {activeSection === 'integrations' && (
            <div className="flex flex-col gap-4">
              {connNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-emerald-500/25 bg-emerald-500/12 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                >
                  {connNotice}
                </div>
              )}
              <ServiceConnectionSettings
                initialProvider={initialProvider}
                onNotify={handleConnNotify}
              />
            </div>
          )}

          {activeSection === 'appearance' && (
            <div className="flex flex-col gap-4">
              <BookmarkletSettings />
              <Card className="flex flex-col gap-3.5 p-5 shadow-none">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">界面主题模式</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      全局切换工作台桌面、操作台与命令面板的明暗配色。
                    </p>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="外观主题">
                  {themeOptions.map(option => {
                    const active = mode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setTheme(option.value)}
                        className={cn(
                          'flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-colors',
                          active
                            ? 'border-primary bg-primary/10 text-primary'
                            : 'border-border bg-background/70 hover:bg-accent',
                        )}
                      >
                        <span className="flex items-center gap-2 text-sm font-semibold">
                          {option.icon}
                          {option.label}
                        </span>
                        <span className="text-xs text-muted-foreground">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </Card>

              <Card className="flex flex-col gap-3 p-5 shadow-none">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                      <Image size={17} className="text-primary" />
                      自动获取网站图标
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      开启后优先显示缓存图标，服务器会将网站域名发送给 Google 获取或更新图标。没有可用图片时显示首字母，已选内置图标不受影响。
                    </p>
                  </div>
                  <Switch
                    aria-label="自动获取网站图标"
                    disabled={busy || !bootstrap.data}
                    checked={pendingIcons ?? bootstrap.data?.preferences.autoIcons ?? false}
                    onChange={event => void toggleIcons(event.target.checked)}
                  />
                </div>
                {iconBusy && (
                  <p className="text-xs text-primary" role="status">
                    正在保存图标偏好…
                  </p>
                )}
                <ErrorNotice error={iconError || bootstrap.error} />
              </Card>

              <Card className="flex flex-col gap-3 p-5 shadow-none">
                <div>
                  <h2 className="text-base font-semibold text-foreground">收藏结构与排版</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    维护书签分组、跨组标签以及收藏列表的列数、密度和手动排序。
                  </p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onManage('groups')}
                    className="flex items-center gap-3 rounded-xl border border-border bg-background/60 p-3.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    <Folder size={19} className="shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm font-medium text-foreground">分组管理</strong>
                      <small className="text-xs text-muted-foreground">创建、改名或删除分组</small>
                    </span>
                    <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onManage('tags')}
                    className="flex items-center gap-3 rounded-xl border border-border bg-background/60 p-3.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    <Tags size={19} className="shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm font-medium text-foreground">标签管理</strong>
                      <small className="text-xs text-muted-foreground">管理跨分组检索标签</small>
                    </span>
                    <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onLayout}
                    className="flex items-center gap-3 rounded-xl border border-border bg-background/60 p-3.5 text-left transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    <Monitor size={19} className="shrink-0 text-primary" />
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm font-medium text-foreground">收藏布局</strong>
                      <small className="text-xs text-muted-foreground">进入收藏页调整顺序</small>
                    </span>
                    <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
                  </button>
                </div>
              </Card>
            </div>
          )}

          {activeSection === 'ai' && (
            <div className="flex flex-col gap-4">
              <AiSettingsCard onBusy={setAiBusy} onOrganize={onOrganize} />
            </div>
          )}

          {activeSection === 'transfer' && (
            <div className="flex flex-col gap-4">
              <TransferSettings onBusy={setTransferBusy} />
            </div>
          )}

          {activeSection === 'account' && (
            <div className="flex flex-col gap-4">
              <Card className="flex flex-col gap-4 p-5 shadow-none">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                      <ShieldCheck size={18} className="text-emerald-500" />
                      当前身份与隐私边界
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {session.local
                        ? '当前运行在 localhost 本地开发模式，使用固定本地身份。'
                        : session.authMode === 'mtls'
                          ? '当前通过 LuyCA 原生 TLS 1.3 mTLS 客户端证书完成双向身份认证，所有数据仅对你的单用户工作台可见。'
                          : '当前通过受保护的单用户访问会话登录，退出后将清除本页缓存与未保存草稿。'}
                    </p>
                  </div>
                  <Badge variant="secondary">
                    {session.local
                      ? '本地开发身份'
                      : session.authMode === 'mtls'
                        ? `LuyCA mTLS (${session.role ?? 'authenticated'})`
                        : '私有账号'}
                  </Badge>
                </div>

                <div className="grid gap-3 rounded-xl border border-border/70 bg-background/60 p-3.5 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">显示名称</span>
                    <p className="mt-0.5 text-sm font-semibold text-foreground">
                      {session.user.displayName}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">认证通道</span>
                    <p className="mt-0.5 text-sm font-medium text-foreground">
                      {session.authMode === 'mtls'
                        ? '原生 TLS 1.3 客户端证书'
                        : session.local
                          ? 'Loopback 本地模式'
                          : 'Cloudflare Access'}
                    </p>
                  </div>
                  {loginDevice && (
                    <div className="min-w-0 sm:col-span-2">
                      <span className="text-muted-foreground">当前登录设备</span>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                          <Monitor aria-hidden="true" className="size-4 shrink-0 text-primary" />
                          <bdi className="min-w-0 [overflow-wrap:anywhere]">{loginDevice.name}</bdi>
                        </span>
                        <span className="text-muted-foreground">{loginDevice.source}</span>
                      </div>
                    </div>
                  )}
                  {session.spiffeId && (
                    <div className="sm:col-span-2">
                      <span className="text-muted-foreground">当前浏览器证书 SPIFFE 标识</span>
                      <p className="mt-0.5 break-all font-mono text-xs text-foreground">
                        {session.spiffeId}
                      </p>
                    </div>
                  )}
                </div>

                {workloadPolicy && (
                  <div className="flex flex-col gap-1.5 rounded-xl border border-border/70 bg-background/60 p-3.5 text-xs">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <KeyRound className="size-3.5 text-primary" />
                      <span>服务端受控只读 Workload 凭据策略</span>
                    </div>
                    <p className="leading-relaxed text-muted-foreground">
                      信任域 <code className="rounded bg-muted px-1 py-0.5">{workloadPolicy.expectedTrustDomain}</code>
                      {workloadPolicy.expectedIdentityId ? (
                        <>
                          ，唯一绑定只读身份{' '}
                          <code className="rounded bg-muted px-1 py-0.5">
                            {workloadPolicy.expectedIdentityId}
                          </code>
                        </>
                      ) : null}
                      {workloadPolicy.hasServerMountedCert
                        ? '（服务端已安全挂载只读证书，无需从浏览器上传私钥）。'
                        : '。'}
                    </p>
                  </div>
                )}

                <p className="text-xs leading-relaxed text-muted-foreground">
                  已上传的本地背景壁纸保存在当前浏览器的本地存储中，重新进入同一浏览器仍可继续使用；清理浏览器站点数据会一并移除本地壁纸。
                </p>

                <div className="pt-1">
                  <Button
                    variant="outline"
                    className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('确认退出当前会话？本页内存中的私有缓存与未保存草稿将被清除。')) {
                        logout();
                      }
                    }}
                  >
                    <LogOut data-icon="inline-start" />
                    清除本页会话缓存并退出
                  </Button>
                </div>
              </Card>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
