//! AES-256-GCM 加解密：与 TypeScript 端 `apps/server/src/utils/crypto.ts` 完全互通。
//!
//! 存储格式：`v1:<iv_b64>:<tag_b64>:<cipher_b64>`
//! - IV 为每次随机生成的 12 字节，Tag 为 16 字节，各段均为标准 Base64（带填充）。
//! - WebCrypto / Rust `aes-gcm` 的加密输出都是 `ciphertext || tag`，
//!   存储时拆开保存 tag；解密时再拼回 `ciphertext || tag` 后交给 `Aes256Gcm`。
//!
//! 错误信息与 TS 端保持一致：格式问题为「密文格式无效」，
//! 密钥不匹配/密文被篡改等解密问题为「密文解密失败」，不暴露更底层的细节。

use aes_gcm::{aead::Aead, Aes256Gcm, Key, KeyInit};
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};

/// 存储格式版本号（与 TS 端 `VERSION` 一致）。
const VERSION: &str = "v1";
/// IV 长度（字节，96-bit nonce 为 AES-GCM 的标准配置）。
const IV_BYTES: usize = 12;
/// 认证 Tag 长度（字节）。
const TAG_BYTES: usize = 16;
/// 主密钥长度（字节，AES-256）。
const KEY_BYTES: usize = 32;

/// 校验主密钥的格式并解码为 32 字节。
///
/// 与 TS 端 `decodeMasterKey` 保持一致：
/// - 64 位 Hex（`^[0-9a-fA-F]{64}$`）直接按 Hex 解码；
/// - 否则把 Base64URL（`-`/`_`）归一化为标准 Base64 后解码，解码结果必须为 32 字节。
///   额外允许末尾缺少 `=` 填充（TS 端 `Buffer.from(.., 'base64')` 本就容忍）。
pub fn decode_master_key(value: &str) -> Result<[u8; 32]> {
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
        while !padded.len().is_multiple_of(4) {
            padded.push('=');
        }
        BASE64_STANDARD
            .decode(&padded)
            .with_context(|| ERR_MSG.to_string())?
    };

    if decoded.len() != KEY_BYTES {
        bail!("{ERR_MSG}");
    }
    let mut key = [0u8; KEY_BYTES];
    key.copy_from_slice(&decoded);
    Ok(key)
}

/// 按 TS 端 `fromBase64` 的严格规则解码标准 Base64：
/// 非空、长度为 4 的倍数、仅含标准 Base64 字符且填充 `=` 至多 2 个并在末尾。
fn from_base64_strict(value: &str) -> Result<Vec<u8>> {
    const FORMAT_ERR: &str = "密文格式无效";

    if value.is_empty() || !value.len().is_multiple_of(4) {
        bail!("{FORMAT_ERR}");
    }
    let bytes = value.as_bytes();
    let padding = bytes.iter().rev().take_while(|&&b| b == b'=').count();
    if padding > 2 {
        bail!("{FORMAT_ERR}");
    }
    let core = &bytes[..bytes.len() - padding];
    if core.is_empty()
        || !core
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
    {
        bail!("{FORMAT_ERR}");
    }

    BASE64_STANDARD
        .decode(value)
        .with_context(|| FORMAT_ERR.to_string())
}

/// 解密 `v1:<iv>:<tag>:<cipher>` 格式的密文，返回 UTF-8 明文。
///
/// 校验版本、12 字节 IV、16 字节 Tag；把 `ciphertext || tag` 拼回后用
/// `Aes256Gcm` 解密。与 TS 端 `decryptSecret` 一样，格式错误与解密失败
/// 分别报错，但都不包含明文/密钥等敏感信息。
pub fn decrypt_secret(payload: &str, master_key: &[u8; 32]) -> Result<String> {
    let parts: Vec<&str> = payload.split(':').collect();
    if parts.len() != 4 || parts[0] != VERSION {
        bail!("密文格式无效");
    }

    let iv = from_base64_strict(parts[1])?;
    let tag = from_base64_strict(parts[2])?;
    let ciphertext = from_base64_strict(parts[3])?;

    if iv.len() != IV_BYTES || tag.len() != TAG_BYTES {
        bail!("密文格式无效");
    }

    // 拼回 WebCrypto / aes-gcm 约定的 `ciphertext || tag` 布局。
    let mut combined = Vec::with_capacity(ciphertext.len() + tag.len());
    combined.extend_from_slice(&ciphertext);
    combined.extend_from_slice(&tag);

    let key = Key::<Aes256Gcm>::from_slice(master_key);
    let cipher = Aes256Gcm::new(key);
    let nonce = aes_gcm::Nonce::from_slice(&iv);

    let plaintext = cipher
        .decrypt(nonce, combined.as_slice())
        .map_err(|_| anyhow::anyhow!("密文解密失败"))?;

    String::from_utf8(plaintext).map_err(|_| anyhow::anyhow!("密文解密失败"))
}

/// 测试专用加密辅助：按 TS 端 `encryptSecret` 的存储格式产出 `v1:...` 密文。
/// 用固定 IV 使向量可复现；生产代码不做加密（仅解密路径需要互通）。
#[cfg(test)]
pub(crate) fn encrypt_secret_for_test(
    plaintext: &str,
    master_key: &[u8; 32],
    iv: &[u8; 12],
) -> String {
    use base64::Engine as _;

    let key = Key::<Aes256Gcm>::from_slice(master_key);
    let cipher = Aes256Gcm::new(key);
    let nonce = aes_gcm::Nonce::from_slice(iv);
    // Aead::encrypt 的输出即 `ciphertext || tag`，按 TS 端约定拆开 tag 单独保存。
    let encrypted = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .expect("测试加密不应失败");
    let (ciphertext, tag) = encrypted.split_at(encrypted.len() - TAG_BYTES);

    [
        VERSION.to_string(),
        BASE64_STANDARD.encode(iv),
        BASE64_STANDARD.encode(tag),
        BASE64_STANDARD.encode(ciphertext),
    ]
    .join(":")
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD};

    /// TS 端测试所用主密钥：64 位 Hex `'a' * 64`，即 32 个 `0xaa` 字节。
    fn ts_master_key() -> [u8; 32] {
        decode_master_key(&"a".repeat(64)).unwrap()
    }

    #[test]
    fn decode_master_key_accepts_hex_and_base64() {
        // 64 位 Hex（小写/大写均可，与 TS 的 [0-9a-fA-F] 一致）。
        assert_eq!(decode_master_key(&"aa".repeat(32)).unwrap(), [0xaa; 32]);
        assert_eq!(decode_master_key(&"AA".repeat(32)).unwrap(), [0xaa; 32]);

        // 32 字节标准 Base64。
        let raw = [7u8; 32];
        assert_eq!(decode_master_key(&B64.encode(raw)).unwrap(), raw);

        // 32 字节 Base64URL（无 `=` 填充）。
        let raw_url: Vec<u8> = (0u8..32)
            .map(|i| i.wrapping_mul(37).wrapping_add(11))
            .collect();
        let mut expected = [0u8; 32];
        expected.copy_from_slice(&raw_url);
        assert_eq!(
            decode_master_key(&URL_SAFE_NO_PAD.encode(&raw_url)).unwrap(),
            expected
        );
    }

    #[test]
    fn decode_master_key_rejects_invalid_values() {
        assert!(decode_master_key("").is_err());
        // 16 字节：长度不符。
        assert!(decode_master_key(&B64.encode([0u8; 16])).is_err());
        // 非法字符。
        assert!(decode_master_key("not-a-valid-key!!!").is_err());
        // 63 位 Hex。
        assert!(decode_master_key(&"0".repeat(63)).is_err());
    }

    /// 互通向量 1：由 TS 端 `encryptSecret('jk_example-secret-value', 'a'*64)` 实际生成
    /// （随机 IV），再由 Rust 端解密还原 —— 证明与 `crypto.ts` 格式逐字节兼容。
    #[test]
    fn decrypt_secret_restores_ts_encrypted_vector() {
        let payload =
            "v1:mXRRBq7mLhHyS07L:DkCGmqnsg2EQwWml5VjUwg==:PbZgrTwPlj1tVWGThMaPdBqSp+H2mnY=";
        assert_eq!(
            decrypt_secret(payload, &ts_master_key()).unwrap(),
            "jk_example-secret-value"
        );
    }

    /// 互通向量 2/3：固定 IV = 00 01 ... 0b、主密钥 = 32 个 `0xaa` 字节，
    /// 用 Node 标准库 `createCipheriv('aes-256-gcm')` 生成（与 WebCrypto 等价），
    /// 同时覆盖含中文的明文（UTF-8）。
    #[test]
    fn decrypt_secret_restores_fixed_iv_vectors() {
        let payload =
            "v1:AAECAwQFBgcICQoL:5UihbXteXXM0poew2Dt5eQ==:8LOPkYztnJbbIysVm1+IvPkyrTTQMrE=";
        assert_eq!(
            decrypt_secret(payload, &ts_master_key()).unwrap(),
            "jk_example-secret-value"
        );

        let payload_unicode =
            "v1:AAECAwQFBgcICQoL:3pG1CyL/OsrTgz2WXLC17A==:8K+k2Z/piMtT+6aDW4HX6L8s";
        assert_eq!(
            decrypt_secret(payload_unicode, &ts_master_key()).unwrap(),
            "jwt-key-你好-123"
        );
    }

    /// 往返测试（Rust 端按 TS 格式加密 -> 解密），并断言线格式各段长度符合约定。
    #[test]
    fn encrypt_for_test_round_trips_and_matches_ts_format() {
        let master_key = ts_master_key();
        let iv = [3u8; 12];
        let encrypted = encrypt_secret_for_test("jk_roundtrip-value", &master_key, &iv);

        let parts: Vec<&str> = encrypted.split(':').collect();
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[0], "v1");
        assert_eq!(B64.decode(parts[1]).unwrap().len(), 12);
        assert_eq!(B64.decode(parts[2]).unwrap().len(), 16);

        assert_eq!(
            decrypt_secret(&encrypted, &master_key).unwrap(),
            "jk_roundtrip-value"
        );
    }

    #[test]
    fn decrypt_secret_rejects_invalid_format() {
        let master_key = ts_master_key();
        // 版本不对 / 段数不对（与 TS 测试用例一致）。
        for payload in ["v2:a:b:c", "not-a-cipher", "v1:a:b:c:d", ""] {
            let err = decrypt_secret(payload, &master_key).unwrap_err();
            assert!(
                err.to_string().contains("密文格式无效"),
                "payload={payload}: {err}"
            );
        }

        let valid_iv = B64.encode([1u8; 12]);
        let valid_tag = B64.encode([2u8; 16]);
        let valid_cipher = B64.encode(b"ciphertext");
        // 非法 Base64 字符。
        assert!(decrypt_secret(&format!("v1:{valid_iv}:{valid_tag}:!!!!"), &master_key).is_err());
        // IV 长度不是 12 字节。
        assert!(decrypt_secret(
            &format!("v1:{}:{valid_tag}:{valid_cipher}", B64.encode([1u8; 5])),
            &master_key
        )
        .is_err());
        // Tag 长度不是 16 字节。
        assert!(decrypt_secret(
            &format!("v1:{valid_iv}:{}:{valid_cipher}", B64.encode([2u8; 8])),
            &master_key
        )
        .is_err());
        // 空密文段（TS 端 fromBase64 同样拒绝空串）。
        assert!(decrypt_secret(&format!("v1:{valid_iv}:{valid_tag}:"), &master_key).is_err());
    }

    #[test]
    fn decrypt_secret_fails_on_wrong_key_and_tampering() {
        let master_key = ts_master_key();
        let other_key = decode_master_key(&"b".repeat(64)).unwrap();
        let encrypted = encrypt_secret_for_test("secret", &master_key, &[9u8; 12]);

        // 错误主密钥。
        let err = decrypt_secret(&encrypted, &other_key).unwrap_err();
        assert!(err.to_string().contains("密文解密失败"), "{err}");

        // 篡改 Tag（换成 16 个零字节的 Base64，与 TS 端篡改测试等价）。
        let parts: Vec<&str> = encrypted.split(':').collect();
        let tampered = format!("v1:{}:{}:{}", parts[1], B64.encode([0u8; 16]), parts[3]);
        assert!(decrypt_secret(&tampered, &master_key).is_err());

        // 篡改密文内容。
        let tampered_cipher = B64.encode(b"tampered!!");
        let tampered = format!("v1:{}:{}:{}", parts[1], parts[2], tampered_cipher);
        assert!(decrypt_secret(&tampered, &master_key).is_err());
    }
}
