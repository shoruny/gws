import { lookup } from 'node:dns/promises'
import { loadConfig } from '@gws/config'
import { isNonPublicIpv4, isNonPublicIpv6, parseIpv4 } from '@gws/shared'

/**
 * `notify_url` 安全校验（设计文档 5.4 + S29.1）：
 * - 默认仅允许 `https`；`allowInsecureNotifyUrl=true` 时额外允许 `http`
 * - 默认拒绝本机/内网/保留字面量地址；`allowPrivateIpNotifyUrl=true` 时放行
 *   （含 `localhost`、`*.localhost`、`*.local`、单标签主机名与解析到内网的域名）
 * - 拒绝带 userinfo 的 URL
 * - 域名主机名必须能解析，且任意一条解析结果落到保留段即拒绝（未放行内网时，
 *   防 DNS 缓存指向内网/回环/元数据地址的实际绕过，如 `*.nip.io`、
 *   `metadata.google.internal`、`localtest.me`）
 *
 * 两个开关均为 `@gws/config` 的前后端共享配置（`security.allowInsecureNotifyUrl`
 * / `security.allowPrivateIpNotifyUrl`，环境变量 `GWS_ALLOW_INSECURE_NOTIFY_URL`
 * / `GWS_ALLOW_PRIVATE_IP_NOTIFY_URL`），前端构建时由 vite 注入同一份策略。
 * 默认均为 `false`；仅本地/内网调试时才应开启，生产环境开启内网放行存在
 * SSRF / 云元数据地址访问风险。字面量黑名单与前端共用 `@gws/shared`。
 */

export interface NotifyUrlOptions {
  /** 未提供时读取 `security.allowInsecureNotifyUrl`（是否允许 `http`）。 */
  allowInsecure?: boolean
  /** 未提供时读取 `security.allowPrivateIpNotifyUrl`（是否允许本机/内网地址）。 */
  allowPrivateIp?: boolean
}

/** 一条 DNS 解析结果；`family` 为 `4` 或 `6`。 */
export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

/** DNS 解析函数签名；默认使用 `node:dns/promises` 的 `lookup`。 */
export type NotifyUrlResolver = (host: string) => Promise<ResolvedAddress[]>

const defaultResolver: NotifyUrlResolver = async (host) => {
  const records = await lookup(host, { all: true, verbatim: true })
  return records.map((record) => ({
    address: record.address,
    family: (record.family === 6 ? 6 : 4) as 4 | 6,
  }))
}

let customResolver: NotifyUrlResolver | null = null

/**
 * 注入自定义 DNS 解析（仅供单元/路由测试使用）。
 * 传 `null` 恢复默认的真实解析。
 */
export function setNotifyUrlResolver(resolver: NotifyUrlResolver | null): void {
  customResolver = resolver
}

function getResolver(): NotifyUrlResolver {
  return customResolver ?? defaultResolver
}

export class NotifyUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotifyUrlError'
  }
}

function normalizeHost(url: URL): string {
  let host = url.hostname.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  return host.replace(/\.$/, '')
}

/**
 * 校验并返回规范化后的 URL。非法时抛 `NotifyUrlError`。
 *
 * 域名主机名会真实解析一次：解析失败时 fail-closed（拒绝），
 * 任意一条解析结果为回环/私网/链路本地/保留/元数据地址时拒绝
 * （`allowPrivateIp=true` 时例外：解析到内网也放行，但解析失败仍拒绝）。
 */
export async function validateNotifyUrl(
  raw: string,
  options: NotifyUrlOptions = {},
): Promise<string> {
  // 显式传参时不读取配置（便于单测不依赖环境），未传时才走共享配置默认值
  const allowInsecure = options.allowInsecure ?? loadConfig().security.allowInsecureNotifyUrl
  const allowPrivateIp = options.allowPrivateIp ?? loadConfig().security.allowPrivateIpNotifyUrl
  const value = raw.trim()

  if (value.length === 0) throw new NotifyUrlError('notify_url 不能为空')

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new NotifyUrlError('notify_url 格式无效')
  }

  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) {
    throw new NotifyUrlError(
      allowInsecure ? 'notify_url 必须是 http 或 https 地址' : 'notify_url 必须是 https 地址',
    )
  }

  if (url.username !== '' || url.password !== '') {
    throw new NotifyUrlError('notify_url 不允许包含用户名或密码')
  }

  const host = normalizeHost(url)
  if (host.length === 0) throw new NotifyUrlError('notify_url 缺少主机名')

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    if (!allowPrivateIp) {
      throw new NotifyUrlError('notify_url 不允许指向本机或内网主机')
    }
    return url.toString()
  }

  const ipv4 = parseIpv4(host)
  if (ipv4) {
    if (!allowPrivateIp && isNonPublicIpv4(ipv4)) {
      throw new NotifyUrlError('notify_url 不允许指向内网或保留地址')
    }
    return url.toString()
  }

  if (host.includes(':')) {
    if (!allowPrivateIp && isNonPublicIpv6(host)) {
      throw new NotifyUrlError('notify_url 不允许指向内网或保留地址')
    }
    return url.toString()
  }

  // 单标签主机名（如 intranet）无法确认是公网，直接拒绝（除非放行内网）。
  if (!host.includes('.')) {
    if (!allowPrivateIp) {
      throw new NotifyUrlError('notify_url 主机名无效')
    }
    return url.toString()
  }

  // S29.1：域名主机名必须解析后逐条校验，防 DNS 指向内网/回环/元数据地址。
  let addresses: ResolvedAddress[]
  try {
    addresses = await getResolver()(host)
  } catch {
    throw new NotifyUrlError('notify_url 主机名无法解析，已拒绝')
  }
  if (addresses.length === 0) {
    throw new NotifyUrlError('notify_url 主机名解析不到任何地址')
  }
  if (!allowPrivateIp) {
    for (const { address, family } of addresses) {
      const blocked =
        family === 6
          ? isNonPublicIpv6(address.toLowerCase())
          : (() => {
              const octets = parseIpv4(address)
              return octets !== null && isNonPublicIpv4(octets)
            })()
      if (blocked) {
        throw new NotifyUrlError('notify_url 不允许解析到内网或保留地址')
      }
    }
  }

  return url.toString()
}

/** 布尔版校验，供表单实时提示等场景使用。 */
export async function isValidNotifyUrl(
  raw: string,
  options: NotifyUrlOptions = {},
): Promise<boolean> {
  try {
    await validateNotifyUrl(raw, options)
    return true
  } catch {
    return false
  }
}
