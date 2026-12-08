import { checkDatabase } from '@gws/db'
import { ErrorCode, ErrorMessage } from '@gws/shared'
import { Hono } from 'hono'
import { errorHandler } from './middleware/error-handler'
import { requestLogger, type AppEnv } from './middleware/request-logger'
import { adminRoutes } from './routes/admin.routes'
import { auditRoutes } from './routes/audit.routes'
import { authRoutes } from './routes/auth.routes'
import { backendRoutes } from './routes/backend.routes'
import { serviceRoutes } from './routes/service.routes'
import { fail, ok } from './utils/response'

export const app = new Hono<AppEnv>()

app.use('*', requestLogger())
app.onError(errorHandler)

/** 将 Hono 路由模板（`:id` / `*`）转换为匹配实际路径的正则。 */
function routePatternToRegExp(pattern: string): RegExp {
  const source = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) return '[^/]+'
      if (segment === '*') return '.*'
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('/')
  return new RegExp(`^${source}/?$`)
}

/**
 * 未匹配路由：路径存在但方法不支持时返回 405，否则返回 404。
 * 两者均使用统一响应结构。
 */
app.notFound((c) => {
  const path = new URL(c.req.url).pathname
  const method = c.req.method

  const methodNotAllowed = app.routes.some(
    (route) =>
      route.method !== 'ALL' &&
      route.path !== '*' &&
      route.method !== method &&
      routePatternToRegExp(route.path).test(path),
  )

  if (methodNotAllowed) {
    return fail(ErrorCode.METHOD_NOT_ALLOWED, ErrorMessage[ErrorCode.METHOD_NOT_ALLOWED], 405)
  }

  return fail(ErrorCode.NOT_FOUND, ErrorMessage[ErrorCode.NOT_FOUND], 404)
})

/**
 * 运维健康检查（D10 补充接口，不属于业务接口）。
 * 数据库不可用时返回 503 + 50001，但进程保持运行。
 */
app.get('/api/v1/health', async (c) => {
  const dbUp = await checkDatabase()
  const now = Date.now()

  if (!dbUp) {
    return fail(ErrorCode.INTERNAL_ERROR, '数据库连接不可用', 503)
  }

  return c.json(ok({ db: 'up', now }))
})

app.route('/api/v1/auth', authRoutes)
app.route('/api/v1/admin', adminRoutes)
app.route('/api/v1/backend', backendRoutes)
app.route('/api/v1/service', serviceRoutes)
app.route('/api/v1/audit-logs', auditRoutes)
