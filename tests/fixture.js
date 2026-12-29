const { DatabaseSync } = require('node:sqlite');
const { initCommunity, handleCommunity } = require('../src/community');

const author = { id: 'usr1', username: 'Author', role: 'user' };
const reader = { id: 'usr2', username: 'Reader', role: 'user' };
const admin = { id: 'usr3', username: 'Admin', role: 'admin' };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE users(
    id TEXT PRIMARY KEY, username TEXT, nickname TEXT, role TEXT, status TEXT DEFAULT 'active',
    avatar TEXT DEFAULT '', skills TEXT DEFAULT '[]', bio TEXT DEFAULT '', website TEXT DEFAULT '',
    created_at TEXT, updated_at TEXT, email TEXT, password_hash TEXT
  )`);
  for (const user of [author, reader, admin]) {
    db.prepare('INSERT INTO users(id,username,nickname,role,created_at) VALUES(?,?,?,?,?)')
      .run(user.id, user.username, user === reader ? '路过的读者' : user.username, user.role, new Date().toISOString());
  }
  initCommunity(db);
  function as(user) {
    return (method, uri, body, extra) => {
      const { pathname: path, searchParams: query } = new URL(uri, 'http://localhost');
      return handleCommunity({ db, user, method, path, query, body, ...extra });
    };
  }
  return { db, post: as(author), view: as(reader), manage: as(admin), guest: as(null) };
}

module.exports = { fixture, author, reader, admin };
