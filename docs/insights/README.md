# 数据中心与运营看板

| 入口 | 权限 | 接口 |
| --- | --- | --- |
| `#me?tab=insights` | 当前登录作者 | `GET /api/v1/users/me/insights` |
| `#admin?tab=insights` | 管理员 | `GET /api/v1/admin/insights` |

两个入口都支持 `days=7` 或 `30`，默认近 7 个 UTC 自然日，包含当天。按日返回 `daily`，按区间返回 `summary`。通过选择指标查看趋势和逐日数值，刷新和返回保留筛选。权限和筛选都在服务端校验。

- [博主数据](../blog/README.md)仅统计当前作者的公开博客。可按阅读、互动、点赞、收藏或评论排名，使用 `page` 和 `pageSize` 翻页。累计阅读与当期阅读分开显示。
- [运营看板](../admin/README.md)汇总注册、去重发布作者、内容类型、阅读、工具访问、互动、举报和审核，待办入口显示当前作品、目录提案和举报队列，目录有待审时才显示快捷入口。区间活跃作者去重计算，不等于逐日作者数相加。
- `content_daily_views` 按内容和 UTC 日期累计公开阅读、工具访问，不保留访客身份。采集开始时间为 `trafficStartedAt`，早于起始日的访问量为 `null`，首日仅涵盖实际采集时段。升级前的累计量仍保留。
- 互动量按点赞、收藏及可见评论的创建日期统计，含回复。取消、隐藏、删除、内容转私有或账号停用会影响对应日期的有效量。评论区翻页不累计文章阅读。评分与星级独立于上述三项。

修改 [聚合查询](../../src/community/insights.js) 或 [看板组件](../../public/insights.js) 时，运行 `node --test tests/insights.test.js` 与 `node tests/insights-browser.js`。同时核对时区、空态、缺失历史、翻页、权限和小屏操作。
