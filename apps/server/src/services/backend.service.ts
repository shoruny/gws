import { Account, BackendProfile, initORM, type GwsOrm } from '@gws/db'
import {
  AuditAction,
  ErrorCode,
  Role,
  type BackendMeResponse,
  type RotateJwtKeyResponse,
  type RotatePushKeyResponse,
} from '@gws/shared'
import type { AuthUser } from '../types/hono'
import { AppError } from '../utils/app-error'
import { encryptSecret } from '../utils/crypto'
import { generateJwtKey, generatePushKey } from '../utils/keys'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { record } from './audit.service'

/** 服务层依赖注入项（测试用）；不传时使用 `initORM()`。 */
export interface BackendServiceOptions {
  orm?: GwsOrm | null
}

export interface BackendRequestContext {
  ip?: string | null
}

async function requireOrm(options: BackendServiceOptions): Promise<GwsOrm> {
  const orm = options.orm ?? (await initORM())
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }
  return orm
}

interface BackendTarget {
  account: Account
  profile: BackendProfile
}

/**
 * 加载当前登录的后端账号及其扩展配置。
 *
 * 一律使用鉴权上下文中的 `actor.id`，不接受外部传入的账号 id。
 * 账号存在但没有 profile 属于数据不一致，返回 50001 并记录结构化错误，
 * 不静默创建 profile。
 */
async function findOwnBackend(
  em: ReturnType<GwsOrm['em']['fork']>,
  actor: AuthUser,
): Promise<BackendTarget> {
  const account = await em.findOne(Account, { id: actor.id })
  if (!account || account.role !== Role.Backend) {
    throw new AppError(ErrorCode.NOT_FOUND, '后端账号不存在')
  }

  const profile = await em.findOne(BackendProfile, { account: account.id })
  if (!profile) {
    console.error(
      JSON.stringify({
        level: 'error',
        handler: 'backend.service',
        message: '后端账号配置缺失',
        accountId: account.id,
      }),
    )
    throw new AppError(ErrorCode.INTERNAL_ERROR, '后端账号配置缺失')
  }

  return { account, profile }
}

function toBackendMeResponse({ account, profile }: BackendTarget): BackendMeResponse {
  return {
    id: account.id,
    username: account.username,
    role: Role.Backend,
    backend_id: profile.backendId,
    notify_url: profile.notifyUrl,
    jwt_key_mask: profile.jwtKeyMask,
    push_key_mask: profile.pushKeyMask,
    jwt_key_updated_at: profile.jwtKeyUpdatedAt,
    push_key_updated_at: profile.pushKeyUpdatedAt,
    status: account.status,
  }
}

/** 后端账号查看自己的信息（设计文档 4.4）。 */
export async function getBackendMe(
  actor: AuthUser,
  options: BackendServiceOptions = {},
): Promise<BackendMeResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const target = await findOwnBackend(em, actor)
  return toBackendMeResponse(target)
}

/** 后端账号自助轮换 JWT 密钥（设计文档 4.4）。明文只出现在一次性响应中。 */
export async function rotateOwnJwtKey(
  actor: AuthUser,
  context: BackendRequestContext = {},
  options: BackendServiceOptions = {},
): Promise<RotateJwtKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findOwnBackend(em, actor)

  const newKey = generateJwtKey()
  profile.jwtKeyEnc = await encryptSecret(newKey)
  profile.jwtKeyMask = maskJwtKey(newKey)
  profile.jwtKeyUpdatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.RotateJwtKey,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { self: true },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { jwt_key: newKey }
}

/** 后端账号自助轮换推送密钥（设计文档 4.4）。明文只出现在一次性响应中。 */
export async function rotateOwnPushKey(
  actor: AuthUser,
  context: BackendRequestContext = {},
  options: BackendServiceOptions = {},
): Promise<RotatePushKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findOwnBackend(em, actor)

  const newKey = generatePushKey()
  profile.pushKeyEnc = await encryptSecret(newKey)
  profile.pushKeyMask = maskPushKey(newKey)
  profile.pushKeyUpdatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.RotatePushKey,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { self: true },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { push_key: newKey }
}
