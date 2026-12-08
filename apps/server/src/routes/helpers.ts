import { ErrorCode } from '@gws/shared'
import type { Context } from 'hono'
import type { z } from 'zod'
import type { AppEnv } from '../middleware/request-logger'
import { AppError } from '../utils/app-error'

/** 解析 JSON 请求体并交给 Zod 校验；Zod 错误由全局 errorHandler 映射为 40001。 */
export async function parseBody<S extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: S,
): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw new AppError(ErrorCode.BAD_REQUEST, '请求体必须是合法 JSON')
  }
  return schema.parse(raw)
}

/** 取请求来源 IP，仅用于审计记录。 */
export function clientIp(c: Context<AppEnv>): string | null {
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) return forwarded
  return c.req.header('x-real-ip')?.trim() || null
}
