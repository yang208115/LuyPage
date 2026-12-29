import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';

test('AI 网关台可连接 Sub2API、切换网关并查看用量和异常账号', async ({ page }, info) => {
  const server = createServer((req, res) => {
    const send = (data: unknown) => res.end(JSON.stringify({ code: 0, data }));
    res.setHeader('Content-Type', 'application/json');
    if (req.headers['x-api-key'] !== 'test-admin-key') {
      res.writeHead(401).end();
      return;
    }
    switch (req.url?.split('?')[0]) {
      case '/api/v1/admin/dashboard/stats':
        return send({
          today_requests: 2458, today_tokens: 4821900, today_cost: 38.8, today_actual_cost: 17.45,
          total_requests: 74918, total_tokens: 100300000, active_users: 9, total_users: 27,
          normal_accounts: 2, total_accounts: 4, error_accounts: 1, ratelimit_accounts: 1,
          overload_accounts: 0, rpm: 14, tpm: 9178,
        });
      case '/api/v1/admin/dashboard/trend':
        return send({
          trend: [50, 4280, 2904, 2190, 391, 1093, 1234, 2458].map((requests, index) => ({
            date: '2026-12-' + (22 + index), requests, total_tokens: requests * 1900,
          })),
        });
      case '/api/v1/admin/dashboard/models':
        return send({
          start_date: '2026-12-22', end_date: '2026-12-29',
          models: [{ model: 'demo-model', requests: 472, total_tokens: 90231, actual_cost: 5.4 }],
        });
      case '/api/v1/admin/accounts':
        return send({
          total: 4,
          items: [
            { id: 1, name: '主账号', platform: 'openai', status: 'active' },
            { id: 2, name: '测试账号', platform: 'openai', status: 'error' },
            { id: 3, name: '开发组', platform: 'anthropic', status: 'active', rate_limit_reset_at: '2099-01-01T01:00:00Z' },
            { id: 4, name: '备用账号', platform: 'gemini', status: 'active' },
          ],
        });
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const base = 'http://127.0.0.1:' + address.port;
  try {
    await page.goto('/hub/ai');
    const gateway = (name: string) => page.getByRole('button', { name, exact: true });
    await gateway('Sub2API').click();
    await expect(page).toHaveURL(/gateway=sub2api/);
    await gateway('打开连接器设置').click();
    await expect(page.getByRole('tab', { name: 'Sub2API' })).toHaveAttribute('aria-selected', 'true');
    await page.getByPlaceholder('https://sub2api.example.com').fill(base);
    await page.getByPlaceholder('输入 Sub2API 管理员 API Key').fill('test-admin-key');
    await gateway('保存并同步').click();
    await expect(page.getByText('已连通', { exact: true })).toBeVisible();
    await page.goto('/hub/ai');
    await expect(page.getByText('$17.4500')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sub2API 控制台' })).toHaveAttribute('href', base + '/');
    await expect(page.getByText('限流', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('sub2api.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByLabel('隐藏正常账号').check();
    await expect(page.getByText('主账号')).toBeHidden();
    await page.getByLabel('搜索账号').fill('测试');
    await expect(page.getByText('测试账号')).toBeVisible();
    await expect(page.getByText('开发组')).toBeHidden();
    await page.getByRole('button', { name: /模型用量/ }).click();
    await expect(page.getByText('demo-model')).toBeVisible();
    await gateway('Metapi').click();
    await expect(page.getByText('尚未连接 Metapi AI 网关')).toBeVisible();
    await gateway('Sub2API').click();
    await page.reload();
    await expect(page.getByText('$17.4500')).toBeVisible();
    const synced = page.waitForResponse('**/connections/sub2api/sync');
    await gateway('同步').click();
    expect((await synced).ok()).toBe(true);
    await gateway('Sub2API 连接设置').click();
    page.once('dialog', dialog => dialog.accept());
    await gateway('移除 Sub2API').click();
    await expect(page.getByText('未配置', { exact: true })).toBeVisible();
  } finally {
    server.close();
  }
});
