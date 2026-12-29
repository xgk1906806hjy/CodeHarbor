const { randomUUID } = require('node:crypto');
const {
  fail, types, requireUser, text, choice, pageOptions, list, publicUser, authorFields, findUser, notify
} = require('./common');
const { published } = require('./queries');

function visibleComment(db, id, contentId) {
  const row = db.prepare(`SELECT m.id,m.parent_id,m.root_id,m.content_id,m.author_id,m.created_at,m.seq,c.type
    FROM visible_comments m JOIN contents c ON c.id=m.content_id WHERE m.id=?`).get(id);
  if (!row || (contentId !== undefined && row.content_id !== contentId)) fail(404, '评论不存在或已不可见');
  return row;
}

// Use complete username tokens, never a nickname, part of an email or a prefix of a longer name.
// Store only matches that existed at submission. A later registration cannot bind an old @name.
function saveMentions(db, id, body, recipients) {
  const pattern = /(?<![\p{L}\p{N}\p{M}_@.+%-])@([\w\u4e00-\u9fa5-]{2,24})(?![\p{L}\p{N}\p{M}_@-]|\.[\w-])/gu;
  const matches = [...body.matchAll(pattern)];
  if (!matches.length) return;
  const names = JSON.stringify([...new Set(matches.map(match => match[1].toLowerCase()))]);
  const rows = db.prepare(`SELECT id,username FROM users WHERE status='active'
    AND username COLLATE NOCASE IN (SELECT value FROM json_each(?))`).all(names);
  const users = new Map(rows.map(row => [row.username.toLowerCase(), row.id]));
  const insert = db.prepare('INSERT INTO comment_mentions (comment_id,start_index,user_id) VALUES (?,?,?)');
  for (const match of matches) {
    const userId = users.get(match[1].toLowerCase());
    if (!userId) continue;
    insert.run(id, match.index, userId);
    recipients.set(userId, ' 在评论中提到了你');
  }
}

function createComment({ db, body, user }, item) {
  const message = text(body.body, '评论', 2000, true);
  const parent = body.parentId == null ? null : visibleComment(db, text(body.parentId, '父评论', 128, true), item.id);
  const rootId = parent?.root_id ?? parent?.id ?? null;
  const parentId = parent?.id ?? null;
  if (body.rootId !== undefined && body.rootId !== rootId) fail(400, '父评论与根评论不匹配');
  const createdAt = new Date().toISOString();
  const id = randomUUID();
  db.prepare(`INSERT INTO comments (id,content_id,author_id,body,created_at,updated_at,parent_id,root_id)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, item.id, user.id, message, createdAt, createdAt, parentId, rootId);
  const recipients = new Map([[item.author_id, ' 评论了你的内容']]);
  saveMentions(db, id, message, recipients);
  if (parent) recipients.set(parent.author_id, ' 回复了你的评论');
  for (const [userId, label] of recipients) notify(db, userId, user, item.type, item.id, user.username + label, id);
  return { id, parentId, rootId, author: findUser(db, user.id), body: message, createdAt, liked: false, likes: 0 };
}

// Notifications use a stable comment ID. Newer comments may have moved it to another page.
function focusPage(db, query, contentId, rootId, focus) {
  if (rootId && focus.root_id !== rootId) fail(404, '评论不在此讨论下');
  const row = !rootId && focus.root_id ? visibleComment(db, focus.root_id, contentId) : focus;
  const { pageSize } = pageOptions(query);
  const { count } = db.prepare(`SELECT COUNT(*) count FROM visible_comments
    WHERE content_id=? AND root_id IS ? AND (created_at,seq)>(?,?)`).get(contentId, rootId, row.created_at, row.seq);
  const params = new URLSearchParams(query);
  params.set('page', Math.floor(count / pageSize) + 1);
  return params;
}

// A cursor supplies only the sort boundary. Never read a hidden/deleted anchor to reconstruct it.
function cursorFor(contentId, rootId, direction, row) {
  return Buffer.from(JSON.stringify([contentId, rootId, direction, row.created_at, row.seq])).toString('base64url');
}

function readCursor(value, contentId, rootId) {
  if (!/^[\w-]{1,1024}$/.test(value)) fail(400, '评论游标无效');
  let parts;
  try { parts = JSON.parse(Buffer.from(value, 'base64url').toString()); }
  catch { fail(400, '评论游标无效'); }
  if (!Array.isArray(parts) || parts.length !== 5) fail(400, '评论游标无效');
  const [content, root, direction, date, seq] = parts;
  if (content !== contentId || root !== rootId || !['prev', 'next'].includes(direction) ||
      typeof date !== 'string' || !date || date.length > 64 || !Number.isSafeInteger(seq) || seq <= 0) {
    fail(400, '评论游标无效');
  }
  return { previous: direction === 'prev', date, seq };
}

function listComments({ db, user, query }, contentId) {
  const rootId = query.has('rootId') ? text(query.get('rootId'), '根评论', 128, true) : null;
  if (rootId && visibleComment(db, rootId, contentId).parent_id) fail(404, '根评论不存在');
  if (query.has('cursor') && query.has('focusId')) fail(400, '游标和定位评论不能同时指定');
  const focus = query.has('focusId') ? visibleComment(db, text(query.get('focusId'), '评论', 128, true), contentId) : null;
  const cursor = query.has('cursor') ? readCursor(query.get('cursor'), contentId, rootId) : null;
  const params = focus ? focusPage(db, query, contentId, rootId, focus) : new URLSearchParams(query);
  if (cursor) {
    pageOptions(query);
    params.set('page', '1'); // The seek boundary replaces the numeric offset.
  }
  const seek = cursor ? ' AND (m.created_at,m.seq)' + (cursor.previous ? '>' : '<') + '(?,?)' : '';
  const page = list(db, params, {
    fields: `m.id, m.seq, m.body, m.created_at, m.parent_id, m.root_id, p.author_id AS parent_author,
      a.username AS parent_username, ${authorFields},
      CASE WHEN m.root_id IS NULL THEN (SELECT COUNT(*) FROM visible_comments r
        WHERE r.content_id=m.content_id AND r.root_id=m.id) ELSE 0 END AS reply_count,
      (SELECT json_group_array(json_object('id',x.user_id,'username',v.username,'start',x.start_index) ORDER BY x.start_index)
        FROM comment_mentions x JOIN users v ON v.id=x.user_id AND v.status='active' WHERE x.comment_id=m.id) AS mentions,
      (SELECT COUNT(*) FROM interactions i JOIN users a ON a.id=i.user_id AND a.status='active'
        WHERE action='likes' AND target_type='comment' AND target_id=m.id) AS likes,
      EXISTS(SELECT 1 FROM interactions WHERE action='likes' AND target_type='comment' AND target_id=m.id AND user_id=?) AS liked`,
    fieldParams: [user?.id ?? null],
    from: `visible_comments m JOIN users u ON u.id=m.author_id
      LEFT JOIN comments p ON p.id=m.parent_id LEFT JOIN users a ON a.id=p.author_id
      WHERE m.content_id=? AND m.root_id IS ?` + seek,
    params: cursor ? [contentId, rootId, cursor.date, cursor.seq] : [contentId, rootId],
    order: cursor?.previous ? 'm.created_at ASC, m.seq ASC' : 'm.created_at DESC, m.seq DESC'
  });
  page.offset = (page.page - 1) * page.pageSize;
  if (cursor) {
    // Count only visible rows for labels. Changes before the boundary cannot shift the selected rows.
    const total = db.prepare('SELECT COUNT(*) count FROM visible_comments WHERE content_id=? AND root_id IS ?')
      .get(contentId, rootId).count;
    page.offset = cursor.previous ? page.total - page.items.length : total - page.total;
    page.page = Math.floor(page.offset / page.pageSize) + 1;
    page.total = total;
    if (cursor.previous) page.items.reverse();
  }
  const size = page.items.length;
  page.prevCursor = size && page.offset ? cursorFor(contentId, rootId, 'prev', page.items[0]) : null;
  page.nextCursor = size && page.offset + size < page.total ? cursorFor(contentId, rootId, 'next', page.items.at(-1)) : null;
  page.items = page.items.map(row => ({
    id: row.id, author: publicUser(row), body: row.body, createdAt: row.created_at,
    parentId: row.parent_id, rootId: row.root_id, replyCount: row.reply_count,
    replyTo: row.parent_id ? { id: row.parent_author, username: row.parent_username } : null,
    mentions: JSON.parse(row.mentions).map(m => ({ ...m, end: m.start + m.username.length + 1 })),
    liked: !!row.liked, likes: row.likes
  }));
  if (!rootId) {
    page.commentCount = db.prepare('SELECT COUNT(*) count FROM visible_comments WHERE content_id=?').get(contentId).count;
  }
  if (focus) page.focusRootId = focus.root_id;
  return page;
}

function comments(ctx, id) {
  const { db, query, body, method, user } = ctx;
  if (method === 'DELETE' && id) {
    const userId = requireUser(user);
    if (visibleComment(db, id).author_id !== userId) fail(403, '只能删除自己的评论');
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
  return write ? createComment(ctx, item) : listComments(ctx, targetId);
}

module.exports = { comments, visibleComment };
