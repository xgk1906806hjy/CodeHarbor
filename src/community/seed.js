const { transaction } = require('./common');
const { saveContent } = require('./content');
const { aiTools } = require('./ai-tools');

const examples = [
  {
    type: 'blog', title: '慢请求晚到了，如何避免搜索结果倒退？',
    summary: '给搜索框加上请求序号，同时处理输入清空、网络失败和加载状态。',
    category: '前端开发', tags: ['JavaScript', '搜索', '异步'],
    body: `## 先复现乱序

连续搜索两次，故意让第一次请求晚于第二次完成。若页面直接使用返回值，旧结果会覆盖新结果。

## 用序号守住更新边界

每次输入都递增序号，空搜索也要递增。请求完成时，只有最后一次输入可以更新页面。

\`\`\`js
let latest = 0;
async function search(query) {
  const id = ++latest;
  if (!query) return clearResults();
  setLoading(true);
  try {
    const results = await fetchResults(query);
    if (id === latest) render(results);
  } catch (error) {
    if (id === latest) showError(error);
  } finally {
    if (id === latest) setLoading(false);
  }
}
\`\`\`

## 验收清单

- 输入后立刻清空，旧请求不能恢复结果。
- 第二次请求成功，第一次请求失败，页面应保留成功结果。
- 可同时使用 AbortController 中断无用请求，减少资源浪费。`
  },
  {
    type: 'blog', title: '用唯一约束处理重复收藏',
    summary: '从两个同时到达的请求出发，梳理幂等写入和真实计数。',
    category: '后端开发', tags: ['SQLite', '数据库', '幂等'],
    body: `## 两个请求同时到达

如果两个请求都先检查记录是否存在，再执行插入，就可能得到两条收藏记录。可以让数据库负责唯一性。

## 为关系建模

\`\`\`sql
CREATE TABLE favorite (
  user_id TEXT NOT NULL,
  content_id TEXT NOT NULL,
  PRIMARY KEY (user_id, content_id)
);

INSERT INTO favorite (user_id, content_id)
VALUES (?, ?) ON CONFLICT DO NOTHING;
\`\`\`

只有第一次写入影响一行。取消收藏时按同一对键删除，重复请求自然得到一致的最终状态。

## 验证结果

同时提交两次收藏，刷新列表后应只看到一条记录。取消两次后计数回到零。`
  },
  {
    type: 'blog', title: '让代码评审更快进入正题的三个问题',
    summary: '用可重现步骤、可观察结果和回退路径组织提交说明。',
    category: '工程实践', tags: ['协作', '代码评审'],
    body: `## 为什么需要修改

用一个最小输入或用户动作说明旧行为和期望结果，把读者带到发生问题的地方。

## 如何验证结果

列出可以重复执行的指令。除了正常路径，再选一个边界场景，例如无权限用户或网络中断。

## 遇到问题如何恢复

写清读写的数据结构是否发生变化。若需要迁移，还应标注兼容阶段与恢复前提。`
  },
  {
    type: 'tool', title: 'Playwright', category: '开源项目', tags: ['测试', '自动化'],
    summary: '为浏览器中的关键流程编写可重复运行的端到端测试。',
    body: '## 从一个流程开始\n\n先选择一个稳定的用户动作，例如按标题搜索并打开详情。在测试环境准备固定数据，用角色和可见文本定位元素，最后断言标题和内容。\n\n## 使用建议\n\n为失败用例保留追踪记录。共享前检查其中是否包含账号和测试数据。',
    platform: 'Windows、macOS、Linux', language: 'TypeScript', url: 'https://playwright.dev/', sourceUrl: 'https://github.com/microsoft/playwright'
  },
  {
    type: 'tool', title: 'SQLite', category: '数据库', tags: ['SQL', '本地开发'],
    summary: '适用于本地应用、测试和小型服务的嵌入式关系数据库。',
    body: '## 快速体验\n\n打开命令行客户端，创建测试表，写入两行记录并执行筛选查询。\n\n## 对照实验\n\n使用 EXPLAIN QUERY PLAN，比对创建索引前后的查询计划。请使用独立的测试数据库。',
    platform: '跨平台', language: 'C', url: 'https://www.sqlite.org/'
  },
  {
    type: 'tool', title: 'Git', category: '命令行', tags: ['版本控制', '协作'],
    summary: '管理代码历史、分支和多人协作的分布式版本控制工具。',
    body: '## 提交前检查\n\n先使用 git status 查看工作区，再用 git diff --staged 确认本次变更。把无关修复拆分为独立提交，便于评审和回退。',
    platform: '跨平台', language: 'C', url: 'https://git-scm.com/', sourceUrl: 'https://github.com/git/git'
  },
  {
    type: 'requirement', title: '为开源组件库补充键盘导航测试', category: '自动化测试',
    summary: '示例需求。覆盖对话框、下拉菜单和标签页的键盘访问流程。',
    body: '## 交付范围\n\n- 检查 Tab 切换顺序和焦点恢复。\n- 记录键盘无法触达的关键按钮。\n- 提交回归用例和复现步骤。\n\n仅供体验需求响应流程，无真实交易。',
    tags: ['Playwright', '无障碍'], budget: 3200
  },
  {
    type: 'requirement', title: '搭建团队知识库的搜索原型', category: '网站建设',
    summary: '示例需求。验证多标签过滤、关键词查询和空结果提示。',
    body: '## 验收方式\n\n准备 100 篇示例文章，通过搜索栏在标题和正文中查找关键词。支持切换更新时间排序，保留当前筛选项。\n\n仅供体验需求响应流程，无真实交易。',
    tags: ['JavaScript', 'SQLite'], budget: 8000
  },
  {
    type: 'requirement', title: '整理命令行工具的中文入门文档', category: '技术写作',
    summary: '示例需求。补足安装、基础示例和常见问题排查。',
    body: '## 交付范围\n\n提供一篇从安装到运行第一个示例的短文，附环境要求、预期输出和排错说明。使用 Markdown 撰写。\n\n仅供体验需求响应流程，无真实交易。',
    tags: ['Markdown', '文档'], budget: 0
  }
];

function seedCommunity(db, authorId) {
  transaction(db, () => {
    if (db.prepare('SELECT 1 FROM contents LIMIT 1').get()) return;
    const deadline = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    for (const item of examples) {
      const content = saveContent({ db, user: { id: authorId }, body: { ...item, deadline, publish: true } }, item.type);
      if (item.type === 'tool') {
        db.prepare("UPDATE contents SET status='published', published_at=created_at WHERE id=?").run(content.id);
      }
    }
  });
}

function seedAiTools(db, authorId) {
  transaction(db, () => {
    // Count hidden and soft-deleted rows too. A restart must not undo moderation.
    const existing = new Set(db.prepare("SELECT url FROM contents WHERE type='tool' AND author_id=?")
      .all(authorId).map(row => row.url));
    const approve = db.prepare("UPDATE contents SET status='published', published_at=created_at WHERE id=?");
    for (const tool of aiTools.toReversed()) {
      if (existing.has(tool.url)) continue;
      const body = {
        ...tool, tags: ['AI', ...tool.tags], platform: tool.platform || 'Web', publish: true,
        body: tool.summary + '\n\n## 试一试\n\n' + tool.example +
          '\n\n## 使用提示\n\n用公开或脱敏的材料尝试。提交前检查文件和提示词，避免包含密钥、个人资料或未公开的代码。'
      };
      const content = saveContent({ db, user: { id: authorId }, body }, 'tool');
      approve.run(content.id);
    }
  });
}

module.exports = { seedCommunity, seedAiTools };
