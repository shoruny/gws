# 后台账号与密钥管理系统 — 技术设计文档

## 1. 系统概述与技术栈

本系统用于统一管理**管理员账号**、**后端账号（Backend）**与**服务账号（Service）**，实现账号生命周期管理、敏感密钥（`jwt_key` / `push_key`）加密存储与自助轮换，以及基于角色的严格数据隔离。

### 1.1 技术栈选型

| 层级 | 选型 | 说明 |
| :--- | :--- | :--- |
| **后端运行时** | **Bun + TypeScript** | 原生 TS 支持、内置高性能密码哈希 (`Bun.password`) 与加密能力 |
| **后端 Web 框架** | **Hono** | 轻量、类型安全、与 Bun 原生契合，内置中间件与 Zod 校验生态 |
| **数据库 & ORM** | **PostgreSQL + MikroORM** | 使用 PostgreSQL 与 MikroORM（`@mikro-orm/postgresql`）进行数据持久化与迁移管理 |
| **配置中心（Monorepo）** | **独立配置包 (`@gws/config`)** | 单一配置文件与强类型校验模块，供 `server`、`web` 及后续各子项目统一引用 |
| **前端框架** | **Vue 3 + TypeScript + Vite** | Composition API (`<script setup>`) + Pinia + Vue Router |
| **UI 组件库** | **Element Plus** | 表单、表格、弹窗、消息提示等全套后台组件 |
| **样式方案** | **Scoped CSS / SCSS + CSS Variables** | **严格禁止使用 TailwindCSS**，使用 Element Plus 布局组件（`el-container` / `el-row` / `el-col`）与自定义 SCSS |

---

## 2. 角色与权限矩阵（RBAC）

系统包含三种角色：`admin`（管理员）、`backend`（后端账号）、`service`（服务账号）。

| 功能模块 | 具体操作 | 管理员 (`admin`) | 后端账号 (`backend`) | 服务账号 (`service`) |
| :--- | :--- | :---: | :---: | :---: |
| **账号管理** | 创建后端账号 / 服务账号 | ✅ | ❌ | ❌ |
| **账号管理** | 启用 / 禁用账号 | ✅ | ❌ | ❌ |
| **账号管理** | 重置账号密码（系统生成，仅显一次） | ✅ | ❌ | ❌ |
| **后端配置** | 查看后端账号列表 | ✅（全部） | ❌（仅看自己） | ✅（只读列表） |
| **后端配置** | 修改 `notify_url` | ✅（全部） | ✅（仅自己） | ❌ |
| **后端配置** | 查看 `backend_id` | ✅ | ✅（仅自己） | ✅ |
| **密钥管理** | 查看 `jwt_key` / `push_key` | 仅创建时显示一次，平时脱敏 | 可查看自己的当前明文（`reveal-*`，每次记审计），列表平时脱敏 | ❌（**接口不返回**） |
| **密钥管理** | 更换/轮换 `jwt_key` / `push_key` | ✅（可代为重置） | ✅（仅自己） | ❌ |
| **审计日志** | 查看审计记录 | ✅（全部 + 时间/账号过滤） | ✅（仅与自己相关 + 时间过滤） | ✅（全部 + 时间过滤） |
| **个人安全** | 修改自己的登录密码 | ✅ | ✅ | ✅ |

> [!IMPORTANT]
> **一次性明文原则**：
> 1. 账号创建或密码重置时，密码由后端**随机生成**，仅在本次 API 响应中返回明文一次，数据库仅存不可逆哈希（Argon2id）。
> 2. `jwt_key` 和 `push_key` 在创建或轮换时由后端随机生成并返回明文一次；平时列表与详情接口仅返回脱敏掩码（如 `jk_****a1b2`），服务账号接口则**完全不返回**这两个字段。例外：`backend` 本人可经 `POST /api/v1/backend/me/reveal-jwt-key` / `reveal-push-key` 查看自己当前密钥明文（每次查看记 `VIEW_*` 审计，审计明细不含明文），`GET /me` 本身仍只返回掩码。

---

## 3. 数据库设计

以下 DDL 基于 PostgreSQL 标准编写（使用 MikroORM Entity 定义与迁移管理）：

### 3.1 `accounts`（统一账号表）

```sql
CREATE TABLE accounts (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,           -- Bun.password.hash (Argon2id)
  role TEXT NOT NULL CHECK (role IN ('admin', 'backend', 'service')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE, -- 首次登录是否提示修改密码
  created_by BIGINT REFERENCES accounts(id),
  created_at BIGINT NOT NULL,            -- Unix 时间戳 (ms)
  updated_at BIGINT NOT NULL
);
```

### 3.2 `backend_profiles`（后端账号扩展配置表，1:1 关联 `accounts`）

```sql
CREATE TABLE backend_profiles (
  account_id BIGINT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  backend_id TEXT NOT NULL UNIQUE,       -- 业务唯一标识，如 bk_9f8a7b6c5d4e
  jwt_key_enc TEXT NOT NULL,             -- AES-256-GCM 加密后的 jwt_key
  jwt_key_mask TEXT NOT NULL,            -- 脱敏展示值，如 jk_****8f2a
  push_key_enc TEXT NOT NULL,            -- AES-256-GCM 加密后的 push_key
  push_key_mask TEXT NOT NULL,           -- 脱敏展示值，如 pk_****3c1d
  notify_url TEXT NOT NULL,              -- 回调 URL（管理员或后端账号本人可改）
  jwt_key_updated_at BIGINT NOT NULL,
  push_key_updated_at BIGINT NOT NULL
);
```

### 3.3 `audit_logs`（审计日志表）

```sql
CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT NOT NULL REFERENCES accounts(id),
  actor_username TEXT NOT NULL,          -- 冗余记录操作人用户名，明确展示“是谁改的”
  actor_role TEXT NOT NULL,              -- 操作人角色 (admin / backend / service)
  action TEXT NOT NULL,                  -- 如 CREATE_BACKEND, ROTATE_JWT_KEY, UPDATE_NOTIFY_URL
  target_account_id BIGINT REFERENCES accounts(id),
  target_username TEXT,                  -- 冗余记录目标账号用户名
  detail JSONB,                          -- JSONB 格式，严禁记录明文密码与密钥
  ip TEXT,
  created_at BIGINT NOT NULL             -- Unix 时间戳 (ms)
);

CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_actor_id ON audit_logs(actor_id);
CREATE INDEX idx_audit_logs_target_account_id ON audit_logs(target_account_id);
```

---

## 4. REST API 接口规范

所有接口统一前缀 `/api/v1`，除登录接口外均需在 Header 携带 `Authorization: Bearer <access_token>`。

### 4.1 统一响应格式

```json
// 成功
{
  "code": 0,
  "message": "ok",
  "data": {}
}

// 失败
{
  "code": 40301,
  "message": "无权访问该资源",
  "data": null
}
```

### 4.2 认证与个人接口（所有角色）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | 登录，返回 `access_token` 与当前用户信息 (`id`, `username`, `role`) |
| `GET` | `/api/v1/auth/me` | 获取当前登录态信息 |
| `POST` | `/api/v1/auth/change-password` | 修改自己的登录密码（需校验旧密码） |

### 4.3 管理员接口（仅 `role = admin`）

#### 1) 创建后端账号
- `POST /api/v1/admin/backends`
- **请求体**：
  ```json
  {
    "username": "backend_app_01",
    "notify_url": "https://api.example.com/webhook/notify"
  }
  ```
- **响应体（仅此一次返回明文凭证）**：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "id": 12,
      "username": "backend_app_01",
      "backend_id": "bk_a1b2c3d4e5f6",
      "notify_url": "https://api.example.com/webhook/notify",
      "initial_password": "K9#mP2$vL8@xQ4!n",
      "jwt_key": "jk_9f8e7d6c5b4a3210...",
      "push_key": "pk_1a2b3c4d5e6f7890..."
    }
  }
  ```

#### 2) 创建服务账号
- `POST /api/v1/admin/services`
- **请求体**：`{ "username": "svc_monitor_01" }`
- **响应体（仅此一次返回明文密码）**：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "id": 13,
      "username": "svc_monitor_01",
      "initial_password": "R7!wT5#bN3@yM9$k"
    }
  }
  ```

#### 3) 账号列表与管理
- `GET /api/v1/admin/accounts?role=backend&page=1&page_size=20`：分页查询账号（密钥仅返回 `jwt_key_mask` / `push_key_mask`）
- `PATCH /api/v1/admin/backends/:id`：修改后端账号的 `notify_url` 或 `status`
- `PATCH /api/v1/admin/services/:id`：修改服务账号的 `status`
- `POST /api/v1/admin/accounts/:id/reset-password`：重置指定账号密码，系统生成新密码并返回明文一次

### 4.4 后端账号自助接口（仅 `role = backend`，强制绑定 `ctx.user.id`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/backend/me` | 查看自己的 `backend_id`、`notify_url`、`jwt_key_mask`、`push_key_mask` 及最近更新时间 |
| `PATCH` | `/api/v1/backend/me/notify-url` | 修改自己的 `notify_url`（请求体 `{ "notify_url": "..." }`；与旧值相同为无变更直接返回；成功返回更新后的本人配置并记 `UPDATE_NOTIFY_URL` 审计）。`PATCH /api/v1/backend/me` 为同一操作的别名 |
| `POST` | `/api/v1/backend/me/rotate-jwt-key` | 更换自己的 `jwt_key`，返回新 `jwt_key` 明文（仅此一次） |
| `POST` | `/api/v1/backend/me/rotate-push-key` | 更换自己的 `push_key`，返回新 `push_key` 明文（仅此一次） |
| `POST` | `/api/v1/backend/me/reveal-jwt-key` | 查看自己当前 `jwt_key` 明文（解密返回，记 `VIEW_JWT_KEY` 审计，`Cache-Control: no-store`） |
| `POST` | `/api/v1/backend/me/reveal-push-key` | 查看自己当前 `push_key` 明文（解密返回，记 `VIEW_PUSH_KEY` 审计，`Cache-Control: no-store`） |

> [!NOTE]
> 后端账号只能通过 `PATCH /api/v1/backend/me/notify-url` 修改**自己的** `notify_url`（强制使用鉴权上下文中的本人 id，请求体/查询参数不能指定其他账号，与管理员侧共用同一套 URL 安全校验与 `UPDATE_NOTIFY_URL` 审计）；任何尝试调用 `/api/v1/admin/*` 的请求仍由 RBAC 中间件直接返回 `403 Forbidden`。详见 8.6。

### 4.5 服务账号接口（`role = service` 或 `admin`）

- `GET /api/v1/service/backends?page=1&page_size=20&keyword=`
- **严格字段裁剪（DTO 隔离）**：数据库查询不读取 `jwt_key_enc`、`push_key_enc`、`jwt_key_mask`、`push_key_mask`。
- **响应体示例**：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "total": 1,
      "items": [
        {
          "id": 12,
          "username": "backend_app_01",
          "backend_id": "bk_a1b2c3d4e5f6",
          "notify_url": "https://api.example.com/webhook/notify",
          "status": "active",
          "created_at": 1733320000000
        }
      ]
    }
  }
  ```

### 4.6 审计日志接口（所有角色，按角色自动隔离范围）

- `GET /api/v1/audit-logs`
- **查询参数**：
  - `page` / `page_size`：分页参数（所有角色）
  - `start_time` / `end_time`：Unix 时间戳 (ms)，时间范围过滤（**所有角色均支持**）
  - `account_id`（或 `keyword`）：账号过滤，匹配 `actor_id` 或 `target_account_id`（**仅 `admin` 生效**，非管理员传入时忽略或拒绝）
- **数据范围规则（后端强制）**：
  - `admin`：可查看**全部**审计日志，支持时间过滤 + 账号过滤。
  - `service`：可查看**全部**审计日志，支持时间过滤。
  - `backend`：后端强制拼接 `WHERE (target_account_id = ctx.user.id OR actor_id = ctx.user.id)`，**仅能看到与自己相关的内容**，支持时间过滤。
- **响应体示例**（明确返回操作人与操作时间）：
  ```json
  {
    "code": 0,
    "message": "ok",
    "data": {
      "total": 2,
      "items": [
        {
          "id": 101,
          "action": "UPDATE_NOTIFY_URL",
          "actor_id": 1,
          "actor_username": "admin",
          "actor_role": "admin",
          "target_account_id": 12,
          "target_username": "backend_app_01",
          "detail": {
            "old_url": "https://old.example.com/hook",
            "new_url": "https://api.example.com/webhook/notify"
          },
          "ip": "203.0.113.10",
          "created_at": 1733321000000
        }
      ]
    }
  }
  ```

---

## 5. 安全设计要点

1. **密码生成与存储**
   - 使用 `crypto.getRandomValues` 生成 16 位强随机密码（包含大小写字母、数字、特殊字符）。
   - 使用 `Bun.password.hash(plain, { algorithm: "argon2id" })` 存储，永不落库明文。
2. **密钥加密存储**
   - `jwt_key`（前缀 `jk_` + 32 字节随机 Hex/Base64Url）和 `push_key`（前缀 `pk_` + 32 字节随机 Hex/Base64Url）使用环境变量 `APP_MASTER_KEY` 通过 **AES-256-GCM**（每次随机 IV）加密后存入数据库。
   - 同时保存脱敏掩码（保留前缀与末 4 位），日常展示无需解密。
3. **服务账号零泄露隔离**
   - 服务账号专用 Query 与 Response DTO 物理隔离密钥字段，不依赖前端隐藏。
4. **`notify_url` 安全校验**
   - 仅允许 `https://`（本地开发可通过环境变量放开 `http://`），禁止内网/环回地址（`127.0.0.1`、`localhost`、`10.0.0.0/8`、`169.254.169.254` 等）以防 SSRF。
5. **操作审计**
   - 所有账号创建、状态变更、密码重置、密钥轮换、`notify_url` 修改均写入 `audit_logs`。

---

## 6. 前端页面与交互规划（Vue 3 + Element Plus，无 TailwindCSS）

### 6.1 路由与菜单（按角色动态渲染）

- **公共页面**
  - `/login`：登录页（`el-card` + `el-form`）
- **管理员视图 (`admin`)**
  - `/admin/backends`：后端账号管理（列表、`el-table`、创建后端账号弹窗、编辑 `notify_url` 弹窗、启用/禁用、重置密码）
  - `/admin/services`：服务账号管理（列表、创建服务账号弹窗、启用/禁用、重置密码）
  - `/audit-logs`：审计日志（全部记录；筛选栏包含 `el-date-picker` 时间范围选择 + 账号筛选器）
- **后端账号视图 (`backend`)**
  - `/backend/profile`：我的凭证与配置
    - 使用 `el-descriptions` 展示 `backend_id`（带一键复制）、`notify_url`（本人可通过弹窗编辑自己的通知 URL，前端做字面量校验、服务端做完整安全校验）
    - `jwt_key` 与 `push_key` 展示脱敏掩码 + 最近更新时间 + **“更换密钥”** 按钮（需二次确认 `ElMessageBox.confirm`）
  - `/audit-logs`：我的审计记录（仅展示与自己相关的记录，表格明确列示**操作人（用户名+角色）**、操作类型、变更详情与**操作时间**；筛选栏包含 `el-date-picker` 时间范围选择）
- **服务账号视图 (`service`)**
  - `/service/backends`：后端账号列表（纯只读 `el-table`，展示 `username`、`backend_id`（带复制按钮）、`notify_url`、`status`；无编辑按钮、无密钥列）
  - `/audit-logs`：审计日志（全部记录；筛选栏包含 `el-date-picker` 时间范围选择）

### 6.2 一次性凭证展示弹窗（核心交互组件）

创建账号、重置密码或轮换密钥成功后，弹出不可误触关闭的 `el-dialog`（`close-on-click-modal="false"`）：
- 顶部使用 `el-alert type="warning"` 醒目提示：**“以下凭证仅显示一次，关闭后将无法再次查看，请立即复制并妥善保存。”**
- 每一项凭证（初始密码 / `jwt_key` / `push_key`）配备只读 `el-input` 与**一键复制**按钮。
- 底部确认按钮文案为“我已保存，关闭窗口”。

### 6.3 样式规范（禁用 TailwindCSS）
- 全局样式放在 `src/styles/variables.scss` 和 `src/styles/layout.scss`。
- 页面布局统一使用 Element Plus 的 `el-container`、`el-aside`、`el-header`、`el-main` 与标准 Flexbox/Grid。
- 组件内使用 `<style scoped lang="scss">`。

---

## 7. 项目目录结构（pnpm workspaces）

遵照 `pnpm-workspace.yaml`（`apps/*`、`packages/*`）配置，采用 Monorepo 结构：`apps/` 存放可部署应用（API 与 Web UI），`packages/` 存放共用包（`@gws/config` 统一配置、`@gws/shared` 共享类型与枚举、`@gws/db` 数据层）：

```text
gws/
├── pnpm-workspace.yaml             # packages: ['apps/*', 'packages/*']
├── package.json                    # 根包 (name: "gws")，聚合 dev / build / lint 脚本
├── docs/
│   └── system_design.md            # 系统设计文档
├── apps/                           # 可独立运行的应用
│   ├── server/                     # @gws/server：Bun + TypeScript API（引用 @gws/config, @gws/shared, @gws/db）
│   │   ├── src/
│   │   │   ├── index.ts            # 入口
│   │   │   ├── db/                 # 迁移脚本等（ORM 配置、entities、migrations 由 @gws/db 提供）
│   │   │   ├── middleware/         # JWT 鉴权、RBAC 权限校验、错误处理
│   │   │   ├── routes/             # auth / admin / backend / service / audit-logs 路由
│   │   │   ├── services/           # 业务逻辑与审计日志
│   │   │   └── utils/              # 密码生成、AES-256-GCM 加密、URL 校验
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── web/                        # @gws/web：Vue 3 + Vite + Element Plus (无 TailwindCSS)
│       ├── src/
│       │   ├── api/                # Fetch/Axios 封装与接口调用
│       │   ├── components/         # OneTimeSecretDialog.vue 等公共组件
│       │   ├── layouts/            # AdminLayout.vue (el-container)
│       │   ├── router/             # 路由与角色守卫
│       │   ├── stores/             # Pinia auth store
│       │   ├── styles/             # variables.scss / layout.scss
│       │   └── views/              # login / admin / backend / service / audit-logs 页面
│       ├── package.json
│       └── vite.config.ts
└── packages/                       # 仅存放跨项目共用包
    ├── config/                     # @gws/config：独立配置项目，维护单份配置文件与校验逻辑，供各子项目共用
    │   ├── config.yaml             # 唯一配置文件（PostgreSQL 连接、JWT、主密钥、服务端口、前端 API 地址等）
    │   ├── config.example.yaml     # 配置模板
    │   ├── src/
    │   │   ├── schema.ts           # Zod 配置结构校验（支持环境变量覆盖）
    │   │   └── index.ts            # 导出统一加载函数与强类型配置对象
    │   ├── package.json
    │   └── tsconfig.json
    ├── shared/                     # @gws/shared：前后端共享类型、角色/动作枚举、DTO、错误码
    │   ├── src/
    │   │   ├── enums.ts            # Role, AccountStatus, AuditAction
    │   │   ├── dto.ts              # API 请求/响应类型定义
    │   │   └── index.ts
    │   ├── package.json
    │   └── tsconfig.json
    └── db/                         # @gws/db：MikroORM 配置、实体、迁移与自定义类型（供多个 app 复用）
        ├── src/
        │   ├── mikro-orm.config.ts # 实体注册与迁移目录（基于 import.meta.url）
        │   ├── orm.ts              # initORM / getORM / checkDatabase
        │   ├── entities/           # account / backend-profile / audit-log
        │   ├── types/              # BigIntNumberType / UnixMsType
        │   ├── migrations/         # MikroORM 迁移文件
        │   └── index.ts            # 统一导出
        ├── package.json
        └── tsconfig.json
```

## 8. 实现补充说明

本节登记实现中相对本文第 4 节接口清单与第 5 节安全设计的**补充或偏离**，作为设计文档的权威补丁（决策出处见 `docs/PROGRESS.md` 的「关键决策」表）。

### 8.1 运维健康检查接口（D10）

- `GET /api/v1/health`：**不属于业务接口**，不参与鉴权与 RBAC，供负载均衡 / 容器探针使用。
- 数据库可用时返回 `200`：`{"code":0,"message":"ok","data":{"db":"up","now":<ms>}}`。
- 数据库不可用时返回 `503` + `code=50001`（`INTERNAL_ERROR`），但**进程保持运行**，便于编排层判定就绪而不直接杀进程。
- 实现见 `apps/server/src/app.ts`（`checkDatabase` 来自 `@gws/db`）。

### 8.2 管理员代轮换密钥接口（D12，2026-12-04 用户确认）

第 4.2 节接口清单未列，权限矩阵（第 2 节）也未覆盖，此处补充：

- `POST /api/v1/admin/backends/:id/rotate-jwt-key`
- `POST /api/v1/admin/backends/:id/rotate-push-key`
- 仅 `admin` 可调用；目标账号必须是 `role='backend'`，否则返回 `40401`（`NOT_FOUND`）；`backend` / `service` 调用返回 `40301`（`FORBIDDEN`）。
- 成功响应返回**新密钥明文一次**（与后端自助轮换同构），不落库、不写日志；库中同步更新密文、掩码与 `*_updated_at`。
- 审计 `action` 为 `ROTATE_JWT_KEY` / `ROTATE_PUSH_KEY`，`detail` 记为 `{ "target_account_id": <id>, "operator": "admin" }`，**不含明文**。
- 后端**自助**轮换（`POST /api/v1/backend/me/rotate-*`）的审计 `detail` 为 `{ "self": true }`，与 admin 代轮换区分。

### 8.3 审计 `account_id` 过滤对非管理员的处理（D11）

第 4.6 节原文为「非管理员传入时忽略或拒绝」。实现选择**显式拒绝**：

- `admin`：`account_id` 同时匹配 `actor_id` 或 `target_account_id`。
- 非 `admin`（`service` / `backend`）传入 `account_id` → 路由层与服务层均返回 `40001`（`BAD_REQUEST`），消息「只有管理员可以使用账号过滤」。
- `service` 仍可看全量审计日志（仅不带账号过滤），`backend` 仅可见 `actor_id` 或 `target_account_id` 为本人的记录（后端强制拼接 `WHERE`）。

### 8.4 初始管理员 seed 方式

- 不在服务启动时自动创建，避免生产环境意外出账号。
- 显式执行：`pnpm db:seed`（等价 `bun packages/db/src/scripts/seed-admin.ts`）。
- 仅当库中不存在 `role='admin'` 账号时创建；重复执行输出「已存在管理员账号，跳过 seed」。
- 账号：`ADMIN_USERNAME`（默认 `admin`）；密码：`ADMIN_INITIAL_PASSWORD`，未配置时随机生成 16 位强密码并**只在 seed 输出中显示一次**。
- 新管理员 `must_change_password=true`，首次登录强制改密。
- 以上 `ADMIN_*` 变量由 `@gws/config` 的 `.env` 加载链（`packages/config/.env.local` / 根 `.env.local` 等）注入，**不属于** `GWS_` 前缀的 config 覆盖变量。

### 8.5 `notify_url` 的 DNS 解析校验（S29.1，在 5.4 基础上增强）

第 5.4 节仅要求拒绝**字面量**内网/环回/元数据地址。S29 验收发现可被 DNS 域名绕过（`*.nip.io`、`metadata.google.internal`、`localtest.me`、NAT64 `64:ff9b::/96` 内嵌等），S29.1 已修复：

- `validateNotifyUrl`（`apps/server/src/utils/url.ts`）对**域名主机名真实解析一次**（`node:dns/promises.lookup`，`all:true`）。
- 解析失败或空结果 → **fail-closed 拒绝**。
- 任意一条解析结果命中回环 / 私网 / 链路本地 / 保留 / 组播 / 云元数据地址（含 IPv4-mapped、NAT64 `64:ff9b::/96` 与本地 `64:ff9b:1::/48` 内嵌的 IPv4）→ 拒绝。
- 字面量 IP / `localhost` / 单标签主机名在校验早期即拦截，不走 DNS。
- `GWS_SECURITY_ALLOW_INSECURE_NOTIFY_URL=true` 仅放开 `http://` 协议，**不**关闭 DNS 内网拦截。
- 单测 / 路由测试 / E2E 通过注入确定性公网解析器（`setNotifyUrlResolver`）避免依赖真实 DNS；生产路径使用系统默认解析器。

### 8.6 后端账号可修改自己的 `notify_url`（2026-12-09 需求变更）

第 2 节权限矩阵原为「后端账号禁止修改 `notify_url`」。现放宽为后端账号可修改**自己**的通知 URL（不可改他人、不可改 `status` 等其它字段）：

- `PATCH /api/v1/backend/me/notify-url`，请求体 `{ "notify_url": "..." }`，仅 `role=backend` 可调用；`PATCH /api/v1/backend/me` 为同一操作的别名。成功返回更新后的 `BackendMeResponse`（与 `GET /backend/me` 同构）。
- 目标强制绑定鉴权上下文 `ctx.user.id`（`findOwnBackend`），服务层不接受任何外部账号 id，伪造 `account_id`/`id` 不生效。
- 复用管理员侧同一套 `validateNotifyUrl`（含 8.5 的 DNS 校验与共享配置策略），非法 URL → `40001` 且不落库、不写审计；缺失 profile → `50001`（不静默创建）。
- 与旧值相同视为无实际变更：直接返回当前配置，不刷新 `updated_at`、不写审计。
- 实际变更写 `UPDATE_NOTIFY_URL` 审计，`actor` 为本人，明细 `{ "old_url": ..., "new_url": ... }`（与管理员修改的约定一致）。
- 前端「我的凭证」页通知 URL 行提供「修改通知 URL」弹窗，复用 `@/utils/url` 字面量校验。
