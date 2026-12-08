import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Account, AuditLog, initORM, type GwsOrm } from '@gws/db'
import {
  AccountStatus,
  AuditAction,
  ErrorCode,
  Role,
  type AuditLogItem,
  type AuditLogListResponse,
} from '@gws/shared'
import { app } from '../app'
import { signAccessToken } from '../utils/jwt'
import { hashPassword } from '../utils/password'

const suffix = crypto.randomUUID().slice(0, 8)
const adminUsername = `audit_query_admin_${suffix}`
const serviceUsername = `audit_query_service_${suffix}`
const backendAUsername = `audit_query_backend_a_${suffix}`
const backendBUsername = `audit_query_backend_b_${suffix}`
const allUsernames = [
  adminUsername,
  serviceUsername,
  backendAUsername,
  backendBUsername,
]

const ACTOR_PASSWORD = 'AuditPassw0rd!123'
const DTO_KEYS = [
  'action',
  'actor_id',
  'actor_role',
  'actor_username',
  'created_at',
  'detail',
  'id',
  'ip',
  'target_account_id',
  'target_username',
].sort()

/**
 * 使用未来时间窗口隔离其它测试/历史数据，避免“admin/service 可见全部”
 * 把库中既有审计日志算进来。
 */
const baseTime = Date.now() + 24 * 60 * 60 * 1000 + Math.floor(Math.random() * 1_000_000)
const timeAt = (offset: number): number => baseTime + offset * 1000

let orm: GwsOrm
let adminUser: Account
let serviceActor: Account
let backendA: Account
let backendB: Account
let adminToken: string
let serviceToken: string
let backendAToken: string

/** 预置日志：id 按插入顺序为 1..6（相对本测试窗口）。 */
let logIds: number[] = []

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
  path: string,
  options: { token?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.token) headers.authorization = `Bearer ${options.token}`
  return app.request(path, { method: 'GET', headers })
}

async function bodyOf(response: Response): Promise<ApiBody> {
  return (await response.json()) as ApiBody
}

async function listAs(
  token: string,
  query = '',
): Promise<{ response: Response; body: ApiBody; data: AuditLogListResponse }> {
  const response = await request(`/api/v1/audit-logs?${query}`, { token })
  const body = await bodyOf(response)
  return { response, body, data: body.data as AuditLogListResponse }
}

async function idsFor(token: string, query = ''): Promise<number[]> {
  const { body, data } = await listAs(token, query)
  if (body.code !== ErrorCode.OK) {
    throw new Error(`查询审计日志失败：${body.code} ${body.message}`)
  }
  return data.items.map((item) => item.id)
}

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('审计日志查询集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  adminUser = await createActor(adminUsername, Role.Admin)
  serviceActor = await createActor(serviceUsername, Role.Service)
  backendA = await createActor(backendAUsername, Role.Backend)
  backendB = await createActor(backendBUsername, Role.Backend)

  const em = orm.em.fork()
  em.persist([adminUser, serviceActor, backendA, backendB])
  await em.flush()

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
  backendAToken = await signAccessToken({
    id: backendA.id,
    username: backendA.username,
    role: backendA.role,
  })

  const makeLog = (
    actor: Account,
    target: Account | null,
    action: AuditAction,
    offset: number,
    detail: Record<string, unknown> | null,
  ): AuditLog => {
    const log = new AuditLog()
    log.actor = em.getReference(Account, actor.id)
    log.actorUsername = actor.username
    log.actorRole = actor.role
    log.action = action
    if (target) {
      log.targetAccount = em.getReference(Account, target.id)
      log.targetUsername = target.username
    }
    log.detail = detail ?? undefined
    log.ip = '203.0.113.10'
    log.createdAt = timeAt(offset)
    return log
  }

  const logs = [
    // 1. admin 操作 backendA
    makeLog(adminUser, backendA, AuditAction.CreateBackend, 0, null),
    // 2. admin 操作 backendB
    makeLog(adminUser, backendB, AuditAction.CreateBackend, 1, null),
    // 3. backendA 操作 backendB（backendA 作为 actor 可见）
    makeLog(backendA, backendB, AuditAction.RotateJwtKey, 2, { self: true }),
    // 4. backendB 操作 backendA（backendA 作为 target 可见）
    makeLog(backendB, backendA, AuditAction.UpdateNotifyUrl, 3, {
      old_url: 'https://old.example.com/hook',
      new_url: 'https://api.example.com/webhook/notify',
    }),
    // 5. service 改密（只有 admin/service 可见）
    makeLog(serviceActor, null, AuditAction.ChangePassword, 4, null),
    // 6. admin 重置 service 密码
    makeLog(adminUser, serviceActor, AuditAction.ResetPassword, 5, null),
  ]

  em.persist(logs)
  await em.flush()
  logIds = logs.map((log) => log.id)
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
  await em.nativeDelete(Account, { username: { $in: allUsernames } })
}, 30_000)

describe('GET /api/v1/audit-logs', () => {
  test('无 token 40101；admin / service / backend 均可访问', async () => {
    const anonymous = await request('/api/v1/audit-logs')
    const anonymousBody = await bodyOf(anonymous)
    expect(anonymous.status).toBe(401)
    expect(anonymousBody.code).toBe(ErrorCode.UNAUTHORIZED)

    for (const token of [adminToken, serviceToken, backendAToken]) {
      const response = await request(
        `/api/v1/audit-logs?start_time=${baseTime}&end_time=${timeAt(5)}`,
        { token },
      )
      expect(response.status).toBe(200)
      expect((await bodyOf(response)).code).toBe(ErrorCode.OK)
    }
  })

  test('admin 与 service 可见窗口内全部日志；backend 仅见与自己相关的日志', async () => {
    const window = `start_time=${baseTime}&end_time=${timeAt(5)}`

    const adminIds = await idsFor(adminToken, window)
    expect(adminIds).toEqual([...logIds].sort((a, b) => b - a))

    const serviceIds = await idsFor(serviceToken, window)
    expect(serviceIds).toEqual(adminIds)

    // backendA 可见：1（target）、3（actor）、4（target）
    const backendAIds = await idsFor(backendAToken, window)
    expect(backendAIds).toEqual([logIds[3], logIds[2], logIds[0]].sort((a, b) => b - a))

    const backendBToken = await signAccessToken({
      id: backendB.id,
      username: backendB.username,
      role: backendB.role,
    })
    // backendB 可见：2（target）、3（target）、4（actor）
    const backendBIds = await idsFor(backendBToken, window)
    expect(backendBIds).toEqual([logIds[3], logIds[2], logIds[1]].sort((a, b) => b - a))
  })

  test('admin 可用 account_id 过滤 actor 或 target；service 不传时可见全部', async () => {
    const window = `start_time=${baseTime}&end_time=${timeAt(5)}`

    const matchA = await idsFor(adminToken, `${window}&account_id=${backendA.id}`)
    expect(matchA).toEqual([logIds[3], logIds[2], logIds[0]].sort((a, b) => b - a))

    const matchB = await idsFor(adminToken, `${window}&account_id=${backendB.id}`)
    expect(matchB).toEqual([logIds[3], logIds[2], logIds[1]].sort((a, b) => b - a))

    const matchService = await idsFor(adminToken, `${window}&account_id=${serviceActor.id}`)
    expect(matchService).toEqual([logIds[5], logIds[4]].sort((a, b) => b - a))

    const noMatch = await idsFor(adminToken, `${window}&account_id=999999999`)
    expect(noMatch).toEqual([])
  })

  test('非 admin 传 account_id 返回 40001（D11）', async () => {
    for (const token of [serviceToken, backendAToken]) {
      const { response, body } = await listAs(
        token,
        `start_time=${baseTime}&end_time=${timeAt(5)}&account_id=${backendA.id}`,
      )
      expect(response.status).toBe(400)
      expect(body.code).toBe(ErrorCode.BAD_REQUEST)
    }
  })

  test('时间区间包含边界端点', async () => {
    const ids = await idsFor(
      adminToken,
      `start_time=${timeAt(1)}&end_time=${timeAt(3)}`,
    )
    // 2、3、4 三条（含 start / end 端点）
    expect(ids).toEqual([logIds[3], logIds[2], logIds[1]])
  })

  test('非法时间与账号参数返回 40001', async () => {
    const cases = [
      'start_time=abc',
      'end_time=1.5',
      'start_time=-1',
      'start_time=2000&end_time=1000',
      'account_id=abc',
      'account_id=0',
    ]

    for (const query of cases) {
      const { response, body } = await listAs(adminToken, query)
      expect(response.status).toBe(400)
      expect(body.code).toBe(ErrorCode.BAD_REQUEST)
    }
  })

  test('按 created_at DESC, id DESC 稳定排序', async () => {
    const { data } = await listAs(
      adminToken,
      `start_time=${baseTime}&end_time=${timeAt(5)}`,
    )
    expect(data.items.map((item) => item.id)).toEqual(
      [logIds[5], logIds[4], logIds[3], logIds[2], logIds[1], logIds[0]],
    )
    expect(data.items.map((item) => item.created_at)).toEqual([
      timeAt(5),
      timeAt(4),
      timeAt(3),
      timeAt(2),
      timeAt(1),
      timeAt(0),
    ])
  })

  test('分页无重复、无遗漏，total 保持总数', async () => {
    const window = `start_time=${baseTime}&end_time=${timeAt(5)}`
    const collected: number[] = []

    for (let page = 1; page <= 3; page += 1) {
      const { data } = await listAs(adminToken, `${window}&page=${page}&page_size=2`)
      expect(data.total).toBe(6)
      expect(data.items).toHaveLength(2)
      collected.push(...data.items.map((item) => item.id))
    }

    expect(collected).toEqual([
      logIds[5],
      logIds[4],
      logIds[3],
      logIds[2],
      logIds[1],
      logIds[0],
    ])
    expect(new Set(collected).size).toBe(6)

    const emptyPage = await listAs(adminToken, `${window}&page=4&page_size=2`)
    expect(emptyPage.data.total).toBe(6)
    expect(emptyPage.data.items).toEqual([])
  })

  test('响应字段严格等于 DTO 字段，类型与 detail 映射正确', async () => {
    const { data } = await listAs(
      adminToken,
      `start_time=${baseTime}&end_time=${timeAt(5)}`,
    )

    const byId = new Map(data.items.map((item) => [item.id, item]))
    const log4 = byId.get(logIds[3]) as AuditLogItem
    expect(Object.keys(log4).sort()).toEqual(DTO_KEYS)
    expect(log4.action).toBe(AuditAction.UpdateNotifyUrl)
    expect(log4.actor_id).toBe(backendB.id)
    expect(log4.actor_username).toBe(backendB.username)
    expect(log4.actor_role).toBe(Role.Backend)
    expect(log4.target_account_id).toBe(backendA.id)
    expect(log4.target_username).toBe(backendA.username)
    expect(log4.detail).toEqual({
      old_url: 'https://old.example.com/hook',
      new_url: 'https://api.example.com/webhook/notify',
    })
    expect(log4.ip).toBe('203.0.113.10')
    expect(typeof log4.id).toBe('number')
    expect(typeof log4.created_at).toBe('number')

    // 无 target 的日志：target 字段为 null
    const log5 = byId.get(logIds[4]) as AuditLogItem
    expect(log5.target_account_id).toBeNull()
    expect(log5.target_username).toBeNull()
    expect(log5.detail).toBeNull()
  })

  test('非法分页参数回落默认值', async () => {
    const { data } = await listAs(
      adminToken,
      `start_time=${baseTime}&end_time=${timeAt(5)}&page=abc&page_size=-5`,
    )
    expect(data.total).toBe(6)
    expect(data.items).toHaveLength(6)
  })
})
