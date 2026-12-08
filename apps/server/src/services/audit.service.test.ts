import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Account, AuditLog, initORM, type GwsOrm } from '@gws/db'
import { AccountStatus, AuditAction, Role } from '@gws/shared'
import { record } from './audit.service'

let orm: GwsOrm
let actor: Account
const createdLogIds: number[] = []

beforeAll(async () => {
  const instance = await initORM()
  if (!instance) {
    throw new Error('审计服务集成测试需要可用的 PostgreSQL 连接')
  }
  orm = instance

  const em = orm.em.fork()
  actor = new Account()
  actor.username = `audit_test_${crypto.randomUUID().slice(0, 12)}`
  actor.passwordHash = '$argon2id$v=19$m=65536,t=2,p=1$test$test'
  actor.role = Role.Admin
  actor.status = AccountStatus.Active
  actor.mustChangePassword = false
  await em.persistAndFlush(actor)
}, 30_000)

afterAll(async () => {
  if (!orm) return

  const em = orm.em.fork()
  if (createdLogIds.length > 0) {
    await em.nativeDelete(AuditLog, { id: { $in: createdLogIds } })
  }
  if (actor?.id != null) {
    await em.nativeDelete(Account, { id: actor.id })
  }
}, 30_000)

describe('audit.service.record', () => {
  test('写入成功，脱敏 detail 并冗余 actor 信息', async () => {
    const log = await record({
      actor: { id: actor.id, username: actor.username, role: Role.Admin },
      action: AuditAction.CreateBackend,
      targetAccountId: actor.id,
      targetUsername: actor.username,
      detail: {
        backend_id: 'bk_0123456789ab',
        notify_url: 'https://example.com/hook',
        jwt_key: 'jk_plaintext_should_not_persist',
        push_key: 'pk_plaintext_should_not_persist',
        initial_password: 'PlainPassword123!',
        nested: {
          token: 'token-should-not-persist',
          safe: 'visible',
          list: [{ secret: 'secret-should-not-persist' }, 'plain'],
        },
      },
      ip: '203.0.113.10',
    })

    expect(log).not.toBeNull()
    expect(log!.id).toBeGreaterThan(0)
    createdLogIds.push(log!.id)

    const em = orm.em.fork()
    const saved = await em.findOneOrFail(AuditLog, { id: log!.id })

    expect(saved.actor.id).toBe(actor.id)
    expect(saved.actorUsername).toBe(actor.username)
    expect(saved.actorRole).toBe(Role.Admin)
    expect(saved.action).toBe(AuditAction.CreateBackend)
    expect(saved.targetAccount?.id).toBe(actor.id)
    expect(saved.targetUsername).toBe(actor.username)
    expect(saved.ip).toBe('203.0.113.10')
    expect(typeof saved.createdAt).toBe('number')
    expect(saved.detail).toEqual({
      backend_id: 'bk_0123456789ab',
      notify_url: 'https://example.com/hook',
      jwt_key: '***',
      push_key: '***',
      initial_password: '***',
      nested: {
        token: '***',
        safe: 'visible',
        list: [{ secret: '***' }, 'plain'],
      },
    })
  })

  test('数据库中的 audit_logs.detail 不含明文敏感值', async () => {
    expect(createdLogIds.length).toBeGreaterThan(0)
    const logId = createdLogIds[0]

    const rows = await orm.em.getConnection().execute<{ detail: unknown }[]>(
      'select detail from audit_logs where id = ?',
      [logId],
    )

    expect(rows).toHaveLength(1)
    const raw = JSON.stringify(rows[0]!.detail)

    for (const plaintext of [
      'jk_plaintext_should_not_persist',
      'pk_plaintext_should_not_persist',
      'PlainPassword123!',
      'token-should-not-persist',
      'secret-should-not-persist',
    ]) {
      expect(raw).not.toContain(plaintext)
    }
    expect(raw).toContain('***')
  })

  test('审计写入失败时返回 null 且不抛错', async () => {
    const log = await record(
      {
        actor: { id: 2_147_483_647, username: 'ghost', role: Role.Admin },
        action: AuditAction.UpdateStatus,
      },
      { orm },
    )

    expect(log).toBeNull()
  })
})
