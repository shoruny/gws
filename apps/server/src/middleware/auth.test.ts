import { describe, expect, test } from 'bun:test'
import { AccountStatus, ErrorCode, Role } from '@gws/shared'
import { Hono } from 'hono'
import { signAccessToken } from '../utils/jwt'
import { ok } from '../utils/response'
import { auth, type AuthAccount, type AuthOptions } from './auth'
import { errorHandler } from './error-handler'
import type { AppEnv } from './request-logger'
import { requireRole } from './rbac'

const TEST_SECRET = 'test-jwt-secret-with-at-least-32-characters'
const WRONG_SECRET = 'another-jwt-secret-with-at-least-32-chars'

const activeAdmin: AuthAccount = {
  id: 1,
  username: 'admin',
  role: Role.Admin,
  status: AccountStatus.Active,
}
const activeBackend: AuthAccount = {
  id: 2,
  username: 'backend01',
  role: Role.Backend,
  status: AccountStatus.Active,
}
const activeService: AuthAccount = {
  id: 3,
  username: 'service01',
  role: Role.Service,
  status: AccountStatus.Active,
}
const disabledBackend: AuthAccount = {
  id: 4,
  username: 'backend-disabled',
  role: Role.Backend,
  status: AccountStatus.Disabled,
}

function createApp(accounts: AuthAccount[], options: AuthOptions = {}) {
  const byId = new Map(accounts.map((account) => [account.id, account]))
  const loadAccount = options.loadAccount ?? (async (id: number) => byId.get(id) ?? null)
  const guard = auth({ secret: TEST_SECRET, loadAccount })

  const app = new Hono<AppEnv>()
  app.onError(errorHandler)
  app.get('/protected', guard, (c) => c.json(ok({ user: c.get('user') })))
  app.get('/admin', guard, requireRole(Role.Admin), (c) => c.json(ok({ scope: 'admin' })))
  app.get(
    '/service',
    guard,
    requireRole(Role.Admin, Role.Service),
    (c) => c.json(ok({ scope: 'service-or-admin' })),
  )
  return app
}

function tokenFor(
  account: Pick<AuthAccount, 'id' | 'username' | 'role'>,
  options: { secret?: string; ttl?: string | number; now?: number } = {},
): Promise<string> {
  return signAccessToken(
    { id: account.id, username: account.username, role: account.role },
    { secret: TEST_SECRET, ...options },
  )
}

function get(app: Hono<AppEnv>, path: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {}
  if (token !== undefined) headers.authorization = `Bearer ${token}`
  return Promise.resolve(app.request(path, { headers }))
}

async function bodyOf(response: Response): Promise<{ code: number; message: string; data: unknown }> {
  return (await response.json()) as { code: number; message: string; data: unknown }
}

const ACCOUNTS = [activeAdmin, activeBackend, activeService, disabledBackend]

describe('auth middleware', () => {
  test('无 token → 40101', async () => {
    const response = await get(createApp(ACCOUNTS), '/protected')
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('Authorization 格式不是 Bearer → 40101', async () => {
    const app = createApp(ACCOUNTS)
    const response = await app.request('/protected', {
      headers: { authorization: 'Basic abc123' },
    })
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('伪造签名 token → 40101', async () => {
    const token = await tokenFor(activeAdmin, { secret: WRONG_SECRET })
    const response = await get(createApp(ACCOUNTS), '/protected', token)
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('过期 token → 40101', async () => {
    const token = await tokenFor(activeAdmin, {
      ttl: 60,
      now: Date.now() - 60 * 60 * 1000,
    })
    const response = await get(createApp(ACCOUNTS), '/protected', token)
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('篡改 token → 40101', async () => {
    const token = await tokenFor(activeAdmin)
    const tampered = `${token.slice(0, -3)}abc`
    const response = await get(createApp(ACCOUNTS), '/protected', tampered)
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('账号不存在 → 40101', async () => {
    const token = await tokenFor({ id: 999, username: 'ghost', role: Role.Admin })
    const response = await get(createApp(ACCOUNTS), '/protected', token)
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).code).toBe(ErrorCode.UNAUTHORIZED)
  })

  test('有效 token → 注入 user 并放行', async () => {
    const token = await tokenFor(activeBackend)
    const response = await get(createApp(ACCOUNTS), '/protected', token)
    expect(response.status).toBe(200)
    const body = await bodyOf(response)
    expect(body.code).toBe(ErrorCode.OK)
    expect(body.data).toEqual({ user: { id: 2, username: 'backend01', role: Role.Backend } })
  })

  test('数据库角色覆盖 token 中的角色声明', async () => {
    // token 自称 admin，但数据库中的账号是 backend。
    const token = await tokenFor({ id: 2, username: 'backend01', role: Role.Admin })
    const response = await get(createApp(ACCOUNTS), '/admin', token)
    expect(response.status).toBe(403)
    expect((await bodyOf(response)).code).toBe(ErrorCode.FORBIDDEN)
  })

  test('禁用账号 token → 42301', async () => {
    const token = await tokenFor(disabledBackend)
    const response = await get(createApp(ACCOUNTS), '/protected', token)
    expect(response.status).toBe(423)
    expect((await bodyOf(response)).code).toBe(ErrorCode.ACCOUNT_DISABLED)
  })
})

describe('rbac middleware', () => {
  test('角色不匹配 → 40301', async () => {
    const token = await tokenFor(activeBackend)
    const response = await get(createApp(ACCOUNTS), '/admin', token)
    expect(response.status).toBe(403)
    expect((await bodyOf(response)).code).toBe(ErrorCode.FORBIDDEN)
  })

  test('管理员访问服务接口 → 放行（设计文档 4.5）', async () => {
    const token = await tokenFor(activeAdmin)
    const response = await get(createApp(ACCOUNTS), '/service', token)
    expect(response.status).toBe(200)
    expect((await bodyOf(response)).data).toEqual({ scope: 'service-or-admin' })
  })

  test('服务账号访问服务接口 → 放行', async () => {
    const token = await tokenFor(activeService)
    const response = await get(createApp(ACCOUNTS), '/service', token)
    expect(response.status).toBe(200)
    expect((await bodyOf(response)).data).toEqual({ scope: 'service-or-admin' })
  })

  test('服务账号访问管理员接口 → 40301', async () => {
    const token = await tokenFor(activeService)
    const response = await get(createApp(ACCOUNTS), '/admin', token)
    expect(response.status).toBe(403)
    expect((await bodyOf(response)).code).toBe(ErrorCode.FORBIDDEN)
  })
})
