import { ErrorCode, ErrorMessage, type ApiResponse } from '@gws/shared'
import axios, { type AxiosRequestConfig } from 'axios'
import { ElMessage } from 'element-plus'
import { clearStoredSession, readToken } from '@/stores/auth-storage'

/**
 * 业务错误：统一响应 `code !== 0` 或网络/HTTP 异常时抛出。
 * 页面可直接读取 `code` / `message` 做提示，不需要再解析 axios 响应。
 */
export class ApiError extends Error {
  readonly code: number
  readonly status?: number
  readonly data?: unknown

  constructor(message: string, code: number, status?: number, data?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.data = data
  }
}

const client = axios.create({
  baseURL: '/api/v1',
  timeout: 15_000,
})

client.interceptors.request.use((config) => {
  const token = readToken()
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`)
  }
  return config
})

type UnauthorizedHandler = () => void

let unauthorizedHandler: UnauthorizedHandler | null = null
let unauthorizedInFlight = false

/**
 * 注册登录态失效后的收尾动作（由 `main.ts` 注入，负责清空 Pinia 并跳转 `/login`）。
 * 用注册回调而不是 import store/router，避免 `http ↔ store/router` 循环依赖。
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  unauthorizedHandler = handler
}

/**
 * 40101（登录态失效）统一处理：
 * 1. 清空 localStorage 中的 token/user；
 * 2. 提示用户；
 * 3. 调用注册的 handler（清空 Pinia 登录态并跳转 `/login`）。
 *
 * 使用单飞标记避免同一时刻多个请求各跳一次。注意：登录失败是 40102，
 * 不会触发这里。
 */
function handleUnauthorized(): void {
  if (unauthorizedInFlight) return
  unauthorizedInFlight = true

  try {
    clearStoredSession()
    ElMessage.warning('登录已过期，请重新登录')
    unauthorizedHandler?.()
  } finally {
    // 同一轮事件循环中的并发 401 只提示/跳转一次。
    setTimeout(() => {
      unauthorizedInFlight = false
    }, 0)
  }
}

client.interceptors.response.use(
  (response) => {
    const body = response.data as ApiResponse<unknown> | undefined
    if (!body || typeof body.code !== 'number') {
      throw new ApiError('响应格式异常', ErrorCode.INTERNAL_ERROR, response.status)
    }

    if (body.code !== ErrorCode.OK) {
      if (body.code === ErrorCode.UNAUTHORIZED) {
        handleUnauthorized()
      }
      throw new ApiError(
        body.message || ErrorMessage[body.code as ErrorCode] || '请求失败',
        body.code,
        response.status,
      )
    }

    return response
  },
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status
      const body = error.response?.data as ApiResponse<unknown> | undefined
      const code = typeof body?.code === 'number' ? body.code : ErrorCode.INTERNAL_ERROR
      const message =
        body?.message ||
        (error.code === 'ECONNABORTED'
          ? '请求超时，请稍后重试'
          : error.response
            ? '请求失败，请稍后重试'
            : '网络异常，请检查网络连接')

      if (code === ErrorCode.UNAUTHORIZED) {
        handleUnauthorized()
      }

      return Promise.reject(new ApiError(message, code, status))
    }

    return Promise.reject(
      new ApiError('请求失败，请稍后重试', ErrorCode.INTERNAL_ERROR),
    )
  },
)

/** 发起请求并直接返回统一响应中的 `data`；失败时抛出 `ApiError`。 */
export async function request<T>(config: AxiosRequestConfig): Promise<T> {
  const response = await client.request<ApiResponse<T>>(config)
  return response.data.data
}

export function get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
  return request<T>({ method: 'GET', url, params })
}

export function post<T>(url: string, data?: unknown): Promise<T> {
  return request<T>({ method: 'POST', url, data })
}

export function patch<T>(url: string, data?: unknown): Promise<T> {
  return request<T>({ method: 'PATCH', url, data })
}

export default client
