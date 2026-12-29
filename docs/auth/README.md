# 认证与会话

浏览器按同源 Cookie 恢复会话，账号及会话保存在 SQLite。游客能访问公开页面。发布、互动、个人记录和管理页面在前端检查身份，写入和查询权限由服务端再次确认。

## 接口

统一前缀 `/api/v1/auth`。成功结构为 `{code:0,message:"ok",data}`，错误返回 HTTP 状态、业务码与中文提示。前端通过 [shared.js](../../public/shared.js) 提取 data。

| 方法与路径 | 输入 | data |
| --- | --- | --- |
| POST /register | username、email、password | 201，含 user，自动建立会话 |
| POST /login | identifier 为用户名或邮箱，password 为密码 | user |
| GET /me | 登录 Cookie | user |
| POST /logout | 当前会话 | ok |
| POST /forgot-password | email | ok，未注册邮箱返回相同内容 |
| POST /reset-password | token、password | ok，所有原会话失效 |

用户名允许 2 到 24 位中文、字母、数字、下划线和连字符。邮箱最长 254 字符。用户名忽略英文大小写，邮箱统一小写。密码 6 到 128 字符。注册接口忽略请求中的角色。管理员只能由[本地命令](../../scripts/admin.js)授予已核实的现有账号。

## 存储和状态

- 密码通过异步 scrypt 与独立随机盐计算摘要。首次启动从原账号 JSON 迁移，保留旧文件。Cookie 使用 HttpOnly、SameSite=Lax，配置 HTTPS 源后带 Secure。会话最长 7 天，可以跨服务重启。
- 重置码最长 15 分钟，重发使旧码失效，使用后不可重复。生产配置 SMTP，演示模式仅写最后一封本地邮件。配置和升级见[环境文档](../../doc/06-本地开发与环境.md)。
- 登录后发起业务写操作和退出时，前端发送 X-CodeHarbor-User。旧标签页和当前 Cookie 对应不同账号时返回 409，没有有效会话返回 401。此字段只检查一致性，不授予登录身份。停用、重置密码和提升管理员权限会撤销旧会话。
- 认证请求体上限 16 KiB。独立进程按地址每分钟限制注册 8 次、登录 12 次、申请重置 5 次、提交重置 8 次。触发时返回 429 与 Retry-After。
- 运行 `node --test tests/auth.test.js` 检查迁移、并发提交、重置码、离线授权、请求边界及旧会话失效。

## 本地投递验收

`node --test tests/ops-mail.test.js` 使用临时库和本机 SMTP 收件端，验证找回、重发、一次消费和旧会话撤销。测试不向外部邮箱发送邮件。上线前按[运维清单](../ops/README.md#上线前待验)验证正式通道。

