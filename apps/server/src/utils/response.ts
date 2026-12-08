import { ErrorCode } from '@gws/shared'

/**
 * 统一响应体（设计文档 4.1）：`{ code, message, data }`。
 * 成功时 code 恒为 0；失败时 data 固定为 null，避免错误细节外泄。
 */
export interface ApiResponse<T> {
  code: number
  message: string
  data: T | null
}

/** 构造成功响应体。 */
export function ok<T>(data: T, message = 'ok'): ApiResponse<T> {
  return { code: ErrorCode.OK, message, data }
}

/** 构造失败响应体（不含堆栈、不携带业务细节）。 */
export function fail(code: number, message: string, status: number): Response {
  const body: ApiResponse<never> = { code, message, data: null }
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=UTF-8' },
  })
}
