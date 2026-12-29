import { readFileSync } from 'node:fs';
import { bookmarkletScript } from '../../apps/web/src/bookmarklet';
import { expect, test, type Page } from '@playwright/test';

test('书签脚本从其他站点带入网址和标题，确认后才写入收藏', async ({ page, context, baseURL }) => {
  const script = readFileSync('README.md', 'utf8').match(/^javascript:.+$/m)?.[0];
  if (!script || !baseURL) throw new Error('缺少书签脚本或测试地址');
  const url = `https://source.test/${crypto.randomUUID()}?q=a+b&v=%23&v=2#section`;
  const title = '设计指南 + 示例 & 参数 #1';
  await page.route('https://source.test/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: '<title>设计指南 + 示例 &amp; 参数 #1</title><a>收藏</a>',
  }));
  await page.goto(url);
  await page.locator('a').evaluate((link, href) => link.setAttribute('href', href),
    script.replace('https://8.138.213.8:5890', baseURL));
  const writes: string[] = [];
  context.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/bookmarks')) writes.push(req.url());
  });
  const opened = context.waitForEvent('page');
  await page.getByText('收藏').click();
  const target = await opened;
  const dialog = target.getByRole('dialog');
  await expect(dialog.locator('input[name="url"]')).toHaveValue(url);
  await expect(dialog.locator('input[name="title"]')).toHaveValue(title);
  await expect(target).toHaveURL(`${baseURL}/bookmarks`);
  expect(writes).toEqual([]);
  const saved = target.waitForResponse(r => r.url().endsWith('/api/bookmarks/quick-add'));
  await dialog.getByRole('button', { name: '保存收藏' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ data: { url, title } });
  expect(writes).toEqual([`${baseURL}/api/bookmarks/quick-add`]);
  await target.reload();
  await expect(target.getByRole('dialog')).toHaveCount(0);
  await expect(target.locator(`a[href="${url}"]`).first()).toBeVisible();
});

async function sourcePage(page: Page, script: string, title = '资料 + 示例 & 参数 #1') {
  const url = `https://source.test/${crypto.randomUUID()}?q=a+b&v=%23&v=2#section`;
  await page.route('https://source.test/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    headers: { 'Content-Security-Policy': "connect-src 'none'; object-src 'none'" },
    body: '<title></title><a>收藏</a>',
  }));
  await page.goto(url);
  await page.locator('a').evaluate((el, data) => {
    document.title = data.title;
    el.setAttribute('href', data.script);
  }, { title, script });
  return url;
}

async function runScript(page: Page) {
  const opened = page.waitForEvent('popup');
  await page.getByText('收藏', { exact: true }).click();
  return opened;
}

test('配对后跨站一键保存，重复及刷新均不重复写入，解除后需确认', async ({ page, context, baseURL }) => {
  const code = crypto.randomUUID();
  const script = bookmarkletScript(baseURL!, code);
  const writes: { url: string; title: string; operationId: string }[] = [];
  context.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/api/bookmarks/quick-add')) writes.push(req.postDataJSON());
  });
  const url = await sourcePage(page, script);
  const first = await runScript(page);
  await expect(first.getByText(new RegExp(code.slice(-8)))).toBeVisible();
  await expect(first).toHaveURL(`${baseURL}/bookmarks`);
  expect(await first.evaluate(() => window.opener === null)).toBe(true);
  expect(writes).toEqual([]);
  await first.getByRole('button', { name: '配对并收藏' }).click();
  await expect(first.getByText('收藏成功')).toBeVisible();
  expect(writes[0]).toEqual({ url, title: '资料 + 示例 & 参数 #1', operationId: expect.any(String) });
  await first.close();

  const next = await sourcePage(page, script, '🌟'.repeat(201));
  const saved = await runScript(page);
  await expect(saved.getByText('收藏成功')).toBeVisible();
  expect(writes[1]).toMatchObject({ url: next, title: '🌟'.repeat(200) });
  await saved.reload();
  await expect(saved.getByRole('dialog')).toHaveCount(0);
  await saved.close();
  const duplicate = await runScript(page);
  await expect(duplicate.getByText('已收藏此网址')).toBeVisible();
  expect(writes).toHaveLength(3);
  await duplicate.goto('/settings');
  await duplicate.getByRole('button', { name: /外观与收藏/ }).click();
  await duplicate.getByRole('button', { name: '解除配对' }).click();
  await duplicate.close();
  const unpaired = await runScript(page);
  await expect(unpaired.getByRole('button', { name: '配对并收藏' })).toBeVisible();
  expect(writes).toHaveLength(3);
});

test('设置生成的书签首次点击即保存，丢失响应可原样重试', async ({ page, context, baseURL }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: /外观与收藏/ }).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.getByRole('button', { name: '配对并复制书签脚本' }).click();
  const script = await page.getByLabel('书签脚本').inputValue();
  expect(script).toMatch(/^javascript:[^\n]+$/);
  expect(script).toContain(baseURL);
  const writes: string[] = [];
  await context.route('**/api/bookmarks/quick-add', async route => {
    writes.push(route.request().postData()!);
    if (writes.length === 1) {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    } else await route.continue();
  });
  await sourcePage(page, script);
  const target = await runScript(page);
  await expect(target.getByText('收藏失败')).toBeVisible();
  await target.getByRole('button', { name: '重试' }).click();
  await expect(target.getByText('收藏成功')).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  await target.waitForEvent('close', { timeout: 7000 });
});

test('错误配对码、伪造网址来源及单独打开链接不能自动写入', async ({ page, context, baseURL }) => {
  const code = crypto.randomUUID();
  const script = bookmarkletScript(baseURL!, code);
  const writes: string[] = [];
  context.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/api/bookmarks')) writes.push(req.url());
  });
  await sourcePage(page, script);
  const first = await runScript(page);
  await first.getByRole('button', { name: '配对并收藏' }).click();
  await expect(first.getByText('收藏成功')).toBeVisible();
  await first.close();
  await sourcePage(page, bookmarkletScript(baseURL!, crypto.randomUUID()));
  const mismatch = await runScript(page);
  await expect(mismatch.getByText(/无法验证书签配对/)).toBeVisible();
  await mismatch.close();
  await sourcePage(page, script.replace('url:location.href', "url:'https://other.test/'"));
  const unrelated = await runScript(page);
  await expect(unrelated.getByText(/无法验证书签配对/)).toBeVisible();
  await unrelated.close();
  await page.goto(`/bookmarks/add#quick=1&pair=${code}&url=https://other.test/`);
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(writes).toHaveLength(1);
});

test('弹窗被拦截时提示用户，隔离窗口回退到预填草稿', async ({ page, baseURL }) => {
  const script = bookmarkletScript(baseURL!, crypto.randomUUID());
  const url = await sourcePage(page, script);
  await page.evaluate(() => { window.open = () => null; });
  const alert = page.waitForEvent('dialog');
  const click = page.getByText('收藏').click();
  const dialog = await alert;
  expect(dialog.message()).toBe('请允许弹窗后重试');
  await dialog.accept();
  await click;
  await page.route('https://source.test/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin' },
    body: '<title>隔离网页</title><a>收藏</a>',
  }));
  await page.reload();
  await page.locator('a').evaluate((el, href) => el.setAttribute('href', href), script);
  const opened = page.context().waitForEvent('page');
  await page.getByText('收藏').click();
  const target = await opened;
  await expect(target.getByRole('dialog').locator('input[name="url"]')).toHaveValue(url);
  await expect(target.getByRole('dialog').locator('input[name="title"]')).toHaveValue('隔离网页');
});

test('切换账号后清除前一身份的快速收藏草稿', async ({ page, context, baseURL }) => {
  await sourcePage(page, bookmarkletScript(baseURL!, crypto.randomUUID()));
  const target = await runScript(page);
  await expect(target.getByRole('button', { name: '配对并收藏' })).toBeVisible();
  const session = await (await context.request.get('/api/session')).json();
  session.user.id = 'other-owner';
  await context.route('**/api/session', route => route.fulfill({ json: session }));
  await target.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(target.getByText(/已切换登录身份/)).toBeVisible();
  await expect(target.getByRole('button', { name: '配对并收藏' })).toHaveCount(0);
  await expect(target.getByRole('dialog')).toHaveCount(0);
  await context.unrouteAll({ behavior: 'wait' });
});
