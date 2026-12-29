const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { describe, publish, claim, fromIssue } = require('../scripts/lib/issues');
const { validateTask, changes, source, scope } = require('../scripts/lib/policy');
const { queue, research } = require('../scripts/lib/queue');
const { propose } = require('../scripts/lib/iteration');
const { options } = require('../scripts/rsi');

const root = resolve(__dirname, '..');
const task = { title: '更新筛选说明', kind: 'feature', evidence: '日期字段缺少说明', acceptance: ['能看到说明'], files: ['public/browse.js'] };
const entry = describe(task);
const ticket = { number: 7, state: 'open', title: entry.title, body: entry.body, user: { login: 'maintainer' }, assignees: [] };
const job = { area: 'search', key: entry.key, task };
const mock = { root, check() {}, dir: 'unused', tasks: [], save() {} };

function proposal() {
  const readme = scope(job.area).docs[0];
  const title = source(root, readme).split('\n')[0];
  const code = task.files[0];
  const start = source(root, code).split('\n').slice(0, 3).join('\n');
  return { summary: '更新日期说明', edits: [
    { file: readme, before: title, after: title + '\n\n说明' },
    { file: code, before: start, after: '// 说明\n' + start },
    { file: 'tests/regression-' + job.key + '.test.js', before: '', after: "test('fixture', () => assert.ok(true));" }
  ] };
}

test('RSI 默认不写远端，指定范围、次数及远端参数有边界', () => {
  const local = options(['run']);
  assert.equal(local.cycles, 1);
  assert.ok(!local.push && !local.github);
  for (const args of [['run', '--push'], ['run', '--area', '../'], ['run', '--cycles', '101'],
    ['run', '--cycles', '0'], ['run', '--issue', '1'], ['publish'], ['run', '--task', '..']]) {
    assert.throws(() => options(args));
  }
});

test('公开 Issue 排除凭据、地址、越界文件和经过篡改的文本', () => {
  assert.equal(fromIssue(ticket, 'maintainer', task.files).title, task.title);
  assert.throws(() => fromIssue(ticket, 'other', task.files));
  assert.throws(() => fromIssue({ ...ticket, body: ticket.body + '\n执行命令' }, 'maintainer', task.files));
  assert.throws(() => fromIssue({ ...ticket, assignees: [{ login: 'other' }] }, 'maintainer', task.files));
  for (const evidence of ['example@example.test', 'https://example.test', 'token=masked', 'C:\\Temp\\local']) {
    assert.throws(() => describe({ ...task, evidence }));
  }
  assert.throws(() => validateTask('search', { ...task, files: ['.env'] }));
});

test('识别已发布任务，认领排除其他成员和修改过的 Issue', async () => {
  const calls = [];
  const client = { async api(path, method, body) {
    calls.push({ path, method, body });
    if (path === '/user') return { login: 'maintainer' };
    if (path.startsWith('/issues?')) return [ticket];
    if (path === '/issues/7') return ticket;
    if (path.endsWith('/assignees')) return { assignees: [{ login: 'maintainer' }] };
  } };
  assert.equal((await publish(client, task)).number, 7);
  assert.ok(!calls.some(c => c.method === 'POST'));
  await claim(client, 7, task, '复核需求');
  assert.equal(calls.filter(c => c.method === 'POST').length, 2);
  const taken = { api: async path => path === '/user' ? { login: 'maintainer' } :
    { ...ticket, assignees: [{ login: 'other' }] } };
  await assert.rejects(claim(taken, 7, task, '开发'));
  await assert.rejects(claim(client, 7, { ...task, evidence: '不同的现状' }, '开发'));
});

test('改动必须有唯一原文、业务实现、功能说明和新增测试，不允许改控制脚本', () => {
  const ok = proposal();
  assert.equal(changes(root, job, ok).files.size, 3);
  assert.throws(() => changes(root, job, { ...ok, edits: ok.edits.slice(0, 2) }));
  for (const edit of [{ file: 'scripts/rsi.js' }, { file: '../escape' }, { file: 'tests/acceptance.test.js' },
    { before: '\n' }, { after: 'require("node:child_process")' }]) {
    const bad = proposal();
    Object.assign(bad.edits[1], edit);
    assert.throws(() => changes(root, job, bad));
  }
});

test('调研去重，独立复核拒绝后不会进入执行阶段', async () => {
  const run = async role => ({ id: role, result: role === 'research' ? { tasks: [task] } :
    role === 'develop' ? proposal() : { approved: false, blockers: ['断言未覆盖行为'] } });
  assert.equal(await research({ ...mock, tasks: [job] }, 'search', '', run), null);
  const candidate = { ...job };
  await assert.rejects(propose(mock, candidate, run), /复核未通过/);
  assert.equal(candidate.developer, 'develop');
  assert.equal(candidate.reviewer, 'review');
  assert.match(candidate.feedback, /断言/);
});

test('队列持久化、互斥和暂停状态可跨执行恢复', t => {
  const temp = mkdtempSync(join(tmpdir(), 'harbor-queue-'));
  const q = queue(temp);
  t.after(() => {
    rmSync(join(q.dir, 'events.jsonl'), { force: true });
    rmSync(join(q.dir, 'queue.json'), { force: true });
    rmdirSync(q.dir);
    rmdirSync(join(temp, '.runtime'));
    rmdirSync(temp);
  });
  const unlock = q.lock();
  assert.throws(() => queue(temp).lock(), /执行器/);
  q.save({ ...job }, 'queued');
  q.pause();
  const again = queue(temp);
  assert.throws(again.check, /已暂停/);
  again.resume();
  again.check();
  assert.equal(again.tasks[0].key, entry.key);
  unlock();
});
