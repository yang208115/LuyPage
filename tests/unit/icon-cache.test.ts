import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNodeIconCache } from '../../apps/api/src/node/icon-cache';

const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const png = Buffer.from(pngData, 'base64');
const image = (status = 200) => new Response(png, { status, headers: { 'Content-Type': 'image/png' } });
const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());

describe('Node icon cache', () => {
  let dir: string;
  let dbPath: string;
  let bookmarks: DatabaseSync;
  let cache: ReturnType<typeof createNodeIconCache>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'luypage-icons-'));
    dbPath = join(dir, 'data.db');
    bookmarks = new DatabaseSync(':memory:');
    cache = createNodeIconCache(dbPath, bookmarks);
  });
  afterEach(async () => {
    await cache.close();
    bookmarks.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('shares one cold request, returns independent private responses and survives restart', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => image());
    const get = () => cache.get('alice', 'github.com');
    const icons = await Promise.all([get(), get()]);
    for (const icon of icons) {
      expect(icon.headers.get('cache-control')).toBe('private, no-store');
      expect(icon.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await bytes(icon)).toEqual(png);
    }
    await cache.close();
    cache = createNodeIconCache(dbPath, bookmarks);
    expect(await bytes(await get())).toEqual(png);
    expect(fetch).toHaveBeenCalledTimes(1);
    await cache.get('bob', 'github.com');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('returns stale data during refresh, retains it after a 404 and later replaces it on success', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    let finishRefresh!: (response: Response) => void;
    const refresh = new Promise<Response>(resolve => { finishRefresh = resolve; });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(image()).mockReturnValueOnce(refresh);
    const get = () => cache.get('alice', 'github.com');
    await get();
    const later = 8 * 86400_000;
    now.mockReturnValue(later);
    expect(await bytes(await get())).toEqual(png);
    expect(await bytes(await get())).toEqual(png);
    expect(fetch).toHaveBeenCalledTimes(2);
    finishRefresh(image(404));
    await new Promise(resolve => setImmediate(resolve));
    expect(await bytes(await get())).toEqual(png);
    expect(fetch).toHaveBeenCalledTimes(2);
    now.mockReturnValue(later + 600_001);
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([255, 216, 255, 224]), { headers: { 'Content-Type': 'image/jpeg' } }));
    expect(await bytes(await get())).toEqual(png);
    await new Promise(resolve => setImmediate(resolve));
    expect((await get()).headers.get('content-type')).toBe('image/jpeg');
  });

  it('briefly throttles cold failures without persisting a placeholder', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(image());
    const get = () => cache.get('alice', 'github.com');
    await expect(get()).rejects.toMatchObject({ code: 'ICON_UNAVAILABLE' });
    await expect(get()).rejects.toMatchObject({ code: 'ICON_UNAVAILABLE' });
    expect(fetch).toHaveBeenCalledTimes(1);
    now.mockReturnValue(601_001);
    expect(await bytes(await get())).toEqual(png);
  });

  it('only fills missing active automatic icons for the owner, including after a miss', async () => {
    bookmarks.exec(`CREATE TABLE bookmarks (owner_id TEXT, url TEXT, icon_type TEXT, deleted_at TEXT);
      INSERT INTO bookmarks VALUES
      ('alice','https://git.example.com/repo','auto',NULL),
      ('alice','https://builtin.com','builtin',NULL),
      ('alice','https://trash.com','auto','yesterday'),
      ('alice','https://bad.com','auto',NULL),
      ('alice','https://private.local','auto',NULL),
      ('bob','https://other.com','auto',NULL);`);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const get = () => cache.get('alice', 'git.example.com');
    await expect(get()).rejects.toMatchObject({ code: 'ICON_UNAVAILABLE' });
    const icons = ['git.example.com', 'builtin.com', 'trash.com', 'private.local', 'other.com']
      .map(hostname => ({ hostname, data: 'data:image/png;base64,' + pngData }));
    expect(cache.seed('alice', [...icons, { hostname: 'bad.com', data: 'data:image/png;base64,PHN2Zy8+' }])).toBe(1);
    expect(cache.seed('alice', icons)).toBe(0);
    expect(await bytes(await get())).toEqual(png);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
