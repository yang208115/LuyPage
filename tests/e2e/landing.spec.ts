import { test, expect } from '@playwright/test';

test('浏览器主页与工作台共享收藏，导航只显示日常工作台', async ({ page, request, isMobile }) => {
  const name = '主页' + crypto.randomUUID().slice(0, 8);
  const headers = { Origin: 'http://127.0.0.1:5183' };
  const group = await request.post('/api/groups', {
    headers, data: { operationId: crypto.randomUUID(), name },
  });
  expect(group.ok()).toBeTruthy();
  const groupId = (await group.json()).data.id;
  for (let i = 1; i <= 11; i++) {
    const response = await request.post('/api/bookmarks', {
      headers,
      data: { operationId: crypto.randomUUID(), title: name + ' ' + i, groupId, url: 'https://example.test/' + crypto.randomUUID(), pinned: true },
    });
    expect(response.ok()).toBeTruthy();
  }
  const assertFits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto('/');
  await expect(page.locator('.launch-start .home-shortcut')).toHaveCount(10);
  await assertFits();
  const first = await page.locator('.home-shortcut').first().getAttribute('href');
  await page.getByRole('button', { name: '下一页收藏' }).click();
  await expect(page.locator('.home-shortcut').first()).not.toHaveAttribute('href', first!);
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('.home-shortcut').first()).toHaveAttribute('href', first!);
  await page.getByRole('button', { name: '列表视图' }).click();
  await page.locator('.launch-tabs').getByRole('button', { name, exact: true }).click();
  await expect(page.locator('.launch-list .home-shortcut')).toHaveCount(10);
  await expect(page.locator('.launch-list small').first()).toHaveText('example.test');
  await page.getByRole('button', { name: '下一页收藏' }).click();
  await expect(page.locator('.launch-list .home-shortcut')).toHaveCount(1);
  await assertFits();
  if (isMobile) await page.getByRole('button', { name: '打开导航菜单' }).click();
  const nav = page.getByRole('navigation', { name: '工作台导航' });
  await expect(nav.getByRole('button', {name: '自定义桌面'})).toHaveCount(0);
  await nav.getByRole('button', { name: '日常工作台' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.launch-top button', {hasText:'日常工作台'})).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goBack();
  await expect(page.locator('.launch-start')).toBeVisible();
  await page.getByLabel('搜索引擎', { exact: true }).selectOption('bookmarks');
  const search = page.getByRole('searchbox', { name: '主页搜索' });
  await search.fill(name);
  await search.press('Enter');
  await expect(page).toHaveURL('/bookmarks?q=' + encodeURIComponent(name));
  await expect(page.getByRole('link').filter({ hasText: name }).first()).toBeVisible();
});

test('主页和工作台均不提供旧桌面命令，历史直链仍可用', async ({ page }) => {
  for (const path of ['/', '/dashboard']) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: '主页设置' })).toBeEnabled();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', {name:'快速命令面板'});
    await expect(palette.getByText('日常工作台', {exact:true})).toBeVisible();
    await palette.getByRole('textbox').fill('workspace');
    await expect(palette.getByText(/新建工作空间|切换到：|添加桌面组件|编辑当前空间布局/)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+1');
    await expect(page).toHaveURL('http://127.0.0.1:5183' + path);
  }
  await page.goto('/workspace');
  await expect(page.locator('.home-content')).toBeVisible();
});

test('浏览器主页的壁纸偏好独立保存', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '主页设置', exact: true }).click();
  const wallpaper = page.getByRole('heading', { name: '浏览器主页背景' });
  await expect(wallpaper).toBeVisible();
  const forest = page.getByRole('button', { name: '夜色森林' });
  const value = (await forest.getAttribute('aria-pressed')) === 'true' ? 'blue-lake' : 'night-forest';
  await (value === 'blue-lake' ? page.getByRole('button', { name: '湖泊群山' }) : forest).click();
  await page.getByRole('button', { name: '保存主页设置' }).click();
  await expect(wallpaper).toBeHidden();
  await page.reload();
  await expect(page.locator('.homepage')).toHaveClass(new RegExp('wallpaper-' + value));
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page.locator('.homepage')).toHaveClass(/wallpaper-sunset-fields/);
});
