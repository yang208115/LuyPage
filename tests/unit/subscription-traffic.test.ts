import { afterEach, expect, test, vi } from 'vitest';
import { createSubscriptionTrafficReader } from '../../apps/api/src/node/subscription-traffic';

afterEach(() => { vi.unstubAllGlobals(); });

test('reads encoded subscription names, isolates failures and only returns traffic data', async () => {
  const base = 'http://sub-store:3000/api';
  const names = ['测试 / #1', 'exceeded', 'empty', 'down'];
  const upstream = vi.fn(async (url: string) => {
    if (url === base + '/subs') {
      return Response.json({ data: names.map(name => ({ name, url: 'sensitive' })) });
    }
    if (url.endsWith('/down')) return new Response(null, { status: 500 });
    const total = url.endsWith('/empty') ? 0 : url.endsWith('/exceeded') ? 2 : 10;
    return Response.json({ data: { total, usage: { upload: 1, download: 3 } } });
  });
  vi.stubGlobal('fetch', upstream);
  const reader = createSubscriptionTrafficReader(base + '/');
  const [snapshot, concurrent] = await Promise.all([reader.read(), reader.read()]);
  expect(snapshot).toEqual(concurrent);
  expect(upstream).toHaveBeenCalledTimes(5);
  expect(upstream).toHaveBeenCalledWith(base + '/sub/flow/' + encodeURIComponent(names[0]!),
    expect.objectContaining({ redirect: 'error' }));
  expect(snapshot.items.map(item => item.remainingPercent)).toEqual([60, 0, null, null]);
  expect(snapshot.items[0]).toMatchObject({ usedBytes: 4, remainingBytes: 6 });
  expect(JSON.stringify(snapshot)).not.toContain('sensitive');
});
