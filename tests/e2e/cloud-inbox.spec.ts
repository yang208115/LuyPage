import { test, expect } from '@playwright/test';

test('从工作台查看云用量和域名，在 GitHub 收件箱过滤并标记已读', async ({ page, isMobile }, info) => {
  const notifications = ['PR', 'Issue', 'Actions'].map((kind, i) => ({
    id: String(i + 1),
    kind,
    repository: i === 2 ? 'org/demo' : 'org/web',
    title: 'Notice ' + i,
    reason: 'mention',
    url: 'https://github.com/notifications',
    updatedAt: '2026-12-29T02:00:00Z',
  }));
  const hourly = [0, 1, 4, 5, 2, 7, 1, 3, 6, 4, 5, 9, 10, 8, 3, 5, 4, 6, 9, 11, 0, 0, 0, 0];
  const account = {
    id: 'a'.repeat(32),
    name: 'Demo',
    totals: { requests: 82000, reads: 182991, writes: 6400, storage: 28482233 },
    warnings: [],
    workers: [{ name: 'worker-one', requests: 82000, errors: 2, cpuMs: 516, hourly }],
    databases: [
      { name: 'orders', id: 'db', rowsRead: 182991, rowsWritten: 6400, bytes: 28482233, hourly },
    ],
  };
  await page.route('**/api/integrations/overview*', (route) =>
    route.fulfill({
      json: {
        connections: [
          { provider: 'cloudflare', enabled: true },
          { provider: 'github', enabled: true },
        ],
        unreadCount: 0,
        cloudflare: {
          accounts: [account],
          zones: [{ id: 'one', name: 'example.test', planName: 'Free', status: 'active' }],
          traffic24h: { requests: 112, bytes: 450000, cachedBytes: 0, cacheHitPercent: 0, threats: 0 },
          fetchedAt: '2026-12-29T19:00:00Z',
        },
        github: {
          username: 'Demo',
          notifications,
          repos: [],
          reviewRequestedPrs: [],
          authoredPrs: [],
          assignedIssues: [],
          browserUrl: 'https://github.com',
          fetchedAt: '2026-12-29T19:00:00Z',
        },
      },
    }),
  );
  await page.route('**/api/integrations/github/notifications/3/read', (route) => {
    expect(route.request().method()).toBe('POST');
    notifications.pop();
    return route.fulfill({ json: { id: '3' } });
  });
  await page.goto('/dashboard');
  if (isMobile) await page.getByRole('button', { name: '打开导航菜单' }).click();
  await page.getByRole('button', { name: 'Cloudflare 云服务台' }).first().click();
  await expect(page).toHaveURL(/hub\/cloudflare/);
  await expect(page.getByText('82,000', { exact: true })).toBeVisible();
  await expect(page.getByText('example.test')).toBeVisible();
  await page.screenshot({ path: info.outputPath('cloud.png') });
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await expect(page.getByText('worker-one')).toBeVisible();
  await page.getByRole('button', { name: 'D1', exact: true }).click();
  await expect(page.getByText('orders', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto('/hub/dev');
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect(page.getByText('Notice 0')).toBeHidden();
  await page.getByLabel('按仓库筛选').selectOption('org/demo');
  await expect(page.getByText('Notice 2')).toBeVisible();
  await page.getByRole('button', { name: '标为已读' }).click();
  await expect(page.getByText('Notice 2')).toBeHidden();
  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page.getByText('Notice 0')).toBeVisible();
  await page.screenshot({ path: info.outputPath('github.png') });
});
