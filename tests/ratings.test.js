const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader } = require('./fixture');
const { initCommunity } = require('../src/community');

const sample = { title: '图表工坊', category: '设计', url: 'https://example.test/charts', body: '生成图表', publish: true };
const review = { rating: 4, body: '导出速度快，长图表仍需分页。' };
const denied = (status, action) => assert.throws(action, err => err.status === status && !!err.message);

function setup(t) {
  const ctx = fixture(t);
  function tool(fields) {
    const { id } = ctx.post('POST', '/tools', { ...sample, ...fields });
    ctx.manage('POST', '/admin/moderation/' + id + '/approve', { targetType: 'tool' });
    return id;
  }
  const id = tool();
  return { ...ctx, tool, id, path: '/tools/' + id, list: '/tools/' + id + '/reviews' };
}

test('工具评价只允许登录用户为他人的公开工具提交有效整数星级和文字', t => {
  const { post, view, guest, id, path, list } = setup(t);
  assert.equal(guest('GET', path).stats.rating, null);
  assert.equal(guest('GET', path).stats.reviews, 0);
  assert.equal(guest('GET', list).total, 0);
  denied(401, () => guest('POST', list, review));
  denied(403, () => post('POST', list, review));
  for (const item of [post('POST', '/tools', sample), post('POST', '/blogs', sample),
    post('POST', '/tools', { title: '草稿' })]) {
    denied(404, () => view('POST', '/tools/' + item.id + '/reviews', review));
    denied(404, () => guest('GET', '/tools/' + item.id + '/reviews'));
  }
  for (const rating of [0, 6, -1, 3.5, '4', true, null, undefined]) {
    denied(400, () => view('POST', list, { ...review, rating }));
  }
  for (const body of ['', '  \n ', '\u200b', null, 5, '字'.repeat(2001)]) {
    denied(400, () => view('POST', list, { ...review, body }));
  }
  const created = view('POST', list, { ...review, authorId: author.id, status: 'hidden' });
  assert.equal(created.author.id, reader.id);
  assert.equal(created.status, 'published');
  assert.equal(guest('GET', list).mine, null);
  assert.equal(view('GET', list).mine.id, created.id);
  assert.equal(post('GET', list).mine, null);
  assert.equal(guest('GET', path).stats.comments, 0);
  view('POST', '/comments', { targetType: 'tool', targetId: id, body: '一条评论' });
  assert.equal(guest('GET', path).stats.comments, 1);
  assert.equal(guest('GET', path).stats.reviews, 1);
});

test('每人每工具仅可保留一条评价，本人可改分、改文字、撤回后重评，老链接不能变更新评价', t => {
  const { db, post, view, guest, manage, path, list } = setup(t);
  const created = view('POST', list, review);
  const link = '/reviews/' + created.id;
  denied(409, () => view('POST', list, review));
  denied(401, () => guest('PATCH', link, review));
  denied(403, () => manage('PATCH', link, review));
  denied(403, () => post('DELETE', link));
  denied(400, () => view('PATCH', link, { rating: 0 }));
  denied(400, () => view('PATCH', link, { body: ' ' }));
  assert.equal(view('PATCH', link, { rating: 5 }).body, review.body);
  assert.equal(view('PATCH', link, { body: ' 修订后的评价 ' }).rating, 5);
  assert.equal(view('GET', list).mine.body, '修订后的评价');
  assert.equal(guest('GET', path).stats.rating, 5);
  manage('POST', list, { rating: 2, body: '运行较慢' });
  assert.equal(guest('GET', path).stats.rating, 3.5);
  assert.equal(guest('GET', path).stats.reviews, 2);
  assert.equal(guest('GET', list + '?pageSize=1&page=2').items[0].id, created.id);
  assert.equal(view('GET', list + '?pageSize=1').mine.id, created.id);
  denied(400, () => guest('GET', list + '?pageSize=101'));
  view('DELETE', link);
  assert.equal(guest('GET', path).stats.rating, 2);
  assert.equal(guest('GET', list).total, 1);
  assert.ok(db.prepare('SELECT deleted_at FROM tool_reviews WHERE id=?').get(created.id).deleted_at);
  const replacement = view('POST', list, review);
  assert.notEqual(replacement.id, created.id);
  denied(404, () => view('PATCH', link, { rating: 1 }));
  initCommunity(db);
  assert.equal(guest('GET', path).stats.rating, 3);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('公开评分榜只列有效工具，按均分、人数与稳定顺序翻页，兼容 AI、分类、关键词和收藏', t => {
  const { db, view, manage, guest, tool, id } = setup(t);
  const ai = tool({ title: 'AI 图表', tags: ['ai'] });
  const ties = [tool({ title: '命令行图表' }), tool({ title: '地图工具', category: '制图' })];
  const best = tool({ title: '智能代码', body: '生成代码', tags: ['AI'] });
  tool({ title: '暂无评价' });
  const score = (as, target, rating) => as('POST', '/tools/' + target + '/reviews', { ...review, rating });
  score(view, ai, 3);
  score(manage, ai, 5);
  for (const target of [id, ...ties]) score(view, target, 4);
  score(view, best, 5);
  db.prepare('UPDATE contents SET published_at=?').run('2026-01-01T12:00:00.000Z');
  const rank = (filters = '') => guest('GET', '/tools?sort=rating' + filters);
  const ids = page => page.items.map(item => item.id);
  assert.equal(guest('GET', '/tools').total, 6);
  assert.equal(rank().total, 5);
  assert.deepEqual(ids(rank()), [best, ai, ties[1], ties[0], id]);
  const pages = [1, 2, 3].flatMap(page => ids(rank('&pageSize=2&page=' + page)));
  assert.deepEqual(pages, ids(rank()));
  assert.deepEqual(ids(rank('&tag=AI')), [best, ai]);
  assert.deepEqual(ids(rank('&category=设计&keyword=图表&tag=AI')), [ai]);
  view('POST', '/interactions/favorites', { targetType: 'tool', targetId: ai, active: true });
  assert.deepEqual(ids(view('GET', '/users/me/favorites?type=tool&tag=AI&sort=rating')), [ai]);
  assert.deepEqual(ids(guest('GET', '/search?type=tool&sort=rating')), ids(rank()));
  denied(400, () => guest('GET', '/blogs?sort=rating'));
});

test('评价可举报，管理员下架与恢复同步改变公开得分、数量、排行榜与可操作范围', t => {
  const { post, view, guest, manage, path, list, id } = setup(t);
  const row = view('POST', list, review);
  const link = '/reviews/' + row.id;
  const report = { targetType: 'review', targetId: row.id, reason: '与使用无关' };
  denied(409, () => view('POST', '/reports', report));
  const ticket = post('POST', '/reports', report);
  denied(409, () => post('POST', '/reports', report));
  const result = manage('GET', '/admin/reports?status=open').items[0];
  assert.equal(result.contentId, id);
  assert.equal(result.targetTitle, review.body);
  assert.equal(result.targetType, 'review');
  const moderate = (action, actor = manage) => actor('POST', '/admin/moderation/' + row.id + '/' + action,
    { targetType: 'review', note: '测试处理记录' });
  denied(403, () => moderate('hide', post));
  denied(403, () => view('GET', '/admin/reviews'));
  denied(409, () => moderate('approve'));
  moderate('hide');
  assert.equal(guest('GET', list).total, 0);
  assert.equal(view('GET', list).mine.status, 'hidden');
  assert.equal(guest('GET', path).stats.rating, null);
  assert.equal(guest('GET', '/tools?sort=rating').total, 0);
  denied(404, () => manage('POST', '/reports', report));
  denied(409, () => view('POST', list, review));
  denied(409, () => view('PATCH', link, { body: '改写' }));
  denied(409, () => view('DELETE', link));
  const hidden = manage('GET', '/admin/reviews?status=hidden');
  assert.equal(hidden.items[0].rating, 4);
  assert.equal(hidden.items[0].targetId, id);
  manage('POST', '/admin/reports/' + ticket.id + '/resolve', { note: '已处理' });
  moderate('restore');
  assert.equal(guest('GET', '/tools?sort=rating').total, 1);
  assert.equal(guest('GET', list).items[0].id, row.id);
  const logs = manage('GET', '/admin/logs').items.filter(log => log.targetType === 'review');
  assert.deepEqual(logs.map(log => log.action), ['restore', 'hide']);
  assert.ok(logs.every(log => log.targetId === row.id && log.note === '测试处理记录'));
  view('DELETE', link);
  denied(404, () => moderate('hide'));
  assert.equal(manage('GET', '/admin/reviews').total, 0);
  assert.equal(manage('GET', '/admin/reports').items[0].targetTitle, null);
});

test('停用评价人、停用投稿人、工具修改复审、隐藏与删除均不得保留公开评价或排名', t => {
  const { post, view, guest, manage, id, path, list } = setup(t);
  const row = view('POST', list, review);
  const change = (user, status) => manage('PATCH', '/admin/users/' + user.id, { status });
  const rank = () => guest('GET', '/tools?sort=rating').total;
  const absent = () => {
    assert.equal(rank(), 0);
    denied(404, () => guest('GET', list));
    denied(404, () => manage('POST', list, review));
    denied(404, () => view('PATCH', '/reviews/' + row.id, review));
    denied(404, () => post('POST', '/reports', { targetType: 'review', targetId: row.id, reason: '原因' }));
  };
  change(reader, 'disabled');
  assert.equal(rank(), 0);
  assert.equal(guest('GET', list).total, 0);
  assert.equal(guest('GET', path).stats.reviews, 0);
  denied(404, () => post('POST', '/reports', { targetType: 'review', targetId: row.id, reason: '原因' }));
  change(reader, 'active');
  assert.equal(rank(), 1);
  change(author, 'disabled');
  absent();
  change(author, 'active');
  assert.equal(rank(), 1);
  const action = value => manage('POST', '/admin/moderation/' + id + '/' + value, { targetType: 'tool' });
  post('PATCH', path, { title: '工具改版' });
  absent();
  action('approve');
  action('hide');
  absent();
  action('restore');
  assert.equal(rank(), 1);
  post('DELETE', path);
  absent();
  assert.equal(manage('GET', '/admin/reviews').total, 0);
});

test('评价通知或审核日志失败时撤销整次写入，不产生错误得分或残留审核状态', t => {
  const { db, view, guest, manage, list, path } = setup(t);
  db.exec(`CREATE TRIGGER fail_review_notice BEFORE INSERT ON notifications
    BEGIN SELECT RAISE(ABORT,'模拟通知失败'); END`);
  assert.throws(() => view('POST', list, review), /模拟通知失败/);
  assert.equal(guest('GET', list).total, 0);
  db.exec('DROP TRIGGER fail_review_notice');
  const created = view('POST', list, review);
  db.exec(`CREATE TRIGGER fail_review_log BEFORE INSERT ON moderation_logs
    BEGIN SELECT RAISE(ABORT,'模拟日志失败'); END`);
  assert.throws(() => manage('POST', '/admin/moderation/' + created.id + '/hide', { targetType: 'review' }), /模拟日志失败/);
  assert.equal(guest('GET', path).stats.rating, review.rating);
  assert.equal(guest('GET', list).total, 1);
  assert.equal(manage('GET', '/admin/reviews?status=hidden').total, 0);
});
