# 举报与内容审核

已登录用户可以举报其他人的公开博客、工具、需求、评论和账号。管理员处理举报和调整内容状态。公开列表、详情、首页、搜索、分类、标签、收藏与个人主页遵循同一可见性规则。

## 举报处理

- `POST /api/v1/reports` 接收 `targetType`、`targetId` 和 1 至 500 个字符的 `reason`。禁止举报自己或自己的内容。同一用户对同一对象已有未处理举报时返回 409。
- 管理员通过 `GET /api/v1/admin/reports` 查看分页队列，按 `status=open` 或 `status=resolved` 筛选。
- `POST /api/v1/admin/reports/:id/resolve` 记录处理人、时间和 `note`。处理举报只改变举报状态。如需下架或停用账号，须单独执行相应操作。

## 审核状态

管理员调用 `POST /api/v1/admin/moderation/:id/:action`，请求体包含 `targetType` 和最长 500 个字符的处理说明 `note`。

| 操作 | 允许的状态变化 |
| --- | --- |
| `approve` | 待审工具 `pending` → `published` |
| `reject` | 待审工具 `pending` → `rejected` |
| `hide` | 已发布内容或评论 `published` → `hidden` |
| `restore` | 已下架内容或评论 `hidden` → `published` |

不合法的状态变化返回 409。管理员无法将私人草稿直接发布。下架内容作者可查看状态和审核意见，恢复前不能改写或重新发布。管理员操作、状态变化和通知在同一事务中保存。

修改[审核逻辑](../../src/community/moderation.js)时，核对[后台权限](../admin/README.md)，并验证重复举报、越权审核、驳回重提、隐藏与恢复、公开计数、事务失败回滚及操作日志。

