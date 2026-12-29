const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader, admin } = require('./fixture');

// 仅在当前用例的内存数据库中构造公开候选，不依赖博客审核功能。
function candidate(f, type, id, options = {}) {
  const data = {
    authorId: admin.id, category: '开发', tags: ['通用'],
    summary: '清晰说明用途与使用条件', body: '说明使用步骤、示例及适用限制。',
    time: new Date(Date.now() - 3600000).toISOString(), ...options
  };
  f.db.prepare(`INSERT INTO contents
    (id,type,author_id,title,summary,body,category,tags,status,url,created_at,updated_at,published_at)
    VALUES (?,?,?,?,?,?,?,?,'published',?,?,?,?)`).run(
    id, type, data.authorId, '合成内容 ' + id, data.summary, data.body,
    data.category, JSON.stringify(data.tags), type === 'tool' ? 'https://example.com/' + id : '',
    data.time, data.time, data.time
  );
  return id;
}

function ids(request, type) {
  const home = request('GET', '/home');
  assert.ok(Array.isArray(home[type === 'blog' ? 'blogs' : 'tools']));
  return home[type === 'blog' ? 'blogs' : 'tools'].map(item => item.id);
}

function ahead(order, first, second) {
  assert.ok(order.includes(first), '推荐应包含 ' + first);
  assert.ok(order.includes(second), '推荐应包含 ' + second);
  assert.ok(order.indexOf(first) < order.indexOf(second), first + ' 应排在 ' + second + ' 前');
}

function interaction(f, user, action, type, id, time) {
  f.db.prepare(`INSERT INTO interactions(user_id,action,target_type,target_id,created_at)
    VALUES (?,?,?,?,?)`).run(user.id, action, type, id, time);
}

function publicShape(request, type) {
  const allowed = new Set([
    'id', 'type', 'title', 'summary', 'body', 'category', 'tags', 'author', 'status',
    'createdAt', 'updatedAt', 'publishedAt', 'stats', 'liked', 'favorited', 'responded',
    'coverUrl', 'url', 'sourceUrl', 'platform', 'language', 'iconUrl'
  ]);
  const items = request('GET', '/home')[type === 'blog' ? 'blogs' : 'tools'];
  for (const item of items) {
    for (const key of Object.keys(item)) assert.ok(allowed.has(key), '不应公开私有推荐字段：' + key);
  }
}

test('博客和工具随发布时间衰减，历史互动不能永久压过新内容', t => {
  const f = fixture(t);
  const now = Date.now();
  const recent = new Date(now - 3600000).toISOString();
  const ancient = new Date(now - 20 * 365 * 86400000).toISOString();
  for (const type of ['blog', 'tool']) {
    const a = candidate(f, type, type + '-a', { time: recent });
    const b = candidate(f, type, type + '-b', { time: ancient });
    ahead(ids(f.guest, type), a, b);
    f.db.prepare('UPDATE contents SET published_at=? WHERE id=?').run(ancient, a);
    f.db.prepare('UPDATE contents SET published_at=? WHERE id=?').run(recent, b);
    ahead(ids(f.guest, type), b, a);
    interaction(f, reader, 'likes', type, a, ancient);
    ahead(ids(f.guest, type), b, a);
  }
});

test('固定时间推进后，近期互动奖励到期，同分恢复稳定顺序', t => {
  const now = Date.UTC(2026, 11, 20);
  t.mock.timers.enable({ apis: ['Date'], now });
  const f = fixture(t);
  const day = 86400000;
  const time = new Date(now - 12 * day).toISOString();
  const a = candidate(f, 'blog', 'recent', { time });
  const b = candidate(f, 'blog', 'past', { time });
  interaction(f, reader, 'likes', 'blog', a, new Date(now - day).toISOString());
  interaction(f, reader, 'likes', 'blog', b, new Date(now - 9 * day).toISOString());
  ahead(ids(f.guest, 'blog'), a, b);
  t.mock.timers.tick(7 * day);
  ahead(ids(f.guest, 'blog'), b, a);
});

test('同龄候选的内容质量与互动影响排序，极端浏览量受限幅约束', t => {
  const f = fixture(t);
  const time = new Date(Date.now() - 3600000).toISOString();
  for (const type of ['blog', 'tool']) {
    const rich = candidate(f, type, type + '-rich', { time });
    const thin = candidate(f, type, type + '-thin', { time, summary: '', body: '说明' });
    ahead(ids(f.guest, type), rich, thin);
    f.db.prepare('UPDATE contents SET summary=?,body=? WHERE id=?').run('', '说明', rich);
    f.db.prepare('UPDATE contents SET summary=?,body=? WHERE id=?')
      .run('说明用途、前提与限制', '步骤一：准备输入。步骤二：执行并验证结果。示例与限制均已说明。', thin);
    ahead(ids(f.guest, type), thin, rich);
    f.db.prepare('UPDATE contents SET summary=?,body=? WHERE type=?').run('相同简介', '相同正文', type);
    interaction(f, reader, 'favorites', type, rich, time);
    ahead(ids(f.guest, type), rich, thin);
    f.db.prepare('DELETE FROM interactions WHERE target_id=?').run(rich);
    f.db.prepare('UPDATE contents SET views=?,published_at=? WHERE id=?')
      .run(Number.MAX_SAFE_INTEGER, new Date(Date.now() - 365 * 86400000).toISOString(), rich);
    f.db.prepare('UPDATE contents SET views=? WHERE id=?').run(Number.MAX_SAFE_INTEGER - 1, thin);
    ahead(ids(f.guest, type), thin, rich);
  }
});

test('游客与新用户冷启动稳定，非公开及停用作者内容排除，无候选返回空列表', t => {
  const f = fixture(t);
  for (const type of ['blog', 'tool']) assert.deepEqual(ids(f.guest, type), []);
  const time = new Date(Date.now() - 3600000).toISOString();
  for (const type of ['blog', 'tool']) {
    const keep = candidate(f, type, type + '-keep', { time });
    for (const status of ['draft', 'pending', 'rejected', 'hidden']) {
      const id = candidate(f, type, type + '-' + status, { time });
      f.db.prepare('UPDATE contents SET status=?,views=1000000 WHERE id=?').run(status, id);
    }
    const deleted = candidate(f, type, type + '-deleted', { time });
    f.db.prepare('UPDATE contents SET deleted_at=?,views=1000000 WHERE id=?').run(time, deleted);
    candidate(f, type, type + '-disabled', { time, authorId: author.id });
    f.db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(author.id);
    for (const request of [f.guest, f.view, f.manage]) {
      assert.deepEqual(ids(request, type), [keep]);
    }
    f.db.prepare("UPDATE contents SET status='hidden' WHERE id=?").run(keep);
    for (const request of [f.guest, f.view]) assert.deepEqual(ids(request, type), []);
  }
});

test('关注作者影响两个推荐列表，不同用户排序隔离且取关后恢复游客排序', t => {
  const f = fixture(t);
  const time = new Date(Date.now() - 3600000).toISOString();
  const pairs = [];
  for (const type of ['blog', 'tool']) {
    const a = candidate(f, type, type + '-author', { time, authorId: author.id });
    const b = candidate(f, type, type + '-admin', { time });
    pairs.push({ type, a, b, baseline: ids(f.guest, type) });
    assert.deepEqual(ids(f.view, type), ids(f.guest, type));
  }
  interaction(f, reader, 'follows', 'user', author.id, time);
  interaction(f, author, 'follows', 'user', admin.id, time);
  for (const { type, a, b, baseline } of pairs) {
    for (let repeat = 0; repeat < 2; repeat++) {
      ahead(ids(f.view, type), a, b);
      ahead(ids(f.post, type), b, a);
      assert.deepEqual(ids(f.guest, type), baseline);
    }
    publicShape(f.view, type);
    publicShape(f.post, type);
  }
  f.db.prepare("DELETE FROM interactions WHERE action='follows'").run();
  for (const { type, baseline } of pairs) {
    assert.deepEqual(ids(f.view, type), baseline);
    assert.deepEqual(ids(f.post, type), baseline);
  }
});

test('近期点赞收藏的公开历史按分类或标签影响推荐，私有历史无效且用户互不影响', t => {
  const f = fixture(t);
  const time = new Date(Date.now() - 3600000).toISOString();
  for (const type of ['blog', 'tool']) {
    for (const action of ['likes', 'favorites']) {
      for (const dimension of ['category', 'tags']) {
        // 每轮仅清理本用例的内存合成数据，保持候选数不超过首页容量。
        f.db.prepare('DELETE FROM interactions').run();
        f.db.prepare('DELETE FROM contents').run();
        const matching = value => dimension === 'category'
          ? { category: value, tags: [] } : { category: '开发', tags: [value] };
        const a = candidate(f, type, 'candidate-a', { time, ...matching('甲类') });
        const b = candidate(f, type, 'candidate-b', { time, ...matching('乙类') });
        const ha = candidate(f, type, 'history-a', { time, ...matching('甲类') });
        const hb = candidate(f, type, 'history-b', { time, ...matching('乙类') });
        interaction(f, reader, action, type, ha, time);
        interaction(f, author, action, type, hb, time);
        const baseline = ids(f.guest, type);
        for (let repeat = 0; repeat < 2; repeat++) {
          ahead(ids(f.view, type), a, b);
          ahead(ids(f.post, type), b, a);
          assert.deepEqual(ids(f.guest, type), baseline);
        }
        for (const request of [f.guest, f.view, f.post]) {
          publicShape(request, type);
          const items = request('GET', '/home')[type === 'blog' ? 'blogs' : 'tools'];
          for (const item of items.filter(row => row.id === a || row.id === b)) {
            assert.equal(item.liked, false);
            assert.equal(item.favorited, false);
          }
          const otherHistory = items.find(row => row.id === (request === f.view ? hb : ha));
          assert.ok(otherHistory);
          assert.equal(otherHistory.liked, false);
          assert.equal(otherHistory.favorited, false);
        }
        f.db.prepare("UPDATE contents SET status='hidden' WHERE id IN (?,?)").run(ha, hb);
        const withoutHistory = ids(f.guest, type);
        assert.deepEqual(ids(f.view, type), withoutHistory);
        assert.deepEqual(ids(f.post, type), withoutHistory);
        assert.equal(withoutHistory.includes(ha), false);
        assert.equal(withoutHistory.includes(hb), false);
      }
    }
  }
});
