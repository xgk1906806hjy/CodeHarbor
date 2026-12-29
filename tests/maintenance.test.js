const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { openDatabase } = require('../src/database');
const { handleCommunity } = require('../src/community');
const { options } = require('../scripts/rsi');
const { maintainCatalog } = require('../scripts/lib/catalog');
const { endpoint, fetchApproved, inspectLink } = require('../scripts/lib/catalog-http');

const example = {
  title: '目录测试工具', summary: '支持编写示例', category: '编程', url: 'https://ai.example.com/',
  price: '按量付费', usageLimits: '限个人使用', pricingUrl: 'https://ai.example.com/pricing', verifiedOn: '2025-06-01'
};
const apply = { apply: true, operator: 'Editor' };
const resolve = async () => [{ address: '93.184.216.34' }];

function site(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-directory-'));
  const db = openDatabase(dir);
  const admin = { id: 'admin', role: 'admin', username: 'Editor' };
  db.exec(`INSERT INTO users(id,username,email,role,created_at) VALUES
    ('admin','Editor','mod@example.test','admin','2025-01-01'),
    ('reader','Reader','reader@example.test','user','2025-01-01')`);
  const file = join(dir, 'feed.json');
  const scope = join(dir, 'allowed.json');
  const feed = (rows) => writeFileSync(file, JSON.stringify(rows));
  const allow = urls => writeFileSync(scope, JSON.stringify(urls));
  feed([example]);
  allow([example.url]);
  t.after(() => {
    db.close();
    unlinkSync(file);
    unlinkSync(scope);
    unlinkSync(join(dir, 'codeharbor.sqlite'));
    rmdirSync(dir);
  });
  const run = (opts, transport, check) => maintainCatalog({ 'data-dir': dir, source: file, ...opts }, check, transport);
  const act = (method, path, body) => handleCommunity({ db, method, path, user: admin, body });
  const list = () => act('GET', '/admin/ai-candidates').items;
  const review = (row, action = 'approve') => act('POST', '/admin/moderation/' + row.id + '/' + action, { targetType: 'aiCandidate' });
  return { db, run, act, list, review, feed, allow, scope };
}

test('RSI 维护选项独立、必须定向、默认预览，拒绝混用推送和写入参数', () => {
  const args = ['maintain-ai', '--data-dir', 'sample', '--source', 'builtin'];
  assert.equal(options(args).command, 'maintain-ai');
  assert.ok(!options(args).apply);
  assert.equal(options([...args, '--apply', '--operator', 'Editor']).apply, true);
  for (const extra of [['--apply'], ['--operator', 'a'], ['--push'], ['--github', 'a/b'], ['--cycles', '2']]) {
    assert.throws(() => options([...args, ...extra]));
  }
  assert.throws(() => options(['maintain-ai', '--check-links']));
  assert.throws(() => options(['run', '--apply']));
});

test('内置和外部目录可复跑，预览无写入，审批后才公开并保留管理记录', async t => {
  const { run, feed, act, review, list } = site(t);
  feed([example, example, Object.fromEntries(Object.entries(example).reverse())]);
  assert.equal((await run({ source: 'builtin' })).changes.length, 15);
  const preview = await run();
  assert.deepEqual(preview.changes, [{ url: example.url, status: 'new' }]);
  assert.equal(preview.mode, 'preview');
  await assert.rejects(run({ apply: true, operator: 'Reader' }), /管理员/);
  assert.deepEqual(list(), []);
  assert.equal((await run(apply)).changes[0].status, 'new');
  assert.equal((await run(apply)).changes[0].status, 'duplicate');
  assert.equal(list().length, 1);
  assert.equal(act('GET', '/tools').total, 0);
  const id = review(list()[0]).contentId;
  const item = act('GET', '/tools/' + id);
  assert.deepEqual(item.tags, ['AI']);
  assert.equal(item.price, example.price);
  assert.equal(item.author.username, 'Editor');
  assert.equal((await run(apply)).changes[0].status, 'unchanged');
  feed([{ url: example.url, price: '新收费方式', verifiedOn: '2025-07-01' }]);
  assert.equal((await run(apply)).changes[0].status, 'update');
  assert.equal(act('GET', '/tools/' + id).price, example.price);
  const update = list()[0];
  assert.equal(update.current.usageLimits, example.usageLimits);
  review(update, 'reject');
  assert.equal((await run(apply)).changes[0].status, 'duplicate');
  assert.equal(act('GET', '/tools/' + id).price, example.price);
  assert.equal(act('GET', '/admin/logs').total, 2);
});

test('导入按批原子处理，冲突、暂停、人工修改、重复 URL 及已删除工具不被覆盖', async t => {
  const { run, feed, list, review, act } = site(t);
  feed([example, { ...example, url: 'https://bad.example.com/', verifiedOn: '2099-01-01' }]);
  await assert.rejects(run(apply), /核对日期/);
  assert.equal(list().length, 0);
  feed([example, { ...example, price: '另一份' }]);
  await assert.rejects(run(apply), /多份/);
  feed([{ ...example, body: '不允许来源提交正文' }]);
  await assert.rejects(run(apply), /未支持/);
  feed([example]);
  await assert.rejects(run(apply, undefined, () => { throw new Error('已暂停'); }), /暂停/);
  assert.equal(list().length, 0);
  await run(apply);
  const id = review(list()[0]).contentId;
  feed([{ ...example, verifiedOn: '2025-05-01', price: '过期资料' }]);
  assert.equal((await run(apply)).changes[0].status, 'conflict');
  feed([{ ...example, price: '来源更新' }]);
  await run(apply);
  const pending = list()[0];
  act('PATCH', '/tools/' + id, { price: '人工修订' });
  act('POST', '/admin/moderation/' + id + '/approve', { targetType: 'tool' });
  assert.equal(list()[0].stale, true);
  assert.throws(() => review(pending), e => e.status === 409);
  review(pending, 'reject');
  assert.equal(act('GET', '/tools/' + id).price, '人工修订');
  assert.equal((await run(apply)).changes[0].status, 'duplicate');
  act('DELETE', '/tools/' + id);
  assert.equal((await run(apply)).changes[0].status, 'conflict');
  assert.equal(list().length, 2);
});

test('远程来源和巡检分离，只有明确授权的地址可访问，超时和失效不自动下架', async t => {
  const { run, list, review, scope, allow, act } = site(t);
  const source = 'https://feed.example.com/catalog.json';
  const transport = { resolve, send: async (url, method, ip) => {
    assert.equal(ip, '93.184.216.34');
    if (method === 'GET') {
      assert.equal(url, source);
      return JSON.stringify([example]);
    }
    assert.equal(url, example.url);
    return 410;
  } };
  await assert.rejects(run({ source }, transport), /授权/);
  allow([source]);
  await run({ source, 'allow-urls': scope, ...apply }, transport);
  const id = review(list()[0]).contentId;
  const inspect = { source: undefined, 'check-links': true, 'allow-urls': scope };
  assert.equal((await run(inspect, transport)).checks.length, 0);
  allow([example.url]);
  const item = () => act('GET', '/tools/' + id);
  assert.equal((await run(inspect, transport)).checks[0].status, 'missing');
  assert.equal(item().linkCheck, null);
  await run({ ...inspect, ...apply }, transport);
  assert.equal(item().linkCheck.status, 'missing');
  assert.ok(Date.parse(item().linkCheck.checkedAt));
  await run({ ...inspect, ...apply }, { resolve, timeout: 10, send: () => new Promise(() => {}) });
  assert.equal(item().linkCheck.status, 'timeout');
  await run({ ...inspect, ...apply }, { resolve, send: async () => 200 });
  assert.equal(item().linkCheck.status, 'available');
  act('PATCH', '/tools/' + id, { url: 'https://new.example.com/' });
  assert.equal(item().linkCheck, null);
});

test('链接检查约束精确路径、只使用固定解析地址，拒绝私网和重定向，不携带凭据', async () => {
  const url = example.url;
  const allowed = new Set([url]);
  for (const invalid of ['file:///tmp/test', 'http://example.com', 'https://127.0.0.1', 'https://[::1]/',
    'https://user@example.com/', 'https://example.com:8443', 'https://example.com/?key=1', 'https://example.com/#test']) {
    assert.throws(() => endpoint(invalid));
  }
  let calls = 0;
  const send = async () => { calls++; return 302; };
  await assert.rejects(fetchApproved(url + 'other', 'HEAD', allowed, { resolve, send }), /授权/);
  for (const address of ['192.168.0.2', '169.254.0.1', '127.0.0.1', '10.0.0.2', '::1']) {
    await assert.rejects(fetchApproved(url, 'HEAD', allowed, {
      resolve: async () => [...await resolve(), { address }], send
    }), /非公开/);
  }
  assert.equal(calls, 0);
  assert.equal(await inspectLink(url, allowed, { resolve, send }), 'redirect');
  assert.equal(calls, 1);
  assert.equal(await inspectLink(url, allowed, { resolve, send: async () => 403 }), 'restricted');
  assert.equal(await inspectLink(url, allowed, { resolve, send: async () => 503 }), 'error');
});
