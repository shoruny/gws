import { ErrorCode, ErrorMessage } from '@gws/shared'
import type { ErrorHandler } from 'hono'
import { ZodError } from 'zod'
import { AppError } from '../utils/app-error'
import { fail } from '../utils/response'
import type { AppEnv } from './request-logger'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isZodError(error: unknown): error is ZodError {
  return error instanceof ZodError || (error instanceof Error && error.name === 'ZodError')
}

/**
 * 全局异常处理：
 * - `AppError` → 透传其 code/message/status
 * - Zod 校验失败 → 40001
 * - 其他未知异常 → 50001，堆栈只写日志，不进入响应
 */
export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  const requestId = c.get('requestId')
  const path = new URL(c.req.url).pathname

  if (err instanceof AppError) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        requestId,
        method: c.req.method,
        path,
        code: err.code,
        message: err.message,
        ...(err.details === undefined ? {} : { details: err.details }),
      }),
    )
    return fail(err.code, err.message, err.status)
  }

  if (isZodError(err)) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        requestId,
        method: c.req.method,
        path,
        code: ErrorCode.BAD_REQUEST,
        message: '请求参数校验失败',
        issues: err.issues,
      }),
    )
    return fail(ErrorCode.BAD_REQUEST, ErrorMessage[ErrorCode.BAD_REQUEST], 400)
  }

  console.error(
    JSON.stringify({
      level: 'error',
      requestId,
      method: c.req.method,
      path,
      code: ErrorCode.INTERNAL_ERROR,
      message: errorMessage(err),
      ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
    }),
  )
  return fail(ErrorCode.INTERNAL_ERROR, ErrorMessage[ErrorCode.INTERNAL_ERROR], 500)
}
