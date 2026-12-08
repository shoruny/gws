#!/usr/bin/env bun
/**
 * S19 — API 端到端验证脚本。
 *
 * 该脚本对“正在运行的 server”发起真实 HTTP 请求，回归完整权限矩阵与一次性明文原则：
 *   登录 → 创建 backend/service → 列表掩码 → 后端 me / 自助轮换 →
 *   admin 代轮换（D12）→ 服务列表零密钥 → 审计三角色范围 →
 *   重置密码 → 改密 → 禁用后登录失败。
 *
 * 运行方式（默认自动启动一个隔离的 server 实例）：
 *   bun run test:e2e
 *
 * 可选环境变量：
 *   E2E_BASE_URL      复用已运行的 server（必须与当前 @gws/config 指向同一数据库）
 *   E2E_START_TIMEOUT server 启动等待毫秒数，默认 30000
 *   E2E_VERBOSE=1     透传自动启动的 server 的 stderr（默认静默）
 *
 * 测试数据使用随机后缀 + 时间窗隔离，结束后自动清理本次创建的管理员/账号/审计，
 * 因此可以直接在开发库上重复执行，不需要清空共享数据库。
 */

import 'reflect-metadata'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '@gws/config'
import { Account, AuditLog, initORM, type GwsOrm } from '@gws/db'
import {
  AccountStatus,
  AuditAction,
  ErrorCode,
  Role,
  type AdminAccountListResponse,
  type AuditLogListResponse,
  type BackendMeResponse,
  type CreateBackendResponse,
  type CreateServiceResponse,
  type LoginResponse,
  type MeResponse,
  type ResetPasswordResponse,
  type RotateJwtKeyResponse,
  type RotatePushKeyResponse,
  type ServiceBackendListResponse,
} from '@gws/shared'
import { maskJwtKey, maskPushKey } from '../src/utils/mask'
import { generatePassword, hashPassword } from '../src/utils/password'

// ---------------------------------------------------------------------------
// 基础状态
// ---------------------------------------------------------------------------

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `e2e_admin_${suffix}`
const backendUsername = `e2e_backend_${suffix}`
const serviceUsername = `e2e_service_${suffix}`
const allUsernames = [adminUsername, backendUsername, serviceUsername]
const notifyUrl = 'https://api.example.com/gws/e2e-webhook'

const adminPassword = generatePassword()
let changedBackendPassword = generatePassword()
while (changedBackendPassword === adminPassword) {
  changedBackendPassword = generatePassword()
}

let orm: GwsOrm | null = null
let child: ReturnType<typeof Bun.spawn> | null = null
let baseUrl = ''

// ---------------------------------------------------------------------------
// 断言 / 结果统计
// ---------------------------------------------------------------------------

let passCount = 0
let failCount = 0

class AbortE2e extends Error {
  constructor(readonly checkName: string) {
    super(checkName)
    this.name = 'AbortE2e'
  }
}

function check(name: string, ok: boolean, detail?: string): boolean {
  if (ok) {
    passCount += 1
    console.log(`  ✓ ${name}`)
  } else {
    failCount += 1
    console.log(`  ✗ ${name}${detail ? ` (${detail})` : ''}`)
  }
  return ok
}

function mustCheck(name: string, ok: boolean, detail?: string): void {
  if (!check(name, ok, detail)) throw new AbortE2e(name)
}

function checkEqual(name: string, actual: unknown, expected: unknown): boolean {
  return check(
    name,
    Object.is(actual, expected),
    Object.is(actual, expected) ? undefined : `expected=${String(expected)} actual=${String(actual)}`,
  )
}

function containsSecret(raw: string, secrets: string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && raw.includes(secret))
}

// ---------------------------------------------------------------------------
// HTTP 客户端
// ---------------------------------------------------------------------------

interface ApiEnvelope<T> {
  code: number
  message: string
  data: T
}

interface ApiResult<T> {
  status: number
  body: ApiEnvelope<T>
  raw: string
}

interface CallOptions {
  token?: string
  body?: unknown
}

async function call<T>(
  _label: string,
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'

  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  const raw = await response.text()

  let body: ApiEnvelope<T>
  try {
    body = JSON.parse(raw) as ApiEnvelope<T>
  } catch {
    body = { code: -1, message: '响应不是合法 JSON', data: null as T }
  }

  return { status: response.status, body, raw }
}

function expectOk(label: string, result: ApiResult<unknown>): boolean {
  return check(
    `${label} · HTTP 200 / code 0`,
    result.status === 200 && result.body.code === ErrorCode.OK,
    `status=${result.status} code=${result.body.code} message=${result.body.message}`,
  )
}

function mustOk(label: string, result: ApiResult<unknown>): void {
  if (!expectOk(label, result)) throw new AbortE2e(label)
}

function expectError(
  label: string,
  result: ApiResult<unknown>,
  status: number,
  code: number,
): boolean {
  return check(
    `${label} · HTTP ${status} / code ${code}`,
    result.status === status && result.body.code === code,
    `status=${result.status} code=${result.body.code} message=${result.body.message}`,
  )
}

// ---------------------------------------------------------------------------
// server 启动 / 停止
// ---------------------------------------------------------------------------

async function getFreePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response('ok') })
  const port = probe.port
  await probe.stop(true)
  if (port === undefined) throw new Error('无法分配空闲端口')
  return port
}

async function isHealthy(url: string, proc: ReturnType<typeof Bun.spawn> | null): Promise<boolean> {
  if (proc && proc.exitCode !== null) return false

  try {
    const response = await fetch(`${url}/api/v1/health`, {
      signal: AbortSignal.timeout(2_000),
    })
    if (!response.ok) return false
    const body = (await response.json()) as { code?: number; data?: { db?: string } }
    return body.code === ErrorCode.OK && body.data?.db === 'up'
  } catch {
    return false
  }
}

async function waitForHealth(
  url: string,
  proc: ReturnType<typeof Bun.spawn> | null,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isHealthy(url, proc)) return true
    await Bun.sleep(250)
  }
  return false
}

async function startServer(): Promise<void> {
  const external = process.env.E2E_BASE_URL?.trim()
  const timeout = Number(process.env.E2E_START_TIMEOUT ?? '30000')
  const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 30_000

  if (external) {
    baseUrl = external.replace(/\/+$/, '')
    const healthy = await waitForHealth(baseUrl, null, timeoutMs)
    mustCheck(
      '外部 server 可访问且数据库正常（E2E_BASE_URL）',
      healthy,
      `${baseUrl}/api/v1/health`,
    )
    return
  }

  const port = await getFreePort()
  baseUrl = `http://127.0.0.1:${port}`
  console.log(`  · 未指定 E2E_BASE_URL，自动启动 server：${baseUrl}`)

  child = Bun.spawn({
    cmd: ['bun', '--preload', './scripts/e2e-resolver.ts', 'src/index.ts'],
    cwd: SERVER_DIR,
    env: { ...process.env, GWS_SERVER_PORT: String(port) },
    stdout: 'ignore',
    stderr: process.env.E2E_VERBOSE === '1' ? 'inherit' : 'ignore',
  })

  const healthy = await waitForHealth(baseUrl, child, timeoutMs)
  mustCheck(`自动启动 server 并等待数据库就绪（port ${port}）`, healthy)
}

async function stopServer(): Promise<void> {
  if (!child) return

  try {
    child.kill()
    await Promise.race([child.exited, Bun.sleep(3_000)])
    if (child.exitCode === null) child.kill(9)
  } catch {
    // 忽略停止失败，避免覆盖测试结果。
  }
}

// ---------------------------------------------------------------------------
// 数据库准备 / 清理
// ---------------------------------------------------------------------------

async function createE2eAdmin(): Promise<void> {
  if (!orm) throw new Error('数据库不可用')

  const em = orm.em.fork()
  const account = new Account()
  account.username = adminUsername
  account.passwordHash = await hashPassword(adminPassword)
  account.role = Role.Admin
  account.status = AccountStatus.Active
  account.mustChangePassword = false

  em.persist(account)
  await em.flush()

  mustCheck('创建 E2E 临时管理员账号', Number.isInteger(account.id) && account.id > 0)
}

async function cleanup(): Promise<void> {
  if (!orm) return

  try {
    const em = orm.em.fork()

    // 审计日志引用账号，必须先删；只删本次随机后缀相关记录。
    await em.nativeDelete(AuditLog, {
      $or: [
        { actorUsername: { $in: allUsernames } },
        { targetUsername: { $in: allUsernames } },
      ],
    })

    // 先删被创建账号，再删创建人，避免 created_by 外键阻塞。
    await em.nativeDelete(Account, {
      username: { $in: [backendUsername, serviceUsername] },
    })
    await em.nativeDelete(Account, { username: adminUsername })

    const remaining = await em.fork().count(Account, {
      username: { $in: allUsernames },
    })
    check('清理本次 E2E 账号与审计数据', remaining === 0, `remaining=${remaining}`)
  } catch (error) {
    check(
      '清理本次 E2E 账号与审计数据',
      false,
      error instanceof Error ? error.message : String(error),
    )
  }
}

// ---------------------------------------------------------------------------
// 测试主流程
// ---------------------------------------------------------------------------

async function runE2e(): Promise<void> {
  const config = loadConfig()
  console.log(`E2E 目标配置：port=${config.server.port} db=${new URL(config.database.url).host}`)
  console.log(`E2E 随机后缀：${suffix}`)

  orm = await initORM()
  if (!orm) {
    throw new Error('数据库连接不可用；请确认 DATABASE_URL 可访问并已执行 pnpm db:migrate')
  }

  await startServer()
  await createE2eAdmin()

  const auditStart = Date.now() - 1_000
  const endTime = (): number => Date.now() + 1_000

  // -------------------------------------------------------------------------
  // 1. 管理员登录
  // -------------------------------------------------------------------------
  const adminLogin = await call<LoginResponse>('管理员登录', 'POST', '/auth/login', {
    body: { username: adminUsername, password: adminPassword },
  })
  mustOk('管理员登录', adminLogin)
  const adminToken = adminLogin.body.data.access_token
  mustCheck('管理员登录返回 access_token', typeof adminToken === 'string' && adminToken.length > 0)
  checkEqual('管理员登录角色为 admin', adminLogin.body.data.user.role, Role.Admin)
  check('管理员登录响应不回显密码', !adminLogin.raw.includes(adminPassword))

  const adminMe = await call<MeResponse>('管理员 /auth/me', 'GET', '/auth/me', {
    token: adminToken,
  })
  mustOk('管理员 /auth/me', adminMe)
  checkEqual('管理员 /auth/me 用户名正确', adminMe.body.data.username, adminUsername)
  checkEqual('管理员 must_change_password=false', adminMe.body.data.must_change_password, false)

  // -------------------------------------------------------------------------
  // 2. 创建 backend / service
  // -------------------------------------------------------------------------
  const createBackend = await call<CreateBackendResponse>(
    '创建后端账号',
    'POST',
    '/admin/backends',
    {
      token: adminToken,
      body: { username: backendUsername, notify_url: notifyUrl },
    },
  )
  mustOk('创建后端账号', createBackend)
  const backend = createBackend.body.data
  mustCheck('创建后端账号返回 id', Number.isInteger(backend.id) && backend.id > 0)
  mustCheck(
    '创建后端账号返回 initial_password',
    typeof backend.initial_password === 'string' && backend.initial_password.length === 16,
  )
  mustCheck(
    '创建后端账号返回 jwt_key',
    typeof backend.jwt_key === 'string' && backend.jwt_key.startsWith('jk_'),
  )
  mustCheck(
    '创建后端账号返回 push_key',
    typeof backend.push_key === 'string' && backend.push_key.startsWith('pk_'),
  )
  checkEqual('创建后端账号用户名正确', backend.username, backendUsername)
  checkEqual('创建后端账号 notify_url 正确', backend.notify_url, notifyUrl)
  check('创建后端账号返回 backend_id', /^bk_[0-9a-f]{12}$/.test(backend.backend_id))
  check(
    '创建后端账号响应包含一次性明文凭证',
    [backend.initial_password, backend.jwt_key, backend.push_key].every((secret) =>
      createBackend.raw.includes(secret),
    ),
  )
  check(
    '创建后端账号响应不含哈希/密文',
    !createBackend.raw.includes('password_hash') &&
      !createBackend.raw.includes('jwt_key_enc') &&
      !createBackend.raw.includes('push_key_enc'),
  )

  const createService = await call<CreateServiceResponse>(
    '创建服务账号',
    'POST',
    '/admin/services',
    {
      token: adminToken,
      body: { username: serviceUsername },
    },
  )
  mustOk('创建服务账号', createService)
  const service = createService.body.data
  mustCheck('创建服务账号返回 id', Number.isInteger(service.id) && service.id > 0)
  mustCheck(
    '创建服务账号返回 initial_password',
    typeof service.initial_password === 'string' && service.initial_password.length === 16,
  )
  checkEqual('创建服务账号用户名正确', service.username, serviceUsername)
  check(
    '创建服务账号响应包含一次性明文密码',
    createService.raw.includes(service.initial_password),
  )

  // -------------------------------------------------------------------------
  // 3. 管理员列表：密钥只输出掩码
  // -------------------------------------------------------------------------
  const adminBackendList = await call<AdminAccountListResponse>(
    '管理员列表（backend）',
    'GET',
    `/admin/accounts?role=${Role.Backend}&keyword=${encodeURIComponent(backendUsername)}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('管理员列表（backend）', adminBackendList)
  checkEqual('管理员列表按用户名过滤 total=1', adminBackendList.body.data.total, 1)

  const backendItem = adminBackendList.body.data.items.find(
    (item) => item.username === backendUsername,
  )
  mustCheck('管理员列表包含新建后端账号', backendItem !== undefined)
  checkEqual('管理员列表 backend_id 正确', backendItem?.backend_id, backend.backend_id)
  checkEqual('管理员列表 jwt_key_mask 正确', backendItem?.jwt_key_mask, maskJwtKey(backend.jwt_key))
  checkEqual(
    '管理员列表 push_key_mask 正确',
    backendItem?.push_key_mask,
    maskPushKey(backend.push_key),
  )
  check(
    '管理员列表不含明文/密文/密码哈希',
    !containsSecret(adminBackendList.raw, [
      backend.initial_password,
      backend.jwt_key,
      backend.push_key,
    ]) &&
      !adminBackendList.raw.includes('jwt_key_enc') &&
      !adminBackendList.raw.includes('push_key_enc') &&
      !adminBackendList.raw.includes('password_hash'),
  )

  const adminServiceList = await call<AdminAccountListResponse>(
    '管理员列表（service）',
    'GET',
    `/admin/accounts?role=${Role.Service}&keyword=${encodeURIComponent(serviceUsername)}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('管理员列表（service）', adminServiceList)
  const serviceItem = adminServiceList.body.data.items.find(
    (item) => item.username === serviceUsername,
  )
  mustCheck('管理员列表包含新建服务账号', serviceItem !== undefined)
  check(
    '服务账号无任何密钥掩码字段',
    serviceItem !== undefined &&
      !('jwt_key_mask' in serviceItem) &&
      !('push_key_mask' in serviceItem),
  )

  // -------------------------------------------------------------------------
  // 4. 后端账号登录 / me / 自助轮换
  // -------------------------------------------------------------------------
  const backendLogin = await call<LoginResponse>('后端账号登录', 'POST', '/auth/login', {
    body: { username: backendUsername, password: backend.initial_password },
  })
  mustOk('后端账号登录', backendLogin)
  const backendToken = backendLogin.body.data.access_token
  checkEqual('后端账号登录角色为 backend', backendLogin.body.data.user.role, Role.Backend)

  const backendMe = await call<BackendMeResponse>('后端 /backend/me', 'GET', '/backend/me', {
    token: backendToken,
  })
  mustOk('后端 /backend/me', backendMe)
  checkEqual('后端 me backend_id 正确', backendMe.body.data.backend_id, backend.backend_id)
  checkEqual('后端 me notify_url 正确', backendMe.body.data.notify_url, notifyUrl)
  checkEqual('后端 me status=active', backendMe.body.data.status, AccountStatus.Active)
  checkEqual(
    '后端 me jwt_key_mask 正确',
    backendMe.body.data.jwt_key_mask,
    maskJwtKey(backend.jwt_key),
  )
  checkEqual(
    '后端 me push_key_mask 正确',
    backendMe.body.data.push_key_mask,
    maskPushKey(backend.push_key),
  )
  check(
    '后端 me 不含明文/密文/密码哈希',
    !containsSecret(backendMe.raw, [backend.initial_password, backend.jwt_key, backend.push_key]) &&
      !backendMe.raw.includes('jwt_key_enc') &&
      !backendMe.raw.includes('push_key_enc') &&
      !backendMe.raw.includes('password_hash'),
  )

  const selfJwt = await call<RotateJwtKeyResponse>(
    '后端自助轮换 JWT 密钥',
    'POST',
    '/backend/me/rotate-jwt-key',
    { token: backendToken },
  )
  mustOk('后端自助轮换 JWT 密钥', selfJwt)
  const selfJwtKey = selfJwt.body.data.jwt_key
  mustCheck(
    '自助轮换返回新的 jwt_key',
    typeof selfJwtKey === 'string' && selfJwtKey.startsWith('jk_'),
  )
  check('自助轮换 JWT 密钥与创建时不同', selfJwtKey !== backend.jwt_key)
  checkEqual('自助轮换 JWT 响应仅含 jwt_key', Object.keys(selfJwt.body.data).join(','), 'jwt_key')

  const meAfterSelfJwt = await call<BackendMeResponse>(
    '后端 me（自助轮换 JWT 后）',
    'GET',
    '/backend/me',
    { token: backendToken },
  )
  mustOk('后端 me（自助轮换 JWT 后）', meAfterSelfJwt)
  checkEqual(
    '自助轮换后 jwt_key_mask 已更新',
    meAfterSelfJwt.body.data.jwt_key_mask,
    maskJwtKey(selfJwtKey),
  )
  check('自助轮换后 me 不回显新密钥明文', !meAfterSelfJwt.raw.includes(selfJwtKey))

  const selfPush = await call<RotatePushKeyResponse>(
    '后端自助轮换 push 密钥',
    'POST',
    '/backend/me/rotate-push-key',
    { token: backendToken },
  )
  mustOk('后端自助轮换 push 密钥', selfPush)
  const selfPushKey = selfPush.body.data.push_key
  mustCheck(
    '自助轮换返回新的 push_key',
    typeof selfPushKey === 'string' && selfPushKey.startsWith('pk_'),
  )
  check('自助轮换 push 密钥与创建时不同', selfPushKey !== backend.push_key)
  checkEqual(
    '自助轮换 push 响应仅含 push_key',
    Object.keys(selfPush.body.data).join(','),
    'push_key',
  )

  const meAfterSelfPush = await call<BackendMeResponse>(
    '后端 me（自助轮换 push 后）',
    'GET',
    '/backend/me',
    { token: backendToken },
  )
  mustOk('后端 me（自助轮换 push 后）', meAfterSelfPush)
  checkEqual(
    '自助轮换后 push_key_mask 已更新',
    meAfterSelfPush.body.data.push_key_mask,
    maskPushKey(selfPushKey),
  )
  check('自助轮换后 me 不回显新 push 明文', !meAfterSelfPush.raw.includes(selfPushKey))

  // -------------------------------------------------------------------------
  // 5. 管理员代轮换（D12）
  // -------------------------------------------------------------------------
  const adminJwt = await call<RotateJwtKeyResponse>(
    '管理员代轮换 JWT 密钥',
    'POST',
    `/admin/backends/${backend.id}/rotate-jwt-key`,
    { token: adminToken },
  )
  mustOk('管理员代轮换 JWT 密钥', adminJwt)
  const adminJwtKey = adminJwt.body.data.jwt_key
  mustCheck(
    '管理员代轮换返回新的 jwt_key',
    typeof adminJwtKey === 'string' && adminJwtKey.startsWith('jk_'),
  )
  check('管理员代轮换 JWT 与自助轮换值不同', adminJwtKey !== selfJwtKey)

  const meAfterAdminJwt = await call<BackendMeResponse>(
    '后端 me（管理员代轮换 JWT 后）',
    'GET',
    '/backend/me',
    { token: backendToken },
  )
  mustOk('后端 me（管理员代轮换 JWT 后）', meAfterAdminJwt)
  checkEqual(
    '管理员代轮换后 jwt_key_mask 已更新',
    meAfterAdminJwt.body.data.jwt_key_mask,
    maskJwtKey(adminJwtKey),
  )
  check('管理员代轮换后 me 不回显新密钥明文', !meAfterAdminJwt.raw.includes(adminJwtKey))

  const adminPush = await call<RotatePushKeyResponse>(
    '管理员代轮换 push 密钥',
    'POST',
    `/admin/backends/${backend.id}/rotate-push-key`,
    { token: adminToken },
  )
  mustOk('管理员代轮换 push 密钥', adminPush)
  const adminPushKey = adminPush.body.data.push_key
  mustCheck(
    '管理员代轮换返回新的 push_key',
    typeof adminPushKey === 'string' && adminPushKey.startsWith('pk_'),
  )
  check('管理员代轮换 push 与自助轮换值不同', adminPushKey !== selfPushKey)

  const meAfterAdminPush = await call<BackendMeResponse>(
    '后端 me（管理员代轮换 push 后）',
    'GET',
    '/backend/me',
    { token: backendToken },
  )
  mustOk('后端 me（管理员代轮换 push 后）', meAfterAdminPush)
  checkEqual(
    '管理员代轮换后 push_key_mask 已更新',
    meAfterAdminPush.body.data.push_key_mask,
    maskPushKey(adminPushKey),
  )
  check('管理员代轮换后 me 不回显新 push 明文', !meAfterAdminPush.raw.includes(adminPushKey))

  const adminListAfterRotate = await call<AdminAccountListResponse>(
    '管理员列表（代轮换后）',
    'GET',
    `/admin/accounts?role=${Role.Backend}&keyword=${encodeURIComponent(backendUsername)}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('管理员列表（代轮换后）', adminListAfterRotate)
  const itemAfterRotate = adminListAfterRotate.body.data.items.find(
    (item) => item.username === backendUsername,
  )
  mustCheck('代轮换后管理员列表仍包含目标账号', itemAfterRotate !== undefined)
  checkEqual(
    '代轮换后管理员列表 jwt_key_mask 已更新',
    itemAfterRotate?.jwt_key_mask,
    maskJwtKey(adminJwtKey),
  )
  checkEqual(
    '代轮换后管理员列表 push_key_mask 已更新',
    itemAfterRotate?.push_key_mask,
    maskPushKey(adminPushKey),
  )

  const rotateServiceAsBackendTarget = await call<RotateJwtKeyResponse>(
    '管理员代轮换 service 账号（应 40401）',
    'POST',
    `/admin/backends/${service.id}/rotate-jwt-key`,
    { token: adminToken },
  )
  expectError(
    '管理员代轮换 service 账号',
    rotateServiceAsBackendTarget,
    404,
    ErrorCode.NOT_FOUND,
  )

  // -------------------------------------------------------------------------
  // 6. 服务账号登录 / 后端列表零密钥 / RBAC
  // -------------------------------------------------------------------------
  const serviceLogin = await call<LoginResponse>('服务账号登录', 'POST', '/auth/login', {
    body: { username: serviceUsername, password: service.initial_password },
  })
  mustOk('服务账号登录', serviceLogin)
  const serviceToken = serviceLogin.body.data.access_token
  checkEqual('服务账号登录角色为 service', serviceLogin.body.data.user.role, Role.Service)

  const serviceBackendList = await call<ServiceBackendListResponse>(
    '服务账号后端列表',
    'GET',
    `/service/backends?page=1&page_size=100&keyword=${encodeURIComponent(backendUsername)}`,
    { token: serviceToken },
  )
  mustOk('服务账号后端列表', serviceBackendList)
  checkEqual('服务账号后端列表 total=1', serviceBackendList.body.data.total, 1)

  const serviceBackendItem = serviceBackendList.body.data.items.find(
    (item) => item.username === backendUsername,
  )
  mustCheck('服务账号后端列表包含目标账号', serviceBackendItem !== undefined)
  checkEqual(
    '服务账号列表字段严格等于 DTO 白名单',
    Object.keys(serviceBackendItem ?? {}).sort().join(','),
    'backend_id,created_at,id,notify_url,status,username',
  )
  checkEqual('服务账号列表 backend_id 正确', serviceBackendItem?.backend_id, backend.backend_id)
  checkEqual('服务账号列表 notify_url 正确', serviceBackendItem?.notify_url, notifyUrl)
  checkEqual('服务账号列表 status=active', serviceBackendItem?.status, AccountStatus.Active)
  check(
    '服务账号接口零密钥（无 key/mask/enc/password/明文）',
    !containsSecret(serviceBackendList.raw, [
      backend.initial_password,
      backend.jwt_key,
      backend.push_key,
      selfJwtKey,
      selfPushKey,
      adminJwtKey,
      adminPushKey,
    ]) &&
      !serviceBackendList.raw.includes('jwt_key') &&
      !serviceBackendList.raw.includes('push_key') &&
      !serviceBackendList.raw.includes('_mask') &&
      !serviceBackendList.raw.includes('_enc') &&
      !serviceBackendList.raw.includes('password'),
  )

  const adminServiceBackendList = await call<ServiceBackendListResponse>(
    '管理员访问服务账号后端列表',
    'GET',
    `/service/backends?page=1&page_size=100&keyword=${encodeURIComponent(backendUsername)}`,
    { token: adminToken },
  )
  expectOk('管理员访问服务账号后端列表', adminServiceBackendList)

  const backendServiceBackendList = await call<ServiceBackendListResponse>(
    '后端账号访问服务账号后端列表（应 40301）',
    'GET',
    '/service/backends',
    { token: backendToken },
  )
  expectError('后端账号访问服务账号接口', backendServiceBackendList, 403, ErrorCode.FORBIDDEN)

  const anonymousServiceBackendList = await call<ServiceBackendListResponse>(
    '匿名访问服务账号后端列表（应 40101）',
    'GET',
    '/service/backends',
  )
  expectError(
    '匿名访问服务账号接口',
    anonymousServiceBackendList,
    401,
    ErrorCode.UNAUTHORIZED,
  )

  const backendCallsAdminRotate = await call<RotateJwtKeyResponse>(
    '后端账号调用管理员代轮换（应 40301）',
    'POST',
    `/admin/backends/${backend.id}/rotate-jwt-key`,
    { token: backendToken },
  )
  expectError(
    '后端账号调用管理员接口',
    backendCallsAdminRotate,
    403,
    ErrorCode.FORBIDDEN,
  )

  const serviceCallsAdminRotate = await call<RotateJwtKeyResponse>(
    '服务账号调用管理员代轮换（应 40301）',
    'POST',
    `/admin/backends/${backend.id}/rotate-jwt-key`,
    { token: serviceToken },
  )
  expectError(
    '服务账号调用管理员接口',
    serviceCallsAdminRotate,
    403,
    ErrorCode.FORBIDDEN,
  )

  // -------------------------------------------------------------------------
  // 7. 审计三角色数据范围（backend 仍为 active）
  // -------------------------------------------------------------------------
  const auditAdminScoped = await call<AuditLogListResponse>(
    '审计日志（admin + account_id）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&account_id=${backend.id}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('审计日志（admin + account_id）', auditAdminScoped)
  const scopedItems = auditAdminScoped.body.data.items
  checkEqual('管理员按账号过滤 total=5', auditAdminScoped.body.data.total, 5)
  check(
    '管理员按账号过滤仅返回 actor/target 匹配记录',
    scopedItems.every(
      (item) => item.actor_id === backend.id || item.target_account_id === backend.id,
    ),
  )
  checkEqual(
    '审计包含 CREATE_BACKEND ×1',
    scopedItems.filter((item) => item.action === AuditAction.CreateBackend).length,
    1,
  )
  checkEqual(
    '审计包含 ROTATE_JWT_KEY ×2',
    scopedItems.filter((item) => item.action === AuditAction.RotateJwtKey).length,
    2,
  )
  checkEqual(
    '审计包含 ROTATE_PUSH_KEY ×2',
    scopedItems.filter((item) => item.action === AuditAction.RotatePushKey).length,
    2,
  )

  const auditAdminAll = await call<AuditLogListResponse>(
    '审计日志（admin 全量）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('审计日志（admin 全量）', auditAdminAll)
  const allItems = auditAdminAll.body.data.items
  check(
    '管理员可见 CREATE_SERVICE',
    allItems.some(
      (item) =>
        item.action === AuditAction.CreateService &&
        item.target_account_id === service.id &&
        item.target_username === serviceUsername,
    ),
  )

  const auditService = await call<AuditLogListResponse>(
    '审计日志（service）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&page=1&page_size=100`,
    { token: serviceToken },
  )
  mustOk('审计日志（service）', auditService)
  const serviceItems = auditService.body.data.items
  const adminIds = new Set(allItems.map((item) => item.id))
  const serviceIds = new Set(serviceItems.map((item) => item.id))
  check(
    '服务账号可见全部审计记录',
    adminIds.size === serviceIds.size &&
      [...adminIds].every((id) => serviceIds.has(id)),
  )

  const auditBackend = await call<AuditLogListResponse>(
    '审计日志（backend）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&page=1&page_size=100`,
    { token: backendToken },
  )
  mustOk('审计日志（backend）', auditBackend)
  const backendAuditItems = auditBackend.body.data.items
  check(
    '后端账号仅可见与自己相关的审计',
    backendAuditItems.every(
      (item) => item.actor_id === backend.id || item.target_account_id === backend.id,
    ),
  )
  const backendAuditIds = new Set(backendAuditItems.map((item) => item.id))
  check(
    '后端账号可见集合与管理员 account_id 过滤一致',
    backendAuditIds.size === scopedItems.length &&
      scopedItems.every((item) => backendAuditIds.has(item.id)),
  )

  const serviceAuditWithAccountId = await call<AuditLogListResponse>(
    'service 传 account_id（应 40001）',
    'GET',
    `/audit-logs?account_id=${backend.id}`,
    { token: serviceToken },
  )
  expectError(
    '非 admin 使用 account_id',
    serviceAuditWithAccountId,
    400,
    ErrorCode.BAD_REQUEST,
  )

  const backendAuditWithAccountId = await call<AuditLogListResponse>(
    'backend 传 account_id（应 40001）',
    'GET',
    `/audit-logs?account_id=${backend.id}`,
    { token: backendToken },
  )
  expectError(
    'backend 使用 account_id',
    backendAuditWithAccountId,
    400,
    ErrorCode.BAD_REQUEST,
  )

  // -------------------------------------------------------------------------
  // 8. 重置密码 → 改密 → 禁用
  // -------------------------------------------------------------------------
  const resetPassword = await call<ResetPasswordResponse>(
    '管理员重置后端账号密码',
    'POST',
    `/admin/accounts/${backend.id}/reset-password`,
    { token: adminToken },
  )
  mustOk('管理员重置后端账号密码', resetPassword)
  const resetPasswordValue = resetPassword.body.data.initial_password
  mustCheck(
    '重置密码返回新的 16 位密码',
    typeof resetPasswordValue === 'string' && resetPasswordValue.length === 16,
  )
  check('重置密码与初始密码不同', resetPasswordValue !== backend.initial_password)
  checkEqual(
    '重置密码响应仅含 id/username/initial_password',
    Object.keys(resetPassword.body.data).sort().join(','),
    'id,initial_password,username',
  )

  const loginWithOldBackendPassword = await call<LoginResponse>(
    '旧密码登录（应 40102）',
    'POST',
    '/auth/login',
    { body: { username: backendUsername, password: backend.initial_password } },
  )
  expectError(
    '重置后旧密码登录失败',
    loginWithOldBackendPassword,
    401,
    ErrorCode.INVALID_CREDENTIALS,
  )

  const loginWithResetPassword = await call<LoginResponse>(
    '重置后新密码登录',
    'POST',
    '/auth/login',
    { body: { username: backendUsername, password: resetPasswordValue } },
  )
  mustOk('重置后新密码登录', loginWithResetPassword)
  const resetPasswordToken = loginWithResetPassword.body.data.access_token

  const resetPasswordMe = await call<MeResponse>(
    '重置密码后 /auth/me',
    'GET',
    '/auth/me',
    { token: resetPasswordToken },
  )
  mustOk('重置密码后 /auth/me', resetPasswordMe)
  checkEqual(
    '重置密码后 must_change_password=true',
    resetPasswordMe.body.data.must_change_password,
    true,
  )

  const changePassword = await call<{ changed: boolean }>(
    '后端账号修改密码',
    'POST',
    '/auth/change-password',
    {
      token: resetPasswordToken,
      body: { old_password: resetPasswordValue, new_password: changedBackendPassword },
    },
  )
  mustOk('后端账号修改密码', changePassword)
  checkEqual('修改密码返回 changed=true', changePassword.body.data.changed, true)

  const loginWithResetPasswordAgain = await call<LoginResponse>(
    '改密后用重置密码登录（应 40102）',
    'POST',
    '/auth/login',
    { body: { username: backendUsername, password: resetPasswordValue } },
  )
  expectError(
    '改密后重置密码失效',
    loginWithResetPasswordAgain,
    401,
    ErrorCode.INVALID_CREDENTIALS,
  )

  const loginWithChangedPassword = await call<LoginResponse>(
    '改密后新密码登录',
    'POST',
    '/auth/login',
    { body: { username: backendUsername, password: changedBackendPassword } },
  )
  mustOk('改密后新密码登录', loginWithChangedPassword)
  const changedPasswordToken = loginWithChangedPassword.body.data.access_token

  const changedPasswordMe = await call<MeResponse>(
    '改密后 /auth/me',
    'GET',
    '/auth/me',
    { token: changedPasswordToken },
  )
  mustOk('改密后 /auth/me', changedPasswordMe)
  checkEqual(
    '改密后 must_change_password=false',
    changedPasswordMe.body.data.must_change_password,
    false,
  )

  const disableBackend = await call<{ status: AccountStatus }>(
    '管理员禁用后端账号',
    'PATCH',
    `/admin/backends/${backend.id}`,
    { token: adminToken, body: { status: AccountStatus.Disabled } },
  )
  mustOk('管理员禁用后端账号', disableBackend)
  checkEqual('禁用后账号 status=disabled', disableBackend.body.data.status, AccountStatus.Disabled)

  const loginDisabledBackend = await call<LoginResponse>(
    '禁用账号登录（应 42301）',
    'POST',
    '/auth/login',
    { body: { username: backendUsername, password: changedBackendPassword } },
  )
  expectError(
    '禁用后登录失败',
    loginDisabledBackend,
    423,
    ErrorCode.ACCOUNT_DISABLED,
  )

  const disabledBackendMe = await call<MeResponse>(
    '禁用账号访问 /auth/me（应 42301）',
    'GET',
    '/auth/me',
    { token: changedPasswordToken },
  )
  expectError(
    '禁用账号旧 token 被拒绝',
    disabledBackendMe,
    423,
    ErrorCode.ACCOUNT_DISABLED,
  )

  const disabledBackendMeOldToken = await call<BackendMeResponse>(
    '禁用账号使用初始 token 访问 /backend/me（应 42301）',
    'GET',
    '/backend/me',
    { token: backendToken },
  )
  expectError(
    '禁用账号所有 token 均被拒绝',
    disabledBackendMeOldToken,
    423,
    ErrorCode.ACCOUNT_DISABLED,
  )

  // -------------------------------------------------------------------------
  // 9. 最终审计与明文泄露检查
  // -------------------------------------------------------------------------
  const finalAuditAdminScoped = await call<AuditLogListResponse>(
    '最终审计（admin + account_id）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&account_id=${backend.id}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('最终审计（admin + account_id）', finalAuditAdminScoped)
  const finalScopedItems = finalAuditAdminScoped.body.data.items
  checkEqual('最终审计按账号过滤 total=8', finalAuditAdminScoped.body.data.total, 8)
  for (const action of [
    AuditAction.ResetPassword,
    AuditAction.ChangePassword,
    AuditAction.UpdateStatus,
  ]) {
    check(
      `最终审计包含 ${action}`,
      finalScopedItems.some((item) => item.action === action),
    )
  }
  const statusDetail = finalScopedItems.find(
    (item) => item.action === AuditAction.UpdateStatus,
  )?.detail
  check(
    '最终审计 UPDATE_STATUS detail 记录状态变化',
    statusDetail?.old_status === AccountStatus.Active &&
      statusDetail?.new_status === AccountStatus.Disabled,
  )

  const finalAuditAdminAll = await call<AuditLogListResponse>(
    '最终审计（admin 全量）',
    'GET',
    `/audit-logs?start_time=${auditStart}&end_time=${endTime()}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('最终审计（admin 全量）', finalAuditAdminAll)
  const ownLogs = finalAuditAdminAll.body.data.items.filter(
    (item) =>
      allUsernames.includes(item.actor_username) ||
      (item.target_username !== null && allUsernames.includes(item.target_username)),
  )
  checkEqual('本脚本最终审计条数 total=9', ownLogs.length, 9)
  checkEqual(
    '本脚本审计 CREATE_BACKEND ×1',
    ownLogs.filter((item) => item.action === AuditAction.CreateBackend).length,
    1,
  )
  checkEqual(
    '本脚本审计 CREATE_SERVICE ×1',
    ownLogs.filter((item) => item.action === AuditAction.CreateService).length,
    1,
  )
  checkEqual(
    '本脚本审计 ROTATE_JWT_KEY ×2',
    ownLogs.filter((item) => item.action === AuditAction.RotateJwtKey).length,
    2,
  )
  checkEqual(
    '本脚本审计 ROTATE_PUSH_KEY ×2',
    ownLogs.filter((item) => item.action === AuditAction.RotatePushKey).length,
    2,
  )

  const allSecrets = [
    adminPassword,
    backend.initial_password,
    backend.jwt_key,
    backend.push_key,
    selfJwtKey,
    selfPushKey,
    adminJwtKey,
    adminPushKey,
    resetPasswordValue,
    changedBackendPassword,
    service.initial_password,
  ]

  check(
    '审计日志不含任何明文凭证',
    !containsSecret(finalAuditAdminScoped.raw, allSecrets) &&
      !containsSecret(finalAuditAdminAll.raw, allSecrets),
  )

  const finalAdminList = await call<AdminAccountListResponse>(
    '最终管理员列表（backend）',
    'GET',
    `/admin/accounts?role=${Role.Backend}&keyword=${encodeURIComponent(backendUsername)}&page=1&page_size=100`,
    { token: adminToken },
  )
  mustOk('最终管理员列表（backend）', finalAdminList)
  const finalBackendItem = finalAdminList.body.data.items.find(
    (item) => item.username === backendUsername,
  )
  mustCheck('最终管理员列表包含目标账号', finalBackendItem !== undefined)
  checkEqual(
    '最终管理员列表 jwt_key_mask 与代轮换结果一致',
    finalBackendItem?.jwt_key_mask,
    maskJwtKey(adminJwtKey),
  )
  checkEqual(
    '最终管理员列表 push_key_mask 与代轮换结果一致',
    finalBackendItem?.push_key_mask,
    maskPushKey(adminPushKey),
  )
  check(
    '最终管理员列表不含任何明文凭证',
    !containsSecret(finalAdminList.raw, allSecrets),
  )

  const finalServiceList = await call<ServiceBackendListResponse>(
    '最终服务账号后端列表',
    'GET',
    `/service/backends?page=1&page_size=100&keyword=${encodeURIComponent(backendUsername)}`,
    { token: serviceToken },
  )
  mustOk('最终服务账号后端列表', finalServiceList)
  check(
    '最终服务账号列表不含任何明文/密钥字段',
    !containsSecret(finalServiceList.raw, allSecrets) &&
      !finalServiceList.raw.includes('jwt_key') &&
      !finalServiceList.raw.includes('push_key') &&
      !finalServiceList.raw.includes('_mask') &&
      !finalServiceList.raw.includes('_enc') &&
      !finalServiceList.raw.includes('password'),
  )
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

console.log('GWS API E2E 验证开始')

try {
  await runE2e()
} catch (error) {
  if (!(error instanceof AbortE2e)) {
    check(
      'E2E 执行异常',
      false,
      error instanceof Error ? error.message : String(error),
    )
  }
} finally {
  await cleanup()
  await stopServer()
}

console.log('')
console.log(`GWS API E2E 验证结束：通过 ${passCount} 项，失败 ${failCount} 项`)
process.exit(failCount > 0 ? 1 : 0)
