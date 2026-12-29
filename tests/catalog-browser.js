const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');
const { maintainCatalog } = require('../scripts/lib/catalog');

const errors = [];
const adminEmail = 'catalog-editor@example.test';
const button = (el, name) => el.getByRole('button', { name, exact: true });
const input = (page, key) => page.locator('input[name="' + key + '"]');

async function pageFor(browser, baseURL, username) {
  const page = await browser.newPage({ baseURL, locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  if (username) {
    const result = await page.request.post('/api/v1/auth/register', {
      data: { username, email: username + '@example.test', password: randomUUID() }
    });
    assert.equal(result.status(), 201);
  }
  return page;
}

async function layout(page) {
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 910 });
    const overflow = await page.locator('html, main, .panel, .context-box, .catalog-info, .ai-card, dialog[open]').evaluateAll(
      rows => rows.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], '目录页面不应横向滚动，宽度 ' + width);
  }
}

async function manage(dataDir, admin, guest) {
  const opts = { 'data-dir': dataDir, source: 'builtin', apply: true, operator: 'catalog-editor' };
  assert.equal((await maintainCatalog(opts)).changes.filter(e => e.status === 'new').length, 15);
  await guest.goto('/#ai-tools');
  await guest.getByText('还没有 AI 工具', { exact: true }).waitFor();
  await admin.goto('/#admin?tab=insights');
  await admin.getByRole('link', { name: '目录待审 15', exact: true }).click();
  await admin.locator('.catalog-candidate').first().waitFor();
  await layout(admin);
  await admin.getByRole('link', { name: '下一页' }).click();
  await admin.getByText('2 / 2 页 · 共 15 条').waitFor();
  const first = admin.locator('.catalog-candidate').first();
  const title = await first.locator('h3').innerText();
  await button(first, '审核通过').click();
  await button(admin.getByRole('dialog'), '确认审核通过').click();
  await admin.getByText('2 / 2 页 · 共 14 条').waitFor();
  await guest.reload();
  const toolLink = guest.locator('.ai-card .ai-name');
  await toolLink.waitFor();
  assert.equal(await toolLink.locator('h2').innerText(), title);
  await toolLink.click();
  await guest.locator('.catalog-info').getByText('尚未核对').waitFor();
  assert.equal(await button(guest, '维护资费').count(), 0);
  await admin.goto(guest.url());
  await button(admin, '维护资费').click();
  const modal = admin.getByRole('dialog');
  await input(modal, 'price').fill('按调用量计费');
  await input(modal, 'usageLimits').fill('仅限试用 <img src="/fake">');
  await input(modal, 'pricingUrl').fill('https://ai.example.test/pricing');
  await input(modal, 'verifiedOn').fill('2024-01-01');
  await layout(admin);
  await button(modal, '提交目录审核').click();
  const update = admin.locator('.catalog-candidate').filter({ hasText: '按调用量计费' });
  await update.waitFor();
  await layout(admin);
  await guest.reload();
  await guest.locator('.catalog-info').getByText('尚未核对').waitFor();
  await button(update, '审核通过').click();
  await button(admin.getByRole('dialog'), '确认审核通过').click();
  await update.waitFor({ state: 'detached' });
  await guest.reload();
  const box = guest.locator('.catalog-info');
  await box.getByText('按调用量计费').waitFor();
  await box.getByText('超过 90 天，待复核').waitFor();
  assert.equal(await box.locator('img').count(), 0);
  assert.equal(await box.locator('a').getAttribute('href'), 'https://ai.example.test/pricing');
  await layout(guest);
  await guest.goto('/#ai-tools');
  await guest.locator('.ai-card .catalog-note').getByText(/按调用量计费/).waitFor();
  console.log('通过 #13 #16 发现预审、目录翻页、资费提案、权限隔离、转义和过期提示');
}

async function submit(author) {
  await author.goto('/#publish/tool?tag=AI');
  const form = author.locator('#editor');
  await input(form, 'title').fill('站内提交案例');
  await input(form, 'category').fill('编程');
  await input(form, 'url').fill('https://tool.example.test/');
  await input(form, 'price').fill('付费订阅');
  await input(form, 'usageLimits').fill('每月 100 次');
  await input(form, 'verifiedOn').fill('2024-03-01');
  await form.locator('textarea[name="body"]').fill('通过编辑器维护的说明');
  await layout(author);
  await form.locator('[data-publish-submit]').click();
  await author.locator('.catalog-info').getByText('每月 100 次').waitFor();
  await author.locator('main').getByRole('link', { name: '编辑', exact: true }).click();
  await input(form, 'price').waitFor();
  assert.equal(await input(form, 'price').inputValue(), '付费订阅');
  assert.equal(await input(form, 'verifiedOn').inputValue(), '2024-03-01');
  await input(form, 'url').fill('https://tool.example.test/other');
  await input(form, 'price').fill('按年订阅');
  await form.locator('[data-publish-submit]').click();
  const info = author.locator('.catalog-info');
  await info.getByText('按年订阅').waitFor();
  assert.ok((await info.innerText()).includes('尚未核对'), '更换官网不能沿用旧的核对日期');
  assert.ok(!(await info.innerText()).includes('每月 100 次'), '更换官网不能沿用旧站限制');
  console.log('通过 #13 作者编辑、待审详情、重新编辑回填和换链时清除旧资料');
}

async function run() {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'catalog-browser-'));
  const server = createServer({ dataDir, adminEmail });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launch();
    const admin = await pageFor(browser, origin, 'catalog-editor');
    const guest = await pageFor(browser, origin);
    await manage(dataDir, admin, guest);
    await submit(await pageFor(browser, origin, 'catalog-author'));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(done => server.close(done));
    const file = join(dataDir, 'codeharbor.sqlite');
    rmSync(file, { force: true });
    rmSync(file + '-wal', { force: true });
    rmSync(file + '-shm', { force: true });
    rmdirSync(dataDir);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
