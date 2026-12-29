# CodeHarbor 码境

一个中文开发者社区，支持 Markdown 博客、工具提交与审核、开发需求发布和站内响应。首页由公开内容聚合，站内资讯展示最近发布的社区动态。搜索、收藏、评论、关注、通知、举报和后台管理共用同一个 SQLite 数据库。

## 启动

使用 Node.js 24 或更新版本，建议与验收环境一致的 24.13 及以上版本。在仓库根目录运行以下命令。

```sh
npm ci
npm run demo
```

访问 [本机社区](http://127.0.0.1:4173) 或 [AI 工具集合](http://127.0.0.1:4173/#ai-tools)。演示库位于 `.runtime/demo/`，包含 3 篇文章、3 个通用开发工具、15 个 AI 工具和 3 个示例需求。可自行注册账号，演示邮件只落在该目录下的 `last-reset.json`，没有通用测试密码。

在「AI 工具」中按用途筛选，点名称查看使用示例，点域名访问外部网站。登录后可以收藏或提交新工具。正常模式的集合展示本站已审核通过、带 `AI` 标签的工具，不会自动导入演示数据。详见[工具箱说明](docs/toolbox/README.md)。

- [首页](docs/home/README.md)的博客和工具按时效、内容完整度与互动排序。登录后可以在个性化与社区推荐之间切换。
- [博客](docs/blog/README.md)可以上传封面、插入 Markdown 图片。命中规则的文章进入人工审核，详情按共同标签和分类推荐相关文章。[个人资料](docs/profile/README.md)支持上传头像。
- [需求](docs/requirements/README.md)支持单价、区间及面议。关注需求后可在个人中心查看，阶段变更会收到站内通知。
- [评论区](docs/interactions/README.md)可以回复、展开楼内讨论和提及用户。通知可直接定位到原回复。[个人主页](docs/profile/README.md)显示贡献、积分来源、等级和勋章。
- [工具箱](docs/toolbox/README.md)和 AI 集合可查看评分榜，非提交者可以打分并分享使用体验。[AI 目录](docs/ai-tools/README.md)支持资费、使用限制、自动发现、链接巡检和管理员审核。
- [博主数据与运营看板](docs/insights/README.md)支持近 7 天和 30 天的阅读与互动趋势。本人从个人中心进入，管理员从管理后台进入。

正式使用执行 `npm start`，默认使用 `.runtime/codeharbor.sqlite`，仅监听回环地址。与演示库独立。初始化时若同目录存在旧版 `auth-users.json`，会在事务内导入账号和密码摘要，保留原文件。旧浏览器草稿、收藏及模拟响应没有可信作者信息，不会自动上传或删除。升级前先备份数据，旧版服务无法读取新数据库。

首次启动此版本会把 V1 或 V2 库升级为 SQLite 结构版本 3。请先按[备份恢复说明](doc/08-部署与运维.md)留存旧版快照。安装依赖时须保留 `sharp` 的平台组件，站内图片、讨论、评价、按日统计和目录提案随数据库备份。

在本机核对已注册的用户名后，可通过以下命令授予管理员权限。用户须重新登录，进入个人中心的管理后台。处理演示库时，先将 `CODEHARBOR_DATA_DIR` 指向 `.runtime/demo`。

```sh
npm run admin -- 已核对的用户名
```

[配置、邮件和迁移](doc/06-本地开发与环境.md) · [部署和备份](doc/08-部署与运维.md) · [接口清单](doc/10-首版接口清单.md)

## 验证

```sh
npm test
npm run test:browser
npm run test:load
npm run verify
```

`verify` 顺序执行前三项。测试使用临时数据库、回环 SMTP 和本机随机端口，不会外发邮件。浏览器验收优先复用本机浏览器，缺少可用浏览器时执行 `npx playwright install chromium`。截图位于 `output/playwright/`，不随仓库发布。详见[验收矩阵](doc/11-验收矩阵.md)与[运维演练](docs/ops/README.md)。

## 开发入口

| 路径 | 职责 |
| --- | --- |
| [index.html](index.html)、[app.js](app.js)、[public/](public/)、[styles.css](styles.css) | 原生 ES 模块、路由、表单、阅读与响应式页面 |
| [server.js](server.js)、[src/](src/) | Node HTTP 服务、身份认证、SQLite 迁移、社区业务与审计 |
| [tests/](tests/) | 模块、接口、浏览器与迭代脚本回归 |
| [scripts/](scripts/) | 本地管理员维护和 CLI 子智能体协作 |
| [产品需求](产品需求文档.md)、[开发文档](doc/README.md)、[功能文档](docs/README.md) | 产品边界、接口契约、功能与变更记录 |
| [designs/](designs/README.md) | 独立历史设计方案，主站复用图标 |

## CLI 迭代

`npm run rsi -- status` 查看本地队列。按[子智能体运行手册](docs/rsi/README.md)进行调研、发布和认领 Issue、开发、复核、验证与独立分支推送。默认不写远端。脚本按指定轮数运行，支持暂停和断点恢复，不安装常驻服务。

用 `npm run rsi -- maintain-ai --data-dir .runtime/demo --source builtin` 可在演示库只读预览缺失条目。指定订阅源或链接巡检前先核对[允许访问的地址与写入选项](docs/ai-tools/README.md)。该命令不消耗模型额度。

协作前阅读 [AGENTS.md](AGENTS.md) 和[当前上下文](doc/12-AI项目治理.md)。首版没有实时聊天、在线代码执行、支付担保或原生 App。

## 许可

[MIT](LICENSE)
