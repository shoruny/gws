import type {
  ChangePasswordRequest,
  LoginRequest,
  LoginResponse,
  MeResponse,
} from '@gws/shared'
import { get, post } from './http'

/** 登录，成功后返回 access_token 与当前用户信息。 */
export function login(payload: LoginRequest): Promise<LoginResponse> {
  return post<LoginResponse>('/auth/login', payload)
}

/** 获取当前登录态信息（含 must_change_password）。 */
export function fetchMe(): Promise<MeResponse> {
  return get<MeResponse>('/auth/me')
}

/** 修改自己的登录密码。 */
export function changePassword(
  payload: ChangePasswordRequest,
): Promise<{ changed: boolean }> {
  return post<{ changed: boolean }>('/auth/change-password', payload)
}
