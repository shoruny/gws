import { loadConfig } from '@gws/config'
import { isRole, type Role } from '@gws/shared'
import { sign, verify } from 'hono/jwt'

/**
 * 访问令牌固定使用 HS256。校验时必须显式传入算法，
 * 从而拒绝 `alg: none` 或其它算法（算法混淆攻击）。
 */
export const JWT_ALGORITHM = 'HS256' as const

export interface JwtUserPayload {
  /** 账号 ID，对应 `accounts.id` */
  sub: number
  role: Role
  username: string
  /** 过期时间（Unix 秒） */
  exp: number
  /** 签发时间（Unix 秒） */
  iat?: number
}

export interface SignAccessTokenOptions {
  /** 覆盖配置中的 `auth.jwtSecret`（测试用） */
  secret?: string
  /** 覆盖配置中的 `auth.accessTokenTtl`（测试用） */
  ttl?: string | number
  /** 覆盖当前时间（毫秒，测试用） */
  now?: number
}

function resolveSecret(secret?: string): string {
  return secret ?? loadConfig().auth.jwtSecret
}

/**
 * 将 `30m` / `2h` / `7d` / `90s` 或正整数秒转换为秒数。
 * 配置 schema 已保证格式合法，这里仍做防御性校验。
 */
export function parseTtlSeconds(ttl: string | number): number {
  if (typeof ttl === 'number') {
    if (!Number.isFinite(ttl) || ttl <= 0) throw new Error('accessTokenTtl 必须大于 0')
    return Math.floor(ttl)
  }

  const match = /^(\d+)([smhd])$/.exec(ttl.trim())
  if (!match) {
    const seconds = Number(ttl)
    if (Number.isInteger(seconds) && seconds > 0) return seconds
    throw new Error(`accessTokenTtl 格式非法：${ttl}`)
  }

  const value = Number(match[1])
  const unit = match[2]
  const multiplier = unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400
  return value * multiplier
}

/**
 * 签发访问令牌（payload：`sub` / `role` / `username` / `iat` / `exp`）。
 * 密钥与有效期默认来自 `@gws/config`。
 */
export async function signAccessToken(
  user: { id: number; username: string; role: Role },
  options: SignAccessTokenOptions = {},
): Promise<string> {
  const secret = resolveSecret(options.secret)
  const ttlSeconds = parseTtlSeconds(options.ttl ?? loadConfig().auth.accessTokenTtl)
  const issuedAt = Math.floor((options.now ?? Date.now()) / 1000)

  return sign(
    {
      sub: user.id,
      role: user.role,
      username: user.username,
      iat: issuedAt,
      exp: issuedAt + ttlSeconds,
    },
    secret,
    JWT_ALGORITHM,
  )
}

function invalidPayload(reason: string): Error {
  return new Error(`JWT payload 非法：${reason}`)
}

/**
 * 校验访问令牌并返回强类型 payload。
 *
 * - 固定 HS256，拒绝 `none` / 其它算法
 * - 由 `hono/jwt` 校验签名、`exp`、`nbf`、`iat`
 * - 额外校验业务字段（sub / role / username）
 *
 * 调用方负责把异常映射为 `40101`。
 */
export async function verifyAccessToken(
  token: string,
  secret?: string,
): Promise<JwtUserPayload> {
  const payload = await verify(token, resolveSecret(secret), JWT_ALGORITHM)

  const { sub, role, username, exp, iat } = payload

  if (typeof sub !== 'number' || !Number.isSafeInteger(sub) || sub <= 0) {
    throw invalidPayload('sub')
  }
  if (!isRole(role)) throw invalidPayload('role')
  if (typeof username !== 'string' || username.length === 0) {
    throw invalidPayload('username')
  }
  if (typeof exp !== 'number' || !Number.isFinite(exp)) throw invalidPayload('exp')

  return {
    sub,
    role,
    username,
    exp,
    ...(typeof iat === 'number' ? { iat } : {}),
  }
}
