const { randomUUID } = require('node:crypto');
const { authorFields, fail, findUser, list, notify, publicUser, requireUser, text } = require('./common');
const { published, publicReviews, visible, contentFrom } = require('./queries');

function visibleReview(db, id) {
  const review = db.prepare(`SELECT c.type, c.id, m.author_id AS authorId FROM ${contentFrom}
    JOIN tool_reviews m ON m.content_id=c.id JOIN users a ON a.id=m.author_id
    WHERE ${visible} AND c.type='tool' AND m.id=? AND m.status='published' AND m.deleted_at IS NULL AND a.status='active'`).get(id);
  if (!review) fail(404, '评价不存在或已不可见');
  return review;
}

function fields(input, current = {}) {
  const rating = Object.hasOwn(input, 'rating') ? input.rating : current.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, '请选择 1 至 5 的整数评分');
  const body = text(Object.hasOwn(input, 'body') ? input.body : current.body, '使用评价', 2000, true);
  if (!/[^\s\p{Cf}]/u.test(body)) fail(400, '请填写使用评价');
  return { rating, body };
}

function reviewPage({ db, user, query }, toolId) {
  const page = list(db, query, {
    fields: `v.id, v.rating, v.body, v.created_at, v.updated_at, ${authorFields}`,
    from: publicReviews + ' AND v.content_id=?',
    params: [toolId], order: 'v.updated_at DESC, v.rowid DESC'
  }, row => ({
    id: row.id, author: publicUser(row), rating: row.rating, body: row.body,
    createdAt: row.created_at, updatedAt: row.updated_at
  }));
  // Keep the viewer's editor available on every page. Never expose moderated text.
  const mine = user && db.prepare(`SELECT id,status,rating,body FROM tool_reviews
    WHERE content_id=? AND author_id=? AND deleted_at IS NULL`).get(toolId, user.id);
  page.mine = mine?.status === 'hidden' ? { status: 'hidden' } : mine || null;
  return page;
}

function reviews(ctx, toolId) {
  const { db, user, method, body } = ctx;
  if (method === 'POST') requireUser(user);
  const tool = published(db, 'tool', toolId);
  if (method === 'GET') return reviewPage(ctx, toolId);
  if (tool.author_id === user.id) fail(403, '不能评价自己提交的工具');
  const value = fields(body);
  const id = randomUUID();
  const now = new Date().toISOString();
  const result = db.prepare(`INSERT INTO tool_reviews (id,content_id,author_id,rating,body,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(id, toolId, user.id, value.rating, value.body, now, now);
  if (!result.changes) fail(409, '已评价过该工具，请刷新后修改原评价');
  notify(db, tool.author_id, user, 'tool', toolId, user.username + ' 评价了你的工具');
  return { id, ...value, author: findUser(db, user.id), status: 'published', createdAt: now, updatedAt: now };
}

function changeReview({ db, user, method, body }, id) {
  const authorId = requireUser(user);
  const row = db.prepare('SELECT * FROM tool_reviews WHERE id=? AND deleted_at IS NULL').get(id);
  if (!row) fail(404, '评价不存在');
  published(db, 'tool', row.content_id);
  if (row.author_id !== authorId) fail(403, '只能管理自己的评价');
  // A hidden review still occupies the unique slot until a moderator restores it.
  if (row.status !== 'published') fail(409, '评价已下架，恢复后可继续管理');
  const now = new Date().toISOString();
  if (method === 'DELETE') {
    db.prepare('UPDATE tool_reviews SET deleted_at=?,updated_at=? WHERE id=?').run(now, now, id);
    return { ok: true };
  }
  const value = fields(body, row);
  const changed = row.rating !== value.rating || row.body !== value.body;
  if (changed) {
    db.prepare('UPDATE tool_reviews SET rating=?,body=?,updated_at=? WHERE id=?').run(value.rating, value.body, now, id);
  }
  return {
    id, ...value, author: findUser(db, authorId), status: row.status,
    createdAt: row.created_at, updatedAt: changed ? now : row.updated_at
  };
}

module.exports = { reviews, changeReview, visibleReview };
