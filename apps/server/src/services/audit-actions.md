# 审计动作与 `detail` 字段约定

> 所有 `detail` 在写入前都会经过 `sanitizeDetail`：键名命中
> `password|passwd|secret|token|jwt|push_key|key` 的值统一替换为 `***`。
> 下列字段均**不得**携带密码 / 密钥明文，审计服务会兜底脱敏，但调用方仍应主动遵守。

| action | 触发场景 | `detail` 建议字段 | 说明 |
| :--- | :--- | :--- | :--- |
| `CREATE_BACKEND` | 管理员创建后端账号 | `{ backend_id, notify_url }` | `backend_id`、`notify_url` 均非敏感；**禁止**写入 `initial_password` / `jwt_key` / `push_key` |
| `CREATE_SERVICE` | 管理员创建服务账号 | `null` | 初始密码只在响应中返回一次，审计不记录 |
| `UPDATE_NOTIFY_URL` | 管理员修改回调地址，或后端账号本人修改自己的回调地址 | `{ old_url, new_url }` | 与设计文档 4.6 示例一致；本人修改时 `actor` 即目标账号；URL 与旧值相同时不写审计 |
| `UPDATE_STATUS` | 启用 / 禁用账号 | `{ old_status, new_status }` | 取值为 `active` / `disabled` |
| `RESET_PASSWORD` | 管理员重置密码 | `null` | 重置后 `must_change_password` 恒为 `true`（可由账号 / 登录响应观察），审计不重复记录；不记录新旧密码 |
| `CHANGE_PASSWORD` | 用户自助修改密码 | `null` | 不记录任何密码内容 |
| `ROTATE_JWT_KEY` | 轮换 JWT 密钥 | 管理员代轮换：`{ target_account_id, operator: 'admin' }`；本人轮换：`{ self: true }` | D12；只记录操作语义，不记录密钥 |
| `ROTATE_PUSH_KEY` | 轮换推送密钥 | 同 `ROTATE_JWT_KEY` | D12；只记录操作语义，不记录密钥 |
| `VIEW_JWT_KEY` | 后端账号查看自己的 JWT 密钥 | `{ self: true }` | 仅本人经 `POST /api/v1/backend/me/reveal-jwt-key` 查看当前明文时记录；不记录密钥，`GET /me` 不触发 |
| `VIEW_PUSH_KEY` | 后端账号查看自己的推送密钥 | `{ self: true }` | 同 `VIEW_JWT_KEY`（`reveal-push-key`） |

## 通用字段

审计服务自动写入以下列，调用方无需放进 `detail`：

- `actor_id` / `actor_username` / `actor_role`：操作人及其冗余快照。
- `target_account_id` / `target_username`：操作目标（可选）。
- `ip`：请求来源 IP（可选）。
- `created_at`：Unix ms，由实体 `@BeforeCreate` 自动填充。

## 类型限制

`detail` 只允许普通对象、数组与 JSON 标量（`string` / `number` / `boolean` / `null`）。
函数、`Symbol`、`undefined`、`Date`、`Map`、类实例等会替换为占位符；
`bigint` 转为字符串；循环引用与超深嵌套分别替换为 `[circular]` / `[max-depth]`。
