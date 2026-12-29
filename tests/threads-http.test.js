const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { withServer } = require('./threads-server');

async function account(origin, username) {
  const registration = await fetch(origin + '/api/v1/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email: username + '@example.test', password: randomUUID() })
  });
  assert.equal(registration.status, 201);
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const { user } = (await registration.json()).data;
  return async (method, route, body, expected = 200, key) => {
    const headers = { Cookie: cookie, 'Content-Type': 'application/json', 'X-CodeHarbor-User': user.id };
    if (key) headers['Idempotency-Key'] = key;
    const response = await fetch(origin + '/api/v1' + route, { method, headers, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, expected, method + ' ' + route + ' ' + result.message);
    if (expected >= 400) assert.equal(result.data, null);
    return result.data;
  };
}

test('#10 HTTP 并发重试只写一次，隐藏或删除后不能从幂等缓存读回回复', () => withServer(async origin => {
  const post = await account(origin, 'owner');
  const view = await account(origin, 'reader');
  const manage = await account(origin, 'moderator');
  const item = await post('POST', '/requirements', {
    title: '开发协作站', category: '社区', body: '分享经验', publish: true
  }, 201);
  const target = { targetType: 'requirement', targetId: item.id };
  const root = await post('POST', '/comments', { ...target, body: '征集建议' }, 201);
  const body = { ...target, parentId: root.id, body: '补充 @owner @OWNER @moderator @reader' };
  const key = randomUUID();
  const reply = (status = 201) => view('POST', '/comments', body, status, key);
  const [first, second] = await Promise.all([reply(), reply()]);
  assert.deepEqual(first, second);
  await view('POST', '/comments', { ...body, body: '其他内容' }, 409, key);
  const replies = '/comments?' + new URLSearchParams({ ...target, rootId: root.id });
  assert.equal((await post('GET', replies)).total, 1);
  for (const client of [post, manage]) {
    const notes = await client('GET', '/notifications');
    assert.equal(notes.unread, 1);
    assert.equal(notes.items[0].commentId, first.id);
  }
  assert.equal((await view('GET', '/notifications')).unread, 0);
  const moderate = action => manage('POST', '/admin/moderation/' + root.id + '/' + action, { targetType: 'comment' });
  await moderate('hide');
  await reply(404);
  await post('GET', replies, undefined, 404);
  assert.equal((await manage('GET', '/notifications')).unread, 0);
  await moderate('restore');
  assert.deepEqual(await reply(), first);
  assert.equal((await manage('GET', '/notifications')).unread, 1);
  await post('DELETE', '/comments/' + root.id);
  await reply(404);
  assert.equal((await manage('GET', '/notifications')).unread, 0);
}));

test('#12 评价创建重试不能读到已下架工具、隐藏或撤回的评价', () => withServer(async origin => {
  const owner = await account(origin, 'owner');
  const reader = await account(origin, 'reader');
  const admin = await account(origin, 'moderator');
  const tool = await owner('POST', '/tools', {
    title: '排版助手', url: 'https://example.test/', body: '文字排版', category: '编辑', publish: true
  }, 201);
  const moderate = (id, targetType, action) => admin('POST', '/admin/moderation/' + id + '/' + action, { targetType });
  await moderate(tool.id, 'tool', 'approve');
  const key = randomUUID();
  const retry = status => reader('POST', '/tools/' + tool.id + '/reviews', { rating: 4, body: '好用' }, status, key);
  const result = await retry(201);
  assert.deepEqual(await retry(201), result);
  await moderate(tool.id, 'tool', 'hide');
  await retry(404);
  await moderate(tool.id, 'tool', 'restore');
  await moderate(result.id, 'review', 'hide');
  await retry(404);
  await moderate(result.id, 'review', 'restore');
  assert.deepEqual(await retry(201), result);
  await reader('DELETE', '/reviews/' + result.id);
  await retry(404);
}));
