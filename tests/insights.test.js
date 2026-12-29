const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader } = require('./fixture');
const { initCommunity } = require('../src/community');

const mine = '/users/me/insights';
const ops = '/admin/insights';
const blog = { title: '测试文章', category: '工程', body: '正文不应出现在统计接口', publish: true };
const day = ago => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
const denied = (status, request) => assert.throws(request, err => err.status === status);
const target = item => ({ targetId: item.id, targetType: item.type, active: true });

function totalsMatch(data) {
  for (const [key, value] of Object.entries(data.summary)) {
    if (key === 'authors') continue; // An author can publish on several days.
    assert.equal(data.daily.reduce((sum, row) => sum + row[key], 0), value, key);
  }
}

test('#14 #15 仅允许本人和管理员，越权与无效周期、排序和页码均拒绝', t => {
  const { post, view, guest, manage } = fixture(t);
  for (const path of [mine, ops]) {
    denied(401, () => guest('GET', path));
    for (const days of ['', '1', '15', '-1', '7.0', '7&days=30']) {
      denied(400, () => manage('GET', path + '?days=' + days));
    }
  }
  denied(403, () => view('GET', ops));
  for (const path of [mine + '?userId=' + author.id, mine + '?authorId=' + author.id]) {
    denied(403, () => view('GET', path));
    denied(403, () => manage('GET', path));
  }
  for (const query of ['sort=title', 'page=0', 'pageSize=101']) {
    denied(400, () => post('GET', mine + '?' + query));
  }
  const empty = post('GET', mine);
  assert.equal(empty.days, 7);
  assert.equal(empty.articles.total, 0);
  assert.deepEqual(empty.articles.items, []);
  assert.equal(empty.daily.length, 7);
  assert.equal(empty.daily[0].views, null);
  assert.equal(empty.daily.at(-1).views, 0);
  assert.equal(empty.summary.interactions, 0);
  assert.equal(manage('GET', ops).summary.published, 0);
});

test('#14 仅统计本人公开博客，阅读排除作者，点赞收藏与评论按有效状态回算', t => {
  const { post, view, guest, manage } = fixture(t);
  const entry = post('POST', '/blogs', blog);
  post('POST', '/blogs', { ...blog, title: '秘密草稿', publish: false });
  post('POST', '/blogs', { ...blog, title: '秘密待审', body: '刷单返现' });
  post('POST', '/requirements', { ...blog, title: '无关需求' });
  const other = view('POST', '/blogs', { ...blog, title: '其他文章' });
  const path = '/blogs/' + entry.id;
  const data = () => post('GET', mine);
  assert.equal(data().articles.total, 1);
  assert.equal(data().summary.views, 0);
  post('GET', path);
  guest('GET', path);
  view('GET', path);
  guest('GET', '/blogs/' + other.id);
  const item = target(entry);
  for (const action of ['likes', 'favorites']) {
    view('POST', '/interactions/' + action, item);
    view('POST', '/interactions/' + action, item);
  }
  const comment = view('POST', '/comments', { ...item, body: '测试评论' });
  post('POST', '/interactions/likes', { targetType: 'comment', targetId: comment.id, active: true });
  const result = data();
  totalsMatch(result);
  assert.deepEqual(result.summary, { views: 2, likes: 1, favorites: 1, comments: 1, interactions: 3 });
  assert.equal(result.articles.items[0].interactions, 3);
  assert.equal(result.totals.views, 2);
  assert.equal(view('GET', mine).summary.views, 1);
  assert.equal(manage('GET', mine).articles.total, 0);
  assert.doesNotMatch(JSON.stringify(result), /秘密|无关需求|其他文章|正文不应|测试评论|邮箱|email|userId|authorId/);
  view('POST', '/interactions/likes', { ...item, active: false });
  manage('POST', '/admin/moderation/' + comment.id + '/hide', { targetType: 'comment' });
  assert.equal(data().summary.interactions, 1);
  manage('POST', '/admin/moderation/' + comment.id + '/restore', { targetType: 'comment' });
  assert.equal(data().summary.interactions, 2);
  manage('PATCH', '/admin/users/' + reader.id, { status: 'disabled' });
  assert.equal(data().summary.interactions, 0);
  manage('PATCH', '/admin/users/' + reader.id, { status: 'active' });
  view('DELETE', '/comments/' + comment.id);
  assert.equal(data().summary.interactions, 1);
  manage('POST', '/admin/moderation/' + entry.id + '/hide', { targetType: 'blog' });
  assert.equal(data().articles.total, 0);
  assert.equal(data().summary.views, 0);
  manage('POST', '/admin/moderation/' + entry.id + '/restore', { targetType: 'blog' });
  assert.equal(data().summary.views, 2);
  post('DELETE', path);
  assert.equal(data().articles.total, 0);
});

test('#14 7/30 个 UTC 自然日边界、跨月排序与稳定分页，汇总和日序列一致', t => {
  const { db, post, view, guest } = fixture(t);
  const first = post('POST', '/blogs', blog);
  const second = post('POST', '/blogs', blog);
  const third = post('POST', '/blogs', blog);
  db.prepare('UPDATE insight_tracking SET started_at=?').run(day(60) + 'T00:00:00.000Z');
  db.prepare('UPDATE contents SET published_at=?').run(day(40) + 'T00:00:00.000Z');
  for (let i = 0; i < 3; i++) guest('GET', '/blogs/' + first.id);
  db.prepare('UPDATE content_daily_views SET day=?').run(day(7));
  for (const item of [second, third]) guest('GET', '/blogs/' + item.id);
  view('POST', '/interactions/likes', target(first));
  view('POST', '/interactions/favorites', target(second));
  db.prepare("UPDATE interactions SET created_at=? WHERE action='likes'").run(day(6) + 'T00:00:00.000Z');
  db.prepare("UPDATE interactions SET created_at=? WHERE action='favorites'").run(day(7) + 'T23:59:59.999Z');
  const get = query => post('GET', mine + '?' + query);
  const week = get('days=7');
  totalsMatch(week);
  assert.equal(week.from, day(6));
  assert.equal(week.to, day(0));
  assert.equal(week.daily[0].likes, 1);
  assert.equal(week.daily[0].views, 0);
  assert.equal(week.summary.favorites, 0);
  assert.equal(week.summary.views, 2);
  assert.deepEqual(week.articles.items.map(it => it.id), [third.id, second.id, first.id]);
  assert.equal(get('pageSize=1&page=2').articles.items[0].id, second.id);
  assert.equal(get('sort=interactions').articles.items[0].id, first.id);
  assert.equal(get('page=20&pageSize=1').articles.items.length, 0);
  const month = get('days=30');
  totalsMatch(month);
  assert.equal(month.daily.length, 30);
  assert.equal(month.summary.views, 5);
  assert.equal(month.summary.favorites, 1);
  assert.equal(month.articles.items[0].id, first.id);
  assert.equal(get('days=30&sort=favorites').articles.items[0].id, second.id);
});

test('#14 旧库累计量不分摊到历史日期，重复启动保留采集起点，计数失败原子回滚', t => {
  const { db, post, guest } = fixture(t);
  const article = post('POST', '/blogs', blog);
  db.exec('DROP TRIGGER record_content_view; DROP TABLE content_daily_views; DROP TABLE insight_tracking');
  db.prepare('UPDATE contents SET views=1234 WHERE id=?').run(article.id);
  initCommunity(db);
  const path = '/blogs/' + article.id;
  const current = () => post('GET', mine);
  const original = current();
  assert.equal(original.totals.views, 1234);
  assert.equal(original.summary.views, 0);
  assert.ok(original.daily.slice(0, -1).every(row => row.views === null));
  db.exec("CREATE TRIGGER qa_busy BEFORE INSERT ON content_daily_views BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END");
  assert.throws(() => guest('GET', path), /模拟写入失败/);
  assert.equal(current().totals.views, 1234);
  db.exec('DROP TRIGGER qa_busy');
  guest('GET', path);
  initCommunity(db);
  const next = current();
  assert.equal(next.trafficStartedAt, original.trafficStartedAt);
  assert.equal(next.totals.views, 1235);
  assert.equal(next.summary.views, 1);
  assert.equal(next.daily.at(-1).views, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('#15 运营汇总及趋势按时间统计，去重作者，区分审核待办与处理事件', t => {
  const { db, post, view, guest, manage } = fixture(t);
  const data = (days = 7) => manage('GET', ops + '?days=' + days);
  const entry = post('POST', '/blogs', blog);
  const need = post('POST', '/requirements', blog);
  const tool = post('POST', '/tools', { ...blog, url: 'https://example.test/tool' });
  db.prepare('UPDATE users SET created_at=? WHERE id=?').run(day(7) + 'T12:00:00.000Z', reader.id);
  db.prepare('UPDATE contents SET published_at=? WHERE id=?').run(day(7) + 'T12:00:00.000Z', need.id);
  assert.equal(data().queue.pending, 1);
  manage('POST', '/admin/moderation/' + tool.id + '/approve', { targetType: 'tool' });
  denied(409, () => manage('POST', '/admin/moderation/' + tool.id + '/approve', { targetType: 'tool' }));
  guest('POST', '/tools/' + tool.id + '/visit');
  guest('GET', '/blogs/' + entry.id);
  view('POST', '/interactions/likes', target(tool));
  view('POST', '/interactions/likes', target(tool));
  view('POST', '/interactions/favorites', target(need));
  view('POST', '/comments', { ...target(entry), body: '运营评论私密样例' });
  const report = view('POST', '/reports', { ...target(entry), reason: '举报原因私密样例' });
  db.prepare('UPDATE reports SET created_at=? WHERE id=?').run(day(7) + 'T12:00:00.000Z', report.id);
  assert.equal(data().queue.reports, 1);
  manage('POST', '/admin/reports/' + report.id + '/resolve', { note: '处理说明私密样例' });
  denied(409, () => manage('POST', '/admin/reports/' + report.id + '/resolve', {}));
  const week = data();
  totalsMatch(week);
  assert.deepEqual(week.queue, { pending: 0, catalog: 0, reports: 0 });
  assert.deepEqual(week.summary, {
    registrations: 2, authors: 1, published: 2, blogs: 1, tools: 1, requirements: 0,
    views: 1, visits: 1, likes: 1, favorites: 1, comments: 1, interactions: 3,
    moderated: 1, reports: 0, resolved: 1
  });
  assert.doesNotMatch(JSON.stringify(week), /私密样例|测试文章|email|username|authorId|userId|targetId/);
  const month = data(30);
  totalsMatch(month);
  assert.equal(month.summary.reports, 1);
  assert.equal(month.summary.registrations, 3);
  assert.equal(month.summary.authors, 1);
  assert.equal(month.daily.filter(row => row.authors === 1).length, 2);
  assert.equal(month.summary.published, 3);
  assert.equal(month.summary.requirements, 1);
  manage('PATCH', '/admin/users/' + author.id, { status: 'disabled' });
  const inactive = data();
  assert.equal(inactive.summary.authors, 0);
  assert.equal(inactive.summary.interactions, 0);
  assert.equal(inactive.summary.views, 0);
  assert.equal(inactive.summary.moderated, 1);
});
