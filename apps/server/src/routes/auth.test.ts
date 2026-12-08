import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Account, AuditLog, initORM, type GwsOrm } from '@gws/db'
import { AccountStatus, AuditAction, ErrorCode, Role } from '@gws/shared'
import { app } from '../app'
import { signAccessToken } from '../utils/jwt'
import { hashPassword, verifyPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const loginUsername = `auth_login_${suffix}`
const disabledUsername = `auth_disabled_${suffix}`
const meUsername = `auth_me_${suffix}`
const changeUsername = `auth_change_${suffix}`
const allUsernames = [loginUsername, disabledUsername, meUsername, changeUsername]

const LOGIN_PASSWORD = 'LoginPassw0rd!23'
const CHANGE_OLD_PASSWORD = 'OldPassw0rd!2345'
const CHANGE_NEW_PASSWORD = 'NewPassw0rd!6789'

let orm: GwsOrm
const createdAccountIds: number[] = []
let loginUser: Account
let disabledUser: Account
let meUser: Account
let changeUser: Account

interface ApiBody {
  code: number
  message: string
  data: unknown
}

async function createAccount(input: {
  username: string
  role: Role
  status?: AccountStatus
  password: string
  mustChangePassword?: boolean
}): Promise<Account> {
  const account = new Account()
  account.username = input.username
  account.passwordHash = await hashPassword(input.password)
  account.role = input.role
  account.status = input.status ?? AccountStatus.Active
  account.mustChangePassword = input.mustChangePassword ?? false
  return account
}

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('认证接口集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  loginUser = await createAccount({
    username: loginUsername,
    role: Role.Backend,
    password: LOGIN_PASSWORD,
  })
  disabledUser = await createAccount({
    username: disabledUsername,
    role: Role.Backend,
    status: AccountStatus.Disabled,
    password: LOGIN_PASSWORD,
  })
  meUser = await createAccount({
    username: meUsername,
    role: Role.Admin,
    password: LOGIN_PASSWORD,
    mustChangePassword: true,
  })
  changeUser = await createAccount({
    username: changeUsername,
    role: Role.Backend,
    password: CHANGE_OLD_PASSWORD,
    mustChangePassword: true,
  })

  const em = orm.em.fork()
  em.persist([loginUser, disabledUser, meUser, changeUser])
  await em.flush()
  createdAccountIds.push(loginUser.id, disabledUser.id, meUser.id, changeUser.id)
}, 30_000)

afterAll(async () => {
  if (!orm) return

  const em = orm.em.fork()
  await em.nativeDelete(AuditLog, {
    $or: [
      { targetUsername: { $in: allUsernames } },
      { actorUsername: { $in: allUsernames } },
    ],
  })
  if (createdAccountIds.length > 0) {
    await em.nativeDelete(Account, { id: { $in: createdAccountIds } })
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

async function getJson(path: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return app.request(path, { headers })
}

async function bodyOf(response: Response): Promise<ApiBody> {
  return (await response.json()) as ApiBody
}

async function tokenFor(account: Account): Promise<string> {
  return signAccessToken({
    id: account.id,
    username: account.username,
    role: account.role,
  })
}

describe('POST /api/v1/auth/login', () => {
  test('正确凭据 → 200 且返回 token 与用户信息', async () => {
    const response = await postJson('/api/v1/auth/login', {
      username: loginUsername,
      password: LOGIN_PASSWORD,
    })
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)
    const data = body.data as {
      access_token: string
      user: { id: number; username: string; role: Role }
    }
    expect(typeof data.access_token).toBe('string')
    expect(data.access_token.length).toBeGreaterThan(0)
    expect(data.user).toEqual({
      id: loginUser.id,
      username: loginUsername,
      role: Role.Backend,
    })
    expect(JSON.stringify(body)).not.toContain(LOGIN_PASSWORD)
  })

  test('错误密码 → 40102', async () => {
    const response = await postJson('/api/v1/auth/login', {
      username: loginUsername,
      password: 'WrongPassword!123',
    })
    const body = await bodyOf(response)

    expect(response.status).toBe(401)
    expect(body.code).toBe(ErrorCode.INVALID_CREDENTIALS)
    expect(body.data).toBeNull()
  })

  test('不存在的用户名同样返回 40102（不区分原因）', async () => {
    const response = await postJson('/api/v1/auth/login', {
      username: `no_such_${suffix}`,
      password: LOGIN_PASSWORD,
    })
    const body = await bodyOf(response)

    expect(response.status).toBe(401)
    expect(body.code).toBe(ErrorCode.INVALID_CREDENTIALS)
  })

  test('禁用账号（密码正确）→ 42301', async () => {
    const response = await postJson('/api/v1/auth/login', {
      username: disabledUsername,
      password: LOGIN_PASSWORD,
    })
    const body = await bodyOf(response)

    expect(response.status).toBe(423)
    expect(body.code).toBe(ErrorCode.ACCOUNT_DISABLED)
    expect(body.data).toBeNull()
  })

  test('缺少字段 → 40001', async () => {
    const response = await postJson('/api/v1/auth/login', { username: loginUsername })
    const body = await bodyOf(response)

    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
  })
})

describe('GET /api/v1/auth/me', () => {
  test('无 token → 40101', async () => {
    const response = await getJson('/api/v1/auth/me')
    const body = await bodyOf(response)

    expect(response.status).toBe(401)
    expect(body.code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('有效 token → 200 且返回 must_change_password', async () => {
    const response = await getJson('/api/v1/auth/me', await tokenFor(meUser))
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)
    expect(body.data).toEqual({
      id: meUser.id,
      username: meUsername,
      role: Role.Admin,
      must_change_password: true,
    })
    expect(JSON.stringify(body)).not.toContain('password_hash')
  })
})

describe('POST /api/v1/auth/change-password', () => {
  test('新密码不足 12 位 → 40001', async () => {
    const response = await postJson(
      '/api/v1/auth/change-password',
      { old_password: CHANGE_OLD_PASSWORD, new_password: 'Short1!abc' },
      await tokenFor(changeUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
  })

  test('旧密码错误 → 40001', async () => {
    const response = await postJson(
      '/api/v1/auth/change-password',
      { old_password: 'NotTheOldPassword1', new_password: CHANGE_NEW_PASSWORD },
      await tokenFor(changeUser),
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(400)
    expect(body.code).toBe(ErrorCode.BAD_REQUEST)
  })

  test('改密成功：旧密码失效、新密码可登录、审计落库', async () => {
    const token = await tokenFor(changeUser)
    const response = await postJson(
      '/api/v1/auth/change-password',
      { old_password: CHANGE_OLD_PASSWORD, new_password: CHANGE_NEW_PASSWORD },
      token,
    )
    const body = await bodyOf(response)

    expect(response.status).toBe(200)
    expect(body.code).toBe(ErrorCode.OK)
    expect(JSON.stringify(body)).not.toContain(CHANGE_NEW_PASSWORD)

    const oldLogin = await postJson('/api/v1/auth/login', {
      username: changeUsername,
      password: CHANGE_OLD_PASSWORD,
    })
    expect(oldLogin.status).toBe(401)
    expect((await bodyOf(oldLogin)).code).toBe(ErrorCode.INVALID_CREDENTIALS)

    const newLogin = await postJson('/api/v1/auth/login', {
      username: changeUsername,
      password: CHANGE_NEW_PASSWORD,
    })
    expect(newLogin.status).toBe(200)
    expect((await bodyOf(newLogin)).code).toBe(ErrorCode.OK)

    const em = orm.em.fork()
    const saved = await em.findOneOrFail(Account, { id: changeUser.id })
    expect(saved.mustChangePassword).toBe(false)
    expect(await verifyPassword(CHANGE_NEW_PASSWORD, saved.passwordHash)).toBe(true)
    expect(await verifyPassword(CHANGE_OLD_PASSWORD, saved.passwordHash)).toBe(false)

    const logs = await em.find(AuditLog, {
      action: AuditAction.ChangePassword,
      targetAccount: changeUser.id,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]!.actorUsername).toBe(changeUsername)
    expect(logs[0]!.actorRole).toBe(Role.Backend)
    expect(logs[0]!.targetUsername).toBe(changeUsername)
    expect(logs[0]!.detail ?? null).toBeNull()
    expect(logs[0]!.createdAt).toBeGreaterThan(0)
  })
})
