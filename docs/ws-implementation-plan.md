# Rust WebSocket 服务 (`apps/ws`) 实现计划

## 目标描述

在当前仓库的 `apps/ws` 目录下创建一个基于 Rust 的独立 WebSocket 服务，复用现有 PostgreSQL 数据库中的 `backend_profiles` 与 `accounts` 表完成 JWT 鉴权，并实现按 `kid` 完全隔离的房间管理与 Echo 消息广播：

- **连接鉴权**：前端通过 Query (`?token=<jwt>`) 或 `Authorization: Bearer <jwt>` 携带 JWT Token；服务端解析 JWT Header 中的 `kid`，查询 `backend_profiles` 表（关联 `accounts` 校验账号为 `active`），使用 `GWS_SECURITY_APP_MASTER_KEY` 通过 AES-256-GCM 解密 `jwt_key_enc` 后验证 JWT 签名。
- **租户隔离**：不同 `kid` 的连接与房间完全独立，互不可见、互不干扰。
- **单房间模型**：每个连接初始位于 `"Lobby"`；`join` 切换到目标房间；`leave`（房间号可选）退出当前房间并回到 `"Lobby"`。
- **消息协议**：支持 `join` / `leave` / `message` 三种消息类型；`message` 携带当前房间号（未 join 时为 `"Lobby"`）及不含 `jsonrpc` 版本字段的 JSON-RPC 格式参数（`method`、`params`、`id`），当前阶段广播 Echo 给同 `kid` 同房间的所有连接（含发送者）。

## User Review Required

> [!IMPORTANT]
> **Rust 工具链检查**：当前环境默认 `PATH` 中未检测到 `rustc` / `cargo`。执行阶段如需在本地编译与运行测试，请确认本机已安装 Rust（或允许通过 `rustup` 安装）。

> [!NOTE]
> **配置复用**：服务将读取与现有后端一致的环境变量（`GWS_DATABASE_URL`、`GWS_SECURITY_APP_MASTER_KEY`），并新增 `GWS_WS_ADDR`（默认 `0.0.0.0:8081`）用于监听地址，同时支持自动加载仓库根目录或 `apps/ws` 下的 `.env.local` / `.env`。

> [!TIP]
> **编码风格提示（学习导向 / 类 TS 写法）**：本项目主要用于学习 Rust，**前期不需要过度考虑性能与极致零拷贝优化**，优先保证代码直观易懂、心智负担低：
> - 尽量用类似 TypeScript 的直观方式组织代码：多用 `String`、`Vec`、`HashMap`、`Arc<...>` 与 `.clone()`，避免过早引入复杂的生命周期标注（`'a`）或泛型体操。
> - 优先使用标准/高可读性的异步与并发原语（如 `tokio::sync::RwLock`、`mpsc`、`async/await`），数据结构保持扁平清晰。
> - 错误处理保持简单直接（如 `anyhow` 或少量清晰的自定义枚举），附带中文注释说明关键概念（如所有权、借用、`Arc`/`RwLock` 等），方便对照 TS 理解。

## 架构设计

```mermaid
flowchart LR
    Client["前端 WebSocket Client<br/>(?token=JWT 或 Authorization: Bearer)"]
    WS["Axum /ws Upgrade"]
    Auth["JWT 鉴权模块<br/>1. decode_header 提取 kid<br/>2. 查 PG backend_profiles + accounts<br/>3. AES-256-GCM 解密 jwt_key_enc<br/>4. 验证 HMAC 签名"]
    Hub["TenantHubManager<br/>DashMap&lt;kid, TenantHub&gt;"]
    Room["Room (默认 Lobby)<br/>HashMap&lt;ConnId, Tx&gt;"]

    Client --> WS --> Auth
    Auth -->|鉴权失败: 401| Client
    Auth -->|鉴权成功: 升级 WS| Hub
    Hub --> Room
    Room -->|Echo 广播给同 kid 同房间连接| Client
```

### 消息协议定义

#### 客户端 -> 服务端 (`ClientMessage`)

1. **加入房间 (`join`)**
   ```json
   { "type": "join", "room": "room-101" }
   ```
2. **离开房间 (`leave`)**（`room` 字段可省略，忽略或用于校验，执行后回到 `"Lobby"`）
   ```json
   { "type": "leave" }
   ```
   或
   ```json
   { "type": "leave", "room": "room-101" }
   ```
3. **发送消息 (`message`)**（`payload` 为无 `jsonrpc` 版本字段的 JSON-RPC 结构）
   ```json
   {
     "type": "message",
     "room": "Lobby",
     "payload": {
       "id": 1,
       "method": "chat.send",
       "params": { "text": "hello" }
     }
   }
   ```
   - `room` 字段可选：若省略则自动使用连接当前所在房间（未 `join` 时为 `"Lobby"`）；若提供则校验是否与当前房间一致，不一致时返回 `error` 消息。
   - `payload` 结构：`method: String`（必填）、`params: Option<serde_json::Value>`（可选）、`id: Option<serde_json::Value>`（可选），不包含 `jsonrpc` 版本号。

#### 服务端 -> 客户端 (`ServerMessage`)

1. **房间状态回执 (`joined` / `left`)**
   ```json
   { "type": "joined", "room": "room-101" }
   ```
   ```json
   { "type": "left", "room": "Lobby" }
   ```
2. **Echo 广播消息 (`message`)**（发给同 `kid` 同房间的所有连接，含发送者）
   ```json
   {
     "type": "message",
     "room": "room-101",
     "payload": {
       "id": 1,
       "method": "chat.send",
       "params": { "text": "hello" }
     }
   }
   ```
3. **错误提示 (`error`)**
   ```json
   { "type": "error", "message": "invalid message format" }
   ```

---

## Proposed Changes

### 项目脚手架与配置

#### [NEW] [Cargo.toml](file:///home/coder/gws/apps/ws/Cargo.toml)
创建 Rust 二进制 crate `gws-ws`，核心依赖：
- `tokio` (`full`)
- `axum` (`ws`)
- `futures-util`
- `sqlx` (`postgres`, `runtime-tokio`, `tls-rustls`)
- `jsonwebtoken`
- `aes-gcm`、`base64`、`hex`
- `serde`、`serde_json`
- `dashmap`
- `uuid` (`v4`)
- `dotenvy`
- `tracing`、`tracing-subscriber`
- `thiserror`

#### [NEW] [config.rs](file:///home/coder/gws/apps/ws/src/config.rs)
- 从环境变量读取：
  - `GWS_DATABASE_URL`（必填）
  - `GWS_SECURITY_APP_MASTER_KEY`（必填，32 字节 Hex 或 Base64）
  - `GWS_WS_ADDR`（可选，默认 `0.0.0.0:8081`）
- 启动时即校验 `app_master_key` 格式是否合法（与 [crypto.ts](file:///home/coder/gws/apps/server/src/utils/crypto.ts) 保持 100% 一致）。

---

### 加解密与 JWT 鉴权

#### [NEW] [crypto.rs](file:///home/coder/gws/apps/ws/src/crypto.rs)
- 实现 `decode_master_key(&str) -> Result<[u8; 32]>`（兼容 64 位 Hex 与 32 字节 Base64 / Base64URL）。
- 实现 `decrypt_secret(payload: &str, master_key: &[u8; 32]) -> Result<String>`：
  - 按 `v1:<iv_b64>:<tag_b64>:<cipher_b64>` 拆解并校验版本、12 字节 IV、16 字节 Tag。
  - 拼接 `ciphertext || tag` 使用 `aes_gcm::Aes256Gcm` 解密为 UTF-8 明文 `jwt_key`。
- 附带单元测试：验证与 TypeScript 端 `encryptSecret` 格式完全互通。

#### [NEW] [auth.rs](file:///home/coder/gws/apps/ws/src/auth.rs)
- Token 提取：优先读取 `Authorization: Bearer <token>` Header，其次读取 Query 参数 `?token=<token>`。
- 解析 Header：`jsonwebtoken::decode_header(token)` 提取 `kid` 与 `alg`。
  - 仅允许 HMAC 算法（`HS256` / `HS384` / `HS512`），防止算法混淆攻击。
- 数据库查询（`sqlx::PgPool`）：
  ```sql
  SELECT bp.jwt_key_enc, a.status
  FROM backend_profiles bp
  INNER JOIN accounts a ON a.id = bp.account_id
  WHERE bp.backend_id = $1
  ```
  - 查无记录或 `status != 'active'` 直接返回 `401 Unauthorized`。
- 解密 `jwt_key_enc` 并用 `DecodingKey::from_secret(jwt_key.as_bytes())` 验证 JWT 签名及 `exp`（若存在）。
- 鉴权通过后返回 `AuthContext { kid, claims }`，不向日志打印明文密钥或原始 Token。

---

### 协议与多租户房间管理

#### [NEW] [protocol.rs](file:///home/coder/gws/apps/ws/src/protocol.rs)
- 定义常量 `pub const DEFAULT_ROOM: &str = "Lobby";`。
- 定义 `JsonRpcPayload { id: Option<Value>, method: String, params: Option<Value> }`（不含 `jsonrpc` 版本字段）。
- 定义 `ClientMessage`（`#[serde(tag = "type", rename_all = "lowercase")]`）：
  - `Join { room: String }`
  - `Leave { room: Option<String> }`
  - `Message { room: Option<String>, payload: JsonRpcPayload }`
- 定义 `ServerMessage`：`Joined { room }`、`Left { room }`、`Message { room, payload }`、`Error { message }`。
- 附带单元测试覆盖 JSON 序列化/反序列化边界情况。

#### [NEW] [hub.rs](file:///home/coder/gws/apps/ws/src/hub.rs)
- `HubManager`：内部维护 `DashMap<String, Arc<TenantHub>>`，按 `kid` 彻底隔离。
- `TenantHub`：维护 `rooms: RwLock<HashMap<String, HashMap<Uuid, mpsc::UnboundedSender<String>>>>`。
- 提供核心操作：
  - `register(kid, conn_id, tx)`：加入该 `kid` 下的 `"Lobby"` 房间。
  - `join_room(kid, conn_id, old_room, new_room, tx)`：从 `old_room` 移除并加入 `new_room`，自动清理空房间。
  - `leave_room(kid, conn_id, old_room, tx)`：从 `old_room` 切换回 `"Lobby"`。
  - `broadcast(kid, room, text)`：向同 `kid` 同房间的所有连接发送消息。
  - `disconnect(kid, conn_id, current_room)`：断开时清理连接及空房间/空租户。
- 附带单元测试：验证不同 `kid` 同名房间完全隔离、单房间切换、离开回 `Lobby`、广播范围。

---

### WebSocket 处理与入口

#### [NEW] [ws.rs](file:///home/coder/gws/apps/ws/src/ws.rs)
- Axum Handler `ws_handler`：
  1. 提取并校验 JWT（失败直接返回 `401`，不升级连接）。
  2. 升级为 WebSocket 连接，分配 `conn_id = Uuid::new_v4()`，初始 `current_room = "Lobby"`。
  3. 拆分读写流：独立 write task 消费 `mpsc::UnboundedReceiver` 发送消息；read loop 处理客户端文本消息（`join` / `leave` / `message`）以及 Ping/Pong/Close。
  4. 连接关闭时确保执行 `hub.disconnect(...)`。

#### [NEW] [main.rs](file:///home/coder/gws/apps/ws/src/main.rs)
- 初始化 `tracing_subscriber`、加载配置、创建 `PgPool`。
- 挂载路由：
  - `GET /ws` -> `ws_handler`
  - `GET /health` -> 健康检查（含 DB 连通性）
- 启动 Axum HTTP/WS 服务。

---

## Verification Plan

### Automated Tests
在 `apps/ws` 目录下执行：
```bash
cargo test
```
覆盖以下单元测试与集成测试：
1. **Crypto 互通测试**：验证 `v1:<iv>:<tag>:<cipher>` 解密逻辑与 `apps/server/src/utils/crypto.ts` 一致（含非法格式/错误密钥报错）。
2. **Protocol 测试**：验证 `join`、`leave`（带/不带 `room`）、`message`（无 `jsonrpc` 版本的 JSON-RPC payload）的反序列化与序列化。
3. **Hub 隔离与房间测试**：验证不同 `kid` 的同名房间（含 `Lobby`）消息完全隔离；单房间 `join` 切换与 `leave` 回退 `Lobby`；广播给同房间所有连接（含发送者）。
4. **JWT 鉴权测试**：验证正常签名通过、错误签名/缺失 `kid`/非 HMAC 算法拒绝。

### Manual Verification
1. 配置 `.env.local` 中的 `GWS_DATABASE_URL` 与 `GWS_SECURITY_APP_MASTER_KEY`，启动服务：`cargo run`。
2. 使用数据库中的某个 `backend_id`（作为 JWT Header `kid`）和对应明文 `jwt_key` 签发 HS256 JWT。
3. 使用 `websocat` 或浏览器控制台分别以两个不同 `kid` 连接 `ws://localhost:8081/ws?token=<jwt>`，测试：
   - 未 `join` 直接发 `message` -> 房间为 `Lobby`，同 `kid` 在 `Lobby` 的连接收到 Echo，不同 `kid` 收不到。
   - 发送 `join` 进入 `room1` -> 发 `message` 仅同 `kid` 的 `room1` 收到。
   - 发送 `leave`（不传 `room`）-> 回到 `Lobby`。
