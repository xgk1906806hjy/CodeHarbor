const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, author } = require('./fixture');

const normal = {
  title: '数据库索引实践', summary: '介绍索引选择方法',
  body: '通过查询计划验证索引效果。', category: '开发', tags: ['数据库'], publish: true
};

function concealed(f, item) {
  for (const request of [f.guest, f.view]) {
    for (const path of ['/blogs', '/search?keyword=' + encodeURIComponent(item.title)]) {
      assert.equal(request('GET', path).items.some(row => row.id === item.id), false);
    }
    assert.equal(request('GET', '/home').blogs.some(row => row.id === item.id), false);
    assert.throws(() => request('GET', '/blogs/' + item.id), /内容不存在或已不可见/);
  }
  const own = f.post('GET', '/blogs/' + item.id);
  assert.equal(own.author.id, author.id);
  assert.equal(own.status, item.status);
  return own;
}

test('标题、摘要、标签和正文分别命中待审，正常博客直接发布', t => {
  const f = fixture(t);
  const clean = f.post('POST', '/blogs', normal);
  assert.equal(clean.status, 'published');
  assert.equal(f.guest('GET', '/blogs/' + clean.id).id, clean.id);
  for (const field of ['title', 'summary', 'tags', 'body']) {
    const value = field === 'tags' ? ['刷单返现'] : '合成样本：刷单返现';
    const item = f.post('POST', '/blogs', { ...normal, [field]: value });
    assert.equal(item.status, 'pending', field + ' 应触发审核');
    concealed(f, item);
  }
});

test('命中内容保存草稿仍为草稿，首次发布重新审核', t => {
  const f = fixture(t);
  const draft = f.post('POST', '/blogs', { ...normal, body: '刷单返现', publish: false });
  assert.equal(draft.status, 'draft');
  const saved = f.post('PATCH', '/blogs/' + draft.id, { summary: '刷单返现', publish: false });
  assert.equal(saved.status, 'draft');
  concealed(f, saved);
  const submitted = f.post('POST', '/blogs/' + draft.id + '/publish');
  assert.equal(submitted.status, 'pending');
  concealed(f, submitted);
});

test('已发布博客的普通编辑与显式发布均重新匹配，另存草稿保持草稿', t => {
  const f = fixture(t);
  for (const publish of [undefined, true, false]) {
    const item = f.post('POST', '/blogs', normal);
    assert.equal(item.status, 'published');
    const clean = f.post('PATCH', '/blogs/' + item.id, { summary: '补充索引说明' });
    assert.equal(clean.status, 'published');
    const patch = { body: '刷单返现' };
    if (publish !== undefined) patch.publish = publish;
    const edited = f.post('PATCH', '/blogs/' + item.id, patch);
    assert.equal(edited.status, publish === false ? 'draft' : 'pending');
    concealed(f, edited);
  }
});

test('普通用户不能审核，管理员通过后公开且作者可见审核意见', t => {
  const f = fixture(t);
  const item = f.post('POST', '/blogs', { ...normal, body: '刷单返现' });
  assert.equal(item.status, 'pending');
  concealed(f, item);
  const path = '/admin/moderation/' + item.id + '/approve';
  const body = { targetType: 'blog', note: '人工核验通过' };
  for (const request of [f.post, f.view]) {
    assert.throws(() => request('POST', path, body), /仅管理员可访问/);
    assert.equal(f.post('GET', '/blogs/' + item.id).status, 'pending');
  }
  assert.equal(f.manage('POST', path, body).status, 'published');
  assert.equal(f.post('GET', '/blogs/' + item.id).moderationNote, body.note);
  for (const request of [f.guest, f.view]) {
    const detail = request('GET', '/blogs/' + item.id);
    assert.equal(detail.status, 'published');
    assert.equal(Object.hasOwn(detail, 'moderationNote'), false);
    assert.equal(request('GET', '/blogs').items.some(row => row.id === item.id), true);
    assert.equal(request('GET', '/search?keyword=' + encodeURIComponent(item.title)).items.some(row => row.id === item.id), true);
    assert.equal(request('GET', '/home').blogs.some(row => row.id === item.id), true);
  }
});

test('管理员驳回后保持非公开，作者可见原因，修改重提再次待审', t => {
  const f = fixture(t);
  const item = f.post('POST', '/blogs', { ...normal, summary: '刷单返现' });
  assert.equal(item.status, 'pending');
  const path = '/admin/moderation/' + item.id + '/reject';
  const body = { targetType: 'blog', note: '请删除违规推广内容' };
  assert.throws(() => f.view('POST', path, body), /仅管理员可访问/);
  assert.equal(f.post('GET', '/blogs/' + item.id).status, 'pending');
  assert.equal(f.manage('POST', path, body).status, 'rejected');
  assert.equal(concealed(f, { ...item, status: 'rejected' }).moderationNote, body.note);
  const submitted = f.post('PATCH', '/blogs/' + item.id, { body: '补充说明', publish: true });
  assert.equal(submitted.status, 'pending');
  assert.match(submitted.moderationNote, /摘要/);
  assert.doesNotMatch(submitted.moderationNote, /请删除违规推广内容/);
  concealed(f, submitted);
});
