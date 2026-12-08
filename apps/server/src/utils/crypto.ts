import { loadConfig } from '@gws/config'

/**
 * 密钥加密工具（设计文档 5.2）：AES-256-GCM + 每次随机 12 字节 IV。
 *
 * 存储格式：`v1:<iv_b64>:<tag_b64>:<cipher_b64>`
 * 主密钥来自 `security.appMasterKey`（32 字节 Base64 或 64 位 Hex）。
 */

const VERSION = 'v1'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const TAG_BITS = TAG_BYTES * 8

const keyCache = new Map<string, Promise<CryptoKey>>()

/** 将配置中的主密钥字符串解码为 32 字节。 */
export function decodeMasterKey(value: string): Uint8Array {
  let bytes: Uint8Array

  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    bytes = new Uint8Array(Buffer.from(value, 'hex'))
  } else {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
      throw new Error('APP_MASTER_KEY 必须是 32 字节的 Base64 或 64 位 Hex 字符串')
    }
    bytes = new Uint8Array(Buffer.from(normalized, 'base64'))
  }

  if (bytes.length !== KEY_BYTES) {
    throw new Error('APP_MASTER_KEY 必须是 32 字节的 Base64 或 64 位 Hex 字符串')
  }

  return bytes
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function fromBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('密文格式无效')
  }
  return new Uint8Array(Buffer.from(value, 'base64'))
}

async function getCryptoKey(masterKey: string | undefined): Promise<CryptoKey> {
  const rawKey = masterKey ?? loadConfig().security.appMasterKey
  const cached = keyCache.get(rawKey)
  if (cached) return cached

  const imported = (async () => {
    const keyBytes = decodeMasterKey(rawKey)
    return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ])
  })()

  keyCache.set(rawKey, imported)
  return imported
}

/** 加密明文，返回 `v1:<iv>:<tag>:<cipher>` 字符串。 */
export async function encryptSecret(plaintext: string, masterKey?: string): Promise<string> {
  const key = await getCryptoKey(masterKey)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const encoded = new TextEncoder().encode(plaintext)

  // WebCrypto 返回 ciphertext || tag，这里拆开以匹配存储格式。
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: TAG_BITS }, key, encoded),
  )
  const ciphertext = encrypted.subarray(0, encrypted.length - TAG_BYTES)
  const tag = encrypted.subarray(encrypted.length - TAG_BYTES)

  return [VERSION, toBase64(iv), toBase64(tag), toBase64(ciphertext)].join(':')
}

/** 解密密文；格式错误、密钥不匹配或被篡改时统一抛错（不暴露底层原因）。 */
export async function decryptSecret(payload: string, masterKey?: string): Promise<string> {
  const parts = payload.split(':')
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('密文格式无效')
  }

  try {
    const iv = fromBase64(parts[1]!)
    const tag = fromBase64(parts[2]!)
    const ciphertext = fromBase64(parts[3]!)

    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('密文格式无效')
    }

    const combined = new Uint8Array(ciphertext.length + tag.length)
    combined.set(ciphertext, 0)
    combined.set(tag, ciphertext.length)

    const key = await getCryptoKey(masterKey)
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, tagLength: TAG_BITS },
      key,
      combined,
    )

    return new TextDecoder().decode(decrypted)
  } catch (error) {
    if (error instanceof Error && error.message === '密文格式无效') throw error
    throw new Error('密文解密失败')
  }
}
