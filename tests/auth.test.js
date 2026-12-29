const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, scryptSync } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, readFileSync, writeFileSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../server');
const { grantAdmin } = require('../scripts/admin');

const account = { username: '新用户', email: 'demo@example.test', password: randomUUID() };

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-auth-'));
  t.after(async () => {
    await t.stopServer?.();
    rmSync(join(dir, 'auth-users.json'), { force: true });
    rmSync(join(dir, 'codeharbor.sqlite-wal'), { force: true });
    rmSync(join(dir, 'codeharbor.sqlite-shm'), { force: true });
    rmSync(join(dir, 'codeharbor.sqlite'), { force: true });
    rmdirSync(dir);
  });
  return dir;
}

async function start(t, options = {}) {
  const dataDir = options.dataDir || directory(t);
  const server = createServer({ ...options, dataDir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function stop() {
    if (!server.listening) return;
    server.close();
    await once(server, 'close');
  }
  t.stopServer = stop;
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, status, body, cookie, headers = {}) {
    const response = await fetch(origin + '/api/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', origin, ...(cookie && { cookie }), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    assert.equal(response.status, status, path);
    const payload = await response.json();
    assert.equal(payload.code, status < 400 ? 0 : status * 100 + 1);
    return { data: payload.data, cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers };
  }
  return { call, stop, origin, dataDir };
}

test('账号唯一、输入边界、会话切换和退出', async t => {
  const { call } = await start(t);
  const original = await call('/auth/register', 201, { ...account, role: 'admin' });
  assert.equal(original.data.user.role, 'user');
  assert.match(original.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.ok(!JSON.stringify(original.data).includes('password'));
  await call('/auth/register', 409, { ...account, username: '不同账号', email: account.email.toUpperCase() });
  await call('/auth/register', 400, { ...account, username: 'x' });
  await call('/auth/login', 401, { identifier: account.email, password: randomUUID() });
  const again = await call('/auth/login', 200, { identifier: account.username, password: account.password }, original.cookie);
  assert.notEqual(again.cookie, original.cookie);
  await call('/auth/me', 401, undefined, original.cookie);
  await call('/auth/me', 200, undefined, again.cookie);
  await call('/auth/logout', 200, {}, again.cookie);
  await call('/auth/me', 401, undefined, again.cookie);
});

test('旧 JSON 一次性导入且保留原文件，重启后账号及会话可用', async t => {
  const dataDir = directory(t);
  const passwordSalt = randomBytes(16).toString('hex');
  const { email, username, password } = account;
  const old = JSON.stringify([{ id: 'u1', email, username, createdAt: new Date().toISOString(),
    passwordSalt, passwordHash: scryptSync(password, passwordSalt, 64).toString('hex') }]);
  const file = join(dataDir, 'auth-users.json');
  writeFileSync(file, old);
  const first = await start(t, { dataDir });
  const { cookie } = await first.call('/auth/login', 200, { identifier: email, password });
  await first.stop();
  assert.equal(readFileSync(file, 'utf8'), old);
  const second = await start(t, { dataDir });
  assert.equal((await second.call('/auth/me', 200, undefined, cookie)).data.user.id, 'u1');
});

test('旧数据异常时回滚，修正后正常建库', async t => {
  const dataDir = directory(t);
  const file = join(dataDir, 'auth-users.json');
  writeFileSync(file, '[{}]');
  assert.throws(() => createServer({ dataDir }), /中止迁移/);
  writeFileSync(file, '[]');
  const { call } = await start(t, { dataDir });
  await call('/auth/register', 201, account);
});

test('重置码过期、单次使用、重发替换和多会话失效', async t => {
  const inbox = [];
  const { call, dataDir } = await start(t, { deliverReset: message => inbox.push(message) });
  const a = await call('/auth/register', 201, account);
  const b = await call('/auth/login', 200, { identifier: account.email, password: account.password });
  const issue = email => call('/auth/forgot-password', 200, { email });
  assert.deepEqual((await issue('other@example.test')).data, (await issue(account.email)).data);
  assert.equal(inbox.length, 1);
  const db = new DatabaseSync(join(dataDir, 'codeharbor.sqlite'));
  db.exec('UPDATE resets SET expires_at=0');
  db.close();
  const password = randomUUID();
  const reset = (i, status) => call('/auth/reset-password', status, { token: inbox[i].token, password });
  await reset(0, 400);
  await issue(account.email);
  await issue(account.email);
  await reset(1, 400);
  await reset(2, 200);
  await reset(2, 400);
  await call('/auth/me', 401, undefined, a.cookie);
  await call('/auth/me', 401, undefined, b.cookie);
  await call('/auth/login', 401, { identifier: account.email, password: account.password });
  await call('/auth/login', 200, { identifier: account.email, password });
});

test('离线提权只对已注册用户生效，提升后重新登录并留痕', async t => {
  const { call, dataDir } = await start(t);
  const a = await call('/auth/register', 201, account);
  assert.throws(() => grantAdmin(dataDir, 'nobody'), /不存在/);
  grantAdmin(dataDir, account.username);
  grantAdmin(dataDir, account.username);
  await call('/auth/me', 401, undefined, a.cookie);
  const b = await call('/auth/login', 200, { identifier: account.email, password: account.password });
  assert.equal(b.data.user.role, 'admin');
  const logs = await call('/admin/logs', 200, undefined, b.cookie);
  assert.deepEqual(logs.data.items.map(x => x.action), ['grant-admin']);
});

test('重复创建按用户和幂等键原子处理，不同内容返回冲突', async t => {
  const { call } = await start(t);
  const { cookie } = await call('/auth/register', 201, account);
  const headers = { 'Idempotency-Key': randomUUID() };
  const create = () => call('/blogs', 201, { title: '草稿' }, cookie, headers);
  const [a, b] = await Promise.all([create(), create()]);
  assert.equal(a.data.id, b.data.id);
  await call('/blogs', 409, { title: '另一个草稿' }, cookie, headers);
  assert.equal((await call('/blogs?mine=1', 200, undefined, cookie)).data.total, 1);
  const other = await call('/auth/register', 201, { ...account, username: '作者二', email: 'b@example.test' });
  const stale = { 'X-CodeHarbor-User': a.data.author.id };
  await call('/blogs', 409, { title: '过期标签页' }, other.cookie, stale);
  await call('/blogs', 401, { title: '过期标签页' }, undefined, stale);
  assert.equal((await call('/blogs?mine=1', 200, undefined, other.cookie)).data.total, 0);
  const c = await call('/blogs', 201, { title: '草稿' }, other.cookie, headers);
  assert.notEqual(c.data.id, a.data.id);
});

test('静态白名单、请求来源、请求体限制和频率控制', async t => {
  const { call, origin } = await start(t);
  for (const file of ['/', '/public/mark.svg', '/vendor/markdown-it.min.js', '/designs/']) {
    assert.equal((await fetch(origin + file, { method: 'HEAD' })).status, 200);
  }
  for (const file of ['/server.js', '/.runtime/codeharbor.sqlite', '/.runtime/last-reset.json', '/src/auth.js']) {
    assert.equal((await fetch(origin + file)).status, 404);
  }
  await call('/auth/register', 403, account, '', { origin: 'https://example.test' });
  await call('/auth/register', 415, account, '', { 'Content-Type': 'text/plain' });
  await call('/auth/register', 400, '{');
  await call('/auth/register', 413, { name: 'x'.repeat(17000) });
  for (let i = 0; i < 12; i++) await call('/auth/login', 400, {});
  const result = await call('/auth/login', 429, {});
  assert.ok(Number(result.headers.get('retry-after')) > 0);
});
