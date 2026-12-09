/**
 * `notify_url` 前端校验与运行时策略（构建时由 Vite 注入）。
 *
 * 策略来源是前后端共享配置 `@gws/config` 的
 * `security.allowInsecureNotifyUrl` / `security.allowPrivateIpNotifyUrl`
 * （`packages/config/config.yaml` 或环境变量 `GWS_ALLOW_INSECURE_NOTIFY_URL` /
 * `GWS_ALLOW_PRIVATE_IP_NOTIFY_URL`）；`apps/web/vite.config.ts` 在构建时
 * 调用 `loadNotifyUrlPolicy()` 并注入为 `VITE_ALLOW_HTTP_NOTIFY_URL` /
 * `VITE_ALLOW_PRIVATE_IP_NOTIFY_URL`，服务端读取同一来源，两端不会漂移。
 * `apps/web/.env` 中的同名 `VITE_*` 仅作已弃用的前端覆盖（见 vite.config.ts），
 * 新配置请只改共享配置；改后需重启 dev server / 重新 build 前端并重启服务端。
 *
 * 默认均不允许：`http://` 与本机/内网字面量地址都会被前端提前拦截，
 * 与服务端在保存时的校验口径一致。注意前端只能校验字面量主机/IP、
 * 无法做 DNS 解析，域名解析到内网地址的情形仍由服务端在保存时判定
 * （服务端同样受共享策略控制）。字面量黑名单与后端共用 `@gws/shared`。
 */

import { isPrivateOrReservedHost } from '@gws/shared'

export { isPrivateOrReservedHost }

function parseBooleanEnv(value: string | undefined): boolean {
  if (value === undefined) return false
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
}

/**
 * 是否允许 `http://` 的 notify_url。
 * 由 vite 从共享策略 `security.allowInsecureNotifyUrl` 注入
 * `VITE_ALLOW_HTTP_NOTIFY_URL`，默认 `false`（仅 `https://`）。
 */
export const ALLOW_HTTP_NOTIFY_URL = parseBooleanEnv(
  import.meta.env.VITE_ALLOW_HTTP_NOTIFY_URL,
)

/**
 * 是否允许指向本机/内网地址的 notify_url。
 * 由 vite 从共享策略 `security.allowPrivateIpNotifyUrl` 注入
 * `VITE_ALLOW_PRIVATE_IP_NOTIFY_URL`，默认 `false`。
 */
export const ALLOW_PRIVATE_IP_NOTIFY_URL = parseBooleanEnv(
  import.meta.env.VITE_ALLOW_PRIVATE_IP_NOTIFY_URL,
)

/** notify_url 输入框占位提示，随共享策略的 `allowHttp` 变化。 */
export const notifyUrlPlaceholder = ALLOW_HTTP_NOTIFY_URL
  ? 'http(s)://example.com/notify'
  : 'https://example.com/notify'

export interface NotifyUrlValidationOptions {
  /** 是否允许 `http://`；未提供时读取共享策略注入值。 */
  allowHttp?: boolean
  /** 是否允许本机/内网字面量地址；未提供时读取共享策略注入值。 */
  allowPrivateIp?: boolean
}

/** 去除首尾空白后的 notify_url 原文（不做其他规范化，与服务端保存口径一致）。 */
export function normalizeNotifyUrl(value: string): string {
  return value.trim()
}

function normalizeHost(url: URL): string {
  let host = url.hostname.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  return host.replace(/\.$/, '')
}

/**
 * 校验 notify_url。合法返回 `null`，非法返回可直接展示给用户的错误信息。
 * 未传选项时使用构建时注入的共享策略（默认均不允许 http 与内网地址）。
 */
export function validateNotifyUrl(
  value: string,
  options: NotifyUrlValidationOptions = {},
): string | null {
  const allowHttp = options.allowHttp ?? ALLOW_HTTP_NOTIFY_URL
  const allowPrivateIp = options.allowPrivateIp ?? ALLOW_PRIVATE_IP_NOTIFY_URL
  const normalized = normalizeNotifyUrl(value)

  if (!normalized) return '请输入通知 URL'

  let url: URL
  try {
    url = new URL(normalized)
  } catch {
    return allowHttp ? '请输入合法的 http/https URL' : '请输入合法的 https URL'
  }

  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    return allowHttp ? '请输入合法的 http/https URL' : '仅允许 https:// 地址（不允许 http://）'
  }

  if (url.username !== '' || url.password !== '') {
    return 'URL 不允许包含用户名或密码'
  }

  const host = normalizeHost(url)
  if (!host) return 'URL 缺少主机名'

  if (!allowPrivateIp && isPrivateOrReservedHost(host)) {
    return 'URL 不允许指向本机或内网地址（本地/内网调试请开启共享配置 security.allowPrivateIpNotifyUrl）'
  }

  return null
}

/** 布尔版校验，供表单实时提示等场景使用。 */
export function isValidNotifyUrl(
  value: string,
  options: NotifyUrlValidationOptions = {},
): boolean {
  return validateNotifyUrl(value, options) === null
}
