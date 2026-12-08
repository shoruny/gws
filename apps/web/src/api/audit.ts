import type { AuditLogListQuery, AuditLogListResponse } from '@gws/shared'
import { get } from './http'

/** 审计日志：数据范围由后端根据当前角色强制隔离。 */
export function listAuditLogs(
  query: AuditLogListQuery = {},
): Promise<AuditLogListResponse> {
  return get<AuditLogListResponse>('/audit-logs', { ...query })
}
