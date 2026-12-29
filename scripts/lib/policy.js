const { existsSync, readFileSync, writeFileSync, lstatSync, realpathSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { clean } = require('./issues');

// Path permissions are owned by the coordinator and never derived from Issue text.
const areas = {
  home: ['public/browse.js', 'src/community/queries.js', 'styles.css'],
  blog: ['public/editor.js', 'public/read.js', 'src/community/content.js'],
  toolbox: ['public/editor.js', 'public/read.js', 'public/browse.js', 'src/community/content.js'],
  requirements: ['public/editor.js', 'public/read.js', 'src/community/content.js', 'src/community/queries.js'],
  interactions: ['public/read.js', 'public/account.js', 'src/community/interactions.js', 'public/comments.js', 'src/community/comments.js'],
  search: ['public/browse.js', 'src/community/queries.js'],
  profile: ['public/account.js', 'src/community/interactions.js'],
  auth: ['public/account.js'],
  admin: ['public/admin.js'],
  moderation: ['public/admin.js', 'public/read.js'],
  'ai-tools': ['public/ai.js', 'public/catalog.js', 'src/community/tool-info.js'],
  ratings: ['public/ratings.js', 'src/community/reviews.js'],
  insights: ['public/insights.js', 'src/community/insights.js']
};

function scope(area) {
  if (!Object.hasOwn(areas, area)) throw new Error('未知模块');
  const dir = area === 'ratings' ? 'toolbox' : area;
  const docs = ['docs/' + dir + '/README.md', 'docs/' + dir + '/CHANGELOG.md'];
  return { docs, code: areas[area] };
}

function source(root, file) {
  const path = resolve(root, file);
  if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error('只允许仓库内普通文件');
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

function context(root, area, more = []) {
  const { code, docs } = scope(area);
  // Extra evidence does not grant the agent write access to transport, seed URLs, or approval logic.
  const evidence = {
    'ai-tools': ['src/community/ai-tools.js', 'src/community/catalog.js', 'docs/toolbox/README.md'],
    insights: ['docs/blog/README.md', 'docs/admin/README.md'],
    ratings: ['src/community/queries.js', 'docs/moderation/README.md'],
    profile: ['src/community/queries.js']
  };
  const files = ['AGENTS.md', 'doc/10-首版接口清单.md', ...docs, ...code, ...(evidence[area] || []), ...more];
  const parts = files.map(file => '## ' + file + '\n' + source(root, file));
  if (parts.join('').length > 150000) throw new Error('上下文过长，请缩小模块范围');
  return parts.join('\n\n');
}

function validateTask(area, task) {
  const { code } = scope(area);
  if (!task.files?.length || !Array.isArray(task.files) || !task.files.every(file => code.includes(file))) {
    throw new Error('需求证据不在指定模块内');
  }
  return task;
}

function changes(root, job, result) {
  const { code, docs } = scope(job.area);
  const regression = 'tests/regression-' + job.key + '.test.js';
  if (!/^[a-f0-9]{16}$/.test(job.key) || !Array.isArray(result.edits) || result.edits.length > 16) throw new Error('修改超出限制');
  const originals = new Map();
  const files = new Map();
  let size = 0;
  clean(result.summary, 240);
  for (const edit of result.edits) {
    const { file, before, after } = edit;
    if (![...code, docs[0], regression].includes(file)) throw new Error('修改超出范围');
    if (typeof before !== 'string' || typeof after !== 'string' || before === after || /\0|\r/.test(after + before)) {
      throw new Error('替换内容无效');
    }
    size += before.length + after.length;
    if (size > 32000 || /(?:gh[pousr]_|github_pat_|sk-)[\w-]{14}|PRIVATE KEY|child_process|process\.env|node:fs|node:net|node:vm|eval\s*\(|new Function\s*\(|\bimport\s*\(/i.test(after)) {
      throw new Error('涉及敏感内容或高风险操作，请人工审核');
    }
    if (file === regression) {
      if (before || files.has(file) || existsSync(join(root, file)) || !after.includes('test(') || !after.includes('assert.')) {
        throw new Error('回归用例必须是新建的独立断言测试');
      }
      if (after.includes('./fixture') && after.includes('/api/v1/')) {
        throw Object.assign(new Error('回归用例使用了错误的内部路径'), {
          feedback: 'fixture 直接调用内部 handler。使用 /blogs 等路径，必须去掉 /api/v1 前缀。'
        });
      }
      files.set(file, after.trimEnd() + '\n');
      continue;
    }
    if (!originals.has(file)) originals.set(file, source(root, file));
    const current = files.get(file) ?? originals.get(file);
    if (!before || !current.includes(before) || current.indexOf(before) !== current.lastIndexOf(before)) {
      throw new Error(file + ' 的替换锚点不唯一或不存在');
    }
    files.set(file, current.replace(before, () => after));
  }
  if (!files.has(regression) || !files.has(docs[0]) || !code.some(file => files.has(file))) {
    throw new Error('每次迭代都必须包含实现、独立回归用例和功能说明');
  }
  for (const [file, orig] of originals) {
    if (files.get(file) === orig || !files.get(file).trim()) throw new Error('无效文件修改');
  }
  return { files, regression };
}

function record(root, job, summary) {
  const log = scope(job.area).docs[1];
  const date = new Date().toISOString().slice(0, 10);
  const ref = job.issue ? '#' + job.issue : job.key;
  const report = '\n\n## ' + date + ' · ' + ref + ' ' + clean(job.task.title, 85) +
    '\n\n' + clean(summary, 240) + '\n\n已验证新增回归、全套接口测试和浏览器验收。独立复核通过。\n';
  for (const file of [log, 'doc/开发进度记录.md']) {
    writeFileSync(join(root, file), source(root, file).trimEnd() + report);
  }
  return [log, 'doc/开发进度记录.md'];
}

module.exports = { areas, scope, context, source, validateTask, changes, record };
