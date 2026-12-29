const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, reader } = require('./fixture');
const { blogReview } = require('../src/community/blog-review');

const sample = { title: '一篇正常文章', category: '工程实践', tags: ['组件'], body: '分享开发心得', publish: true };
const reviewPath = (id, action) => '/admin/moderation/' + id + '/' + action;

test('相关文章的分类匹配与公开分类筛选使用相同的大小写规则', t => {
  const { post, guest } = fixture(t);
  const create = category => post('POST', '/blogs', { ...sample, title: category + ' 实践', category, tags: [] });
  const target = create('Node.js');
  const matched = create('NODE.JS');
  create('其他分类');
  assert.equal(guest('GET', '/blogs?category=node.js').total, 2);
  const detail = guest('GET', '/blogs/' + target.id);
  assert.deepEqual(detail.relatedBlogs.map(item => item.id), [matched.id]);
});

test('自动待审适用于草稿发布、隐式编辑和审核后再编辑，审核说明不进入公开结果', t => {
  const { post, guest, manage, view } = fixture(t);
  const draft = post('POST', '/blogs', { ...sample, body: '刷 单\u200B返现', publish: false });
  assert.equal(draft.status, 'draft');
  const path = '/blogs/' + draft.id;
  const pending = post('POST', path + '/publish');
  assert.equal(pending.status, 'pending');
  assert.match(pending.moderationNote, /正文/);
  assert.equal(guest('GET', '/categories?type=blog').total, 0);
  assert.equal(manage('GET', '/admin/contents?type=blog&status=pending').total, 1);
  assert.throws(() => view('POST', reviewPath(draft.id, 'approve'), { targetType: 'blog' }), { status: 403 });
  manage('POST', reviewPath(draft.id, 'approve'), { targetType: 'blog', note: '已核对语境' });
  assert.equal(guest('GET', path).moderationNote, undefined);
  assert.equal(post('PATCH', path, { title: '内容修订', status: 'published' }).status, 'pending');
  assert.equal(view('GET', '/search?keyword=修订').total, 0);
  manage('POST', reviewPath(draft.id, 'reject'), { targetType: 'blog', note: '请先修改正文' });
  assert.equal(post('GET', path).moderationNote, '请先修改正文');
  assert.equal(post('PATCH', path, { ...sample, summary: '正常' }).status, 'published');
  assert.equal(guest('GET', path).body, sample.body);
});

test('博客规则配置错误时拒绝启动审核器，错误信息不包含词表', () => {
  for (const invalid of ['', '， , ', 'X'.repeat(65), Array.from({ length: 101 }, (_, i) => 'X' + i).join(',')]) {
    assert.throws(() => blogReview(invalid), /^Error: 博客审核配置应包含 [^X]+$/);
  }
});

test('首页可以切回社区推荐，隐藏内容不再贡献推荐偏好', t => {
  const { db, post, view, manage, guest } = fixture(t);
  const create = (title, topic) => post('POST', '/blogs', { ...sample, title, category: topic, tags: [topic] });
  const saved = create('曾经收藏', '图形');
  const first = create('图形新文', '图形');
  const second = create('文档新文', '文档');
  const now = new Date().toISOString();
  db.prepare('UPDATE contents SET published_at=?').run(now);
  view('POST', '/interactions/favorites', { targetType: 'blog', targetId: saved.id, active: true });
  const ids = as => as('GET', '/home').blogs.map(item => item.id).filter(id => id !== saved.id);
  assert.deepEqual(ids(guest), [second.id, first.id]);
  assert.deepEqual(ids(view), [first.id, second.id]);
  const community = view('GET', '/home?personalized=0').blogs;
  assert.deepEqual(community.filter(item => item.id !== saved.id).map(item => item.id), ids(guest));
  assert.equal(community.find(item => item.id === saved.id).favorited, true);
  assert.throws(() => view('GET', '/home?personalized=invalid'), { status: 400 });
  assert.equal(view('GET', '/blogs?sort=latest').items[0].id, second.id);
  manage('POST', reviewPath(saved.id, 'hide'), { targetType: 'blog', note: '暂时隐藏' });
  assert.deepEqual(ids(view), ids(guest));
  assert.equal(view('GET', '/home').stats.blogs, 2);
  assert.equal(db.prepare("SELECT count(*) n FROM interactions WHERE user_id=?").get(reader.id).n, 1);
});
