import type { Role } from '@gws/shared'

/** 通过鉴权后注入到 Context 的当前用户（不含密码哈希等敏感字段）。 */
export interface AuthUser {
  id: number
  username: string
  role: Role
}

/**
 * Hono Context 变量声明（全局可用）：
 * - `requestId`：访问日志关联 ID
 * - `user`：鉴权中间件注入的当前用户
 */
declare module 'hono' {
  interface ContextVariableMap {
    requestId: string
    user: AuthUser
  }
}
