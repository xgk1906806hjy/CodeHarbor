const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');

const adminEmail = 'profile-editor@example.test';
const output = join(__dirname, '..', 'output', 'playwright');

async function submit(page, path, data, status = 200) {
  const result = await page.request.post('/api/v1' + path, { data });
  assert.equal(result.status(), status, path);
  return (await result.json()).data;
}

async function register(page, username) {
  return (await submit(page, '/auth/register', {
    username, email: username + '@example.test', password: randomUUID()
  }, 201)).user;
}

async function layout(page) {
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.locator('html, main, .profile, .contribution, .tabs').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], width + ' 像素时贡献展示不应横向滚动');
    if (width === 1440 || width === 390) {
      await page.screenshot({ path: join(output, 'contribution-' + width + '.png') });
    }
  }
}

async function check(page) {
  const author = await register(page, 'HarborWriter');
  const panel = page.getByRole('region', { name: '贡献统计' });
  await page.goto('/#me');
  await panel.getByText('暂无勋章').waitFor();
  await panel.getByText('0 积分', { exact: true }).waitFor();
  const content = { title: '文章示例', category: '随笔', body: '实践记录', publish: true };
  const article = await submit(page, '/blogs', content, 201);
  await submit(page, '/requirements', { ...content, title: '需求示例' }, 201);
  const tool = await submit(page, '/tools', { ...content, title: '工具示例', url: 'https://example.test/tool' }, 201);
  await submit(page, '/interactions/likes', { targetType: 'blog', targetId: article.id, active: true });
  await page.reload();
  await panel.getByText('15 积分', { exact: true }).waitFor();
  await panel.getByText('首发', { exact: true }).waitFor();
  await page.locator('main').getByRole('link', { name: '公开主页' }).click();
  await page.waitForURL('**/#user/' + author.id);
  await page.locator('main').getByRole('link', { name: '管理我的内容' }).waitFor();
  assert.equal(await page.getByText(author.email, { exact: true }).count(), 0);
  await page.context().clearCookies();
  await register(page, 'profile-editor');
  const action = task => submit(page, '/admin/moderation/' + tool.id + '/' + task, { targetType: 'tool' });
  await action('approve');
  await submit(page, '/interactions/favorites', { targetType: 'blog', targetId: article.id, active: true });
  await page.reload();
  await panel.getByText('26 积分', { exact: true }).waitFor();
  await panel.getByText('等级 2', { exact: true }).waitFor();
  await panel.getByText('三类作品齐全', { exact: true }).waitFor();
  await panel.locator('summary').click();
  await panel.getByText(/博客 10 分，工具 10 分，需求 5 分，获赞 0 分，获收藏 1 分/).waitFor();
  await panel.getByText(/0、10、50、100 分/).waitFor();
  await panel.getByText(/十次认可需累计/).waitFor();
  await layout(page);
  await action('hide');
  await page.context().clearCookies();
  await page.reload();
  await panel.getByText('16 积分', { exact: true }).waitFor();
  assert.equal(await panel.locator('.medal').count(), 1);
  assert.equal(await page.getByText(author.email, { exact: true }).count(), 0);
  assert.equal(await page.getByText('工具示例', { exact: true }).count(), 0);
}

async function run() {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(output, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'contribution-browser-'));
  const server = createServer({ dataDir, adminEmail });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    browser = await launch();
    const page = await browser.newPage({
      baseURL: 'http://127.0.0.1:' + server.address().port, locale: 'zh-CN', reducedMotion: 'reduce'
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await check(page);
    assert.deepEqual(errors, []);
    console.log('通过 #11 本人、公开主页、积分来源、等级与勋章条件、审核后重算及窄屏展示');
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
