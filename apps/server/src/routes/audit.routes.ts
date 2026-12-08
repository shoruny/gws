import { ErrorCode, type AuditLogListQuery } from '@gws/shared'
import { Hono, type Context } from 'hono'
import { auth } from '../middleware/auth'
import type { AppEnv } from '../middleware/request-logger'
import { listAuditLogs } from '../services/audit.service'
import { AppError } from '../utils/app-error'
import { ok } from '../utils/response'

/**
 * 审计日志接口（设计文档 4.6）。
 *
 * 所有角色均可访问，但数据范围由服务层按角色强制隔离。
 */
export const auditRoutes = new Hono<AppEnv>()

auditRoutes.use('*', auth())

/** 解析非负整数查询参数；非法值返回 `40001`。 */
function parseNonNegativeInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError(ErrorCode.BAD_REQUEST, `${name} 必须是非负整数`)
  }
  return value
}

/** 解析正整数查询参数；非法值返回 `40001`。 */
function parsePositiveInt(raw: string | undefined, name: string): number | undefined {
  const value = parseNonNegativeInt(raw, name)
  if (value !== undefined && value < 1) {
    throw new AppError(ErrorCode.BAD_REQUEST, `${name} 必须是正整数`)
  }
  return value
}

/** 解析分页参数：非法值回落默认值，`page_size` 上限 100（与管理员列表一致）。 */
function parsePagination(c: Context<AppEnv>): { page: number; page_size: number } {
  const toPositiveInt = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw.trim() === '') return fallback
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 1) return fallback
    return value
  }

  return {
    page: toPositiveInt(c.req.query('page'), 1),
    page_size: Math.min(toPositiveInt(c.req.query('page_size'), 20), 100),
  }
}

function parseListQuery(c: Context<AppEnv>): AuditLogListQuery {
  const startTime = parseNonNegativeInt(c.req.query('start_time'), 'start_time')
  const endTime = parseNonNegativeInt(c.req.query('end_time'), 'end_time')

  if (startTime !== undefined && endTime !== undefined && startTime > endTime) {
    throw new AppError(ErrorCode.BAD_REQUEST, 'start_time 不能大于 end_time')
  }

  const accountId = parsePositiveInt(c.req.query('account_id'), 'account_id')

  return {
    ...parsePagination(c),
    ...(startTime === undefined ? {} : { start_time: startTime }),
    ...(endTime === undefined ? {} : { end_time: endTime }),
    ...(accountId === undefined ? {} : { account_id: accountId }),
  }
}

auditRoutes.get('/', async (c) => {
  const user = c.get('user')
  const result = await listAuditLogs(parseListQuery(c), user)
  return c.json(ok(result))
})
