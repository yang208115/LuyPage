import { useState } from 'react';
import { ChevronRight, Folder, Image, LogOut, Monitor, Moon, ShieldCheck, Sun, Tags } from 'lucide-react';
import { useCommand } from './api';
import { useWorkspace } from './data';
import { AiSettingsCard } from './AiSettingsCard';
import { ServiceConnectionSettings } from './ServiceConnectionSettings';
import { TransferSettings } from './TransferSettings';
import { useSession } from './session';
import { ErrorNotice, Modal } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useTheme, type ThemeMode } from '@/theme';

export function Settings({
  onClose,
  onManage,
  onLayout,
  onOrganize,
}: {
  onClose: () => void;
  onManage: (type: 'groups' | 'tags') => void;
  onLayout: () => void;
  onOrganize?: () => void;
}) {
  const { session, logout, send } = useSession();
  const { bootstrap, freshLayout, refresh } = useWorkspace(true, false);
  const { mode, systemScheme, setTheme } = useTheme();
  const command = useCommand(send);
  const [transferBusy, setTransferBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [iconBusy, setIconBusy] = useState(false);
  const [pendingIcons, setPendingIcons] = useState<boolean | null>(null);
  const [iconError, setIconError] = useState<Error | null>(null);
  const [connNotice, setConnNotice] = useState('');
  const busy = transferBusy || aiBusy || iconBusy;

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
    } catch (cause) {
      setIconError(cause instanceof Error ? cause : new Error('设置保存失败。'));
    } finally {
      setIconBusy(false);
      setPendingIcons(null);
    }
  }

  const themeOptions: { value: ThemeMode; label: string; hint: string; icon: React.ReactNode }[] = [
    {
      value: 'system',
      label: '跟随系统',
      hint: `当前为${systemScheme === 'dark' ? '深色' : '浅色'}`,
      icon: <Monitor size={15} />,
    },
    { value: 'light', label: '浅色', hint: '明亮清爽', icon: <Sun size={15} /> },
    { value: 'dark', label: '深色', hint: '沉稳护眼', icon: <Moon size={15} /> },
  ];

  return (
    <Modal title="设置" subtitle="你的私人空间，由你打理。" onClose={() => { if (!busy) onClose(); }}>
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">外观主题</h3>
            <span className="text-xs text-muted-foreground">应用于工作台与弹窗</span>
          </div>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="外观主题">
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
                    'flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-colors',
                    active
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-background hover:bg-accent',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    {option.icon}
                    {option.label}
                  </span>
                  <span className="text-[11px] text-muted-foreground">{option.hint}</span>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="flex flex-col gap-2 p-4 shadow-none">
          <h3 className="mb-1 text-sm font-semibold text-foreground">收藏与外观</h3>
          <button
            type="button"
            disabled={busy}
            onClick={() => onManage('groups')}
            className="flex w-full items-center gap-3 rounded-xl border border-border bg-background/60 p-3 text-left transition-colors hover:bg-accent disabled:opacity-50"
          >
            <Folder size={18} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <strong className="block text-sm font-medium text-foreground">分组管理</strong>
              <small className="text-xs text-muted-foreground">创建、改名和删除分组</small>
            </span>
            <ChevronRight size={16} className="text-muted-foreground" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onManage('tags')}
            className="flex w-full items-center gap-3 rounded-xl border border-border bg-background/60 p-3 text-left transition-colors hover:bg-accent disabled:opacity-50"
          >
            <Tags size={18} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <strong className="block text-sm font-medium text-foreground">标签管理</strong>
              <small className="text-xs text-muted-foreground">为收藏添加跨分组的线索</small>
            </span>
            <ChevronRight size={16} className="text-muted-foreground" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onLayout}
            className="flex w-full items-center gap-3 rounded-xl border border-border bg-background/60 p-3 text-left transition-colors hover:bg-accent disabled:opacity-50"
          >
            <Monitor size={18} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <strong className="block text-sm font-medium text-foreground">收藏布局</strong>
              <small className="text-xs text-muted-foreground">列数、密度、折叠与手动顺序</small>
            </span>
            <ChevronRight size={16} className="text-muted-foreground" />
          </button>
        </Card>

        {connNotice && (
          <div className="rounded-xl bg-emerald-500/12 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            {connNotice}
          </div>
        )}
        <ServiceConnectionSettings onNotify={setConnNotice} />

        <AiSettingsCard onBusy={setAiBusy} onOrganize={onOrganize} />

        <TransferSettings onBusy={setTransferBusy} />

        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Image size={16} className="text-primary" />
            自动网站图标
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            开启后通过图标服务获取网站图标，仅发送域名；获取失败时使用默认图标。内置图标不受影响。
          </p>
          <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-medium text-foreground">
            <span>自动获取网站图标</span>
            <Switch
              disabled={busy || !bootstrap.data}
              checked={pendingIcons ?? bootstrap.data?.preferences.autoIcons ?? false}
              onChange={event => void toggleIcons(event.target.checked)}
            />
          </label>
          {iconBusy && <p className="text-xs text-primary" role="status">正在保存图标设置…</p>}
          <ErrorNotice error={iconError || bootstrap.error} />
        </Card>

        <Card className="flex flex-col gap-3 p-4 shadow-none">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck size={16} className="text-emerald-500" />
            账号与隐私
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <strong className="font-semibold text-foreground">{session.user.displayName}</strong>
            <Badge variant="secondary">{session.local ? '本地开发身份' : '私有账号'}</Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {session.local
              ? '当前由 localhost 本地服务提供固定身份；生产认证尚未配置。'
              : '收藏仅对当前账号可见。退出后清除本页私有缓存、选择和草稿。'}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            已保存的本地背景图库会保留在当前浏览器，重新登录同一账号可继续使用；清除网站数据会删除图库。
          </p>
          <div>
            <Button
              variant="outline"
              className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={busy}
              onClick={() => {
                if (window.confirm('确认退出登录？当前页面的私有缓存与草稿将被清除。')) logout();
              }}
            >
              <LogOut data-icon="inline-start" />
              退出登录
            </Button>
          </div>
        </Card>
      </div>
    </Modal>
  );
}
