import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
// 直接引用源码文件而非包名 `@gws/config`：Vite 加载配置时会把裸导入外置、
// 交给 Node 原生 ESM 加载，而仓库的 @gws/config 以 TS 源码形式发布（供 Bun 使用，
// 内部为无扩展名相对导入），Node 无法解析；相对路径导入则会被 esbuild 打进配置 bundle。
import { loadNotifyUrlPolicy } from '../../packages/config/src/index'

function parseBooleanEnv(value: string | undefined): boolean {
  if (!value) return false
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const serverPort = Number(env.GWS_SERVER_PORT || 3000)
  const webPort = Number(env.GWS_WEB_PORT || 5173)

  // notify_url 策略（是否允许 http / 本机内网地址）前后端共用 `@gws/config`：
  // 默认值 < packages/config/config.yaml 的 security.* <
  // 环境变量 GWS_ALLOW_INSECURE_NOTIFY_URL / GWS_ALLOW_PRIVATE_IP_NOTIFY_URL
  // （含根目录与 packages/config 下的 .env*，与服务端 loadConfig 同一来源）。
  // 无 config.yaml 时仅默认值/环境变量生效，不要求数据库等服务端必填项。
  const sharedNotifyPolicy = loadNotifyUrlPolicy()
  // 已弃用兼容：apps/web/.env 中显式设置的 VITE_* 覆盖共享策略（仅影响前端表单，
  // 服务端不会读取该覆盖，两端可能不一致；迁移时请删除 VITE_*，只改共享配置）。
  const notifyAllowHttp =
    env.VITE_ALLOW_HTTP_NOTIFY_URL !== undefined
      ? parseBooleanEnv(env.VITE_ALLOW_HTTP_NOTIFY_URL)
      : sharedNotifyPolicy.allowHttp
  const notifyAllowPrivateIp =
    env.VITE_ALLOW_PRIVATE_IP_NOTIFY_URL !== undefined
      ? parseBooleanEnv(env.VITE_ALLOW_PRIVATE_IP_NOTIFY_URL)
      : sharedNotifyPolicy.allowPrivateIp
  console.info(
    `[gws/web] notify_url 策略（共享 @gws/config）: allowHttp=${notifyAllowHttp} allowPrivateIp=${notifyAllowPrivateIp}`,
  )

  // 是否允许通过内网 IP 访问 dev server：`GWS_WEB_HOST` 指定监听地址，
  // 默认 `0.0.0.0`（本机 + 内网 IP 均可访问）；仅本机访问时设为 `localhost`。
  const webHost = env.GWS_WEB_HOST?.trim() || '0.0.0.0'

  // 是否以 https 提供 dev server（默认 http）：`GWS_WEB_HTTPS=true` 时必须同时
  // 通过 `GWS_WEB_HTTPS_CERT` / `GWS_WEB_HTTPS_KEY` 指定证书与私钥文件路径。
  const useHttps = parseBooleanEnv(env.GWS_WEB_HTTPS)
  const httpsOptions = (() => {
    if (!useHttps) return undefined
    const certPath = env.GWS_WEB_HTTPS_CERT?.trim()
    const keyPath = env.GWS_WEB_HTTPS_KEY?.trim()
    if (!certPath || !keyPath) {
      throw new Error(
        'GWS_WEB_HTTPS=true 时必须同时设置 GWS_WEB_HTTPS_CERT（证书路径）与 GWS_WEB_HTTPS_KEY（私钥路径）',
      )
    }
    return {
      cert: readFileSync(resolve(process.cwd(), certPath)),
      key: readFileSync(resolve(process.cwd(), keyPath)),
    }
  })()

  return {
    plugins: [vue()],
    // 将共享策略注入为前端构建时常量；源码仍以 VITE_* 名称读取（见 src/utils/url.ts）。
    define: {
      'import.meta.env.VITE_ALLOW_HTTP_NOTIFY_URL': JSON.stringify(String(notifyAllowHttp)),
      'import.meta.env.VITE_ALLOW_PRIVATE_IP_NOTIFY_URL': JSON.stringify(
        String(notifyAllowPrivateIp),
      ),
    },
    optimizeDeps: {
      esbuildOptions: {
        sourcemap: false,
      },
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: webHost,
      port: webPort,
      https: httpsOptions,
      proxy: {
        '/api': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: webHost,
      https: httpsOptions,
    },
  }
})
