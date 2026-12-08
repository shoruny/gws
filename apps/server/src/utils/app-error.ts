import { ErrorCode, ErrorMessage } from '@gws/shared'

/** 错误码对应的 HTTP 状态码。默认 500，未列出的错误码按 400 处理。 */
function httpStatusForCode(code: number): number {
  switch (code) {
    case ErrorCode.BAD_REQUEST:
      return 400
    case ErrorCode.UNAUTHORIZED:
    case ErrorCode.INVALID_CREDENTIALS:
      return 401
    case ErrorCode.FORBIDDEN:
      return 403
    case ErrorCode.NOT_FOUND:
      return 404
    case ErrorCode.METHOD_NOT_ALLOWED:
      return 405
    case ErrorCode.CONFLICT:
      return 409
    case ErrorCode.ACCOUNT_DISABLED:
      return 423
    case ErrorCode.INTERNAL_ERROR:
      return 500
    default:
      return 400
  }
}

/**
 * 业务异常：携带统一错误码与 HTTP 状态码。
 *
 * `details` 仅用于服务端日志，绝不写入响应体。
 */
export class AppError extends Error {
  readonly code: number
  readonly status: number
  readonly details?: unknown

  constructor(code: number, message?: string, status?: number, details?: unknown) {
    super(message ?? ErrorMessage[code as ErrorCode] ?? '请求失败')
    this.name = 'AppError'
    this.code = code
    this.status = status ?? httpStatusForCode(code)
    this.details = details
  }
}
