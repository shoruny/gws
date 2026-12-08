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
  type BackendMeResponse,
  type CreateBackendResponse,
  type LoginResponse,
  type RotateJwtKeyResponse,
  type RotatePushKeyResponse,
} from '@gws/shared'
import { app } from '../app'
import { decryptSecret } from '../utils/crypto'
import { signAccessToken } from '../utils/jwt'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { hashPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `self_admin_${suffix}`
const backendUsername = `self_backend_${suffix}`
const otherBackendUsername = `self_backend_other_${suffix}`
const serviceUsername = `self_service_${suffix}`
const orphanBackendUsername = `self_backend_orphan_${suffix}`
const allUsernames = [
  adminUsername,
  backendUsername,
  otherBackendUsername,
  serviceUsername,
  orphanBackendUsername,
]

const ACTOR_PASSWORD = 'ActorPassw0rd!123'
const NOTIFY_URL = 'https://api.example.com/webhook/notify'
const OTHER_NOTIFY_URL = 'https://api2.example.com/webhook/notify'

let orm: GwsOrm
let adminUser: Account
let serviceActor: Account
let orphanBackend: Account
const actorIds: number[] = []
let adminToken: string
let backendToken: string
let otherBackendToken: string
let serviceToken: string
let orphanToken: string

let createdBackend: CreateBackendResponse
let createdOtherBackend: CreateBackendResponse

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

async function login(username: string, password: string): Promise<string> {
  const response = await request('POST', '/api/v1/auth/login', {
    body: { username, password },
  })
  const body = await bodyOf(response)
  if (body.code !== ErrorCode.OK) {
    throw new Error(`登录失败：${body.code} ${body.message}`)
  }
  return (body.data as LoginResponse).access_token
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
    throw new Error('后端自助接口集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  adminUser = await createActor(adminUsername, Role.Admin)
  serviceActor = await createActor(serviceUsername, Role.Service)
  orphanBackend = await createActor(orphanBackendUsername, Role.Backend)

  const em = orm.em.fork()
  em.persist([adminUser, serviceActor, orphanBackend])
  await em.flush()
  actorIds.push(adminUser.id, serviceActor.id, orphanBackend.id)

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
  orphanToken = await signAccessToken({
    id: orphanBackend.id,
    username: orphanBackend.username,
    role: orphanBackend.role,
  })

  createdBackend = await createBackendViaAdmin(backendUsername, NOTIFY_URL)
  createdOtherBackend = await createBackendViaAdmin(otherBackendUsername, OTHER_NOTIFY_URL)

  backendToken = await login(backendUsername, createdBackend.initial_password)
  otherBackendToken = await login(
    otherBackendUsername,
    createdOtherBackend.initial_password,
  )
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
    username: { $in: [backendUsername, otherBackendUsername, serviceUsername, orphanBackendUsername] },
  })
  if (actorIds.length > 0) {
    await em.nativeDelete(Account, { id: { $in: actorIds } })
  }
}, 30_000)

describe('GET /api/v1/backend/me', () => {
  test('返回自己的配置，密钥只出现掩码，响应不含密文与明文', async () => {
    const response = await request('GET', '/api/v1/backend/me', {
      token: backendToken,
    })
    const raw = await response.text()
    const body = JSON.parse(raw) as ApiBody
    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as BackendMeResponse
    expect(data.id).toBe(createdBackend.id)
    expect(data.username).toBe(backendUsername)
    expect(data.role).toBe(Role.Backend)
    expect(data.backend_id).toBe(createdBackend.backend_id)
    expect(data.notify_url).toBe(NOTIFY_URL)
    expect(data.status).toBe(AccountStatus.Active)
    expect(data.jwt_key_mask).toBe(maskJwtKey(createdBackend.jwt_key))
    expect(data.push_key_mask).toBe(maskPushKey(createdBackend.push_key))
    expect(typeof data.jwt_key_updated_at).toBe('number')
    expect(typeof data.push_key_updated_at).toBe('number')

    expect(raw).not.toContain('jwt_key_enc')
    expect(raw).not.toContain('push_key_enc')
    expect(raw).not.toContain('password_hash')
    expect(raw).not.toContain(createdBackend.jwt_key)
    expect(raw).not.toContain(createdBackend.push_key)
    expect(raw).not.toContain(createdBackend.initial_password)
  })

  test('另一个 backend 只能看到自己的信息', async () => {
    const response = await request('GET', '/api/v1/backend/me', {
      token: otherBackendToken,
    })
    const body = await bodyOf(response)
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as BackendMeResponse
    expect(data.id).toBe(createdOtherBackend.id)
    expect(data.username).toBe(otherBackendUsername)
    expect(data.backend_id).toBe(createdOtherBackend.backend_id)
    expect(data.notify_url).toBe(OTHER_NOTIFY_URL)
    expect(data.backend_id).not.toBe(createdBackend.backend_id)
  })

  test('账号缺失 profile → 50001（不静默创建）', async () => {
    const before = await orm.em.fork().count(BackendProfile, {
      account: orphanBackend.id,
    })
    expect(before).toBe(0)

    const response = await request('GET', '/api/v1/backend/me', {
      token: orphanToken,
    })
    const body = await bodyOf(response)
    expect(response.status).toBe(500)
    expect(body.code).toBe(ErrorCode.INTERNAL_ERROR)

    const after = await orm.em.fork().count(BackendProfile, {
      account: orphanBackend.id,
    })
    expect(after).toBe(0)
  })
})

describe('POST /api/v1/backend/me/rotate-*-key', () => {
  test('自助轮换 JWT 密钥：两次返回值不同，旧密文被替换，掩码匹配明文', async () => {
    const before = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    const beforeEnc = before.jwtKeyEnc
    const beforeMask = before.jwtKeyMask
    const beforeUpdatedAt = before.jwtKeyUpdatedAt

    const firstResponse = await request(
      'POST',
      '/api/v1/backend/me/rotate-jwt-key',
      { token: backendToken },
    )
    const firstBody = await bodyOf(firstResponse)
    expect(firstResponse.status).toBe(200)
    const first = firstBody.data as RotateJwtKeyResponse
    expect(first.jwt_key).toMatch(/^jk_/)
    expect(first.jwt_key).not.toBe(createdBackend.jwt_key)

    const afterFirst = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    expect(afterFirst.jwtKeyEnc).not.toBe(beforeEnc)
    expect(await decryptSecret(afterFirst.jwtKeyEnc)).toBe(first.jwt_key)
    expect(afterFirst.jwtKeyMask).toBe(maskJwtKey(first.jwt_key))
    expect(afterFirst.jwtKeyMask).not.toBe(beforeMask)
    expect(afterFirst.jwtKeyMask.slice(-4)).toBe(first.jwt_key.slice(-4))
    expect(afterFirst.jwtKeyUpdatedAt).toBeGreaterThanOrEqual(beforeUpdatedAt)

    const secondResponse = await request(
      'POST',
      '/api/v1/backend/me/rotate-jwt-key',
      { token: backendToken },
    )
    const secondBody = await bodyOf(secondResponse)
    const second = secondBody.data as RotateJwtKeyResponse
    expect(second.jwt_key).toMatch(/^jk_/)
    expect(second.jwt_key).not.toBe(first.jwt_key)

    const afterSecond = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    expect(afterSecond.jwtKeyEnc).not.toBe(afterFirst.jwtKeyEnc)
    expect(await decryptSecret(afterSecond.jwtKeyEnc)).toBe(second.jwt_key)
    expect(afterSecond.jwtKeyMask).toBe(maskJwtKey(second.jwt_key))

    const logs = await orm.em.fork().find(AuditLog, {
      action: AuditAction.RotateJwtKey,
      targetUsername: backendUsername,
    })
    expect(logs).toHaveLength(2)
    for (const log of logs) {
      expect(log.actorUsername).toBe(backendUsername)
      expect(log.actorRole).toBe(Role.Backend)
      expect(log.targetAccount?.id).toBe(createdBackend.id)
      expect(log.detail).toEqual({ self: true })
    }
    const rawDetail = JSON.stringify(logs.map((log) => log.detail))
    expect(rawDetail).not.toContain(first.jwt_key)
    expect(rawDetail).not.toContain(second.jwt_key)
  })

  test('自助轮换 push 密钥：旧密文被替换，掩码匹配明文，审计 actor 为本人', async () => {
    const before = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdBackend.id,
    })
    const beforeEnc = before.pushKeyEnc
    const beforeMask = before.pushKeyMask
    const beforeUpdatedAt = before.pushKeyUpdatedAt

    const response = await request(
      'POST',
      '/api/v1/backend/me/rotate-push-key',
      { token: backendToken },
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
    expect(after.pushKeyMask.slice(-4)).toBe(data.push_key.slice(-4))
    expect(after.pushKeyUpdatedAt).toBeGreaterThanOrEqual(beforeUpdatedAt)

    const logs = await orm.em.fork().find(AuditLog, {
      action: AuditAction.RotatePushKey,
      targetUsername: backendUsername,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.actorUsername).toBe(backendUsername)
    expect(logs[0]!.detail).toEqual({ self: true })
    expect(JSON.stringify(logs[0]!.detail)).not.toContain(data.push_key)
  })

  test('轮换只作用于当前账号，忽略查询参数中的其它账号 id', async () => {
    const otherBefore = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdOtherBackend.id,
    })
    const otherEncBefore = otherBefore.jwtKeyEnc

    const response = await request(
      'POST',
      `/api/v1/backend/me/rotate-jwt-key?account_id=${createdOtherBackend.id}`,
      { token: backendToken, body: { account_id: createdOtherBackend.id } },
    )
    expect((await bodyOf(response)).code).toBe(ErrorCode.OK)

    const otherAfter = await orm.em.fork().findOneOrFail(BackendProfile, {
      account: createdOtherBackend.id,
    })
    expect(otherAfter.jwtKeyEnc).toBe(otherEncBefore)
  })
})

describe('后端自助接口 RBAC', () => {
  test('admin / service 访问 → 40301', async () => {
    const cases: Array<{ method: string; path: string; token: string }> = [
      { method: 'GET', path: '/api/v1/backend/me', token: adminToken },
      { method: 'GET', path: '/api/v1/backend/me', token: serviceToken },
      {
        method: 'POST',
        path: '/api/v1/backend/me/rotate-jwt-key',
        token: adminToken,
      },
      {
        method: 'POST',
        path: '/api/v1/backend/me/rotate-push-key',
        token: serviceToken,
      },
    ]

    for (const item of cases) {
      const response = await request(item.method, item.path, {
        token: item.token,
      })
      const body = await bodyOf(response)
      expect(response.status).toBe(403)
      expect(body.code).toBe(ErrorCode.FORBIDDEN)
    }
  })

  test('无 token → 40101', async () => {
    const response = await request('GET', '/api/v1/backend/me')
    const body = await bodyOf(response)
    expect(response.status).toBe(401)
    expect(body.code).toBe(ErrorCode.UNAUTHORIZED)
  })
})
