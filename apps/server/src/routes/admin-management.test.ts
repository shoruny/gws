import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import '../utils/url-test-setup'
import {
  Account,
  AuditLog,
  BackendProfile,
  initORM,
  type GwsOrm,
} from '@gws/db'
import {
  AccountStatus,
  AuditAction,
  ErrorCode,
  Role,
  type AdminAccountListResponse,
  type CreateBackendResponse,
  type CreateServiceResponse,
  type ResetPasswordResponse,
  type RotateJwtKeyResponse,
  type RotatePushKeyResponse,
} from '@gws/shared'
import { app } from '../app'
import { decryptSecret } from '../utils/crypto'
import { signAccessToken } from '../utils/jwt'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { hashPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `actor_admin_${suffix}`
const backendActorUsername = `actor_backend_${suffix}`
const serviceActorUsername = `actor_service_${suffix}`
const targetBackendName = `target_backend_${suffix}`
const targetServiceName = `target_service_${suffix}`
const targetKeyword = `target_`
const allUsernames = [
  adminUsername,
  backendActorUsername,
  serviceActorUsername,
  targetBackendName,
  targetServiceName,
]

const ACTOR_PASSWORD = 'ActorPassw0rd!123'
const ORIGINAL_NOTIFY_URL = 'https://api.example.com/webhook/notify'
const UPDATED_NOTIFY_URL = 'https://api2.example.com/webhook/updated'

let orm: GwsOrm
let adminUser: Account
let backendActor: Account
let serviceActor: Account
const actorIds: number[] = []
let adminToken: string
let backendToken: string
let serviceToken: string

let createdBackend: CreateBackendResponse
let createdService: CreateServiceResponse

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

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('管理员账号管理集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  adminUser = await createActor(adminUsername, Role.Admin)
  backendActor = await createActor(backendActorUsername, Role.Backend)
  serviceActor = await createActor(serviceActorUsername, Role.Service)

  const em = orm.em.fork()
  em.persist([adminUser, backendActor, serviceActor])
  await em.flush()
  actorIds.push(adminUser.id, backendActor.id, serviceActor.id)

  adminToken = await signAccessToken({
    id: adminUser.id,
    username: adminUser.username,
    role: adminUser.role,
  })
  backendToken = await signAccessToken({
    id: backendActor.id,
    username: backendActor.username,
    role: backendActor.role,
  })
  serviceToken = await signAccessToken({
    id: serviceActor.id,
    username: serviceActor.username,
    role: serviceActor.role,
  })

  const backendResponse = await request('POST', '/api/v1/admin/backends', {
    token: adminToken,
    body: { username: targetBackendName, notify_url: ORIGINAL_NOTIFY_URL },
  })
  const backendBody = await bodyOf(backendResponse)
  if (backendBody.code !== ErrorCode.OK) {
    throw new Error(`创建测试后端账号失败：${backendBody.code} ${backendBody.message}`)
  }
  createdBackend = backendBody.data as CreateBackendResponse

  const serviceResponse = await request('POST', '/api/v1/admin/services', {
    token: adminToken,
    body: { username: targetServiceName },
  })
  const serviceBody = await bodyOf(serviceResponse)
  if (serviceBody.code !== ErrorCode.OK) {
    throw new Error(`创建测试服务账号失败：${serviceBody.code} ${serviceBody.message}`)
  }
  createdService = serviceBody.data as CreateServiceResponse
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
  await em.nativeDelete(Account, { username: { $in: [targetBackendName, targetServiceName] } })
  if (actorIds.length > 0) {
    await em.nativeDelete(Account, { id: { $in: actorIds } })
  }
}, 30_000)

describe('GET /api/v1/admin/accounts', () => {
  test('按 keyword 分页返回，total 与条数正确', async () => {
    const response = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${targetKeyword}&page=1&page_size=10`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as AdminAccountListResponse
    expect(data.total).toBe(2)
    expect(data.items).toHaveLength(2)
    expect(data.items.map((item) => item.username).sort()).toEqual(
      [targetBackendName, targetServiceName].sort(),
    )
  })

  test('role 过滤生效；后端项带掩码，服务项无任何密钥字段', async () => {
    const backendResponse = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${targetKeyword}&role=backend`,
      { token: adminToken },
    )
    const backendBody = await bodyOf(backendResponse)
    const backendData = backendBody.data as AdminAccountListResponse
    expect(backendData.total).toBe(1)

    const backendItem = backendData.items[0]!
    expect(backendItem.username).toBe(targetBackendName)
    expect(backendItem.backend_id).toBe(createdBackend.backend_id)
    expect(backendItem.notify_url).toBe(ORIGINAL_NOTIFY_URL)
    expect(backendItem.jwt_key_mask).toBe(maskJwtKey(createdBackend.jwt_key))
    expect(backendItem.push_key_mask).toBe(maskPushKey(createdBackend.push_key))
    expect(typeof backendItem.jwt_key_updated_at).toBe('number')
    expect(typeof backendItem.push_key_updated_at).toBe('number')

    const serviceResponse = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${targetKeyword}&role=service`,
      { token: adminToken },
    )
    const serviceBody = await bodyOf(serviceResponse)
    const serviceData = serviceBody.data as AdminAccountListResponse
    expect(serviceData.total).toBe(1)
    const serviceItem = serviceData.items[0]!
    expect(serviceItem.username).toBe(targetServiceName)
    expect(serviceItem).not.toHaveProperty('backend_id')
    expect(serviceItem).not.toHaveProperty('jwt_key_mask')
    expect(serviceItem).not.toHaveProperty('push_key_mask')
  })

  test('响应 JSON 不含密文、哈希、明文密码与明文密钥', async () => {
    const response = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${targetKeyword}`,
      { token: adminToken },
    )
    const raw = await response.text()

    expect(raw).not.toContain('jwt_key_enc')
    expect(raw).not.toContain('push_key_enc')
    expect(raw).not.toContain('password_hash')
    expect(raw).not.toContain('initial_password')
    expect(raw).not.toContain(createdBackend.initial_password)
    expect(raw).not.toContain(createdBackend.jwt_key)
    expect(raw).not.toContain(createdBackend.push_key)
    expect(raw).not.toContain(createdService.initial_password)
  })

  test('非法分页参数回落默认值，不报错', async () => {
    const response = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${targetKeyword}&page=abc&page_size=-5`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)
    const data = body.data as AdminAccountListResponse
    expect(data.total).toBe(2)
  })

  test('非法 role → 40001', async () => {
    const response = await request(
      'GET',
      '/api/v1/admin/accounts?role=unknown',
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
  })

  test('keyword 支持 backend_id 匹配', async () => {
    const response = await request(
      'GET',
      `/api/v1/admin/accounts?keyword=${createdBackend.backend_id}`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    const data = body.data as AdminAccountListResponse
    expect(data.total).toBe(1)
    expect(data.items[0]!.username).toBe(targetBackendName)
  })
})

describe('PATCH /api/v1/admin/backends/:id', () => {
  test('修改 notify_url 成功，并记录 old_url/new_url 审计', async () => {
    const response = await request(
      'PATCH',
      `/api/v1/admin/backends/${createdBackend.id}`,
      { token: adminToken, body: { notify_url: UPDATED_NOTIFY_URL } },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)
    expect((body.data as { notify_url: string }).notify_url).toBe(UPDATED_NOTIFY_URL)

    const em = orm.em.fork()
    const profile = await em.findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    expect(profile.notifyUrl).toBe(UPDATED_NOTIFY_URL)

    const logs = await em.find(AuditLog, {
      action: AuditAction.UpdateNotifyUrl,
      targetUsername: targetBackendName,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.detail).toMatchObject({
      old_url: ORIGINAL_NOTIFY_URL,
      new_url: UPDATED_NOTIFY_URL,
    })
  })

  test('非法 notify_url → 40001，且不写审计', async () => {
    const before = await orm.em.fork().count(AuditLog, {
      action: AuditAction.UpdateNotifyUrl,
      targetUsername: targetBackendName,
    })
    const response = await request(
      'PATCH',
      `/api/v1/admin/backends/${createdBackend.id}`,
      { token: adminToken, body: { notify_url: 'http://localhost/hook' } },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)

    const after = await orm.em.fork().count(AuditLog, {
      action: AuditAction.UpdateNotifyUrl,
      targetUsername: targetBackendName,
    })
    expect(after).toBe(before)
  })

  test('禁用 / 启用状态变更写 UPDATE_STATUS 审计', async () => {
    for (const status of [AccountStatus.Disabled, AccountStatus.Active]) {
      const response = await request(
        'PATCH',
        `/api/v1/admin/backends/${createdBackend.id}`,
        { token: adminToken, body: { status } },
      )
      const body = await bodyOf(response)
      expect(response.status).toBe(200)
      expect((body.data as { status: AccountStatus }).status).toBe(status)
    }

    const em = orm.em.fork()
    const account = await em.findOneOrFail(Account, { id: createdBackend.id })
    expect(account.status).toBe(AccountStatus.Active)

    const logs = await em.find(AuditLog, {
      action: AuditAction.UpdateStatus,
      targetUsername: targetBackendName,
    })
    expect(logs).toHaveLength(2)
    const details = logs.map((log) => log.detail)
    expect(details).toContainEqual({
      old_status: AccountStatus.Active,
      new_status: AccountStatus.Disabled,
    })
    expect(details).toContainEqual({
      old_status: AccountStatus.Disabled,
      new_status: AccountStatus.Active,
    })
  })

  test('请求体为空 → 40001', async () => {
    const response = await request(
      'PATCH',
      `/api/v1/admin/backends/${createdBackend.id}`,
      { token: adminToken, body: {} },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
  })

  test('用 backends 接口修改服务账号 → 40401', async () => {
    const response = await request(
      'PATCH',
      `/api/v1/admin/backends/${createdService.id}`,
      { token: adminToken, body: { status: AccountStatus.Active } },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(404)
    expect(body.code).toBe(ErrorCode.NOT_FOUND)
  })
})

describe('PATCH /api/v1/admin/services/:id', () => {
  test('禁用 / 启用服务账号写 UPDATE_STATUS 审计', async () => {
    for (const status of [AccountStatus.Disabled, AccountStatus.Active]) {
      const response = await request(
        'PATCH',
        `/api/v1/admin/services/${createdService.id}`,
        { token: adminToken, body: { status } },
      )
      const body = await bodyOf(response)
      expect(response.status).toBe(200)
      expect((body.data as { status: AccountStatus }).status).toBe(status)
    }

    const em = orm.em.fork()
    const logs = await em.find(AuditLog, {
      action: AuditAction.UpdateStatus,
      targetUsername: targetServiceName,
    })
    expect(logs).toHaveLength(2)
  })

  test('用 services 接口修改后端账号 → 40401', async () => {
    const response = await request(
      'PATCH',
      `/api/v1/admin/services/${createdBackend.id}`,
      { token: adminToken, body: { status: AccountStatus.Active } },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(404)
    expect(body.code).toBe(ErrorCode.NOT_FOUND)
  })
})

describe('POST /api/v1/admin/accounts/:id/reset-password', () => {
  test('重置后旧密码失效、新密码可登录，must_change_password=true 且有审计', async () => {
    const response = await request(
      'POST',
      `/api/v1/admin/accounts/${createdService.id}/reset-password`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    const data = body.data as ResetPasswordResponse
    expect(data.id).toBe(createdService.id)
    expect(data.username).toBe(targetServiceName)
    expect(data.initial_password).toHaveLength(16)
    expect(data.initial_password).not.toBe(createdService.initial_password)

    const oldLogin = await request('POST', '/api/v1/auth/login', {
      body: { username: targetServiceName, password: createdService.initial_password },
    })
    expect((await bodyOf(oldLogin)).code).toBe(ErrorCode.INVALID_CREDENTIALS)

    const newLogin = await request('POST', '/api/v1/auth/login', {
      body: { username: targetServiceName, password: data.initial_password },
    })
    expect(newLogin.status).toBe(200)
    expect((await bodyOf(newLogin)).code).toBe(ErrorCode.OK)

    const em = orm.em.fork()
    const account = await em.findOneOrFail(Account, { id: createdService.id })
    expect(account.mustChangePassword).toBe(true)

    const logs = await em.find(AuditLog, {
      action: AuditAction.ResetPassword,
      targetUsername: targetServiceName,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.detail ?? null).toBeNull()

    // 明文密码不得进入审计表。
    const rawLogs = JSON.stringify(logs.map((log) => log.detail))
    expect(rawLogs).not.toContain(data.initial_password)
  })

  test('重置不存在的账号 → 40401', async () => {
    const response = await request(
      'POST',
      '/api/v1/admin/accounts/999999999/reset-password',
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(404)
    expect(body.code).toBe(ErrorCode.NOT_FOUND)
  })
})

describe('POST /api/v1/admin/backends/:id/rotate-*-key（D12）', () => {
  test('代轮换 JWT 密钥：密文变化、掩码匹配明文、响应含一次性明文', async () => {
    const em = orm.em.fork()
    const before = await em.findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    const beforeEnc = before.jwtKeyEnc
    const beforeMask = before.jwtKeyMask
    const beforeUpdatedAt = before.jwtKeyUpdatedAt

    const response = await request(
      'POST',
      `/api/v1/admin/backends/${createdBackend.id}/rotate-jwt-key`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    const data = body.data as RotateJwtKeyResponse
    expect(data.jwt_key).toMatch(/^jk_/)
    expect(data.jwt_key).not.toBe(createdBackend.jwt_key)

    const after = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    expect(after.jwtKeyEnc).not.toBe(beforeEnc)
    expect(await decryptSecret(after.jwtKeyEnc)).toBe(data.jwt_key)
    expect(after.jwtKeyMask).toBe(maskJwtKey(data.jwt_key))
    expect(after.jwtKeyMask).not.toBe(beforeMask)
    expect(after.jwtKeyUpdatedAt).toBeGreaterThanOrEqual(beforeUpdatedAt)

    const logs = await orm.em.fork().find(AuditLog, {
      action: AuditAction.RotateJwtKey,
      targetUsername: targetBackendName,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.detail).toMatchObject({
      target_account_id: createdBackend.id,
      operator: 'admin',
    })
    expect(JSON.stringify(logs.map((log) => log.detail))).not.toContain(data.jwt_key)
  })

  test('代轮换 push 密钥：密文变化、掩码匹配明文、响应含一次性明文', async () => {
    const em = orm.em.fork()
    const before = await em.findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    const beforeEnc = before.pushKeyEnc
    const beforeMask = before.pushKeyMask

    const response = await request(
      'POST',
      `/api/v1/admin/backends/${createdBackend.id}/rotate-push-key`,
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(200)
    const data = body.data as RotatePushKeyResponse
    expect(data.push_key).toMatch(/^pk_/)
    expect(data.push_key).not.toBe(createdBackend.push_key)

    const after = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    expect(after.pushKeyEnc).not.toBe(beforeEnc)
    expect(await decryptSecret(after.pushKeyEnc)).toBe(data.push_key)
    expect(after.pushKeyMask).toBe(maskPushKey(data.push_key))
    expect(after.pushKeyMask).not.toBe(beforeMask)

    const logs = await orm.em.fork().find(AuditLog, {
      action: AuditAction.RotatePushKey,
      targetUsername: targetBackendName,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.detail).toMatchObject({
      target_account_id: createdBackend.id,
      operator: 'admin',
    })
    expect(JSON.stringify(logs.map((log) => log.detail))).not.toContain(data.push_key)
  })

  test('对服务账号代轮换 → 40401', async () => {
    for (const action of ['rotate-jwt-key', 'rotate-push-key']) {
      const response = await request(
        'POST',
        `/api/v1/admin/backends/${createdService.id}/${action}`,
        { token: adminToken },
      )
      const body = await bodyOf(response)
      expect(response.status).toBe(404)
      expect(body.code).toBe(ErrorCode.NOT_FOUND)
    }
  })

  test('轮换不存在的账号 → 40401', async () => {
    const response = await request(
      'POST',
      '/api/v1/admin/backends/999999999/rotate-jwt-key',
      { token: adminToken },
    )
    const body = await bodyOf(response)
    expect(response.status).toBe(404)
    expect(body.code).toBe(ErrorCode.NOT_FOUND)
  })
})

describe('管理员接口 RBAC', () => {
  test('backend / service 访问账号管理接口 → 40301', async () => {
    const cases: Array<{ method: string; path: string; token: string; body?: unknown }> = [
      { method: 'GET', path: '/api/v1/admin/accounts', token: backendToken },
      { method: 'GET', path: '/api/v1/admin/accounts', token: serviceToken },
      {
        method: 'PATCH',
        path: `/api/v1/admin/backends/${createdBackend.id}`,
        token: backendToken,
        body: { status: AccountStatus.Active },
      },
      {
        method: 'PATCH',
        path: `/api/v1/admin/services/${createdService.id}`,
        token: serviceToken,
        body: { status: AccountStatus.Active },
      },
      {
        method: 'POST',
        path: `/api/v1/admin/accounts/${createdService.id}/reset-password`,
        token: backendToken,
      },
      {
        method: 'POST',
        path: `/api/v1/admin/backends/${createdBackend.id}/rotate-jwt-key`,
        token: serviceToken,
      },
    ]

    for (const item of cases) {
      const response = await request(item.method, item.path, {
        token: item.token,
        body: item.body,
      })
      const body = await bodyOf(response)
      expect(response.status).toBe(403)
      expect(body.code).toBe(ErrorCode.FORBIDDEN)
    }
  })
})

describe('审计条数与操作次数一致', () => {
  test('各动作审计条数符合预期，且 detail 中无明文凭据', async () => {
    const logs = await orm.em.fork().find(AuditLog, {
      targetUsername: { $in: [targetBackendName, targetServiceName] },
    })

    const countOf = (action: AuditAction): number =>
      logs.filter((log) => log.action === action).length

    expect(countOf(AuditAction.CreateBackend)).toBe(1)
    expect(countOf(AuditAction.CreateService)).toBe(1)
    expect(countOf(AuditAction.UpdateNotifyUrl)).toBe(1)
    expect(countOf(AuditAction.UpdateStatus)).toBe(4)
    expect(countOf(AuditAction.ResetPassword)).toBe(1)
    expect(countOf(AuditAction.RotateJwtKey)).toBe(1)
    expect(countOf(AuditAction.RotatePushKey)).toBe(1)
    expect(logs).toHaveLength(10)

    const rawDetail = JSON.stringify(logs.map((log) => log.detail))
    expect(rawDetail).not.toContain(createdService.initial_password)
    expect(rawDetail).not.toContain(createdBackend.initial_password)
    expect(rawDetail).not.toContain(createdBackend.jwt_key)
    expect(rawDetail).not.toContain(createdBackend.push_key)
  })
})
