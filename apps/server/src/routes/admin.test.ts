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
  type CreateBackendResponse,
  type CreateServiceResponse,
} from '@gws/shared'
import { app } from '../app'
import { decryptSecret } from '../utils/crypto'
import { signAccessToken } from '../utils/jwt'
import { maskJwtKey, maskPushKey } from '../utils/mask'
import { hashPassword, verifyPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `admin_actor_${suffix}`
const backendActorUsername = `admin_backend_actor_${suffix}`
const serviceActorUsername = `admin_service_actor_${suffix}`
const backendName = `admin_backend_${suffix}`
const backendName2 = `admin_backend2_${suffix}`
const serviceName = `admin_service_${suffix}`
const duplicateName = backendName
const targetUsernames = [backendName, backendName2, serviceName]
const allUsernames = [
  adminUsername,
  backendActorUsername,
  serviceActorUsername,
  ...targetUsernames,
]

const ACTOR_PASSWORD = 'ActorPassw0rd!123'

let orm: GwsOrm
let adminUser: Account
let backendActor: Account
let serviceActor: Account
const actorIds: number[] = []
const createdBackends: CreateBackendResponse[] = []
let createdService: CreateServiceResponse | null = null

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

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('管理员创建接口集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  adminUser = await createActor(adminUsername, Role.Admin)
  backendActor = await createActor(backendActorUsername, Role.Backend)
  serviceActor = await createActor(serviceActorUsername, Role.Service)

  const em = orm.em.fork()
  em.persist([adminUser, backendActor, serviceActor])
  await em.flush()
  actorIds.push(adminUser.id, backendActor.id, serviceActor.id)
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
  // 先删除被创建的目标账号（backend_profiles 级联删除），再删除引用它们的创建人。
  await em.nativeDelete(Account, { username: { $in: targetUsernames } })
  if (actorIds.length > 0) {
    await em.nativeDelete(Account, { id: { $in: actorIds } })
  }
}, 30_000)

async function postJson(
  path: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  return app.request(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

async function bodyOf(response: Response): Promise<ApiBody> {
  return (await response.json()) as ApiBody
}

function tokenFor(account: Account): Promise<string> {
  return signAccessToken({
    id: account.id,
    username: account.username,
    role: account.role,
  })
}

describe('POST /api/v1/admin/backends', () => {
  test('管理员创建后端账号 → 一次性返回明文凭证', async () => {
    const response = await postJson(
      '/api/v1/admin/backends',
      { username: backendName, notify_url: 'https://api.example.com/webhook/notify' },
      await tokenFor(adminUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as CreateBackendResponse
    expect(data.id).toBeGreaterThan(0)
    expect(data.username).toBe(backendName)
    expect(data.backend_id).toMatch(/^bk_[0-9a-f]{12}$/)
    expect(data.notify_url).toBe('https://api.example.com/webhook/notify')
    expect(data.initial_password).toHaveLength(16)
    expect(data.jwt_key).toMatch(/^jk_/)
    expect(data.push_key).toMatch(/^pk_/)

    const raw = JSON.stringify(body)
    expect(raw).not.toContain('password_hash')
    expect(raw).not.toContain('jwt_key_enc')
    expect(raw).not.toContain('push_key_enc')

    createdBackends.push(data)
  })

  test('数据库只存哈希 / 密文，掩码与明文末 4 位一致', async () => {
    const created = createdBackends[0]
    expect(created).toBeDefined()

    const em = orm.em.fork()
    const account = await em.findOneOrFail(Account, { id: created!.id })
    expect(account.username).toBe(backendName)
    expect(account.role).toBe(Role.Backend)
    expect(account.status).toBe(AccountStatus.Active)
    expect(account.mustChangePassword).toBe(true)
    expect(account.createdBy?.id).toBe(adminUser.id)
    expect(account.passwordHash.startsWith('$argon2')).toBe(true)
    expect(account.passwordHash).not.toBe(created!.initial_password)
    expect(await verifyPassword(created!.initial_password, account.passwordHash)).toBe(true)

    const profile = await em.findOneOrFail(BackendProfile, { account: account.id })
    expect(profile.backendId).toBe(created!.backend_id)
    expect(profile.notifyUrl).toBe(created!.notify_url)
    expect(profile.jwtKeyEnc).not.toBe(created!.jwt_key)
    expect(profile.pushKeyEnc).not.toBe(created!.push_key)
    expect(profile.jwtKeyMask).toBe(maskJwtKey(created!.jwt_key))
    expect(profile.pushKeyMask).toBe(maskPushKey(created!.push_key))
    expect(await decryptSecret(profile.jwtKeyEnc)).toBe(created!.jwt_key)
    expect(await decryptSecret(profile.pushKeyEnc)).toBe(created!.push_key)
    expect(typeof profile.jwtKeyUpdatedAt).toBe('number')
    expect(typeof profile.pushKeyUpdatedAt).toBe('number')
  })

  test('重复用户名 → 40901，且不产生第二条账号', async () => {
    const before = await orm.em.fork().count(Account, { username: duplicateName })
    const response = await postJson(
      '/api/v1/admin/backends',
      { username: duplicateName, notify_url: 'https://api.example.com/other' },
      await tokenFor(adminUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(409)
    expect(body.code).toBe(ErrorCode.CONFLICT)
    expect(body.data).toBeNull()
    const after = await orm.em.fork().count(Account, { username: duplicateName })
    expect(after).toBe(before)
  })

  test('notify_url 非法 → 40001', async () => {
    const response = await postJson(
      '/api/v1/admin/backends',
      { username: `admin_badurl_${suffix}`, notify_url: 'http://localhost/hook' },
      await tokenFor(adminUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
    expect(body.data).toBeNull()
  })

  test('再次创建后端账号：凭证互不相同（随机性冒烟）', async () => {
    const response = await postJson(
      '/api/v1/admin/backends',
      { username: backendName2, notify_url: 'https://api2.example.com/hook' },
      await tokenFor(adminUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    const data = body.data as CreateBackendResponse
    const first = createdBackends[0]!

    expect(data.id).not.toBe(first.id)
    expect(data.initial_password).not.toBe(first.initial_password)
    expect(data.jwt_key).not.toBe(first.jwt_key)
    expect(data.push_key).not.toBe(first.push_key)
    expect(data.backend_id).not.toBe(first.backend_id)

    createdBackends.push(data)
  })
})

describe('POST /api/v1/admin/services', () => {
  test('管理员创建服务账号 → 一次性返回明文密码', async () => {
    const response = await postJson(
      '/api/v1/admin/services',
      { username: serviceName },
      await tokenFor(adminUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)

    const data = body.data as CreateServiceResponse
    expect(data.id).toBeGreaterThan(0)
    expect(data.username).toBe(serviceName)
    expect(data.initial_password).toHaveLength(16)
    expect(JSON.stringify(body)).not.toContain('password_hash')

    createdService = data
  })

  test('服务账号只存哈希，且无 backend_profile', async () => {
    expect(createdService).not.toBeNull()

    const em = orm.em.fork()
    const account = await em.findOneOrFail(Account, { id: createdService!.id })
    expect(account.role).toBe(Role.Service)
    expect(account.status).toBe(AccountStatus.Active)
    expect(account.mustChangePassword).toBe(true)
    expect(account.createdBy?.id).toBe(adminUser.id)
    expect(account.passwordHash.startsWith('$argon2')).toBe(true)
    expect(await verifyPassword(createdService!.initial_password, account.passwordHash)).toBe(
      true,
    )

    const profile = await em.findOne(BackendProfile, { account: account.id })
    expect(profile).toBeNull()

    // 两个账号的初始密码随机且互不相同。
    expect(createdService!.initial_password).not.toBe(
      createdBackends[0]!.initial_password,
    )
  })
})

describe('管理员接口 RBAC', () => {
  test('backend 调用管理员创建接口 → 40301', async () => {
    const response = await postJson(
      '/api/v1/admin/backends',
      { username: `rbac_backend_${suffix}`, notify_url: 'https://api.example.com/x' },
      await tokenFor(backendActor),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(403)
    expect(body.code).toBe(ErrorCode.FORBIDDEN)
  })

  test('service 调用管理员创建接口 → 40301', async () => {
    const response = await postJson(
      '/api/v1/admin/services',
      { username: `rbac_service_${suffix}` },
      await tokenFor(serviceActor),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(403)
    expect(body.code).toBe(ErrorCode.FORBIDDEN)
  })

  test('无 token 调用管理员接口 → 40101', async () => {
    const response = await postJson('/api/v1/admin/services', {
      username: `rbac_anon_${suffix}`,
    })
    const body = await bodyOf(response)

    expect(response.status).toBe(401)
    expect(body.code).toBe(ErrorCode.UNAUTHORIZED)
  })
})

describe('审计记录', () => {
  test('创建后端/服务各写入一条审计，detail 无明文', async () => {
    const em = orm.em.fork()
    const logs = await em.find(AuditLog, {
      targetUsername: { $in: targetUsernames },
    })

    const backendLogs = logs.filter(
      (log) =>
        log.action === AuditAction.CreateBackend &&
        (log.targetUsername === backendName || log.targetUsername === backendName2),
    )
    const serviceLogs = logs.filter(
      (log) =>
        log.action === AuditAction.CreateService && log.targetUsername === serviceName,
    )

    expect(backendLogs).toHaveLength(2)
    expect(serviceLogs).toHaveLength(1)

    for (const log of backendLogs) {
      expect(log.actor.id).toBe(adminUser.id)
      expect(log.actorUsername).toBe(adminUsername)
      expect(log.actorRole).toBe(Role.Admin)
      expect(typeof log.detail?.backend_id).toBe('string')
      expect(typeof log.detail?.notify_url).toBe('string')
    }

    expect(serviceLogs[0]!.actor.id).toBe(adminUser.id)
    expect(serviceLogs[0]!.detail ?? null).toBeNull()

    const secretValues = [
      createdBackends[0]!.initial_password,
      createdBackends[0]!.jwt_key,
      createdBackends[0]!.push_key,
      createdBackends[1]!.initial_password,
      createdBackends[1]!.jwt_key,
      createdBackends[1]!.push_key,
      createdService!.initial_password,
    ]
    const raw = JSON.stringify(logs.map((log) => log.detail))
    for (const secret of secretValues) {
      expect(raw).not.toContain(secret)
    }

    const rows = await em.getConnection().execute<{ detail: unknown }[]>(
      'select detail from audit_logs where target_username = ?',
      [backendName],
    )
    expect(rows).toHaveLength(1)
    const rawDetail = JSON.stringify(rows[0]!.detail)
    expect(rawDetail).not.toContain(createdBackends[0]!.jwt_key)
    expect(rawDetail).not.toContain(createdBackends[0]!.push_key)
    expect(rawDetail).not.toContain(createdBackends[0]!.initial_password)
  })
})
