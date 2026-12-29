const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fixture');
const { proposeTool } = require('../src/community/catalog');

const sample = {
  title: '编程助手', category: '辅助编程', tags: ['ai', '测试'], body: '体验详情', publish: true,
  url: 'https://tools.example/app', price: '试用后付费', usageLimits: '每月 10 次',
  pricingUrl: 'https://tools.example/plans', verifiedOn: '2024-01-01'
};

const denied = status => e => e.status === status;

function tool(api, attrs = {}) {
  const item = api.post('POST', '/tools', { ...sample, ...attrs });
  api.manage('POST', '/admin/moderation/' + item.id + '/approve', { targetType: 'tool' });
  return item.id;
}

test('工具费用、用量说明和核对日期随公开审核生效，换链不沿用旧信息', t => {
  const api = fixture(t);
  const { post, view, guest, manage } = api;
  const id = tool(api);
  const path = '/tools/' + id;
  const item = guest('GET', path);
  for (const key of ['price', 'usageLimits', 'pricingUrl', 'verifiedOn']) assert.equal(item[key], sample[key]);
  assert.equal(item.infoStale, true);
  assert.equal(item.linkCheck, null);
  assert.throws(() => view('PATCH', path, { price: '免费' }), denied(403));
  for (const invalid of [{ pricingUrl: 'javascript:bad' }, { verifiedOn: '2099-01-01' },
    { verifiedOn: '2024-02-30' }, { usageLimits: '字'.repeat(201) }, { price: '字'.repeat(81) }]) {
    assert.throws(() => post('PATCH', path, invalid), denied(400));
  }
  const updated = post('PATCH', path, { usageLimits: '可试用 7 天', linkCheck: { status: 'ok' } });
  assert.equal(updated.price, sample.price);
  assert.equal(updated.linkCheck, null);
  assert.equal(updated.status, 'pending');
  assert.throws(() => guest('GET', path), denied(404));
  manage('POST', '/admin/moderation/' + id + '/approve', { targetType: 'tool' });
  assert.equal(guest('GET', path).usageLimits, '可试用 7 天');
  const changed = post('PATCH', path, { url: 'https://tools.example/other' });
  assert.equal(changed.price, '');
  assert.equal(changed.verifiedOn, '');
});

test('来源新增提案审批前出现同 URL 人工条目，应拒绝审批且不重复建档', t => {
  const api = fixture(t);
  const ctx = { db: api.db, user: { id: 'usr3', role: 'admin' } };
  const pending = proposeTool(ctx, { ...sample, summary: '合成来源简介' }, true);
  assert.equal(pending.status, 'new');
  assert.equal(api.guest('GET', '/tools').total, 0);
  const id = tool(api);
  const before = api.guest('GET', '/tools/' + id);
  const logs = api.manage('GET', '/admin/logs').total;
  const candidates = api.manage('GET', '/admin/ai-candidates?status=pending');
  assert.equal(candidates.total, 1);
  assert.equal(candidates.items[0].id, pending.id);
  assert.equal(candidates.items[0].stale, true);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => api.manage('POST', '/admin/moderation/' + pending.id + '/approve', {
      targetType: 'aiCandidate'
    }), denied(409));
  }
  assert.equal(api.guest('GET', '/tools').total, 1);
  assert.deepEqual(api.guest('GET', '/tools/' + id), before);
  assert.equal(api.manage('GET', '/admin/logs').total, logs);
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=pending').total, 1);
});

test('来源在待审期间变化不得覆盖提案，驳回后新资料可审批且保留未提供字段', t => {
  const api = fixture(t);
  const id = tool(api);
  const ctx = { db: api.db, user: { id: 'usr3', role: 'admin' } };
  const first = { url: sample.url, price: '来源第一版', verifiedOn: '2024-02-01' };
  const next = { ...first, price: '来源第二版' };
  const pending = proposeTool(ctx, first, true);
  assert.equal(pending.status, 'update');
  const before = api.manage('GET', '/admin/ai-candidates');
  assert.equal(proposeTool(ctx, next, false).status, 'conflict');
  assert.equal(proposeTool(ctx, next, true).status, 'conflict');
  assert.equal(proposeTool(ctx, first, true).status, 'duplicate');
  assert.deepEqual(api.manage('GET', '/admin/ai-candidates'), before);
  assert.equal(api.guest('GET', '/tools/' + id).price, sample.price);
  api.manage('POST', '/admin/moderation/' + pending.id + '/reject', { targetType: 'aiCandidate' });
  const replacement = proposeTool(ctx, next, true);
  assert.equal(replacement.status, 'update');
  assert.notEqual(replacement.id, pending.id);
  assert.equal(api.guest('GET', '/tools/' + id).price, sample.price);
  api.manage('POST', '/admin/moderation/' + replacement.id + '/approve', { targetType: 'aiCandidate' });
  const item = api.guest('GET', '/tools/' + id);
  assert.equal(item.price, next.price);
  assert.equal(item.verifiedOn, next.verifiedOn);
  assert.equal(item.usageLimits, sample.usageLimits);
  assert.equal(item.pricingUrl, sample.pricingUrl);
  assert.equal(item.body, sample.body);
  assert.equal(item.author.id, 'usr1');
  assert.equal(proposeTool(ctx, next, true).status, 'unchanged');
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=pending').total, 0);
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=rejected').total, 1);
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=approved').total, 1);
});

test('同一核对日来源恢复曾批准的价格时，应生成新的待审变更而非被历史指纹永久拦截', t => {
  const api = fixture(t);
  const id = tool(api);
  const ctx = { db: api.db, user: { id: 'usr3', role: 'admin' } };
  const original = { url: sample.url, price: '来源价格甲', verifiedOn: '2024-02-01' };
  const changed = { ...original, price: '来源价格乙' };
  for (const entry of [original, changed]) {
    const pending = proposeTool(ctx, entry, true);
    assert.equal(pending.status, 'update');
    api.manage('POST', '/admin/moderation/' + pending.id + '/approve', { targetType: 'aiCandidate' });
    assert.equal(api.guest('GET', '/tools/' + id).price, entry.price);
  }
  const restored = proposeTool(ctx, original, true);
  assert.equal(restored.status, 'update', '历史审批记录不能吞掉相对当前公开资料的真实变化');
  assert.equal(api.guest('GET', '/tools/' + id).price, changed.price);
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=pending').total, 1);
  assert.equal(proposeTool(ctx, original, true).status, 'duplicate');
  api.manage('POST', '/admin/moderation/' + restored.id + '/approve', { targetType: 'aiCandidate' });
  assert.equal(api.guest('GET', '/tools/' + id).price, original.price);
  assert.equal(api.guest('GET', '/tools').total, 1);
  assert.equal(api.manage('GET', '/admin/ai-candidates?status=approved').total, 3);
});

test('管理员局部更新价格时保留省略的资料，显式空值可清除可选字段', t => {
  const api = fixture(t);
  const id = tool(api);
  const update = attrs => {
    const candidate = api.manage('POST', '/admin/ai-candidates', { contentId: id, ...attrs });
    api.manage('POST', '/admin/moderation/' + candidate.id + '/approve', { targetType: 'aiCandidate' });
    return api.guest('GET', '/tools/' + id);
  };
  const next = update({ price: '按年收费', title: '不可修改', url: 'https://other.example.test/' });
  for (const key of ['url', 'title', 'pricingUrl', 'usageLimits', 'verifiedOn']) assert.equal(next[key], sample[key]);
  assert.equal(next.price, '按年收费');
  assert.equal(update({ usageLimits: '' }).usageLimits, '');
});

test('AI 目录管理员可提交变更，保留原条目，其他人不可操作，审核记录可追溯', t => {
  const api = fixture(t);
  const { guest, view, manage } = api;
  const id = tool(api);
  const path = '/admin/ai-candidates';
  const body = { contentId: id, price: '按量付费', usageLimits: '每天 50 次', pricingUrl: sample.pricingUrl,
    verifiedOn: new Date().toISOString().slice(0, 10) };
  for (const [request, status] of [[view, 403], [guest, 401]]) {
    assert.throws(() => request('GET', path), denied(status));
    assert.throws(() => request('POST', path, body), denied(status));
  }
  const pending = manage('POST', path, body);
  assert.equal(pending.status, 'pending');
  assert.throws(() => manage('POST', path, body), denied(409));
  assert.equal(guest('GET', '/tools/' + id).price, sample.price);
  const list = manage('GET', path + '?status=pending&pageSize=1');
  assert.equal(list.total, 1);
  assert.equal(list.items[0].current.price, sample.price);
  assert.equal(list.items[0].proposed.price, body.price);
  const route = '/admin/moderation/' + pending.id + '/approve';
  const approval = { targetType: 'aiCandidate', note: '已核实' };
  assert.throws(() => view('POST', route, approval), denied(403));
  manage('POST', route, approval);
  assert.throws(() => manage('POST', route, approval), denied(409));
  const item = guest('GET', '/tools/' + id);
  assert.equal(item.price, body.price);
  assert.equal(item.infoStale, false);
  assert.equal(item.author.id, 'usr1');
  assert.equal(item.body, sample.body);
  assert.equal(manage('GET', path + '?status=pending').total, 0);
  assert.equal(manage('GET', '/admin/logs').items[0].targetType, 'aiCandidate');
});
