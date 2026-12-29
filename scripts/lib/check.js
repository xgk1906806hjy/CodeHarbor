const { spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

function inspectTap(output, exit, expectRed, baseline) {
  const count = key => Number(output.match(new RegExp('^# ' + key + ' (\\d+)\\r?$', 'm'))?.[1]);
  const names = Array.from(output.matchAll(/^(?:not )?ok \d+ - (.+)$/gm), match => match[1]);
  if (!names.length || count('tests') < 1 || count('cancelled') !== 0 || count('skipped') !== 0 ||
      count('todo') !== 0 || (baseline && JSON.stringify(baseline) !== JSON.stringify(names))) {
    throw new Error('用例数量或名称变化、跳过、待办、取消或无有效结果');
  }
  if (expectRed) {
    const assertions = output.match(/^\s*code: 'ERR_ASSERTION'\s*$/gm) || [];
    if (exit !== 1 || count('fail') < 1 || assertions.length !== count('fail')) {
      throw new Error('旧版必须由真实业务断言触发失败');
    }
  } else if (exit !== 0 || count('fail') !== 0 || count('pass') !== count('tests')) {
    throw new Error('修复后仍有失败断言');
  }
  return names;
}

function test(root, args, log, options = {}) {
  const env = { NODE_ENV: 'test' };
  for (const k of ['PATH', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'HOME', 'USERPROFILE', 'LOCALAPPDATA',
    'TMPDIR', 'TMP', 'TEMP', 'APPDATA', 'PLAYWRIGHT_BROWSERS_PATH']) if (process.env[k]) env[k] = process.env[k];
  const r = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', timeout: 180000, windowsHide: true, env, maxBuffer: 4000000
  });
  const output = (r.stdout || '') + (r.stderr || '');
  writeFileSync(log, output, { mode: 0o600 });
  if (r.error || r.signal) throw new Error('测试进程异常中断，查看 ' + log);
  if (args.includes('--test')) {
    try { return inspectTap(output, r.status, options.red, options.names); }
    catch (error) {
      if (options.red || options.names) {
        const values = output.match(/^\s*(?:expected|actual): (?:\d+|true|false|null)\s*$/gm) || [];
        const location = output.match(/regression-[a-f0-9]+\.test\.js:\d+:\d+/)?.[0] || '';
        error.feedback = error.message + '。' + location + ' ' + values.slice(0, 2).join(' ').trim();
      }
      error.message += '，查看 ' + log;
      throw error;
    }
  }
  if (r.status !== 0) throw new Error(args[0] + ' 验收失败，查看 ' + log);
}

function redGreen(q, folder, patch) {
  const candidate = join(folder, 'candidate');
  const { files, regression } = patch;
  writeFileSync(join(candidate, regression), files.get(regression), { flag: 'wx' });
  const isolated = ['--permission', '--allow-fs-read=' + candidate, '--allow-fs-read=' + resolve(q.root, 'node_modules'),
    '--test', '--test-isolation=none', '--test-reporter=tap', regression];
  const names = test(candidate, isolated, join(folder, 'before.log'), { red: true });
  q.check();
  for (const [file, content] of files) if (file !== regression) writeFileSync(join(candidate, file), content);
  test(candidate, isolated, join(folder, 'after.log'), { names });
  console.log('定向用例从失败变为通过，运行全套测试');
  q.check();
  test(candidate, ['--test', '--test-concurrency=2', '--test-reporter=tap', 'tests/*.test.js'], join(folder, 'unit.log'));
  q.check();
  for (const script of ['tests/browser', 'tests/media-browser', 'tests/needs-browser', 'tests/threads-browser',
    'tests/ratings-browser', 'tests/catalog-browser', 'tests/insights-browser', 'tests/contribution-browser', 'scripts/load']) {
    test(candidate, [script + '.js'], join(folder, script.split('/')[1] + '.log'));
    q.check();
  }
}

module.exports = { redGreen, inspectTap };
