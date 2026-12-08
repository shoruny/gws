import type { MiddlewareHandler } from 'hono'
import type { AuthUser } from '../types/hono'

/** 请求级上下文变量。 */
export type AppEnv = {
  Variables: {
    requestId: string
    user: AuthUser
  }
}

/**
 * 访问日志：为每个请求生成/透传 request ID，返回头带 `x-request-id`，
 * 响应结束后输出单行 JSON（method / path / status / durationMs / requestId）。
 */
export function requestLogger(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incoming = c.req.header('x-request-id')?.trim()
    const requestId = incoming && incoming.length > 0 ? incoming : crypto.randomUUID()
    c.set('requestId', requestId)

    const start = performance.now()
    await next()
    const durationMs = Math.round((performance.now() - start) * 100) / 100

    c.header('x-request-id', requestId)
    console.log(
      JSON.stringify({
        level: 'info',
        requestId,
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        status: c.res.status,
        durationMs,
      }),
    )
  }
}
