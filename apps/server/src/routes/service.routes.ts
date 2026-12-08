import { Role, type ServiceBackendListQuery } from '@gws/shared'
import { Hono, type Context } from 'hono'
import { auth } from '../middleware/auth'
import { requireRole } from '../middleware/rbac'
import type { AppEnv } from '../middleware/request-logger'
import { listServiceBackends } from '../services/service.service'
import { ok } from '../utils/response'

/**
 * 服务账号接口（设计文档 4.5）。
 *
 * 允许 `service` 与 `admin` 访问（设计文档权限矩阵）。
 */
export const serviceRoutes = new Hono<AppEnv>()

serviceRoutes.use('*', auth(), requireRole(Role.Service, Role.Admin))

/** 解析分页参数：非法值回落默认值，`page_size` 上限 100（与管理员列表一致）。 */
function parseListQuery(c: Context<AppEnv>): ServiceBackendListQuery {
  const toPositiveInt = (raw: string | undefined, fallback: number): number => {
    if (raw === undefined || raw.trim() === '') return fallback
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 1) return fallback
    return value
  }

  const keyword = c.req.query('keyword')?.trim()

  return {
    page: toPositiveInt(c.req.query('page'), 1),
    page_size: Math.min(toPositiveInt(c.req.query('page_size'), 20), 100),
    ...(keyword ? { keyword } : {}),
  }
}

serviceRoutes.get('/backends', async (c) => {
  const result = await listServiceBackends(parseListQuery(c))
  return c.json(ok(result))
})
