//! GWS WebSocket 服务入口。
//!
//! 当前提供配置加载、数据库连接池与以下路由（Phase 5 已完成端到端串联）：
//! - `GET /health`：探测数据库连通性（可用 200 / 不可用 503，进程保持运行）。
//! - `GET /ws`：`ws::ws_handler`，先经 `auth` 模块完成 JWT 鉴权（失败直接
//!   返回 401/500、不升级 WebSocket），成功后升级并经 `hub` 按 `kid` 隔离
//!   房间、用 `protocol` 定义的消息格式做 Echo 广播。
//!
//! 敏感信息（主密钥、数据库密码、JWT）禁止写入日志。

mod auth;
mod config;
mod crypto;
mod hub;
mod protocol;
mod ws;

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
/// 这里用 `Arc<Config>` + `PgPool`（内部即 Arc 语义）+ `Arc<HubManager>`
/// （全局唯一，内部按 kid 分租户）保证克隆廉价且房间状态全进程共享。
#[derive(Clone)]
pub(crate) struct AppState {
    /// ws_handler 读取 `master_key`，交给 `auth`/`crypto` 模块解密鉴权。
    pub(crate) config: Arc<config::Config>,
    pub(crate) pool: PgPool,
    /// 按 `kid` 隔离的房间管理器（所有连接共享同一实例）。
    pub(crate) hub: Arc<hub::HubManager>,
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
        hub: Arc::new(hub::HubManager::new()),
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/ws", get(ws::ws_handler))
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
