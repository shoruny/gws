import type { Role } from '@gws/shared'

/** 各角色登录后的默认首页。 */
export const ROLE_HOME_PATHS: Record<Role, string> = {
  admin: '/admin/backends',
  backend: '/backend/profile',
  service: '/service/backends',
}

export function homePathForRole(role: Role | null | undefined): string {
  return role ? ROLE_HOME_PATHS[role] : '/login'
}

export interface NavigationTarget {
  name?: string
  fullPath: string
  isPublic: boolean
  roles?: Role[]
}

export type AccessDecision =
  | { type: 'allow' }
  | { type: 'login'; redirect?: string }
  | { type: 'home'; path: string }

/**
 * 路由访问决策（纯函数，便于单测与排查）。
 *
 * - 未登录访问受保护路由 → 登录页，并携带原路径；
 * - 已登录访问 `/login` → 各自角色首页；
 * - 角色不匹配 → 重定向到该角色的首页（不暴露 403 细节页）；
 * - 其余放行。
 */
export function decideNavigation(input: {
  isAuthenticated: boolean
  role: Role | null
  target: NavigationTarget
}): AccessDecision {
  const { isAuthenticated, role, target } = input

  if (target.isPublic) {
    if (target.name === 'login' && isAuthenticated && role) {
      return { type: 'home', path: homePathForRole(role) }
    }
    return { type: 'allow' }
  }

  if (!isAuthenticated || !role) {
    return { type: 'login', redirect: target.fullPath }
  }

  if (target.roles && target.roles.length > 0 && !target.roles.includes(role)) {
    return { type: 'home', path: homePathForRole(role) }
  }

  return { type: 'allow' }
}
