import { Role } from '@gws/shared'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { auth } from '../middleware/auth'
import { requireRole } from '../middleware/rbac'
import type { AppEnv } from '../middleware/request-logger'
import {
  getBackendMe,
  revealOwnJwtKey,
  revealOwnPushKey,
  rotateOwnJwtKey,
  rotateOwnPushKey,
  updateOwnNotifyUrl,
} from '../services/backend.service'
import { ok } from '../utils/response'
import { clientIp, parseBody } from './helpers'

/**
 * 后端账号自助接口（设计文档 4.4）。
 *
 * 只允许 `role=backend`；所有操作强制使用鉴权上下文中的 `ctx.user.id`，
 * 不接受请求体或查询参数中的账号 id。
 */
export const backendRoutes = new Hono<AppEnv>()

backendRoutes.use('*', auth(), requireRole(Role.Backend))

const updateOwnNotifyUrlSchema = z.object({
  notify_url: z.string().min(1, 'notify_url 不能为空'),
})

async function handleUpdateOwnNotifyUrl(c: Context<AppEnv>) {
  const input = await parseBody(c, updateOwnNotifyUrlSchema)
  const result = await updateOwnNotifyUrl(c.get('user'), input, { ip: clientIp(c) })
  return c.json(ok(result))
}

backendRoutes.get('/me', async (c) => {
  const result = await getBackendMe(c.get('user'))
  return c.json(ok(result))
})

/** 后端账号修改自己的通知 URL；`PATCH /me` 为同一操作的别名（与管理员 `PATCH` 风格对齐）。 */
backendRoutes.patch('/me/notify-url', handleUpdateOwnNotifyUrl)
backendRoutes.patch('/me', handleUpdateOwnNotifyUrl)

backendRoutes.post('/me/rotate-jwt-key', async (c) => {
  const result = await rotateOwnJwtKey(c.get('user'), { ip: clientIp(c) })
  return c.json(ok(result))
})

backendRoutes.post('/me/rotate-push-key', async (c) => {
  const result = await rotateOwnPushKey(c.get('user'), { ip: clientIp(c) })
  return c.json(ok(result))
})

backendRoutes.post('/me/reveal-jwt-key', async (c) => {
  const result = await revealOwnJwtKey(c.get('user'), { ip: clientIp(c) })
  c.header('Cache-Control', 'no-store')
  return c.json(ok(result))
})

backendRoutes.post('/me/reveal-push-key', async (c) => {
  const result = await revealOwnPushKey(c.get('user'), { ip: clientIp(c) })
  c.header('Cache-Control', 'no-store')
  return c.json(ok(result))
})
