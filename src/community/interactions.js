const { randomUUID } = require('node:crypto');
const { list, fail, types, requireUser, text, choice, publicUser, authorFields, findUser, notify } = require('./common');
const { published, visible, contentFrom, contentList } = require('./queries');

function profile({ db, user }, id) {
  const owner = findUser(db, id);
  const stats = db.prepare(`SELECT COUNT(*) FILTER (WHERE type='blog') blogs, COUNT(*) FILTER (WHERE type='tool') tools,
    COUNT(*) FILTER (WHERE type='requirement') requirements FROM ${contentFrom} WHERE ${visible} AND c.author_id=?`).get(id);
  stats.following = db.prepare(`SELECT COUNT(*) total FROM interactions i JOIN users u ON u.id=i.target_id
    WHERE i.action='follows' AND i.user_id=? AND u.status='active'`).get(id).total;
  stats.followers = db.prepare(`SELECT COUNT(*) total FROM interactions i JOIN users u ON u.id=i.user_id
    WHERE i.action='follows' AND i.target_id=? AND u.status='active'`).get(id).total;
  const following = !!db.prepare("SELECT 1 FROM interactions WHERE action='follows' AND target_id=? AND user_id=?")
    .get(id, user?.id ?? null);
  const recognition = db.prepare(`SELECT
    COUNT(*) FILTER (WHERE i.action='likes') likes,
    COUNT(*) FILTER (WHERE i.action='favorites') favorites
    FROM ${contentFrom}
    JOIN interactions i ON i.target_id=c.id AND i.target_type=c.type
    JOIN users contributor ON contributor.id=i.user_id
    WHERE ${visible} AND c.author_id=? AND contributor.status='active'
      AND i.user_id<>c.author_id AND i.action IN ('likes','favorites')`).get(id);
  const sources = {
    blogs: stats.blogs * 10,
    tools: stats.tools * 10,
    requirements: stats.requirements * 5,
    likes: recognition.likes,
    favorites: recognition.favorites
  };
  const points = Object.values(sources).reduce((total, value) => total + value, 0);
  const total = stats.blogs + stats.tools + stats.requirements;
  const badges = [];
  if (total > 0) badges.push('first');
  if (stats.blogs > 0 && stats.tools > 0 && stats.requirements > 0) badges.push('versatile');
  if (recognition.likes + recognition.favorites >= 10) badges.push('recognized');
  const contribution = {
    total, sources, points,
    level: points >= 100 ? 4 : points >= 50 ? 3 : points >= 10 ? 2 : 1,
    badges
  };
  return { user: owner, following, stats, contribution };
}

function personal(ctx, tab) {
  const { db, user, query } = ctx;
  requireUser(user);
  if (tab === 'following') {
    return list(db, query, {
      fields: authorFields, from: `interactions i JOIN users u ON u.id=i.target_id
        WHERE i.action='follows' AND i.user_id=? AND u.status='active'`,
      params: [user.id], order: 'i.created_at DESC, i.rowid DESC'
    }, publicUser);
  }
  return contentList(ctx, undefined, tab);
}

function watchRequirement({ db, user, body }, id) {
  const userId = requireUser(user);
  if (typeof body.active !== 'boolean') fail(400, '请指定关注状态');
  if (body.active) {
    published(db, 'requirement', id);
    db.prepare(`INSERT INTO requirement_watches (content_id,user_id,created_at)
      VALUES (?,?,?) ON CONFLICT(content_id,user_id) DO NOTHING`).run(id, userId, new Date().toISOString());
  } else {
    // A stale page can still unsubscribe without revealing the current state of a hidden target.
    db.prepare('DELETE FROM requirement_watches WHERE content_id=? AND user_id=?').run(id, userId);
  }
  return { active: body.active };
}

function target(db, type, id) {
  if (type === 'user') return { type, id, authorId: findUser(db, id).id };
  if (type === 'comment') {
    const comment = db.prepare(`SELECT c.type, c.id, m.author_id AS authorId FROM ${contentFrom}
      JOIN comments m ON m.content_id=c.id JOIN users a ON a.id=m.author_id
      WHERE ${visible} AND m.id=? AND m.status='published' AND m.deleted_at IS NULL AND a.status='active'`).get(id);
    if (!comment) fail(404, '评论不存在或已不可见');
    return comment;
  }
  return { type, id, authorId: published(db, type, id).author_id };
}

function interact({ db, body, user }, action) {
  const userId = requireUser(user);
  const type = action === 'follows' ? 'user' : choice(body.targetType, action === 'likes' ? [...types, 'comment'] : types, '互动类型');
  const id = text(body.targetId, '互动对象', 128, true);
  if (typeof body.active !== 'boolean') fail(400, '请指定互动状态');
  if (action === 'follows' && userId === id) fail(409, '不能关注自己');
  const object = target(db, type, id);
  const params = [userId, action, type, id];
  if (body.active) {
    const result = db.prepare(`INSERT INTO interactions (user_id, action, target_type, target_id, created_at)
      VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`).run(...params, new Date().toISOString());
    if (result.changes && action !== 'favorites') {
      const message = action === 'follows' ? ' 关注了你' : type === 'comment' ? ' 赞了你的评论' : ' 赞了你的内容';
      notify(db, object.authorId, user, object.type, type === 'user' ? userId : object.id, user.username + message);
    }
  } else {
    db.prepare('DELETE FROM interactions WHERE user_id=? AND action=? AND target_type=? AND target_id=?').run(...params);
  }
  const row = db.prepare(`SELECT COUNT(*) count FROM interactions i JOIN users u ON u.id=i.user_id
    WHERE action=? AND target_type=? AND target_id=? AND u.status='active'`).get(action, type, id);
  return { active: body.active, count: row.count };
}

function comments({ db, query, body, method, user }, id) {
  if (method === 'DELETE' && id) {
    const userId = requireUser(user);
    const comment = db.prepare('SELECT author_id FROM comments WHERE id=? AND deleted_at IS NULL').get(id);
    if (!comment) fail(404, '评论不存在');
    if (comment.author_id !== userId) fail(403, '只能删除自己的评论');
    const now = new Date().toISOString();
    db.prepare('UPDATE comments SET deleted_at=?, updated_at=? WHERE id=?').run(now, now, id);
    return { ok: true };
  }
  if (id || !['GET', 'POST'].includes(method)) return;
  const write = method === 'POST';
  if (write) requireUser(user);
  const targetType = choice(write ? body.targetType : query.get('targetType'), types, '评论类型');
  const targetId = text((write ? body.targetId : query.get('targetId')) ?? '', '评论对象', 128, true);
  const item = published(db, targetType, targetId);
  if (write) {
    const message = text(body.body, '评论', 2000, true);
    const createdAt = new Date().toISOString();
    const commentId = randomUUID();
    db.prepare('INSERT INTO comments (id,content_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run(commentId, targetId, user.id, message, createdAt, createdAt);
    notify(db, item.author_id, user, targetType, targetId, user.username + ' 评论了你的内容');
    return { id: commentId, author: findUser(db, user.id), body: message, createdAt, liked: false, likes: 0 };
  }
  return list(db, query, {
    fields: `m.id, m.body, m.created_at, ${authorFields},
      (SELECT COUNT(*) FROM interactions i JOIN users a ON a.id=i.user_id AND a.status='active'
        WHERE action='likes' AND target_type='comment' AND target_id=m.id) AS likes,
      EXISTS(SELECT 1 FROM interactions WHERE action='likes' AND target_type='comment' AND target_id=m.id AND user_id=?) AS liked`,
    fieldParams: [user?.id ?? null], from: `comments m JOIN users u ON u.id=m.author_id
      WHERE m.content_id=? AND m.deleted_at IS NULL AND m.status='published' AND u.status='active'`,
    params: [targetId], order: 'm.created_at DESC, m.rowid DESC'
  }, row => ({
    id: row.id, author: publicUser(row), body: row.body, createdAt: row.created_at,
    liked: !!row.liked, likes: row.likes
  }));
}

function report({ db, body, user }) {
  const userId = requireUser(user);
  const type = choice(body.targetType, [...types, 'user', 'comment'], '举报类型');
  const id = text(body.targetId, '举报对象', 128, true);
  const reason = text(body.reason, '举报原因', 500, true);
  const object = target(db, type, id);
  if (object.authorId === userId) fail(409, '不能举报自己或自己的内容');
  const reportId = randomUUID();
  const result = db.prepare(`INSERT INTO reports (id,user_id,target_type,target_id,reason,created_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(reportId, userId, type, id, reason, new Date().toISOString());
  if (!result.changes) fail(409, '相同对象已有待处理举报');
  return { id: reportId, status: 'open' };
}

function notifications({ db, user, query, method }, id) {
  const userId = requireUser(user);
  // Keep historical stage updates private when the requirement or its author is no longer public.
  const access = `user_id=? AND (kind!='requirement-stage' OR EXISTS(
    SELECT 1 FROM ${contentFrom} WHERE c.id=notifications.target_id AND ${visible}
  ))`;
  if (method === 'POST') {
    const now = new Date().toISOString();
    if (!id) {
      db.prepare(`UPDATE notifications SET read_at=? WHERE ${access} AND read_at IS NULL`).run(now, userId);
    } else {
      const result = db.prepare(`UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND ${access}`).run(now, id, userId);
      if (!result.changes) fail(404, '通知不存在');
    }
    return { ok: true };
  }
  const where = 'notifications WHERE ' + access + (query.get('unread') === '1' ? ' AND read_at IS NULL' : '');
  const page = list(db, query, {
    fields: 'id, target_type AS targetType, target_id AS targetId, message, created_at AS createdAt, read_at IS NOT NULL AS read',
    from: where, params: [userId], order: 'created_at DESC, rowid DESC'
  }, row => ({ ...row, read: !!row.read }));
  page.unread = db.prepare(`SELECT COUNT(*) total FROM notifications WHERE ${access} AND read_at IS NULL`).get(userId).total;
  return page;
}

module.exports = { profile, personal, interact, watchRequirement, comments, report, notifications };
