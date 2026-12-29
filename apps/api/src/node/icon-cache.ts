import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AppError, EMBEDDED_ICON, MAX_ICON_BYTES } from '@luypage/contracts';
import {
  detectRasterContentType, fetchWebsiteIcon, iconResponse, publicIconHostname,
  type IconCache, type IconRegion,
} from '../icons';

const REFRESH_AFTER = 7 * 24 * 60 * 60 * 1000;
const RETRY_AFTER = 10 * 60 * 1000;
const MAX_ENTRIES = 5000;

interface Raster {
  bytes: Uint8Array;
  contentType: string;
}

function cacheKey(ownerId: string, hostname: string): string {
  return createHash('sha256').update(ownerId).update('\0').update(hostname).digest('hex');
}

function embeddedIcon(data: string): Raster | null {
  const match = EMBEDDED_ICON.exec(data);
  if (!match) return null;
  const bytes = Buffer.from(match[2]!, 'base64');
  if (bytes.length > MAX_ICON_BYTES || bytes.toString('base64') !== match[2]) return null;
  const contentType = detectRasterContentType(bytes, match[1]!.toLowerCase());
  return contentType ? { bytes, contentType } : null;
}

export function createNodeIconCache(
  dbPath: string, bookmarks: DatabaseSync, region?: IconRegion,
): IconCache & { close(): Promise<void> } {
  // Cache corruption or a read-only cache directory must not block the main database.
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath === ':memory:' ? dbPath : `${dbPath}.icons`);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS icons (
        key TEXT PRIMARY KEY, content_type TEXT NOT NULL, bytes BLOB NOT NULL, saved_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS icons_saved ON icons(saved_at);
    `);
  } catch {
    db?.close();
    db = undefined;
    console.warn('icon_cache_unavailable');
  }

  const pending = new Map<string, Promise<Raster | null>>();
  const retryAt = new Map<string, number>();

  function read(key: string) {
    try {
      const row = db?.prepare('SELECT content_type, bytes, saved_at FROM icons WHERE key = ?').get(key);
      if (!row || !(row.bytes instanceof Uint8Array) || row.bytes.length > MAX_ICON_BYTES) return null;
      const contentType = detectRasterContentType(row.bytes, String(row.content_type));
      if (contentType) return { bytes: row.bytes, contentType, savedAt: Number(row.saved_at) };
    } catch { console.warn('icon_cache_read_failed'); }
    return null;
  }

  function store(key: string, icon: Raster) {
    db?.prepare('INSERT OR REPLACE INTO icons (key, content_type, bytes, saved_at) VALUES (?, ?, ?, ?)')
      .run(key, icon.contentType, icon.bytes, Date.now());
    retryAt.delete(key);
  }

  function prune() {
    db?.prepare('DELETE FROM icons WHERE rowid IN (SELECT rowid FROM icons ORDER BY saved_at DESC, rowid DESC LIMIT -1 OFFSET ?)')
      .run(MAX_ENTRIES);
  }

  async function refresh(key: string, hostname: string): Promise<Raster | null> {
    try {
      const response = await fetchWebsiteIcon(hostname, region);
      const icon = {
        bytes: new Uint8Array(await response.arrayBuffer()),
        contentType: response.headers.get('content-type')!,
      };
      try {
        store(key, icon);
        prune();
      } catch { console.warn('icon_cache_write_failed'); }
      return icon;
    } catch {
      if (retryAt.size >= MAX_ENTRIES) retryAt.delete(retryAt.keys().next().value!);
      retryAt.set(key, Date.now() + RETRY_AFTER);
      return null;
    } finally {
      pending.delete(key);
    }
  }

  return {
    async get(ownerId, hostname) {
      const key = cacheKey(ownerId, hostname);
      const cached = read(key);
      const now = Date.now();
      let request = pending.get(key);
      if (!request && (!cached || now - cached.savedAt >= REFRESH_AFTER) && now >= (retryAt.get(key) ?? 0)) {
        request = refresh(key, hostname);
        pending.set(key, request);
      }
      // Stale hits return immediately. Only a cold miss waits for the shared download.
      const icon = cached ?? await request;
      if (!icon) throw new AppError('ICON_UNAVAILABLE', '无法获取网站图标，已使用默认图标。', 404);
      return iconResponse(icon.bytes, icon.contentType);
    },

    seed(ownerId, icons) {
      if (!db) throw new AppError('ICON_CACHE_UNAVAILABLE', '图标缓存暂时不可用。', 503);
      const candidates = new Map(icons.map(item => [item.hostname, item.data]));
      const active = bookmarks.prepare("SELECT url FROM bookmarks WHERE owner_id = ? AND deleted_at IS NULL AND icon_type = 'auto'");
      let added = 0;
      db.exec('BEGIN');
      try {
        for (const row of active.iterate(ownerId)) {
          if (!candidates.size) break;
          const hostname = publicIconHostname(String(row.url));
          if (!hostname) continue;
          const data = candidates.get(hostname);
          if (!data) continue;
          candidates.delete(hostname);
          const key = cacheKey(ownerId, hostname);
          if (read(key)) continue;
          const icon = embeddedIcon(data);
          if (!icon) continue;
          store(key, icon);
          added++;
        }
        prune();
        db.exec('COMMIT');
        return added;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    async close() {
      await Promise.all(pending.values());
      db?.close();
    },
  };
}
