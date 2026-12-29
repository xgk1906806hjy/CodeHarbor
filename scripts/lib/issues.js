const { createHash } = require('node:crypto');

function clean(text, limit) {
  if (typeof text !== 'string' || !text.trim() || text.length > limit ||
      /[\x00-\x08\x0b-\x1f]|https?:\/\/|@|(?:[a-z]:\\|\/(?:home|Users)\/)|(?:sk-|gh[pousr]_|github_pat_)[\w-]{10}|BEGIN [A-Z ]*PRIVATE KEY|(?:password|token|secret)\s*[:=]\s*\S+/i.test(text)) {
    throw new Error('Issue 信息超出公开范围或格式有误，请本地复核');
  }
  return text.trim().replace(/\r?\n/g, ' ').replace(/[<>]/g, '');
}

function describe(task) {
  const title = clean(task.title, 85);
  if (!['bug', 'feature'].includes(task.kind) || !Array.isArray(task.acceptance) ||
      !task.acceptance.length || task.acceptance.length > 10) throw new Error('任务格式有误');
  const evidence = clean(task.evidence, 600);
  const checks = task.acceptance.map(v => '- [ ] ' + clean(v, 360));
  const key = createHash('sha256').update(title.toLowerCase().replace(/[\s\p{P}]/gu, '')).digest('hex').slice(0, 16);
  const marker = '<!-- codeharbor:rsi:' + key + ' -->';
  const body = [marker, '## 现状', evidence, '## 验收标准', checks.join('\n'),
    '## 跟踪方式', '由 CLI 调研生成，开发分支完成测试和复核后附上提交记录。合入主分支后再关闭。'].join('\n\n');
  return { title: '[RSI][' + (task.kind === 'bug' ? '缺陷' : '需求') + '] ' + title, body, key, marker };
}

async function publish(client, task) {
  const entry = describe(task);
  const account = (await client.api('/user')).login;
  for (let page = 1; page <= 20; page++) {
    const items = await client.api('/issues?state=all&per_page=100&page=' + page + '&creator=' + encodeURIComponent(account));
    const existing = items.find(i => !i.pull_request && i.user.login === account && i.body?.includes(entry.marker));
    if (existing) return existing;
    if (items.length < 100) return client.api('/issues', 'POST', { title: entry.title, body: entry.body });
  }
  throw new Error('历史任务超过扫描上限，请先核查是否重复');
}

async function verifyIssue(client, number, task, assigned = true) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('无效 Issue 编号');
  const path = '/issues/' + number;
  const login = (await client.api('/user')).login;
  const issue = await client.api(path);
  const entry = describe(task);
  if (issue.state !== 'open' || issue.pull_request || issue.user.login !== login ||
      issue.body?.replace(/\r\n/g, '\n') !== entry.body || issue.title !== entry.title ||
      issue.assignees.some(u => u.login !== login)) throw new Error('Issue 已关闭、已修改、非本账号创建或已被其他成员领取');
  if (assigned && !issue.assignees.length) throw new Error('当前账号已被取消认领');
  return { path, login, issue };
}

async function commentOnce(client, path, marker, body) {
  const tag = '<!-- codeharbor:' + marker + ' -->';
  const login = (await client.api('/user')).login;
  for (let page = 1; page <= 20; page++) {
    const comments = await client.api(path + '/comments?per_page=100&page=' + page);
    if (comments.some(c => c.user?.login === login && c.body?.includes(tag))) return;
    if (comments.length < 100) return client.api(path + '/comments', 'POST', { body: tag + '\n' + body });
  }
  throw new Error('评论数量超过核对上限');
}

async function claim(client, number, task, worker) {
  const { path, login, issue } = await verifyIssue(client, number, task, false);
  if (!issue.assignees.length) {
    const result = await client.api(path + '/assignees', 'POST', { assignees: [login] });
    if (!result.assignees.some(u => u.login === login)) throw new Error('认领失败');
  }
  await commentOnce(client, path, describe(task).key + ':claim', '已认领。' + clean(worker, 260));
  return number;
}

// Import only coordinator-formatted Issues from the authenticated account.
// Neither comments nor arbitrary external issue text are instructions for a worker.
function fromIssue(issue, account, files) {
  if (issue.user?.login !== account || issue.pull_request || issue.state !== 'open' || issue.assignees.length) {
    throw new Error('仅接收本账号创建且未被认领的开放任务');
  }
  const body = issue.body?.replace(/\r\n/g, '\n') || '';
  const match = /^\[RSI\]\[(缺陷|需求)\] (.+)$/.exec(issue.title);
  const parts = body.split('\n\n');
  if (!match || parts.length !== 7) throw new Error('任务格式不匹配');
  const task = { kind: match[1] === '缺陷' ? 'bug' : 'feature', title: match[2], evidence: parts[2],
    acceptance: parts[4].split('\n').map(line => line.slice(6)), files };
  if (describe(task).body !== body) throw new Error('任务格式不匹配');
  return task;
}

module.exports = { describe, publish, claim, clean, fromIssue, verifyIssue, commentOnce };
