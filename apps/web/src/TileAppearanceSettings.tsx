import { useState } from 'react';
import { DEFAULT_TILE_APPEARANCE, DEFAULT_TILE_STYLE, type TileAppearance, type TileStyle } from '@luypage/contracts';
import { tileStyleVariables } from './tile-appearance';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

const PRESETS = [
  { name: '云白', color: '#ffffff' },
  { name: '深slate', color: '#11161f' },
  { name: '深林', color: '#16211b' },
  { name: '暮蓝', color: '#18364f' },
  { name: '葡萄', color: '#46334f' },
  { name: '奶油', color: '#f5ecd8' },
];

export function TileAppearanceSettings({
  value,
  targets,
  onChange,
}: {
  value: TileAppearance;
  targets: { id: string; label: string }[];
  onChange: (value: TileAppearance) => void;
}) {
  const [selected, setSelected] = useState('all');
  const target = selected === 'all' || targets.some(item => item.id === selected) ? selected : 'all';
  const own = target === 'all' ? value.defaults : value.overrides[target];
  const style = own ?? value.defaults ?? DEFAULT_TILE_STYLE;

  function update(patch: Partial<TileStyle>) {
    const next = { ...style, ...patch };
    onChange(target === 'all' ? { ...value, defaults: next } : { ...value, overrides: { ...value.overrides, [target]: next } });
  }

  function reset() {
    if (target === 'all') onChange({ ...value, defaults: null });
    else {
      const overrides = { ...value.overrides };
      delete overrides[target];
      onChange({ ...value, overrides });
    }
  }

  return (
    <Card id="section-appearance" className="tile-appearance-settings p-4 shadow-none" aria-labelledby="tile-appearance-title">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="tile-appearance-title" className="text-sm font-semibold text-foreground">磁贴外观</h3>
          <span className="text-xs text-muted-foreground">统一样式应用于未单独定制的磁贴</span>
        </div>

        <Field>
          <FieldLabel>调整范围</FieldLabel>
          <NativeSelect aria-label="磁贴外观调整范围" value={target} onChange={event => setSelected(event.target.value)}>
            <option value="all">全部磁贴（默认样式）</option>
            {targets.map(item => (
              <option key={item.id} value={item.id}>
                {item.label}{value.overrides[item.id] ? ' · 已自定义' : ''}
              </option>
            ))}
          </NativeSelect>
        </Field>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-3 text-xs font-medium text-foreground">
              <span>背景颜色</span>
              <input
                aria-label="磁贴背景颜色"
                type="color"
                value={style.background}
                onChange={event => update({ background: event.target.value })}
                className="h-8 w-11 cursor-pointer rounded-md border border-border bg-transparent p-0.5"
              />
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {style.background.toUpperCase()}
              </code>
            </label>

            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map(preset => (
                <button
                  key={preset.color}
                  type="button"
                  aria-label={`${preset.name}磁贴配色`}
                  aria-pressed={style.background === preset.color}
                  onClick={() => update({ background: preset.color })}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors',
                    style.background === preset.color
                      ? 'border-primary bg-primary/10 font-medium text-primary'
                      : 'border-border bg-background hover:bg-accent',
                  )}
                >
                  <span className="size-3 rounded-full border border-black/15" style={{ background: preset.color }} />
                  {preset.name}
                </button>
              ))}
            </div>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span className="flex justify-between">
                <span>背景透明度</span>
                <span className="tabular-nums text-muted-foreground">{style.transparency}%</span>
              </span>
              <input
                type="range"
                aria-label="磁贴背景透明度"
                min="0"
                max="100"
                step="1"
                value={style.transparency}
                onChange={event => update({ transparency: Number(event.target.value) })}
                className="w-full accent-primary"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span className="flex justify-between">
                <span>圆角</span>
                <span className="tabular-nums text-muted-foreground">{style.radius}px</span>
              </span>
              <input
                type="range"
                aria-label="磁贴圆角"
                min="0"
                max="40"
                step="1"
                value={style.radius}
                onChange={event => update({ radius: Number(event.target.value) })}
                className="w-full accent-primary"
              />
            </label>
          </div>

          <div className="grid place-items-center rounded-xl bg-gradient-to-br from-sky-200 via-indigo-200 to-amber-100 p-4">
            <div
              className="flex min-h-36 w-full flex-col justify-center gap-2 border p-5 backdrop-blur-md"
              style={{
                ...tileStyleVariables(style),
                background: 'var(--tile-background)',
                borderColor: 'var(--tile-border)',
                borderRadius: 'var(--tile-radius)',
                color: 'var(--tile-text)',
              }}
            >
              <span className="text-[11px]" style={{ color: 'var(--tile-muted)' }}>外观预览</span>
              <strong className="text-base font-semibold">你好，新的一天</strong>
              <small className="text-[11px]" style={{ color: 'var(--tile-muted)' }}>
                {own ? '自定义样式' : value.defaults ? '跟随统一样式' : '尚未自定义，主页保留原始样式'}
              </small>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="outline" size="sm" disabled={!own} onClick={reset}>
            {target === 'all' ? '恢复统一默认样式' : '跟随统一样式'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!value.defaults && !Object.keys(value.overrides).length}
            onClick={() => onChange(structuredClone(DEFAULT_TILE_APPEARANCE))}
          >
            恢复全部磁贴外观
          </Button>
        </div>
      </div>
    </Card>
  );
}
