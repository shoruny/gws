/**
 * 密钥与标识生成（设计文档 5.2 / 3.2）：
 * - `jwt_key`：`jk_` + 32 字节随机（Base64URL，无填充）
 * - `push_key`：`pk_` + 32 字节随机（Base64URL，无填充）
 * - `backend_id`：`bk_` + 12 位 hex（6 字节随机）
 *
 * 返回值只应出现在“仅显示一次”的响应中，不得写入日志。
 */

export const KEY_RANDOM_BYTES = 32
export const BACKEND_ID_RANDOM_BYTES = 6

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

function randomBase64Url(length: number): string {
  return Buffer.from(randomBytes(length)).toString('base64url')
}

function randomHex(length: number): string {
  return Buffer.from(randomBytes(length)).toString('hex')
}

export function generateJwtKey(): string {
  return `jk_${randomBase64Url(KEY_RANDOM_BYTES)}`
}

export function generatePushKey(): string {
  return `pk_${randomBase64Url(KEY_RANDOM_BYTES)}`
}

export function generateBackendId(): string {
  return `bk_${randomHex(BACKEND_ID_RANDOM_BYTES)}`
}
