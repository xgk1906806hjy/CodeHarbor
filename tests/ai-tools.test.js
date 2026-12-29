const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { fixture, author } = require('./fixture');
const { seedAiTools, seedCommunity } = require('../src/community/seed');

test('AI 集合只补齐缺少的工具，保留原有工具、收藏和审核决定', t => {
  const { db, guest, view, manage } = fixture(t);
  seedCommunity(db, author.id);
  seedAiTools(db, author.id);
  const { items, total } = guest('GET', '/tools?tag=AI');
  assert.equal(total, 15);
  assert.equal(new Set(items.map(item => item.url)).size, total);
  assert.equal(guest('GET', '/tools').total, 18);
  for (const item of items) {
    assert.equal(new URL(item.url).protocol, 'https:');
    assert.match(item.iconUrl, /^\/public\/ai\/[a-z0-9-]+\.svg$/);
    assert.ok(existsSync(join(__dirname, '..', item.iconUrl)));
    assert.ok(item.body.includes('试一试'));
  }
  const categories = () => guest('GET', '/categories?type=tool&tag=AI').items.sort();
  assert.deepEqual(categories(), ['对话助手', '编程开发', '搜索研究', '设计创作'].sort());
  const { id } = guest('GET', '/tools?tag=AI&category=编程开发&keyword=cursor').items[0];
  view('POST', '/interactions/favorites', { targetType: 'tool', targetId: id, active: true });
  const favorites = () => view('GET', '/users/me/favorites?tag=AI&type=tool').items;
  const moderate = action => manage('POST', '/admin/moderation/' + id + '/' + action, { targetType: 'tool', note: '工具目录检查' });
  moderate('hide');
  seedAiTools(db, author.id);
  assert.equal(guest('GET', '/tools?tag=AI').total, total - 1);
  assert.deepEqual(favorites(), []);
  moderate('restore');
  assert.equal(favorites()[0].id, id);
  assert.equal(guest('GET', '/tools?tag=AI').total, total);
  assert.equal(guest('GET', '/search?keyword=NotebookLM').items[0].category, '搜索研究');
});

test('社区提交的 AI 工具通过审核才显示，伪造图标、相似标签和其他类型不会混入', t => {
  const { post, guest, manage } = fixture(t);
  const ai = { title: '我的小助手', body: '开发辅助工具', publish: true, category: '研发辅助',
    tags: ['ai'], url: 'https://cursor.com.example.org/', iconUrl: '/public/ai/cursor.svg' };
  const tool = post('POST', '/tools', ai);
  const other = post('POST', '/tools', { ...ai, title: '绘图', tags: ['painting'], category: '绘图' });
  post('POST', '/blogs', { ...ai, category: '随笔' });
  const approve = item => manage('POST', '/admin/moderation/' + item.id + '/approve', { targetType: 'tool', note: '审核通过' });
  approve(other);
  const categories = () => guest('GET', '/categories?type=tool&tag=AI').items;
  assert.deepEqual(categories(), []);
  assert.equal(guest('GET', '/tools?tag=AI').total, 0);
  approve(tool);
  assert.deepEqual(categories(), ['研发辅助']);
  assert.deepEqual(guest('GET', '/tools?tag=AI').items.map(item => [item.id, item.iconUrl]), [[tool.id, undefined]]);
  post('DELETE', '/tools/' + tool.id);
  assert.deepEqual(categories(), []);
});
