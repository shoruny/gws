import {
  BeforeCreate,
  Entity,
  OneToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/core'
import { UnixMsType } from '../types/unix-ms.type'
import { Account } from './account.entity'

/**
 * 后端账号扩展配置表（设计文档 3.2），与 `accounts` 共享主键（1:1）。
 *
 * 只存放加密后的密钥与掩码；任何查询都不得把 `jwt_key_enc` / `push_key_enc`
 * 直接暴露给客户端。
 */
@Entity({ tableName: 'backend_profiles' })
export class BackendProfile {
  @OneToOne(() => Account, {
    primary: true,
    owner: true,
    fieldName: 'account_id',
    deleteRule: 'cascade',
  })
  account!: Account

  @Property({ type: 'text', unique: true })
  backendId!: string

  /** AES-256-GCM 密文。 */
  @Property({ type: 'text', hidden: true })
  jwtKeyEnc!: string

  @Property({ type: 'text' })
  jwtKeyMask!: string

  /** AES-256-GCM 密文。 */
  @Property({ type: 'text', hidden: true })
  pushKeyEnc!: string

  @Property({ type: 'text' })
  pushKeyMask!: string

  @Property({ type: 'text' })
  notifyUrl!: string

  @Property({ type: UnixMsType })
  jwtKeyUpdatedAt!: number

  @Property({ type: UnixMsType })
  pushKeyUpdatedAt!: number

  @BeforeCreate()
  initializeTimestamps(): void {
    const now = Date.now()
    this.jwtKeyUpdatedAt ??= now
    this.pushKeyUpdatedAt ??= now
  }
}
