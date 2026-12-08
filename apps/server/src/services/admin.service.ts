import { Account, BackendProfile, initORM, type GwsOrm } from '@gws/db'
import {
  AccountStatus,
  AuditAction,
  ErrorCode,
  Role,
  type CreateBackendRequest,
  type CreateBackendResponse,
  type CreateServiceRequest,
  type CreateServiceResponse,
} from '@gws/shared'
import type {
  AdminAccountItem,
  AdminAccountListQuery,
  AdminAccountListResponse,
  ResetPasswordResponse,
  RotateJwtKeyResponse,
  RotatePushKeyResponse,
  UpdateBackendRequest,
  UpdateServiceRequest,
} from '@gws/shared'
import type { AuthUser } from '../types/hono'
import { AppError } from '../utils/app-error'
import { encryptSecret } from '../utils/crypto'
import { generateBackendId, generateJwtKey, generatePushKey } from '../utils/keys'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { generatePassword, hashPassword } from '../utils/password'
import { NotifyUrlError, validateNotifyUrl } from '../utils/url'
import { record } from './audit.service'

/** 服务层依赖注入项（测试用）；不传时使用 `initORM()`。 */
export interface AdminServiceOptions {
  orm?: GwsOrm | null
}

export interface AdminRequestContext {
  ip?: string | null
}

async function requireOrm(options: AdminServiceOptions): Promise<GwsOrm> {
  const orm = options.orm ?? (await initORM())
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }
  return orm
}

/** 识别 PostgreSQL 唯一约束冲突（含 MikroORM 包装后的异常）。 */
function isUniqueViolation(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 3) return false

  if (error.name === 'UniqueConstraintViolationException') return true
  if ((error as { code?: unknown }).code === '23505') return true
  if (/duplicate key value violates unique constraint/i.test(error.message)) return true

  const cause = (error as { cause?: unknown }).cause
  return cause ? isUniqueViolation(cause, depth + 1) : false
}

/** 把 `NotifyUrlError` 归一为 `40001`；`validateNotifyUrl` 为异步（S29.1 DNS 校验）。 */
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
 * 管理员创建后端账号（设计文档 4.3-1）。
 *
 * - `Account` 与 `BackendProfile` 在同一事务内创建
 * - 明文密码 / `jwt_key` / `push_key` 只存在于本函数内存与一次性响应
 * - 审计在事务提交后写入；审计失败不影响创建结果
 */
export async function createBackendAccount(
  actor: AuthUser,
  input: CreateBackendRequest,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<CreateBackendResponse> {
  const orm = await requireOrm(options)
  const notifyUrl = await validateUrl(input.notify_url)

  const initialPassword = generatePassword()
  const passwordHash = await hashPassword(initialPassword)
  const jwtKey = generateJwtKey()
  const pushKey = generatePushKey()
  const jwtKeyEnc = await encryptSecret(jwtKey)
  const pushKeyEnc = await encryptSecret(pushKey)

  const em = orm.em.fork()

  let created: CreateBackendResponse
  try {
    created = await em.transactional(async (tx) => {
      const existing = await tx.findOne(Account, { username: input.username })
      if (existing) {
        throw new AppError(ErrorCode.CONFLICT, '用户名已存在')
      }

      const account = new Account()
      account.username = input.username
      account.passwordHash = passwordHash
      account.role = Role.Backend
      account.status = AccountStatus.Active
      account.mustChangePassword = true
      account.createdBy = tx.getReference(Account, actor.id)

      const profile = new BackendProfile()
      profile.account = account
      profile.backendId = generateBackendId()
      profile.jwtKeyEnc = jwtKeyEnc
      profile.jwtKeyMask = maskJwtKey(jwtKey)
      profile.pushKeyEnc = pushKeyEnc
      profile.pushKeyMask = maskPushKey(pushKey)
      profile.notifyUrl = notifyUrl

      tx.persist([account, profile])
      await tx.flush()

      return {
        id: account.id,
        username: account.username,
        backend_id: profile.backendId,
        notify_url: profile.notifyUrl,
        initial_password: initialPassword,
        jwt_key: jwtKey,
        push_key: pushKey,
      }
    })
  } catch (error) {
    if (error instanceof AppError) throw error
    if (isUniqueViolation(error)) {
      throw new AppError(ErrorCode.CONFLICT, '用户名已存在')
    }
    throw error
  }

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.CreateBackend,
      targetAccountId: created.id,
      targetUsername: created.username,
      detail: {
        backend_id: created.backend_id,
        notify_url: created.notify_url,
      },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return created
}

/**
 * 管理员创建服务账号（设计文档 4.3-2）。
 * 明文初始密码只出现在一次性响应中，审计不记录任何密码内容。
 */
export async function createServiceAccount(
  actor: AuthUser,
  input: CreateServiceRequest,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<CreateServiceResponse> {
  const orm = await requireOrm(options)

  const initialPassword = generatePassword()
  const passwordHash = await hashPassword(initialPassword)

  const em = orm.em.fork()

  let created: CreateServiceResponse
  try {
    created = await em.transactional(async (tx) => {
      const existing = await tx.findOne(Account, { username: input.username })
      if (existing) {
        throw new AppError(ErrorCode.CONFLICT, '用户名已存在')
      }

      const account = new Account()
      account.username = input.username
      account.passwordHash = passwordHash
      account.role = Role.Service
      account.status = AccountStatus.Active
      account.mustChangePassword = true
      account.createdBy = tx.getReference(Account, actor.id)

      tx.persist(account)
      await tx.flush()

      return {
        id: account.id,
        username: account.username,
        initial_password: initialPassword,
      }
    })
  } catch (error) {
    if (error instanceof AppError) throw error
    if (isUniqueViolation(error)) {
      throw new AppError(ErrorCode.CONFLICT, '用户名已存在')
    }
    throw error
  }

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.CreateService,
      targetAccountId: created.id,
      targetUsername: created.username,
      detail: null,
      ip: context.ip ?? null,
    },
    { orm },
  )

  return created
}

function toAdminAccountItem(
  account: Account,
  profile?: BackendProfile,
): AdminAccountItem {
  const item: AdminAccountItem = {
    id: account.id,
    username: account.username,
    role: account.role,
    status: account.status,
    created_at: account.createdAt,
    updated_at: account.updatedAt,
  }

  if (profile) {
    item.backend_id = profile.backendId
    item.notify_url = profile.notifyUrl
    item.jwt_key_mask = profile.jwtKeyMask
    item.push_key_mask = profile.pushKeyMask
    item.jwt_key_updated_at = profile.jwtKeyUpdatedAt
    item.push_key_updated_at = profile.pushKeyUpdatedAt
  }

  return item
}

/**
 * 管理员分页查询账号（设计文档 4.3-3）。
 *
 * 只映射 DTO 白名单字段：`jwt_key_enc` / `push_key_enc` / `password_hash`
 * 永远不会进入响应；密钥只暴露掩码。
 */
export async function listAccounts(
  query: AdminAccountListQuery,
  options: AdminServiceOptions = {},
): Promise<AdminAccountListResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()

  const page = Number.isInteger(query.page) && (query.page as number) > 0 ? query.page! : 1
  const requestedSize =
    Number.isInteger(query.page_size) && (query.page_size as number) > 0
      ? query.page_size!
      : 20
  const pageSize = Math.min(requestedSize, 100)
  const keyword = query.keyword?.trim()

  const conditions: Record<string, unknown> = {}
  if (query.role) conditions.role = query.role
  if (query.status) conditions.status = query.status

  if (keyword) {
    const matchingProfiles = await em.find(BackendProfile, {
      backendId: { $ilike: `%${keyword}%` },
    })
    const backendAccountIds = matchingProfiles.map((profile) => profile.account.id)

    const keywordConditions: Record<string, unknown>[] = [
      { username: { $ilike: `%${keyword}%` } },
    ]
    if (backendAccountIds.length > 0) {
      keywordConditions.push({ id: { $in: backendAccountIds } })
    }
    conditions.$or = keywordConditions
  }

  const [accounts, total] = await em.findAndCount(Account, conditions, {
    limit: pageSize,
    offset: (page - 1) * pageSize,
    orderBy: { createdAt: 'DESC', id: 'DESC' },
  })

  const backendIds = accounts
    .filter((account) => account.role === Role.Backend)
    .map((account) => account.id)

  const profiles =
    backendIds.length > 0
      ? await em.find(BackendProfile, { account: { $in: backendIds } })
      : []
  const profileByAccountId = new Map(
    profiles.map((profile) => [profile.account.id, profile]),
  )

  return {
    total,
    items: accounts.map((account) =>
      toAdminAccountItem(account, profileByAccountId.get(account.id)),
    ),
  }
}

/**
 * 管理员修改后端账号 `notify_url` / `status`（设计文档 4.3-3）。
 * 每次实际修改分别写 `UPDATE_NOTIFY_URL` / `UPDATE_STATUS` 审计。
 */
export async function updateBackendAccount(
  actor: AuthUser,
  accountId: number,
  input: UpdateBackendRequest,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<AdminAccountItem> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()

  const account = await em.findOne(Account, { id: accountId })
  if (!account || account.role !== Role.Backend) {
    throw new AppError(ErrorCode.NOT_FOUND, '后端账号不存在')
  }

  const profile = await em.findOne(BackendProfile, { account: account.id })
  if (!profile) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '后端账号配置缺失')
  }

  if (input.notify_url === undefined && input.status === undefined) {
    throw new AppError(ErrorCode.BAD_REQUEST, '没有需要修改的字段')
  }

  const oldNotifyUrl = profile.notifyUrl
  const oldStatus = account.status
  let notifyUrlChanged = false
  let statusChanged = false

  if (input.notify_url !== undefined) {
    profile.notifyUrl = await validateUrl(input.notify_url)
    notifyUrlChanged = true
  }
  if (input.status !== undefined) {
    account.status = input.status
    statusChanged = true
  }

  if (notifyUrlChanged || statusChanged) {
    account.updatedAt = Date.now()
    await em.flush()
  }

  if (notifyUrlChanged) {
    await record(
      {
        actor: { id: actor.id, username: actor.username, role: actor.role },
        action: AuditAction.UpdateNotifyUrl,
        targetAccountId: account.id,
        targetUsername: account.username,
        detail: { old_url: oldNotifyUrl, new_url: profile.notifyUrl },
        ip: context.ip ?? null,
      },
      { orm },
    )
  }

  if (statusChanged) {
    await record(
      {
        actor: { id: actor.id, username: actor.username, role: actor.role },
        action: AuditAction.UpdateStatus,
        targetAccountId: account.id,
        targetUsername: account.username,
        detail: { old_status: oldStatus, new_status: account.status },
        ip: context.ip ?? null,
      },
      { orm },
    )
  }

  return toAdminAccountItem(account, profile)
}

/** 管理员修改服务账号状态（设计文档 4.3-3）。 */
export async function updateServiceAccount(
  actor: AuthUser,
  accountId: number,
  input: UpdateServiceRequest,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<AdminAccountItem> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()

  const account = await em.findOne(Account, { id: accountId })
  if (!account || account.role !== Role.Service) {
    throw new AppError(ErrorCode.NOT_FOUND, '服务账号不存在')
  }

  if (input.status === undefined) {
    throw new AppError(ErrorCode.BAD_REQUEST, '没有需要修改的字段')
  }

  const oldStatus = account.status
  account.status = input.status
  account.updatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.UpdateStatus,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: { old_status: oldStatus, new_status: account.status },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return toAdminAccountItem(account)
}

/**
 * 管理员重置任意账号密码（设计文档 4.3-3）。
 * 新密码明文只出现在一次性响应中；账号被要求下次登录后改密。
 */
export async function resetAccountPassword(
  actor: AuthUser,
  accountId: number,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<ResetPasswordResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()

  const account = await em.findOne(Account, { id: accountId })
  if (!account) {
    throw new AppError(ErrorCode.NOT_FOUND, '账号不存在')
  }

  const initialPassword = generatePassword()
  account.passwordHash = await hashPassword(initialPassword)
  account.mustChangePassword = true
  account.updatedAt = Date.now()
  await em.flush()

  await record(
    {
      actor: { id: actor.id, username: actor.username, role: actor.role },
      action: AuditAction.ResetPassword,
      targetAccountId: account.id,
      targetUsername: account.username,
      detail: null,
      ip: context.ip ?? null,
    },
    { orm },
  )

  return {
    id: account.id,
    username: account.username,
    initial_password: initialPassword,
  }
}

interface RotateTarget {
  account: Account
  profile: BackendProfile
}

async function findBackendRotationTarget(
  em: ReturnType<GwsOrm['em']['fork']>,
  accountId: number,
): Promise<RotateTarget> {
  const account = await em.findOne(Account, { id: accountId })
  if (!account || account.role !== Role.Backend) {
    throw new AppError(ErrorCode.NOT_FOUND, '后端账号不存在')
  }

  const profile = await em.findOne(BackendProfile, { account: account.id })
  if (!profile) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '后端账号配置缺失')
  }

  return { account, profile }
}

/** 管理员代后端账号轮换 JWT 密钥（D12）。 */
export async function rotateBackendJwtKey(
  actor: AuthUser,
  accountId: number,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<RotateJwtKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findBackendRotationTarget(em, accountId)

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
      detail: { target_account_id: account.id, operator: 'admin' },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { jwt_key: newKey }
}

/** 管理员代后端账号轮换推送密钥（D12）。 */
export async function rotateBackendPushKey(
  actor: AuthUser,
  accountId: number,
  context: AdminRequestContext = {},
  options: AdminServiceOptions = {},
): Promise<RotatePushKeyResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()
  const { account, profile } = await findBackendRotationTarget(em, accountId)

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
      detail: { target_account_id: account.id, operator: 'admin' },
      ip: context.ip ?? null,
    },
    { orm },
  )

  return { push_key: newKey }
}
