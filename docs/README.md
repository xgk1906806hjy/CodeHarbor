# CodeHarbor 功能文档索引

每个子目录对应一个业务功能，统一包含 README.md 和 CHANGELOG.md。README.md 记录功能目标、用户流程、数据、接口、权限、状态和验收标准；CHANGELOG.md 记录按时间追加的变更。

## 功能目录
- [home](home/README.md) 介绍个性化推荐、社区推荐和关注动态。
- auth：注册、登录和会话。
- [blog](blog/README.md) 介绍发布、图片上传、审核规则与相关文章。
- [toolbox](toolbox/README.md) 包括工具提交、浏览、收藏和 AI 工具集合。
- [requirements](requirements/README.md) 介绍预算区间、响应和阶段管理。
- [interactions](interactions/README.md) 说明点赞、收藏、评论、作者与需求关注、通知。
- search：全局搜索、筛选和排序。
- moderation：审核、举报和内容治理。
- profile：个人资料和个人主页。
- admin：管理员后台。
- [ops](ops/README.md) 记录回环邮件、负载、在线备份与隔离恢复演练。
- [rsi](rsi/README.md) 记录 CLI 调研、Issue 领取、开发、验证及分支推送。参阅[变更记录](rsi/CHANGELOG.md)。

## AI 修改规则
修改某个功能前先读取该目录两个文件；完成后更新 CHANGELOG.md。跨功能修改需要同步更新所有受影响目录。

