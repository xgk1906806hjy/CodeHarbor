# 开发工具箱

游客可按工具类型、平台、语言和标签查找工具。详情展示工具与源码链接的目标域名、使用说明和评价。登录用户可提交工具、收藏、点赞并通过一级评论补充使用经验。

## 提交与审核

`POST /api/v1/tools` 新建，`PATCH /api/v1/tools/:id` 编辑，`DELETE /api/v1/tools/:id` 软删除。只有提交者能修改或删除。标题、摘要、正文、分类和标签沿用[博客字段限制](../blog/README.md)。工具类型存于 `category`，平台和语言分别使用 `platform` 和 `language`，各最多 64 个字符。

| 操作 | 结果 |
| --- | --- |
| 仅填名称保存 | `draft`，仅提交者可见 |
| 保存时传 `publish: true`，或调用 `POST /api/v1/tools/:id/publish` | 完整条目进入 `pending`，等待管理员处理 |
| 审核通过 | `published`，可公开访问 |
| 审核驳回 | `rejected`，提交者可查看意见、修改并重新提交 |
| 编辑已公开条目 | 重新进入 `pending`，审核通过前不公开 |
| 管理员下架 | `hidden`，恢复前禁止编辑和重新发布 |

## 访问与验收

发布需填写官方链接 `url`，源码链接 `sourceUrl` 可选。链接最多 2048 个字符，只接受 HTTP 和 HTTPS，拒绝包含用户名、密码、空格或反斜线的地址。访问公开工具时调用 `POST /api/v1/tools/:id/visit` 记录访问量。该接口不代用户抓取外站内容。

`GET /api/v1/tools` 支持 `category`、`platform`、`language`、`tag` 和[通用排序与分页](../search/README.md)。修改[工具实现](../../src/community/content.js)时，验证待审和下架内容在详情、搜索、收藏中均不可见，并检查改链后重审、访问计数和评论权限。

