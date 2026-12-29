const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');

const mine = '/users/me/insights';
const platform = '/admin/insights';
const screen = join(__dirname, '..', 'output', 'playwright');
const errors = [];
const password = randomUUID();
const link = (page, name) => page.locator('main').getByRole('link', { name, exact: true });
const text = (page, value) => page.locator('main').getByText(value, { exact: typeof value === 'string' }).first().waitFor();
const day = ago => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);

async function api(page, path, data, status = 200) {
  // APIRequestContext checks the expected 401/403 itself. The page handler below sees only UI requests.
  const response = await page.request.fetch('/api/v1' + path, { method: data ? 'POST' : 'GET', data });
  assert.equal(response.status(), status, path);
  return (await response.json()).data;
}

async function visitor(browser, origin) {
  const page = await browser.newPage({ baseURL: origin, locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('response', res => {
    const expectedFailure = res.status() === 503 && new URL(res.url()).pathname === '/api/v1' + mine;
    if (res.status() >= 400 && !(res.status() === 401 && res.url().endsWith('/auth/me')) && !expectedFailure) {
      errors.push(res.status() + ' ' + new URL(res.url()).pathname);
    }
  });
  return page;
}

// Reuse a single page but keep synthetic sessions separate.
async function account(page, username, register = false) {
  await page.context().clearCookies();
  if (register) return (await api(page, '/auth/register', { username, email: username + '@example.test', password }, 201)).user;
  return (await api(page, '/auth/login', { identifier: username, password })).user;
}

async function layout(page, name) {
  await page.mouse.move(1, 1);
  for (const width of [1440, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.locator('html,body,main,.panel,.insight-rank li,.panel-head,.insight-plot').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], name + ' 在 ' + width + ' 像素时横向溢出');
    const controls = page.locator('main .tabs .selected, .insight-period a, main select, .insight-cards a, .insight-breakdown a, .insight-rank li:first-child a');
    const blocked = await controls.evaluateAll(elements => {
      const hidden = elements.filter(el => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const box = el.getBoundingClientRect();
        return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      window.scrollTo(0, 0);
      return hidden.map(el => el.getAttribute('aria-label') || el.textContent.trim());
    });
    assert.deepEqual(blocked, [], name + ' 在 ' + width + ' 像素时控件被遮挡');
    if ([1440, 768, 390].includes(width)) {
      await page.screenshot({ path: join(screen, name + '-' + width + '.png'), fullPage: width > 820 });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function access(page, db) {
  await api(page, mine, null, 401);
  await api(page, platform, null, 401);
  await page.goto('/#me?tab=insights');
  await page.getByRole('dialog').getByText('登录码境').waitFor();
  const user = await account(page, 'author', true);
  await page.goto('/#me');
  await link(page, '博主数据').click();
  await text(page, '还没有公开博客');
  await account(page, 'reader', true);
  await api(page, platform, null, 403);
  await api(page, mine + '?authorId=' + user.id, null, 403);
  assert.deepEqual(errors, [], '接口权限断言独立于页面错误监听');
  for (const hash of ['admin?tab=insights', 'me?tab=insights&userId=' + user.id, 'user/' + user.id + '?tab=insights']) {
    await page.goto('/#' + hash);
    await text(page, '无权访问');
  }
  await account(page, 'admin', true);
  db.prepare('UPDATE users SET created_at=?').run(day(60) + 'T00:00:00.000Z');
  await page.goto('/#admin');
  await link(page, '运营看板').click();
  await text(page, /这段时间没有运营记录/);
}

async function samples(db, page) {
  await account(page, 'author');
  const post = { category: '工程', body: '本机合成数据', publish: true };
  const hot = await api(page, '/blogs', { ...post, title: '读者关注的文章' }, 201);
  await page.goto('/#me?tab=insights');
  await text(page, /暂无已记录的阅读和互动/);
  await text(page, /流量历史不足/);
  const earlier = await api(page, '/blogs', { ...post, title: '上一周的文章 <测试标签>' }, 201);
  for (let i = 1; i <= 9; i++) await api(page, '/blogs', { ...post, title: '工程实践 ' + i }, 201);
  await api(page, '/tools', { ...post, title: '测试工具', url: 'https://example.test/tool' }, 201);
  await account(page, 'reader');
  for (let i = 0; i < 4; i++) await api(page, '/blogs/' + earlier.id);
  // Move only synthetic records to older UTC days, keeping lifetime counts intact.
  db.prepare('UPDATE insight_tracking SET started_at=?').run(day(12) + 'T00:00:00.000Z');
  db.prepare('UPDATE content_daily_views SET day=?').run(day(8));
  db.prepare("UPDATE users SET created_at=? WHERE username='reader'").run(day(9) + 'T12:00:00.000Z');
  await api(page, '/blogs/' + hot.id);
  const target = { targetType: 'blog', targetId: hot.id };
  await api(page, '/interactions/likes', { ...target, active: true });
  await api(page, '/comments', { ...target, body: '期待后续更新' }, 201);
  await api(page, '/reports', { ...target, reason: '测试待办' }, 201);
}

async function authorChecks(page) {
  await account(page, 'author');
  await page.route('**/api/v1/users/me/insights?*', route => route.fulfill({
    status: 503, json: { code: 50301, message: '模拟暂时不可用' }
  }), { times: 1 });
  await page.reload();
  await text(page, '加载失败');
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await text(page, '本期合计 1');
  const top = page.locator('.insight-rank a').first();
  assert.equal(await top.innerText(), '读者关注的文章');
  await link(page, '近 30 天').click();
  await text(page, '本期合计 5');
  assert.equal(await top.innerText(), '上一周的文章 <测试标签>');
  assert.equal(await page.locator('.insight-bars li').count(), 30);
  assert.equal(await page.locator('.insight-bars .missing').count(), 17);
  await page.locator('.insight-body summary').click();
  await text(page, '未采集');
  await page.locator('.insight-body summary').click();
  await layout(page, 'insights-author');
  await page.getByLabel('排名指标').selectOption('interactions');
  await page.locator('.insight-rank a').first().filter({ hasText: '读者关注的文章' }).waitFor();
  await link(page, '下一页').click();
  await text(page, '2 / 2 页 · 共 11 条');
  await page.reload();
  await text(page, '2 / 2 页 · 共 11 条');
  await link(page, '近 7 天').click();
  await text(page, '1 / 2 页 · 共 11 条');
  assert.equal(await page.getByLabel('排名指标').inputValue(), 'interactions');
  await page.getByLabel('趋势指标').selectOption('comments');
  await text(page, /评论趋势/);
  await top.click();
  await page.locator('.reading').waitFor();
  await page.goBack();
  await text(page, /评论趋势/);
}

async function adminChecks(page) {
  await account(page, 'admin');
  await page.goto('/#admin?tab=insights');
  await text(page, '待审核 1');
  await text(page, '待处理举报 1');
  await text(page, '本期合计 0');
  await link(page, '近 30 天').click();
  await text(page, '本期合计 1');
  await page.getByLabel('趋势指标').selectOption('views');
  await text(page, '本期合计 5');
  await layout(page, 'insights-admin');
  await link(page, '待处理举报 1').click();
  await text(page, /测试待办/);
  await link(page, '运营看板').click();
  await text(page, '运营数据看板');
  await page.context().clearCookies();
  await page.reload();
  await page.getByRole('dialog').getByText('登录码境').waitFor();
  assert.equal(await page.locator('.insight-cards').count(), 0);
}

async function run() {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(screen, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'insights-test-'));
  const file = join(dataDir, 'codeharbor.sqlite');
  const server = createServer({ dataDir, seed: false, adminEmail: 'admin@example.test', deliverReset: () => assert.fail() });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launch();
    const page = await visitor(browser, origin);
    const db = new DatabaseSync(file);
    try {
      await access(page, db);
      console.log('通过游客、普通用户、作者和管理员权限与空态');
      await samples(db, page);
    } finally {
      db.close();
    }
    await authorChecks(page);
    console.log('通过博主周期、文章排名、分页、返回与故障重试');
    await adminChecks(page);
    assert.deepEqual(errors, []);
    console.log('通过 #14 #15 权限、空态、重试、排名、周期、待办、失效会话与 320–1440 像素布局', browser.version());
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(file + '-wal', { force: true });
    rmSync(file + '-shm', { force: true });
    rmSync(file, { force: true });
    rmdirSync(dataDir);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
