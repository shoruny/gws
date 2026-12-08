import {
  BeforeCreate,
  Entity,
  Index,
  ManyToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/core'
import { Role } from '@gws/shared'
import { BigIntNumberType } from '../types/bigint-number.type'
import { UnixMsType } from '../types/unix-ms.type'
import { Account } from './account.entity'

/**
 * 审计日志表（设计文档 3.3）。
 *
 * 三个索引与设计文档一致：`created_at DESC`、`actor_id`、`target_account_id`。
 * `detail` 为 JSONB，写入前必须由审计服务脱敏。
 */
@Entity({ tableName: 'audit_logs' })
@Index({
  name: 'idx_audit_logs_created_at',
  expression:
    'create index "idx_audit_logs_created_at" on "audit_logs" ("created_at" desc)',
})
@Index({ name: 'idx_audit_logs_actor_id', properties: ['actor'] })
@Index({ name: 'idx_audit_logs_target_account_id', properties: ['targetAccount'] })
export class AuditLog {
  @PrimaryKey({ type: BigIntNumberType, autoincrement: true })
  id!: number

  @ManyToOne(() => Account, { fieldName: 'actor_id', deleteRule: 'no action' })
  actor!: Account

  /** 冗余记录操作人用户名，明确展示“是谁改的”。 */
  @Property({ type: 'text' })
  actorUsername!: string

  @Property({ type: 'text' })
  actorRole!: Role

  @Property({ type: 'text' })
  action!: string

  @ManyToOne(() => Account, {
    nullable: true,
    fieldName: 'target_account_id',
    deleteRule: 'no action',
  })
  targetAccount?: Account

  @Property({ type: 'text', nullable: true })
  targetUsername?: string

  /** JSONB；严禁写入明文密码 / 密钥。 */
  @Property({ type: 'jsonb', nullable: true })
  detail?: Record<string, unknown>

  @Property({ type: 'text', nullable: true })
  ip?: string

  @Property({ type: UnixMsType })
  createdAt!: number

  @BeforeCreate()
  initializeCreatedAt(): void {
    this.createdAt ??= Date.now()
  }
}
