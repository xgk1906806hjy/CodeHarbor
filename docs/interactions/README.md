# 互动与站内通知

游客可以阅读公开内容及一级评论。点赞、收藏、关注、评论、举报和查看个人互动记录需要登录。所有接口均使用 `/api/v1` 前缀。

## 关系与评论

[AI 工具集合](../toolbox/README.md)的书签与详情页的收藏按钮使用同一条关系。「只看收藏」按 `type=tool&tag=AI` 筛选个人收藏，取消后立即重查。游客点击书签先提示登录。

| 接口 | 规则 |
| --- | --- |
| `POST /interactions/likes` | 使用 `targetType`、`targetId` 和布尔值 `active`，可点赞公开内容和评论 |
| `POST /interactions/favorites` | 参数同上，支持博客、工具和需求 |
| `POST /interactions/follows` | 使用用户 `targetId` 和 `active`，不能关注自己 |
| `POST /requirements/:id/watch` | 使用布尔值 `active` 关注或取消关注需求，返回 `{active}`，与收藏和关注作者相互独立 |
| `GET /comments` | 按 `targetType`、`targetId` 分页查看公开评论 |
| `POST /comments` | 提交同样的目标字段与 1 至 2000 个字符的 `body` |
| `DELETE /comments/:id` | 评论者本人可软删除，管理员通过[审核接口](../moderation/README.md)隐藏或恢复 |

点赞、收藏和关注作者重复提交相同的目标状态返回当前 `active` 和 `count`。账号停用时，公开计数不包含该用户的互动和评论。个人收藏与关注分别在 `GET /users/me/favorites`、`GET /users/me/following` 分页查看，公开主页不提供这些私有记录。

## 通知与验收

需求关注使用独立关系表 `requirement_watches`，同一账号对同一需求最多一条。只有公开需求实际进入沟通中、已完成或已关闭时，才给当时仍在关注且账号正常的每位用户各发一条阶段提醒，包括主动关注的作者本人。编辑预算、重复更新同一阶段、关闭重试、下架和恢复都不会触发新的阶段提醒。取消关注或停用账号后不再投递。

阶段提醒在 `notifications.kind` 中标记为 `requirement-stage`，旧消息默认 `activity`。需求转为草稿、下架、删除或作者停用时，相关阶段提醒从通知列表和未读计数中隐藏，也无法被标记已读。恢复公开后按原已读状态显示，详情跳转始终重新校验权限。

新增点赞、评论、关注作者、需求响应和审核操作会通知其他相关用户。这些互动不会给操作者本人发消息。关注作者的通知跳到关注者资料，评论相关通知跳到所属内容。通知和对应业务操作在同一事务内写入。

`GET /notifications` 返回分页数据和未读总数 `unread`。追加 `unread=1` 只看未读。本人可使用 `POST /notifications/:id/read` 标记单条，或 `POST /notifications/read-all` 标记全部。重复标记不会影响其他消息。

修改[互动逻辑](../../src/community/interactions.js)时，验证重复点击、刷新后的有效计数、评论作者权限、他人通知不可操作，以及内容下架后收藏列表不再展示该内容。

