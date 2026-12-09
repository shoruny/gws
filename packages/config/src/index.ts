import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { configDefaults, configSchema, type AppConfig } from './schema'

export { configDefaults, configSchema, is32ByteKey } from './schema'
export type { AppConfig } from './schema'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..')
const CONFIG_FILE_NAME = 'config.yaml'

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {}

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed)
    if (!match) continue

    const key = match[1]!
    let value = match[2]!.trim()

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      const quote = value[0]!
      value = value.slice(1, -1)
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"')
    } else {
      const commentIndex = value.indexOf(' #')
      if (commentIndex >= 0) value = value.slice(0, commentIndex).trim()
    }

    result[key] = value
  }

  return result
}

/**
 * 按优先级加载本地环境变量文件：包内 .env.local > 包内 .env > 仓库根 .env.local > 仓库根 .env。
 * 已经存在于 process.env 的变量不会被覆盖（部署平台注入的变量优先）。
 */
function loadEnvFiles(): void {
  const files = [
    resolve(PACKAGE_ROOT, '.env.local'),
    resolve(PACKAGE_ROOT, '.env'),
    resolve(REPO_ROOT, '.env.local'),
    resolve(REPO_ROOT, '.env'),
  ]

  for (const file of files) {
    if (!existsSync(file)) continue

    for (const [key, value] of Object.entries(parseEnvFile(readFileSync(file, 'utf8')))) {
      if (process.env[key] === undefined) process.env[key] = value
    }
  }
}

function findConfigFile(required: boolean): string | null {
  const explicit = process.env.GWS_CONFIG_PATH
  if (explicit) {
    const path = isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit)
    if (!existsSync(path)) {
      throw new ConfigError(`未找到 GWS_CONFIG_PATH 指定的配置文件：${path}`)
    }
    return path
  }

  const candidates = [
    resolve(process.cwd(), CONFIG_FILE_NAME),
    resolve(process.cwd(), 'packages/config', CONFIG_FILE_NAME),
    resolve(PACKAGE_ROOT, CONFIG_FILE_NAME),
    resolve(REPO_ROOT, CONFIG_FILE_NAME),
  ]

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  if (!required) return null

  throw new ConfigError(
    `未找到配置文件 config.yaml。请先从模板复制一份：\n` +
      `  cp ${resolve(PACKAGE_ROOT, 'config.example.yaml')} ${resolve(PACKAGE_ROOT, CONFIG_FILE_NAME)}`,
  )
}

function readConfigFile(configPath: string): unknown {
  let fileConfig: unknown
  try {
    fileConfig = parseYaml(readFileSync(configPath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new ConfigError(`配置文件解析失败（${configPath}）：${message}`)
  }

  if (fileConfig !== null && fileConfig !== undefined && !isPlainObject(fileConfig)) {
    throw new ConfigError(`配置文件格式错误（${configPath}）：根节点必须是对象`)
  }

  return fileConfig
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }

  for (const [key, value] of Object.entries(override)) {
    const existing = result[key]
    result[key] = isPlainObject(value) && isPlainObject(existing) ? deepMerge(existing, value) : value
  }

  return result
}

function firstEnv(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]
    if (value !== undefined && value.trim() !== '') return value
  }
  return undefined
}

function parseBoolean(raw: string, envKey: string): boolean {
  const value = raw.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(value)) return true
  if (['0', 'false', 'no', 'off'].includes(value)) return false
  throw new ConfigError(`环境变量 ${envKey} 必须是布尔值（true/false）`)
}

function setPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  let cursor = target
  for (const key of path.slice(0, -1)) {
    const next = cursor[key]
    if (!isPlainObject(next)) cursor[key] = {}
    cursor = cursor[key] as Record<string, unknown>
  }
  cursor[path[path.length - 1]!] = value
}

function buildEnvOverrides(): Record<string, unknown> {
  const overrides: Record<string, unknown> = {}
  const apply = (path: string[], envKeys: string[], transform?: (value: string, key: string) => unknown): void => {
    const key = envKeys.find((name) => {
      const value = process.env[name]
      return value !== undefined && value.trim() !== ''
    })
    if (!key) return

    const raw = process.env[key]!
    setPath(overrides, path, transform ? transform(raw, key) : raw)
  }

  apply(['server', 'port'], ['GWS_SERVER_PORT'])
  apply(['server', 'corsOrigin'], ['GWS_SERVER_CORS_ORIGIN'])
  apply(['database', 'url'], ['GWS_DATABASE_URL', 'DATABASE_URL'])
  apply(['database', 'debug'], ['GWS_DATABASE_DEBUG'], parseBoolean)
  apply(['auth', 'jwtSecret'], ['GWS_JWT_SECRET', 'JWT_SECRET'])
  apply(['auth', 'accessTokenTtl'], ['GWS_ACCESS_TOKEN_TTL', 'ACCESS_TOKEN_TTL'])
  apply(['security', 'appMasterKey'], ['GWS_APP_MASTER_KEY', 'APP_MASTER_KEY'])
  apply(
    ['security', 'allowInsecureNotifyUrl'],
    ['GWS_ALLOW_INSECURE_NOTIFY_URL', 'GWS_SECURITY_ALLOW_INSECURE_NOTIFY_URL'],
    parseBoolean,
  )
  apply(
    ['security', 'allowPrivateIpNotifyUrl'],
    ['GWS_ALLOW_PRIVATE_IP_NOTIFY_URL', 'GWS_SECURITY_ALLOW_PRIVATE_IP_NOTIFY_URL'],
    parseBoolean,
  )
  apply(['web', 'apiBaseUrl'], ['GWS_WEB_API_BASE_URL'])

  return overrides
}

let cachedConfig: AppConfig | null = null

/** 默认值 < config.yaml < 环境变量 深度合并后的原始配置（尚未做完整 schema 校验）。 */
function loadMergedConfig(requiredFile: boolean): {
  merged: Record<string, unknown>
  configPath: string | null
} {
  loadEnvFiles()

  const configPath = findConfigFile(requiredFile)
  const fileConfig = configPath ? readConfigFile(configPath) : null

  const fileConfigObject = isPlainObject(fileConfig) ? fileConfig : {}
  const merged = deepMerge(configDefaults, deepMerge(fileConfigObject, buildEnvOverrides()))
  return { merged, configPath }
}

/**
 * 加载并校验配置。结果会被缓存；传 `true` 可强制重新加载（测试用）。
 *
 * 配置来源优先级：环境变量 > .env.local / .env > config.yaml。
 */
export function loadConfig(reload = false): AppConfig {
  if (cachedConfig && !reload) return cachedConfig

  const { merged, configPath } = loadMergedConfig(true)
  const parsed = configSchema.safeParse(merged)

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n')
    throw new ConfigError(`配置校验失败（${configPath}）：\n${details}`)
  }

  cachedConfig = parsed.data
  return cachedConfig
}

/** 前后端共用的 `notify_url` 策略开关（与 `@gws/shared` 的 `NotifyUrlPolicy` 同形）。 */
export interface NotifyUrlPolicy {
  /** 是否允许 `http://`（`security.allowInsecureNotifyUrl`）。 */
  allowHttp: boolean
  /** 是否允许本机/内网地址（`security.allowPrivateIpNotifyUrl`）。 */
  allowPrivateIp: boolean
}

const notifyUrlPolicySchema = configSchema.pick({ security: true }).transform((config) => ({
  allowHttp: config.security.allowInsecureNotifyUrl,
  allowPrivateIp: config.security.allowPrivateIpNotifyUrl,
}))

/**
 * 轻量读取 `notify_url` 策略：与 `loadConfig()` 共用同一套
 * 默认值 / config.yaml / 环境变量合并逻辑，但不校验数据库、JWT 等无关必填项，
 * 也不要求 config.yaml 存在（缺失时仅默认值与环境变量生效）。
 *
 * 供 `apps/web/vite.config.ts` 在构建时注入前端校验开关，确保前后端共用一份配置；
 * 服务端仍通过 `loadConfig().security.*` 读取同一来源。每次调用都重新读取，
 * 不使用 `loadConfig()` 的缓存。
 */
export function loadNotifyUrlPolicy(): NotifyUrlPolicy {
  const { merged, configPath } = loadMergedConfig(false)
  const parsed = notifyUrlPolicySchema.safeParse(merged)

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n')
    throw new ConfigError(
      `notify_url 策略配置校验失败（${configPath ?? 'config.yaml 不存在，使用默认值/环境变量'}）：\n${details}`,
    )
  }

  return parsed.data
}

/** 清除配置缓存，下次调用 `loadConfig()` 时重新读取文件与环境变量。 */
export function resetConfigCache(): void {
  cachedConfig = null
}
