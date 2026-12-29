const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');

const errors = [];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const link = (scope, name) => scope.getByRole('link', { name, exact: true });
const answer = { rating: 4, body: '图表可以直接导出。' };
const endpoint = path => '/api/v1' + path;

async function api(page, method, path, data, status = 200) {
  const result = await page.request.fetch(endpoint(path), { method, data });
  assert.equal(result.status(), status, method + ' ' + path);
  return (await result.json()).data;
}

async function visitor(browser, origin, username) {
  const page = await browser.newPage({ baseURL: origin, locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  if (username) await api(page, 'POST', '/auth/register', {
    username, email: username + '@example.test', password: randomUUID()
  }, 201);
  return page;
}

async function layout(page) {
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const issues = await page.locator('html, body, main, .panel, .rating-options, .tool-card, .ai-card')
      .evaluateAll(nodes => nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(issues, [], width + ' 像素视口横向溢出');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function publish(owner, admin, index) {
  const item = await api(owner, 'POST', '/tools', {
    title: '图表工具 ' + index, category: '图表设计', tags: index ? ['AI'] : [],
    body: '导出图片', url: 'https://example.test/chart/' + index, publish: true
  }, 201);
  await api(admin, 'POST', '/admin/moderation/' + item.id + '/approve', { targetType: 'tool' });
  return item.id;
}

async function edit(owner, reader, guest, id) {
  const route = '/#toolbox/' + id;
  const path = '/tools/' + id + '/reviews';
  await guest.goto('/#toolbox');
  await link(guest, '评分榜').click();
  await guest.getByText('暂无上榜工具').waitFor();
  await guest.goto(route);
  await button(guest, '登录后评价').click();
  await guest.getByRole('dialog').getByText('登录码境').waitFor();
  await api(guest, 'POST', path, answer, 401);
  await api(owner, 'POST', path, answer, 403);
  await owner.goto(route);
  await owner.locator('#reviews').getByText(/不能评价自己/).waitFor();
  await reader.goto(route);
  const area = reader.locator('#reviews');
  const body = area.getByRole('textbox', { name: '使用评价' });
  await area.getByRole('radio', { name: '4 分', exact: true }).check();
  await body.fill(answer.body);
  await layout(reader);
  // Lose the response after commit and retry the same submission.
  await reader.route('**' + endpoint(path), async route => {
    await route.fetch();
    await route.abort('failed');
  }, { times: 1 });
  await button(area, '提交评价').click();
  await area.getByText(/请检查网络后重试/).waitFor();
  assert.equal(await body.inputValue(), answer.body);
  await button(area, '提交评价').click();
  await area.locator('article').getByText(answer.body).waitFor();
  assert.equal((await api(guest, 'GET', path)).total, 1);
  await reader.reload();
  await area.getByText('修改评价', { exact: true }).click();
  await area.getByRole('radio', { name: '5 分', exact: true }).check();
  const literal = '改进了导出功能 <img src=x>';
  await body.fill(literal);
  await button(area, '保存评价').click();
  await area.locator('article').getByText(literal).waitFor();
  assert.equal(await area.locator('article .user-text img').count(), 0);
  assert.equal((await api(guest, 'GET', '/tools/' + id)).stats.rating, 5);
  return path;
}

async function moderation(owner, admin, reader, path) {
  await owner.reload();
  await button(owner.locator('#reviews'), '举报').click();
  await owner.locator('dialog textarea').fill('请管理员核实');
  await button(owner, '提交举报').click();
  await owner.getByText(/举报已提交/).waitFor();
  await admin.goto('/#admin?tab=reports');
  const main = admin.locator('main');
  await main.getByText(/举报工具评价/).waitFor();
  await button(main, '下架').click();
  await admin.locator('dialog textarea').fill('复核评价用语');
  await button(admin, '确认下架').click();
  await button(main, '下架').waitFor({ state: 'detached' });
  await reader.reload();
  await reader.locator('#reviews').getByText(/评价已下架/).waitFor();
  assert.equal((await api(owner, 'GET', path)).total, 0);
  await link(main, '工具评价').click();
  await button(main, '恢复').click();
  await button(admin, '确认恢复').click();
  await main.locator('.row .published').waitFor();
  await reader.reload();
  await button(reader, '撤回评价').click();
  await button(reader, '确认撤回评价').click();
  await button(reader, '提交评价').waitFor();
  assert.equal((await api(owner, 'GET', path)).total, 0);
}

async function rankings(owner, admin, reader, guest, path) {
  const statuses = await Promise.all([1, 2].map(async () =>
    (await reader.request.post(endpoint(path), { data: answer })).status()));
  assert.deepEqual(statuses.sort(), [201, 409]);
  for (let index = 1; index <= 16; index++) {
    const id = await publish(owner, admin, index);
    await api(reader, 'POST', '/tools/' + id + '/reviews', answer, 201);
  }
  for (const [route, tag, pageSize] of [['toolbox', '', 10], ['ai-tools', '&tag=AI', 15]]) {
    const expected = await api(guest, 'GET', '/tools?sort=rating&pageSize=100' + tag);
    await guest.goto('/#' + route);
    await link(guest, '评分榜').click();
    const ranks = guest.locator('[data-rating-rank]');
    const ranked = () => ranks.evaluateAll(nodes => nodes.map(node => [node.dataset.ratingRank, node.textContent]));
    await ranks.nth(pageSize - 1).waitFor();
    await layout(guest);
    const first = await ranked();
    await link(guest, '下一页').click();
    await guest.locator('main .pagination').getByText(/2 \/ 2 页/).waitFor();
    await guest.reload();
    await ranks.first().waitFor();
    assert.deepEqual(first.concat(await ranked()), expected.items.map((item, index) => [item.id, `第 ${index + 1} 名`]));
    assert.equal(expected.total, tag ? 16 : 17);
  }
}

async function run() {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'rating-test-'));
  const server = createServer({ dataDir, adminEmail: 'rating-admin@example.test' });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launch();
    const owner = await visitor(browser, origin, 'rating-owner');
    const reader = await visitor(browser, origin, 'rating-reader');
    const admin = await visitor(browser, origin, 'rating-admin');
    const guest = await visitor(browser, origin);
    const path = await edit(owner, reader, guest, await publish(owner, admin, 0));
    console.log('通过 游客与作者权限、失败重试、评价编辑和文本转义');
    await moderation(owner, admin, reader, path);
    console.log('通过 举报、下架、恢复与撤回');
    await rankings(owner, admin, reader, guest, path);
    assert.deepEqual(errors, []);
    console.log('通过 并发重复提交、工具箱和 AI 排行榜分页、刷新及 320–1440 像素布局');
  } finally {
    await browser?.close();
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await stopped;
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
