import { Account, AuditLog, initORM, type GwsOrm } from '@gws/db'
import {
  ErrorCode,
  Role,
  type AuditAction,
  type AuditDetail,
  type AuditLogItem,
  type AuditLogListQuery,
  type AuditLogListResponse,
  type AuthUser,
} from '@gws/shared'
import { AppError } from '../utils/app-error'
import { sanitizeDetail } from './audit-sanitize'

/** 操作人身份；由鉴权中间件注入的 `ctx.user` 直接可用。 */
export interface AuditActor {
  id: number
  username: string
  role: Role
}

export interface AuditRecordInput {
  actor: AuditActor
  action: AuditAction
  targetAccountId?: number | null
  targetUsername?: string | null
  detail?: Record<string, unknown> | null
  ip?: string | null
}

export interface AuditRecordOptions {
  /** 覆盖 ORM（测试注入用）；默认使用 `initORM()`。 */
  orm?: GwsOrm | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/**
 * 写入一条审计日志。
 *
 * - 自动冗余 `actor_username` / `actor_role`，之后展示不依赖账号表。
 * - `detail` 经 `sanitizeDetail` 递归脱敏后才落库。
 * - 审计失败不抛出，避免吞掉业务成功；错误写入结构化日志。
 *
 * @returns 成功时返回已持久化的 `AuditLog`，失败返回 `null`。
 */
export async function record(
  input: AuditRecordInput,
  options: AuditRecordOptions = {},
): Promise<AuditLog | null> {
  try {
    const orm = options.orm ?? (await initORM())
    if (!orm) {
      throw new Error('数据库连接不可用')
    }

    const em = orm.em.fork()
    const log = new AuditLog()
    log.actor = em.getReference(Account, input.actor.id)
    log.actorUsername = input.actor.username
    log.actorRole = input.actor.role
    log.action = input.action
    if (input.targetAccountId != null) {
      log.targetAccount = em.getReference(Account, input.targetAccountId)
    }
    log.targetUsername = input.targetUsername ?? undefined
    log.detail = sanitizeDetail(input.detail) ?? undefined
    log.ip = input.ip ?? undefined

    await em.persistAndFlush(log)
    return log
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        handler: 'audit.record',
        message: '审计日志写入失败',
        action: input.action,
        actorId: input.actor.id,
        error: errorMessage(error),
      }),
    )
    return null
  }
}

/** 审计日志查询的依赖注入项（测试用）；不传时使用 `initORM()`。 */
export interface AuditQueryOptions {
  orm?: GwsOrm | null
}

/**
 * 查询审计日志（设计文档 4.6）。
 *
 * 数据范围由服务层强制拼接，不能依赖前端隐藏：
 * - `admin`：全部，支持时间与账号过滤（账号同时匹配 actor / target）。
 * - `service`：全部，仅支持时间过滤。
 * - `backend`：仅 `actor_id = me OR target_account_id = me`，仅支持时间过滤。
 *
 * 非 `admin` 传入 `account_id` 时返回 `40001`（D11）。
 */
export async function listAuditLogs(
  query: AuditLogListQuery,
  user: AuthUser,
  options: AuditQueryOptions = {},
): Promise<AuditLogListResponse> {
  const orm = options.orm ?? (await initORM())
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }

  if (query.account_id !== undefined && user.role !== Role.Admin) {
    throw new AppError(ErrorCode.BAD_REQUEST, '只有管理员可以使用账号过滤')
  }

  const startTime = query.start_time
  const endTime = query.end_time
  if (startTime !== undefined && endTime !== undefined && startTime > endTime) {
    throw new AppError(ErrorCode.BAD_REQUEST, 'start_time 不能大于 end_time')
  }

  const page = Number.isInteger(query.page) && (query.page as number) > 0 ? query.page! : 1
  const requestedSize =
    Number.isInteger(query.page_size) && (query.page_size as number) > 0
      ? query.page_size!
      : 20
  const pageSize = Math.min(requestedSize, 100)

  const filters: Record<string, unknown>[] = []

  if (startTime !== undefined || endTime !== undefined) {
    const range: Record<string, number> = {}
    if (startTime !== undefined) range.$gte = startTime
    if (endTime !== undefined) range.$lte = endTime
    filters.push({ createdAt: range })
  }

  if (query.account_id !== undefined) {
    filters.push({
      $or: [{ actor: query.account_id }, { targetAccount: query.account_id }],
    })
  }

  if (user.role === Role.Backend) {
    filters.push({
      $or: [{ actor: user.id }, { targetAccount: user.id }],
    })
  }

  const conditions: Record<string, unknown> =
    filters.length === 0 ? {} : filters.length === 1 ? filters[0]! : { $and: filters }

  const em = orm.em.fork()
  const [logs, total] = await em.findAndCount(AuditLog, conditions, {
    fields: [
      'id',
      'action',
      'actor.id',
      'actorUsername',
      'actorRole',
      'targetAccount.id',
      'targetUsername',
      'detail',
      'ip',
      'createdAt',
    ],
    limit: pageSize,
    offset: (page - 1) * pageSize,
    orderBy: { createdAt: 'DESC', id: 'DESC' },
  })

  return {
    total,
    items: logs.map(toAuditLogItem),
  }
}

/** DTO 白名单映射，只输出 `AuditLogItem` 定义的字段。 */
function toAuditLogItem(log: {
  id: number
  action: string
  actor: { id: number }
  actorUsername: string
  actorRole: Role
  targetAccount?: { id: number } | null
  targetUsername?: string | null
  detail?: Record<string, unknown> | null
  ip?: string | null
  createdAt: number
}): AuditLogItem {
  return {
    id: log.id,
    action: log.action as AuditLogItem['action'],
    actor_id: log.actor.id,
    actor_username: log.actorUsername,
    actor_role: log.actorRole,
    target_account_id: log.targetAccount?.id ?? null,
    target_username: log.targetUsername ?? null,
    detail: (log.detail ?? null) as AuditDetail,
    ip: log.ip ?? null,
    created_at: log.createdAt,
  }
}
