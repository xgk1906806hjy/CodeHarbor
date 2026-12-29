# AI 工具集合与维护

从 `#ai-tools` 搜索、筛选、收藏或查看评分榜。集合只展示带独立 AI 标签的公开工具。详情展示价格、用量限制、核对日期、资费来源和最近一次链接检查。未核实的信息标记为待核对，核对日期超过 90 个 UTC 自然日时提示复核。实际服务以官网为准。工具提交权限、评价和重审流程见[工具箱](../toolbox/README.md)。

## 人工维护

- 提交者在编辑器填写 `price`（80 字）、`usageLimits`（200 字）、`pricingUrl`（HTTP 或 HTTPS）和 `verifiedOn`（不晚于今天的 UTC 日期）。均可留空。作者修改已公开工具后仍须重审。编辑器只提交本次改动的资费字段。官方链接不变时保留其他资料，更换官方链接会清除旧的巡检和未重新填写的资费资料。
- 管理员可从公开 AI 工具详情打开“维护资费”。这会建立待审提案，原资料继续展示。后台“AI 目录”列出当前值和提议值，确认来源后通过或驳回。新增工具以通过审核的管理员身份发布。已有条目只更新资费资料，保留原作者、分类、正文和互动。
- `GET /api/v1/admin/ai-candidates` 支持 `status=pending|approved|rejected`、`page`、`pageSize`。`POST` 使用 `contentId` 与资费字段创建更新提案，未传字段保留原值，显式空字符串清除可选值。审批复用 `POST /api/v1/admin/moderation/:id/approve` 或 `reject`，传入 `targetType=aiCandidate` 和处理说明。只允许管理员，决策和日志写入同一事务。

## 通过 RSI 发现和检查工具

以下命令在仓库根目录运行。选择已经由 V3 服务初始化的目标数据目录，示例使用本机演示库。运行前确认自己有运维权限。`OPERATOR` 是该库中已启用管理员的用户名，命令不需要网站密码。只有有权读写数据库文件的本机运维才能执行写入，用户名仅记录经办人，不代替操作系统权限。

```sh
npm run rsi -- maintain-ai --data-dir .runtime/demo --source builtin
npm run rsi -- maintain-ai --data-dir .runtime/demo --source .runtime/catalog.json
npm run rsi -- maintain-ai --data-dir .runtime/demo --source .runtime/catalog.json --apply --operator OPERATOR
npm run rsi -- maintain-ai --data-dir .runtime/demo --check-links
```

- `--source builtin` 用站内维护的 15 个工具发现缺项。也可指定运维选择的本地 JSON 清单或明确授权的 HTTPS 订阅源。脚本不会抓取不受控网页或执行来源内容。一轮最多 100 项、256 KiB。重复运行会重新对比当前公开资料。
- 远程来源必须同时指定 `--allow-urls .runtime/approved-urls.json`。文件是最多 100 个完整 HTTPS 地址的 JSON 数组，例如 `["https://feeds.example.org/ai.json","https://tool.example.org/"]`。只写确实同意访问的地址。网络访问只用标准端口、公开 IPv4 和固定的解析地址，禁用凭据、参数、片段与自动跳转。来源须返回 JSON。每个请求限时 5 秒。
- `--check-links` 单独运行或随发现一起运行。未另给清单时只检查内置清单中与公开 AI 条目完全匹配的地址。有授权清单时改用清单内完全匹配的地址。按顺序发出 HEAD，不向外传递用户账号、搜索词或内容。**预览也会发出明确要求的网络请求**，默认只读数据库。生产网络仍建议配置出站策略。
- 默认返回 `preview`。只有 `--apply --operator OPERATOR` 才会在事务中建立提案并保存检查结果。写入前重新核对角色和链接，检查时间与状态会直接显示，不自动下架、删除或发布工具。没有检查记录时不显示可用性结论。操作结束即停止，下一次可用同一命令继续。遵循 [RSI](../rsi/README.md) 锁与暂停标记。

### 来源格式

以下为虚构示例。新增项需要 `title`、`url`、`category`、`summary`。首次收录使用纯文本简介作为正文并加 AI 标签。已有条目可只提供 URL 和变化的资费字段，未传字段保留原值。

```json
[
  {
    "title": "示例编程助手",
    "url": "https://tool.example.org/",
    "category": "编程开发",
    "summary": "生成单元测试草案。",
    "price": "按量付费",
    "usageLimits": "以账号额度为准",
    "pricingUrl": "https://tool.example.org/plans",
    "verifiedOn": "2026-12-01"
  }
]
```

| 返回字段 | 含义 |
| --- | --- |
| `changes[].status` | `new` 新发现，`update` 新资费，`unchanged` 无变动，`duplicate` 已待审或已驳回的相同提案，`conflict` 需要人工核对 |
| `checks[].status` | `available` 可访问，`missing` 返回 404 或 410，`restricted` 访问受限，`redirect` 发生跳转，`timeout` 超时，`error` 其他失败，`conflict` 巡检期间工具已改变 |

同一地址的冲突资料会阻断整批。受保护的重复地址、非 AI 工具、已删除记录、标题不符、过时核对日期和已有其他待审项不自动覆盖。发布时再次核对原记录。条目已变动时先驳回过期提案，再以新核对资料重提。已通过的历史价格可以在新变化后再次提出。链接检查与资费核对相互独立。

## 验收

执行 `node --test tests/ai-tools.test.js tests/catalog.test.js tests/maintenance.test.js tests/catalog-policy.test.js`，然后执行 `node tests/catalog-browser.js`。网络分支使用受控响应，确保不会访问外部工具。浏览器验证预审与发布、转义、编辑回填和过期资料。
