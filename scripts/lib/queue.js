const fs = require('node:fs');
const path = require('node:path');
const { agent } = require('./agent');
const { describe } = require('./issues');
const { context, scope, validateTask } = require('./policy');

function queue(root) {
  const dir = path.join(root, '.runtime/rsi');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'queue.json');
  const paused = path.join(dir, 'PAUSE');
  const lock = path.join(dir, 'runner.lock');
  const history = path.join(dir, 'events.jsonl');
  const read = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const tasks = read();
  const save = (job, phase) => {
    job.phase = phase;
    job.updatedAt = new Date().toISOString();
    if (!tasks.includes(job)) tasks.push(job);
    fs.writeFileSync(file + '.tmp', JSON.stringify(tasks, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    const { key, issue, area, updatedAt, commit } = job;
    fs.appendFileSync(history, JSON.stringify({ key, issue, area, updatedAt, phase, commit }) + '\n', { mode: 0o600 });
    console.log(key, phase, issue ? '#' + issue : '', commit || '');
  };
  return {
    root, dir, tasks, save,
    pause() { fs.writeFileSync(paused, 'paused'); },
    resume() { fs.rmSync(paused, { force: true }); },
    check() {
      if (fs.existsSync(paused)) throw Object.assign(new Error('已暂停，执行 resume 后可续跑'), { code: 'PAUSE' });
    },
    lock() {
      try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); }
      catch { throw new Error('当前工作区已有执行器或残留锁，请核对 .runtime/rsi/runner.lock'); }
      try { tasks.splice(0, tasks.length, ...read()); }
      catch (error) { fs.unlinkSync(lock); throw error; }
      return () => fs.unlinkSync(lock);
    }
  };
}

async function research(q, area, focus = '', run = agent) {
  q.check();
  const history = q.tasks.filter(job => job.area === area).slice(-20).map(job => job.task.title);
  const prompt = [
    '你是独立产品调研与 QA 智能体。对照产品需求、功能说明、代码和迭代历史，找出一个能用小型回归测试验证的真实功能缺口或行为错误。优先有可复现输入的缺陷。不要重复已有任务，不做安全挖掘、外部调研、越权访问或基础设施变更。',
    '只返回 0 或 1 条任务，没发现可靠问题时返回空数组。内容将公开到 GitHub，禁止用户名、账号、密钥、个人信息、链接、命令、主机路径、HTML 或多行字段。标题最多 60 字，evidence 为最多 240 字的事实和复现步骤，acceptance 为 2 至 4 条结果，files 仅列相关源码相对路径。',
    '模块 ' + area + '，允许证据文件 ' + JSON.stringify(scope(area).code),
    '历史任务 ' + JSON.stringify(history), '调研关注点 ' + focus.slice(0, 500),
    context(q.root, area, ['产品需求文档.md'])
  ].join('\n');
  const { id, result } = await run('research', prompt, q.dir);
  if (!Array.isArray(result.tasks) || result.tasks.length > 1) throw new Error('调研结果不合规');
  if (!result.tasks.length) return null;
  const task = validateTask(area, result.tasks[0]);
  const { key, body, title } = describe(task);
  if (q.tasks.some(job => job.key === key)) return null;
  const job = { key, area, task, research: id, attempts: 0 };
  q.save(job, 'queued');
  console.log(title + '\n' + body);
  return job;
}

module.exports = { queue, research };
