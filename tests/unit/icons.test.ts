import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWebsiteIcon, publicIconHostname } from '../../apps/api/src/icons';
import { loadConfigFromEnv } from '../../apps/api/src/node/server';

afterEach(() => vi.restoreAllMocks());
describe('fixed destination icon proxy', () => {
  it('restricts the Node icon region to fixed Google endpoints', async () => {
    const env = { LUYPAGE_AUTH_MODE: 'local' };
    expect(loadConfigFromEnv(env).iconRegion).toBe('global');
    expect(() => loadConfigFromEnv({ ...env, LUYPAGE_ICON_REGION: 'https://example.com' })).toThrow('LUYPAGE_ICON_REGION');
    const { iconRegion } = loadConfigFromEnv({ ...env, LUYPAGE_ICON_REGION: 'cn' });
    const png = new Uint8Array(24);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const mock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(png, { headers: { 'Content-Type': 'image/png' } }))
      .mockResolvedValueOnce(new Response(png, { status: 404, headers: { 'Content-Type': 'image/png' } }));
    expect((await fetchWebsiteIcon('github.com', iconRegion)).status).toBe(200);
    expect(mock).toHaveBeenCalledWith(
      'https://t2.gstatic.cn/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://github.com&size=64',
      expect.objectContaining({ redirect: 'manual' }),
    );
    // The upstream also sends a valid placeholder PNG for domains it hasn't indexed.
    await expect(fetchWebsiteIcon('example.com', iconRegion)).rejects.toMatchObject({ code: 'ICON_UNAVAILABLE' });
  });
  it('does not send IPs, private names, credentials, unusual ports or invalid URLs to the provider', () => {
    for (const url of ['https://127.0.0.1', 'http://2130706433', 'http://0x7f000001', 'http://[::1]', 'https://internal', 'https://host.local', 'https://host.home.arpa', 'https://name:pass@example.com', 'https://example.com:8443', 'javascript:alert(1)']) expect(publicIconHostname(url), url).toBeNull();
    expect(publicIconHostname('https://www.example.com/private?q=secret')).toBe('www.example.com');
  });
  it.each([
    () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1' } }),
    () => new Response('<svg onload="alert(1)"/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
    () => new Response('<html>login</html>', { headers: { 'Content-Type': 'image/png' } }),
    () => new Response(new Uint8Array(128 * 1024 + 1), { headers: { 'Content-Type': 'image/png' } }),
  ])('rejects redirects, active content, invalid bytes and excessive bodies', async response => {
    const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response());
    await expect(fetchWebsiteIcon('example.com')).rejects.toMatchObject({ code: 'ICON_UNAVAILABLE' });
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('accepts validated PNG, JPEG and WebP raster icons with nosniff', async () => {
    const png = new Uint8Array(24); png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const mock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(png, { headers: { 'Content-Type': 'image/png' } }))
      .mockResolvedValueOnce(new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } }))
      .mockResolvedValueOnce(new Response(webp, { headers: { 'Content-Type': 'image/webp' } }));
    for (const expectedType of ['image/png', 'image/jpeg', 'image/webp']) {
      const res = await fetchWebsiteIcon('github.com');
      expect(res.headers.get('content-type')).toBe(expectedType);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect(mock).toHaveBeenCalledTimes(3);
  });
});
