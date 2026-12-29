const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./fixture');

function data(result) {
  assert.ok(result, '处理器应返回结果');
  return result.data ?? result;
}

function create(post, overrides = {}) {
  const item = data(post('POST', '/blogs', {
    title: '标签检索回归文章',
    category: '前端',
    body: '这是一篇用于验证字面检索的公开文章。',
    publish: true,
    tags: ['DOM', 'UI'],
    ...overrides
  }));
  assert.ok(item.id, '文章应创建成功');
  assert.equal(item.status, 'published');
  return item;
}

function search(guest, params) {
  const result = data(guest('GET', '/search?' + new URLSearchParams(params)));
  assert.ok(Array.isArray(result.items), '搜索应返回列表');
  return result.items.map(item => item.id);
}

test('短关键词不匹配标签 JSON 的逗号和方括号', t => {
  const {post, guest} = fixture(t);
  const item = create(post);
  for (const keyword of [',', '[', ']']) {
    assert.equal(search(guest, {keyword}).includes(item.id), false, keyword);
  }
});

test('带引号、反斜杠的长关键词按实际文本检索，不能跨标签命中', t => {
  const { post, guest } = fixture(t);
  create(post);
  const literal = create(post, { tags: ['A"B', 'A\\B'] });
  const inText = create(post, { body: '这里包含 "DOM" 字面内容' });
  for (const keyword of ['A"B', 'A\\B']) {
    assert.deepEqual(search(guest, { keyword }), [literal.id]);
  }
  assert.deepEqual(search(guest, { keyword: '"DOM"' }), [inText.id]);
  assert.deepEqual(search(guest, { keyword: 'M","U' }), []);
  assert.deepEqual(search(guest, { keyword: '["DOM' }), []);
});

test('正文和真实标签中的特殊字符仍按字面命中', t => {
  const {post, guest} = fixture(t);
  const plain = create(post);
  const symbols = [',', '[', ']'];
  const cases = symbols.map(symbol => ({
    symbol,
    body: create(post, {body: '正文包含字面符号' + symbol + '用于检索。'}),
    tag: create(post, {tags: ['UI' + symbol]})
  }));
  for (const {symbol, body, tag} of cases) {
    const ids = search(guest, {keyword: symbol});
    assert.equal(ids.includes(plain.id), false);
    assert.equal(ids.includes(body.id), true);
    assert.equal(ids.includes(tag.id), true);
    for (const other of cases.filter(entry => entry.symbol !== symbol)) {
      assert.equal(ids.includes(other.body.id), false);
      assert.equal(ids.includes(other.tag.id), false);
    }
    assert.deepEqual(search(guest, {tag: 'UI' + symbol}), [tag.id]);
  }
});

test('技术标签检索与精确筛选保持正常且编辑更新索引', t => {
  const {post, guest} = fixture(t);
  const item = create(post);
  const partial = create(post, {tags: ['GUIDOMX']});
  for (const keyword of ['UI', 'DOM']) {
    const ids = search(guest, {keyword});
    assert.equal(ids.includes(item.id), true);
    assert.equal(ids.includes(partial.id), true);
    assert.deepEqual(search(guest, {tag: keyword}), [item.id]);
  }
  const indexed = create(post, {tags: ['oldsearchtoken']});
  assert.deepEqual(search(guest, {keyword: 'oldsearchtoken'}), [indexed.id]);
  assert.deepEqual(search(guest, {keyword: 'newsearchtoken'}), []);
  const updated = data(post('PATCH', '/blogs/' + indexed.id, {tags: ['newsearchtoken']}));
  assert.equal(updated.id, indexed.id);
  assert.deepEqual(updated.tags, ['newsearchtoken']);
  assert.deepEqual(search(guest, {keyword: 'oldsearchtoken'}), []);
  assert.deepEqual(search(guest, {keyword: 'newsearchtoken'}), [indexed.id]);
});
