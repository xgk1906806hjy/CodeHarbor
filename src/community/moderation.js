const { randomUUID } = require('node:crypto');
const { fail, types, choice, text, list, requireUser, authorFields, publicUser, notify } = require('./common');
const { contentList } = require('./queries');
const { adminInsights } = require('./insights');
const { candidates, reviewTool } = require('./catalog');

function audit({ db, user }, action, type, id, before, after, note) {
  db.prepare(`INSERT INTO moderation_logs
    (id,actor_id,action,target_type,target_id,before_status,after_status,note,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(randomUUID(), user.id, action, type, id, before, after, note, new Date().toISOString());
}

function statusFilter(query, options, column) {
  const value = query.get('status');
  return value ? { sql: ' AND ' + column + '=?', params: [choice(value, options, '筛选状态')] } : { sql: '', params: [] };
}

function reports({ db, query }) {
  const filter = statusFilter(query, ['open', 'resolved'], 'r.status');
  return list(db, query, {
    fields: `r.id,r.target_type AS targetType,r.target_id AS targetId,r.reason,r.status,r.created_at AS createdAt,
      r.note,r.resolved_by AS resolvedBy,r.resolved_at AS resolvedAt,c.id AS contentId,c.type AS contentType,
      CASE WHEN c.id IS NOT NULL THEN v.rating END AS targetRating,
      CASE WHEN c.id IS NOT NULL THEN COALESCE(m.status,v.status,c.status) END AS targetStatus,
      CASE WHEN r.target_type='user' THEN u.username WHEN c.id IS NULL THEN NULL
        WHEN r.target_type='comment' THEN m.body WHEN r.target_type='review' THEN v.body ELSE c.title END AS targetTitle`,
    from: `reports r LEFT JOIN users u ON r.target_type='user' AND u.id=r.target_id
      LEFT JOIN comments m ON r.target_type='comment' AND m.id=r.target_id AND m.deleted_at IS NULL
      LEFT JOIN tool_reviews v ON r.target_type='review' AND v.id=r.target_id AND v.deleted_at IS NULL
      LEFT JOIN contents c ON c.id=COALESCE(m.content_id,v.content_id,r.target_id) AND c.deleted_at IS NULL AND c.status!='draft'
      WHERE 1=1` + filter.sql,
    params: filter.params, order: 'r.created_at DESC, r.rowid DESC'
  });
}

function resolve(ctx, id) {
  const { db, body, user } = ctx;
  const report = db.prepare('SELECT status FROM reports WHERE id=?').get(id);
  if (!report) fail(404, '举报记录不存在');
  if (report.status !== 'open') fail(409, '举报已处理');
  const note = text(body.note, '处理说明', 500);
  db.prepare("UPDATE reports SET status='resolved',resolved_by=?,resolved_at=?,note=? WHERE id=?")
    .run(user.id, new Date().toISOString(), note, id);
  audit(ctx, 'resolve', 'report', id, report.status, 'resolved', note);
  return { id, status: 'resolved' };
}

function users({ db, query }) {
  const filter = statusFilter(query, ['active', 'disabled'], 'u.status');
  const keyword = text(query.get('keyword') || '', '关键词', 120);
  let from = 'users u WHERE 1=1' + filter.sql;
  if (keyword) {
    from += ' AND (instr(lower(u.username),lower(?)) OR instr(lower(u.nickname),lower(?)))';
    filter.params.push(keyword, keyword);
  }
  return list(db, query, {
    fields: authorFields + ', u.status', from, params: filter.params, order: 'u.created_at DESC,u.id DESC'
  }, row => ({ ...publicUser(row), status: row.status }));
}

function changeAccount(ctx, id) {
  const { db, body, user, revokeSessions } = ctx;
  const next = choice(body.status, ['active', 'disabled'], '账号状态');
  const note = text(body.note, '处理说明', 500);
  const account = db.prepare('SELECT role,status FROM users WHERE id=?').get(id);
  if (!account) fail(404, '用户不存在');
  if (id === user.id || account.role === 'admin') fail(403, '不能从此处停用管理员账号');
  if (account.status !== next) {
    db.prepare('UPDATE users SET status=?, updated_at=? WHERE id=?').run(next, new Date().toISOString(), id);
    if (next === 'disabled') revokeSessions?.(id);
    audit(ctx, next === 'disabled' ? 'disable' : 'enable', 'user', id, account.status, next, note);
  }
  return { id, status: next };
}

function feedback({ db, query }, reviews) {
  const table = reviews ? 'tool_reviews' : 'comments';
  const filter = statusFilter(query, ['published', 'hidden'], 'm.status');
  return list(db, query, {
    fields: `m.id, m.body, m.status, c.id AS targetId, c.type AS targetType, m.created_at AS createdAt,
      ${reviews ? 'm.rating,' : ''} ${authorFields}`,
    from: `${table} m JOIN users u ON u.id=m.author_id JOIN contents c ON c.id=m.content_id
      WHERE m.deleted_at IS NULL AND c.deleted_at IS NULL AND c.status!='draft'` + filter.sql,
    params: filter.params, order: 'm.created_at DESC, m.rowid DESC'
  }, row => ({
    id: row.id, body: row.body, author: publicUser(row), status: row.status, ...(reviews ? { rating: row.rating } : {}),
    targetType: row.targetType, targetId: row.targetId, createdAt: row.createdAt
  }));
}

function moderate(ctx, id, action) {
  const { db, body, user } = ctx;
  const note = text(body.note, '审核说明', 500);
  if (body.targetType === 'aiCandidate') {
    const result = reviewTool(ctx, id, action);
    audit(ctx, action, 'aiCandidate', id, 'pending', result.status, note);
    return result;
  }
  const type = choice(body.targetType, [...types, 'comment', 'review'], '审核类型');
  const table = type === 'comment' ? 'comments' : type === 'review' ? 'tool_reviews' : null;
  const item = table
    ? db.prepare(`SELECT m.status,m.author_id,c.type,c.id FROM ${table} m JOIN contents c ON c.id=m.content_id
        WHERE m.id=? AND m.deleted_at IS NULL AND c.deleted_at IS NULL AND c.status!='draft'`).get(id)
    : db.prepare("SELECT status,author_id,type,id FROM contents WHERE id=? AND type=? AND deleted_at IS NULL AND status!='draft'").get(id, type);
  if (!item) fail(404, '审核对象不存在');
  const [expected, next, message] = {
    approve: ['pending', 'published', '审核通过'],
    reject: ['pending', 'rejected', '未通过审核'],
    hide: ['published', 'hidden', '已下架'],
    restore: ['hidden', 'published', '已恢复']
  }[action];
  if (item.status !== expected) fail(409, '当前状态不允许此操作');
  const now = new Date().toISOString();
  if (table) {
    db.prepare(`UPDATE ${table} SET status=?,updated_at=? WHERE id=?`).run(next, now, id);
  } else {
    db.prepare(`UPDATE contents SET status=?,updated_at=?,moderation_note=?,
      published_at=CASE WHEN ?='approve' THEN ? ELSE published_at END WHERE id=?`).run(next, now, note, action, now, id);
  }
  audit(ctx, action, type, id, item.status, next, note);
  const label = type === 'comment' ? '评论' : type === 'review' ? '工具评价' : '内容';
  notify(db, item.author_id, user, item.type, item.id, '你的' + label + message);
  return { id, status: next };
}

function handleAdmin(ctx) {
  const { db, path, query, user, method } = ctx;
  requireUser(user);
  if (user.role !== 'admin') fail(403, '仅管理员可访问');
  if (path === '/admin/ai-candidates') return candidates(ctx);
  if (method === 'GET') {
    if (path === '/admin/insights') return adminInsights(ctx);
    if (path === '/admin/contents') return contentList(ctx, undefined, 'admin');
    if (path === '/admin/users') return users(ctx);
    if (path === '/admin/reports') return reports(ctx);
    if (path === '/admin/comments' || path === '/admin/reviews') return feedback(ctx, path === '/admin/reviews');
    if (path === '/admin/logs') {
      return list(db, query, {
        fields: `id, COALESCE(actor_id, 'local-operator') AS actorId, action, target_type AS targetType, target_id AS targetId,
          before_status AS beforeStatus, after_status AS afterStatus, note, created_at AS createdAt`,
        from: 'moderation_logs', order: 'created_at DESC, rowid DESC'
      });
    }
  }
  const account = path.match(/^\/admin\/users\/([^/]+)$/);
  if (method === 'PATCH' && account) return changeAccount(ctx, account[1]);
  const report = path.match(/^\/admin\/reports\/([^/]+)\/resolve$/);
  if (method === 'POST' && report) return resolve(ctx, report[1]);
  const moderation = path.match(/^\/admin\/moderation\/([^/]+)\/(approve|reject|hide|restore)$/);
  if (method === 'POST' && moderation) return moderate(ctx, moderation[1], moderation[2]);
}

module.exports = { handleAdmin };
