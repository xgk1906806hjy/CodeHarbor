# 开发工具箱

游客可按工具类型、平台、语言和标签查找工具。详情展示工具与源码链接的目标域名、使用说明和评价。登录用户可提交工具、收藏、点赞并通过一级评论补充使用经验。

## AI 工具集合

从社区导航的「AI 工具」或工具箱顶部的「AI 工具集合」打开 `#ai-tools`。在站内按名称、用途或标签搜索，结合分类缩小范围。点名称阅读详情和使用示例，点卡片右下角的域名在新窗口访问外站。站内不会把搜索词、提示词或文件发给第三方，也无需配置模型密钥。

| 功能 | 规则 |
| --- | --- |
| 收录 | 公开工具带独立的 `AI` 标签即可入选，不区分大小写。集合的提交入口预填标签，仍需审核。移除标签、下架或停用作者后退出公开集合 |
| 分类 | 从 `GET /api/v1/categories?type=tool&tag=AI` 读取有公开条目的分类。演示目录包含对话助手、编程开发、搜索研究和设计创作 |
| 搜索 | 使用 `GET /api/v1/tools?tag=AI` 和通用检索参数，每页 15 条。分类、关键词、收藏范围和页码保存在地址中 |
| 收藏 | 登录后点击书签，可使用「只看收藏」。与个人中心使用同一记录，查询为 `GET /api/v1/users/me/favorites?type=tool&tag=AI` |

### 目录维护

- [演示清单](../../src/community/ai-tools.js)保存官方链接、用途、标签及示例。编辑者在更新前核对对应官网，不写入价格或账号可用性承诺。演示库只补齐缺失链接，修改已有条目的说明不会覆盖本地记录。
- 仅完整网址精确匹配的工具返回本站 `iconUrl`。本地图标来自 [LobeHub Icons](https://github.com/lobehub/lobe-icons) 的 `@lobehub/icons-static-svg` 1.107.0，保留 [MIT 声明](../../public/ai/LICENSE)。其他条目使用名称首字。浏览列表时不请求外站图标。
- 使用 `node --test tests/ai-tools.test.js` 核对标签、分类、审核、图标映射与重复补齐。使用 `npm run test:browser` 复查游客、筛选、详情、收藏和提交入口。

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

