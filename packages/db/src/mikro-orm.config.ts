import { fileURLToPath } from 'node:url'
import { UnderscoreNamingStrategy } from '@mikro-orm/core'
import { defineConfig } from '@mikro-orm/postgresql'
import type { AppConfig } from '@gws/config'
import { Account, AuditLog, BackendProfile } from './entities'

/** 迁移目录位于本包内，与运行时的 cwd 无关。 */
const migrationsPath = fileURLToPath(new URL('./migrations', import.meta.url))

/**
 * pg-connection-string v3 把 `sslmode=prefer` 视为 `verify-full`，无法像 libpq
 * 那样在服务端不支持 SSL 时回退到明文连接。追加 `uselibpqcompat=true` 恢复
 * libpq 语义，使现有 `sslmode=prefer` 连接串保持 S01 验证过的行为。
 */
function normalizeClientUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.searchParams.get('sslmode') === 'prefer' && !parsed.searchParams.has('uselibpqcompat')) {
      parsed.searchParams.set('uselibpqcompat', 'true')
    }
    return parsed.toString()
  } catch {
    return url
  }
}

/**
 * 构建 MikroORM 配置。
 *
 * 实体以类引用方式注册（不再依赖相对 cwd 的 glob），迁移目录基于
 * `import.meta.url` 解析，因此本包可被任意 app 复用。
 */
export function createMikroOrmConfig(config: AppConfig, disableSsl = false) {
  return defineConfig({
    clientUrl: normalizeClientUrl(config.database.url),
    debug: config.database.debug,
    // 远端若不支持 SSL，`sslmode=prefer` 需要显式关闭 SSL；见 `initORM` 的回退逻辑。
    ...(disableSsl ? { driverOptions: { connection: { ssl: false } } } : {}),
    entities: [Account, BackendProfile, AuditLog],
    namingStrategy: UnderscoreNamingStrategy,
    migrations: {
      path: migrationsPath,
      pathTs: migrationsPath,
      transactional: true,
    },
  })
}
