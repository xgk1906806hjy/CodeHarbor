const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { initCommunity } = require('./community');
const { seedCommunity, seedAiTools } = require('./community/seed');
const { transaction } = require('./community/common');

function importUsers(db, file) {
  if (!fs.existsSync(file)) return;
  const users = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(users)) throw new Error('旧版账号文件格式错误，未执行迁移');
  const insert = db.prepare('INSERT INTO users(id,username,email,nickname,password_salt,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)');
  for (const u of users) {
    if (!u?.id || !u.username || !u.email || !u.createdAt ||
        !/^[a-f0-9]{32}$/.test(u.passwordSalt) || !/^[a-f0-9]{128}$/.test(u.passwordHash)) {
      throw new Error('旧版账号记录不完整，已中止迁移');
    }
    insert.run(u.id, u.username, u.email.toLowerCase(), u.username, u.passwordSalt, u.passwordHash, u.createdAt, u.createdAt);
  }
}

function openDatabase(dataDir, seed = false) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'codeharbor.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version > 3) throw new Error('数据库版本高于当前服务，请升级应用');
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          nickname TEXT NOT NULL DEFAULT '',
          bio TEXT NOT NULL DEFAULT '',
          avatar TEXT NOT NULL DEFAULT '',
          skills TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(skills)),
          website TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
          password_salt TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS sessions (
          digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_account ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS resets (
          digest TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id), expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS request_keys (
          user_id TEXT NOT NULL REFERENCES users(id), key TEXT NOT NULL,
          fingerprint TEXT NOT NULL, result TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(user_id,key)
        );
        CREATE INDEX IF NOT EXISTS request_expiry ON request_keys(expires_at);
      `);
      initCommunity(db);
      if (version === 0) {
        importUsers(db, path.join(dataDir, 'auth-users.json'));
        if (seed) {
          const now = new Date().toISOString();
          db.prepare("INSERT INTO users(id,username,email,nickname,bio,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
            .run('harbor-editor', 'codeharbor.editor', 'editor@codeharbor.invalid', '码境编辑部', '整理开发者的经验、工具和协作机会。', now, now);
          seedCommunity(db, 'harbor-editor');
        }
      }
      if (seed && db.prepare("SELECT 1 FROM users WHERE id='harbor-editor' AND password_hash=''").get()) {
        seedAiTools(db, 'harbor-editor');
      }
      if (version < 3) db.exec('PRAGMA user_version=3');
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openDatabase };
