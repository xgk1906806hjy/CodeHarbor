const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader, admin } = require('./fixture');
const { initCommunity } = require('../src/community');

const blog = { title: '讨论区测试', body: '欢迎交流', category: '社区', publish: true };
const denied = (status, fn) => assert.throws(fn, { status });
const ids = page => page.items.map(row => row.id);
const notices = client => client('GET', '/notifications?unread=1');

function discussion(t) {
  const clients = fixture(t);
  const { post, guest } = clients;
  const target = { targetType: 'blog', targetId: post('POST', '/blogs', blog).id };
  const path = '/comments?' + new URLSearchParams(target);
  const comment = (client, body, parentId) => client('POST', '/comments', { ...target, body, parentId });
  const page = (extra = '') => guest('GET', path + extra);
  const stats = () => guest('GET', '/blogs/' + target.targetId).stats.comments;
  return { ...clients, target, path, comment, page, stats };
}

test('#10 根评论、回复和回复的回复分别稳定分页，通知可定位到所在页', t => {
  const { db, comment, page, stats, post, view, manage, path, target } = discussion(t);
  const roots = Array.from({ length: 5 }, (_, i) => comment(view, '问题 ' + i).id);
  const branch = '&rootId=' + roots[0];
  const replies = [comment(post, '答案', roots[0]).id];
  for (let i = 1; i < 7; i++) replies.push(comment(manage, '追问 ' + i, replies.at(-1)).id);
  comment(view, '另一楼', roots[2]);
  db.exec("UPDATE comments SET created_at='2026-12-29T00:00:00.000Z'");
  const collect = (key, n) => Array.from({ length: n }, (_, i) => page(key + '&pageSize=2&page=' + (i + 1))).flatMap(ids);
  assert.equal(page().total, 5);
  assert.equal(page().commentCount, 13);
  assert.deepEqual(collect('', 3), roots.toReversed());
  assert.equal(page(branch).total, 7);
  assert.deepEqual(collect(branch, 4), replies.toReversed());
  assert.equal(page().items.at(-1).replyCount, 7);
  assert.equal(page().items.at(-1).parentId, null);
  const second = page(branch).items.at(-2);
  assert.equal(second.parentId, replies[0]);
  assert.equal(second.rootId, roots[0]);
  assert.deepEqual(second.replyTo, { id: author.id, username: author.username });
  assert.equal(page(branch).items.at(-1).replyTo.id, reader.id);
  assert.equal(stats(), 13);
  assert.equal(view('GET', path + branch).items[0].liked, false);
  const focus = '&pageSize=2&focusId=' + replies[0];
  assert.equal(page(focus).page, 3);
  assert.equal(page(focus).focusRootId, roots[0]);
  assert.equal(page(branch + focus).page, 4);
  assert.ok(ids(page(branch + focus)).includes(replies[0]));
  denied(404, () => page('&rootId=' + roots[2] + focus));
  denied(404, () => page('&rootId=' + replies[2]));
  denied(400, () => page(branch + '&page=0'));
  assert.equal(post('GET', '/blogs/' + target.targetId).stats.views, 1);
});

test('#10 仅已加载的同一详情切换评论参数时局部刷新，直达和跨页均保留完整阅读', async () => {
  const { isCommentNavigation } = await import('../public/comments.js');
  const { parseRoute } = await import('../public/shared.js');
  const article = parseRoute('#blog/one');
  const opened = parseRoute('#blog/one?thread=root&replies=2');
  assert.equal(isCommentNavigation(article, opened), true);
  assert.equal(isCommentNavigation(opened, article), true);
  assert.equal(isCommentNavigation(opened, parseRoute('#blog/one?comments=3')), true);
  assert.equal(isCommentNavigation(opened, parseRoute('#blog/one?comment=reply')), true);
  assert.equal(isCommentNavigation(opened, opened), false);
  assert.equal(isCommentNavigation(parseRoute('#notifications'), opened), false);
  assert.equal(isCommentNavigation(parseRoute('#blog/two'), opened), false);
  assert.equal(isCommentNavigation(opened, parseRoute('#blog/one?thread=root&responses=2')), false);
  assert.equal(isCommentNavigation(opened, parseRoute('#blog/one?thread=root&replies=2&replyCursor=cursor')), true);
  assert.equal(isCommentNavigation(article, parseRoute('#blog/one?commentCursor=cursor')), true);
});

for (const replies of [false, true]) {
  for (const change of ['新增', '删除', '隐藏', '停用']) {
    test('#10 ' + (replies ? '楼内' : '根评论') + '在翻页前' + change + '，双向游标不重复或跳过边界', t => {
      const { db, comment, page, post, view, manage } = discussion(t);
      const rootId = replies ? comment(post, '楼主').id : undefined;
      const initial = Array.from({ length: 7 }, (_, i) => comment(i === 5 ? view : post, '原始 ' + i, rootId).id).reverse();
      db.exec("UPDATE comments SET created_at='2000-01-01T00:00:00.000Z'");
      const scope = '&pageSize=2' + (rootId ? '&rootId=' + rootId : '');
      const seek = cursor => page(scope + '&cursor=' + cursor);
      const first = page(scope);
      assert.deepEqual(ids(first), initial.slice(0, 2));
      const anchor = initial[1];
      let newest;
      if (change === '新增') newest = comment(post, '新发', rootId).id;
      if (change === '删除') view('DELETE', '/comments/' + anchor);
      if (change === '隐藏') manage('POST', '/admin/moderation/' + anchor + '/hide', { targetType: 'comment' });
      if (change === '停用') manage('PATCH', '/admin/users/' + reader.id, { status: 'disabled' });
      const second = seek(first.nextCursor);
      assert.deepEqual(ids(second), initial.slice(2, 4));
      assert.equal(second.total, newest ? 8 : 6);
      assert.deepEqual(ids(seek(first.nextCursor)), ids(second));
      const third = seek(second.nextCursor);
      const last = seek(third.nextCursor);
      assert.deepEqual([second, third, last].flatMap(ids), initial.slice(2));
      assert.equal(last.nextCursor, null);
      assert.deepEqual(ids(seek(third.prevCursor)), ids(second));
      const previous = seek(second.prevCursor);
      assert.deepEqual(ids(previous), newest ? initial.slice(0, 2) : [initial[0]]);
      if (newest) assert.deepEqual(ids(seek(previous.prevCursor)), [newest]);
      else assert.equal(previous.prevCursor, null);
      assert.deepEqual(ids(seek(previous.nextCursor)), ids(second));
    });
  }
}

test('#10 游标限定所属内容和根评论，拒绝畸形输入，不绕过可见性和定位权限', t => {
  const { page, post, comment, manage } = discussion(t);
  const root = comment(post, '楼主').id;
  const otherRoot = comment(post, '另一楼').id;
  for (let i = 0; i < 3; i++) comment(post, '回复 ' + i, root);
  const branch = '&pageSize=1&rootId=' + root;
  const cursor = page(branch).nextCursor;
  assert.ok(cursor);
  for (const value of ['', '??', 'abc', 'a'.repeat(2048), Buffer.from('[]').toString('base64url')]) {
    denied(400, () => page(branch + '&cursor=' + value));
  }
  denied(400, () => page('&cursor=' + cursor));
  denied(400, () => page('&rootId=' + otherRoot + '&cursor=' + cursor));
  denied(400, () => page(branch + '&page=0&cursor=' + cursor));
  denied(400, () => page(branch + '&focusId=' + root + '&cursor=' + cursor));
  const other = post('POST', '/blogs', blog);
  const rootCursor = page('&pageSize=1').nextCursor;
  denied(400, () => post('GET', '/comments?targetType=blog&targetId=' + other.id + '&cursor=' + rootCursor));
  manage('POST', '/admin/moderation/' + root + '/hide', { targetType: 'comment' });
  denied(404, () => page(branch + '&cursor=' + cursor));
});

test('#10 游标另一侧全部隐藏时返回空结果，保留当前可见总数', t => {
  const { page, post, comment, manage } = discussion(t);
  const first = comment(post, '旧条目').id;
  const second = comment(post, '新条目').id;
  const next = page('&pageSize=1').nextCursor;
  const previous = page('&pageSize=1&cursor=' + next).prevCursor;
  for (const [id, cursor] of [[first, next], [second, previous]]) {
    const moderate = action => manage('POST', '/admin/moderation/' + id + '/' + action, { targetType: 'comment' });
    moderate('hide');
    const stale = page('&pageSize=1&cursor=' + cursor);
    assert.deepEqual(stale.items, []);
    assert.equal(stale.total, 1);
    assert.equal(stale.nextCursor, null);
    assert.equal(stale.prevCursor, null);
    moderate('restore');
  }
});

test('#10 仅可回复同一公开内容的有效父级，拒绝越权与无效输入', t => {
  const { db, comment, guest, post, view, page, target } = discussion(t);
  const root = comment(post, '根').id;
  const other = post('POST', '/blogs', blog);
  const stranger = post('POST', '/comments', { ...target, targetId: other.id, body: '另一篇' }).id;
  denied(401, () => comment(guest, '游客回复', root));
  denied(404, () => comment(view, '串楼', stranger));
  denied(404, () => page('&rootId=' + stranger));
  denied(404, () => page('&focusId=' + stranger));
  denied(404, () => comment(view, '不存在', 'no-such-id'));
  for (const id of ['', ' ', 3, {}, 'x'.repeat(129)]) denied(400, () => comment(view, '非法父级', id));
  for (const text of [' ', null, 1, 'a'.repeat(2001)]) denied(400, () => comment(view, text, root));
  denied(403, () => view('DELETE', '/comments/' + root));
  denied(404, () => view('POST', '/comments', { ...target, targetType: 'tool', parentId: root, body: '内容类型错误' }));
  assert.equal(db.prepare('SELECT count(*) n FROM comments').get().n, 2);
  assert.equal(notices(post).unread, 0);
});

test('#10 按用户名精确提及，账号和昵称分离，多处重复、身份重合及自提及均去重', t => {
  const { db, comment, post, view, manage, page, target } = discussion(t);
  db.prepare("INSERT INTO users (id,username,role) VALUES ('usr4','张三_01-甲','user')").run();
  const body = '🙂 @reader，@READER！ @Author @admin @张三_01-甲 @路过的读者 @unknown foo@reader.com @@admin @Reader01 <img onerror="bad()">';
  const root = comment(post, body);
  const row = page().items[0];
  assert.equal(row.body, body);
  assert.deepEqual(row.mentions.map(m => m.id), [reader.id, reader.id, author.id, admin.id, 'usr4']);
  assert.deepEqual(row.mentions.map(m => body.slice(m.start, m.end)), ['@reader', '@READER', '@Author', '@admin', '@张三_01-甲']);
  assert.equal(notices(post).unread, 0);
  for (const client of [view, manage]) {
    assert.equal(notices(client).unread, 1);
    const note = notices(client).items[0];
    assert.equal(note.commentId, root.id);
    assert.equal(note.targetId, target.targetId);
    assert.match(note.message, /提到|提及/);
  }
  const reply = comment(view, '@Author @AUTHOR @Reader', root.id);
  assert.equal(notices(post).unread, 1);
  assert.match(notices(post).items[0].message, /回复/);
  assert.equal(notices(post).items[0].commentId, reply.id);
  assert.equal(notices(view).unread, 1);
  db.prepare("INSERT INTO users (id,username,role) VALUES ('usr5','unknown','user')").run();
  assert.equal(page().items[0].mentions.length, 5, '历史未知账号不可追溯绑定');
  db.exec("UPDATE users SET status='disabled' WHERE id='usr4'");
  assert.equal(page().items[0].mentions.length, 4);
  comment(post, '@张三_01-甲');
  db.exec("UPDATE users SET status='active' WHERE id='usr4'");
  assert.deepEqual(page().items[0].mentions, []);
  assert.equal(db.prepare("SELECT count(*) n FROM notifications WHERE user_id='usr4'").get().n, 1);
});

test('#10 隐藏、停用和删除祖先联动子树、点赞举报、评论计数与通知权限', t => {
  const { db, comment, post, view, manage, page, stats, path } = discussion(t);
  const root = comment(post, '起点').id;
  const parent = comment(view, '讨论').id;
  const middle = comment(view, '第一级', root).id;
  const child = comment(manage, '第二级 @Author @Reader', middle).id;
  const branch = '&rootId=' + root;
  const like = () => post('POST', '/interactions/likes', { targetType: 'comment', targetId: child, active: true });
  const report = () => post('POST', '/reports', { targetType: 'comment', targetId: child, reason: '示例举报' });
  const moderate = action => manage('POST', '/admin/moderation/' + middle + '/' + action, { targetType: 'comment' });
  assert.equal(like().count, 1);
  assert.equal(like().count, 1);
  assert.equal(post('GET', path + branch).items[0].liked, true);
  assert.equal(report().status, 'open');
  denied(409, report);
  denied(403, () => post('POST', '/admin/moderation/' + middle + '/hide', { targetType: 'comment' }));
  const note = notices(post).items.find(n => n.commentId === child);
  assert.ok(note);
  const blocked = () => {
    assert.equal(page(branch).total, 0);
    assert.equal(page().items.at(-1).replyCount, 0);
    denied(404, () => page('&focusId=' + child));
    denied(404, () => comment(post, '不可回复', child));
    denied(404, like);
    denied(404, report);
    assert.equal(notices(manage).unread, 0);
    assert.ok(!post('GET', '/notifications').items.some(n => n.id === note.id));
    denied(404, () => post('POST', '/notifications/' + note.id + '/read'));
  };
  moderate('hide');
  blocked();
  assert.equal(stats(), 2);
  assert.deepEqual(ids(manage('GET', '/admin/comments?status=hidden')), [middle]);
  post('POST', '/notifications/read-all');
  moderate('restore');
  assert.equal(stats(), 4);
  assert.equal(page(branch).items[0].likes, 1);
  assert.ok(ids(notices(post)).includes(note.id));
  db.exec("UPDATE users SET status='disabled' WHERE id='usr2'");
  blocked();
  assert.equal(stats(), 1);
  db.exec("UPDATE users SET status='active' WHERE id='usr2'");
  assert.equal(stats(), 4);
  view('DELETE', '/comments/' + middle);
  blocked();
  assert.deepEqual(ids(page()), [parent, root]);
  post('DELETE', '/comments/' + root);
  denied(404, () => page(branch));
  denied(404, () => comment(view, '已删除', root));
});

test('#10 内容和作者不可见时，评论、回复及其通知在读写时均重新校验', t => {
  const { db, comment, page, view, post, manage, target } = discussion(t);
  const root = comment(view, '讨论').id;
  const child = comment(post, '回复 @Admin', root).id;
  const check = () => {
    denied(404, () => page());
    denied(404, () => page('&rootId=' + root));
    denied(404, () => comment(view, '不可见', child));
    for (const client of [view, manage]) {
      assert.equal(notices(client).unread, 0);
      assert.equal(client('GET', '/notifications').total, 0);
    }
  };
  const moderate = action => manage('POST', '/admin/moderation/' + target.targetId + '/' + action, { targetType: 'blog' });
  moderate('hide');
  check();
  moderate('restore');
  assert.equal(notices(view).unread, 1);
  db.exec("UPDATE users SET status='disabled' WHERE id='usr1'");
  check();
  db.exec("UPDATE users SET status='active' WHERE id='usr1'");
  post('PATCH', '/blogs/' + target.targetId, { publish: false });
  check();
  post('PATCH', '/blogs/' + target.targetId, { publish: true });
  assert.equal(notices(manage).unread, 1);
  post('DELETE', '/blogs/' + target.targetId);
  check();
});

test('#10 超过千层的回复按根平铺，中间两个祖先独立隐藏与恢复', t => {
  const { db, comment, page, post, manage, target, stats } = discussion(t);
  const root = comment(post, '根').id;
  const insert = db.prepare("INSERT INTO comments (id,author_id,content_id,parent_id,root_id,body,created_at,updated_at) VALUES (?,'usr1',?,?,?,'测试','2026-12-29','2026-12-29')");
  for (let i = 1; i <= 1200; i++) insert.run('r' + i, target.targetId, i === 1 ? root : 'r' + (i - 1), root);
  const branch = '&rootId=' + root;
  const moderate = (id, action) => manage('POST', '/admin/moderation/' + id + '/' + action, { targetType: 'comment' });
  assert.equal(page(branch).total, 1200);
  assert.equal(stats(), 1201);
  moderate('r100', 'hide');
  moderate('r400', 'hide');
  assert.equal(stats(), 100);
  assert.equal(page(branch).total, 99);
  denied(404, () => comment(post, '不可见', 'r1200'));
  moderate('r100', 'restore');
  assert.equal(page(branch).total, 399);
  moderate('r400', 'restore');
  assert.equal(comment(post, '继续讨论', 'r1200').rootId, root);
  assert.equal(stats(), 1202);
});

test('#10 提及通知失败时整条回复回滚', t => {
  const { db, comment, post, view, page, manage } = discussion(t);
  const root = comment(post, '根').id;
  db.exec("CREATE TRIGGER reject_mention BEFORE INSERT ON notifications WHEN NEW.user_id='usr3' BEGIN SELECT RAISE(ABORT,'通知失败'); END");
  assert.throws(() => comment(view, '回复 @Admin', root), /通知失败/);
  assert.equal(page().items[0].replyCount, 0);
  assert.equal(notices(post).total, 0);
  assert.equal(notices(manage).total, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM comment_mentions').get().n, 0);
});

test('#10 增量升级保持旧评论为根、旧通知可读，重复初始化保留新关联', t => {
  const { db, comment, post, view, page, target } = discussion(t);
  db.exec('DROP VIEW IF EXISTS visible_comments; DROP TABLE IF EXISTS comment_mentions;');
  db.exec('DROP TABLE notifications; DROP TABLE comments;');
  db.exec("CREATE TABLE comments(id TEXT PRIMARY KEY, content_id TEXT, author_id TEXT, body TEXT, status TEXT DEFAULT 'published', created_at TEXT, updated_at TEXT, deleted_at TEXT)");
  db.exec("CREATE TABLE notifications(id TEXT PRIMARY KEY,user_id TEXT,target_type TEXT,target_id TEXT,message TEXT,created_at TEXT,read_at TEXT,kind TEXT DEFAULT 'activity')");
  db.prepare("INSERT INTO comments VALUES('old',?,'usr2','历史评论 @Author','published','2025','2025',NULL)").run(target.targetId);
  db.prepare("INSERT INTO notifications(id,user_id,target_type,target_id,message,created_at) VALUES ('old-note','usr1','blog',?,'历史通知','2025')").run(target.targetId);
  initCommunity(db);
  assert.equal(page().items[0].rootId, null);
  assert.deepEqual(page().items[0].mentions, []);
  const reply = comment(post, '补充 @Reader', 'old');
  initCommunity(db);
  assert.equal(page().items[0].replyCount, 1);
  assert.deepEqual(ids(page('&rootId=old')), [reply.id]);
  assert.equal(notices(view).unread, 1);
  assert.deepEqual(ids(notices(post)), ['old-note']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
