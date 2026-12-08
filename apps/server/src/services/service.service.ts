import { BackendProfile, initORM, type GwsOrm } from '@gws/db'
import {
  ErrorCode,
  type AccountStatus,
  type ServiceBackendItem,
  type ServiceBackendListQuery,
  type ServiceBackendListResponse,
} from '@gws/shared'
import { AppError } from '../utils/app-error'

/** 服务层依赖注入项（测试用）；不传时使用 `initORM()`。 */
export interface ServiceServiceOptions {
  orm?: GwsOrm | null
}

async function requireOrm(options: ServiceServiceOptions): Promise<GwsOrm> {
  const orm = options.orm ?? (await initORM())
  if (!orm) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, '数据库连接不可用')
  }
  return orm
}

/**
 * 服务账号查看后端账号列表（设计文档 4.5）。
 *
 * 关键约束：本接口必须返回零密钥字段。为避免后续新增字段时误泄露，
 * 这里同时做两层裁剪：
 * 1. 查询层显式 `fields`，只读取 DTO 需要的列，不 select 任何 key 字段；
 * 2. DTO 层使用独立的 `ServiceBackendItem` 白名单映射，不复用管理员列表映射函数。
 */
export async function listServiceBackends(
  query: ServiceBackendListQuery,
  options: ServiceServiceOptions = {},
): Promise<ServiceBackendListResponse> {
  const orm = await requireOrm(options)
  const em = orm.em.fork()

  const page =
    Number.isInteger(query.page) && (query.page as number) > 0 ? query.page! : 1
  const requestedSize =
    Number.isInteger(query.page_size) && (query.page_size as number) > 0
      ? query.page_size!
      : 20
  const pageSize = Math.min(requestedSize, 100)
  const keyword = query.keyword?.trim()

  const conditions: Record<string, unknown> = {}
  if (keyword) {
    conditions.$or = [
      { backendId: { $ilike: `%${keyword}%` } },
      { account: { username: { $ilike: `%${keyword}%` } } },
    ]
  }

  const [profiles, total] = await em.findAndCount(BackendProfile, conditions, {
    fields: [
      'backendId',
      'notifyUrl',
      'account.id',
      'account.username',
      'account.status',
      'account.createdAt',
    ],
    limit: pageSize,
    offset: (page - 1) * pageSize,
    orderBy: { account: { createdAt: 'DESC', id: 'DESC' } },
  })

  return {
    total,
    items: profiles.map(toServiceBackendItem),
  }
}

/** 独立 DTO 映射：只输出 `ServiceBackendItem` 定义的字段。 */
function toServiceBackendItem(profile: {
  backendId: string
  notifyUrl: string
  account: {
    id: number
    username: string
    status: AccountStatus
    createdAt: number
  }
}): ServiceBackendItem {
  return {
    id: profile.account.id,
    username: profile.account.username,
    backend_id: profile.backendId,
    notify_url: profile.notifyUrl,
    status: profile.account.status,
    created_at: profile.account.createdAt,
  }
}
