# GWS — 后台账号与密钥管理系统

统一管理管理员账号、后端账号（Backend）与服务账号（Service），提供账号生命周期管理、敏感密钥加密存储与自助轮换，以及基于角色的数据隔离。

## 环境要求

- **Node.js** >= 20
- **pnpm** >= 9（仓库使用 pnpm workspaces）
- **Bun** >= 1.4（后端运行时）
- **PostgreSQL**（远程实例，连接信息由环境变量提供）

## 快速开始

### 1. 安装依赖

```bash
pnpm install
```

### 2. 准备配置

配置分两层，叠加生效（环境变量覆盖 `config.yaml`）：

1. **必需的配置文件** `packages/config/config.yaml`（已被 `.gitignore`，不会提交）—— 服务启动时强制要求该文件存在，仅靠 `.env` 不够：

   ```bash
   cp packages/config/config.example.yaml packages/config/config.yaml
   ```

   编辑 `packages/config/config.yaml`，至少确认以下字段：

   - `database.url`：PostgreSQL 连接串，如 `postgres://user:pass@localhost:5432/gws`
   - `auth.jwtSecret`：JWT 签名密钥（生产务必用强随机值）
   - `security.appMasterKey`：AES-256-GCM 主密钥，加密 `jwt_key` / `push_key`（32 字节 hex）
   - `server.port`：API 监听端口（示例默认 `8080`，见下方「端口对齐」）

2. **可选：用环境变量覆盖密钥**（推荐，避免把密钥写进 `config.yaml`）：

   ```bash
   cp .env.example packages/config/.env.local   # 或仓库根目录的 .env.local
   ```

   常用覆盖变量（对应 `config.yaml` 嵌套键，大写 + 下划线）：

   | 环境变量 | 覆盖字段 | 说明 |
   | :--- | :--- | :--- |
   | `GWS_DATABASE_URL` | `database.url` | |
   | `GWS_AUTH_JWT_SECRET` | `auth.jwtSecret` | |
   | `GWS_SECURITY_APP_MASTER_KEY` | `security.appMasterKey` | |
   | `GWS_ALLOW_INSECURE_NOTIFY_URL`（别名 `GWS_SECURITY_ALLOW_INSECURE_NOTIFY_URL`） | `security.allowInsecureNotifyUrl` | 前后端共用：是否允许 `http://` 的 `notify_url`，默认 `false`（仅 `https://`）；前端构建时由 `vite.config.ts` 注入同一策略，改后需重新构建前端并重启服务端。仅本地/内网调试可设 `true` |
   | `GWS_ALLOW_PRIVATE_IP_NOTIFY_URL`（别名 `GWS_SECURITY_ALLOW_PRIVATE_IP_NOTIFY_URL`） | `security.allowPrivateIpNotifyUrl` | 前后端共用：是否允许指向本机/内网地址的 `notify_url`（含域名解析到内网，解析失败仍拒绝），默认 `false`。⚠️ 生产保持 `false`（SSRF/元数据地址风险），仅本地/内网调试开启 |
   | `GWS_SERVER_PORT` | — | 仅前端 dev 代理使用（见下） |
   | `GWS_WEB_PORT` | — | 仅前端 dev server 端口 |
   | `GWS_WEB_HOST` | — | 前端 dev server 监听地址，默认 `0.0.0.0`（允许内网 IP 访问）；仅本机访问设 `localhost` |
   | `GWS_WEB_HTTPS` / `GWS_WEB_HTTPS_CERT` / `GWS_WEB_HTTPS_KEY` | — | 默认 `false`（http 提供 dev server）；设 `true` 时后两项必填（证书/私钥路径） |
   | `VITE_ALLOW_HTTP_NOTIFY_URL` / `VITE_ALLOW_PRIVATE_IP_NOTIFY_URL` | — | 已弃用兼容：仅 `apps/web/.env` 中显式设置时覆盖前端表单策略（服务端不读取，两端可能不一致）；新配置请只改上面两行共享配置，迁移后删除本行变量，见 `apps/web/.env.example` |
   | `ADMIN_USERNAME` / `ADMIN_INITIAL_PASSWORD` | — | 仅 `db:seed` 使用 |

   生成强随机密钥：`openssl rand -hex 32`（`appMasterKey` / `jwtSecret` 均可用）。

### 3. 数据库迁移

```bash
pnpm db:migrate          # bun packages/db/src/scripts/migrate.ts up
pnpm db:migrate:status   # 查看迁移状态
```

### 4. 播种初始管理员

```bash
pnpm db:seed
```

- 仅在库中不存在 `role='admin'` 账号时创建；重复执行会输出「已存在管理员账号，跳过 seed」。
- 用户名取 `ADMIN_USERNAME`（默认 `admin`）。
- 密码优先取 `ADMIN_INITIAL_PASSWORD`；未配置时随机生成 16 位强密码并**只在 seed 输出中显示一次**，请立即保存。
- 新管理员 `must_change_password=true`，首次登录后强制改密。
- 该命令不会在服务启动时自动执行，避免生产环境意外创建账号。

### 5. 启动开发环境

```bash
pnpm dev    # 并行启动 API（Bun --watch）与 Web（Vite）
```

或分别启动：`pnpm dev:server`（仅 API）、`pnpm dev:web`（仅 Web）。

> **⚠️ 端口对齐（重要）**：API 监听 `config.yaml` 的 `server.port`（示例默认 `8080`）；而 Vite dev server 把 `/api` 代理到 `http://localhost:$GWS_SERVER_PORT`（**默认 `3000`**）。两者不一致会导致前端所有请求失败。二选一对齐：
> - 把 `config.yaml` 的 `server.port` 改为 `3000`（与 Vite 默认一致，最简单）；或
> - 启动 web 时显式指定：`GWS_SERVER_PORT=8080 pnpm dev:web`。

### 6. 验证启动

```bash
curl http://localhost:3000/api/v1/health
# 期望：{"code":0,"message":"ok","data":{"db":"up","now":...}}
# 数据库不可用时返回 503 + code 50001，但进程保持运行
```

浏览器打开 Web（默认 `http://localhost:5173`），用 seed 的管理员账号登录 → 按提示修改初始密码即可进入后台。

### 7. 生产构建与部署

```bash
pnpm build                             # 构建所有包；web 产物在 apps/web/dist
pnpm --filter @gws/server start        # 启动 API（bun apps/server/src/index.ts，无 watch）
```

- 前端 `baseURL` 为相对路径 `/api/v1`，生产环境需用 **Nginx 等反向代理** 把 `/api` 转发到 API 服务（`server.port`），并托管 `apps/web/dist`。
- `web.api_base_url` 配置项仅作运维参考，前端代码未读取；跨域独立部署请在反向代理层处理。

## 目录结构

```text
apps/         可独立运行的应用（server / web）
packages/     跨项目共用包（@gws/config / @gws/shared / @gws/db）
docs/         设计文档
```

## 安全注意事项

- 明文密码仅在创建 / 重置响应中显示一次，不落库、不写日志；`backend` 本人可经 `POST /api/v1/backend/me/reveal-jwt-key` / `reveal-push-key` 查看自己的当前 `jwt_key` / `push_key`（每次查看记审计，审计明细不含明文），`GET /me` 与列表仍仅返回掩码。
- `backend` 本人可经 `PATCH /api/v1/backend/me/notify-url` 修改自己的通知 URL（复用管理员侧同一套 URL 安全校验，实际变更记 `UPDATE_NOTIFY_URL` 审计；无法修改他人），管理员仍可经 `PATCH /api/v1/admin/backends/:id` 修改任意后端账号。
- `.env*`（除 `.env.example`）与 `config.yaml` 不得提交到版本库。
- 服务账号接口不返回任何密钥字段（含掩码）。
