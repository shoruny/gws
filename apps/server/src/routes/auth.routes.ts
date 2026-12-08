import { ErrorCode } from '@gws/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import { auth } from '../middleware/auth'
import type { AppEnv } from '../middleware/request-logger'
import { changePassword, getMe, login } from '../services/auth.service'
import { ok } from '../utils/response'
import { clientIp, parseBody } from './helpers'

const loginSchema = z.object({
  username: z.string().min(1, '用户名不能为空'),
  password: z.string().min(1, '密码不能为空'),
})

const changePasswordSchema = z.object({
  old_password: z.string().min(1, '原密码不能为空'),
  new_password: z.string().min(12, '新密码至少 12 位'),
})

export const authRoutes = new Hono<AppEnv>()

authRoutes.post('/login', async (c) => {
  const input = await parseBody(c, loginSchema)
  const result = await login(input)
  return c.json(ok(result))
})

authRoutes.get('/me', auth(), async (c) => {
  const result = await getMe(c.get('user'))
  return c.json(ok(result))
})

authRoutes.post('/change-password', auth(), async (c) => {
  const input = await parseBody(c, changePasswordSchema)
  await changePassword(c.get('user'), input, { ip: clientIp(c) })
  return c.json(ok({ changed: true }))
})
