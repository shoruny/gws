import { ErrorCode, Role } from '@gws/shared'
import type { MiddlewareHandler } from 'hono'
import { AppError } from '../utils/app-error'
import type { AppEnv } from './request-logger'

/**
 * 角色校验中间件，必须挂在 `auth()` 之后。
 *
 * 用法：
 * - `requireRole(Role.Admin)`：仅管理员
 * - `requireRole(Role.Admin, Role.Service)`：管理员或服务账号（设计文档 4.5）
 *
 * 未认证 → 40101；角色不匹配 → 40301。
 */
export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  if (roles.length === 0) {
    throw new Error('requireRole 至少需要一个角色')
  }

  return async (c, next) => {
    const user = c.get('user')
    if (!user) {
      throw new AppError(ErrorCode.UNAUTHORIZED, '未认证或登录已过期')
    }

    if (!roles.includes(user.role)) {
      throw new AppError(ErrorCode.FORBIDDEN)
    }

    await next()
  }
}
