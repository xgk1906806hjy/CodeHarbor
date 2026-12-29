const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./fixture');

function create(post, title, options = {}) {
  const item = post('POST', '/blogs', {
    title, category: '前端', body: '文章内容', publish: true, tags: [], ...options
  });
  assert.ok(item && item.id, '文章创建成功');
  assert.equal(item.title, title);
  assert.equal(item.status, options.publish === false ? 'draft' : 'published');
  return item;
}

function recommendations(guest, item) {
  const detail = guest('GET', '/blogs/' + item.id);
  assert.equal(detail.id, item.id);
  assert.ok(Array.isArray(detail.relatedBlogs), '详情返回相关文章');
  for (const entry of detail.relatedBlogs) {
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'title', 'type']);
    assert.equal(entry.type, 'blog');
    assert.notEqual(entry.id, item.id);
  }
  assert.ok(detail.relatedBlogs.length <= 4);
  const ids = detail.relatedBlogs.map(entry => entry.id);
  assert.equal(new Set(ids).size, ids.length, '相关文章按标识去重');
  return ids;
}

test('共同标签候选覆盖热门前五之外，同分类补充且过滤不可见内容', t => {
  const { db, post, view, guest } = fixture(t);
  const target = create(post, '目标文章', { tags: ['UI', 'Node'] });
  const popular = [];
  for (let i = 0; i < 5; i++) {
    const item = create(post, '无关热门' + i, { category: '数据库', tags: ['GUI'] });
    db.prepare('UPDATE contents SET views=? WHERE id=?').run(150 + i * 10, item.id);
    popular.push(item);
  }
  const multiple = create(post, '多标签及同分类', { tags: ['ui', 'NODE'] });
  const single = create(post, '单标签跨分类', { category: '后端', tags: ['UI', 'ui'] });
  const category = create(post, '同分类补充');
  db.prepare('UPDATE contents SET views=30 WHERE id=?').run(category.id);
  create(post, '相关草稿', { tags: ['UI', 'Node'], publish: false });
  for (const status of ['pending', 'hidden', 'rejected']) {
    const item = create(post, '不可见状态' + status, { tags: ['UI', 'Node'] });
    db.prepare('UPDATE contents SET status=? WHERE id=?').run(status, item.id);
  }
  const deleted = create(post, '已删除相关', { tags: ['UI', 'Node'] });
  assert.equal(post('DELETE', '/blogs/' + deleted.id).ok, true);
  const disabled = create(view, '停用作者相关', { tags: ['UI', 'Node'] });
  db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(disabled.author.id);
  const hot = guest('GET', '/blogs?sort=hot&pageSize=5');
  assert.deepEqual(hot.items.map(item => item.id), popular.map(item => item.id).reverse());
  assert.deepEqual(recommendations(guest, target), [multiple.id, single.id, category.id]);
});

test('无标签按分类推荐，排序稳定且最多四篇', t => {
  const { db, post, guest } = fixture(t);
  const target = create(post, '无标签目标');
  const candidates = [];
  for (let i = 0; i < 6; i++) candidates.push(create(post, '同分类' + i));
  db.prepare('UPDATE contents SET published_at=?, created_at=?')
    .run('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  db.prepare('UPDATE contents SET published_at=NULL, created_at=? WHERE id=?')
    .run('2026-02-01T00:00:00.000Z', candidates[0].id);
  assert.deepEqual(recommendations(guest, target), [
    candidates[0].id, candidates[5].id, candidates[4].id, candidates[3].id
  ]);
});

test('没有相关候选时降级热门，排除自身和不可见文章，空结果返回空数组', t => {
  const { db, post, guest } = fixture(t);
  const target = create(post, '独立目标', { category: '独立分类', tags: ['UI'] });
  create(post, '不可见草稿', { publish: false });
  assert.deepEqual(recommendations(guest, target), []);
  const popular = [];
  for (let i = 0; i < 5; i++) {
    const item = create(post, '热门补位' + i, { category: '数据库', tags: ['GUI'] });
    db.prepare('UPDATE contents SET views=? WHERE id=?').run(150 + i * 10, item.id);
    popular.push(item);
  }
  db.prepare('UPDATE contents SET views=200 WHERE id=?').run(target.id);
  const hidden = create(post, '下架热门');
  db.prepare("UPDATE contents SET status='hidden', views=200 WHERE id=?").run(hidden.id);
  const deleted = create(post, '删除热门');
  db.prepare('UPDATE contents SET views=200 WHERE id=?').run(deleted.id);
  assert.equal(post('DELETE', '/blogs/' + deleted.id).ok, true);
  const expected = popular.slice(1).reverse().map(item => item.id);
  assert.deepEqual(recommendations(guest, target), expected);
  for (const item of popular.slice(1)) {
    assert.equal(post('DELETE', '/blogs/' + item.id).ok, true);
  }
  assert.deepEqual(recommendations(guest, target), [popular[0].id]);
  assert.equal(post('DELETE', '/blogs/' + popular[0].id).ok, true);
  assert.deepEqual(recommendations(guest, target), []);
});
