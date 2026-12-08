import type {
  BackendMeResponse,
  RotateJwtKeyResponse,
  RotatePushKeyResponse,
} from '@gws/shared'
import { get, post } from './http'

/** 后端账号：查看自己的配置与密钥掩码。 */
export function fetchBackendMe(): Promise<BackendMeResponse> {
  return get<BackendMeResponse>('/backend/me')
}

/** 后端账号：轮换自己的 JWT 密钥（一次性返回明文）。 */
export function rotateOwnJwtKey(): Promise<RotateJwtKeyResponse> {
  return post<RotateJwtKeyResponse>('/backend/me/rotate-jwt-key')
}

/** 后端账号：轮换自己的 push 密钥（一次性返回明文）。 */
export function rotateOwnPushKey(): Promise<RotatePushKeyResponse> {
  return post<RotatePushKeyResponse>('/backend/me/rotate-push-key')
}
