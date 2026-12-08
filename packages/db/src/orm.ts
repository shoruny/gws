import { MikroORM } from '@mikro-orm/postgresql'
import { loadConfig } from '@gws/config'
import { createMikroOrmConfig } from './mikro-orm.config'

export type GwsOrm = Awaited<ReturnType<(typeof MikroORM)['init']>>

let orm: GwsOrm | null = null
let pending: Promise<GwsOrm | null> | null = null

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function supportsPlaintextFallback(url: string): boolean {
  try {
    return new URL(url).searchParams.get('sslmode') === 'prefer'
  } catch {
    return false
  }
}

/**
 * 初始化 ORM。连接失败时返回 `null`（不抛出），让 HTTP 服务仍能启动，
 * 由 `/api/v1/health` 暴露数据库状态；后续请求会重试连接。
 *
 * 当连接串声明 `sslmode=prefer` 而服务端不支持 SSL 时，会按 libpq 语义
 * 回退到非 SSL 连接一次（pg-connection-string v3 不再自动回退）。
 */
export async function initORM(): Promise<GwsOrm | null> {
  if (orm) return orm
  if (pending) return pending

  pending = (async () => {
    const config = loadConfig()

    try {
      const instance = await MikroORM.init(createMikroOrmConfig(config))
      orm = instance
      return instance
    } catch (error) {
      const canFallback =
        supportsPlaintextFallback(config.database.url) &&
        /does not support SSL/i.test(errorMessage(error))

      if (canFallback) {
        try {
          const instance = await MikroORM.init(createMikroOrmConfig(config, true))
          orm = instance
          console.error(
            JSON.stringify({
              level: 'warn',
              handler: 'initORM',
              message: '服务端不支持 SSL，已按 sslmode=prefer 回退到非 SSL 连接',
            }),
          )
          return instance
        } catch (fallbackError) {
          error = fallbackError
        }
      }

      console.error(
        JSON.stringify({
          level: 'error',
          handler: 'initORM',
          message: '数据库连接初始化失败',
          error: errorMessage(error),
        }),
      )
      return null
    } finally {
      pending = null
    }
  })()

  return pending
}

/** 获取已初始化的 ORM；未初始化时抛错（调用方应先 `await initORM()`）。 */
export function getORM(): GwsOrm {
  if (!orm) throw new Error('ORM 尚未初始化')
  return orm
}

/** 通过执行 `select 1` 探测数据库可用性，供 health 接口使用。 */
export async function checkDatabase(): Promise<boolean> {
  const instance = await initORM()
  if (!instance) return false

  try {
    await instance.em.getConnection().execute('select 1')
    return true
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        handler: 'checkDatabase',
        message: '数据库健康检查失败',
        error: errorMessage(error),
      }),
    )
    return false
  }
}
