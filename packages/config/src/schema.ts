import { z } from 'zod'

/**
 * 32 字节主密钥：接受标准/URL-safe Base64（解码后 32 字节）或 64 位 Hex。
 */
export function is32ByteKey(value: string): boolean {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return true
  if (!/^[A-Za-z0-9+/=_-]+$/.test(value)) return false

  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  try {
    return Buffer.from(normalized, 'base64').length === 32
  } catch {
    return false
  }
}

/** access token 有效期：`30m` / `2h` / `7d` 或正整数秒。 */
export const accessTokenTtlSchema = z.union([
  z
    .string()
    .regex(/^\d+[smhd]$/, 'auth.accessTokenTtl 必须是形如 30m / 2h / 7d 的时长或正整数秒'),
  z.coerce
    .number()
    .int('auth.accessTokenTtl 必须是整数')
    .positive('auth.accessTokenTtl 必须大于 0'),
])

export const configSchema = z.object({
  server: z
    .object({
      port: z.coerce
        .number({ invalid_type_error: 'server.port 必须是数字' })
        .int('server.port 必须是整数')
        .min(1, 'server.port 必须在 1-65535 之间')
        .max(65535, 'server.port 必须在 1-65535 之间')
        .default(3000),
      corsOrigin: z.string().min(1, 'server.corsOrigin 不能为空').default('http://localhost:5173'),
    }),

  database: z
    .object({
      url: z
        .string({ required_error: 'database.url 不能为空' })
        .min(1, 'database.url 不能为空')
        .refine((value) => /^postgres(ql)?:\/\//.test(value), {
          message: 'database.url 必须是以 postgresql:// 开头的连接串',
        }),
      debug: z.boolean({ invalid_type_error: 'database.debug 必须是布尔值' }).default(false),
    }),

  auth: z
    .object({
      jwtSecret: z
        .string({ required_error: 'auth.jwtSecret 不能为空' })
        .min(32, 'auth.jwtSecret 长度必须不少于 32 个字符'),
      accessTokenTtl: accessTokenTtlSchema.default('2h'),
    }),

  security: z
    .object({
      appMasterKey: z
        .string({ required_error: 'security.appMasterKey 不能为空' })
        .refine(is32ByteKey, {
          message: 'security.appMasterKey 必须是 32 字节的 Base64 或 64 位 Hex 字符串',
        }),
      allowInsecureNotifyUrl: z
        .boolean({ invalid_type_error: 'security.allowInsecureNotifyUrl 必须是布尔值' })
        .default(false),
      allowPrivateIpNotifyUrl: z
        .boolean({ invalid_type_error: 'security.allowPrivateIpNotifyUrl 必须是布尔值' })
        .default(false),
    }),

  web: z
    .object({
      apiBaseUrl: z.string().min(1, 'web.apiBaseUrl 不能为空').default('/api/v1'),
    }),
})

/** 非敏感默认值；与文件配置、环境变量按顺序深度合并。 */
export const configDefaults = {
  server: {
    port: 3000,
    corsOrigin: 'http://localhost:5173',
  },
  database: {
    debug: false,
  },
  auth: {
    accessTokenTtl: '2h',
  },
  security: {
    allowInsecureNotifyUrl: false,
    allowPrivateIpNotifyUrl: false,
  },
  web: {
    apiBaseUrl: '/api/v1',
  },
}

export type AppConfig = z.infer<typeof configSchema>
export type AppConfigInput = z.input<typeof configSchema>
