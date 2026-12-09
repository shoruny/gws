import { Account, BackendProfile, initORM, type GwsOrm } from '@gws/db'
import {
  AuditAction,
  ErrorCode,
  Role,
  type BackendMeResponse,
  type RevealJwtKeyResponse,
  type RevealPushKeyResponse,
  type RotateJwtKeyResponse,
  type RotatePushKeyResponse,
  type UpdateOwnNotifyUrlRequest,
  type UpdateOwnNotifyUrlResponse,
} from '@gws/shared'
import type { AuthUser } from '../types/hono'
import { AppError } from '../utils/app-error'
import { decryptSecret, encryptSecret } from '../utils/crypto'
import { generateJwtKey, generatePushKey } from '../utils/keys'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { NotifyUrlError, validateNotifyUrl } from '../utils/url'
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

/** 把 `NotifyUrlError` 归一为 `40001`（与管理员修改 `notify_url` 的口径一致）。 */
async function validateUrl(raw: string): Promise<string> {
  try {
    return await validateNotifyUrl(raw)
  } catch (error) {
    if (error instanceof NotifyUrlError) {
      throw new AppError(ErrorCode.BAD_REQUEST, error.message)
    }
    throw error
  }
}

/**
 * 后端账号修改自己的 `notify_url`。
 *
 * - 目标账号强制使用鉴权上下文中的 `actor.id`，不接受任何外部传入的账号 id，
 *   因此无法修改他人（包括通过请求体/查询参数伪造目标）的通知 URL；
 * - 校验复用管理员侧同一套 `validateNotifyUrl`（https、拒绝内网/环回/元数据地址、
 *   DNS 解析校验等），非法 URL 返回 `40001` 且不落库、不写审计；
 * - 与旧值相同视为无实际变更：直接返回当前配置，不刷新更新时间、不写审计；
 * - 实际变更写 `UPDATE_NOTIFY_URL` 审计（`actor` 为本人），明细仅记
 *   `{ old_url, new_url }`，与管理员修改同一约定。
 */
export async function updateOwnNotifyUrl(
  actor: AuthUser,
  input: UpdateOwnNotifyUrlRequest,
  context: BackendRequestContext = {},
  options: BackendServiceOptions = {},
): Promise<UpdateOwnNotifyUrlResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findOwnBackend(em, actor)

  const notifyUrl = await validateUrl(input.notify_url)
  const oldNotifyUrl = profile.notifyUrl
  if (notifyUrl === oldNotifyUrl) {
    return toBackendMeResponse({ account, profile })
  }

  profile.notifyUrl = notifyUrl
  account.updatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.UpdateNotifyUrl,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { old_url: oldNotifyUrl, new_url: notifyUrl },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return toBackendMeResponse({ account, profile })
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

/**
 * 解密本人当前密钥明文。
 *
 * 解密失败只记录不含密文/明文的结构化错误，并统一返回 50001，
 * 不向客户端暴露底层原因；审计 `detail` 同样不写入明文。
 */
async function decryptOwnKey(payload: string, accountId: number): Promise<string> {
  try {
    return await decryptSecret(payload)
  } catch {
    console.error(
      JSON.stringify({
        level: 'error',
        handler: 'backend.service',
        message: '后端账号密钥解密失败',
        accountId,
      }),
    )
    throw new AppError(ErrorCode.INTERNAL_ERROR, '密钥解密失败')
  }
}

/** 后端账号查看自己当前的 JWT 密钥明文（每次查看都写审计）。 */
export async function revealOwnJwtKey(
  actor: AuthUser,
  context: BackendRequestContext = {},
  options: BackendServiceOptions = {},
): Promise<RevealJwtKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findOwnBackend(em, actor)

  const jwtKey = await decryptOwnKey(profile.jwtKeyEnc, account.id)

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.ViewJwtKey,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { self: true },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { jwt_key: jwtKey }
}

/** 后端账号查看自己当前的推送密钥明文（每次查看都写审计）。 */
export async function revealOwnPushKey(
  actor: AuthUser,
  context: BackendRequestContext = {},
  options: BackendServiceOptions = {},
): Promise<RevealPushKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findOwnBackend(em, actor)

  const pushKey = await decryptOwnKey(profile.pushKeyEnc, account.id)

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.ViewPushKey,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { self: true },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { push_key: pushKey }
}
