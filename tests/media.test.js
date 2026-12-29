const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const sharp = require('sharp');
const { createServer } = require('../server');

function picture(width = 24, height = 18) {
  return sharp({ create: { width, height, channels: 3, background: '#1267cd' } });
}

async function setup(t, publicOrigin) {
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-media-'));
  const adminEmail = 'moderator@example.test';
  let server;
  let origin;
  async function start() {
    server = createServer({ dataDir, adminEmail, origin: publicOrigin });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  const stop = () => new Promise(resolve => server.close(resolve));
  await start();
  t.after(async () => {
    await stop();
    rmSync(join(dataDir, 'codeharbor.sqlite'));
    rmdirSync(dataDir);
  });

  async function client(name) {
    let session = {};
    async function request(path, method, body, expected, headers = {}) {
      const response = await fetch(origin + path, {
        method, body, headers: { Origin: publicOrigin || origin, ...session, ...headers }, signal: AbortSignal.timeout(10000)
      });
      assert.equal(response.status, expected, `${method} ${path.split('?')[0]} 应返回 ${expected}，实际 ${response.status}`);
      if (response.headers.has('set-cookie')) session.Cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    }
    async function json(path, body, method = 'POST', expected = 200) {
      const response = await request('/api/v1' + path, method, JSON.stringify(body), expected, { 'Content-Type': 'application/json' });
      return (await response.json()).data;
    }
    if (name) {
      const { user } = await json('/auth/register', { username: name, email: name + '@example.test', password: randomUUID() }, 'POST', 201);
      session['X-CodeHarbor-User'] = user.id;
    }
    async function upload(kind, body, status = 201, headers = {}) {
      const response = await request('/api/v1/media?kind=' + kind, 'POST', body, status, { 'Content-Type': 'image/png', ...headers });
      const result = await response.json();
      if (status !== 201) {
        assert.ok(result.code && result.message);
        return result.message;
      }
      const { data } = result;
      assert.equal(data.url, '/api/v1/media/' + data.id + '.webp');
      assert.equal(data.kind, kind);
      return data;
    }
    async function read(url, expected = 200) {
      const response = await request(url, 'GET', undefined, expected);
      assert.match(response.headers.get('cache-control'), /no-store/);
      if (expected === 200) {
        assert.equal(response.headers.get('content-type'), 'image/webp');
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
      }
      return Buffer.from(await response.arrayBuffer());
    }
    return { id: session['X-CodeHarbor-User'], json, upload, read, request };
  }
  return { client, origin: publicOrigin || origin, restart: async () => { await stop(); await start(); } };
}

test('图片上传要求登录、同源和账号一致，按账号独立限流', async t => {
  const { client } = await setup(t);
  const guest = await client();
  const owner = await client('owner');
  const other = await client('other');
  const png = await picture().png().toBuffer();
  await guest.upload('avatar', png, 401);
  await owner.upload('avatar', png, 403, { Origin: 'https://unrelated.example' });
  await owner.upload('avatar', png, 409, { 'X-CodeHarbor-User': other.id });
  for (let i = 0; i < 12; i++) await owner.upload('avatar', png);
  const limited = await owner.request('/api/v1/media?kind=avatar', 'POST', png, 429, { 'Content-Type': 'image/png' });
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  await other.upload('avatar', png);
});

test('拒绝格式伪装、脚本文本、空文件、截断图片、过大文件和超限像素', async t => {
  const { client } = await setup(t);
  const owner = await client('owner');
  const png = await picture().png().toBuffer();
  await owner.upload('other', png, 400);
  await owner.upload('cover', Buffer.alloc(0), 400);
  await owner.upload('body', Buffer.from('<svg></svg>'), 415, { 'Content-Type': 'image/svg+xml' });
  await owner.upload('body', Buffer.from('<script>invalid</script>'), 415);
  await owner.upload('body', Buffer.concat([png, Buffer.from('<script>invalid</script>')]), 415);
  await owner.upload('body', png, 415, { 'Content-Type': 'image/jpeg' });
  await owner.upload('body', png.subarray(0, 30), 415);
  assert.match(await owner.upload('cover', Buffer.alloc(5 * 1024 * 1024 + 1), 413), /5/);
  assert.match(await owner.upload('cover', await picture(4001, 4000).png().toBuffer(), 413), /像素/);
  assert.match(await owner.upload('cover', await picture(8200, 1).png().toBuffer(), 413), /像素/);
  await owner.read('/api/v1/media/%2e%2e%2fserver.js', 404);
});

test('重编码并去除元数据，重复上传去重，账号之间和不同用途保持隔离', async t => {
  const { client, restart } = await setup(t);
  const owner = await client('owner');
  const reader = await client('reader');
  const guest = await client();
  const jpeg = await picture(2400, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const upload = (user, kind) => user.upload(kind, jpeg, 201, { 'Content-Type': 'image/jpeg' });
  const [first, retry] = await Promise.all([upload(owner, 'avatar'), upload(owner, 'avatar')]);
  assert.equal(first.id, retry.id);
  assert.notEqual((await upload(reader, 'avatar')).id, first.id);
  const cover = await upload(owner, 'cover');
  assert.notEqual(cover.id, first.id);
  assert.equal(cover.height, 1600);
  const bytes = await owner.read(first.url);
  assert.equal(bytes.length, first.bytes);
  assert.ok(bytes.length < jpeg.length);
  const output = await sharp(bytes).metadata();
  assert.equal(output.format, 'webp');
  assert.equal(output.width, 256);
  assert.equal(output.height, 512);
  assert.equal(output.exif, undefined);
  assert.equal(output.icc, undefined);
  assert.equal(output.xmp, undefined);
  await guest.read(first.url, 404);
  await reader.json('/users/me', { avatar: first.url }, 'PATCH', 400);
  await owner.json('/users/me', { avatar: cover.url }, 'PATCH', 400);
  await owner.json('/users/me', { avatar: first.url }, 'PATCH');
  await restart();
  assert.deepEqual(await guest.read(first.url), bytes);
  await owner.json('/users/me', { avatar: 'https://example.test/image.jpg' }, 'PATCH');
  await guest.read(first.url, 404);
});

for (const publicOrigin of [undefined, 'https://community.example.test']) {
  test(`${publicOrigin ? '配置域名' : '本机'}同源完整地址按站内图片校验、绑定和公开，不误认外站同路径资源`, async t => {
    const { client, origin } = await setup(t, publicOrigin);
    const owner = await client('owner');
    const other = await client('other');
    const guest = await client();
    const png = await picture().png().toBuffer();
    const avatar = await owner.upload('avatar', png);
    const cover = await owner.upload('cover', png);
    const image = await owner.upload('body', png);
    const full = item => origin + item.url + '?size=large#img';
    const blog = { title: '同源图片', category: '开发', body: `![图示](${full(image)})`, publish: true };
    await other.json('/users/me', { avatar: full(avatar) }, 'PATCH', 400);
    await other.json('/blogs', blog, 'POST', 400);
    await other.json('/blogs', { ...blog, coverUrl: full(cover), body: '正文' }, 'POST', 400);
    await owner.json('/users/me', { avatar: full(image) }, 'PATCH', 400);
    await owner.json('/blogs', { ...blog, body: `![图示](${full(cover)})` }, 'POST', 400);
    const external = 'https://cdn.example.test';
    const foreign = await other.json('/blogs', {
      ...blog, coverUrl: external + cover.url, body: `![外链](${external}${image.url})`
    }, 'POST', 201);
    assert.equal(foreign.coverUrl, external + cover.url);
    await guest.read(cover.url, 404);
    await guest.read(image.url, 404);
    const profile = await owner.json('/users/me', { avatar: full(avatar) }, 'PATCH');
    assert.equal(profile.user.avatar, avatar.url);
    const result = await owner.json('/blogs', { ...blog, coverUrl: full(cover) }, 'POST', 201);
    assert.equal(result.coverUrl, cover.url);
    assert.equal(result.body, blog.body);
    for (const item of [avatar, cover, image]) await guest.read(item.url);
  });
}

test('草稿图片不公开，发布、下架、恢复与停用实时改变可见范围', async t => {
  const { client } = await setup(t);
  const author = await client('author');
  const guest = await client();
  const admin = await client('moderator');
  const reader = await client('reader');
  const cover = await author.upload('cover', await picture(1900, 800).png().toBuffer());
  const inline = await author.upload('body', await picture(2400, 1200).webp().toBuffer(), 201, { 'Content-Type': 'image/webp' });
  assert.equal(inline.width, 1920);
  const input = { title: '图片可见范围', body: `![图示](${inline.url})`, category: '开发', coverUrl: cover.url };
  await reader.json('/blogs', { ...input, coverUrl: '', publish: true }, 'POST', 400);
  await reader.json('/blogs', { ...input, body: '正文', publish: true }, 'POST', 400);
  const draft = await author.json('/blogs', input, 'POST', 201);
  const path = '/blogs/' + draft.id;
  async function visible(viewer, status) {
    await viewer.read(cover.url, status);
    await viewer.read(inline.url, status);
  }
  await visible(author, 200);
  await visible(guest, 404);
  await visible(admin, 404);
  await author.json(path + '/publish', {});
  await visible(guest, 200);
  const pending = await author.json(path, { tags: ['刷单返现'] }, 'PATCH');
  assert.equal(pending.status, 'pending');
  await visible(guest, 404);
  await visible(reader, 404);
  await visible(admin, 200);
  await admin.json('/admin/moderation/' + draft.id + '/approve', { targetType: 'blog', note: '已核实语境' });
  await visible(guest, 200);
  await admin.json('/admin/moderation/' + draft.id + '/hide', { targetType: 'blog' });
  await visible(reader, 404);
  await visible(admin, 200);
  await admin.json('/admin/moderation/' + draft.id + '/restore', { targetType: 'blog' });
  await visible(guest, 200);
  const unused = await author.upload('cover', await picture(25).png().toBuffer());
  const privateCover = await author.upload('cover', await picture(26).png().toBuffer());
  const removedCover = await author.upload('cover', await picture(27).png().toBuffer());
  const avatar = await author.upload('avatar', await picture().png().toBuffer());
  await author.json('/users/me', { avatar: avatar.url }, 'PATCH');
  await author.json('/blogs', { title: '私有草稿', coverUrl: privateCover.url }, 'POST', 201);
  const removed = await author.json('/blogs', { ...input, coverUrl: removedCover.url, publish: true }, 'POST', 201);
  await author.json('/blogs/' + removed.id, {}, 'DELETE');
  await admin.json('/admin/users/' + author.id, { status: 'disabled' }, 'PATCH');
  await visible(guest, 404);
  await visible(reader, 404);
  await visible(author, 404);
  await visible(admin, 200);
  for (const image of [unused, privateCover, removedCover, avatar]) await admin.read(image.url, 404);
  await admin.json('/admin/users/' + author.id, { status: 'active' }, 'PATCH');
  await visible(guest, 200);
});

test('需求换图失败时预算、阶段、关注通知与原图可见性一起回滚', async t => {
  const { client } = await setup(t);
  const author = await client('author');
  const reader = await client('reader');
  const guest = await client();
  const png = await picture().png().toBuffer();
  const original = await author.upload('body', png);
  const foreign = await reader.upload('body', png);
  const body = image => '![演示](' + image.url + ')';
  const item = await author.json('/requirements', {
    title: '改版计划', category: '开发', body: body(original), publish: true, budget: 5000, budgetMax: 9000
  }, 'POST', 201);
  const path = '/requirements/' + item.id;
  await reader.json(path + '/watch', { active: true });
  const changes = { stage: 'discussing', budgetMax: 12000 };
  await author.json(path, { ...changes, body: body(foreign) }, 'PATCH', 400);
  const read = url => reader.json(url, undefined, 'GET');
  const unchanged = (await read('/home')).requirements[0];
  assert.deepEqual([unchanged.stage, unchanged.budgetMax, unchanged.watching], ['open', 9000, true]);
  assert.equal((await read('/notifications')).unread, 0);
  await guest.read(original.url);
  await guest.read(foreign.url, 404);
  await author.json(path, { ...changes, body: '不再需要插图' }, 'PATCH');
  assert.equal((await read('/home')).stats.requirements, 0);
  assert.equal((await read('/notifications')).unread, 1);
  assert.equal((await read('/users/me/watching')).items[0].budgetMax, 12000);
  await guest.read(original.url, 404);
});

test('工具正文图片随审核生效，编辑公开工具后重新转为待审核', async t => {
  const { client } = await setup(t);
  const author = await client('author');
  const guest = await client();
  const admin = await client('moderator');
  const image = await author.upload('body', await picture().png().toBuffer());
  await admin.read(image.url, 404);
  const tool = await author.json('/tools', {
    title: '本地测试工具', url: 'https://example.test/tool', category: '开发',
    body: `![截图](${image.url})`, publish: true
  }, 'POST', 201);
  await guest.read(image.url, 404);
  await admin.read(image.url);
  await admin.json('/admin/moderation/' + tool.id + '/approve', { targetType: 'tool' });
  await guest.read(image.url);
  await author.json('/tools/' + tool.id, { title: '测试工具修订版' }, 'PATCH');
  await guest.read(image.url, 404);
  await admin.read(image.url);
  await admin.json('/admin/moderation/' + tool.id + '/reject', { targetType: 'tool' });
  await guest.read(image.url, 404);
});

test('只有实际渲染的正文图片获得授权，迁移外链与删除不会误公开孤立图片', async t => {
  const { client } = await setup(t);
  const author = await client('author');
  const guest = await client();
  const image = await author.upload('body', await picture().png().toBuffer());
  const title = '正文图片授权';
  const post = body => author.json('/blogs', { title, category: '开发', body, publish: true }, 'POST', 201);
  const body = `![示例](${image.url})`;
  const a = await post('~~~\n' + body + '\n~~~\n\n[链接](' + image.url + ')');
  await guest.read(image.url, 404);
  const b = await post(body);
  const second = await post('![示例][ref]\n\n[ref]: ' + image.url);
  await guest.read(image.url);
  await author.json('/blogs/' + b.id, { body: '![原有外链](https://example.test/diagram.png)' }, 'PATCH');
  await guest.read(image.url);
  await author.json('/blogs/' + second.id, {}, 'DELETE');
  await guest.read(image.url, 404);
  await author.json('/blogs/' + a.id, { body, publish: false }, 'PATCH');
  await guest.read(image.url, 404);
  await author.read(image.url);
});
