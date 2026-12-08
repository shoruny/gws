import 'reflect-metadata'
import { AccountStatus, Role } from '@gws/shared'
import { initORM } from '../orm'
import { Account } from '../entities'

const DEFAULT_ADMIN_USERNAME = 'admin'
const GENERATED_PASSWORD_LENGTH = 16
const UPPERCASE = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const LOWERCASE = 'abcdefghijkmnopqrstuvwxyz'
const DIGITS = '23456789'
const SPECIAL = '!@#$%^&*_-+=?'
const ALL_CHARS = UPPERCASE + LOWERCASE + DIGITS + SPECIAL

function randomIndex(max: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % max
}

/**
 * 生成 16 位强随机密码：保证大小写、数字、特殊字符各至少一个，
 * 排除易混淆字符（0/O、1/l/I 等）。仅在未配置 ADMIN_INITIAL_PASSWORD 时使用。
 */
export function generateInitialPassword(): string {
  const required = [
    UPPERCASE[randomIndex(UPPERCASE.length)]!,
    LOWERCASE[randomIndex(LOWERCASE.length)]!,
    DIGITS[randomIndex(DIGITS.length)]!,
    SPECIAL[randomIndex(SPECIAL.length)]!,
  ]

  while (required.length < GENERATED_PASSWORD_LENGTH) {
    required.push(ALL_CHARS[randomIndex(ALL_CHARS.length)]!)
  }

  // Fisher–Yates 洗牌，避免必选字符位置固定。
  for (let i = required.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1)
    ;[required[i], required[j]] = [required[j]!, required[i]!]
  }

  return required.join('')
}

async function hashPassword(password: string): Promise<string> {
  // S10 会抽出统一密码工具；在此之前使用 Bun 内置 Argon2id。
  return Bun.password.hash(password, { algorithm: 'argon2id' })
}

function log(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload))
}

async function main(): Promise<void> {
  const orm = await initORM()
  if (!orm) {
    throw new Error('数据库连接失败，未执行 seed')
  }

  // initORM() 会加载 .env 文件；在读取 ADMIN_* 之前完成，确保文件中的配置生效。
  const username = (process.env.ADMIN_USERNAME ?? '').trim() || DEFAULT_ADMIN_USERNAME
  const configuredPassword = process.env.ADMIN_INITIAL_PASSWORD ?? ''
  const useGeneratedPassword = configuredPassword.trim() === ''

  try {
    const em = orm.em.fork()
    const existingAdmin = await em.findOne(Account, { role: Role.Admin })

    if (existingAdmin) {
      log({
        level: 'info',
        handler: 'seed-admin',
        message: '已存在管理员账号，跳过 seed',
        username: existingAdmin.username,
      })
      return
    }

    const password = useGeneratedPassword ? generateInitialPassword() : configuredPassword
    const passwordHash = await hashPassword(password)

    const admin = new Account()
    admin.username = username
    admin.passwordHash = passwordHash
    admin.role = Role.Admin
    admin.status = AccountStatus.Active
    admin.mustChangePassword = true

    await em.persistAndFlush(admin)

    log({
      level: 'info',
      handler: 'seed-admin',
      message: '初始管理员创建成功，请立即登录并修改密码',
      username: admin.username,
      mustChangePassword: admin.mustChangePassword,
      ...(useGeneratedPassword
        ? { password, passwordNote: '该密码仅显示这一次，请妥善保存' }
        : { passwordNote: '密码来自 ADMIN_INITIAL_PASSWORD，未在此输出' }),
    })
  } finally {
    await orm.close(true)
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  // 只记录错误信息，绝不拼接密码等敏感值。
  console.error(JSON.stringify({ level: 'error', handler: 'seed-admin', message: `seed 失败：${message}` }))
  process.exitCode = 1
})
