#!/usr/bin/env node
const { parseArgs } = require('node:util');
const { resolve } = require('node:path');
const { github } = require('./lib/github');
const { areas, scope } = require('./lib/policy');
const { queue, research } = require('./lib/queue');
const { describe, fromIssue, publish } = require('./lib/issues');
const { iterate, ready } = require('./lib/iteration');

const usage = [
  'npm run rsi -- status | pause | resume',
  'npm run rsi -- research --area search [--focus "待核实的场景"]',
  'npm run rsi -- publish --task <任务键> --github <owner/repo> [--git-credential]',
  'npm run rsi -- maintain-ai --data-dir <站点数据目录> [--source builtin|清单文件|HTTPS地址]',
  '                   [--check-links] [--allow-urls <授权清单文件>] [--apply --operator <管理员用户名>]',
  '目录维护默认仅预览。每次处理一批，新增和资费变更须由管理员复核后才公开。',
  'npm run rsi -- run [--area search] [--cycles 1] [--task <任务键> | --issue <编号>] [--retry]',
  '                   [--github <owner/repo> [--git-credential] [--push]]',
  '默认不写远端。run 会在独立分支完成验证后生成本地提交。多轮按模块轮换，遇到阻塞即停止。',
  '可用模块 ' + Object.keys(areas).join('、')
].join('\n');

function options(args) {
  if (args[0] === 'maintain-ai') {
    const { values } = parseArgs({ args: args.slice(1), options: {
      source: { type: 'string' }, 'data-dir': { type: 'string' }, 'allow-urls': { type: 'string' },
      'check-links': { type: 'boolean' }, apply: { type: 'boolean' }, operator: { type: 'string' }
    } });
    if (!values['data-dir']?.trim() || (!values.source?.trim() && !values['check-links']) ||
        !!values.apply !== !!values.operator?.trim()) throw new Error(usage);
    return { ...values, command: 'maintain-ai' };
  }
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: {
    area: { type: 'string' }, focus: { type: 'string' }, cycles: { type: 'string', default: '1' },
    task: { type: 'string' }, issue: { type: 'string' }, github: { type: 'string' },
    'git-credential': { type: 'boolean' }, push: { type: 'boolean' }, retry: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }
  } });
  const command = v.help ? 'help' : positionals[0] || 'help';
  if (positionals.length > 1 || !['help', 'status', 'pause', 'resume', 'research', 'publish', 'run'].includes(command)) throw new Error(usage);
  if (v.area !== undefined) scope(v.area);
  if (!/^(?:[1-9]\d?|100)$/.test(v.cycles)) throw new Error('每次最多运行 100 轮');
  if (v.task !== undefined && !/^[a-f0-9]{16}$/.test(v.task)) throw new Error('无效任务键');
  if (v.issue !== undefined && (!/^[1-9]\d{0,8}$/.test(v.issue) || v.task || !v.github || command !== 'run')) throw new Error('请指定唯一的远端 Issue 和仓库');
  if (v.push && (command !== 'run' || !v.github)) throw new Error('推送必须显式指定 run 和 --github');
  if (v['git-credential'] && !v.github) throw new Error('使用 Git 凭据必须显式指定 --github');
  if (command === 'publish' && (!v.github || !v.task)) throw new Error('发布时需要 --github 和 --task');
  if ((v.issue || v.task) && v.cycles !== '1') throw new Error('定向任务仅运行一轮');
  return { ...v, command, cycles: Number(v.cycles) };
}

async function pick(q, v, client, iteration) {
  if (v.task || v.issue) {
    const job = q.tasks.find(item => v.task ? item.key === v.task : item.issue === Number(v.issue) && item.repo === v.github);
    if (job) {
      if (v.area && job.area !== v.area) throw new Error('指定任务与模块不一致');
      return job;
    }
    if (!v.issue || !v.area) throw new Error('未找到本地任务。跨工作区导入需同时传入 --issue 和 --area');
    const issue = await client.api('/issues/' + v.issue);
    const task = fromIssue(issue, (await client.api('/user')).login, scope(v.area).code);
    const item = { task, key: describe(task).key, repo: client.repo, issue: issue.number, attempts: 0, area: v.area };
    if (q.tasks.some(old => old.key === item.key)) throw new Error('已存在同名任务，请先核对本地记录');
    q.save(item, 'published');
    return item;
  }
  const names = Object.keys(areas);
  const area = v.area || names[iteration % names.length];
  if (v.command === 'run') {
    const job = q.tasks.find(j => j.phase !== 'done' && (!v.area || j.area === area) && (!j.repo || j.repo === v.github));
    if (job) return job;
  }
  return research(q, area, v.focus);
}

async function main(args) {
  const v = options(args);
  if (v.command === 'help') return console.log(usage);
  const q = queue(resolve(__dirname, '..'));
  if (v.command === 'pause') { q.pause(); return console.log('下个阶段前暂停'); }
  if (v.command === 'resume') { q.resume(); return console.log('已解除暂停。执行 run 继续队列。'); }
  if (v.command === 'status') {
    console.table(q.tasks.map(j => ({ key: j.key, area: j.area, phase: j.phase, issue: j.issue, title: j.task.title, attempts: j.attempts })));
    return;
  }
  const unlock = q.lock();
  try {
    q.check();
    if (v.command === 'maintain-ai') {
      const { maintainCatalog } = require('./lib/catalog');
      const result = await maintainCatalog(v, q.check);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const baseline = v.command === 'run' ? ready(q.root) : null;
    const client = v.github ? github(q.root, v.github, v['git-credential']) : null;
    for (let n = 0; n < v.cycles; n++) {
      q.check();
      const job = await pick(q, v, client, n);
      if (!job) {
        console.log('本模块没有新的可验证任务');
        if (v.area) break;
        continue;
      }
      q.check();
      if (v.command === 'publish') {
        if (job.phase !== 'queued') throw new Error('只能发布等待中的任务');
        const issue = await publish(client, job.task);
        if (issue.state !== 'open') throw new Error('已有同名已关闭任务');
        job.issue = issue.number;
        job.repo = client.repo;
        q.save(job, 'published');
      }
      if (v.command === 'run') {
        await iterate(q, job, client, !!v.push, !!v.retry, baseline);
        baseline.head = job.commit;
      }
    }
  } finally {
    unlock();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error('RSI 已停止。' + error.message);
  process.exitCode = 1;
});

module.exports = { options, pick };
