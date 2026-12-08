import type {
  AdminAccountItem,
  AdminAccountListQuery,
  AdminAccountListResponse,
  CreateBackendRequest,
  CreateBackendResponse,
  CreateServiceRequest,
  CreateServiceResponse,
  ResetPasswordResponse,
  RotateJwtKeyResponse,
  RotatePushKeyResponse,
  UpdateBackendRequest,
  UpdateServiceRequest,
} from '@gws/shared'
import { get, patch, post } from './http'

/** 管理员：创建后端账号（一次性返回初始密码与两个明文密钥）。 */
export function createBackend(
  payload: CreateBackendRequest,
): Promise<CreateBackendResponse> {
  return post<CreateBackendResponse>('/admin/backends', payload)
}

/** 管理员：创建服务账号（一次性返回初始密码）。 */
export function createService(
  payload: CreateServiceRequest,
): Promise<CreateServiceResponse> {
  return post<CreateServiceResponse>('/admin/services', payload)
}

/** 管理员：分页查询账号列表；密钥字段只返回掩码。 */
export function listAccounts(
  query: AdminAccountListQuery = {},
): Promise<AdminAccountListResponse> {
  return get<AdminAccountListResponse>('/admin/accounts', { ...query })
}

/** 管理员：修改后端账号的 notify_url / status。 */
export function updateBackend(
  id: number,
  payload: UpdateBackendRequest,
): Promise<AdminAccountItem> {
  return patch<AdminAccountItem>(`/admin/backends/${id}`, payload)
}

/** 管理员：修改服务账号的 status。 */
export function updateService(
  id: number,
  payload: UpdateServiceRequest,
): Promise<AdminAccountItem> {
  return patch<AdminAccountItem>(`/admin/services/${id}`, payload)
}

/** 管理员：重置账号密码（一次性返回新密码）。 */
export function resetAccountPassword(id: number): Promise<ResetPasswordResponse> {
  return post<ResetPasswordResponse>(`/admin/accounts/${id}/reset-password`)
}

/** 管理员：代后端账号轮换 JWT 密钥（一次性返回明文）。 */
export function rotateBackendJwtKey(id: number): Promise<RotateJwtKeyResponse> {
  return post<RotateJwtKeyResponse>(`/admin/backends/${id}/rotate-jwt-key`)
}

/** 管理员：代后端账号轮换 push 密钥（一次性返回明文）。 */
export function rotateBackendPushKey(id: number): Promise<RotatePushKeyResponse> {
  return post<RotatePushKeyResponse>(`/admin/backends/${id}/rotate-push-key`)
}
