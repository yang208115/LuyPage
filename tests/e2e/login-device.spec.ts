import { expect, test } from '@playwright/test';

test('账号与会话安全按浏览器 SPIFFE 显示绑定的电脑', async ({ page }, info) => {
  const spiffeId = 'spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav';
  let client = { role: 'admin', spiffeId, certificateName: '管理员' };
  await page.route('**/api/session', route => route.fulfill({
    json: {
      user: { id: 'owner-single', displayName: '运阳' },
      authMode: 'mtls', local: false, ...client,
      loginUrl: '/', logoutUrl: '/',
    },
  }));
  await page.route('**/api/integrations/overview*', route => route.fulfill({
    json: {
      connections: [],
      unreadCount: 0,
      luyca: {
        trustDomain: 'luyca.internal',
        identities: [{
          spiffeUri: spiffeId, name: '管理员',
          parentId: 'id_01arz3ndektsv4rrffq69g5fcx', parentName: '办公室 MacBook Pro',
        }],
      },
    },
  }));
  await page.goto('/settings');
  await page.getByRole('button', { name: /账号与会话安全/ }).click();
  await expect(page.getByText('当前登录设备')).toBeVisible();
  await expect(page.getByText('办公室 MacBook Pro')).toBeVisible();
  await expect(page.getByText(spiffeId)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('login-device.png'), fullPage: true });

  client = {
    role: 'personal',
    spiffeId: 'spiffe://luyca.internal/personal/id_01arz3ndektsv4rrffq69g5fbw',
    certificateName: '家用笔记本',
  };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('家用笔记本')).toBeVisible();
  await expect(page.getByText('办公室 MacBook Pro')).toBeHidden();
  await expect(page.getByText(client.spiffeId)).toBeVisible();
});
