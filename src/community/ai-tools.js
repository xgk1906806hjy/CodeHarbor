// Only these exact public URLs get a local product icon. Contributors cannot supply an image path.
const aiTools = [
  {
    title: 'ChatGPT', url: 'https://chatgpt.com/', icon: 'openai',
    category: '对话助手', tags: ['写作', '问答', 'OpenAI'],
    summary: '通过多轮对话梳理想法、起草文档，或请它用例子讲解陌生的技术概念。',
    example: '用一个购物车的例子解释什么是幂等。分别描述请求正常、超时和重复发送时的结果。'
  },
  {
    title: 'DeepSeek', url: 'https://chat.deepseek.com/', icon: 'deepseek-color',
    category: '对话助手', tags: ['中文问答', '问题分析', '深度求索'],
    summary: '用中文讨论技术问题，拆解复杂需求，比较不同实现方案的取舍。',
    example: '单人维护的博客需要保存图片。请比较本地目录与对象存储的维护成本，再列出选择前需要确认的问题。'
  },
  {
    title: 'Claude', url: 'https://claude.ai/', icon: 'claude-color',
    category: '对话助手', tags: ['文档', '写作', 'Anthropic'],
    summary: '阅读长文档、整理讨论记录，把零散想法改写成结构清晰的方案。',
    example: '阅读这份公开的设计说明，把已决定的事项、仍待讨论的问题和验收标准分别列出。标明原文依据。'
  },
  {
    title: 'Codex', url: 'https://openai.com/codex/', icon: 'codex-color', platform: 'Web、IDE、命令行',
    category: '编程开发', tags: ['代码审查', '自动化测试', 'OpenAI'],
    summary: '围绕代码仓库定位问题、实现功能、运行测试并检查改动。',
    example: '阅读示例项目的分页逻辑，为最后一页恰好填满的情况补回归测试。复现后做最小修复，说明变更和测试结果。'
  },
  {
    title: 'Cursor', url: 'https://cursor.com/', icon: 'cursor', platform: '代码编辑器',
    category: '编程开发', tags: ['IDE', '代码补全', '重构'],
    summary: '在编辑器里理解项目代码，补全函数，协助处理跨文件的重构。',
    example: '找出项目里三处重复的日期格式化逻辑，先说明它们在时区处理上的差异，再给出可复用的函数签名。'
  },
  {
    title: 'GitHub Copilot', url: 'https://github.com/features/copilot', icon: 'githubcopilot', platform: 'GitHub、IDE',
    category: '编程开发', tags: ['代码补全', '代码审查', 'GitHub'],
    summary: '在 IDE 和 GitHub 中补全代码、解释函数，辅助检查拉取请求。',
    example: '为这个解析查询参数的函数列出边界用例，覆盖空值、重复键和中文字符，并按现有测试风格编写断言。'
  },
  {
    title: 'Kimi', url: 'https://www.kimi.com/', icon: 'kimi-color',
    category: '搜索研究', tags: ['文档阅读', '资料整理', '月之暗面'],
    summary: '阅读多份资料，提取关键信息，整理成对照表或汇报提纲。',
    example: '对比这两份开源框架的公开升级指南。按移除的接口、替代写法和迁移顺序整理表格，给出各自的章节。'
  },
  {
    title: 'Perplexity', url: 'https://www.perplexity.ai/', icon: 'perplexity-color',
    category: '搜索研究', tags: ['联网搜索', '来源核对'],
    summary: '围绕问题搜索网页，查看带出处的回答，再回到原始资料核实细节。',
    example: '查找 CSS 容器查询的浏览器支持情况。优先使用浏览器发布说明和官方文档，按版本给出原始链接。'
  },
  {
    title: 'Gemini Notebook', url: 'https://notebook.google/', icon: 'notebooklm',
    category: '搜索研究', tags: ['NotebookLM', '知识库', 'Google'],
    summary: '围绕自己选定的文档提问，定位引用片段，整理专题学习笔记。',
    example: '把一个开源项目的 README 和公开教程作为来源，整理从安装到运行示例的步骤。对来源未说明的前提单独标注。'
  },
  {
    title: 'v0', url: 'https://v0.app/', icon: 'v0',
    category: '设计创作', tags: ['界面生成', '前端', 'Vercel'],
    summary: '用文字描述页面布局和行为，生成可操作的网页原型并继续调整。',
    example: '生成一个开源项目列表页。桌面显示三列，手机显示一列。支持按语言过滤，为无结果状态提供重置按钮。'
  },
  {
    title: 'Figma Make', url: 'https://www.figma.com/make/', icon: 'figma-color',
    category: '设计创作', tags: ['交互原型', 'UI 设计'],
    summary: '从设计稿或文字构建可交互原型，试用页面跳转、表单和反馈状态。',
    example: '根据这张示例设计稿制作可点击的订阅流程。包含邮箱格式校验、提交中和订阅成功三种状态。'
  },
  {
    title: 'Midjourney', url: 'https://www.midjourney.com/', icon: 'midjourney',
    category: '设计创作', tags: ['图像生成', '插画'],
    summary: '通过文字描述探索图像风格，为技术文章和产品页面构思配图。',
    example: '一座海边的灯塔，远处有白帆，清晨的浅蓝色天空，几何剪纸风格。横向构图，左侧留出标题区域，不含文字。'
  },
  {
    title: 'Gemini', url: 'https://gemini.google.com/', icon: 'gemini-color',
    category: '对话助手', tags: ['多模态', '问答', 'Google'],
    summary: '结合文字和图片讨论问题，解读截图、整理信息或起草说明。',
    example: '查看这张公开产品截图，列出新用户完成第一次操作需要经过的步骤，并指出哪些按钮含义不清。'
  },
  {
    title: 'Claude Code', url: 'https://claude.com/product/claude-code', icon: 'claudecode-color', platform: '命令行、IDE',
    category: '编程开发', tags: ['终端', '代码理解', 'Anthropic'],
    summary: '在终端中了解代码结构，追踪调用关系并协助修复缺陷。',
    example: '从示例服务的搜索入口开始，列出到数据库查询的调用路径和涉及的文件。先给出检查计划，暂不修改文件。'
  },
  {
    title: 'Lovable', url: 'https://lovable.dev/', icon: 'lovable-color',
    category: '设计创作', tags: ['网站搭建', '应用原型'],
    summary: '通过对话搭建网站和应用原型，逐步试验布局与用户流程。',
    example: '设计一个读书小组的活动页，用示例数据展示活动时间、参与人数和报名表单。报名后可在本页取消。'
  }
];

const iconByUrl = new Map(aiTools.map(tool => [tool.url, '/public/ai/' + tool.icon + '.svg']));

module.exports = { aiTools, iconByUrl };
