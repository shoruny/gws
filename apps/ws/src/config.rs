//! 配置加载：从环境变量读取并校验启动参数。
//!
//! 环境变量（按优先级从高到低，空字符串视为未设置）：
//! - `GWS_DATABASE_URL`，回退兼容仓库现有命名 `DATABASE_URL`
//!   （与 `packages/config/src/index.ts` 中 `GWS_DATABASE_URL` > `DATABASE_URL` 一致）。
//! - `GWS_SECURITY_APP_MASTER_KEY`，回退兼容 `GWS_APP_MASTER_KEY`、`APP_MASTER_KEY`
//!   （TS 侧实际使用的名称为后两者，见 `packages/config/src/index.ts`）。
//! - `GWS_WS_ADDR`（可选，默认 `0.0.0.0:8081`）。
//!
//! `.env` 文件加载优先级（高到低，与 TS 侧 `loadEnvFiles` 一致）：
//! `apps/ws/.env.local` > `apps/ws/.env` > 仓库根 `.env.local` > 仓库根 `.env`，
//! 此外还会尝试当前工作目录下的 `.env.local` / `.env`。已存在的环境变量不会被文件覆盖。

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use std::collections::HashSet;
use std::fmt;
use std::net::SocketAddr;
use std::path::PathBuf;

/// `GWS_WS_ADDR` 未设置时的默认监听地址。
pub const DEFAULT_WS_ADDR: &str = "0.0.0.0:8081";

/// 数据库连接串的变量名Candidates（按优先级）。
const DATABASE_URL_KEYS: &[&str] = &["GWS_DATABASE_URL", "DATABASE_URL"];
/// 主密钥的变量名Candidates（按优先级）。
const MASTER_KEY_KEYS: &[&str] = &[
    "GWS_SECURITY_APP_MASTER_KEY",
    "GWS_APP_MASTER_KEY",
    "APP_MASTER_KEY",
];

/// 校验通过后的运行时配置。主密钥只保存解码后的 32 字节，不保留原始字符串。
#[derive(Clone)]
pub struct Config {
    /// PostgreSQL 连接串（可能包含密码，见自定义 Debug：不打印明文）。
    pub database_url: String,
    /// `GWS_SECURITY_APP_MASTER_KEY` 解码后的 32 字节主密钥（禁止打印到日志）。
    /// Phase 1 仅校验格式，Phase 2 的解密逻辑将读取该字段。
    #[allow(dead_code)]
    pub master_key: [u8; 32],
    /// WebSocket 服务监听地址（`GWS_WS_ADDR`）。
    pub ws_addr: SocketAddr,
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("database_url", &"<redacted>")
            .field("master_key", &"<redacted>")
            .field("ws_addr", &self.ws_addr)
            .finish()
    }
}

/// 依次尝试加载 `.env.local` / `.env` 文件；已存在的环境变量不会被覆盖，
/// 因此加载顺序即优先级（先加载的高优先级文件先占位）。
pub fn load_dotenv_files() {
    for path in dotenv_candidates() {
        if !path.is_file() {
            continue;
        }
        match dotenvy::from_path_iter(&path) {
            Ok(iter) => {
                for item in iter {
                    if let Ok((key, value)) = item {
                        if std::env::var_os(&key).is_none() {
                            std::env::set_var(key, value);
                        }
                    }
                }
            }
            Err(err) => {
                tracing::warn!(path = %path.display(), error = %err, "读取 .env 文件失败，已跳过");
            }
        }
    }
}

/// 收集候选 `.env` 文件路径（高优先级在前），并去重。
fn dotenv_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 编译期确定的 crate 目录即 `apps/ws`，其父目录即仓库根；
    // 这样无论从哪个目录启动二进制，都能找到仓库的 .env 文件。
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    push_env_files(&mut candidates, &manifest_dir);
    if let Some(repo_root) = manifest_dir.parent() {
        push_env_files(&mut candidates, &PathBuf::from(repo_root));
    }

    // 当前工作目录（例如在仓库根执行 `cargo run --manifest-path apps/ws/Cargo.toml`）。
    if let Ok(cwd) = std::env::current_dir() {
        push_env_files(&mut candidates, &cwd);
    }

    // 可执行文件所在目录的上层（`target/release/` 的两级上层即 `apps/ws`）。
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // exe_dir -> target -> apps/ws -> 仓库根
            if let Some(ws_dir) = exe_dir.parent().and_then(|p| p.parent()) {
                push_env_files(&mut candidates, &PathBuf::from(ws_dir));
                if let Some(repo_root) = ws_dir.parent() {
                    push_env_files(&mut candidates, &PathBuf::from(repo_root));
                }
            }
        }
    }

    let mut seen: HashSet<PathBuf> = HashSet::new();
    candidates.retain(|p| seen.insert(p.clone()));
    candidates
}

/// 在给定目录下追加 `.env.local`、`.env` 两个候选（`.local` 优先）。
fn push_env_files(candidates: &mut Vec<PathBuf>, dir: &std::path::Path) {
    candidates.push(dir.join(".env.local"));
    candidates.push(dir.join(".env"));
}

/// 按优先级返回第一个已设置且非空（trim 后非空）的环境变量值。
fn first_env(keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// 校验主密钥的格式并解码为 32 字节。
///
/// 与 `apps/server/src/utils/crypto.ts` 的 `decodeMasterKey` 保持一致：
/// - 64 位 Hex（`^[0-9a-fA-F]{64}$`）直接按 Hex 解码；
/// - 否则把 Base64URL（`-`/`_`）归一化为标准 Base64 后解码，解码结果必须为 32 字节。
pub fn validate_app_master_key(value: &str) -> Result<[u8; 32]> {
    const ERR_MSG: &str =
        "GWS_SECURITY_APP_MASTER_KEY 必须是 32 字节的 Base64/Base64URL 或 64 位 Hex 字符串";
    let value = value.trim();

    let decoded: Vec<u8> = if value.len() == 64 && value.chars().all(|c| c.is_ascii_hexdigit()) {
        hex::decode(value).with_context(|| ERR_MSG.to_string())?
    } else {
        let normalized = value.replace('-', "+").replace('_', "/");
        if normalized.is_empty()
            || !normalized
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '=')
        {
            bail!("{ERR_MSG}");
        }
        // 允许无填充的 Base64(URL)：补齐到 4 的倍数后用标准引擎解码。
        let mut padded = normalized;
        while padded.len() % 4 != 0 {
            padded.push('=');
        }
        BASE64_STANDARD
            .decode(&padded)
            .with_context(|| ERR_MSG.to_string())?
    };

    if decoded.len() != 32 {
        bail!("{ERR_MSG}");
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&decoded);
    Ok(key)
}

/// 解析监听地址；非法时返回带变量名的上下文错误。
fn parse_ws_addr(value: &str) -> Result<SocketAddr> {
    value
        .parse::<SocketAddr>()
        .with_context(|| format!("环境变量 GWS_WS_ADDR 不合法（期望形如 0.0.0.0:8081）：{value}"))
}

impl Config {
    /// 从环境变量加载配置（应在 `load_dotenv_files` 之后调用）。
    /// 必填项缺失或主密钥/监听地址格式非法时返回错误，调用方应退出进程。
    pub fn from_env() -> Result<Self> {
        let database_url = first_env(DATABASE_URL_KEYS)
            .ok_or_else(|| anyhow::anyhow!("缺少必填环境变量 {}", DATABASE_URL_KEYS.join(" / ")))?;

        let master_key_raw = first_env(MASTER_KEY_KEYS).ok_or_else(|| {
            anyhow::anyhow!(
                "缺少必填环境变量 {}（或兼容别名 {} / {}）",
                MASTER_KEY_KEYS[0],
                MASTER_KEY_KEYS[1],
                MASTER_KEY_KEYS[2]
            )
        })?;
        let master_key = validate_app_master_key(&master_key_raw)?;

        let ws_addr_raw =
            first_env(&["GWS_WS_ADDR"]).unwrap_or_else(|| DEFAULT_WS_ADDR.to_string());
        let ws_addr = parse_ws_addr(&ws_addr_raw)?;

        Ok(Self {
            database_url,
            master_key,
            ws_addr,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD};

    #[test]
    fn validate_accepts_64_hex() {
        // 32 个零字节的 Hex 表示。
        let key = validate_app_master_key(&"00".repeat(32)).unwrap();
        assert_eq!(key, [0u8; 32]);
        // 大写 Hex 同样合法（与 TS 的 [0-9a-fA-F] 一致）。
        let key = validate_app_master_key(&"FF".repeat(32)).unwrap();
        assert_eq!(key, [0xffu8; 32]);
    }

    #[test]
    fn validate_accepts_standard_base64() {
        let raw = [7u8; 32];
        let encoded = B64.encode(raw);
        assert_eq!(validate_app_master_key(&encoded).unwrap(), raw);
    }

    #[test]
    fn validate_accepts_base64url_without_padding() {
        // 用含 '-'/'_' 的字节序列确保走 URL-safe 分支，且不带 '=' 填充。
        let raw: Vec<u8> = (0u8..32)
            .map(|i| i.wrapping_mul(37).wrapping_add(11))
            .collect();
        let encoded = URL_SAFE_NO_PAD.encode(&raw);
        assert!(!encoded.contains('='));
        let mut expected = [0u8; 32];
        expected.copy_from_slice(&raw);
        assert_eq!(validate_app_master_key(&encoded).unwrap(), expected);
    }

    #[test]
    fn validate_rejects_invalid_values() {
        // 空字符串。
        assert!(validate_app_master_key("").is_err());
        // 太短：16 字节的 Base64。
        assert!(validate_app_master_key(&B64.encode([0u8; 16])).is_err());
        // 非法字符。
        assert!(validate_app_master_key("not-a-valid-key!!!").is_err());
        // 63 位 Hex（既不满足 64 位 Hex，Base64 解码也不是 32 字节）。
        assert!(validate_app_master_key(&"0".repeat(63)).is_err());
        // 占位符文本。
        assert!(validate_app_master_key("CHANGE_ME_TO_32_BYTE_BASE64_OR_HEX").is_err());
    }

    #[test]
    fn parse_ws_addr_defaults_and_errors() {
        assert_eq!(
            parse_ws_addr(DEFAULT_WS_ADDR).unwrap().to_string(),
            "0.0.0.0:8081"
        );
        assert!(parse_ws_addr("0.0.0.0:8081").is_ok());
        assert!(parse_ws_addr("8081").is_err());
        assert!(parse_ws_addr("not-an-addr").is_err());
    }
}
