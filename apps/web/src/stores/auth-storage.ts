import { isRole, type AuthUser } from '@gws/shared'

/**
 * 登录态在 localStorage 中的键名。
 *
 * 单独抽成无依赖模块，供 axios 拦截器（读取 token）与 auth store 共用，
 * 避免 `http.ts ↔ stores/auth.ts` 的循环依赖。
 */
export const AUTH_TOKEN_KEY = 'gws.auth.token'
export const AUTH_USER_KEY = 'gws.auth.user'

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readToken(): string | null {
  const value = getStorage()?.getItem(AUTH_TOKEN_KEY)
  return value && value.trim() !== '' ? value : null
}

export function readUser(): AuthUser | null {
  const raw = getStorage()?.getItem(AUTH_USER_KEY)
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as Partial<AuthUser>
    if (
      typeof parsed.id === 'number' &&
      typeof parsed.username === 'string' &&
      isRole(parsed.role)
    ) {
      return { id: parsed.id, username: parsed.username, role: parsed.role }
    }
  } catch {
    // 存储内容损坏时视为未登录，避免把非法数据带进应用状态。
  }

  return null
}

export function persistSession(token: string, user: AuthUser): void {
  const storage = getStorage()
  if (!storage) return
  storage.setItem(AUTH_TOKEN_KEY, token)
  storage.setItem(AUTH_USER_KEY, JSON.stringify(user))
}

export function clearStoredSession(): void {
  const storage = getStorage()
  if (!storage) return
  storage.removeItem(AUTH_TOKEN_KEY)
  storage.removeItem(AUTH_USER_KEY)
}
