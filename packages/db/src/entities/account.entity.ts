import {
  BeforeCreate,
  Check,
  Entity,
  ManyToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/core'
import { AccountStatus, Role } from '@gws/shared'
import { BigIntNumberType } from '../types/bigint-number.type'
import { UnixMsType } from '../types/unix-ms.type'

/**
 * 统一账号表（设计文档 3.1）。
 *
 * `role` / `status` 的合法值由 migration 中的 CHECK 约束最终保证；
 * 这里的 `@Check` 让 `schema.getUpdateSchemaSQL()` 能反映同样的约束。
 */
@Entity({ tableName: 'accounts' })
@Check({
  name: 'accounts_role_check',
  expression: `role in ('admin', 'backend', 'service')`,
})
@Check({
  name: 'accounts_status_check',
  expression: `status in ('active', 'disabled')`,
})
export class Account {
  @PrimaryKey({ type: BigIntNumberType, autoincrement: true })
  id!: number

  @Property({ type: 'text', unique: true })
  username!: string

  /** Argon2id 哈希，禁止在任何 API/DTO 中返回。 */
  @Property({ type: 'text', hidden: true })
  passwordHash!: string

  @Property({ type: 'text' })
  role!: Role

  @Property({ type: 'text', default: AccountStatus.Active })
  status: AccountStatus = AccountStatus.Active

  @Property({ type: 'boolean', default: true })
  mustChangePassword: boolean = true

  /** 自关联：创建该账号的操作人（初始管理员为空）。 */
  @ManyToOne(() => Account, {
    nullable: true,
    fieldName: 'created_by',
    deleteRule: 'no action',
  })
  createdBy?: Account

  @Property({ type: UnixMsType })
  createdAt!: number

  @Property({ type: UnixMsType })
  updatedAt!: number

  @BeforeCreate()
  initializeTimestamps(): void {
    const now = Date.now()
    this.createdAt ??= now
    this.updatedAt ??= now
  }
}
