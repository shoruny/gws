import { Role } from '@gws/shared'
import { Hono } from 'hono'
import { auth } from '../middleware/auth'
import { requireRole } from '../middleware/rbac'
import type { AppEnv } from '../middleware/request-logger'
import {
  getBackendMe,
  rotateOwnJwtKey,
  rotateOwnPushKey,
} from '../services/backend.service'
import { ok } from '../utils/response'
import { clientIp } from './helpers'

/**
 * 后端账号自助接口（设计文档 4.4）。
 *
 * 只允许 `role=backend`；所有操作强制使用鉴权上下文中的 `ctx.user.id`，
 * 不接受请求体或查询参数中的账号 id。
 */
export const backendRoutes = new Hono<AppEnv>()

backendRoutes.use('*', auth(), requireRole(Role.Backend))

backendRoutes.get('/me', async (c) => {
  const result = await getBackendMe(c.get('user'))
  return c.json(ok(result))
})

backendRoutes.post('/me/rotate-jwt-key', async (c) => {
  const result = await rotateOwnJwtKey(c.get('user'), { ip: clientIp(c) })
  return c.json(ok(result))
})

backendRoutes.post('/me/rotate-push-key', async (c) => {
  const result = await rotateOwnPushKey(c.get('user'), { ip: clientIp(c) })
  return c.json(ok(result))
})
