import type {
  BackendMeResponse,
  RevealJwtKeyResponse,
  RevealPushKeyResponse,
  RotateJwtKeyResponse,
  RotatePushKeyResponse,
  UpdateOwnNotifyUrlRequest,
  UpdateOwnNotifyUrlResponse,
} from '@gws/shared'
import { get, patch, post } from './http'

/** 后端账号：查看自己的配置与密钥掩码。 */
export function fetchBackendMe(): Promise<BackendMeResponse> {
  return get<BackendMeResponse>('/backend/me')
}

/** 后端账号：修改自己的通知 URL（成功返回更新后的完整配置）。 */
export function updateOwnNotifyUrl(
  payload: UpdateOwnNotifyUrlRequest,
): Promise<UpdateOwnNotifyUrlResponse> {
  return patch<UpdateOwnNotifyUrlResponse>('/backend/me/notify-url', payload)
}

/** 后端账号：轮换自己的 JWT 密钥（一次性返回明文）。 */
export function rotateOwnJwtKey(): Promise<RotateJwtKeyResponse> {
  return post<RotateJwtKeyResponse>('/backend/me/rotate-jwt-key')
}

/** 后端账号：查看自己当前的 JWT 密钥明文（服务端记审计）。 */
export function revealOwnJwtKey(): Promise<RevealJwtKeyResponse> {
  return post<RevealJwtKeyResponse>('/backend/me/reveal-jwt-key')
}

/** 后端账号：查看自己当前的 push 密钥明文（服务端记审计）。 */
export function revealOwnPushKey(): Promise<RevealPushKeyResponse> {
  return post<RevealPushKeyResponse>('/backend/me/reveal-push-key')
}

/** 后端账号：轮换自己的 push 密钥（一次性返回明文）。 */
export function rotateOwnPushKey(): Promise<RotatePushKeyResponse> {
  return post<RotatePushKeyResponse>('/backend/me/rotate-push-key')
}
