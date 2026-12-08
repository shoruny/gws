/**
 * 密码工具（设计文档 5.1）：
 * - 16 位强随机密码，保证大小写字母、数字、特殊字符各至少一个
 * - 排除易混淆字符（0/O、1/l/I 等）
 * - 使用 Bun 内置 Argon2id 哈希，明文永不落库
 */

export const GENERATED_PASSWORD_LENGTH = 16

const UPPERCASE = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const LOWERCASE = 'abcdefghijkmnopqrstuvwxyz'
const DIGITS = '23456789'
const SPECIAL = '!@#$%^&*_-+=?'
const ALL_CHARS = UPPERCASE + LOWERCASE + DIGITS + SPECIAL

/** 无模偏的随机整数，取值范围 `[0, max)`。 */
function randomIndex(max: number): number {
  if (max <= 0) throw new Error('随机字符集不能为空')

  const limit = Math.floor(0x1_0000_0000 / max) * max
  const buffer = new Uint32Array(1)
  let value: number

  do {
    crypto.getRandomValues(buffer)
    value = buffer[0]!
  } while (value >= limit)

  return value % max
}

/**
 * 生成 16 位强随机密码。返回值只应出现在“仅显示一次”的响应或一次性日志中。
 */
export function generatePassword(length = GENERATED_PASSWORD_LENGTH): string {
  if (!Number.isInteger(length) || length < 4) {
    throw new Error('密码长度必须是大于等于 4 的整数')
  }

  const chars = [
    UPPERCASE[randomIndex(UPPERCASE.length)]!,
    LOWERCASE[randomIndex(LOWERCASE.length)]!,
    DIGITS[randomIndex(DIGITS.length)]!,
    SPECIAL[randomIndex(SPECIAL.length)]!,
  ]

  while (chars.length < length) {
    chars.push(ALL_CHARS[randomIndex(ALL_CHARS.length)]!)
  }

  // Fisher–Yates 洗牌，避免必选字符位置固定。
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1)
    ;[chars[i], chars[j]] = [chars[j]!, chars[i]!]
  }

  return chars.join('')
}

/** Argon2id 哈希密码。 */
export async function hashPassword(plain: string): Promise<string> {
  if (plain.length === 0) throw new Error('密码不能为空')
  return Bun.password.hash(plain, { algorithm: 'argon2id' })
}

/** 校验密码；哈希格式非法或校验异常时返回 false，不向外抛出细节。 */
export async function verifyPassword(plain: string, passwordHash: string): Promise<boolean> {
  if (plain.length === 0 || passwordHash.length === 0) return false

  try {
    return await Bun.password.verify(plain, passwordHash)
  } catch {
    return false
  }
}
