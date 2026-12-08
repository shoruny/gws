import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import '../utils/url-test-setup'
import {
  Account,
  AuditLog,
  initORM,
  type GwsOrm,
} from '@gws/db'
import {
  AccountStatus,
  ErrorCode,
  Role,
  type CreateBackendResponse,
  type ServiceBackendItem,
  type ServiceBackendListResponse,
} from '@gws/shared'
import { app } from '../app'
import { signAccessToken } from '../utils/jwt'
import { hashPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `svc_list_admin_${suffix}`
const serviceUsername = `svc_list_service_${suffix}`
const backendActorUsername = `svc_list_backend_actor_${suffix}`
const targetKeyword = `svc_list_target_${suffix}`
const targetBackendA = `${targetKeyword}_a`
const targetBackendB = `${targetKeyword}_b`
const allUsernames = [
  adminUsername,
  serviceUsername,
  backendActorUsername,
  targetBackendA,
  targetBackendB,
]

const ACTOR_PASSWORD = 'ActorPassw0rd!123'
const NOTIFY_URL_A = 'https://api.example.com/webhook/a'
const NOTIFY_URL_B = 'https://api.example.com/webhook/b'
const DTO_KEYS = [
  'backend_id',
  'created_at',
  'id',
  'notify_url',
  'status',
  'username',
].sort()

let orm: GwsOrm
let adminUser: Account
let serviceActor: Account
let backendActor: Account
const actorIds: number[] = []
let adminToken: string
let serviceToken: string
let backendToken: string

let createdA: CreateBackendResponse
let createdB: CreateBackendResponse

interface ApiBody {
  code: number
  message: string
  data: unknown
}

async function createActor(username: string, role: Role): Promise<Account> {
  const account = new Account()
  account.username = username
  account.passwordHash = await hashPassword(ACTOR_PASSWORD)
  account.role = role
  account.status = AccountStatus.Active
  account.mustChangePassword = false
  return account
}

async function request(
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.token) headers.authorization = `Bearer ${options.token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'

  return app.request(path, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
}

async function bodyOf(response: Response): Promise<ApiBody> {
  return (await response.json()) as ApiBody
}

async function createBackendViaAdmin(
  username: string,
  notifyUrl: string,
): Promise<CreateBackendResponse> {
  const response = await request('POST', '/api/v1/admin/backends', {
    token: adminToken,
    body: { username, notify_url: notifyUrl },
  })
  const body = await bodyOf(response)
  if (body.code !== ErrorCode.OK) {
    throw new Error(`创建测试后端账号失败：${body.code} ${body.message}`)
  }
  return body.data as CreateBackendResponse
}

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('服务账号后端列表集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  adminUser = await createActor(adminUsername, Role.Admin)
  serviceActor = await createActor(serviceUsername, Role.Service)
  backendActor = await createActor(backendActorUsername, Role.Backend)

  const em = orm.em.fork()
  em.persist([adminUser, serviceActor, backendActor])
  await em.flush()
  actorIds.push(adminUser.id, serviceActor.id, backendActor.id)

  adminToken = await signAccessToken({
    id: adminUser.id,
    username: adminUser.username,
    role: adminUser.role,
  })
  serviceToken = await signAccessToken({
    id: serviceActor.id,
    username: serviceActor.username,
    role: serviceActor.role,
  })
  backendToken = await signAccessToken({
    id: backendActor.id,
    username: backendActor.username,
    role: backendActor.role,
  })

  createdA = await createBackendViaAdmin(targetBackendA, NOTIFY_URL_A)
  createdB = await createBackendViaAdmin(targetBackendB, NOTIFY_URL_B)
}, 30_000)

afterAll(async () => {
  if (!orm) return

  const em = orm.em.fork()
  await em.nativeDelete(AuditLog, {
    $or: [
      { actorUsername: { $in: allUsernames } },
      { targetUsername: { $in: allUsernames } },
    ],
  })
  await em.nativeDelete(Account, {
    username: { $in: [targetBackendA, targetBackendB] },
  })
  if (actorIds.length > 0) {
    await em.nativeDelete(Account, { id: { $in: actorIds } })
  }
}, 30_000)

describe('GET /api/v1/service/backends', () => {
  test('service 与 admin 可访问；backend 40301；无 token 40101', async () => {
    const serviceResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}`,
      { token: serviceToken },
    )
    const serviceBody = await bodyOf(serviceResponse)
    expect(serviceResponse.status).toBe(200)
    expect(serviceBody.code).toBe(ErrorCode.OK)

    const adminResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}`,
      { token: adminToken },
    )
    const adminBody = await bodyOf(adminResponse)
    expect(adminResponse.status).toBe(200)
    expect(adminBody.code).toBe(ErrorCode.OK)

    const backendResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}`,
      { token: backendToken },
    )
    const backendBody = await bodyOf(backendResponse)
    expect(backendResponse.status).toBe(403)
    expect(backendBody.code).toBe(ErrorCode.FORBIDDEN)

    const anonymousResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}`,
    )
    const anonymousBody = await bodyOf(anonymousResponse)
    expect(anonymousResponse.status).toBe(401)
    expect(anonymousBody.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('响应字段严格等于 DTO 字段，且不含任何密钥/密文/掩码', async () => {
    const response = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}`,
      { token: serviceToken },
    )
    const raw = await response.text()
    const body = JSON.parse(raw) as ApiBody
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as ServiceBackendListResponse
    expect(data.total).toBe(2)
    expect(data.items).toHaveLength(2)

    for (const item of data.items) {
      expect(Object.keys(item).sort()).toEqual(DTO_KEYS)
    }

    expect(raw).not.toContain('key')
    expect(raw).not.toContain('mask')
    expect(raw).not.toContain('_enc')
    expect(raw).not.toContain('password')
    expect(raw).not.toContain(createdA.jwt_key)
    expect(raw).not.toContain(createdA.push_key)
    expect(raw).not.toContain(createdA.initial_password)
    expect(raw).not.toContain(createdB.jwt_key)
    expect(raw).not.toContain(createdB.push_key)
    expect(raw).not.toContain(createdB.initial_password)
  })

  test('返回字段值正确（backend_id / notify_url / status / created_at）', async () => {
    const response = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}&page_size=100`,
      { token: serviceToken },
    )
    const body = await bodyOf(response)
    const data = body.data as ServiceBackendListResponse

    const byUsername = new Map(data.items.map((item) => [item.username, item]))
    const itemA = byUsername.get(targetBackendA) as ServiceBackendItem
    const itemB = byUsername.get(targetBackendB) as ServiceBackendItem

    expect(itemA.id).toBe(createdA.id)
    expect(itemA.backend_id).toBe(createdA.backend_id)
    expect(itemA.notify_url).toBe(NOTIFY_URL_A)
    expect(itemA.status).toBe(AccountStatus.Active)
    expect(typeof itemA.created_at).toBe('number')

    expect(itemB.id).toBe(createdB.id)
    expect(itemB.backend_id).toBe(createdB.backend_id)
    expect(itemB.notify_url).toBe(NOTIFY_URL_B)
    expect(itemB.status).toBe(AccountStatus.Active)
    expect(typeof itemB.created_at).toBe('number')
  })

  test('分页正确：page_size=1 时两页无重复、无遗漏', async () => {
    const firstResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}&page=1&page_size=1`,
      { token: serviceToken },
    )
    const firstData = (await bodyOf(firstResponse)).data as ServiceBackendListResponse
    expect(firstData.total).toBe(2)
    expect(firstData.items).toHaveLength(1)

    const secondResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}&page=2&page_size=1`,
      { token: serviceToken },
    )
    const secondData = (await bodyOf(secondResponse)).data as ServiceBackendListResponse
    expect(secondData.total).toBe(2)
    expect(secondData.items).toHaveLength(1)

    const ids = new Set([firstData.items[0].id, secondData.items[0].id])
    expect(ids).toEqual(new Set([createdA.id, createdB.id]))
  })

  test('keyword 支持 backend_id 匹配；非法分页参数回落默认值', async () => {
    const byBackendIdResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${createdA.backend_id}`,
      { token: serviceToken },
    )
    const byBackendIdData = (await bodyOf(byBackendIdResponse))
      .data as ServiceBackendListResponse
    expect(byBackendIdData.total).toBe(1)
    expect(byBackendIdData.items[0].username).toBe(targetBackendA)

    const fallbackResponse = await request(
      'GET',
      `/api/v1/service/backends?keyword=${targetKeyword}&page=abc&page_size=-5`,
      { token: serviceToken },
    )
    const fallbackData = (await bodyOf(fallbackResponse)).data as ServiceBackendListResponse
    expect(fallbackData.total).toBe(2)
    expect(fallbackData.items).toHaveLength(2)
  })
})
