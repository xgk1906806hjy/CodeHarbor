const { randomUUID } = require('node:crypto');

const types = ['blog', 'tool', 'requirement'];
const statuses = ['draft', 'pending', 'published', 'hidden', 'rejected'];
const stages = ['open', 'discussing', 'completed', 'closed'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function requireUser(user) {
  if (!user) fail(401, '请先登录');
  return user.id;
}

function transaction(db, operation) {
  if (db.isTransaction) return operation();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function text(value, field, max, required = false) {
  if (value === undefined) value = '';
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    fail(400, field + '格式不正确');
  }
  const trimmed = value.trim();
  if (required && !trimmed) fail(400, '请填写' + field);
  if (trimmed.length > max) fail(400, field + '不能超过' + max + '个字符');
  return trimmed;
}

function choice(value, values, field) {
  if (!values.includes(value)) fail(400, field + '无效');
  return value;
}

function date(value, field) {
  if (value === '') return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    fail(400, field + '日期无效');
  }
  return value;
}

function amount(value) {
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000_000) fail(400, '预算须为 0 至 10 亿之间的整数');
  return value;
}

function link(value, field, required = false) {
  const raw = text(value, field, 2048, required);
  if (!raw) return '';
  if (!/^https?:\/\/[^/\s]/i.test(raw) || /[\s\\]/.test(raw) || !URL.canParse(raw)) {
    fail(400, field + '需使用有效的 HTTP 或 HTTPS 地址');
  }
  const parsed = new URL(raw);
  if (!parsed.hostname || parsed.username || parsed.password || parsed.href.length > 2048) {
    fail(400, field + '地址无效');
  }
  return parsed.href;
}

function pageOptions(query) {
  const page = query.get('page') ?? '1';
  const pageSize = query.get('pageSize') ?? '20';
  if (!/^[1-9]\d{0,8}$/.test(page) || !/^[1-9]\d{0,2}$/.test(pageSize) || Number(pageSize) > 100) {
    fail(400, '页码应为正整数，每页 1 至 100 条');
  }
  return { page: Number(page), pageSize: Number(pageSize) };
}

// Only parameter values originate from requests. Callers supply fixed SQL fragments.
function list(db, query, { fields, from, order, params = [], fieldParams = [], orderParams = [] }, map) {
  const { page, pageSize } = pageOptions(query);
  const { total } = db.prepare('SELECT COUNT(*) AS total FROM ' + from).get(...params);
  const rows = db.prepare('SELECT ' + fields + ' FROM ' + from + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
    .all(...fieldParams, ...params, ...orderParams, pageSize, (page - 1) * pageSize);
  return { items: map ? rows.map(map) : rows, page, pageSize, total };
}

const authorFields = 'u.id AS user_id, u.username, u.nickname, u.avatar, u.skills, u.bio, u.website, u.role, u.created_at AS joined_at';

function publicUser(row) {
  return {
    id: row.user_id, username: row.username, nickname: row.nickname || row.username,
    avatar: row.avatar, skills: JSON.parse(row.skills || '[]'), bio: row.bio, website: row.website,
    role: row.role, createdAt: row.joined_at
  };
}

function findUser(db, id) {
  const row = db.prepare('SELECT ' + authorFields + " FROM users u WHERE u.id = ? AND u.status = 'active'").get(id);
  if (!row) fail(404, '用户不存在');
  return publicUser(row);
}

function notify(db, userId, actor, targetType, targetId, message, commentId = null) {
  if (userId === actor.id) return;
  db.prepare(`INSERT INTO notifications (id,user_id,target_type,target_id,message,created_at,comment_id,actor_id)
    VALUES (?,?,?,?,?,?,?,?)`).run(randomUUID(), userId, targetType, targetId, message,
    new Date().toISOString(), commentId, actor.id);
}

module.exports = {
  types, statuses, stages, fail, requireUser, transaction, text, choice, date, amount, link, list, pageOptions,
  authorFields, publicUser, findUser, notify
};
