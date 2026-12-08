import { lookup } from 'node:dns/promises'
import { loadConfig } from '@gws/config'

/**
 * `notify_url` 安全校验（设计文档 5.4 + S29.1）：
 * - 默认仅允许 `https`；`allowInsecureNotifyUrl=true` 时额外允许 `http`
 * - 拒绝带 userinfo 的 URL
 * - 拒绝 localhost、*.localhost、*.local 等本机/内网主机名
 * - IPv4/IPv6 字面量直接按保留段黑名单校验（含 NAT64、CGNAT、文档保留段）
 * - 域名主机名必须能解析，且**任意一条**解析结果落到保留段即拒绝
 *   （防 DNS 缓存指向内网/回环/元数据地址的实际绕过，如 `*.nip.io`、
 *   `metadata.google.internal`、`localtest.me`）
 */

export interface NotifyUrlOptions {
  /** 未提供时读取 `security.allowInsecureNotifyUrl`。 */
  allowInsecure?: boolean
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

function parseIpv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null

  const octets = match.slice(1, 5).map((part) => Number(part))
  if (octets.some((octet) => octet > 255)) return null
  return octets
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number, number, number]

  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  // 文档保留段（RFC 5737）：192.0.2.0/24、198.51.100.0/24、203.0.113.0/24
  if (a === 192 && b === 0 && octets[2] === 2) return true
  if (a === 198 && b === 51 && octets[2] === 100) return true
  if (a === 203 && b === 0 && octets[2] === 113) return true
  // 基准测试段（RFC 2544）：198.18.0.0/15
  if (a === 198 && (b === 18 || b === 19)) return true
  // CGNAT / 保留 / 组播地址
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true

  return false
}

function isBlockedIpv6(host: string): boolean {
  const value = host.toLowerCase()

  if (value === '::' || value === '::1') return true

  // IPv4-mapped：::ffff:127.0.0.1 或 ::ffff:7f00:1（十六进制形式）
  const mapped = /^::ffff:(.+)$/.exec(value)
  if (mapped) {
    const embedded = parseIpv4(mapped[1]!)
    if (embedded) return isBlockedIpv4(embedded)

    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1]!)
    if (hex) {
      const high = Number.parseInt(hex[1]!, 16)
      const low = Number.parseInt(hex[2]!, 16)
      return isBlockedIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
    }

    return true
  }

  // ::/96（IPv4-compatible）等非全局地址
  if (value.startsWith('::')) return true
  // NAT64 有公网前缀 64:ff9b::/96（RFC 6052）与本地用 64:ff9b:1::/48（RFC 8215），末 32 位内嵌 IPv4
  if (/^64:ff9b:1?:/.test(value)) return true
  // fc00::/7 唯一本地地址
  if (/^f[cd]/.test(value)) return true
  // fe80::/10 链路本地
  if (/^fe[89ab]/.test(value)) return true

  return false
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
 * 任意一条解析结果为回环/私网/链路本地/保留/元数据地址时拒绝。
 */
export async function validateNotifyUrl(
  raw: string,
  options: NotifyUrlOptions = {},
): Promise<string> {
  const allowInsecure =
    options.allowInsecure ?? loadConfig().security.allowInsecureNotifyUrl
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
    throw new NotifyUrlError('notify_url 不允许指向本机或内网主机')
  }

  const ipv4 = parseIpv4(host)
  if (ipv4) {
    if (isBlockedIpv4(ipv4)) {
      throw new NotifyUrlError('notify_url 不允许指向内网或保留地址')
    }
    return url.toString()
  }

  if (host.includes(':')) {
    if (isBlockedIpv6(host)) {
      throw new NotifyUrlError('notify_url 不允许指向内网或保留地址')
    }
    return url.toString()
  }

  // 单标签主机名（如 intranet）无法确认是公网，直接拒绝。
  if (!host.includes('.')) {
    throw new NotifyUrlError('notify_url 主机名无效')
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
  for (const { address, family } of addresses) {
    const blocked =
      family === 6
        ? isBlockedIpv6(address.toLowerCase())
        : (() => {
            const octets = parseIpv4(address)
            return octets !== null && isBlockedIpv4(octets)
          })()
    if (blocked) {
      throw new NotifyUrlError('notify_url 不允许解析到内网或保留地址')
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
