# Rust WebSocket 服务 (`apps/ws`) 实现进度约束

本文档作为 `apps/ws` 实现的分步约束，与 `docs/ws-implementation-plan.md` 配套使用。每个阶段必须完成列出的全部任务并通过验收标准后，才可进入下一阶段。

> 当前状态：Phase 5 已完成（全部阶段完成）

---

## 1. 项目概览

| 项 | 内容 |
|---|---|
| 目标目录 | `/home/coder/gws/apps/ws` |
| Crate 名称 | `gws-ws`（二进制 crate） |
| 主要依赖 | tokio(full), axum(ws), sqlx(postgres), jsonwebtoken, aes-gcm, base64, hex, serde, serde_json, dashmap, uuid(v4), dotenvy, tracing, tracing-subscriber, thiserror, anyhow |
| 端口 | `GWS_WS_ADDR`（默认 `0.0.0.0:8081`） |
| 配置复用 | `GWS_DATABASE_URL`、`GWS_SECURITY_APP_MASTER_KEY`，加载 `.env.local` / `.env` |
| 核心能力 | JWT 鉴权（kid 隔离）、AES-256-GCM 解密 `jwt_key_enc`、按 kid 隔离的房间管理、Echo 广播 |

---

## 2. 实施阶段划分

### Phase 1：项目脚手架与配置

**目标**：建立可编译的 Rust 二进制 crate 骨架，配置加载与环境变量读取正常工作。

**任务清单**：
- [x] 创建 `apps/ws/Cargo.toml`，写入全部核心依赖（含 `anyhow`）。
- [x] 创建 `apps/ws/src/config.rs`：
  - 读取 `GWS_DATABASE_URL`（必填）、`GWS_SECURITY_APP_MASTER_KEY`（必填）、`GWS_WS_ADDR`（可选，默认 `0.0.0.0:8081`）。
  - 启动时校验 `app_master_key` 格式（64 位 Hex 或 32 字节 Base64/Base64URL），与 `apps/server/src/utils/crypto.ts` 保持一致。
  - 支持自动加载仓库根目录或 `apps/ws` 下的 `.env.local` / `.env`（`dotenvy`）。
- [x] 创建 `apps/ws/src/main.rs` 骨架：
  - 初始化 `tracing_subscriber`。
  - 加载配置、创建 `sqlx::PgPool`。
  - 挂载 `GET /health`（含 DB 连通性检查）。
  - 挂载 `GET /ws`（先留 stub，后续阶段实现 `ws_handler`）。
  - 启动 Axum 服务监听 `GWS_WS_ADDR`。
- [x] 在仓库根目录或 `apps/ws` 下创建 `.env.local` 示例（不提交真实密钥）。（产出 `apps/ws/.env.example` 模板与全注释的 `apps/ws/.env.local`，均无真实密钥）
- [x] 执行 `cargo build` 确保编译通过（无需连接数据库，/health 的 DB 检查可在运行时再验证）。

**验收标准**：
1. `cargo build --release` 通过，产出 `gws-ws` 二进制。
2. `./target/release/gws-ws` 启动后，`curl http://localhost:8081/health` 返回 200（DB 不可用时可返回 503，但进程保持运行）。
3. 缺少 `GWS_DATABASE_URL` 或 `GWS_SECURITY_APP_MASTER_KEY` 时启动报错并退出。

---

### Phase 2：加解密与 JWT 鉴权

**目标**：实现与 TypeScript 端 `crypto.ts` 完全互通的 AES-256-GCM 解密，并完成基于 `kid` 的 JWT 鉴权流程。

**任务清单**：
- [x] 创建 `apps/ws/src/crypto.rs`：
  - `decode_master_key(&str) -> Result<[u8; 32]>`：兼容 64 位 Hex 与 32 字节 Base64/Base64URL。
  - `decrypt_secret(payload: &str, master_key: &[u8; 32]) -> Result<String>`：按 `v1:<iv_b64>:<tag_b64>:<cipher_b64>` 拆解，校验版本、12 字节 IV、16 字节 Tag，拼接 `ciphertext || tag` 使用 `Aes256Gcm` 解密为 UTF-8 明文。
  - 附带单元测试：验证与 TS 端 `encryptSecret` 格式互通；非法格式/错误密钥报错。
- [x] 创建 `apps/ws/src/auth.rs`：
  - Token 提取：优先 `Authorization: Bearer <token>`，其次 Query `?token=<token>`。
  - `jsonwebtoken::decode_header(token)` 提取 `kid` 与 `alg`，仅允许 `HS256`/`HS384`/`HS512`。
  - 数据库查询（`sqlx::PgPool`）：
    ```sql
    SELECT bp.jwt_key_enc, a.status
    FROM backend_profiles bp
    INNER JOIN accounts a ON a.id = bp.account_id
    WHERE bp.backend_id = $1
    ```
    查无记录或 `status != 'active'` 返回 `401`。
  - 解密 `jwt_key_enc`，用 `DecodingKey::from_secret(jwt_key.as_bytes())` 验证 JWT 签名及 `exp`。
  - 返回 `AuthContext { kid, claims }`，不向日志打印明文密钥或原始 Token。
  - 附带单元测试：正常签名通过、错误签名/缺失 `kid`/非 HMAC 算法拒绝。

**验收标准**：
1. `cargo test` 中 crypto 与 auth 的单元测试全部通过。
2. 使用 TS 端加密的 `jwt_key_enc` 密文，Rust 端 `decrypt_secret` 能还原出相同明文 `jwt_key`。
3. 鉴权失败（签名错误、缺失 kid、非 HMAC 算法、账号非 active）均返回 `401`，不升级 WebSocket。

---

### Phase 3：协议定义与序列化

**目标**：定义客户端/服务端消息结构，覆盖 JSON 序列化/反序列化边界情况。

**任务清单**：
- [x] 创建 `apps/ws/src/protocol.rs`：
  - `pub const DEFAULT_ROOM: &str = "Lobby";`
  - `JsonRpcPayload { id: Option<Value>, method: String, params: Option<Value> }`（不含 `jsonrpc` 版本字段）。
  - `ClientMessage`（`#[serde(tag = "type", rename_all = "lowercase")]`）：
    - `Join { room: String }`
    - `Leave { room: Option<String> }`
    - `Message { room: Option<String>, payload: JsonRpcPayload }`
  - `ServerMessage`：`Joined { room }`、`Left { room }`、`Message { room, payload }`、`Error { message }`。
  - 附带单元测试：`join`、`leave`（带/不带 `room`）、`message`（无 `jsonrpc` 版本 payload）的反序列化与序列化边界情况。

**验收标准**：
1. `cargo test` 中 protocol 的单元测试全部通过。
2. `join`/`leave`/`message` 三种类型能正确反序列化；缺少必填字段（如 `Join` 无 `room`、`Message` 无 `payload.method`）返回错误。
3. `ServerMessage` 序列化输出与计划书中的 JSON 示例一致。

---

### Phase 4：多租户房间管理 Hub

**目标**：实现按 `kid` 完全隔离的房间管理与消息广播。

**任务清单**：
- [x] 创建 `apps/ws/src/hub.rs`：
  - [x] `HubManager`：内部维护 `DashMap<String, Arc<TenantHub>>`，按 `kid` 彻底隔离。
  - [x] `TenantHub`：维护 `rooms: RwLock<HashMap<String, HashMap<Uuid, mpsc::UnboundedSender<String>>>>`。
  - [x] `register(kid, conn_id, tx)`：加入该 `kid` 下的 `"Lobby"` 房间。
  - [x] `join_room(kid, conn_id, old_room, new_room, tx)`：从 `old_room` 移除并加入 `new_room`，自动清理空房间。
  - [x] `leave_room(kid, conn_id, old_room, tx)`：从 `old_room` 切换回 `"Lobby"`。
  - [x] `broadcast(kid, room, text)`：向同 `kid` 同房间的所有连接发送消息（含发送者）。
  - [x] `disconnect(kid, conn_id, current_room)`：断开时清理连接及空房间/空租户。
  - [x] 附带单元测试：不同 `kid` 同名房间完全隔离、单房间切换、离开回 `Lobby`、广播范围（含发送者）。

**验收标准**：
1. `cargo test` 中 hub 的单元测试全部通过。
2. 不同 `kid` 的连接在同名房间（含 `"Lobby"`）下消息完全隔离，互不可见。
3. `join` 切换后消息仅同 `kid` 同新房间收到；`leave` 后回到 `"Lobby"`。
4. 广播包含发送者本人；断开连接后该连接不再收到消息，空房间被清理。

---

### Phase 5：WebSocket 处理与入口

**目标**：完成 Axum WebSocket 处理器，串联鉴权、Hub、协议，实现端到端可运行服务。

**任务清单**：
- [x] 创建 `apps/ws/src/ws.rs`：
  - [x] Axum Handler `ws_handler`：
    1. 提取并校验 JWT（失败直接返回 `401`，不升级连接）。（经 `auth::authenticate_request`：`Authorization: Bearer` 优先、其次 `?token=`；凭证失败 401、服务端错误 500，日志只记状态码）
    2. 升级为 WebSocket 连接，分配 `conn_id = Uuid::new_v4()`，初始 `current_room = "Lobby"`。
    3. 拆分读写流：独立 write task 消费 `mpsc::UnboundedReceiver` 发送消息；read loop 处理客户端文本消息（`join` / `leave` / `message`）以及 Ping/Pong/Close。（Ping 由 tungstenite 自动回复 Pong，axum 文档明示无需应用层处理，代码中仅记录日志；二进制帧回 `error`）
    4. 连接关闭时确保执行 `hub.disconnect(...)`。（Close / 读错误 / 客户端直断均走此清理，随后中止 write task）
  - [x] `message` 处理：`room` 省略则用当前房间；提供则校验是否与当前房间一致，不一致返回 `error` 且不广播；`payload.method` 缺失返回 `error`。（缺失在解析层报错回 `error`，空字符串 method 亦拦截；`join` 空房间名回 `error`；`leave` 的 `room` 按计划书忽略、统一回 `Lobby`）
  - [x] 附带单元测试：消息处理逻辑（`process_client_message`，无需 socket/DB）覆盖未 join Echo、join/leave 切换、room 不匹配、非法格式/缺 method；另以手写升级请求验证 `ws_handler` 无 Token/畸形 Token 返回 401。
- [x] 完善 `apps/ws/src/main.rs`：将 `ws_handler` 挂载到 `GET /ws`，启动服务。（`AppState` 新增全进程共享的 `Arc<HubManager>`，移除 `/ws` stub 及各模块 `dead_code` 标记）
- [x] 执行 `cargo test` 确保所有单元测试通过。
- [x] 手动验证：（本机无常驻 Postgres，改用临时本地 Postgres 实例按迁移结构建 `accounts`/`backend_profiles` 并播种两个 `backend_id`，`jwt_key_enc` 由 Node `crypto` 按 TS `encryptSecret` 的 `v1:<iv>:<tag>:<cipher>` 格式以随机主密钥加密、JWT 以明文 `jwt_key` 签发 HS256；三条连接（kid-a 两条、kid-b 一条）场景全部通过后已删除播种行、停库并清理临时集群，未触碰仓库配置中的数据库）
  - [x] 配置 `.env.local` 中的 `GWS_DATABASE_URL` 与 `GWS_SECURITY_APP_MASTER_KEY`。（本次以等价进程环境变量注入，未改动被 gitignore 的 `.env.local`）
  - [x] `cargo run` 启动服务。（以 release 二进制等价启动，监听为验证期专用回环地址）
  - [x] 使用数据库中的某个 `backend_id`（作为 JWT Header `kid`）和对应明文 `jwt_key` 签发 HS256 JWT。（验证用的两个 `backend_id` 与明文 `jwt_key` 均为本轮临时播种数据）
  - [x] 使用 `websocat` 或浏览器控制台分别以两个不同 `kid` 连接 `ws://localhost:8081/ws?token=<jwt>`，测试：（本机无 `websocat`，改用 Node 全局 WebSocket 客户端，效果等价）
    - [x] 未 `join` 直接发 `message` -> 房间为 `Lobby`，同 `kid` 在 `Lobby` 的连接收到 Echo，不同 `kid` 收不到。
    - [x] 发送 `join` 进入 `room1` -> 发 `message` 仅同 `kid` 的 `room1` 收到。
    - [x] 发送 `leave`（不传 `room`）-> 回到 `Lobby`。
    - [x] 附带场景：`room` 与当前房间不一致回 `error` 不广播、`leave` 带 `room` 亦回大厅、非法 JSON/缺 `payload.method` 回 `error` 且不断开、畸形/错签名 Token 拒绝升级、一连接断开后同房间其余连接仍正常收发。

**验收标准**：
1. `cargo build --release` 通过，`cargo test` 全部通过。
2. 服务启动后，`/health` 返回 200，`/ws` 能成功升级 WebSocket。
3. 手动验证场景全部通过（见上文）。

---

## 3. 状态跟踪表

| 阶段 | 名称 | 状态 | 开始日期 | 完成日期 | 验收结果 |
|---|---|---|---|---|---|
| Phase 1 | 项目脚手架与配置 | 已完成 | 2026-12-09 | 2026-12-09 | `cargo build --release` 通过；`cargo test --release` 5 个配置单元测试通过；DB 可用时 `/health` 200、不可用时 503 且进程保持运行；缺少必填环境变量/主密钥格式非法时启动报错退出（码 1） |
| Phase 2 | 加解密与 JWT 鉴权 | 已完成 | 2026-12-09 | 2026-12-09 | `cargo test` 18 个测试通过（crypto 7、auth 6、config 5）；TS 端 `encryptSecret` 密文经 Rust `decrypt_secret` 还原一致（另验证 Rust 加密→TS 解密）；签名错误/缺失 `kid`/非 HMAC 算法/账号非 active 均映射 401，解密/查库失败映射 500；`cargo build --release` 通过；DB 不可用时 `/health` 503 且进程保持运行 |
| Phase 3 | 协议定义与序列化 | 已完成 | 2026-12-09 | 2026-12-09 | `cargo test` 28 个测试通过（protocol 10、crypto 7、auth 6、config 5）；`join`/`leave`（带/不带 `room`）/`message`（无 `jsonrpc` payload）反序列化与序列化往返与计划书示例逐字一致，缺少必填字段（`Join` 无 `room`、`Message` 无 `payload.method` 等）返回错误；`cargo build --release` 通过；`cargo fmt --check` 通过 |
| Phase 4 | 多租户房间管理 Hub | 已完成 | 2026-12-09 | 2026-12-09 | `cargo test` 35 个测试通过（hub 7、protocol 10、crypto 7、auth 6、config 5）；不同 `kid` 同名房间（含 `Lobby`）消息完全隔离、单房间 `join` 切换清理空房间、`leave` 回 `Lobby`、广播包含发送者本人、`disconnect` 清理连接及空房间/空租户均经单元测试验证；`cargo build --release` 通过；`cargo fmt --check` 通过 |
| Phase 5 | WebSocket 处理与入口 | 已完成 | 2026-12-09 | 2026-12-09 | `cargo test` 41 个测试通过（ws 6、hub 7、protocol 10、crypto 7、auth 6、config 5）；`cargo build --release` 通过、`cargo fmt --check` 通过；端到端手动验证（临时本地 Postgres 播种两 `kid` 并以 Node 按 TS 格式加密 `jwt_key`、签发 HS256 JWT）全部通过：`/health` 200、三连接成功升级 `/ws`、未 `join` 时 `Lobby` 同 `kid` Echo 与跨 `kid` 隔离、`join` 进 `room1` 仅房间内收到、`leave`（带/不带 `room`）回 `Lobby`、`room` 不一致与非法格式回 `error` 不广播/不断开、畸形与错签名 Token 拒绝升级、断开一连接后其余连接仍正常收发（验证后播种数据与临时数据库已清理） |

> 状态可选：待开始 / 进行中 / 已完成 / 阻塞

---

## 4. 已知风险与注意事项

1. **Rust 工具链**：执行 Phase 1 时已确认本机 `cargo` / `rustc` 可用（`cargo 1.100.1`），无需另行安装。
2. **Axum WebSocket 401 返回**：Axum 的 `ws` 升级通常在 handler 内部进行，若要在升级前返回 401，需在 `ws_handler` 内先做鉴权，失败时直接返回 `axum::response::Response`（状态码 401），不调用 `upgrade`。
3. **加解密互通性**：Rust 端 `aes_gcm::Aes256Gcm` 解密时需将 `ciphertext || tag` 拼接后传入 `decrypt`，与 WebCrypto 返回的 `ciphertext || tag` 格式一致。
4. **敏感信息不落日志**：鉴权过程中不得向日志打印明文 `jwt_key` 或原始 JWT Token。
5. **数据库表名**：SQL 查询中的表名 `backend_profiles`、`accounts` 及列名 `jwt_key_enc`、`status`、`backend_id` 已与仓库迁移文件确认一致，勿擅自修改。
6. **环境变量命名**：沿用仓库现有 `GWS_*` 前缀约定（见 `.env.example` 与 README），`GWS_WS_ADDR` 为本服务新增。

---

## 5. 约束说明

- 本文档是实施过程的**分步约束**，未完成当前阶段的全部验收标准前，不得跳转到下一阶段。
- 如需调整阶段划分或任务内容，应先更新本文档，再继续实现。
- 所有新增代码应遵循计划书中的编码风格提示：优先使用 `String`、`Vec`、`HashMap`、`Arc<...>` 与 `.clone()`，避免过早引入复杂生命周期标注；错误处理使用 `anyhow` 或少量清晰的自定义枚举；关键概念附中文注释。

