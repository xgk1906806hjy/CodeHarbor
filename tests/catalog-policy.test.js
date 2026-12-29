const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { areas, scope, context, validateTask, changes, source } = require('../scripts/lib/policy');
const { research } = require('../scripts/lib/queue');
const { propose } = require('../scripts/lib/iteration');

const root = join(__dirname, '..');

test('RSI 新模块的证据、代码和文档均可读取，网络配置、数据迁移与控制脚本不可编辑', () => {
  for (const area of ['ratings', 'insights', 'ai-tools', 'interactions']) {
    assert.ok(areas[area].length);
    for (const file of [...scope(area).docs, ...scope(area).code]) assert.ok(source(root, file));
    for (const file of ['scripts/lib/catalog-http.js', 'scripts/lib/agent.js', 'scripts/rsi.js', 'src/community/ai-tools.js',
      'src/community/catalog.js', 'src/community/schema.js', 'src/database.js', 'server.js']) {
      assert.throws(() => validateTask(area, { files: [file] }), /范围|模块/);
      assert.throws(() => changes(root, { area, key: '0000000000000000' }, {
        summary: '范围校验', edits: [{ file, before: 'x', after: 'y' }]
      }), /超出范围/);
    }
  }
  for (const area of Object.keys(areas)) {
    assert.ok(context(root, area, ['产品需求文档.md']).length <= 150000, area);
    assert.ok(context(root, area, ['tests/fixture.js']).length <= 150000, area);
  }
  assert.throws(() => scope('toString'), /未知/);
});

test('AI 工具调研和开发可用，候选必须包含独立回归、功能说明及受限补丁，复核与写入分离', async () => {
  const queue = { root, tasks: [], check() {}, save(item, phase) { item.phase = phase; this.tasks.push(item); } };
  const file = 'src/community/tool-info.js';
  const task = { title: '核对目录费用长度', kind: 'feature', evidence: '维护表单需要与服务端一致',
    files: [file], acceptance: ['费用长度受限'] };
  const job = await research(queue, 'ai-tools', '测试', async (role, prompt) => {
    assert.equal(role, 'research');
    assert.ok(prompt.includes('src/community/ai-tools.js'));
    assert.ok(prompt.includes('src/community/catalog.js'));
    return { id: 'research-sample', result: { tasks: [task] } };
  });
  assert.equal(job.phase, 'queued');
  const docs = scope(job.area).docs[0];
  const before = source(root, docs).split('\n')[0];
  const regression = 'tests/regression-' + job.key + '.test.js';
  const proposed = { summary: '核对长度边界', edits: [
    { file, before: "'价格说明', 80", after: "'价格说明', 79" },
    { file: docs, before, after: before + '\n\n测试边界' },
    { file: regression, before: '', after: `const {test} = require('node:test');
const assert = require('node:assert/strict');
const {toolInfo} = require('../src/community/tool-info');
test('限制长度', () => assert.throws(() => toolInfo({price:'a'.repeat(80)})));` }
  ] };
  const roles = [];
  const patch = await propose(queue, job, async role => {
    roles.push(role);
    return { id: role + '-sample', result: role === 'develop' ? proposed : { approved: true, blockers: [] } };
  });
  assert.deepEqual(roles, ['develop', 'review']);
  assert.deepEqual([...patch.files.keys()], [file, docs, regression]);
  assert.ok(source(root, file).includes("'价格说明', 80"));
});
