import { Account, initORM, type GwsOrm } from '@gws/db'
import {
  AccountStatus,
  AuditAction,
  ErrorCode,
  type ChangePasswordRequest,
  type LoginRequest,
  type LoginResponse,
  type MeResponse,
} from '@gws/shared'
import type { AuthUser } from '../types/hono'
import { AppError } from '../utils/app-error'
import { signAccessToken } from '../utils/jwt'
import { hashPassword, verifyPassword } from '../utils/password'
import { record } from './audit.service'

/** 服务层依赖注入项（测试用）；不传时使用 `initORM()`。 */
export interface AuthServiceOptions {
  orm?: GwsOrm | null
}

export interface ChangePasswordContext {
  ip?: string | null
}

async function requireOrm(options: AuthServiceOptions): Promise<GwsOrm> {
  const orm = options.orm ?? (await initORM())
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }
  return orm
}

function toAuthUser(account: Account): AuthUser {
  return {
    id: account.id,
    username: account.username,
    role: account.role,
  }
}

/**
 * 用户名 + 密码登录。
 *
 * - 用户不存在或密码错误统一返回 `40102`，避免枚举账号。
 * - 密码正确但账号被禁用返回 `42301`。
 * - `must_change_password=true` 仍允许登录，由前端提示改密。
 */
export async function login(
  input: LoginRequest,
  options: AuthServiceOptions = {},
): Promise<LoginResponse> {
  const orm = await requireOrm(options)
  const account = await orm.em.fork().findOne(Account, { username: input.username })

  if (!account || !(await verifyPassword(input.password, account.passwordHash))) {
    throw new AppError(ErrorCode.INVALID_CREDENTIALS)
  }

  if (account.status !== AccountStatus.Active) {
    throw new AppError(ErrorCode.ACCOUNT_DISABLED)
  }

  const user = toAuthUser(account)
  const accessToken = await signAccessToken(user)

  return {
    access_token: accessToken,
    user,
  }
}

/**
 * 当前登录用户信息。鉴权中间件已确保账号存在且为 `active`，
 * 这里仍重新读取，保证 `must_change_password` 等字段是最新值。
 */
export async function getMe(
  user: AuthUser,
  options: AuthServiceOptions = {},
): Promise<MeResponse> {
  const orm = await requireOrm(options)
  const account = await orm.em.fork().findOne(Account, { id: user.id })

  if (!account) {
    throw new AppError(ErrorCode.UNAUTHORIZED, '账号不存在或登录已过期')
  }

  return {
    ...toAuthUser(account),
    must_change_password: account.mustChangePassword,
  }
}

/**
 * 自助修改密码：
 * 1. 校验旧密码
 * 2. 新密码不得与原密码相同（长度策略由路由 Zod 校验保证 ≥12）
 * 3. 更新 Argon2id 哈希并清除 `must_change_password`
 * 4. 写 `CHANGE_PASSWORD` 审计（审计失败不影响改密结果）
 */
export async function changePassword(
  user: AuthUser,
  input: ChangePasswordRequest,
  context: ChangePasswordContext = {},
  options: AuthServiceOptions = {},
): Promise<void> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const account = await em.findOne(Account, { id: user.id })

  if (!account) {
    throw new AppError(ErrorCode.UNAUTHORIZED, '账号不存在或登录已过期')
  }

  if (!(await verifyPassword(input.old_password, account.passwordHash))) {
    throw new AppError(ErrorCode.BAD_REQUEST, '原密码不正确')
  }

  if (input.new_password === input.old_password) {
    throw new AppError(ErrorCode.BAD_REQUEST, '新密码不能与原密码相同')
  }

  account.passwordHash = await hashPassword(input.new_password)
  account.mustChangePassword = false
  account.updatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: {
        id: account.id,
        username: account.username,
        role: account.role,
      },
      action: AuditAction.ChangePassword,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: null,
      ip: context.ip ?? null,
    },
    { orm },
  )
}
