import 'reflect-metadata'
import { loadConfig } from '@gws/config'
import { initORM } from '@gws/db'
import { app } from './app'

const config = loadConfig()
const orm = await initORM()

if (!orm) {
  console.error(
    JSON.stringify({
      level: 'warn',
      message: '数据库初始连接失败，服务仍将启动；GET /api/v1/health 将返回 50001',
    }),
  )
}

const server = Bun.serve({
  port: config.server.port,
  fetch: app.fetch,
})

console.log(
  JSON.stringify({
    level: 'info',
    message: 'server started',
    port: server.port,
    db: orm ? 'up' : 'down',
  }),
)
