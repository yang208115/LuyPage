import { expect, test } from '@playwright/test';

test('工作台切到收藏管理时保留侧栏状态，手机菜单切页后关闭', async ({ page, isMobile }) => {
  await page.goto('/dashboard');
  const sidebar = page.getByRole(isMobile ? 'dialog' : 'complementary');
  const button = (name: string) => sidebar.getByRole('button', { name, exact: true });
  const menu = page.getByRole('button', { name: '打开导航菜单' });

  if (isMobile) await menu.click();
  await expect(button('日常工作台')).toHaveAttribute('aria-current', 'page');
  if (!isMobile) await button('收起侧边栏').click();
  await button('收藏管理').click();
  await expect(page).toHaveURL('/bookmarks');
  if (isMobile) {
    await expect(sidebar).toBeHidden();
    await menu.click();
  } else {
    await button('展开侧边栏').click();
  }
  await expect(button('全部收藏')).toHaveAttribute('aria-current', 'page');
  await button('常用收藏').click();
  await expect(page).toHaveURL('/bookmarks?pinned=true');
  if (isMobile) await menu.click();
  await expect(button('常用收藏')).toHaveAttribute('aria-current', 'page');
  await button('日常工作台').click();
  await expect(page).toHaveURL('/dashboard');
  if (isMobile) await expect(sidebar).toBeHidden();
  else await expect(button('收起侧边栏')).toBeVisible();
});

test('矮屏直达研发页面时，当前菜单项完整可见', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 360 : 1280, height: 560 });
  await page.goto('/hub/dev');
  if (isMobile) await page.getByRole('button', { name: '打开导航菜单' }).click();
  const sidebar = page.getByRole(isMobile ? 'dialog' : 'complementary');
  const current = sidebar.getByRole('button', { name: 'GitHub 收件箱', exact: true });
  await expect(current).toHaveAttribute('aria-current', 'page');
  await expect(current).toBeInViewport({ ratio: 0.99 });
  await expect(sidebar.getByRole('button', { name: '系统设置' })).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize({ width: isMobile ? 650 : 1280, height: 320 });
  await expect(current).toBeInViewport({ ratio: 0.99 });
});
