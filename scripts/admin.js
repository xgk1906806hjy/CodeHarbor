const { existsSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('../src/database');
const { transaction } = require('../src/community/common');
const { revokeSessions } = require('../src/auth');

function grantAdmin(dir, username) {
  if (!existsSync(join(dir, 'codeharbor.sqlite'))) throw new Error('请先运行服务并注册账号');
  const db = openDatabase(dir);
  try {
    transaction(db, () => {
      const user = db.prepare("SELECT * FROM users WHERE username=? AND status='active' AND password_hash<>''").get(username);
      if (!user) throw new Error('不存在该可用注册账号');
      if (user.role === 'admin') return;
      const now = new Date().toISOString();
      db.prepare("UPDATE users SET role='admin', updated_at=? WHERE id=?").run(now, user.id);
      revokeSessions(db, user.id);
      db.prepare("INSERT INTO moderation_logs VALUES(?, NULL, 'grant-admin', 'user', ?, 'user', 'admin', '本地维护命令', ?)")
        .run(randomUUID(), user.id, now);
    });
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('用法 npm run admin -- 已核对的用户名');
    grantAdmin(resolve(process.env.CODEHARBOR_DATA_DIR || join(__dirname, '../.runtime')), process.argv[2]);
    console.log('已授予管理员权限，请重新登录');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { grantAdmin };
