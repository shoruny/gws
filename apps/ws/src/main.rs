//! GWS WebSocket 服务入口（Phase 1：项目脚手架）。
//!
//! 当前提供配置加载、数据库连接池与健康检查（Phase 2 已实现 `crypto`/`auth`
//! 模块，Phase 3 已实现 `protocol` 消息协议，Phase 4 已实现 `hub` 多租户房间
//! 管理，尚未接入路由）：
//! - `GET /health`：探测数据库连通性（可用 200 / 不可用 503，进程保持运行）。
//! - `GET /ws`：占位 stub，Phase 5 实现 WebSocket 处理器（内部调用 `auth` 模块
//!   完成 JWT 鉴权）后替换。
//!
//! 敏感信息（主密钥、数据库密码、JWT）禁止写入日志。

mod config;
// Phase 2 已实现加解密与 JWT 鉴权模块；Phase 5 的 ws_handler 接入前暂无调用点。
#[allow(dead_code)]
mod auth;
#[allow(dead_code)]
mod crypto;
// Phase 3 已定义协议类型；Phase 5 的 ws 接入前暂无调用点。
#[allow(dead_code)]
mod protocol;
// Phase 4 已实现按 kid 隔离的房间管理；Phase 5 接入 AppState 前暂无调用点。
#[allow(dead_code)]
mod hub;

use anyhow::Result;
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

/// 应用共享状态：Axum 的 State 会被 Clone 后分发给每个请求，
/// 这里用 `Arc<Config>` + `PgPool`（内部即 Arc 语义）保证克隆廉价。
#[derive(Clone)]
struct AppState {
    /// Phase 5 的 ws_handler 将读取主密钥，交给 `auth`/`crypto` 模块解密鉴权。
    #[allow(dead_code)]
    config: Arc<config::Config>,
    pool: PgPool,
}

#[tokio::main]
async fn main() -> Result<()> {
    // 初始化日志：有 RUST_LOG 时按其过滤，否则默认 info 级别。
    let env_filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(env_filter).init();

    // 先加载 .env 文件，再读取环境变量（文件值不覆盖已设置的变量）。
    config::load_dotenv_files();
    let config = config::Config::from_env()?;
    let ws_addr = config.ws_addr;
    tracing::info!(ws_addr = %ws_addr, "配置加载完成");

    // 使用懒连接池：数据库暂时不可达时不阻塞启动，
    // `/health` 会返回 503，但进程保持运行（与 TS 侧行为一致）。
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect_lazy(&config.database_url)?;
    let state = AppState {
        config: Arc::new(config),
        pool,
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/ws", get(ws_stub))
        .with_state(state);

    let listener = TcpListener::bind(ws_addr).await?;
    tracing::info!(ws_addr = %ws_addr, "gws-ws 已启动，等待连接");
    axum::serve(listener, app).await?;

    Ok(())
}

/// 健康检查：对数据库执行 `SELECT 1` 并设置 2 秒超时。
/// 成功返回 200，失败/超时返回 503（进程不退出）。
async fn health(axum::extract::State(state): axum::extract::State<AppState>) -> Response {
    let db_check = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query("SELECT 1").execute(&state.pool),
    )
    .await;

    match db_check {
        Ok(Ok(_)) => (StatusCode::OK, Json(json!({ "status": "ok", "db": "up" }))).into_response(),
        Ok(Err(err)) => {
            tracing::warn!(error = %err, "数据库健康检查失败");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "status": "error", "db": "down" })),
            )
                .into_response()
        }
        Err(_) => {
            tracing::warn!("数据库健康检查超时");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "status": "error", "db": "down" })),
            )
                .into_response()
        }
    }
}

/// `GET /ws` 占位端点（Phase 1 stub）：Phase 5 将在此实现鉴权与 WebSocket 升级。
async fn ws_stub() -> (StatusCode, &'static str) {
    (
        StatusCode::NOT_IMPLEMENTED,
        "websocket endpoint not yet implemented (Phase 5)",
    )
}
