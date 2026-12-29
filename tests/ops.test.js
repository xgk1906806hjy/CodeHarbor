const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase } = require('../src/database');
const { handleCommunity } = require('../src/community');
const { transfer } = require('../scripts/database');
const { report } = require('../scripts/load');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'codeharbor-ops-'));
  const source = join(dir, 'codeharbor.sqlite');
  const archive = join(dir, 'snapshot 1.sqlite');
  const target = join(dir, 'restore 1');
  const restored = join(target, 'codeharbor.sqlite');
  const db = openDatabase(dir, true);
  t.after(() => {
    db.close();
    if (existsSync(target)) {
      rmSync(restored, { force: true });
      rmdirSync(target);
    }
    rmSync(archive + '-wal', { force: true });
    rmSync(archive, { force: true });
    rmSync(source + '-wal', { force: true });
    rmSync(source + '-shm', { force: true });
    rmSync(source, { force: true });
    rmdirSync(dir);
  });
  return { db, source, archive, target, restored };
}

function addMedia(db, blog) {
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  const id = randomUUID();
  const data = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const hash = createHash('sha256').update(data).digest('hex');
  db.prepare('INSERT INTO media (id,owner_id,kind,digest,width,height,data,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, blog.author_id, 'cover', hash, 1, 1, data, new Date().toISOString());
  db.prepare('INSERT INTO content_media (content_id, media_id) VALUES (?,?)').run(blog.id, id);
  db.prepare('UPDATE contents SET cover_url=? WHERE id=?').run('/api/v1/media/' + id + '.webp', blog.id);
  return { id, data };
}

test('在线备份固定 WAL 快照，隔离恢复校验用户、正文、互动、审核、图片与需求关注', async t => {
  const { db, source, archive, target, restored } = fixture(t);
  db.exec('PRAGMA wal_autocheckpoint=0');
  const blog = db.prepare("SELECT * FROM contents WHERE type='blog' LIMIT 1").get();
  const requirement = db.prepare("SELECT id FROM contents WHERE type='requirement' LIMIT 1").get();
  const media = addMedia(db, blog);
  const admin = { id: randomUUID(), username: 'moderator', role: 'admin' };
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users(id,username,email,role,created_at) VALUES (?,?,?,?,?)')
    .run(admin.id, admin.username, 'moderator@example.test', admin.role, now);
  db.prepare('INSERT INTO requirement_watches(content_id,user_id,created_at) VALUES (?,?,?)')
    .run(requirement.id, admin.id, now);
  const post = (path, body) => handleCommunity({ db, user: admin, method: 'POST', path, body });
  const item = { targetType: 'blog', targetId: blog.id };
  post('/interactions/favorites', { ...item, active: true });
  const root = post('/comments', { ...item, body: '演练评论' });
  post('/comments', { ...item, parentId: root.id, body: '回复 @moderator' });
  const tool = db.prepare("SELECT id,url FROM contents WHERE type='tool' AND title='ChatGPT'").get();
  post('/tools/' + tool.id + '/reviews', { rating: 5, body: '综合体验' });
  post('/admin/ai-candidates', { contentId: tool.id, price: '模拟价格' });
  db.prepare('INSERT INTO ai_link_checks VALUES(?,?,?,?)').run(tool.id, tool.url, 'timeout', now);
  post('/tools/' + tool.id + '/visit');
  const report = post('/reports', { ...item, reason: '检查引用' });
  post('/admin/reports/' + report.id + '/resolve', { note: '已核验' });
  assert.ok(existsSync(source + '-wal'));
  const pending = transfer('backup', source, archive);
  db.prepare('UPDATE contents SET body=? WHERE id=?').run('快照开始后的改动', blog.id);
  const snapshot = await pending;
  const before = readFileSync(archive);
  const result = await transfer('restore', archive, target);
  assert.deepEqual(readFileSync(archive), before);
  assert.deepEqual(result.rows, snapshot.rows);
  // FTS5 has WITHOUT ROWID shadow tables. Compare application tables only.
  assert.equal(db.prepare("SELECT type FROM pragma_table_list WHERE name='content_search_idx'").get().type, 'shadow');
  assert.equal(Object.keys(result.rows).some(name => name.startsWith('content_search')), false);
  assert.equal(result.rows.users, 2);
  assert.equal(result.rows.media, 1);
  assert.equal(result.rows.content_media, 1);
  assert.equal(result.rows.requirement_watches, 1);
  for (const table of ['insight_tracking', 'content_daily_views', 'tool_reviews', 'ai_candidates', 'ai_link_checks', 'comment_mentions']) {
    assert.equal(result.rows[table], 1, table);
  }
  assert.equal(result.mediaBytes, media.data.length);
  assert.equal(db.prepare('SELECT body FROM contents WHERE id=?').get(blog.id).body, '快照开始后的改动');
  const copy = new DatabaseSync(restored, { readOnly: true });
  try {
    const get = (path, user = admin) => handleCommunity({ db: copy, user, method: 'GET', path });
    const detail = get('/blogs/' + blog.id, { id: blog.author_id });
    assert.equal(detail.body, blog.body);
    assert.equal(detail.stats.comments, 2);
    assert.equal(get('/tools/' + tool.id).linkCheck.status, 'timeout');
    assert.equal(get('/tools/' + tool.id).stats.rating, 5);
    assert.equal(get('/admin/ai-candidates').items[0].proposed.price, '模拟价格');
    assert.equal(get('/admin/insights').summary.visits, 1);
    assert.equal(get('/admin/insights').queue.catalog, 1);
    assert.equal(detail.stats.favorites, 1);
    assert.equal(get('/users/me/favorites').items[0].id, blog.id);
    assert.equal(get('/admin/reports').items[0].status, 'resolved');
    const log = get('/admin/logs').items[0];
    assert.equal(log.actorId, admin.id);
    assert.equal(log.targetId, report.id);
    assert.equal(log.note, '已核验');
    assert.equal(detail.coverUrl, '/api/v1/media/' + media.id + '.webp');
    assert.deepEqual(Buffer.from(copy.prepare('SELECT data FROM media WHERE id=?').get(media.id).data), media.data);
  } finally {
    copy.close();
  }
  t.diagnostic('V' + result.version + '，' + result.rows.contents + ' 篇内容，' + result.mediaBytes +
    ' 字节图片。备份 ' + snapshot.elapsedMs + ' ms，隔离恢复 ' + result.elapsedMs + ' ms');
});

// Only the disposable database made by fixture() is changed. Reconstruct the V2 layout.
function asVersionTwo(db) {
  db.exec(`DROP VIEW visible_comments;
    DROP TRIGGER record_content_view;
    DROP TRIGGER clear_link_check;
    DROP INDEX comments_thread;
    DROP INDEX comments_parent;
    DROP INDEX comments_author;
    DROP INDEX comments_blocked;
    DROP INDEX disabled_accounts;
    DROP INDEX tools_by_url;
    DROP TABLE comment_mentions;
    DROP TABLE ai_link_checks;
    DROP TABLE ai_candidates;
    DROP TABLE tool_reviews;
    DROP TABLE insight_tracking;
    DROP TABLE content_daily_views;
    ALTER TABLE notifications DROP COLUMN comment_id;
    ALTER TABLE notifications DROP COLUMN actor_id;
    ALTER TABLE comments DROP COLUMN root_id;
    ALTER TABLE comments DROP COLUMN parent_id;
    ALTER TABLE contents DROP COLUMN tool_info;
    PRAGMA user_version=2;`);
}

test('V2 完整快照独立升级，模拟中断回滚后可重试，保留历史评论和累计访问', async t => {
  const { db, source, archive, target, restored } = fixture(t);
  asVersionTwo(db);
  const blog = db.prepare("SELECT id,author_id FROM contents WHERE type='blog' LIMIT 1").get();
  db.prepare("INSERT INTO comments VALUES('legacy',?,?,'原有评论','published','2024','2024',NULL)").run(blog.id, blog.author_id);
  db.prepare('UPDATE contents SET views=123 WHERE id=?').run(blog.id);
  assert.equal((await transfer('backup', source, archive)).version, 2);
  assert.equal((await transfer('restore', archive, target)).version, 2);
  const copy = new DatabaseSync(restored);
  try {
    copy.exec('CREATE TABLE comments_parent (id TEXT)');
    assert.throws(() => openDatabase(target), /comments_parent/);
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(copy.prepare("SELECT 1 FROM pragma_table_info('comments') WHERE name='parent_id'").get(), undefined);
    assert.equal(copy.prepare("SELECT 1 FROM pragma_table_list WHERE name='ai_candidates'").get(), undefined);
    copy.exec('DROP TABLE comments_parent');
  } finally {
    copy.close();
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const upgraded = openDatabase(target);
    try {
      assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 3);
      const comment = upgraded.prepare("SELECT * FROM visible_comments WHERE id='legacy'").get();
      assert.equal(comment.root_id, null);
      assert.equal(comment.parent_id, null);
      assert.equal(comment.body, '原有评论');
      assert.equal(upgraded.prepare('SELECT views FROM contents WHERE id=?').get(blog.id).views, 123);
      assert.equal(upgraded.prepare('SELECT 1 FROM content_daily_views').get(), undefined);
      assert.equal(upgraded.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally {
      upgraded.close();
    }
  }
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
});

test('V1 备份恢复与升级失败可重试，保留预算、全文索引与真实版本号', async t => {
  const { db, source, archive, target } = fixture(t);
  const prices = db.prepare("SELECT id, budget FROM contents WHERE type='requirement' ORDER BY id").all();
  const search = connection => connection.prepare("SELECT rowid FROM content_search WHERE content_search MATCH 'SQLite' ORDER BY rowid").all();
  const hits = search(db);
  assert.ok(hits.length);
  // Only change the isolated copy created by this fixture.
  asVersionTwo(db);
  db.exec(`DROP TABLE content_media;
    DROP TABLE media;
    DROP TABLE requirement_watches;
    ALTER TABLE contents DROP COLUMN budget_max;
    ALTER TABLE notifications DROP COLUMN kind;
    PRAGMA user_version=1;`);
  assert.equal((await transfer('backup', source, archive)).version, 1);
  assert.equal((await transfer('restore', archive, target)).version, 1);
  const copy = new DatabaseSync(join(target, 'codeharbor.sqlite'));
  try {
    copy.exec("CREATE TRIGGER interrupt_upgrade BEFORE UPDATE ON contents BEGIN SELECT RAISE(ABORT,'模拟中断'); END");
    assert.throws(() => openDatabase(target), /模拟中断/);
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(copy.prepare("SELECT 1 FROM pragma_table_list WHERE name IN ('media','content_media','requirement_watches')").get(), undefined);
    assert.deepEqual(search(copy), hits);
    copy.exec('DROP TRIGGER interrupt_upgrade');
  } finally {
    copy.close();
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const upgraded = openDatabase(target);
    try {
      assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 3);
      assert.deepEqual(upgraded.prepare("SELECT id,budget_max AS budget FROM contents WHERE type='requirement' ORDER BY id").all(), prices);
      assert.deepEqual(search(upgraded), hits);
    } finally {
      upgraded.close();
    }
  }
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
});

test('拒绝覆盖原库、既有路径、SQLite 辅助文件，以及校验期间出现的目标', async t => {
  const { source, archive } = fixture(t);
  await assert.rejects(transfer('backup', source, source), /拒绝覆盖/);
  await assert.rejects(transfer('restore', source, source), /拒绝覆盖/);
  await assert.rejects(transfer('backup', source, source + '-journal'), /辅助文件/);
  const pending = transfer('backup', source, archive);
  writeFileSync(archive, 'other', { flag: 'wx' });
  await assert.rejects(pending, /拒绝覆盖/);
  assert.equal(readFileSync(archive, 'utf8'), 'other');
  rmSync(archive);
  writeFileSync(archive + '-wal', 'stale', { flag: 'wx' });
  await assert.rejects(transfer('backup', source, archive), /拒绝覆盖/);
  assert.equal(readFileSync(archive + '-wal', 'utf8'), 'stale');
});

test('拒绝未知版本和外键损坏的数据库，不发布失败副本', async t => {
  const { db, source, archive, target } = fixture(t);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  db.exec('PRAGMA user_version=999');
  await assert.rejects(transfer('backup', source, archive), /版本/);
  assert.equal(existsSync(archive), false);
  db.exec('PRAGMA user_version=' + version + '; PRAGMA foreign_keys=OFF');
  db.prepare('INSERT INTO sessions(digest,user_id,expires_at) VALUES (?,?,?)').run('test', 'missing', 0);
  await assert.rejects(transfer('restore', source, target), /外键/);
  assert.equal(existsSync(target), false);
});

test('全文索引遗漏正文更新时拒绝备份', async t => {
  const { db, source, archive } = fixture(t);
  db.exec("DROP TRIGGER index_edited_content; UPDATE contents SET body='unindexed' WHERE search_id=(SELECT min(search_id) FROM contents)");
  await assert.rejects(transfer('backup', source, archive), /全文索引/);
  assert.equal(existsSync(archive), false);
});

test('图片摘要与 BLOB 不符时拒绝恢复', async t => {
  const { db, source, target } = fixture(t);
  const blog = db.prepare("SELECT * FROM contents WHERE type='blog' LIMIT 1").get();
  const { id } = addMedia(db, blog);
  db.prepare('UPDATE media SET digest=? WHERE id=?').run('0'.repeat(64), id);
  await assert.rejects(transfer('restore', source, target), /媒体内容摘要/);
  assert.equal(existsSync(target), false);
});

test('运维命令只接受显式路径，恢复目录不可复用，负载工具拒绝指定目标', t => {
  const { source, archive, target } = fixture(t);
  const run = (script, ...args) => spawnSync(process.execPath, [join(__dirname, '../scripts', script), ...args], { encoding: 'utf8' });
  assert.equal(run('database.js', 'backup').status, 1);
  const backup = run('database.js', 'backup', source, archive);
  assert.equal(backup.status, 0, backup.stderr);
  const restore = run('database.js', 'restore', archive, target);
  assert.equal(restore.status, 0, restore.stderr);
  assert.deepEqual(JSON.parse(restore.stdout).rows, JSON.parse(backup.stdout).rows);
  assert.equal(run('database.js', 'restore', archive, target).status, 1);
  assert.equal(run('load.js', '--url').status, 1);
});

test('负载报告按路径检查 p95，单个慢接口、错误或吞吐不足均不通过', () => {
  const samples = Array.from({ length: 100 }, (_, index) => ({ route: 'page', ok: true, ms: index + 1 }));
  const result = report(samples, 2000);
  assert.equal(result.passed, true);
  assert.equal(result.requestsPerSecond, 50);
  assert.equal(result.p50Ms, 50);
  assert.equal(result.p95Ms, 95);
  assert.equal(report(samples, 3000).passed, false);
  const slow = report([...samples, { route: 'search', ok: true, ms: 251 }], 2000);
  assert.ok(slow.p95Ms < 250);
  assert.equal(slow.passed, false);
  samples[0].ok = false;
  const error = report(samples, 2000);
  assert.equal(error.errorRate, 0.01);
  assert.equal(error.passed, false);
});
