const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('../server');

const blog = {
  title: '从零搭建组件库', category: '工程实践', tags: ['Vue', '组件'],
  summary: '组件开发经验', body: '## 构建\n\n运行 `build`，再验证产物。'
};
const tool = {
  title: '开源组件检查器', category: '命令行', tags: ['Vue', '检查'],
  body: '分析组件导入关系', platform: 'Linux', language: 'TypeScript',
  url: 'https://example.org/check', sourceUrl: 'https://example.org/source'
};
const requirement = {
  title: '开发社团网站', category: '网站建设', tags: ['Vue', 'Node.js'],
  body: '需要作品展示与报名页面', budget: 6000, deadline: '2099-06-30'
};

function client(origin) {
  let cookie;
  async function request(method, path, data, expected = [200, 201]) {
    const headers = { Origin: origin };
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(`${origin}/api/v1${path}`, {
      method, headers, body: JSON.stringify(data), signal: AbortSignal.timeout(10000)
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    const label = `${method} ${path} → ${response.status}`;
    assert.match(response.headers.get('content-type') || '', /^application\/json/, label);
    const result = await response.json();
    assert.ok([].concat(expected).includes(response.status), `${label}，预期 ${expected}，${result.message}`);
    if (!response.ok) {
      assert.ok(result.code && result.message, label);
      return;
    }
    assert.equal(result.code, 0, label);
    return result.data;
  }
  return {
    get: (path, expected = 200) => request('GET', path, undefined, expected),
    post: (path, body = {}, expected) => request('POST', path, body, expected),
    patch: (path, body, expected) => request('PATCH', path, body, expected),
    delete: (path, expected) => request('DELETE', path, undefined, expected)
  };
}

async function fixture(t, roles = [], { seed = false, blogReviewTerms } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-acceptance-'));
  const adminEmail = 'moderator@example.test';
  let server;
  async function start() {
    server = createServer({ dataDir, seed, adminEmail, blogReviewTerms });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (!server?.listening) return;
    await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    const db = join(dataDir, 'codeharbor.sqlite');
    rmSync(db, { force: true });
    rmSync(db + '-wal', { force: true });
    rmSync(db + '-shm', { force: true });
    rmdirSync(dataDir);
  });
  const origin = await start();
  const actors = {
    guest: client(origin),
    async restart() {
      await stop();
      return client(await start());
    }
  };
  for (const username of roles) {
    const actor = client(origin);
    const email = username + '@example.test';
    actor.credentials = { identifier: email, password: randomUUID() };
    const { user } = await actor.post('/auth/register', { username, email, password: actor.credentials.password });
    assert.equal(user.role, email === adminEmail ? 'admin' : 'user');
    actor.id = user.id;
    actors[username] = actor;
  }
  return actors;
}

function ids(page) {
  assert.ok(Array.isArray(page.items));
  assert.ok(Number.isInteger(page.total) && page.total >= page.items.length);
  assert.ok(Number.isInteger(page.page) && page.page >= 1);
  assert.ok(page.pageSize >= 1 && page.pageSize <= 100 && page.items.length <= page.pageSize);
  return page.items.map(item => item.id);
}

function publicUser(user, id) {
  assert.equal(user.id, id);
  for (const field of ['email', 'password', 'passwordHash', 'passwordSalt', 'password_hash', 'password_salt']) {
    assert.ok(!(field in user), `公开资料包含私有字段 ${field}`);
  }
}

test('游客可读空列表，写操作、私有列表和后台需要登录', async t => {
  const { guest } = await fixture(t);
  const home = await guest.get('/home');
  for (const resource of ['blogs', 'tools', 'requirements']) {
    assert.deepEqual(home[resource], []);
    const list = await guest.get('/' + resource);
    assert.deepEqual(ids(list), []);
    assert.equal(list.pageSize, 20);
    await guest.post('/' + resource, blog, 401);
  }
  const target = { targetType: 'blog', targetId: 'absent' };
  await guest.post('/interactions/likes', { ...target, active: true }, 401);
  await guest.post('/comments', { ...target, body: '评论内容' }, 401);
  await guest.post('/reports', { ...target, reason: '内容失效' }, 401);
  for (const path of ['/blogs?mine=1', '/users/me/favorites', '/users/me/responses',
    '/users/me/following', '/notifications', '/admin/logs']) {
    await guest.get(path, 401);
  }
});

test('自定义博客规则按字面匹配，提交、审核、重启与公开推荐的权限保持一致', async t => {
  const { guest, author, moderator, restart } = await fixture(t, ['author', 'moderator'], {
    blogReviewTerms: '示例促销，A.*b\n广告样本'
  });
  const clean = await author.post('/blogs', { ...blog, body: 'a普通文字b', publish: true });
  assert.equal(clean.status, 'published');
  const pending = await author.post('/blogs', { ...blog, tags: ['Ａ.＊ Ｂ'], publish: true });
  assert.equal(pending.status, 'pending');
  assert.match(pending.moderationNote, /标签/);
  const path = '/blogs/' + pending.id;
  await guest.get(path, 404);
  const review = '/admin/moderation/' + pending.id + '/approve';
  const decision = { targetType: 'blog', note: '审核通过' };
  await author.post(review, decision, 403);
  await moderator.post(review, decision);
  assert.equal((await guest.get(path)).moderationNote, undefined);
  const edited = await author.patch(path, { title: '示例促销', tags: [] });
  assert.equal(edited.status, 'pending');
  assert.match(edited.moderationNote, /标题/);
  const anonymous = await restart();
  await anonymous.get(path, 404);
  assert.deepEqual((await anonymous.get('/home')).blogs.map(item => item.id), [clean.id]);
});

test('演示服务重启保留 AI 目录 ID、访问量和下架状态，分页和收藏继续可用', async t => {
  const { guest, moderator, reader, restart } = await fixture(t, ['moderator', 'reader'], { seed: true });
  const directory = '/tools?tag=AI';
  const original = await guest.get(directory);
  const [saved, hidden] = original.items;
  assert.equal(original.total, 15);
  const first = await guest.get(directory + '&pageSize=10');
  const next = await guest.get(directory + '&pageSize=10&page=2');
  assert.deepEqual([...ids(first), ...ids(next)], ids(original));
  const visit = await guest.post('/tools/' + saved.id + '/visit');
  assert.equal(visit.url, saved.url);
  await reader.post('/interactions/favorites', { targetType: 'tool', targetId: saved.id, active: true });
  await moderator.post('/admin/moderation/' + hidden.id + '/hide', { targetType: 'tool', note: '待核对链接' });
  const restarted = await restart();
  assert.deepEqual(ids(await restarted.get(directory)), ids(original).filter(id => id !== hidden.id));
  await restarted.get('/tools/' + hidden.id, 404);
  await restarted.post('/auth/login', reader.credentials);
  const favorites = await restarted.get('/users/me/favorites?type=tool&tag=AI');
  assert.deepEqual(ids(favorites), [saved.id]);
  assert.equal(favorites.items[0].stats.views, 1);
});

test('个人资料只允许本人维护，退出再登录后数据一致', async t => {
  const { guest, author, reader } = await fixture(t, ['author', 'reader']);
  const fields = {
    nickname: '小码', bio: '前端工程师', avatar: 'https://example.org/avatar.png',
    skills: ['Vue', 'TypeScript'], website: 'https://example.org/author'
  };
  await guest.patch('/users/me', fields, 401);
  await author.patch('/users/me', { website: '无效地址' }, 400);
  const { user } = await author.patch('/users/me', fields);
  assert.equal(user.id, author.id);
  const profile = await guest.get('/users/' + author.id);
  publicUser(profile.user, author.id);
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(profile.user[key], value);
  assert.notEqual((await reader.get('/auth/me')).user.nickname, fields.nickname);
  await author.post('/auth/logout');
  await author.get('/auth/me', 401);
  assert.equal((await author.post('/auth/login', author.credentials)).user.nickname, fields.nickname);
});

for (const [type, fields] of [['blog', blog], ['tool', tool], ['requirement', requirement]]) {
  test(`${type} 草稿、发布、编辑、删除与跨账号可见范围`, async t => {
    const { guest, author, reader, moderator } = await fixture(t, ['author', 'reader', 'moderator']);
    const path = '/' + type + 's';
    const draft = await author.post(path, fields);
    const detail = path + '/' + draft.id;
    assert.equal(draft.status, 'draft');
    assert.equal(draft.type, type);
    assert.deepEqual(ids(await author.get(path + '?mine=1&status=draft')), [draft.id]);
    assert.deepEqual(ids(await reader.get(path + '?mine=1')), []);
    assert.equal((await guest.get('/search?keyword=' + encodeURIComponent(fields.title))).total, 0);
    assert.equal((await guest.get('/users/' + author.id)).stats[type + 's'], 0);
    await reader.get(detail, 404);
    await reader.post(detail + '/publish', {}, [403, 404]);
    await reader.delete(detail, [403, 404]);

    const publish = () => author.post(detail + '/publish');
    const [published, retried] = await Promise.all([publish(), publish()]);
    assert.equal(retried.id, draft.id);
    assert.equal(retried.status, published.status);
    if (type === 'tool') {
      assert.equal(published.status, 'pending');
      await guest.get(detail, 404);
      assert.deepEqual(ids(await moderator.get('/admin/contents?status=pending&type=tool')), [draft.id]);
      await moderator.post('/admin/moderation/' + draft.id + '/approve', { targetType: type, note: '已核对' });
    } else {
      assert.equal(published.status, 'published');
    }
    const content = await guest.get(detail);
    assert.equal(content.status, 'published');
    assert.ok(!('moderationNote' in content));
    publicUser(content.author, author.id);
    for (const [key, value] of Object.entries(fields)) assert.deepEqual(content[key], value);
    assert.deepEqual(ids(await guest.get(path + '?authorId=' + author.id)), [draft.id]);
    assert.equal((await guest.get('/home'))[type + 's'][0].id, draft.id);
    assert.equal((await guest.get('/users/' + author.id)).stats[type + 's'], 1);
    await reader.patch(detail, { title: '误改' }, 403);
    await reader.delete(detail, 403);
    const title = fields.title + '（第二版）';
    const edited = await author.patch(detail, { title });
    assert.equal(edited.title, title);
    if (type === 'tool') {
      assert.equal(edited.status, 'pending');
      await guest.get(detail, 404);
      await moderator.post('/admin/moderation/' + draft.id + '/reject', { targetType: type, note: '请补充文档' });
      const rejected = await author.get(detail);
      assert.equal(rejected.status, 'rejected');
      assert.equal(rejected.moderationNote, '请补充文档');
    } else {
      assert.equal((await guest.get(detail)).title, title);
    }
    await author.delete(detail);
    await guest.get(detail, 404);
    assert.equal((await author.get(path + '?mine=1')).total, 0);
    assert.equal((await guest.get('/search')).total, 0);
    assert.deepEqual((await guest.get('/home'))[type + 's'], []);
  });
}

test('发布校验失败不生成公开内容或残留草稿', async t => {
  const { author, guest } = await fixture(t, ['author']);
  for (const [resource, fields] of [
    ['blogs', { ...blog, title: '  ' }],
    ['blogs', { ...blog, body: '' }],
    ['blogs', { ...blog, category: '' }],
    ['tools', { ...tool, url: '无效地址' }],
    ['tools', { ...tool, sourceUrl: 'ftp://example.org/source' }],
    ['requirements', { ...requirement, budget: -1 }],
    ['requirements', { ...requirement, deadline: '2099-02-31' }]
  ]) {
    await author.post('/' + resource, { ...fields, publish: true }, 400);
  }
  assert.equal((await guest.get('/search')).total, 0);
  for (const resource of ['blogs', 'tools', 'requirements']) {
    assert.equal((await author.get('/' + resource + '?mine=1')).total, 0);
  }
});

test('搜索涵盖正文与标签，分页、排序、分类和关注筛选可组合', async t => {
  const { author, reader, guest } = await fixture(t, ['author', 'reader']);
  const articles = [];
  for (let i = 1; i <= 5; ++i) {
    articles.push(await author.post('/blogs', {
      ...blog, title: blog.title + i, body: blog.body + ' 第' + i + '篇', publish: true
    }));
  }
  const featured = articles[0];
  await reader.post('/requirements', { ...requirement, publish: true });
  const first = await guest.get('/search?type=blog&sort=latest&page=1&pageSize=3');
  const second = await guest.get('/search?type=blog&sort=latest&page=2&pageSize=3');
  assert.equal(first.total, 5);
  assert.equal(first.page, 1);
  assert.equal(first.items.length, 3);
  assert.equal(second.page, 2);
  assert.equal(second.items.length, 2);
  assert.deepEqual([...ids(first), ...ids(second)].sort(), articles.map(item => item.id).sort());
  const dates = [...first.items, ...second.items].map(item => Date.parse(item.createdAt));
  assert.ok(dates.every((date, index) => !index || date <= dates[index - 1]));
  assert.equal((await guest.get('/home')).blogs.length, 4);
  assert.equal((await guest.get('/search?keyword=vue')).total, 6);
  assert.equal((await guest.get('/search?keyword=构建')).total, 5);
  assert.deepEqual(ids(await guest.get('/search?keyword=第1篇')), [featured.id]);
  assert.equal((await guest.get('/blogs?tag=Vue&category=工程实践')).total, 5);
  assert.equal((await guest.get('/blogs?tag=Vue&category=网站建设')).total, 0);
  assert.ok((await guest.get('/tags')).items.includes('Vue'));
  assert.ok((await guest.get('/categories')).items.includes('工程实践'));
  for (const query of ['pageSize=101', 'page=0', 'sort=unknown', 'from=2099-02-30', 'minBudget=6&maxBudget=5']) {
    await guest.get('/search?' + query, 400);
  }

  await reader.post('/interactions/favorites', { targetType: 'blog', targetId: featured.id, active: true });
  assert.equal((await guest.get('/blogs?sort=favorites')).items[0].id, featured.id);
  assert.equal((await guest.get('/blogs?sort=hot')).items[0].id, featured.id);
  assert.equal((await reader.get('/search?following=1')).total, 0);
  await reader.post('/interactions/follows', { targetId: author.id, active: true });
  assert.equal((await reader.get('/search?following=1')).total, 5);
  const latest = await author.patch('/blogs/' + featured.id, { title: '更新后的文章' });
  assert.equal((await guest.get('/blogs?sort=updated')).items[0].id, latest.id);
});

test('工具审核、访问、筛选和收藏在重启后保持一致', async t => {
  const { author, moderator, reader, guest, restart } = await fixture(t, ['author', 'moderator', 'reader']);
  const item = await author.post('/tools', { ...tool, publish: true });
  const detail = '/tools/' + item.id;
  const target = { targetType: 'tool', targetId: item.id, active: true };
  assert.equal((await guest.get('/search?keyword=检查器')).total, 0);
  await reader.post('/interactions/favorites', target, [403, 404]);
  await moderator.post('/admin/moderation/' + item.id + '/approve', { targetType: 'tool', note: '已核对' });
  const query = '/tools?language=TypeScript&platform=Linux&category=命令行&tag=Vue';
  assert.deepEqual(ids(await guest.get(query)), [item.id]);
  assert.equal((await guest.get(query.replace('Linux', 'Windows'))).total, 0);
  const before = (await guest.get(query)).items[0].stats.views;
  await reader.post(detail + '/visit');
  assert.equal((await guest.get(query)).items[0].stats.views, before + 1);
  await reader.post('/interactions/favorites', target);
  await reader.post('/comments', { targetType: 'tool', targetId: item.id, body: '支持批量检查' });
  const fresh = await restart();
  await fresh.post('/auth/login', reader.credentials);
  const saved = await fresh.get(detail);
  assert.equal(saved.favorited, true);
  assert.equal(saved.stats.favorites, 1);
  assert.equal(saved.stats.comments, 1);
  assert.deepEqual(ids(await fresh.get('/users/me/favorites')), [item.id]);
});

test('需求预算与技术栈可筛选，响应唯一且仅发布者能看说明', async t => {
  const { author, reader, guest, moderator } = await fixture(t, ['author', 'reader', 'moderator']);
  const item = await author.post('/requirements', { ...requirement, publish: true });
  const path = '/requirements/' + item.id;
  const responses = path + '/responses';
  const message = { body: '我有同类项目经验，可周末协作。' };
  assert.deepEqual(ids(await guest.get('/requirements?stage=open&tag=Vue&minBudget=6000&maxBudget=6000')), [item.id]);
  assert.equal((await guest.get('/requirements?maxBudget=5999')).total, 0);
  await guest.post(responses, message, 401);
  await author.post(responses, message, 403);
  await reader.post(responses, { body: '  ' }, 400);
  await reader.post(responses, message);
  await reader.post(responses, message, 409);
  await reader.get(responses, 403);
  await moderator.get(responses, 403);
  const list = await author.get(responses);
  assert.equal(list.total, 1);
  publicUser(list.items[0].author, reader.id);
  assert.equal(list.items[0].body, message.body);
  const detail = await reader.get(path);
  assert.equal(detail.stats.responses, 1);
  assert.equal(detail.responded, true);
  assert.equal(JSON.stringify(await guest.get(path)).includes(message.body), false);
  assert.deepEqual(ids(await reader.get('/users/me/responses')), [item.id]);
  const notices = await author.get('/notifications');
  assert.equal(notices.items.filter(notice => notice.targetId === item.id).length, 1);
  await reader.post(path + '/close', {}, 403);
  await reader.patch(path, { stage: 'completed' }, 403);
  assert.equal((await author.patch(path, { stage: 'discussing' })).stage, 'discussing');
  await moderator.post(responses, message, 409);
  assert.equal((await author.patch(path, { stage: 'completed' })).stage, 'completed');
  await author.patch(path, { stage: 'open' }, 409);
  assert.equal((await guest.get('/home')).requirements.length, 0);
  const second = await author.post('/requirements', { ...requirement, title: '新项目', publish: true });
  assert.equal((await author.post('/requirements/' + second.id + '/close')).stage, 'closed');
  await reader.post('/requirements/' + second.id + '/responses', message, 409);
});

test('重复互动只计一次，关注列表、通知和评论权限相互独立', async t => {
  const { author, reader, guest } = await fixture(t, ['author', 'reader']);
  const article = await author.post('/blogs', { ...blog, publish: true });
  const path = '/blogs/' + article.id;
  const target = { targetType: 'blog', targetId: article.id };
  const comments = '/comments?' + new URLSearchParams(target);
  const actions = [
    ['/interactions/follows', { targetId: author.id }],
    ['/interactions/likes', target],
    ['/interactions/favorites', target]
  ];
  for (const [endpoint, resource] of actions) {
    const submit = () => reader.post(endpoint, { ...resource, active: true });
    const results = await Promise.all([submit(), submit()]);
    for (const result of results) {
      assert.equal(result.active, true);
      assert.equal(result.count, 1);
    }
  }
  assert.deepEqual(ids(await reader.get('/users/me/following')), [author.id]);
  assert.equal((await reader.get('/users/' + author.id)).following, true);
  assert.equal((await guest.get('/users/' + author.id)).stats.followers, 1);
  assert.deepEqual(ids(await reader.get('/users/me/favorites')), [article.id]);
  assert.equal((await author.get('/users/me/favorites')).total, 0);
  assert.equal((await reader.get(path)).liked, true);
  assert.equal((await guest.get(path)).liked, false);

  await reader.post('/comments', { ...target, body: '   ' }, 400);
  await reader.post('/comments', { ...target, body: '期待下一篇' });
  const comment = (await guest.get(comments)).items[0];
  publicUser(comment.author, reader.id);
  assert.equal(comment.body, '期待下一篇');
  await author.post('/interactions/likes', { targetType: 'comment', targetId: comment.id, active: true });
  assert.equal((await guest.get(comments)).items[0].likes, 1);
  const notices = await author.get('/notifications?unread=1');
  assert.equal(notices.unread, 3);
  assert.ok(notices.items.some(item => item.targetId === article.id && !item.read));
  const read = '/notifications/' + notices.items[0].id + '/read';
  await reader.post(read, {}, [403, 404]);
  await author.post(read);
  await author.post(read);
  assert.equal((await author.get('/notifications')).unread, notices.unread - 1);
  await author.post('/notifications/read-all');
  assert.equal((await author.get('/notifications')).unread, 0);
  assert.ok((await reader.get('/notifications')).unread >= 1);
  await author.delete('/comments/' + comment.id, 403);
  await reader.delete('/comments/' + comment.id);
  assert.equal((await guest.get(comments)).total, 0);

  for (const [endpoint, resource] of actions) {
    const result = await reader.post(endpoint, { ...resource, active: false });
    assert.equal(result.count, 0);
    assert.equal(result.active, false);
  }
  assert.equal((await reader.get('/users/me/following')).total, 0);
  assert.equal((await reader.get('/users/me/favorites')).total, 0);
  const { stats } = await guest.get(path);
  for (const name of ['likes', 'favorites', 'comments']) assert.equal(stats[name], 0);
});

test('举报、下架和恢复同步影响公开范围与收藏，后台操作留痕', async t => {
  const { author, moderator, reader, guest } = await fixture(t, ['author', 'moderator', 'reader']);
  const article = await author.post('/blogs', { ...blog, publish: true });
  const path = '/blogs/' + article.id;
  const target = { targetType: 'blog', targetId: article.id };
  const moderation = '/admin/moderation/' + article.id;
  const reason = '内容与标题不符';
  const action = { targetType: 'blog', note: '待作者核实' };
  await reader.post('/interactions/favorites', { ...target, active: true });
  await reader.post('/reports', { ...target, reason: '  ' }, 400);
  await reader.post('/reports', { ...target, reason });
  await reader.post('/reports', { ...target, reason }, 409);
  for (const endpoint of ['/admin/contents', '/admin/users', '/admin/reports', '/admin/logs']) {
    await reader.get(endpoint, 403);
  }
  await reader.post(moderation + '/hide', action, 403);
  const report = (await moderator.get('/admin/reports?status=open')).items[0];
  assert.equal(report.targetId, article.id);
  assert.equal(report.reason, reason);
  await moderator.post(moderation + '/hide', action);
  await author.post(path + '/publish', {}, 409);
  await reader.get(path, 404);
  assert.equal((await guest.get('/search?keyword=组件')).total, 0);
  assert.equal((await guest.get('/home')).blogs.length, 0);
  assert.equal((await reader.get('/users/me/favorites')).total, 0);
  assert.equal((await guest.get('/users/' + author.id)).stats.blogs, 0);
  const own = await author.get('/blogs?mine=1&status=hidden');
  assert.deepEqual(ids(own), [article.id]);
  assert.equal((await author.get(path)).moderationNote, action.note);
  await moderator.post('/admin/reports/' + report.id + '/resolve', { note: '已复核' });
  assert.deepEqual(ids(await moderator.get('/admin/reports?status=resolved')), [report.id]);
  await moderator.post(moderation + '/restore', { targetType: 'blog', note: '复核通过' });
  assert.equal((await guest.get(path)).status, 'published');
  assert.deepEqual(ids(await reader.get('/users/me/favorites')), [article.id]);
  const logs = await moderator.get('/admin/logs');
  assert.ok(logs.items.some(log => log.targetId === article.id && log.actorId === moderator.id &&
    log.note === action.note && log.action && Date.parse(log.createdAt)));
});

test('评论审核影响可见计数，停用用户后不能沿用原会话', async t => {
  const { author, reader, moderator, guest } = await fixture(t, ['author', 'reader', 'moderator']);
  const article = await author.post('/blogs', { ...blog, publish: true });
  const target = { targetType: 'blog', targetId: article.id };
  const comments = '/comments?' + new URLSearchParams(target);
  await reader.post('/comments', { ...target, body: '请添加站外联系方式' });
  const comment = (await guest.get(comments)).items[0];
  await author.post('/reports', { targetType: 'comment', targetId: comment.id, reason: '偏离主题' });
  await author.post('/reports', { targetType: 'user', targetId: reader.id, reason: '多次推广' });
  const reports = await moderator.get('/admin/reports');
  assert.deepEqual(reports.items.map(item => item.targetType).sort(), ['comment', 'user']);
  const moderation = '/admin/moderation/' + comment.id;
  const action = { targetType: 'comment', note: '复核评论' };
  await moderator.post(moderation + '/hide', action);
  assert.equal((await guest.get(comments)).total, 0);
  assert.equal((await guest.get('/blogs/' + article.id)).stats.comments, 0);
  assert.deepEqual(ids(await moderator.get('/admin/comments?status=hidden')), [comment.id]);
  await moderator.post(moderation + '/restore', action);
  assert.deepEqual(ids(await guest.get(comments)), [comment.id]);

  const userPath = '/admin/users/' + reader.id;
  await reader.post('/interactions/likes', { ...target, active: true });
  await reader.post('/interactions/favorites', { ...target, active: true });
  await author.patch(userPath, { status: 'disabled' }, 403);
  await moderator.patch(userPath, { status: 'disabled' });
  assert.equal((await guest.get(comments)).total, 0);
  const hidden = await guest.get('/blogs/' + article.id);
  for (const name of ['comments', 'likes', 'favorites']) assert.equal(hidden.stats[name], 0);
  await guest.get('/users/' + reader.id, 404);
  const users = await moderator.get('/admin/users');
  assert.equal(users.items.find(item => item.id === reader.id).status, 'disabled');
  await reader.get('/auth/me', [401, 403]);
  await reader.post('/auth/login', reader.credentials, [401, 403]);
  await moderator.patch(userPath, { status: 'active' });
  await reader.get('/auth/me', 401);
  const visible = await guest.get('/blogs/' + article.id);
  for (const name of ['comments', 'likes', 'favorites']) assert.equal(visible.stats[name], 1);
  assert.equal((await reader.post('/auth/login', reader.credentials)).user.id, reader.id);
});

test('被停用的作者失去登录态和公开展示，重新启用后仍需重新登录', async t => {
  const { author, guest, moderator } = await fixture(t, ['author', 'moderator']);
  const item = await author.post('/blogs', { ...blog, publish: true });
  const path = '/admin/users/' + author.id;
  await moderator.patch(path, { status: 'disabled' });
  await guest.get('/blogs/' + item.id, 404);
  assert.equal((await guest.get('/search?keyword=Vue')).total, 0);
  assert.equal((await guest.get('/home')).stats.blogs, 0);
  assert.equal((await guest.get('/tags')).total, 0);
  // 停用期间该用户未发起任何请求，恢复时原会话仍应失效。
  await moderator.patch(path, { status: 'active' });
  await author.get('/auth/me', 401);
  assert.equal((await guest.get('/blogs/' + item.id)).title, blog.title);
});
