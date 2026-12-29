const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author, reader } = require('./fixture');
const { initCommunity } = require('../src/community');
const { transaction } = require('../src/community/common');

const requirement = {
  title: '为公益站点设计活动页面', body: '需要适配平板和手机。', category: '网站建设',
  tags: ['前端'], publish: true
};

function denied(status, action) {
  assert.throws(action, error => error.status === status && !!error.message);
}

function range(item) {
  return [item.budget, item.budgetMax];
}

test('#5 单价、面议和区间可发布及编辑，单独修改其他字段时保留上限', t => {
  const { post, guest, view } = fixture(t);
  const draft = post('POST', '/requirements', { title: '公益设计稿', budget: 3500, budgetMax: 7500 });
  const path = '/requirements/' + draft.id;
  assert.deepEqual(range(draft), [3500, 7500]);
  post('PATCH', path, { category: requirement.category, body: requirement.body });
  assert.deepEqual(range(post('POST', path + '/publish')), [3500, 7500]);
  assert.deepEqual(range(guest('GET', '/home').requirements[0]), [3500, 7500]);
  assert.deepEqual(range(guest('GET', '/requirements').items[0]), [3500, 7500]);
  denied(403, () => view('PATCH', path, { budget: 1, budgetMax: 2 }));
  assert.deepEqual(range(post('PATCH', path, { budgetMax: 8000 })), [3500, 8000]);
  assert.deepEqual(range(post('PATCH', path, { budget: 6000 })), [6000, 6000]);
  assert.deepEqual(range(post('PATCH', path, { budget: 0 })), [0, 0]);
  assert.deepEqual(range(post('PATCH', path, { budget: 1, budgetMax: 1_000_000_000 })), [1, 1_000_000_000]);
  assert.deepEqual(range(guest('GET', path)), [1, 1_000_000_000]);
  assert.deepEqual(range(post('POST', '/requirements', requirement)), [0, 0]);
});

test('#5 拒绝非法上下限，写入失败不改变原预算或创建多余草稿', t => {
  const { post, guest } = fixture(t);
  const item = post('POST', '/requirements', { ...requirement, budget: 200, budgetMax: 650 });
  const path = '/requirements/' + item.id;
  for (const fields of [
    { budget: 501, budgetMax: 500 }, { budget: 0, budgetMax: 1 }, { budget: 1, budgetMax: 0 },
    ...[null, '520', -1, 20.5, false, 1_000_000_001].flatMap(value => [{ budget: value }, { budget: 100, budgetMax: value }])
  ]) {
    denied(400, () => post('POST', '/requirements', { ...requirement, ...fields }));
    denied(400, () => post('PATCH', path, fields));
  }
  denied(400, () => post('POST', '/requirements', { ...requirement, budgetMax: 300 }));
  denied(400, () => post('PATCH', path, { budgetMax: 100 }));
  assert.deepEqual(range(guest('GET', path)), [200, 650]);
  assert.equal(post('GET', '/search?mine=1').total, 1);
});

test('#5 预算以闭区间相交，单侧条件及面议沿用旧版金额 0 语义', t => {
  const { post, guest } = fixture(t);
  const create = data => post('POST', '/requirements', { ...requirement, ...data }).id;
  const negotiable = create({ budget: 0 });
  const single = create({ budget: 1000 });
  const spread = create({ budget: 2000, budgetMax: 6000 });
  post('POST', '/blogs', requirement);
  for (const [filter, expected] of [
    ['minBudget=6000', [spread]], ['minBudget=6001', []], ['maxBudget=999', [negotiable]],
    ['minBudget=1000&maxBudget=2000', [single, spread]], ['minBudget=1001&maxBudget=1999', []],
    ['minBudget=3000&maxBudget=4000', [spread]], ['minBudget=1&maxBudget=8000', [single, spread]],
    ['minBudget=0&maxBudget=0', [negotiable]], ['minBudget=0', [negotiable, single, spread]]
  ]) {
    for (const route of ['/requirements', '/search']) {
      const found = guest('GET', route + '?tag=前端&' + filter);
      assert.deepEqual(found.items.map(it => it.id).sort(), [...expected].sort(), filter);
    }
  }
});

test('#5 #6 旧库升级可重复执行，保留旧单价、面议、互动、消息和新数据', t => {
  const { db, post, view, guest } = fixture(t);
  const one = post('POST', '/requirements', { ...requirement, budget: 890 });
  const free = post('POST', '/requirements', { ...requirement, budget: 0 });
  const path = '/requirements/' + one.id;
  view('POST', '/interactions/favorites', { targetType: 'requirement', targetId: one.id, active: true });
  view('POST', path + '/responses', { body: '可协作' });
  // Recreate the pre-upgrade tables in the isolated in-memory database.
  db.exec('DROP TABLE IF EXISTS requirement_watches');
  if (db.prepare("SELECT 1 FROM pragma_table_info('contents') WHERE name='budget_max'").get()) {
    db.exec('ALTER TABLE contents DROP COLUMN budget_max');
  }
  if (db.prepare("SELECT 1 FROM pragma_table_info('notifications') WHERE name='kind'").get()) {
    db.exec('ALTER TABLE notifications DROP COLUMN kind');
  }
  db.exec("CREATE TRIGGER fail_upgrade BEFORE UPDATE ON contents BEGIN SELECT RAISE(ABORT,'模拟迁移失败'); END");
  assert.throws(() => transaction(db, () => initCommunity(db)), /模拟迁移失败/);
  assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('contents') WHERE name='budget_max'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='requirement_watches'").get(), undefined);
  db.exec('DROP TRIGGER fail_upgrade');
  initCommunity(db);
  assert.deepEqual(range(guest('GET', path)), [890, 890]);
  assert.deepEqual(range(guest('GET', '/requirements/' + free.id)), [0, 0]);
  assert.equal(view('GET', '/users/me/watching').total, 0);
  assert.equal(view('GET', '/users/me/favorites').total, 1);
  assert.equal(post('GET', '/notifications').unread, 1);
  post('PATCH', path, { budget: 800, budgetMax: 950 });
  view('POST', path + '/watch', { active: true });
  initCommunity(db);
  assert.deepEqual(range(guest('GET', '/requirements?minBudget=900').items[0]), [800, 950]);
  assert.equal(view('GET', '/users/me/watching').total, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('#6 需求关注与收藏、作者关注及响应分开，分页仅返回本人可见的需求', t => {
  const { post, view, manage, guest } = fixture(t);
  const item = post('POST', '/requirements', requirement);
  const path = '/requirements/' + item.id;
  const list = '/users/me/watching';
  denied(401, () => guest('POST', path + '/watch', { active: true }));
  denied(401, () => guest('GET', list));
  denied(400, () => view('POST', path + '/watch', { active: 'false' }));
  const blog = post('POST', '/blogs', requirement);
  denied(404, () => view('POST', '/requirements/' + blog.id + '/watch', { active: true }));
  const draft = post('POST', '/requirements', { ...requirement, publish: false });
  denied(404, () => view('POST', '/requirements/' + draft.id + '/watch', { active: true }));
  const watch = active => view('POST', path + '/watch', { active }).active;
  assert.equal(watch(true), true);
  assert.equal(watch(true), true);
  assert.equal(view('GET', list).total, 1);
  assert.equal(manage('GET', list + '?userId=' + reader.id).total, 0);
  assert.equal(post('GET', list).total, 0);
  assert.equal(guest('GET', path).watching, false);
  assert.equal(view('GET', path).watching, true);
  assert.equal(view('GET', '/requirements').items[0].watching, true);
  assert.equal(view('GET', '/users/me/favorites').total, 0);
  assert.equal(view('GET', '/users/me/following').total, 0);
  assert.equal(view('GET', '/users/me/responses').total, 0);
  view('POST', '/interactions/favorites', { targetType: 'requirement', targetId: item.id, active: true });
  view('POST', '/interactions/follows', { targetId: author.id, active: true });
  const second = post('POST', '/requirements', { ...requirement, title: '第二个项目' });
  view('POST', '/requirements/' + second.id + '/watch', { active: true });
  assert.equal(view('GET', list + '?pageSize=1').items[0].id, second.id);
  assert.equal(view('GET', list + '?pageSize=1&page=2').items[0].id, item.id);
  assert.equal(watch(false), false);
  assert.equal(watch(false), false);
  assert.equal(view('GET', path).watching, false);
  assert.equal(view('GET', path).favorited, true);
  assert.equal(view('GET', '/users/' + author.id).following, true);
  post('POST', path + '/close');
  assert.equal(view('GET', '/notifications').total, 0);
});

test('#6 实际变更才通知每个有效关注者一次，非作者不能更改状态', t => {
  const { post, view, manage } = fixture(t);
  const item = post('POST', '/requirements', requirement);
  const path = '/requirements/' + item.id;
  for (const client of [view, manage]) client('POST', path + '/watch', { active: true });
  denied(403, () => view('PATCH', path, { stage: 'completed' }));
  post('PATCH', path, { budget: 5000, stage: 'open' });
  assert.equal(view('GET', '/notifications').total, 0);
  const change = post('PATCH', path, { stage: 'discussing' });
  assert.equal(post('PATCH', path, { stage: 'discussing' }).updatedAt, change.updatedAt);
  for (const client of [view, manage]) {
    const notices = client('GET', '/notifications');
    assert.equal(notices.total, 1);
    assert.equal(notices.items[0].targetType, 'requirement');
    assert.equal(notices.items[0].targetId, item.id);
    assert.match(notices.items[0].message, /沟通中/);
  }
  manage('PATCH', '/admin/users/' + reader.id, { status: 'disabled' });
  post('POST', path + '/close');
  post('POST', path + '/close');
  manage('PATCH', '/admin/users/' + reader.id, { status: 'active' });
  assert.equal(view('GET', '/notifications').total, 1);
  assert.equal(manage('GET', '/notifications').total, 2);
  assert.match(manage('GET', '/notifications').items[0].message, /已关闭/);
  assert.equal(post('GET', '/notifications').total, 0);
});

test('#6 作者关注自己的需求后，每次阶段变更与其他关注者各收到一条通知', t => {
  const { post, view } = fixture(t);
  const item = post('POST', '/requirements', requirement);
  const path = '/requirements/' + item.id;
  post('POST', path + '/watch', { active: true });
  post('POST', path + '/watch', { active: true });
  view('POST', path + '/watch', { active: true });
  post('PATCH', path, { stage: 'discussing' });
  post('PATCH', path, { stage: 'discussing' });
  for (const client of [post, view]) {
    const messages = client('GET', '/notifications');
    assert.equal(messages.total, 1);
    assert.equal(messages.items[0].targetId, item.id);
    assert.match(messages.items[0].message, /沟通中/);
  }
  post('POST', path + '/watch', { active: false });
  post('POST', path + '/close');
  assert.equal(post('GET', '/notifications').total, 1);
  assert.equal(view('GET', '/notifications').total, 2);
});

test('#6 需求下架、作者停用、转为草稿和删除后，关注列表与阶段通知均不可见', t => {
  const { post, view, manage } = fixture(t);
  const item = post('POST', '/requirements', requirement);
  const path = '/requirements/' + item.id;
  view('POST', path + '/watch', { active: true });
  post('PATCH', path, { stage: 'completed' });
  const notification = view('GET', '/notifications').items[0];
  assert.match(notification.message, /已完成/);
  const assertPrivate = () => {
    denied(404, () => view('GET', path));
    denied(404, () => view('POST', path + '/watch', { active: true }));
    assert.equal(view('GET', '/users/me/watching?mine=1').total, 0);
    assert.equal(view('GET', '/notifications').total, 0);
    assert.equal(view('GET', '/notifications?unread=1').unread, 0);
    denied(404, () => view('POST', '/notifications/' + notification.id + '/read'));
    view('POST', '/notifications/read-all');
  };
  const moderate = action => manage('POST', '/admin/moderation/' + item.id + '/' + action, { targetType: 'requirement' });
  moderate('hide');
  assertPrivate();
  moderate('restore');
  assert.equal(view('GET', '/notifications').unread, 1);
  manage('PATCH', '/admin/users/' + author.id, { status: 'disabled' });
  assertPrivate();
  manage('PATCH', '/admin/users/' + author.id, { status: 'active' });
  post('PATCH', path, { publish: false });
  assertPrivate();
  post('POST', path + '/publish');
  assert.equal(view('GET', '/users/me/watching').total, 1);
  assert.equal(view('GET', '/notifications').unread, 1);
  post('DELETE', path);
  assertPrivate();
});

test('#6 阶段通知与状态变更同一事务，失败后重试不会漏发或重复', t => {
  const { db, post, view } = fixture(t);
  const item = post('POST', '/requirements', requirement);
  const path = '/requirements/' + item.id;
  view('POST', path + '/watch', { active: true });
  db.exec("CREATE TRIGGER fail_stage BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'测试通知失败'); END");
  assert.throws(() => post('POST', path + '/close'), /测试通知失败/);
  assert.equal(view('GET', path).stage, 'open');
  assert.equal(view('GET', '/notifications').total, 0);
  db.exec('DROP TRIGGER fail_stage');
  post('POST', path + '/close');
  assert.equal(view('GET', '/notifications').unread, 1);
});
