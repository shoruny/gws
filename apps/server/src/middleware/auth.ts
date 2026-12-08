import { Account, initORM } from '@gws/db'
import { AccountStatus, ErrorCode, Role } from '@gws/shared'
import type { MiddlewareHandler } from 'hono'
import { AppError } from '../utils/app-error'
import { verifyAccessToken } from '../utils/jwt'
import type { AppEnv } from './request-logger'

/** 鉴权时从数据库读取的最小账号视图（不含密码哈希等敏感字段）。 */
export interface AuthAccount {
  id: number
  username: string
  role: Role
  status: AccountStatus
}

/** 账号加载函数，默认查数据库；测试可注入假实现。 */
export type AccountLoader = (id: number) => Promise<AuthAccount | null>

export interface AuthOptions {
  /** 覆盖配置中的 `auth.jwtSecret`（测试用） */
  secret?: string
  /** 覆盖默认的数据库查询（测试用） */
  loadAccount?: AccountLoader
}

const BEARER_PATTERN = /^Bearer\s+(.+)$/i

/** 从 `Authorization` 头中提取 Bearer token；格式不符返回 null。 */
export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null
  const match = BEARER_PATTERN.exec(header.trim())
  const token = match?.[1]?.trim()
  return token && token.length > 0 ? token : null
}

async function loadAccountFromDb(id: number): Promise<AuthAccount | null> {
  const orm = await initORM()
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }

  const account = await orm.em.fork().findOne(Account, { id })
  if (!account) return null

  return {
    id: account.id,
    username: account.username,
    role: account.role,
    status: account.status,
  }
}

/**
 * 鉴权中间件：
 * 1. 解析 `Authorization: Bearer <token>`
 * 2. 校验签名 / 有效期（固定 HS256）
 * 3. 查库确认账号仍存在且 `status === 'active'`
 * 4. 注入 `c.set('user', { id, username, role })`
 *
 * 错误映射：token 缺失/伪造/过期/账号不存在 → 40101；账号禁用 → 42301。
 */
export function auth(options: AuthOptions = {}): MiddlewareHandler<AppEnv> {
  const loadAccount = options.loadAccount ?? loadAccountFromDb

  return async (c, next) => {
    const token = extractBearerToken(c.req.header('authorization'))
    if (!token) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '缺少访问令牌')
    }

    let payload
    try {
      payload = await verifyAccessToken(token, options.secret)
    } catch (error) {
      // 不把 token 或原始错误 message 写入日志（hono/jwt 的异常可能包含 token 片段）。
      throw new AppError(ErrorCode.UNAUTHORIZED, '登录凭证无效或已过期', undefined, {
        reason: error instanceof Error ? error.name : 'unknown',
      })
    }

    const account = await loadAccount(payload.sub)
    if (!account) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '账号不存在或登录已过期')
    }

    if (account.status !== AccountStatus.Active) {
      throw new AppError(ErrorCode.ACCOUNT_DISABLED)
    }

    // 角色/用户名以数据库为准，避免使用可能过期的 token 声明。
    c.set('user', {
      id: account.id,
      username: account.username,
      role: account.role,
    })

    await next()
  }
}
