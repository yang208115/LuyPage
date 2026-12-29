import { Check, Trash2 } from 'lucide-react';
import { galleryBytes, type WallpaperDraft, type WallpaperItem } from './wallpaper-model';
import { useBlobUrl } from './use-wallpaper';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

function WallpaperThumbnail({
  item,
  selected,
  inUseBy,
  onSelect,
  onDelete,
}: {
  item: WallpaperItem;
  selected: boolean;
  inUseBy?: string;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const url = useBlobUrl(item.thumbnail);
  return (
    <div className="local-wallpaper-card flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-label={`使用背景：${item.name}`}
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'group overflow-hidden rounded-xl border p-1 text-left transition-all',
          selected ? 'border-primary ring-2 ring-primary/25' : 'border-border hover:border-primary/40',
        )}
      >
        <div className="aspect-video w-full overflow-hidden rounded-lg bg-muted">
          {url && <img src={url} alt="" width="240" height="135" className="size-full object-cover" />}
        </div>
        <div className="flex items-center justify-between gap-1 px-1.5 pt-1.5 pb-0.5 text-xs">
          <span className="truncate font-medium" title={item.name}>{item.name}</span>
          {selected && <Check size={14} className="shrink-0 text-primary" />}
        </div>
      </button>
      {inUseBy ? (
        <span className="text-center text-xs leading-7 text-muted-foreground">{inUseBy}使用中</span>
      ) : (
        <Button variant="outline" size="sm" className="h-7 text-xs" aria-label={`删除背景：${item.name}`} onClick={onDelete}>
          <Trash2 data-icon="inline-start" />
          删除
        </Button>
      )}
    </div>
  );
}

export function WallpaperGallery({
  draft,
  otherPage,
  importing,
  errors,
  onImport,
  onSelect,
  onDelete,
}: {
  draft: WallpaperDraft | null;
  otherPage: string;
  importing: boolean;
  errors: string[];
  onImport: (files: File[]) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <section className="local-wallpaper-gallery flex flex-col gap-3 rounded-xl border border-border bg-muted/35 p-3.5" aria-label="本地图库">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground">本地图库</h4>
        {draft && (
          <small className="text-xs tabular-nums text-muted-foreground">
            {draft.items.length} 张 · {(galleryBytes(draft.items) / 1024 / 1024).toFixed(1)} / 100 MiB
          </small>
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        图片仅保存在当前浏览器，不随账号同步。清除网站数据会删除图库。
      </p>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
        <span>导入背景图片</span>
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          disabled={!draft || importing}
          onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length) onImport(files);
          }}
          className="block w-full cursor-pointer rounded-lg border border-input bg-card p-1.5 text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1 file:text-xs file:font-medium file:text-secondary-foreground hover:file:bg-secondary/80"
        />
      </label>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        支持 JPEG、PNG、WebP、GIF，单张原图最多 20 MiB、4000 万像素。自动压缩为静态 WebP，动态图仅保留首帧。导入与删除在保存后生效。
      </p>
      {importing && <p className="text-xs text-primary" role="status">正在压缩背景图片…</p>}
      {!!errors.length && (
        <Alert variant="destructive" role="alert">
          <ul className="list-disc pl-4 text-xs">
            {errors.map((error, index) => <li key={index}>{error}</li>)}
          </ul>
        </Alert>
      )}
      {draft && !draft.items.length && (
        <p className="text-xs text-muted-foreground">还没有本地图片，上传一张喜欢的风景或极简背景吧。</p>
      )}
      {!!draft?.items.length && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {draft.items.map(item => (
            <WallpaperThumbnail
              key={item.id}
              item={item}
              selected={draft.selectedId === item.id}
              inUseBy={draft.otherSelectedId === item.id ? otherPage : undefined}
              onSelect={() => onSelect(item.id)}
              onDelete={() => onDelete(item.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
