const { redGreen } = require('./check');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { git, repository } = require('./github');
const { agent } = require('./agent');
const { claim, publish, describe, clean, verifyIssue, commentOnce } = require('./issues');
const { context, changes, record, scope, validateTask } = require('./policy');

function ready(root) {
  const branch = git(['branch', '--show-current'], root);
  if (!/^(?:feature|rsi|fix)\/[a-zA-Z0-9._/-]+$/.test(branch)) throw new Error('请使用独立 feature/、fix/ 或 rsi/ 分支');
  if (git(['status', '--porcelain'], root)) throw new Error('工作区有未提交改动，请先处理');
  return { branch, head: git(['rev-parse', 'HEAD'], root) };
}

function assertBaseline(current, baseline) {
  if (current.head !== baseline.head || current.branch !== baseline.branch) throw new Error('工作分支或提交已改变，请核查后再运行');
}

async function prepare(q, job, client) {
  validateTask(job.area, job.task);
  if (job.key !== describe(job.task).key) throw new Error('任务标识不匹配');
  if (job.repo && job.repo !== client?.repo) throw new Error('请指定原任务对应的 GitHub 仓库');
  if (!client) return;
  if (!job.issue) {
    const issue = await publish(client, job.task);
    if (issue.state !== 'open') throw new Error('相同任务已关闭，跳过');
    job.issue = issue.number;
    job.repo = client.repo;
    q.save(job, 'published');
  }
  if (!job.claimed) {
    await claim(client, job.issue, job.task, '开发子智能体将基于 ' + job.branch +
      ' 先复现问题，再执行独立复核、接口测试和浏览器验收。任务 ' + job.key + '。');
    job.claimed = true;
    q.save(job, 'claimed');
  } else {
    await verifyIssue(client, job.issue, job.task);
  }
}

async function propose(q, job, run = agent) {
  const { docs, code } = scope(job.area);
  const regression = 'tests/regression-' + job.key + '.test.js';
  const materials = context(q.root, job.area, ['tests/fixture.js']);
  const prompt = [
    '你是独立开发子智能体，领取任务 ' + (job.issue ? '#' + job.issue : job.key) + '。实现最小、完整的修改。只提交 JSON 中的精确文本替换，不执行命令。',
    '任务 ' + JSON.stringify(job.task),
    '允许编辑的代码文件 ' + code.join('、') + '。必须同步更新 ' + docs[0] + ' 具体功能说明，变更日志由协调器生成。',
    'before 为原文件中唯一且完全相同的非空连续片段，after 为替换片段。不要整文件重写。使用 LF。合计最多 16 处、32000 字符。',
    '唯一新文件 ' + regression + ' 的 before 必须为空，after 为可运行的 CommonJS node:test 回归。用 require("node:assert/strict") 和 const {test}=require("node:test")。可复用 const {fixture}=require("./fixture") 在内存 SQLite 测试业务。测试必须在当前实现触发真实断言失败，修复后通过。禁止改动现有测试、调用系统命令、访问文件/网络/环境、使用动态执行或新增依赖。避免通过代码文本断言代替行为断言。',
    'fixture 的 post/view/guest/manage 是同步内部处理器，传入的路径已经去掉 /api/v1 前缀。例如 const item = post(\'POST\', \'/blogs\', {title:\'标题\',category:\'前端\',body:\'文章内容\',publish:true,tags:[\'UI\']})，guest(\'GET\', \'/search?keyword=UI\')。必须确认创建成功后再执行行为断言。采用单引号、两空格缩进、简洁有代表性的正反例。',
    'summary 只记录功能变化，不写测试执行状态（由协调器统一验证和登记），最长 180 字，不含链接、命令、路径或个人信息。不能按范围完成时，返回空 edits 并在 summary 说明。',
    job.feedback ? '上一轮的复核或验证反馈，请重新实现完整补丁并修正失败原因 ' + job.feedback : '',
    materials
  ].join('\n');
  q.check();
  const proposed = await run('develop', prompt, q.dir);
  job.developer = proposed.id;
  const patch = changes(q.root, job, proposed.result);
  q.check();
  const reviewed = await run('review', [
    '你独立于实现者。审查以下任务和拟议精确修改，按验收结果、兼容性、权限、隐私、代码质量和测试完整性决定能否进入隔离验证。拒绝削弱测试、读取本机资源、执行外部命令或偏离需求的变更。候选必须更新模块 README，CHANGELOG 和进度记录由协调器在验收通过后自动写入。仔细核对 fixture 参数和路由。内部 handler 不接受 /api/v1 前缀。检查每条测试是否实际建立了正确数据、是否能区分旧版和新版。无问题时 approved=true 且 blockers 为空。',
    JSON.stringify(job.task), JSON.stringify(proposed.result), materials
  ].join('\n'), q.dir);
  job.reviewer = reviewed.id;
  if (reviewed.result.approved !== true || !Array.isArray(reviewed.result.blockers) || reviewed.result.blockers.length) {
    job.feedback = JSON.stringify(reviewed.result.blockers || []).slice(0, 1600);
    throw new Error('独立复核未通过，查看 ' + reviewed.id);
  }
  job.summary = clean(proposed.result.summary, 240);
  return patch;
}

function verify(q, job, patch) {
  const folder = join(q.dir, 'checks', job.key + '-' + randomUUID());
  const candidate = join(folder, 'candidate');
  mkdirSync(folder, { recursive: true });
  git(['worktree', 'add', '--detach', candidate, job.base], q.root);
  job.check = folder;
  const { files } = patch;
  redGreen(q, folder, patch);
  const logs = record(candidate, job, job.summary);
  git(['add', '--', ...files.keys(), ...logs], candidate);
  git(['diff', '--cached', '--check'], candidate);
  const staged = git(['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only'], candidate).split('\n');
  const expected = [...files.keys(), ...logs].sort();
  if (JSON.stringify(staged.sort()) !== JSON.stringify(expected)) throw new Error('检测到非预期的变更范围');
  git(['commit', '-m', (job.task.kind === 'bug' ? 'fix' : 'feat') + '(' + job.area + '): ' + job.task.title +
    (job.issue ? ' (#' + job.issue + ')' : '')], candidate);
  job.commit = git(['rev-parse', 'HEAD'], candidate);
  q.save(job, 'verified');
}

async function land(q, job, client, push) {
  q.check();
  if (client) await verifyIssue(client, job.issue, job.task);
  q.check();
  const { branch, head } = ready(q.root);
  if (branch !== job.branch || (head !== job.base && head !== job.commit) ||
      !/^[a-f0-9]{40,64}$/.test(job.commit) || git(['rev-parse', job.commit + '^'], q.root) !== job.base) {
    throw new Error('工作分支或基线已经改变，请人工复核');
  }
  if (job.phase === 'verified') {
    if (head !== job.commit) git(['merge', '--ff-only', job.commit], q.root);
    q.save(job, 'integrated');
  } else if (head !== job.commit) {
    throw new Error('本地分支与已验收版本不一致');
  }
  if (job.pushRequested && !push && job.phase !== 'pushed') throw new Error('推送中断，续跑需要原 --push 参数');
  if (push || job.phase === 'pushed') {
    if (!client || repository(q.root) !== job.repo) throw new Error('推送仓库不匹配');
    await verifyIssue(client, job.issue, job.task);
    q.check();
    assertBaseline(ready(q.root), { branch, head: job.commit });
    if (job.phase !== 'pushed') git(['push', 'origin', job.commit + ':refs/heads/' + branch], q.root);
    const remote = git(['ls-remote', '--heads', 'origin', 'refs/heads/' + branch], q.root);
    if (remote.split(/\s/)[0] !== job.commit) throw new Error('远端提交校验不一致');
    if (job.phase !== 'pushed') q.save(job, 'pushed');
  }
  if (client) {
    q.check();
    const body = [job.phase === 'pushed' ? '变更已推送至独立分支 ' + branch + '，提交 ' + job.commit + '。' : '已在本地分支完成，尚未推送。',
      job.summary, '新增回归在旧版失败、修复后通过，独立复核、全套 Node 测试及浏览器验收通过。待合入主分支后关闭。'].join('\n\n');
    await commentOnce(client, '/issues/' + job.issue, job.key + ':done:' + job.commit, body);
  }
  q.save(job, 'done');
}

async function build(q, job, baseline, develop = propose, validate = verify, current = ready) {
  // One correction is allowed for a reproducible, isolated regression failure.
  for (let attempt = 0; attempt < 2; attempt++) {
    q.check();
    job.attempts++;
    q.save(job, 'developing');
    try {
      const patch = await develop(q, job);
      q.check();
      assertBaseline(current(q.root), baseline);
      validate(q, job, patch);
      return;
    } catch (error) {
      if (error.code === 'PAUSE') {
        q.save(job, 'paused');
        throw error;
      }
      if (error.feedback) {
        job.feedback = error.feedback;
        if (!attempt) {
          q.save(job, 'correcting');
          console.log('定向回归失败，反馈已脱敏的断言信息，重新生成并复核一次');
          continue;
        }
      }
      q.save(job, 'blocked');
      throw error;
    }
  }
}

async function iterate(q, job, client, push, retry, baseline) {
  q.check();
  const { branch, head } = ready(q.root);
  assertBaseline({ branch, head }, baseline);
  if ((job.branch && job.branch !== branch) || (job.repo && job.repo !== client?.repo) ||
      (push && !client) || (client && repository(q.root) !== client.repo)) {
    throw new Error('工作分支或仓库不一致');
  }
  if (['verified', 'integrated', 'pushed'].includes(job.phase)) return land(q, job, client, push);
  if (job.phase === 'done' || (job.phase === 'blocked' && !retry)) throw new Error('已完成或需要明确 --retry');
  job.base = head;
  job.branch = branch;
  job.pushRequested = push;
  await prepare(q, job, client);
  assertBaseline(ready(q.root), baseline);
  await build(q, job, baseline);
  await land(q, job, client, push);
}

module.exports = { ready, assertBaseline, prepare, propose, verify, land, build, iterate };
