const { spawnSync } = require('node:child_process');

function git(args, cwd, input) {
  const r = spawnSync('git', ['-c', 'credential.interactive=false', ...args], {
    cwd, input, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }
  });
  if (r.status !== 0) throw new Error('Git ' + args[0] + ' 失败，检查仓库、身份、分支或网络');
  return r.stdout.trimEnd();
}

function repository(cwd) {
  const remote = git(['remote', 'get-url', 'origin'], cwd);
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!match || match[1].split('/').some(part => /^\.+$/.test(part))) throw new Error('仅支持 GitHub origin');
  if (git(['remote', 'get-url', '--push', '--all', 'origin'], cwd) !== remote) throw new Error('origin 的拉取和推送地址必须一致');
  return match[1];
}

function github(cwd, expectedRepo, allowCredential = false) {
  const repo = repository(cwd);
  if (repo !== expectedRepo) throw new Error('目标仓库不匹配');
  let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token && allowCredential) {
    // 仅按明确指定的 origin 查询凭据。值只在本进程内用于 api.github.com。
    const record = git(['credential', 'fill'], cwd, 'protocol=https\nhost=github.com\npath=' + repo + '.git\n\n');
    token = /^password=(.+)$/m.exec(record)?.[1];
  }
  if (!token) throw new Error('未配置 GitHub 令牌或授权使用 Git 凭据');
  async function api(path, method = 'GET', body) {
    const endpoint = path === '/user' ? path : '/repos/' + repo + path;
    const response = await fetch('https://api.github.com' + endpoint, {
      method, redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json', 'User-Agent': 'CodeHarbor-RSI' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!response.ok) throw new Error('GitHub ' + method + ' ' + path + ' HTTP ' + response.status);
    return response.status === 204 ? null : response.json();
  }
  return { repo, api };
}

module.exports = { git, github, repository };
