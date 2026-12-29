# 需求广场

发布者描述交付范围和技术要求。开发者通过“我有兴趣”发送站内说明，只有发布者能查阅响应列表。平台仅提供信息撮合，首版没有支付、担保或交易结算。

## 需求字段

`POST /api/v1/requirements` 新建，`PATCH /api/v1/requirements/:id` 编辑，`DELETE /api/v1/requirements/:id` 软删除。标题、摘要、正文、分类和标签沿用[博客字段限制](../blog/README.md)。分类表示需求类型，技术栈保存在标签中。

- `budget` 是整数金额，单位为元，支持 0 至 10 亿，0 表示面议。
- `deadline` 是期望完成日期，格式为 `YYYY-MM-DD`，可留空。日期仅表达期望，停止招募由发布者决定。
- `status` 管理可见性。草稿填完必填字段后，保存时传 `publish: true` 或调用 `POST /api/v1/requirements/:id/publish` 公开发布。
- `stage` 表示协作阶段。发布后为 `open`，可进入 `discussing`、`completed` 或 `closed`。沟通中可完成或关闭。已完成、已关闭均为终态。发布者通过 PATCH 更新，或调用 `POST /api/v1/requirements/:id/close` 关闭。

## 响应与验收

`POST /api/v1/requirements/:id/responses` 接收 1 至 2000 个字符的 `body`。仅登录用户可响应公开且招募中的他人需求。首次响应与通知同事务写入，同一用户重复响应返回 409。发布者本人响应返回 403。

`GET /api/v1/requirements/:id/responses` 仅发布者可查看，其他用户和管理员均不能查看说明。响应人可在 `GET /api/v1/users/me/responses` 查到自己参与的公开需求。详情仅展示响应总数和本人是否已响应。

`GET /api/v1/requirements` 可组合 `stage`、`minBudget`、`maxBudget`、`tag` 和[通用筛选](../search/README.md)。首页仅展示招募中的公开需求。修改[需求逻辑](../../src/community/content.js)时，验证权限边界、响应去重、通知失败回滚、终态不可回退和已关闭需求不可响应。

