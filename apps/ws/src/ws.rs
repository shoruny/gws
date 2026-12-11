//! WebSocket 处理器：升级前完成 JWT 鉴权，升级后把文本消息分发到
//! `hub` 的按 `kid` 隔离房间，并把房间广播/回执原样写回连接。
//!
//! 与连接的交互分两个任务（对应计划书「拆分读写流」）：
//! - 独立的 write task 消费 `mpsc::UnboundedReceiver<String>`，把 Hub 投递的
//!   文本（Echo 广播以及 `joined` / `left` / `error` 回执）逐条写成 WS Text 帧；
//! - read loop 消费客户端帧：Text 交 [`process_client_message`] 按协议处理，
//!   Ping/Pong 由底层 tungstenite 自动回复 Pong（axum 的 `Message::Ping` 文档
//!   说明无需应用层处理，这里只记录日志），Close 或读错误则退出循环。
//!
//! 连接收尾时保证调用 `hub.disconnect(...)` 清理该连接在当前房间的成员表，
//! 并中止 write task。鉴权失败在升级前直接返回 401/500，不会调用 `on_upgrade`。

use std::{collections::HashMap, sync::Arc};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{sink::SinkExt, stream::StreamExt};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::{
    auth,
    hub::HubManager,
    protocol::{ClientMessage, ServerMessage, DEFAULT_ROOM},
    AppState,
};

/// `GET /ws` 处理器：先鉴权（失败不升级），成功后升级并移交连接处理。
///
/// Token 来源与优先级（`Authorization: Bearer` 优先，其次 `?token=`）由
/// [`auth::authenticate_request`] 处理；日志只记录状态码，绝不打印 Token。
pub async fn ws_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Response {
    let authorization = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let query_token = query.get("token").map(|token| token.as_str());

    let auth_context = match auth::authenticate_request(
        authorization,
        query_token,
        &state.pool,
        &state.config.master_key,
    )
    .await
    {
        Ok(context) => context,
        Err(err) => {
            // 凭证失败 401 / 服务端问题 500；响应体用固定文案，不回显任何内部细节。
            let status = err.status_code();
            tracing::warn!(status = %status, "WebSocket 鉴权失败，拒绝升级");
            let body = if status == StatusCode::INTERNAL_SERVER_ERROR {
                "internal error"
            } else {
                "unauthorized"
            };
            return (status, body).into_response();
        }
    };

    tracing::debug!(kid = %auth_context.kid, "WebSocket 鉴权通过，升级连接");
    let hub = Arc::clone(&state.hub);
    let kid = auth_context.kid;
    ws.on_upgrade(move |socket| handle_socket(socket, kid, hub))
}

/// 单条连接的生命周期：注册到大厅 -> 起 write task -> read loop -> 断开清理。
async fn handle_socket(socket: WebSocket, kid: String, hub: Arc<HubManager>) {
    let conn_id = Uuid::new_v4();
    // 写通道：Hub 按这份发送端的克隆向本连接投递文本，write task 负责真正落帧。
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    hub.register(&kid, conn_id, tx.clone()).await;
    let mut current_room = DEFAULT_ROOM.to_string();

    let (mut sender, mut receiver) = socket.split();
    // 独立 write task：持续消费通道。通道关闭或发送失败时退出。
    let write_task = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sender.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    // read loop：顺序处理客户端帧。消息处理（join/leave/broadcast）都 await
    // 完成后再读下一帧，因此房间切换与后续广播之间不存在竞态窗口。
    while let Some(item) = receiver.next().await {
        match item {
            Ok(Message::Text(text)) => {
                process_client_message(text.as_str(), &kid, conn_id, &mut current_room, &hub, &tx)
                    .await;
            }
            Ok(Message::Ping(_)) => {
                // tungstenite 收到 Ping 会自动排队 Pong 帧，应用层无需回复。
                tracing::debug!(kid = %kid, conn_id = %conn_id, "收到 Ping（底层自动回复 Pong）");
            }
            Ok(Message::Pong(_)) => {
                tracing::debug!(kid = %kid, conn_id = %conn_id, "收到 Pong");
            }
            Ok(Message::Close(_)) => break,
            Ok(Message::Binary(data)) => {
                // 协议只定义文本消息；二进制帧直接回 error，不改变房间状态。
                tracing::warn!(kid = %kid, conn_id = %conn_id, len = data.len(), "忽略二进制消息");
                send_error(&tx, "binary message not supported");
            }
            Err(err) => {
                tracing::debug!(kid = %kid, conn_id = %conn_id, error = %err, "WebSocket 读取错误，结束连接");
                break;
            }
        }
    }

    // 无论是 Close、读错误还是客户端直接断开，都要从 Hub 摘除本连接，
    // 否则空房间/空租户会残留。随后中止 write task（其接收端归它所有）。
    hub.disconnect(&kid, conn_id, &current_room).await;
    write_task.abort();
    tracing::debug!(kid = %kid, conn_id = %conn_id, room = %current_room, "WebSocket 连接已清理");
}

/// 处理一条客户端文本消息。把解析与分发从 `handle_socket` 的读循环中拆出来，
/// 便于在没有真实 socket/数据库时用 Hub + 通道直接单元测试协议行为。
///
/// 规则（与计划书一致）：
/// - 解析失败（含 `payload.method` 缺失这类必填字段错误）回 `error`，不断开连接；
/// - `join`：切换到目标房间并回 `joined`（空房间名回 `error`）；
/// - `leave`：`room` 字段可省略、仅作兼容而忽略，执行后回到大厅并回 `left`；
/// - `message`：`room` 省略时用当前房间，提供时须与当前房间一致，否则回 `error`
///   且不广播；校验通过后序列化为服务端 `message` 并经 Hub 广播（含发送者）。
async fn process_client_message(
    text: &str,
    kid: &str,
    conn_id: Uuid,
    current_room: &mut String,
    hub: &HubManager,
    tx: &mpsc::UnboundedSender<String>,
) {
    let parsed: Result<ClientMessage, _> = serde_json::from_str(text);
    match parsed {
        Err(_) => send_error(tx, "invalid message format"),
        Ok(ClientMessage::Join { room }) => {
            if room.trim().is_empty() {
                send_error(tx, "room must not be empty");
                return;
            }
            hub.join_room(kid, conn_id, current_room, &room, tx.clone())
                .await;
            *current_room = room.clone();
            send_server_message(
                tx,
                &ServerMessage::Joined {
                    room: room.clone(),
                    current_room: current_room.clone(),
                },
            );
        }
        Ok(ClientMessage::Leave { room: _requested }) => {
            // 计划书约定 leave 的 room 仅作校验/忽略：无论传或不传，统一回大厅。
            hub.leave_room(kid, conn_id, current_room, tx.clone()).await;
            *current_room = DEFAULT_ROOM.to_string();
            send_server_message(
                tx,
                &ServerMessage::Left {
                    room: current_room.clone(),
                    current_room: current_room.clone(),
                },
            );
        }
        Ok(ClientMessage::Message { room, payload }) => {
            // method 字段缺失已在解析层报错；这里再拦空字符串 method。
            if payload.method.trim().is_empty() {
                send_error(tx, "payload.method must not be empty");
                return;
            }
            if let Some(requested) = &room {
                if requested != current_room {
                    send_error(
                        tx,
                        &format!(
                            "room mismatch: message room '{requested}' does not match current room '{current_room}'"
                        ),
                    );
                    return;
                }
            }
            let server_message = ServerMessage::Message {
                room: current_room.clone(),
                payload,
            };
            match serde_json::to_string(&server_message) {
                Ok(serialized) => hub.broadcast(kid, current_room, &serialized).await,
                Err(_) => send_error(tx, "invalid message format"),
            }
        }
    }
}

/// 把服务端消息序列化后投递给本连接的 write task（发送失败说明接收端已关闭，
/// 静默忽略——连接清理统一走 `disconnect`）。
fn send_server_message(tx: &mpsc::UnboundedSender<String>, message: &ServerMessage) {
    if let Ok(text) = serde_json::to_string(message) {
        let _ = tx.send(text);
    }
}

/// 向本连接回一条 `error` 消息（不影响其房间成员身份）。
fn send_error(tx: &mpsc::UnboundedSender<String>, message: &str) {
    send_server_message(
        tx,
        &ServerMessage::Error {
            message: message.to_string(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::JsonRpcPayload;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    type TestConnection = (
        Uuid,
        mpsc::UnboundedSender<String>,
        mpsc::UnboundedReceiver<String>,
    );

    /// 构造一对（conn_id, 发给 Hub 的 tx, 测试侧 rx），与 hub 测试的造法一致。
    fn make_connection() -> TestConnection {
        let (tx, rx) = mpsc::unbounded_channel();
        (Uuid::new_v4(), tx, rx)
    }

    /// 注册新连接并返回其当前房间（初始为大厅），与 `handle_socket` 的起手一致。
    async fn register(hub: &HubManager, kid: &str, conn: &TestConnection) -> String {
        hub.register(kid, conn.0, conn.1.clone()).await;
        DEFAULT_ROOM.to_string()
    }

    fn recv_server_message(rx: &mut mpsc::UnboundedReceiver<String>) -> ServerMessage {
        let text = rx.try_recv().expect("expected a queued server message");
        serde_json::from_str(&text).expect("queued message should be valid ServerMessage JSON")
    }

    fn assert_no_message(rx: &mut mpsc::UnboundedReceiver<String>) {
        assert!(
            matches!(rx.try_recv(), Err(mpsc::error::TryRecvError::Empty)),
            "expected no queued message"
        );
    }

    fn sample_payload() -> JsonRpcPayload {
        JsonRpcPayload {
            id: Some(json!(1)),
            method: "chat.send".to_string(),
            params: Some(json!({ "text": "hello" })),
        }
    }

    #[tokio::test]
    async fn message_without_room_echoes_in_lobby_to_same_kid_only() {
        let hub = HubManager::new();
        let mut conn_a = make_connection();
        let mut conn_b = make_connection();
        let mut conn_c = make_connection();
        let mut room_a = register(&hub, "kid-a", &conn_a).await;
        let _room_b = register(&hub, "kid-a", &conn_b).await;
        let _room_c = register(&hub, "kid-b", &conn_c).await;

        // A 未 join 直接发 message（省略 room）：使用当前房间 Lobby 做 Echo 广播。
        process_client_message(
            r#"{"type":"message","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;

        let expected = ServerMessage::Message {
            room: "Lobby".to_string(),
            payload: sample_payload(),
        };
        // 同 kid 同房间的 A（含发送者）与 B 都收到；不同 kid 的 C 收不到。
        assert_eq!(recv_server_message(&mut conn_a.2), expected);
        assert_eq!(recv_server_message(&mut conn_b.2), expected);
        assert_no_message(&mut conn_c.2);
        assert_eq!(room_a, "Lobby");
    }

    #[tokio::test]
    async fn message_with_matching_room_is_accepted() {
        let hub = HubManager::new();
        let mut conn_a = make_connection();
        let mut room_a = register(&hub, "kid-a", &conn_a).await;

        process_client_message(
            r#"{"type":"message","room":"Lobby","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;

        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Message {
                room: "Lobby".to_string(),
                payload: sample_payload(),
            }
        );
    }

    #[tokio::test]
    async fn join_switches_room_and_leave_returns_to_lobby() {
        let hub = HubManager::new();
        let mut conn_a = make_connection();
        let mut conn_b = make_connection();
        let mut room_a = register(&hub, "kid-a", &conn_a).await;
        let _room_b = register(&hub, "kid-a", &conn_b).await;

        // join room1：回 joined，并更新当前房间。
        process_client_message(
            r#"{"type":"join","room":"room1"}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(room_a, "room1");
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Joined {
                room: "room1".to_string(),
                current_room: "room1".to_string(),
            }
        );

        // 在 room1 发消息（省 room 用当前房间）：仅 A 收到，B 在大厅收不到。
        process_client_message(
            r#"{"type":"message","payload":{"method":"chat.send"}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Message {
                room: "room1".to_string(),
                payload: JsonRpcPayload {
                    id: None,
                    method: "chat.send".to_string(),
                    params: None,
                },
            }
        );
        assert_no_message(&mut conn_b.2);

        // leave（不传 room）：回大厅并回 left，之后大厅消息恢复互通。
        process_client_message(
            r#"{"type":"leave"}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(room_a, "Lobby");
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Left {
                room: "Lobby".to_string(),
                current_room: "Lobby".to_string(),
            }
        );

        process_client_message(
            r#"{"type":"message","payload":{"method":"chat.send"}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert!(matches!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Message { .. }
        ));
        assert!(matches!(
            recv_server_message(&mut conn_b.2),
            ServerMessage::Message { .. }
        ));

        // leave（带 room）：字段被忽略，同样回到大厅。
        process_client_message(
            r#"{"type":"join","room":"room1"}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Joined {
                room: "room1".to_string(),
                current_room: "room1".to_string(),
            }
        );
        process_client_message(
            r#"{"type":"leave","room":"room1"}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(room_a, "Lobby");
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Left {
                room: "Lobby".to_string(),
                current_room: "Lobby".to_string(),
            }
        );
    }

    #[tokio::test]
    async fn message_room_mismatch_returns_error_without_broadcast() {
        let hub = HubManager::new();
        let mut conn_a = make_connection();
        let mut conn_b = make_connection();
        let mut room_a = register(&hub, "kid-a", &conn_a).await;
        let _room_b = register(&hub, "kid-a", &conn_b).await;

        // 当前在 Lobby 却指定 room1 发消息：回 error，不广播给同房间任何人。
        process_client_message(
            r#"{"type":"message","room":"room1","payload":{"method":"chat.send"}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;

        match recv_server_message(&mut conn_a.2) {
            ServerMessage::Error { message } => {
                assert!(message.contains("room mismatch"), "message={message}");
            }
            other => panic!("expected Error, got {other:?}"),
        }
        assert_no_message(&mut conn_b.2);
        assert_eq!(room_a, "Lobby");
    }

    #[tokio::test]
    async fn invalid_format_and_missing_method_return_error() {
        let hub = HubManager::new();
        let mut conn_a = make_connection();
        let mut conn_b = make_connection();
        let mut room_a = register(&hub, "kid-a", &conn_a).await;
        let _room_b = register(&hub, "kid-a", &conn_b).await;

        // 非 JSON 文本。
        process_client_message("not json", "kid-a", conn_a.0, &mut room_a, &hub, &conn_a.1).await;
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Error {
                message: "invalid message format".to_string()
            }
        );

        // payload.method 缺失：解析层直接拒绝，同样回 error，不断房、不广播。
        process_client_message(
            r#"{"type":"message","payload":{"id":1,"params":{"text":"hello"}}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert_eq!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Error {
                message: "invalid message format".to_string()
            }
        );

        // payload.method 为空字符串。
        process_client_message(
            r#"{"type":"message","payload":{"method":""}}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert!(matches!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Error { .. }
        ));

        // join 空房间名。
        process_client_message(
            r#"{"type":"join","room":""}"#,
            "kid-a",
            conn_a.0,
            &mut room_a,
            &hub,
            &conn_a.1,
        )
        .await;
        assert!(matches!(
            recv_server_message(&mut conn_a.2),
            ServerMessage::Error { .. }
        ));

        assert_no_message(&mut conn_b.2);
        assert_eq!(room_a, "Lobby");
    }

    /// 用 AppState 的最小配置构造一个真实可跑的 Router（懒连接池不连数据库，
    /// 鉴权在「Token 缺失/畸形」时会在查库之前返回 401）。
    fn test_router() -> axum::Router {
        use axum::{routing::get, Router};
        use sqlx::postgres::PgPoolOptions;

        let config = crate::config::Config {
            database_url: "postgresql://user:pass@127.0.0.1:1/gws".to_string(),
            master_key: crate::crypto::decode_master_key(&"a".repeat(64)).unwrap(),
            ws_addr: "127.0.0.1:0".parse().unwrap(),
        };
        let pool = PgPoolOptions::new()
            .connect_lazy(&config.database_url)
            .unwrap();
        let state = AppState {
            config: Arc::new(config),
            pool,
            hub: Arc::new(HubManager::new()),
        };
        Router::new()
            .route("/ws", get(ws_handler))
            .with_state(state)
    }

    /// 发一条手写的 HTTP/1.1 WebSocket 升级请求，返回响应状态行。
    /// 必须手写升级头：否则 `WebSocketUpgrade` 提取器会先于 handler 返回 400。
    async fn raw_upgrade_status_line(addr: std::net::SocketAddr, path: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET {path} HTTP/1.1\r\n\
             Host: {addr}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut buf = vec![0u8; 4096];
        let read =
            tokio::time::timeout(std::time::Duration::from_secs(2), stream.read(&mut buf)).await;
        let n = read.expect("升级响应超时").unwrap();
        let text = String::from_utf8_lossy(&buf[..n]);
        text.lines().next().unwrap_or("").to_string()
    }

    #[tokio::test]
    async fn ws_handler_rejects_missing_and_malformed_token_with_401() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, test_router()).await.unwrap();
        });

        // 无 Token、无合法 kid：鉴权在查库前/无 Token 时即失败，不升级为 WS。
        let status = raw_upgrade_status_line(addr, "/ws").await;
        assert!(status.contains("401"), "status line: {status}");
        let status = raw_upgrade_status_line(addr, "/ws?token=not-a-jwt").await;
        assert!(status.contains("401"), "status line: {status}");

        server.abort();
    }
}
