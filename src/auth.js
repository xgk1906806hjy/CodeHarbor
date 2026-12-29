const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { fail, requireUser, text, link, transaction } = require('./community/common');
const { imageLink } = require('./media');

const scrypt = promisify(crypto.scrypt);
const lifetime = 7 * 24 * 3600;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const random = () => crypto.randomBytes(32).toString('hex');

function account(row) {
  return {
    id: row.id, username: row.username, email: row.email, role: row.role, nickname: row.nickname || row.username,
    avatar: row.avatar, bio: row.bio, skills: JSON.parse(row.skills), website: row.website, createdAt: row.created_at
  };
}

function sessionId(request) {
  const token = /(?:^|;\s*)codeharbor_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '');
  return token && digest(token[1]);
}

function sessionUser(db, request) {
  const id = sessionId(request);
  if (!id) return null;
  const row = db.prepare("SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.digest=? AND s.expires_at>? AND u.status='active'").get(id, Date.now());
  return row ? account(row) : null;
}

function revokeSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
  db.prepare('DELETE FROM resets WHERE user_id=?').run(userId);
}

function setSession(ctx, row) {
  const { db, request, response, secure } = ctx;
  const old = sessionId(request);
  if (old) db.prepare('DELETE FROM sessions WHERE digest=?').run(old);
  const token = row ? random() : '';
  if (row) {
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), row.id, Date.now() + lifetime * 1000);
  }
  response.setHeader('Set-Cookie', 'codeharbor_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
    (row ? lifetime : 0) + (secure ? '; Secure' : ''));
  return row ? { user: account(row) } : { ok: true };
}

function emailAddress(value) {
  const email = text(value, '邮箱', 254, true).toLowerCase();
  if (!/^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[^\s@<>,;:"\\]+$/.test(email)) fail(400, '邮箱格式不正确');
  return email;
}

async function newPassword(value) {
  if (typeof value !== 'string' || value.length < 6 || value.length > 128) fail(400, '密码需为 6 到 128 位');
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(value, salt, 64)).toString('hex') };
}

async function register(ctx) {
  const { db, body } = ctx;
  const username = text(body.username, '用户名', 24, true);
  if (!/^[\w\u4e00-\u9fa5-]{2,24}$/.test(username)) fail(400, '用户名限 2 到 24 位中文、字母、数字、下划线或连字符');
  const email = emailAddress(body.email);
  const { salt, hash } = await newPassword(body.password);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // Only the isolated test harness passes adminEmail. CLI deployment uses an offline role command.
  const role = ctx.adminEmail && email === ctx.adminEmail ? 'admin' : 'user';
  return transaction(db, () => {
    if (db.prepare('SELECT 1 FROM users WHERE username=? OR email=?').get(username, email)) fail(409, '用户名或邮箱已被使用');
    db.prepare('INSERT INTO users (id,username,email,nickname,role,password_salt,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, username, email, username, role, salt, hash, now, now);
    return setSession(ctx, db.prepare('SELECT * FROM users WHERE id=?').get(id));
  });
}

async function login(ctx) {
  const { db, body } = ctx;
  const identifier = text(body.identifier, '用户名或邮箱', 254, true).toLowerCase();
  if (typeof body.password !== 'string' || !body.password || body.password.length > 128) fail(400, '密码格式不正确');
  const row = db.prepare('SELECT * FROM users WHERE username=? OR email=?').get(identifier, identifier);
  const actual = await scrypt(body.password, row?.password_salt || random(), 64);
  const expected = Buffer.from(row?.password_hash || '00'.repeat(64), 'hex');
  if (!crypto.timingSafeEqual(actual, expected) || !row?.password_hash) fail(401, '账号或密码不正确');
  // Check again after the async password operation in case of a reset or account suspension.
  const current = db.prepare("SELECT * FROM users WHERE id=? AND status='active' AND password_hash=?").get(row.id, row.password_hash);
  if (!current) fail(401, '账号或密码不正确');
  return setSession(ctx, current);
}

function profile(ctx) {
  const { db, user, body } = ctx;
  const id = requireUser(user);
  const value = key => Object.hasOwn(body, key) ? body[key] : user[key];
  const nickname = text(value('nickname'), '昵称', 32, true);
  const bio = text(value('bio'), '简介', 500);
  const avatar = imageLink(ctx, 'avatar', value('avatar'), '头像');
  const website = link(value('website'), '个人网站');
  const skills = value('skills');
  if (!Array.isArray(skills) || skills.length > 20) fail(400, '最多可添加 20 项技能');
  const tags = [...new Set(skills.map(skill => text(skill, '技能', 30, true)))];
  db.prepare('UPDATE users SET nickname=?,bio=?,avatar=?,website=?,skills=?,updated_at=? WHERE id=?')
    .run(nickname, bio, avatar, website, JSON.stringify(tags), new Date().toISOString(), id);
  return { user: account(db.prepare('SELECT * FROM users WHERE id=?').get(id)) };
}

async function forgot({ db, body, deliverReset }) {
  const email = emailAddress(body.email);
  if (!deliverReset) fail(503, '暂未配置重置邮件服务');
  const row = db.prepare("SELECT id FROM users WHERE email=? AND password_hash<>'' AND status='active'").get(email);
  if (row) {
    const token = random();
    const expiresAt = Date.now() + 15 * 60 * 1000;
    db.prepare('INSERT OR REPLACE INTO resets VALUES(?,?,?)').run(digest(token), row.id, expiresAt);
    try {
      await deliverReset({ email, token, expiresAt });
    } catch {
      db.prepare('DELETE FROM resets WHERE digest=?').run(digest(token));
      console.error('重置邮件投递失败，请检查邮件配置');
    }
  }
  return { ok: true };
}

async function reset(ctx) {
  const { db, body } = ctx;
  const invalid = () => fail(400, '重置码无效或已过期');
  if (typeof body.token !== 'string' || !/^[a-f0-9]{64}$/.test(body.token)) invalid();
  const { salt, hash } = await newPassword(body.password);
  return transaction(db, () => {
    const row = db.prepare("SELECT r.user_id FROM resets r JOIN users u ON u.id=r.user_id WHERE digest=? AND expires_at>? AND u.status='active'").get(digest(body.token), Date.now());
    if (!row) invalid();
    db.prepare('UPDATE users SET password_salt=?,password_hash=?,updated_at=? WHERE id=?').run(salt, hash, new Date().toISOString(), row.user_id);
    revokeSessions(db, row.user_id);
    return setSession(ctx, null);
  });
}

function handleAuth(ctx) {
  switch (ctx.method + ' ' + ctx.path) {
    case 'POST /auth/register': return register(ctx);
    case 'POST /auth/login': return login(ctx);
    case 'POST /auth/logout': return setSession(ctx, null);
    case 'GET /auth/me': requireUser(ctx.user); return { user: ctx.user };
    case 'PATCH /users/me': return profile(ctx);
    case 'POST /auth/forgot-password': return forgot(ctx);
    case 'POST /auth/reset-password': return reset(ctx);
    default: fail(404, '接口不存在');
  }
}

module.exports = { handleAuth, sessionUser, revokeSessions, digest };
