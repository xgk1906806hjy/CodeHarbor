# CodeHarbor 功能文档索引

每个子目录对应一个业务功能，统一包含 README.md 和 CHANGELOG.md。README.md 记录功能目标、用户流程、数据、接口、权限、状态和验收标准；CHANGELOG.md 记录按时间追加的变更。

## 功能目录
- [home](home/README.md) 介绍个性化推荐、社区推荐和关注动态。
- [auth](auth/README.md) 介绍注册、登录和会话。
- [blog](blog/README.md) 介绍发布、图片上传、审核规则与相关文章。
- [toolbox](toolbox/README.md) 介绍工具提交、审核、评分榜和使用评价。
- [ai-tools](ai-tools/README.md) 介绍 AI 目录、资费说明、订阅源发现、巡检与提案审核。
- [requirements](requirements/README.md) 介绍预算区间、响应和阶段管理。
- [interactions](interactions/README.md) 介绍点赞、收藏、评论回复、提及、作者与需求关注及通知。
- [search](search/README.md) 介绍全局搜索、筛选和排序。
- [moderation](moderation/README.md) 介绍内容、评论、评价和举报处理。
- [profile](profile/README.md) 介绍个人资料、公开主页、贡献、等级和勋章。
- [admin](admin/README.md) 介绍后台管理、待办、运营和审计。
- [insights](insights/README.md) 介绍博主数据和运营看板的统计口径。
- [ops](ops/README.md) 记录回环邮件、负载、在线备份与隔离恢复演练。
- [rsi](rsi/README.md) 记录 CLI 调研、Issue 领取、开发、验证、分支推送与 AI 目录维护。参阅[变更记录](rsi/CHANGELOG.md)。

## AI 修改规则
修改某个功能前先读取该目录两个文件；完成后更新 CHANGELOG.md。跨功能修改需要同步更新所有受影响目录。

