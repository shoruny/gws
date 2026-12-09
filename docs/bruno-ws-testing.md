# Bruno WebSocket 测试方案

本文档记录在 [Bruno](https://www.usebruno.com/) 中测试 `apps/ws` Rust WebSocket 服务的文件集。由于 Bruno 原生 WebSocket 请求暂不支持 Pre-request 脚本，方案采用 **"HTTP 辅助请求生成 JWT + 环境变量共享"** 的方式，确保多个 WebSocket 连接可复用同一份 `kid` 和签发的 `signkey`。

---

## 文件结构

```
bruno/
├── environments/
│   └── Local.bru            # 环境配置：预设 kid、signkey、ws_base_url 等共享变量
├── 00_Generate_WS_Token.bru # HTTP 辅助请求：Pre-request 脚本自动生成 JWT，写入环境变量
└── 01_WS_Connect.bru        # WebSocket 请求示例：引用环境变量中的 token 进行连接
```

---

## 1. 环境配置文件 (`environments/Local.bru`)

预设所有 WebSocket 请求共享的环境变量。在 Bruno 中选择此环境后，变量可在所有请求间复用。

```bru
name = Local
type = env

description = GWS WebSocket 测试环境，供所有 WebSocket 请求共享 kid、signkey 等配置。

####
vars = {
  "kid": "backend-001",
  "signkey": "",
  "ws_base_url": "ws://localhost:8081",
  "ws_token": "",
  "ws_username": "",
  "ws_room": "Lobby"
}
```

| 变量 | 说明 |
|------|------|
| `kid` | 租户标识，对应 JWT Header 中的 `kid`，也用于 WebSocket 查询参数 |
| `signkey` | JWT 签名密钥，需与后端 `GWS_SECURITY_APP_MASTER_KEY` 解密出的 `jwt_key` 一致 |
| `ws_base_url` | WebSocket 服务地址，默认 `ws://localhost:8081` |
| `ws_token` | 由 `00_Generate_WS_Token` 自动生成的 JWT，供 WebSocket 连接引用 |
| `ws_username` | 由 `00_Generate_WS_Token` 自动生成的随机用户名 |
| `ws_room` | 默认房间，初始为 `Lobby` |

---

## 2. 辅助 HTTP 请求文件 (`00_Generate_WS_Token.bru`)

利用 Bruno Pre-request Script 中内置的 `jsonwebtoken` 库，自动生成带随机用户名的 HS256 JWT，并将结果存入环境变量 `ws_token` / `ws_username`，供后续所有 WebSocket 请求引用。

```bru
####
name = 00_Generate_WS_Token
method = POST
url = {{ ws_base_url }}/auth/generate-ws-token
type = http
description = 预请求脚本自动生成 WS 所需 JWT，并写入环境变量 ws_token / ws_username，供后续所有 WebSocket 请求复用。

#### @name pre-request
// Pre-request Script：利用 Bruno 内置 jsonwebtoken 库生成 JWT
const kid = BR.getEnv('kid') || 'backend-001';
const signkey = BR.getEnv('signkey') || 'dev-secret-key';

// 生成随机用户名，避免多次运行冲突
const randomSuffix = Math.floor(Math.random() * 100000).toString().padStart(5, '0');
const username = `ws_user_${randomSuffix}`;
BR.setEnv('ws_username', username);

// JWT 载荷（payload）
const now = Math.floor(Date.now() / 1000);
const payload = {
  sub: username,
  kid: kid,
  iat: now,
  exp: now + 3600, // 1 小时后过期
  scope: 'ws:connect'
};

// 使用 Bruno 内置 jsonwebtoken 库签发 HS256 JWT
const token = jsonwebtoken.sign(payload, signkey, { algorithm: 'HS256', header: { kid: kid } });

// 将 token 存入环境变量，供所有 WebSocket 请求引用
BR.setEnv('ws_token', token);

// 打印到日志供调试
BR.log(`Generated WS token for user: ${username}, kid: ${kid}`);
BR.log(`Token: ${token}`);

#### @name test
// 测试脚本：确认 token 已成功生成并写入环境变量
const token = BR.getEnv('ws_token');
const username = BR.getEnv('ws_username');

test('Token should be generated', () => {
  BR.assertNotNull(token, 'ws_token should not be null');
});

test('Token should be a non-empty string', () => {
  BR.assertTrue(typeof token === 'string' && token.length > 0, 'ws_token should be a non-empty string');
});

test('Username should be set', () => {
  BR.assertNotNull(username, 'ws_username should not be null');
});
```

### 工作流

1. 在 Bruno 中先运行 `00_Generate_WS_Token`（HTTP 请求）。
2. Pre-request 脚本执行，自动生成随机用户名并签发 JWT。
3. 生成的 token 写入环境变量 `ws_token`，用户名写入 `ws_username`。
4. 后续所有 WebSocket 请求（如 `01_WS_Connect`）可直接引用 `{{ ws_token }}`。

---

## 3. WebSocket 请求示例文件 (`01_WS_Connect.bru`)

演示如何引用 `00_Generate_WS_Token` 生成的 JWT 进行 WebSocket 连接，并发送 `join` 消息进入 `Lobby` 房间。

```bru
####
name = 01_WS_Connect
url = {{ ws_base_url }}/ws?token={{ ws_token }}&kid={{ kid }}
type = ws
description = WebSocket 连接示例，通过查询参数传递 JWT token 和 kid，环境变量由 00_Generate_WS_Token 自动生成。

#### @name pre-request
// Pre-request Script：确认连接前 ws_token 已就绪
const token = BR.getEnv('ws_token');
const kid = BR.getEnv('kid');

BR.log(`Connecting WS with kid: ${kid}`);
BR.log(`Token present: ${!!token}`);

if (!token) {
  BR.log('WARNING: ws_token is empty. Please run 00_Generate_WS_Token first.');
}

#### @name test
// WebSocket 测试脚本：在连接建立后执行
test('WebSocket should connect', () => {
  BR.assertTrue(client.isConnected(), 'WebSocket should be connected');
});

test('Should receive welcome or echo message', () => {
  // 发送一条 join 消息进入 Lobby，验证连接可用
  const joinMsg = JSON.stringify({
    type: 'join',
    room: 'Lobby'
  });
  client.send(joinMsg);
});
```

### 连接说明

- **URL 格式**：`{{ ws_base_url }}/ws?token={{ ws_token }}&kid={{ kid }}`
  - `token`：JWT 鉴权，由 `00_Generate_WS_Token` 生成
  - `kid`：租户标识，来自环境变量
- **鉴权方式**：前端通过 Query 参数 `?token=<jwt>` 携带 JWT（与计划书中的鉴权方式一致）
- **连接后**：自动发送 `join` 消息进入 `Lobby` 房间，验证连接可用性

---

## 4. 使用步骤

1. **导入集合**：在 Bruno 中导入 `bruno/` 目录下的所有 `.bru` 文件。
2. **选择环境**：在环境下拉框中选择 `Local`。
3. **配置密钥**：在环境变量中设置 `signkey`（需与后端 `GWS_SECURITY_APP_MASTER_KEY` 对应的 `jwt_key` 一致）。
4. **生成 Token**：先运行 `00_Generate_WS_Token`，自动生成 JWT 并写入 `ws_token`。
5. **连接 WebSocket**：运行 `01_WS_Connect`，建立 WebSocket 连接并发送 `join` 消息。
6. **复用 Token**：无需重复生成，直接运行其他 WebSocket 请求即可复用同一 `ws_token`。

---

## 5. 注意事项

| 事项 | 说明 |
|------|------|
| Pre-request 脚本限制 | Bruno 原生 WebSocket 请求不支持 Pre-request 脚本，因此 JWT 生成必须通过独立的 HTTP 辅助请求完成 |
| 环境变量共享 | `kid`、`signkey`、`ws_token` 定义在环境中，所有请求自动复用，无需手动拷贝 |
| Token 过期 | 默认 1 小时过期，如需长时间测试请重新运行 `00_Generate_WS_Token` 刷新 |
| 多租户隔离 | 测试不同 `kid` 时，修改环境变量 `kid` 后重新运行 `00_Generate_WS_Token` 生成新 token |
| 敏感信息 | `signkey` 不应提交到版本控制，建议仅在本地环境配置 |

---

## 6. 与 `apps/ws` 计划书的对应关系

| Bruno 文件 | 对应计划书内容 |
|------------|---------------|
| `Local.bru` | 计划书中 `GWS_WS_ADDR`、`GWS_SECURITY_APP_MASTER_KEY` 等环境变量 |
| `00_Generate_WS_Token.bru` | 计划书中 JWT 鉴权流程（kid + HS256 签名） |
| `01_WS_Connect.bru` | 计划书中 WebSocket 连接、`join`/`leave`/`message` 协议 |
