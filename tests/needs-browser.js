const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');

const title = '社区服务站改版';
const adminEmail = 'needs-admin@example.test';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name, exact: true });
const field = (page, name) => page.locator('main input[name="' + name + '"]');
const budget = (page, text) => page.locator('main').getByText(text, { exact: true }).waitFor();
const errors = [];

async function api(page, method, path, data, expected = 200) {
  const response = await page.request.fetch('/api/v1' + path, { method, data });
  assert.equal(response.status(), expected, method + ' ' + path);
  return (await response.json()).data;
}

async function visitor(browser, origin, username) {
  const page = await browser.newPage({ baseURL: origin, locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  if (username) {
    await api(page, 'POST', '/auth/register', {
      username, email: username + '@example.test', password: randomUUID()
    }, 201);
  }
  return page;
}

async function layout(page) {
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflowing = await page.locator('html, body, main, .panel, .context-box, .form-grid').evaluateAll(elements =>
      elements.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflowing, [], '页面出现横向溢出 ' + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function publish(page) {
  await page.goto('/#publish/requirement');
  await field(page, 'title').fill(title);
  await field(page, 'category').fill('网站建设');
  await page.locator('#publish-body').fill('请提供三种屏幕尺寸下的布局。');
  await field(page, 'budget').fill('6500');
  await field(page, 'budgetMax').fill('4500');
  await layout(page);
  const submit = page.locator('[data-publish-submit]');
  await submit.click();
  await page.getByText('最低预算不能高于最高预算').waitFor();
  for (const value of ['-1', '0.5', '1000000001']) {
    await field(page, 'budgetMax').fill(value);
    assert.equal(await field(page, 'budgetMax').evaluate(el => el.checkValidity()), false);
  }
  await field(page, 'budgetMax').fill('8500');
  await submit.click();
  await budget(page, '¥ 6,500 – 8,500');
  const path = new URL(page.url()).hash.slice(1);
  assert.match(path, /^requirements\/[\w-]+$/);
  await link(page, '编辑').click();
  assert.equal(await field(page, 'budget').inputValue(), '6500');
  assert.equal(await field(page, 'budgetMax').inputValue(), '8500');
  await field(page, 'budgetMax').fill('');
  await submit.click();
  await budget(page, '¥ 6,500');
  await link(page, '编辑').click();
  assert.equal(await field(page, 'budgetMax').inputValue(), '');
  await field(page, 'budget').fill('0');
  await submit.click();
  await budget(page, '预算面议');
  await link(page, '编辑').click();
  assert.equal(await field(page, 'budget').inputValue(), '0');
  await field(page, 'budget').fill('4000');
  await field(page, 'budgetMax').fill('8500');
  await submit.click();
  await budget(page, '¥ 4,000 – 8,500');
  return '/' + path;
}

async function watch(reader, guest, path) {
  await guest.goto('/#' + path.slice(1));
  await button(guest, '关注需求').click();
  await guest.getByRole('dialog').getByText('登录码境').waitFor();
  await api(guest, 'POST', path + '/watch', { active: true }, 401);
  await reader.goto('/#home');
  await budget(reader, '¥ 4,000 – 8,500');
  await reader.goto('/#requirements?minBudget=8500&maxBudget=8600');
  await budget(reader, '¥ 4,000 – 8,500');
  await link(reader.locator('main'), title).click();
  await layout(reader);
  // Lose the first response after the server has committed. Repeating the same action must remain safe.
  await reader.route('**/api/v1' + path + '/watch', async route => {
    await route.fetch();
    await route.abort('failed');
  }, { times: 1 });
  await button(reader, '关注需求').click();
  await reader.getByText(/请检查网络后重试/).waitFor();
  await button(reader, '关注需求').click();
  await button(reader, '取消关注需求').waitFor();
  await reader.reload();
  await button(reader, '取消关注需求').waitFor();
  await button(reader, '收藏 0').waitFor();
  await button(reader, '关注作者').waitFor();
  await link(reader.locator('#navigation'), '关注的需求').click();
  await link(reader.locator('main'), title).waitFor();
  await layout(reader);
  await reader.reload();
  await button(reader, '取消关注需求').click();
  await reader.getByText('还没有关注的需求').waitFor();
  await link(reader.locator('main'), '浏览需求广场').click();
  await button(reader, '关注需求').click();
  await button(reader, '取消关注需求').waitFor();
  await Promise.all([1, 2].map(() => api(reader, 'POST', path + '/watch', { active: true })));
  assert.equal((await api(reader, 'GET', '/users/me/watching')).total, 1);
}

async function checkStages(owner, reader, admin, path) {
  await Promise.all([1, 2].map(() => api(owner, 'PATCH', path, { stage: 'discussing' })));
  await reader.goto('/#notifications');
  await reader.locator('main').getByText(/沟通中/).click();
  await reader.locator('main .badge.discussing').waitFor();
  await owner.reload();
  await button(owner, '关闭需求').click();
  await button(owner, '确认关闭需求').click();
  await owner.locator('main .badge.closed').waitFor();
  await Promise.all([1, 2].map(() => api(owner, 'POST', path + '/close', {})));
  const notices = await api(reader, 'GET', '/notifications');
  assert.equal(notices.total, 2);
  assert.equal(notices.unread, 1);
  assert.match(notices.items[0].message, /已关闭/);
  const moderate = '/admin/moderation/' + path.split('/').at(-1);
  await api(admin, 'POST', moderate + '/hide', { targetType: 'requirement', note: '状态通知可见性校验' });
  await reader.reload();
  await reader.locator('main').getByText('页面未找到').waitFor();
  assert.equal((await api(reader, 'GET', '/notifications')).unread, 0);
  await reader.goto('/#me?tab=watching');
  await reader.getByText('还没有关注的需求').waitFor();
  await api(admin, 'POST', moderate + '/restore', { targetType: 'requirement' });
  await reader.reload();
  await reader.locator('main .badge.closed').waitFor();
}

async function checkPagination(owner, reader) {
  for (let index = 1; index <= 10; index++) {
    const item = await api(owner, 'POST', '/requirements', {
      title: '协作项目 ' + index, category: '网站建设', body: '适配手机页面', publish: true
    }, 201);
    await api(reader, 'POST', '/requirements/' + item.id + '/watch', { active: true });
  }
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.locator('#profile-button').click();
  const main = reader.locator('main');
  await link(main, '关注的需求').click();
  await link(main, '下一页').click();
  await main.getByText('2 / 2 页 · 共 11 条').waitFor();
  await reader.reload();
  await link(main, title).waitFor();
  await button(main, '取消关注需求').click();
  await link(main, '协作项目 10').waitFor();
  assert.equal(await main.locator('.requirement-card').count(), 10);
  assert.equal(await link(main, title).count(), 0);
  assert.equal((await api(reader, 'GET', '/users/me/watching')).total, 10);
}

async function run() {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'needs-test-'));
  const server = createServer({ dataDir, adminEmail });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launch();
    const owner = await visitor(browser, origin, 'needs-owner');
    const reader = await visitor(browser, origin, 'needs-reader');
    const guest = await visitor(browser, origin);
    const admin = await visitor(browser, origin, 'needs-admin');
    const path = await publish(owner);
    console.log('通过 #5 预算校验、区间回填、单价、面议和编辑');
    await watch(reader, guest, path);
    console.log('通过 #5 #6 边界筛选、登录要求、网络重试、关注和取消、个人列表刷新');
    await checkStages(owner, reader, admin, path);
    await checkPagination(owner, reader);
    assert.deepEqual(errors, []);
    console.log('通过 #6 并发更新、重复关闭、通知跳转、下架恢复与窄屏分页取消');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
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
