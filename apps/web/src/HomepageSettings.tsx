import { TileAppearanceSettings } from './TileAppearanceSettings';
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Check, Monitor, Save, Star } from 'lucide-react';
import {
  DEFAULT_SHORTCUT_ICON_SIZE, MIN_SHORTCUT_ICON_SIZE, MAX_SHORTCUT_ICON_SIZE, type Homepage, type HomepagePreferences,
  type MutationResult,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, useCommand } from './api';
import { useSession } from './session';
import { ErrorNotice, Modal, useBeforeUnload } from './ui';
import { SEARCH_OPTIONS, WALLPAPERS } from './homepage-model';
import { addWallpaper, removeWallpaper, wallpaperDirty, wallpaperDraft, WallpaperError, type WallpaperDraft, type WallpaperTarget } from './wallpaper-model';
import { readWallpaperGallery, saveWallpaperGallery } from './wallpaper-storage';
import { prepareWallpaper } from './wallpaper-image';
import { WallpaperGallery } from './WallpaperGallery';
import { WeatherSettings } from './WeatherSettings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

export interface HomepageDraft {
  preferences: HomepagePreferences;
  baseRevision: number;
  local: WallpaperDraft | null;
}

const SECTION_LINKS = [
  { id: 'section-wallpaper', label: '壁纸与图库' },
  { id: 'section-widgets', label: '搜索与组件' },
  { id: 'section-appearance', label: '磁贴外观' },
  { id: 'section-icons', label: '图标大小' },
  { id: 'section-weather', label: '天气定位' },
];

export function HomepageSettings({
  wallpaperTarget,
  draft,
  onChange,
  onClose,
  onSaved,
  onAccount,
  navigationGuard,
  appearanceTargets,
}: {
  wallpaperTarget: WallpaperTarget;
  appearanceTargets: { id: string; label: string }[];
  draft: HomepageDraft;
  onChange: (draft: HomepageDraft) => void;
  onClose: () => void;
  onSaved: () => void;
  onAccount: () => void;
  navigationGuard: RefObject<() => boolean>;
}) {
  const { session, send, expired, verify } = useSession();
  const command = useCommand(send);
  const client = useQueryClient();
  const initial = useRef(JSON.stringify(draft.preferences));
  const isStart = wallpaperTarget === 'start';
  const wallpaperKey = isStart ? 'startWallpaperId' : 'wallpaperId';
  const selectedBuiltin = draft.preferences[wallpaperKey] ?? 'blue-lake';
  const savedBuiltin = useRef(draft.preferences[wallpaperKey]);
  const current = useRef(draft);
  current.current = draft;
  const live = useRef(true);
  const galleryLoad = useRef(0);
  const inFlight = useRef(false);
  const accountDirty = initial.current !== JSON.stringify(draft.preferences);
  const dirty = accountDirty || wallpaperDirty(draft.local);
  const [latest, setLatest] = useState<Homepage | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<Error | null>(null);
  const [localReading, setLocalReading] = useState(true);
  const [localError, setLocalError] = useState<Error | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);
  const [partialSave, setPartialSave] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [weatherBusy, setWeatherBusy] = useState(false);
  const busy = saving || reading || localReading || importing || weatherBusy;
  useBeforeUnload(dirty);

  function change(next: HomepageDraft) {
    current.current = next;
    onChange(next);
  }
  function mayLeave() {
    return !busy && (!dirty || window.confirm('放弃尚未保存的主页设置？'));
  }
  useEffect(() => {
    navigationGuard.current = mayLeave;
    return () => {
      navigationGuard.current = () => true;
    };
  });
  useEffect(() => {
    live.current = true;
    void loadGallery();
    return () => {
      live.current = false;
      galleryLoad.current += 1;
    };
  }, [session.user.id, wallpaperTarget]);

  async function loadGallery() {
    const generation = ++galleryLoad.current;
    setLocalReading(true);
    setLocalError(null);
    try {
      const gallery = await readWallpaperGallery(session.user.id, wallpaperTarget);
      if (!live.current || generation !== galleryLoad.current) return;
      change({ ...current.current, local: wallpaperDraft(gallery) });
      setImportErrors([]);
      setSaveError(null);
    } catch (cause) {
      if (live.current && generation === galleryLoad.current) {
        setLocalError(cause instanceof Error ? cause : new Error('无法读取本地图库。'));
      }
    } finally {
      if (live.current && generation === galleryLoad.current) setLocalReading(false);
    }
  }

  function update(patch: Partial<HomepagePreferences>) {
    change({ ...current.current, preferences: { ...current.current.preferences, ...patch } });
  }

  async function importImages(files: File[]) {
    if (!current.current.local || inFlight.current) return;
    inFlight.current = true;
    setImporting(true);
    setImportErrors([]);
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (!live.current) return;
        try {
          const image = await prepareWallpaper(file, session.user.id);
          if (!live.current) return;
          change({ ...current.current, local: addWallpaper(current.current.local!, image) });
        } catch (cause) {
          errors.push(`${file.name}：${cause instanceof Error ? cause.message : '图片导入失败。'}`);
        }
      }
    } finally {
      inFlight.current = false;
      if (live.current) {
        setImportErrors(errors);
        setImporting(false);
      }
    }
  }

  async function save() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const identity = await verify();
      if (!live.current || identity.user.id !== session.user.id) return;
      let next = current.current;
      if (initial.current !== JSON.stringify(next.preferences)) {
        const result = await command.execute<MutationResult<HomepagePreferences>>('/api/homepage/preferences', 'PUT', {
          baseRevision: next.baseRevision,
          preferences: next.preferences,
        });
        if (!live.current) return;
        initial.current = JSON.stringify(result.data);
        savedBuiltin.current = result.data[wallpaperKey];
        next = { ...next, preferences: result.data, baseRevision: result.revision };
        change(next);
        client.setQueryData<Homepage>(['private', session.user.id, 'homepage'], previous =>
          previous && { ...previous, preferences: result.data, revision: result.revision },
        );
        void client.invalidateQueries({ queryKey: ['private', session.user.id] });
        setPartialSave(wallpaperDirty(next.local));
      }
      if (wallpaperDirty(next.local)) {
        const saved = await saveWallpaperGallery(next.local!, wallpaperTarget);
        if (!live.current) return;
        change({ ...next, local: wallpaperDraft(saved) });
      }
      if (live.current) onSaved();
    } catch (cause) {
      if (live.current) setSaveError(cause instanceof Error ? cause : new Error('主页设置未保存，请重试。'));
    } finally {
      inFlight.current = false;
      if (live.current) setSaving(false);
    }
  }

  async function readLatest() {
    setReading(true);
    setReadError(null);
    try {
      const latestHome = await send<Homepage>('/api/homepage');
      if (!live.current) return;
      setLatest(latestHome);
      client.setQueryData(['private', session.user.id, 'homepage'], latestHome);
    } catch (cause) {
      if (live.current) setReadError(cause instanceof Error ? cause : new Error('无法读取最新设置。'));
    } finally {
      if (live.current) setReading(false);
    }
  }

  return (
    <Modal
      title="让主页更像你"
      subtitle="内置壁纸与主页偏好随账号同步，自定义图片仅保存在当前浏览器。"
      onClose={() => {
        if (mayLeave()) onClose();
      }}
      wide
      className="homepage-settings"
    >
      {/* Quick section jump pills */}
      <nav aria-label="设置分区" className="flex flex-wrap gap-1.5">
        {SECTION_LINKS.map(link => (
          <button
            key={link.id}
            type="button"
            onClick={() => document.getElementById(link.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="rounded-full border border-border bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {link.label}
          </button>
        ))}
      </nav>

      <fieldset disabled={busy} className="flex flex-col gap-4">
        {/* Wallpaper & Gallery */}
        <Card id="section-wallpaper" className="flex flex-col gap-3 p-4 shadow-none">
          <h3 className="text-sm font-semibold text-foreground">{isStart ? '浏览器主页背景' : '工作台背景'}</h3>
          <p className="text-xs text-muted-foreground">
            {isStart ? '选择下方壁纸或导入自己的图片，不影响工作台。' : '此处更换工作台背景，不影响浏览器主页。'}
          </p>
          <div className="grid grid-cols-3 gap-2.5">
            {WALLPAPERS.map(wallpaper => {
              const selected = !draft.local?.selectedId && selectedBuiltin === wallpaper.id;
              return (
                <button
                  type="button"
                  key={wallpaper.id}
                  aria-pressed={selected}
                  onClick={() =>
                    change({
                      ...current.current,
                      preferences: { ...current.current.preferences, [wallpaperKey]: wallpaper.id },
                      local: current.current.local && { ...current.current.local, selectedId: null },
                    })
                  }
                  className={cn(
                    'overflow-hidden rounded-xl border p-1 text-left transition-all',
                    selected ? 'border-primary ring-2 ring-primary/25' : 'border-border hover:border-primary/40',
                  )}
                >
                  <img
                    src={`/wallpapers/${wallpaper.id}-thumb.webp`}
                    alt=""
                    width="240"
                    height="135"
                    className="aspect-video w-full rounded-lg object-cover"
                  />
                  <span className="flex items-center justify-between gap-1 px-1.5 pt-1.5 pb-0.5 text-xs font-medium">
                    <span className="truncate">{wallpaper.name}</span>
                    {selected && <Check size={14} className="shrink-0 text-primary" />}
                  </span>
                </button>
              );
            })}
          </div>
          <WallpaperGallery
            draft={draft.local}
            otherPage={isStart ? '工作台' : '浏览器主页'}
            importing={importing}
            errors={importErrors}
            onImport={files => void importImages(files)}
            onSelect={id => change({ ...current.current, local: { ...current.current.local!, selectedId: id } })}
            onDelete={id => {
              const local = current.current.local!;
              change({
                ...current.current,
                local: removeWallpaper(local, id),
                preferences:
                  local.selectedId === id
                    ? { ...current.current.preferences, [wallpaperKey]: savedBuiltin.current }
                    : current.current.preferences,
              });
            }}
          />
        </Card>

        {/* Search & Widgets */}
        <Card id="section-widgets" className="flex flex-col gap-3 p-4 shadow-none">
          <h3 className="text-sm font-semibold text-foreground">搜索与组件</h3>
          <Field>
            <FieldLabel>默认搜索方式</FieldLabel>
            <NativeSelect
              aria-label="默认搜索方式"
              value={draft.preferences.searchProvider}
              onChange={event => update({ searchProvider: event.target.value as HomepagePreferences['searchProvider'] })}
            >
              {SEARCH_OPTIONS.map(option => (
                <option key={option.id} value={option.id}>{option.name}</option>
              ))}
            </NativeSelect>
          </Field>
          <div className="divide-y divide-border">
            <label className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm">
              <span>
                <span className="block font-medium text-foreground">时钟</span>
                <small className="text-xs text-muted-foreground">此刻的时间与一句问候</small>
              </span>
              <Switch checked={draft.preferences.showClock} onChange={event => update({ showClock: event.target.checked })} />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm">
              <span>
                <span className="block font-medium text-foreground">日历</span>
                <small className="text-xs text-muted-foreground">看看今天，也安排下一天</small>
              </span>
              <Switch checked={draft.preferences.showCalendar} onChange={event => update({ showCalendar: event.target.checked })} />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm">
              <span>
                <span className="block font-medium text-foreground">备忘录</span>
                <small className="text-xs text-muted-foreground">快速查看和记下 Markdown 备忘</small>
              </span>
              <Switch checked={draft.preferences.showMemo} onChange={event => update({ showMemo: event.target.checked })} />
            </label>
          </div>
        </Card>

        {/* Tile Appearance */}
        <TileAppearanceSettings
          value={draft.preferences.tileAppearance}
          targets={appearanceTargets}
          onChange={tileAppearance => update({ tileAppearance })}
        />

        {/* Shortcut Icon Size */}
        <Card id="section-icons" className="flex flex-col gap-3 p-4 shadow-none" style={{ '--home-icon-size': `${draft.preferences.shortcutIconSize}px` } as CSSProperties}>
          <h3 className="text-sm font-semibold text-foreground">网站图标</h3>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            <span className="flex justify-between">
              <span>默认图标大小</span>
              <span className="tabular-nums text-muted-foreground">
                {draft.preferences.shortcutIconSize} × {draft.preferences.shortcutIconSize} px
              </span>
            </span>
            <input
              type="range"
              aria-label="网站图标大小"
              min={MIN_SHORTCUT_ICON_SIZE}
              max={MAX_SHORTCUT_ICON_SIZE}
              step="1"
              value={draft.preferences.shortcutIconSize}
              onChange={event => update({ shortcutIconSize: Number(event.target.value) })}
              className="w-full accent-primary"
            />
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground">
            进入“编辑布局”，拖动单个图标右下角可独立缩放，始终保持正方形。此默认值只影响尚未单独调整的图标。
          </p>
          <div className="home-icon-size-preview flex min-h-36 items-center gap-4 rounded-xl bg-gradient-to-br from-sky-200 via-indigo-200 to-amber-100 p-4 text-foreground" aria-label="网站图标大小预览">
            <span className="home-site-icon">
              <span className="home-site-badge" style={{ '--icon-accent': '#2563eb' } as CSSProperties}>
                <Star aria-hidden="true" />
              </span>
            </span>
            <span className="text-xs font-medium tabular-nums">
              {draft.preferences.shortcutIconSize} × {draft.preferences.shortcutIconSize}
            </span>
          </div>
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={draft.preferences.shortcutIconSize === DEFAULT_SHORTCUT_ICON_SIZE}
              onClick={() => update({ shortcutIconSize: DEFAULT_SHORTCUT_ICON_SIZE })}
            >
              恢复默认图标大小
            </Button>
          </div>
        </Card>

        {/* Weather */}
        <Card id="section-weather" className="flex flex-col gap-2 p-4 shadow-none">
          <h3 className="text-sm font-semibold text-foreground">天气</h3>
          <label className="flex cursor-pointer items-center justify-between gap-4 py-1 text-sm">
            <span>
              <span className="block font-medium text-foreground">天气</span>
              <small className="text-xs text-muted-foreground">当前温度、体感与今日高低温</small>
            </span>
            <Switch checked={draft.preferences.showWeather} onChange={event => update({ showWeather: event.target.checked })} />
          </label>
          <WeatherSettings
            location={draft.preferences.weatherLocation}
            disabled={busy || expired}
            onBusyChange={setWeatherBusy}
            onChange={weatherLocation => update({ weatherLocation })}
          />
        </Card>
      </fieldset>

      {localReading && <p className="text-xs text-muted-foreground" role="status">正在读取本地图库…</p>}
      <ErrorNotice error={localError} retry={() => void loadGallery()} />

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Monitor size={14} />
        当前正在预览，取消后恢复已保存的主页。
      </p>

      {partialSave && saveError && (
        <Alert variant="warning" role="status">
          <AlertDescription>账号设置已保存，本地背景未保存。重试只保存尚未完成的更改；取消不会撤销已保存的账号设置。</AlertDescription>
        </Alert>
      )}
      <ErrorNotice error={saveError} />

      {saveError instanceof WallpaperError && (
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              if (wallpaperDirty(current.current.local) && !window.confirm('重新载入本地图库？未保存的本地图片、选择和删除将被放弃，账号设置草稿会保留。')) return;
              void loadGallery();
            }}
          >
            重新载入本地图库
          </Button>
        </div>
      )}

      {command.error instanceof ApiError && command.error.status === 409 && (
        <div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void readLatest()}>
            {reading ? '正在读取…' : '读取最新设置'}
          </Button>
        </div>
      )}
      <ErrorNotice error={readError} retry={() => void readLatest()} />

      {latest && (
        <Alert>
          <AlertTitle>账号中的最新设置</AlertTitle>
          <AlertDescription>
            <p>
              {WALLPAPERS.find(item => item.id === (latest.preferences[wallpaperKey] ?? 'blue-lake'))?.name} ·{' '}
              {SEARCH_OPTIONS.find(item => item.id === latest.preferences.searchProvider)?.name} ·{' '}
              时钟{latest.preferences.showClock ? '显示' : '隐藏'} ·{' '}
              日历{latest.preferences.showCalendar ? '显示' : '隐藏'} ·{' '}
              备忘录{latest.preferences.showMemo ? '显示' : '隐藏'}
            </p>
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm('使用最新账号设置替换当前账号设置预览？本地图库草稿会保留。')) return;
                  initial.current = JSON.stringify(latest.preferences);
                  savedBuiltin.current = latest.preferences[wallpaperKey];
                  change({ ...current.current, preferences: { ...latest.preferences }, baseRevision: latest.revision });
                  setLatest(null);
                  command.clearError();
                  setSaveError(null);
                }}
              >
                使用最新设置重新编辑
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      <footer className="sticky bottom-0 z-10 -mx-6 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-popover/75 px-6 py-4 backdrop-blur-md">
        <Button
          variant="link"
          size="sm"
          className="mr-auto h-auto p-0 text-xs"
          disabled={busy}
          onClick={() => {
            if (mayLeave()) {
              onClose();
              onAccount();
            }
          }}
        >
          账号与更多设置
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => { if (mayLeave()) onClose(); }}>取消</Button>
        <Button disabled={!dirty || busy || expired} onClick={() => void save()}>
          <Save data-icon="inline-start" />
          {saving ? '正在保存…' : '保存主页设置'}
        </Button>
      </footer>
    </Modal>
  );
}
