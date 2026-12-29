const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader, admin } = require('./fixture');
const { initCommunity, seedCommunity } = require('../src/community');
const { transaction } = require('../src/community/common');

const blog = { title: '渲染顺序', body: '## 节点与布局', category: '前端', tags: ['DOM'], publish: true };
const tool = { ...blog, title: '性能观察器', url: 'https://example.org/dev', category: '工具', tags: ['性能测试'] };

function denied(status, action) {
  assert.throws(action, error => error.status === status && !!error.message);
}

test('建表及示例初始化支持重复调用，汇总统计使用公开数据', t => {
  const { db, guest, manage } = fixture(t);
  transaction(db, () => {
    initCommunity(db);
    seedCommunity(db, author.id);
    seedCommunity(db, author.id);
  });
  const home = guest('GET', '/home');
  assert.deepEqual(home.stats, { users: 3, blogs: 3, tools: 3, requirements: 3 });
  assert.equal(guest('GET', '/search').total, 9);
  assert.equal(guest('GET', '/tools?keyword=SQLite').total, 1);
  assert.equal(manage('GET', '/admin/contents?status=pending').total, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('全文索引同步编辑，短词、特殊字符和作者昵称按字面查询', t => {
  const { db, post, guest, view } = fixture(t);
  const find = term => guest('GET', '/search?keyword=' + encodeURIComponent(term)).items.map(item => item.id);
  const item = post('POST', '/blogs', { ...blog, summary: '简短说明', body: '选择器 "CSS" 一百%！跨端开发 Vue.js' });
  const other = view('POST', '/blogs', { ...blog, title: 'CSS 与布局' });
  for (const keyword of ['Vue.js', '"CSS"', '一百%', '跨端开', '跨端', '！', 'author']) {
    assert.deepEqual(find(keyword), [item.id], keyword);
  }
  assert.deepEqual(find('css'), [other.id, item.id]);
  assert.deepEqual(find('路过的读者'), [other.id]);
  for (const term of ['%', '_', '*', 'OR', '"""', ' - ', 'NEAR(example)']) assert.doesNotThrow(() => find(term));
  post('PATCH', '/blogs/' + item.id, { body: '浏览器绘制' });
  assert.deepEqual(find('vue.js'), []);
  assert.deepEqual(find('浏览器'), [item.id]);
  post('DELETE', '/blogs/' + item.id);
  assert.deepEqual(find('浏览器'), []);
  assert.ok(db.prepare('SELECT deleted_at FROM contents WHERE id=?').get(item.id).deleted_at);
});

test('时间与标签可组合，分页结果在时间相同的情况下保持稳定', t => {
  const { db, post, guest } = fixture(t);
  const ids = Array.from({ length: 6 }, (_, i) => post('POST', '/blogs', {
    ...blog, title: '示例 ' + i, tags: ['C++', 'C++', 'DOM']
  }).id);
  db.prepare('UPDATE contents SET published_at=?').run('2024-02-29T23:59:59.999Z');
  const filter = '/search?type=blog&tag=C%2B%2B&from=2024-02-29&to=2024-02-29&pageSize=2';
  const pages = [1, 2, 3].map(page => guest('GET', filter + '&page=' + page));
  assert.deepEqual(pages.flatMap(p => p.items.map(row => row.id)), ids.reverse());
  assert.equal(guest('GET', '/search?from=2024-03-01').total, 0);
  assert.equal(guest('GET', '/tags?type=blog&pageSize=1').total, 2);
  assert.deepEqual(guest('GET', '/tags?type=tool').items, []);
  assert.equal(guest('GET', '/categories?type=blog').total, 1);
  for (const q of ['page=2.2', 'pageSize=', 'page=99999999999', 'to=foo', 'status=all', 'minBudget=-1', 'maxBudget=1e6']) {
    denied(400, () => guest('GET', '/search?' + q));
  }
});

test('管理角色不能读取或代为发布他人的私人草稿，服务端决定作者与审核状态', t => {
  const { post, manage, guest, view } = fixture(t);
  const item = post('POST', '/blogs', { title: '私人草稿', status: 'published', authorId: admin.id, views: 9000 });
  assert.equal(item.author.id, author.id);
  assert.equal(item.status, 'draft');
  assert.equal(item.stats.views, 0);
  assert.equal(manage('GET', '/admin/contents').total, 0);
  const path = '/blogs/' + item.id;
  denied(404, () => manage('GET', path));
  denied(404, () => view('PATCH', path, blog));
  denied(400, () => post('POST', path + '/publish'));
  assert.equal(guest('GET', '/categories').total, 0);
  denied(404, () => post('POST', '/comments', { targetId: item.id, targetType: 'blog', body: '评论' }));
  post('PATCH', path, blog);
  assert.equal(guest('GET', path).stats.views, 1);
  assert.equal(post('GET', path).stats.views, 1);
  post('PATCH', path, { publish: false });
  denied(404, () => guest('GET', path));
  assert.deepEqual(guest('GET', '/tags').items, []);
});

test('工具驳回重提后再次校验，下架后作者不能绕过审核', t => {
  const { post, manage, guest, view } = fixture(t);
  const item = post('POST', '/tools', tool);
  const action = name => manage('POST', '/admin/moderation/' + item.id + '/' + name,
    { targetType: 'tool', note: name + ' 测试' });
  const path = '/tools/' + item.id;
  assert.deepEqual(guest('GET', '/tags').items, []);
  denied(409, () => action('restore'));
  action('reject');
  assert.equal(post('GET', path).moderationNote, 'reject 测试');
  denied(404, () => view('POST', path + '/visit'));
  assert.equal(post('POST', path + '/publish').status, 'pending');
  action('approve');
  assert.deepEqual(guest('GET', '/tags').items, ['性能测试']);
  const next = post('PATCH', path, { url: 'https://example.org/v2' });
  assert.equal(next.status, 'pending');
  denied(404, () => guest('GET', path));
  action('approve');
  action('hide');
  denied(409, () => post('PATCH', path, { publish: false }));
  denied(409, () => post('POST', path + '/publish'));
  assert.equal(guest('GET', '/categories').total, 0);
  action('restore');
  assert.equal(guest('GET', path).url, 'https://example.org/v2');
  assert.equal(guest('GET', path).moderationNote, undefined);
  const logs = manage('GET', '/admin/logs');
  assert.equal(logs.total, 5);
  assert.equal(logs.items[0].beforeStatus, 'hidden');
  assert.equal(logs.items[0].afterStatus, 'published');
});

test('工具、封面链接与正文参数在写入前统一校验', t => {
  const { post, guest } = fixture(t);
  for (const value of ['ftp://example.org', '//example.org', 'https://x:abc@foo.example/', 'https:///example.org', 'https://a b', 'about:blank']) {
    denied(400, () => post('POST', '/tools', { ...tool, url: value }));
    denied(400, () => post('POST', '/blogs', { ...blog, coverUrl: value }));
  }
  for (const changes of [{ title: '超'.repeat(81) }, { tags: [' '] }, { tags: Array(11).fill('A') }, { tags: null },
    { body: true }, { summary: '长'.repeat(301) }, { category: '值'.repeat(33) }, { publish: 'true' }]) {
    denied(400, () => post('POST', '/blogs', { ...blog, ...changes }));
  }
  assert.equal(guest('GET', '/search').total, 0);
  const ok = post('POST', '/blogs', { ...blog, coverUrl: 'https://example.org/cover.png' });
  assert.equal(ok.coverUrl, 'https://example.org/cover.png');
  assert.equal(ok.body, blog.body);
});

test('失败的通知或审核写入会同时回滚业务数据，不残留锁', t => {
  const { db, post, manage, view, guest } = fixture(t);
  const item = post('POST', '/requirements', { ...blog, budget: 500 });
  db.exec(`CREATE TRIGGER simulate_notice_failure BEFORE INSERT ON notifications
    BEGIN SELECT RAISE(ABORT,'通知写入失败'); END;`);
  assert.throws(() => view('POST', '/requirements/' + item.id + '/responses', { body: '我有兴趣' }), /通知写入失败/);
  assert.equal(db.isTransaction, false);
  assert.equal(guest('GET', '/requirements/' + item.id).stats.responses, 0);
  assert.equal(view('GET', '/users/me/responses').total, 0);
  assert.throws(() => manage('POST', '/admin/moderation/' + item.id + '/hide', { targetType: 'requirement' }), /通知写入失败/);
  assert.equal(manage('GET', '/admin/logs').total, 0);
  assert.equal(guest('GET', '/requirements/' + item.id).status, 'published');
  db.exec('DROP TRIGGER simulate_notice_failure');
  view('POST', '/requirements/' + item.id + '/responses', { body: '我有兴趣' });
  assert.equal(guest('GET', '/requirements/' + item.id).stats.responses, 1);
  assert.equal(post('GET', '/notifications').unread, 1);
});

test('禁用账号原子撤销会话，公开互动计数和可见范围随启停恢复', t => {
  const { post, view, manage, guest } = fixture(t);
  const article = post('POST', '/blogs', blog);
  view('POST', '/interactions/follows', { targetId: author.id, active: true });
  view('POST', '/interactions/favorites', { targetType: 'blog', targetId: article.id, active: true });
  const account = '/admin/users/' + reader.id;
  const suspend = revokeSessions => manage('PATCH', account, { status: 'disabled' }, { revokeSessions });
  assert.throws(() => suspend(() => { throw new Error('测试异常'); }), /测试异常/);
  assert.equal(guest('GET', '/users/' + author.id).stats.followers, 1);
  const revoked = [];
  suspend(id => revoked.push(id));
  suspend(id => revoked.push(id));
  assert.deepEqual(revoked, [reader.id]);
  assert.equal(guest('GET', '/users/' + author.id).stats.followers, 0);
  assert.equal(guest('GET', '/blogs/' + article.id).stats.favorites, 0);
  assert.equal(manage('GET', '/admin/users?keyword=读者&status=disabled').items[0].id, reader.id);
  assert.equal(manage('GET', '/admin/logs').total, 1);
  denied(403, () => manage('PATCH', '/admin/users/' + admin.id, { status: 'disabled' }));
  manage('PATCH', account, { status: 'active' });
  assert.equal(guest('GET', '/blogs/' + article.id).stats.favorites, 1);
  assert.equal(guest('GET', '/users/' + author.id).stats.followers, 1);
});

test('空关键词按热度推荐，主动选择最新时按发布时间排序', t => {
  const { post, view, guest } = fixture(t);
  const first = post('POST', '/blogs', blog);
  const latest = post('POST', '/blogs', { ...blog, title: '后来发布的博客' });
  view('POST', '/interactions/likes', { targetType: 'blog', targetId: first.id, active: true });
  assert.equal(guest('GET', '/search').items[0].id, first.id);
  assert.equal(guest('GET', '/search?sort=latest').items[0].id, latest.id);
});

test('离线管理员初始化使用专门的操作人标记，网页操作使用管理员 ID', t => {
  const { db, manage } = fixture(t);
  db.prepare("INSERT INTO moderation_logs VALUES(?, NULL, 'grant-admin', 'user', ?, 'user', 'admin', ?, ?)")
    .run('local-grant', admin.id, '本地维护命令', new Date().toISOString());
  manage('PATCH', '/admin/users/' + reader.id, { status: 'disabled' });
  const logs = manage('GET', '/admin/logs');
  assert.deepEqual(logs.items.map(item => item.actorId), [admin.id, 'local-operator']);
});
