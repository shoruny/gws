//! 消息协议定义：客户端与服务端之间的 JSON 消息结构。
//!
//! 线格式（与 `docs/ws-implementation-plan.md` 的 JSON 示例一致）：
//! - 客户端消息以 `type` 字段区分 `join` / `leave` / `message` 三种类型；
//! - 服务端消息以 `type` 字段区分 `joined` / `left` / `message` / `error`；
//! - `message` 携带的 `payload` 是不含 `jsonrpc` 版本字段的 JSON-RPC 结构，
//!   其中只有 `method` 必填，`id` 与 `params` 均为可选的任意 JSON 值。
//!
//! 可选字段（`Option<...>`）在反序列化时缺失或为 `null` 都视为 `None`，
//! 在序列化时为 `None` 则直接省略该字段（而不是输出 `null`），
//! 从而保证 `leave`（不带 `room`）等省略写法往返（round-trip）后不变形。

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 每个连接初始所在的大厅房间名称。
pub const DEFAULT_ROOM: &str = "Lobby";

/// JSON-RPC 风格的业务载荷（不含 `jsonrpc` 版本字段）。
///
/// 字段顺序与计划书示例一致：`id` 在前、`method` 居中、`params` 在后，
/// 序列化输出的键顺序即为此顺序。
/// `id` / `params` 保留 `Value` 原样透传（数字、字符串、数组、对象均可）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcPayload {
    /// 请求标识，可选（缺失或 `null` 时为 `None`，序列化时省略）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    /// 业务方法名，必填（缺失或非字符串时反序列化报错）。
    pub method: String,
    /// 业务参数，可选的任意 JSON 值（缺失或 `null` 时为 `None`，序列化时省略）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<Value>,
}

/// 客户端 -> 服务端消息，以 `type` 字段（小写）区分变体。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ClientMessage {
    /// 加入（切换到）指定房间；`room` 必填。
    Join {
        /// 要加入的房间名。
        room: String,
    },
    /// 离开当前房间并回到默认大厅；`room` 可省略，仅供校验/忽略。
    Leave {
        /// 要离开的房间名（可选，省略或 `null` 时为 `None`）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        room: Option<String>,
    },
    /// 在当前房间发送业务消息并 Echo 广播。
    Message {
        /// 目标房间（可选，省略时由服务端使用连接当前所在房间）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        room: Option<String>,
        /// 不含 `jsonrpc` 版本字段的 JSON-RPC 载荷，必填且 `method` 必填。
        payload: JsonRpcPayload,
    },
}

/// 服务端 -> 客户端消息，以 `type` 字段（小写）区分变体。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ServerMessage {
    /// 已加入房间的回执。
    Joined {
        /// 实际加入的房间名。
        room: String,
        /// 操作完成后连接所在的当前房间名（与 `room` 相同，显式回显便于客户端直接同步当前房间状态）。
        current_room: String,
    },
    /// 已离开并回到大厅（或已离开指定房间）的回执。
    Left {
        /// 离开后所在（通常为大厅）的房间名。
        room: String,
        /// 操作完成后连接所在的当前房间名（回到大厅时为 `"Lobby"`）。
        current_room: String,
    },
    /// 房间内广播的业务消息（含发送者本人，Echo）。
    Message {
        /// 消息实际所属的房间名（服务端必然知道，为必填）。
        room: String,
        /// 不含 `jsonrpc` 版本字段的 JSON-RPC 载荷。
        payload: JsonRpcPayload,
    },
    /// 错误提示（如消息格式不合法、房间不一致等）。
    Error {
        /// 面向客户端的错误说明。
        message: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 构造计划书示例中的完整 payload。
    fn sample_payload() -> JsonRpcPayload {
        JsonRpcPayload {
            id: Some(json!(1)),
            method: "chat.send".to_string(),
            params: Some(json!({ "text": "hello" })),
        }
    }

    #[test]
    fn default_room_is_lobby() {
        assert_eq!(DEFAULT_ROOM, "Lobby");
    }

    #[test]
    fn client_join_deserializes_and_serializes() {
        let parsed: ClientMessage =
            serde_json::from_str(r#"{"type":"join","room":"room-101"}"#).unwrap();
        assert_eq!(
            parsed,
            ClientMessage::Join {
                room: "room-101".to_string()
            }
        );
        // 序列化回与计划书示例逐字一致。
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"type":"join","room":"room-101"}"#
        );
    }

    #[test]
    fn client_leave_with_and_without_room() {
        // 不带 room。
        let parsed: ClientMessage = serde_json::from_str(r#"{"type":"leave"}"#).unwrap();
        assert_eq!(parsed, ClientMessage::Leave { room: None });
        // None 序列化时省略 room 字段，与示例一致（不输出 null）。
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"type":"leave"}"#
        );

        // 显式 null 与省略等价。
        let parsed: ClientMessage =
            serde_json::from_str(r#"{"type":"leave","room":null}"#).unwrap();
        assert_eq!(parsed, ClientMessage::Leave { room: None });

        // 带 room。
        let parsed: ClientMessage =
            serde_json::from_str(r#"{"type":"leave","room":"room-101"}"#).unwrap();
        assert_eq!(
            parsed,
            ClientMessage::Leave {
                room: Some("room-101".to_string())
            }
        );
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"type":"leave","room":"room-101"}"#
        );
    }

    #[test]
    fn client_message_deserializes_and_serializes() {
        // 计划书完整示例（payload 无 jsonrpc 版本字段）。
        let text = r#"{"type":"message","room":"Lobby","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#;
        let parsed: ClientMessage = serde_json::from_str(text).unwrap();
        assert_eq!(
            parsed,
            ClientMessage::Message {
                room: Some("Lobby".to_string()),
                payload: sample_payload(),
            }
        );
        assert_eq!(serde_json::to_string(&parsed).unwrap(), text);

        // 不带 room 时为 None，序列化时省略该字段。
        let parsed: ClientMessage = serde_json::from_str(
            r#"{"type":"message","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#,
        )
        .unwrap();
        assert_eq!(
            parsed,
            ClientMessage::Message {
                room: None,
                payload: sample_payload(),
            }
        );
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"type":"message","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#
        );
    }

    #[test]
    fn json_rpc_payload_optional_fields_and_no_jsonrpc() {
        // 只有必填的 method：id / params 缺失为 None 且序列化省略。
        let parsed: JsonRpcPayload = serde_json::from_str(r#"{"method":"chat.send"}"#).unwrap();
        assert_eq!(
            parsed,
            JsonRpcPayload {
                id: None,
                method: "chat.send".to_string(),
                params: None,
            }
        );
        assert_eq!(
            serde_json::to_string(&parsed).unwrap(),
            r#"{"method":"chat.send"}"#
        );

        // id / params 为 null 同样视为 None，且序列化不输出 null、也不含 jsonrpc。
        let parsed: JsonRpcPayload =
            serde_json::from_str(r#"{"id":null,"method":"chat.send","params":null}"#).unwrap();
        assert_eq!(parsed.id, None);
        assert_eq!(parsed.params, None);
        let serialized = serde_json::to_string(&parsed).unwrap();
        assert_eq!(serialized, r#"{"method":"chat.send"}"#);
        assert!(!serialized.contains("jsonrpc"));

        // id 可为字符串、params 可为任意 JSON 值（这里为数组），原样透传。
        let parsed: JsonRpcPayload =
            serde_json::from_str(r#"{"id":"req-1","method":"chat.send","params":[1,2,3]}"#)
                .unwrap();
        assert_eq!(parsed.id, Some(json!("req-1")));
        assert_eq!(parsed.params, Some(json!([1, 2, 3])));

        // 客户端若多带 jsonrpc 字段会被忽略，重新序列化时不回输出（不做 deny_unknown_fields）。
        let parsed: JsonRpcPayload =
            serde_json::from_str(r#"{"jsonrpc":"2.0","id":1,"method":"chat.send"}"#).unwrap();
        assert_eq!(parsed.method, "chat.send");
        assert!(!serde_json::to_string(&parsed).unwrap().contains("jsonrpc"));
    }

    #[test]
    fn client_message_rejects_missing_required_fields() {
        // Join 缺少必填的 room。
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"join"}"#).is_err());
        // Join 的 room 类型错误（数字而非字符串）。
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"join","room":101}"#).is_err());
        // Leave 的 room 类型错误。
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"leave","room":101}"#).is_err());
        // Message 缺少必填的 payload。
        assert!(
            serde_json::from_str::<ClientMessage>(r#"{"type":"message","room":"Lobby"}"#).is_err()
        );
        // Message 的 payload 缺少必填的 method。
        assert!(serde_json::from_str::<ClientMessage>(
            r#"{"type":"message","payload":{"id":1,"params":{"text":"hello"}}}"#
        )
        .is_err());
        // payload.method 类型错误（数字而非字符串）。
        assert!(serde_json::from_str::<ClientMessage>(
            r#"{"type":"message","payload":{"method":42}}"#
        )
        .is_err());
        // JsonRpcPayload 单独解析时同样要求 method。
        assert!(serde_json::from_str::<JsonRpcPayload>(r#"{"id":1}"#).is_err());
        assert!(serde_json::from_str::<JsonRpcPayload>(r#"{"method":42}"#).is_err());
    }

    #[test]
    fn client_message_rejects_unknown_or_missing_type() {
        // 未知的 type。
        assert!(serde_json::from_str::<ClientMessage>(r#"{"type":"unknown"}"#).is_err());
        // 服务端专属的 type 不应被当作客户端消息接受。
        assert!(
            serde_json::from_str::<ClientMessage>(r#"{"type":"joined","room":"room-101"}"#)
                .is_err()
        );
        // 缺少 type 字段。
        assert!(serde_json::from_str::<ClientMessage>(r#"{"room":"room-101"}"#).is_err());
        // 不是 JSON 对象 / 空串。
        assert!(serde_json::from_str::<ClientMessage>("").is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#"["join"]"#).is_err());
        assert!(serde_json::from_str::<ClientMessage>(r#""join""#).is_err());
    }

    #[test]
    fn server_messages_serialize_like_plan_examples() {
        // joined 回执（带操作后的当前房间 current_room）。
        let joined = ServerMessage::Joined {
            room: "room-101".to_string(),
            current_room: "room-101".to_string(),
        };
        assert_eq!(
            serde_json::to_string(&joined).unwrap(),
            r#"{"type":"joined","room":"room-101","current_room":"room-101"}"#
        );

        // left 回执（带操作后的当前房间 current_room，此时为大厅）。
        let left = ServerMessage::Left {
            room: "Lobby".to_string(),
            current_room: "Lobby".to_string(),
        };
        assert_eq!(
            serde_json::to_string(&left).unwrap(),
            r#"{"type":"left","room":"Lobby","current_room":"Lobby"}"#
        );

        // Echo 广播消息（与计划书示例逐字一致，payload 无 jsonrpc）。
        let message = ServerMessage::Message {
            room: "room-101".to_string(),
            payload: sample_payload(),
        };
        let text = r#"{"type":"message","room":"room-101","payload":{"id":1,"method":"chat.send","params":{"text":"hello"}}}"#;
        assert_eq!(serde_json::to_string(&message).unwrap(), text);

        // error 提示。
        let error = ServerMessage::Error {
            message: "invalid message format".to_string(),
        };
        assert_eq!(
            serde_json::to_string(&error).unwrap(),
            r#"{"type":"error","message":"invalid message format"}"#
        );
    }

    #[test]
    fn server_messages_round_trip_and_minimal_payload() {
        // 服务端消息同样可反序列化（便于测试与调试），往返不变。
        for (text, expected) in [
            (
                r#"{"type":"joined","room":"room-101","current_room":"room-101"}"#,
                ServerMessage::Joined {
                    room: "room-101".to_string(),
                    current_room: "room-101".to_string(),
                },
            ),
            (
                r#"{"type":"left","room":"Lobby","current_room":"Lobby"}"#,
                ServerMessage::Left {
                    room: "Lobby".to_string(),
                    current_room: "Lobby".to_string(),
                },
            ),
            (
                r#"{"type":"error","message":"invalid message format"}"#,
                ServerMessage::Error {
                    message: "invalid message format".to_string(),
                },
            ),
        ] {
            let parsed: ServerMessage = serde_json::from_str(text).unwrap();
            assert_eq!(parsed, expected);
            assert_eq!(serde_json::to_string(&parsed).unwrap(), text);
        }

        // payload 仅有 method 时，服务端消息不输出 id / params / jsonrpc。
        let message = ServerMessage::Message {
            room: "Lobby".to_string(),
            payload: JsonRpcPayload {
                id: None,
                method: "chat.send".to_string(),
                params: None,
            },
        };
        let serialized = serde_json::to_string(&message).unwrap();
        assert_eq!(
            serialized,
            r#"{"type":"message","room":"Lobby","payload":{"method":"chat.send"}}"#
        );
        let reparsed: ServerMessage = serde_json::from_str(&serialized).unwrap();
        assert_eq!(reparsed, message);
    }

    #[test]
    fn server_messages_reject_missing_required_fields() {
        // joined / left 缺少 room。
        assert!(serde_json::from_str::<ServerMessage>(r#"{"type":"joined"}"#).is_err());
        assert!(serde_json::from_str::<ServerMessage>(r#"{"type":"left"}"#).is_err());
        // joined / left 缺少必填的 current_room（仅有 room 也不够）。
        assert!(
            serde_json::from_str::<ServerMessage>(r#"{"type":"joined","room":"room-101"}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<ServerMessage>(r#"{"type":"left","room":"Lobby"}"#).is_err()
        );
        // message 缺少 room 或 payload.method。
        assert!(serde_json::from_str::<ServerMessage>(
            r#"{"type":"message","payload":{"method":"chat.send"}}"#
        )
        .is_err());
        assert!(serde_json::from_str::<ServerMessage>(
            r#"{"type":"message","room":"Lobby","payload":{"id":1}}"#
        )
        .is_err());
        // error 缺少 message。
        assert!(serde_json::from_str::<ServerMessage>(r#"{"type":"error"}"#).is_err());
        // 未知 type。
        assert!(serde_json::from_str::<ServerMessage>(r#"{"type":"unknown"}"#).is_err());
    }
}
