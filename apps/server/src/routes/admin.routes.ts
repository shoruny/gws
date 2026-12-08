import {
  AccountStatus,
  ErrorCode,
  Role,
  isAccountStatus,
  isRole,
  type AdminAccountListQuery,
} from '@gws/shared'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { auth } from '../middleware/auth'
import { requireRole } from '../middleware/rbac'
import type { AppEnv } from '../middleware/request-logger'
import {
  createBackendAccount,
  createServiceAccount,
  listAccounts,
  resetAccountPassword,
  rotateBackendJwtKey,
  rotateBackendPushKey,
  updateBackendAccount,
  updateServiceAccount,
} from '../services/admin.service'
import { AppError } from '../utils/app-error'
import { ok } from '../utils/response'
import { clientIp, parseBody } from './helpers'

const createBackendSchema = z.object({
  username: z.string().min(1, '用户名不能为空'),
  notify_url: z.string().min(1, 'notify_url 不能为空'),
})

const createServiceSchema = z.object({
  username: z.string().min(1, '用户名不能为空'),
})

const updateBackendSchema = z
  .object({
    notify_url: z.string().min(1, 'notify_url 不能为空').optional(),
    status: z.enum([AccountStatus.Active, AccountStatus.Disabled]).optional(),
  })
  .refine((value) => value.notify_url !== undefined || value.status !== undefined, {
    message: '至少提供一个要修改的字段',
  })

const updateServiceSchema = z
  .object({
    status: z.enum([AccountStatus.Active, AccountStatus.Disabled]).optional(),
  })
  .refine((value) => value.status !== undefined, {
    message: '必须提供 status',
  })

/**
 * 解析分页参数：非法值回落默认值（`page=1`、`page_size=20`），
 * `page_size` 上限 100，避免一次拉取过多账号。
 */
function parsePagination(c: Context<AppEnv>): { page: number; page_size: number } {
  const toPositiveInt = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw.trim() === '') return fallback
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 1) return fallback
    return value
  }

  const page = toPositiveInt(c.req.query('page'), 1)
  const pageSize = Math.min(toPositiveInt(c.req.query('page_size'), 20), 100)
  return { page, page_size: pageSize }
}

function parseListQuery(c: Context<AppEnv>): AdminAccountListQuery {
  const { page, page_size } = parsePagination(c)

  const rawRole = c.req.query('role')
  if (rawRole !== undefined && rawRole !== '' && !isRole(rawRole)) {
    throw new AppError(ErrorCode.BAD_REQUEST, 'role 参数非法')
  }

  const rawStatus = c.req.query('status')
  if (rawStatus !== undefined && rawStatus !== '' && !isAccountStatus(rawStatus)) {
    throw new AppError(ErrorCode.BAD_REQUEST, 'status 参数非法')
  }

  const keyword = c.req.query('keyword')?.trim()

  return {
    page,
    page_size,
    ...(isRole(rawRole) ? { role: rawRole } : {}),
    ...(isAccountStatus(rawStatus) ? { status: rawStatus } : {}),
    ...(keyword ? { keyword } : {}),
  }
}

function parseAccountId(c: Context<AppEnv>): number {
  const raw = c.req.param('id')
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError(ErrorCode.BAD_REQUEST, '账号 ID 非法')
  }
  return value
}

export const adminRoutes = new Hono<AppEnv>()

adminRoutes.use('*', auth(), requireRole(Role.Admin))

adminRoutes.post('/backends', async (c) => {
  const input = await parseBody(c, createBackendSchema)
  const result = await createBackendAccount(c.get('user'), input, { ip: clientIp(c) })
  return c.json(ok(result))
})

adminRoutes.post('/services', async (c) => {
  const input = await parseBody(c, createServiceSchema)
  const result = await createServiceAccount(c.get('user'), input, { ip: clientIp(c) })
  return c.json(ok(result))
})

adminRoutes.get('/accounts', async (c) => {
  const result = await listAccounts(parseListQuery(c))
  return c.json(ok(result))
})

adminRoutes.patch('/backends/:id', async (c) => {
  const input = await parseBody(c, updateBackendSchema)
  const result = await updateBackendAccount(c.get('user'), parseAccountId(c), input, {
    ip: clientIp(c),
  })
  return c.json(ok(result))
})

adminRoutes.patch('/services/:id', async (c) => {
  const input = await parseBody(c, updateServiceSchema)
  const result = await updateServiceAccount(c.get('user'), parseAccountId(c), input, {
    ip: clientIp(c),
  })
  return c.json(ok(result))
})

adminRoutes.post('/accounts/:id/reset-password', async (c) => {
  const result = await resetAccountPassword(c.get('user'), parseAccountId(c), {
    ip: clientIp(c),
  })
  return c.json(ok(result))
})

adminRoutes.post('/backends/:id/rotate-jwt-key', async (c) => {
  const result = await rotateBackendJwtKey(c.get('user'), parseAccountId(c), {
    ip: clientIp(c),
  })
  return c.json(ok(result))
})

adminRoutes.post('/backends/:id/rotate-push-key', async (c) => {
  const result = await rotateBackendPushKey(c.get('user'), parseAccountId(c), {
    ip: clientIp(c),
  })
  return c.json(ok(result))
})
