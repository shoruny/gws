import type { AuthUser, LoginRequest, LoginResponse, Role } from '@gws/shared'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { fetchMe, login as loginApi } from '@/api/auth'
import {
  clearStoredSession,
  persistSession,
  readToken,
  readUser,
} from './auth-storage'

/**
 * 登录态 store。
 *
 * - token / user 持久化到 localStorage，刷新页面后保持登录；
 * - `refreshMe` 在 token 存在但本地用户信息缺失时用于恢复会话；
 * - `hasRole` 供页面与路由守卫做角色判断。
 */
export const useAuthStore = defineStore('auth', () => {
  const initialToken = readToken()
  const token = ref<string | null>(initialToken)
  const user = ref<AuthUser | null>(initialToken ? readUser() : null)

  const isAuthenticated = computed(() => Boolean(token.value))
  const role = computed<Role | null>(() => user.value?.role ?? null)

  function setSession(accessToken: string, nextUser: AuthUser): void {
    token.value = accessToken
    user.value = nextUser
    persistSession(accessToken, nextUser)
  }

  function clearSession(): void {
    token.value = null
    user.value = null
    clearStoredSession()
  }

  async function login(payload: LoginRequest): Promise<LoginResponse> {
    const result = await loginApi(payload)
    setSession(result.access_token, result.user)
    return result
  }

  /**
   * 拉取 `/auth/me` 并更新本地用户信息。
   * 未登录时直接返回 `null`；接口失败（如 token 过期）由调用方决定是否清空登录态。
   */
  async function refreshMe() {
    if (!token.value) return null

    const me = await fetchMe()
    const nextUser: AuthUser = {
      id: me.id,
      username: me.username,
      role: me.role,
    }
    user.value = nextUser
    persistSession(token.value, nextUser)
    return me
  }

  function logout(): void {
    clearSession()
  }

  function hasRole(...roles: Role[]): boolean {
    return user.value !== null && roles.includes(user.value.role)
  }

  return {
    token,
    user,
    isAuthenticated,
    role,
    setSession,
    clearSession,
    login,
    refreshMe,
    logout,
    hasRole,
  }
})
