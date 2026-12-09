//! JWT 鉴权：解析 Header 中的 `kid`，查库取 `jwt_key_enc`，
//! 解密后用对应密钥验证 HMAC 签名与 `exp`，返回 `AuthContext`。
//!
//! 安全约束：
//! - 仅允许 HMAC 算法（HS256/HS384/HS512），非 HMAC 或 `alg: none` 直接拒绝，
//!   防止算法混淆攻击（与 TS 端固定 `HS256` 并显式传算法的思路一致）。
//! - 鉴权失败统一归为 `Unauthorized`（HTTP 401），不向调用方区分具体原因；
//!   服务端内部错误（查库失败、`jwt_key_enc` 解密失败等）归为 `Internal`（HTTP 500）。
//! - 本模块不打印任何日志，因此不可能把明文 `jwt_key` 或原始 Token 写进日志；
//!   `AuthContext` 中也不保留密钥字段。

use std::collections::HashSet;

use anyhow::Result;
use axum::http::StatusCode;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde_json::Value;
use sqlx::{PgPool, Row};

/// 鉴权通过后返回的上下文：`kid` 即 `backend_profiles.backend_id`（租户标识）。
#[derive(Debug, Clone, PartialEq)]
pub struct AuthContext {
    pub kid: String,
    pub claims: Value,
}

/// 鉴权错误。所有凭证层面的失败都映射为 `Unauthorized`（401），
/// 避免向客户端泄露失败细节；仅数据库等服务端问题才是 `Internal`（500）。
#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("unauthorized")]
    Unauthorized,
    #[error("internal error")]
    Internal(#[from] anyhow::Error),
}

impl AuthError {
    /// 映射到 HTTP 状态码，供 Phase 5 的 `ws_handler` 在升级前返回错误响应。
    pub fn status_code(&self) -> StatusCode {
        match self {
            AuthError::Unauthorized => StatusCode::UNAUTHORIZED,
            AuthError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }
}

/// 内部 Result 别名：成功返回 `AuthContext`，失败返回 `AuthError`。
pub type AuthResult = Result<AuthContext, AuthError>;

/// 仅允许的 HMAC 算法（与计划书一致，防止算法混淆）。
fn is_hmac_algorithm(alg: Algorithm) -> bool {
    matches!(alg, Algorithm::HS256 | Algorithm::HS384 | Algorithm::HS512)
}

/// 提取 Token：优先 `Authorization: Bearer <token>`，其次 Query `?token=<token>`。
///
/// `Authorization` 的scheme 大小写不敏感，其后须有空白分隔（与 TS 端
/// `extractBearerToken` 的 `/^Bearer\s+(.+)$/i` 一致）；格式不符或 Token 为空时
/// 回退到 Query 参数。两个来源都缺失/为空时返回 `None`。
pub fn extract_token(authorization: Option<&str>, query_token: Option<&str>) -> Option<String> {
    if let Some(header) = authorization {
        let trimmed = header.trim();
        // 用 get(..6) 而非切片，避免非 ASCII 前缀时在字符边界上 panic。
        let is_bearer = trimmed
            .get(..6)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("bearer"))
            && trimmed
                .get(6..)
                .and_then(|rest| rest.chars().next())
                .is_some_and(|c| c.is_whitespace());
        if is_bearer {
            let token = trimmed[6..].trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }

    query_token
        .map(|token| token.trim())
        .filter(|token| !token.is_empty())
        .map(|token| token.to_string())
}

/// 解析 JWT Header，取出 `kid` 与 `alg`；`kid` 缺失/为空、算法非 HMAC 时拒绝。
fn parse_token_header(token: &str) -> std::result::Result<(String, Algorithm), AuthError> {
    let header = decode_header(token).map_err(|_| AuthError::Unauthorized)?;
    if !is_hmac_algorithm(header.alg) {
        return Err(AuthError::Unauthorized);
    }
    let kid = header
        .kid
        .filter(|kid| !kid.trim().is_empty())
        .ok_or(AuthError::Unauthorized)?;
    Ok((kid, header.alg))
}

/// 用已知明文密钥验证 Token 的 HMAC 签名及 `exp`（若 Token 含 `exp` 则校验其
/// 有效期，含 60 秒时钟偏移宽容；不强制要求 `exp` 存在——与计划书「验证 `exp`
/// （若存在）」一致）。本服务未配置预期 `aud`，故不校验 `aud` claim。
fn verify_token_with_secret(token: &str, secret: &str) -> std::result::Result<Value, AuthError> {
    let (_kid, alg) = parse_token_header(token)?;

    let mut validation = Validation::new(alg);
    validation.algorithms = vec![Algorithm::HS256, Algorithm::HS384, Algorithm::HS512];
    // `Validation::new` 默认要求 `exp` 必填，这里改为「若存在才校验」。
    validation.required_spec_claims = HashSet::new();
    validation.validate_exp = true;
    validation.validate_aud = false;

    let token_data = decode::<Value>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &validation,
    )
    .map_err(|_| AuthError::Unauthorized)?;

    Ok(token_data.claims)
}

/// 用查库结果完成鉴权（把 SQL 查询与鉴权逻辑拆开，便于无数据库时单元测试）。
///
/// - `backend` 为 `None`（查无 `backend_id` 记录）或账号 `status != 'active'` → 401；
/// - 解密 `jwt_key_enc` 失败属于服务端数据/配置问题 → 500；
/// - 签名错误、Token 过期等 → 401。解密得到的明文密钥仅在本函数内短暂存活。
pub fn authorize_with_backend_row(
    token: &str,
    backend: Option<(String, String)>,
    master_key: &[u8; 32],
) -> AuthResult {
    let (kid, _alg) = parse_token_header(token)?;

    let (jwt_key_enc, status) = backend.ok_or(AuthError::Unauthorized)?;
    if status != "active" {
        return Err(AuthError::Unauthorized);
    }

    let jwt_key =
        crate::crypto::decrypt_secret(&jwt_key_enc, master_key).map_err(AuthError::Internal)?;
    let claims = verify_token_with_secret(token, &jwt_key)?;

    Ok(AuthContext { kid, claims })
}

/// 完整鉴权：解析 `kid` → 查 `backend_profiles`（关联 `accounts`）→
/// 状态校验 → 解密 `jwt_key_enc` → 验证签名与 `exp`。
pub async fn authenticate(token: &str, pool: &PgPool, master_key: &[u8; 32]) -> AuthResult {
    // 先校验 Header（kid 存在、算法为 HMAC），畸形 Token 不打扰数据库。
    let (kid, _alg) = parse_token_header(token)?;

    let row = sqlx::query(
        "SELECT bp.jwt_key_enc, a.status \
         FROM backend_profiles bp \
         INNER JOIN accounts a ON a.id = bp.account_id \
         WHERE bp.backend_id = $1",
    )
    .bind(&kid)
    .fetch_optional(pool)
    .await
    .map_err(|err| AuthError::Internal(anyhow::Error::new(err)))?;

    let backend: Option<(String, String)> = match row {
        None => None,
        Some(row) => {
            let jwt_key_enc: String = row
                .try_get("jwt_key_enc")
                .map_err(|err| AuthError::Internal(anyhow::Error::new(err)))?;
            let status: String = row
                .try_get("status")
                .map_err(|err| AuthError::Internal(anyhow::Error::new(err)))?;
            Some((jwt_key_enc, status))
        }
    };

    authorize_with_backend_row(token, backend, master_key)
}

/// 从请求来源（`Authorization` 头 / Query 参数）提取 Token 后执行完整鉴权。
/// Token 缺失时直接返回 401。
pub async fn authenticate_request(
    authorization: Option<&str>,
    query_token: Option<&str>,
    pool: &PgPool,
    master_key: &[u8; 32],
) -> AuthResult {
    let token = extract_token(authorization, query_token).ok_or(AuthError::Unauthorized)?;
    authenticate(&token, pool, master_key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine as _;
    use jsonwebtoken::{encode, EncodingKey, Header};
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    fn sign_token(alg: Algorithm, kid: Option<&str>, secret: &str, claims: Value) -> String {
        let mut header = Header::new(alg);
        header.kid = kid.map(|kid| kid.to_string());
        encode(
            &header,
            &claims,
            &EncodingKey::from_secret(secret.as_bytes()),
        )
        .unwrap()
    }

    fn claims_with_exp(exp: u64) -> Value {
        json!({ "sub": "ws_user_1", "iat": now_secs(), "exp": exp })
    }

    /// 手工拼装畸形 Token（不做真实签名），只验证 Header 阶段的拒绝逻辑。
    fn manual_token(header_json: &str, payload_json: &str) -> String {
        format!(
            "{}.{}.{}",
            URL_SAFE_NO_PAD.encode(header_json.as_bytes()),
            URL_SAFE_NO_PAD.encode(payload_json.as_bytes()),
            URL_SAFE_NO_PAD.encode(b"dummy-signature")
        )
    }

    #[test]
    fn extract_token_prefers_bearer_then_query() {
        // Authorization 优先于 Query。
        assert_eq!(
            extract_token(Some("Bearer header-token"), Some("query-token")).as_deref(),
            Some("header-token")
        );
        // scheme 大小写不敏感、多空白容忍（与 TS 端正则一致）。
        assert_eq!(
            extract_token(Some("bEaReR \t spaced-token"), None).as_deref(),
            Some("spaced-token")
        );
        // 无 Authorization 时回退到 Query。
        assert_eq!(
            extract_token(None, Some("query-token")).as_deref(),
            Some("query-token")
        );
        // Authorization 格式不符时回退到 Query。
        assert_eq!(
            extract_token(Some("Basic abc"), Some("query-token")).as_deref(),
            Some("query-token")
        );
        assert_eq!(
            extract_token(Some("Bearer"), Some("query-token")).as_deref(),
            Some("query-token")
        );
        assert_eq!(extract_token(Some("BearerTok"), None), None);
        // 都为空/缺失。
        assert_eq!(extract_token(Some("Bearer   "), None), None);
        assert_eq!(extract_token(None, Some("   ")), None);
        assert_eq!(extract_token(None, None), None);
    }

    #[test]
    fn verify_accepts_valid_hmac_tokens() {
        let secret = "test-jwt-secret";
        for alg in [Algorithm::HS256, Algorithm::HS384, Algorithm::HS512] {
            let token = sign_token(
                alg,
                Some("backend-001"),
                secret,
                claims_with_exp(now_secs() + 3600),
            );
            let claims = verify_token_with_secret(&token, secret).unwrap();
            assert_eq!(claims["sub"], "ws_user_1");
        }
    }

    #[test]
    fn verify_accepts_token_without_exp() {
        // 计划书口径：「验证 exp（若存在）」——无 exp 时只校验签名。
        let token = sign_token(
            Algorithm::HS256,
            Some("backend-001"),
            "test-jwt-secret",
            json!({ "sub": "ws_user_1" }),
        );
        assert!(verify_token_with_secret(&token, "test-jwt-secret").is_ok());
    }

    #[test]
    fn verify_rejects_wrong_signature_and_expired_token() {
        let secret = "test-jwt-secret";
        let token = sign_token(
            Algorithm::HS256,
            Some("backend-001"),
            secret,
            claims_with_exp(now_secs() + 3600),
        );
        // 错误签名（用另一把密钥解码同一 Token）。
        let err = verify_token_with_secret(&token, "wrong-secret").unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));
        assert_eq!(err.status_code(), StatusCode::UNAUTHORIZED);

        // 已过期（远超 60 秒宽容期）。
        let expired = sign_token(
            Algorithm::HS256,
            Some("backend-001"),
            secret,
            claims_with_exp(now_secs() - 7200),
        );
        let err = verify_token_with_secret(&expired, secret).unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));
        assert_eq!(err.status_code(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn verify_rejects_missing_kid_and_non_hmac_algorithms() {
        let secret = "test-jwt-secret";

        // 缺失 kid（签名本身合法也拒绝：没有 kid 就无法定位租户密钥）。
        let no_kid = sign_token(
            Algorithm::HS256,
            None,
            secret,
            claims_with_exp(now_secs() + 3600),
        );
        let err = verify_token_with_secret(&no_kid, secret).unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));

        // 空 kid 同样拒绝。
        let empty_kid = sign_token(
            Algorithm::HS256,
            Some(""),
            secret,
            claims_with_exp(now_secs() + 3600),
        );
        let err = verify_token_with_secret(&empty_kid, secret).unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));

        // 非 HMAC 算法（RS256 / ES256 / none）一律拒绝，防算法混淆。
        for header_json in [
            r#"{"alg":"RS256","typ":"JWT","kid":"backend-001"}"#,
            r#"{"alg":"ES256","typ":"JWT","kid":"backend-001"}"#,
            r#"{"alg":"none","typ":"JWT","kid":"backend-001"}"#,
        ] {
            let token = manual_token(header_json, r#"{"sub":"ws_user_1"}"#);
            let err = verify_token_with_secret(&token, secret).unwrap_err();
            assert!(
                matches!(err, AuthError::Unauthorized),
                "header={header_json}"
            );
            assert_eq!(err.status_code(), StatusCode::UNAUTHORIZED);
        }
    }

    #[test]
    fn authorize_with_backend_row_covers_status_and_signature() {
        let master_key = crate::crypto::decode_master_key(&"a".repeat(64)).unwrap();
        let jwt_key = "test-jwt-secret";
        let jwt_key_enc = crate::crypto::encrypt_secret_for_test(jwt_key, &master_key, &[5u8; 12]);
        let token = sign_token(
            Algorithm::HS256,
            Some("backend-001"),
            jwt_key,
            claims_with_exp(now_secs() + 3600),
        );

        // 记录存在且账号 active、签名合法 → 通过，拿到 kid 与 claims。
        let context = authorize_with_backend_row(
            &token,
            Some((jwt_key_enc.clone(), "active".into())),
            &master_key,
        )
        .unwrap();
        assert_eq!(context.kid, "backend-001");
        assert_eq!(context.claims["sub"], "ws_user_1");

        // 查无记录（kid 对应的 backend 不存在）→ 401。
        let err = authorize_with_backend_row(&token, None, &master_key).unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));
        assert_eq!(err.status_code(), StatusCode::UNAUTHORIZED);

        // 账号被禁用（status != 'active'）→ 401，即使签名合法。
        let err = authorize_with_backend_row(
            &token,
            Some((jwt_key_enc.clone(), "disabled".into())),
            &master_key,
        )
        .unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));

        // 签名不合法 → 401。
        let bad_token = sign_token(
            Algorithm::HS256,
            Some("backend-001"),
            "another-secret",
            claims_with_exp(now_secs() + 3600),
        );
        let err = authorize_with_backend_row(
            &bad_token,
            Some((jwt_key_enc.clone(), "active".into())),
            &master_key,
        )
        .unwrap_err();
        assert!(matches!(err, AuthError::Unauthorized));

        // 主密钥不匹配导致解密失败 → 服务端错误 500（不是凭证错误）。
        let wrong_master = crate::crypto::decode_master_key(&"b".repeat(64)).unwrap();
        let err =
            authorize_with_backend_row(&token, Some((jwt_key_enc, "active".into())), &wrong_master)
                .unwrap_err();
        assert!(matches!(err, AuthError::Internal(_)));
        assert_eq!(err.status_code(), StatusCode::INTERNAL_SERVER_ERROR);
    }
}
