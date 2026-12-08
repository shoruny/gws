import type {
  ServiceBackendListQuery,
  ServiceBackendListResponse,
} from '@gws/shared'
import { get } from './http'

/** 服务账号（admin 亦可）：只读后端账号列表，DTO 不含任何密钥字段。 */
export function listServiceBackends(
  query: ServiceBackendListQuery = {},
): Promise<ServiceBackendListResponse> {
  return get<ServiceBackendListResponse>('/service/backends', { ...query })
}
