# 需求广场

发布者描述交付范围和技术要求。开发者通过“我有兴趣”发送站内说明，只有发布者能查阅响应列表。平台仅提供信息撮合，首版没有支付、担保或交易结算。

## 需求字段

正文支持[插入站内图片](../blog/README.md#图片处理与存储)，保存时会校验图片归属。图片校验失败会撤销同一请求中的预算与阶段变更，不会误发关注通知。

`POST /api/v1/requirements` 新建，`PATCH /api/v1/requirements/:id` 编辑，`DELETE /api/v1/requirements/:id` 软删除。标题、摘要、正文、分类和标签沿用[博客字段限制](../blog/README.md)。分类表示需求类型，技术栈保存在标签中。

- `budget` 和 `budgetMax` 表示预算下限和上限，均为 0 至 10 亿之间的整数，单位为元。上下限必须同时为 0（面议）或同时为正，且下限不能大于上限。
- `deadline` 是期望完成日期，格式为 `YYYY-MM-DD`，可留空。日期仅表达期望，停止招募由发布者决定。
- `status` 管理可见性。草稿填完必填字段后，保存时传 `publish: true` 或调用 `POST /api/v1/requirements/:id/publish` 公开发布。
- `stage` 表示协作阶段。发布后为 `open`，可进入 `discussing`、`completed` 或 `closed`。沟通中可完成或关闭。已完成、已关闭均为终态。发布者通过 PATCH 更新，或调用 `POST /api/v1/requirements/:id/close` 关闭。

## 预算与兼容

| 发布或修改时的输入 | 保存结果 | 展示 |
| --- | --- | --- |
| 两栏留空，或只填最低预算 0 | `budget=0, budgetMax=0` | 预算面议 |
| 只填最低预算 6000，或两栏都填 6000 | `budget=6000, budgetMax=6000` | ¥ 6,000 |
| 最低 4000，最高 8500 | `budget=4000, budgetMax=8500` | ¥ 4,000 – 8,500 |

旧客户端继续只发送 `budget` 即可设置单价或面议。PATCH 不含预算字段会保留原区间，只修改 `budgetMax` 会沿用下限。首次升级时 [SQLite 初始化](../../src/community/schema.js)将原有金额复制到上限，后续启动不会覆盖已编辑的区间。

筛选按闭区间相交匹配。只给 `minBudget` 时要求需求上限不低于该值，只给 `maxBudget` 时要求需求下限不高于该值。两个条件同时传入时都要满足。面议按 [0, 0] 参与筛选，单独设置最高预算会包含面议。最低预算大于零会排除面议。

## 关注进度

在需求列表或详情点击“关注需求”，登录后可通过 `POST /api/v1/requirements/:id/watch` 提交 `{"active":true}`，传 `false` 取消。响应返回 `active`，列表与详情的 `watching` 表示当前账号是否已关注。此操作不会自动收藏、关注作者或提交响应。

个人中心的“关注的需求”通过 `GET /api/v1/users/me/watching` 分页查询，仅展示本人关注的公开需求。作者可以关注自己的需求，关注后同样接收阶段提醒。不可见内容和重复请求的处理见[互动与站内通知](../interactions/README.md)。

## 响应与验收

`POST /api/v1/requirements/:id/responses` 接收 1 至 2000 个字符的 `body`。仅登录用户可响应公开且招募中的他人需求。首次响应与通知同事务写入，同一用户重复响应返回 409。发布者本人响应返回 403。

`GET /api/v1/requirements/:id/responses` 仅发布者可查看，其他用户和管理员均不能查看说明。响应人可在 `GET /api/v1/users/me/responses` 查到自己参与的公开需求。详情仅展示响应总数和本人是否已响应。

`GET /api/v1/requirements` 可组合 `stage`、`minBudget`、`maxBudget`、`tag` 和[通用筛选](../search/README.md)。首页仅展示招募中的公开需求。修改[需求逻辑](../../src/community/content.js)时，验证权限边界、响应去重、通知失败回滚、终态不可回退和已关闭需求不可响应。

