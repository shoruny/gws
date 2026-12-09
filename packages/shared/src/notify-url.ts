/**
 * `notify_url` 字面量主机/IP 判定（前后端共用，纯函数、无 Node/浏览器专属 API）。
 *
 * 服务端（`apps/server/src/utils/url.ts`）在此基础上做异步 DNS 解析校验；
 * 前端（`apps/web/src/utils/url.ts`）只能判定字面量，无法解析域名。
 * 两端共用本文件可避免回环/私网/保留段黑名单各自维护而漂移。
 *
 * 是否放行 http / 内网地址由共享配置决定（见 `@gws/config` 的
 * `security.allowInsecureNotifyUrl` / `security.allowPrivateIpNotifyUrl`），
 * 本文件只负责判定，不读取任何环境变量。
 */

/** 共享的 notify_url 策略开关（默认均为 `false`）。 */
export interface NotifyUrlPolicy {
  /** 是否允许 `http://`；`false` 时仅允许 `https://`。 */
  allowHttp: boolean
  /** 是否允许本机/内网/保留字面量地址；`false` 时一律拒绝。 */
  allowPrivateIp: boolean
}

export function parseIpv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null

  const octets = match.slice(1, 5).map((part) => Number(part))
  if (octets.some((octet) => octet > 255)) return null
  return octets
}

/** 回环/私网/链路本地/保留/组播等非公网 IPv4 段。 */
export function isNonPublicIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number, number, number]

  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  // 文档保留段（RFC 5737）：192.0.2.0/24、198.51.100.0/24、203.0.113.0/24
  if (a === 192 && b === 0 && octets[2] === 2) return true
  if (a === 198 && b === 51 && octets[2] === 100) return true
  if (a === 203 && b === 0 && octets[2] === 113) return true
  // 基准测试段（RFC 2544）：198.18.0.0/15；CGNAT 100.64.0.0/10；组播/保留 >= 224
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true

  return false
}

/** 非公网 IPv6（含 IPv4-mapped、NAT64 前缀内嵌地址等）。`host` 不带方括号。 */
export function isNonPublicIpv6(host: string): boolean {
  const value = host.toLowerCase()

  if (value === '::' || value === '::1') return true

  // IPv4-mapped：::ffff:127.0.0.1 或 ::ffff:7f00:1（十六进制形式）
  const mapped = /^::ffff:(.+)$/.exec(value)
  if (mapped) {
    const embedded = parseIpv4(mapped[1]!)
    if (embedded) return isNonPublicIpv4(embedded)

    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1]!)
    if (hex) {
      const high = Number.parseInt(hex[1]!, 16)
      const low = Number.parseInt(hex[2]!, 16)
      return isNonPublicIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
    }

    return true
  }

  // ::/96（IPv4-compatible）等非全局地址
  if (value.startsWith('::')) return true
  // NAT64 公网/本地前缀内嵌 IPv4（64:ff9b::/96、64:ff9b:1::/48），末 32 位内嵌 IPv4
  if (/^64:ff9b:1?:/.test(value)) return true
  // fc00::/7 唯一本地地址；fe80::/10 链路本地
  if (/^f[cd]/.test(value)) return true
  if (/^fe[89ab]/.test(value)) return true

  return false
}

/**
 * 字面量主机是否属于本机/内网/保留地址（不含 DNS 解析）。
 * `localhost`、`*.localhost`、`*.local`、单标签主机名直接判定为内网；
 * WHATWG URL 已将 `0x7f.1`、`2130706433` 等写法规范化为点分十进制，
 * 故按点分 IPv4 判断即可。
 */
export function isPrivateOrReservedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true
  }

  const ipv4 = parseIpv4(host)
  if (ipv4) return isNonPublicIpv4(ipv4)

  if (host.includes(':')) return isNonPublicIpv6(host)

  // 单标签主机名（如 `intranet`）无法确认是公网域名，按内网处理。
  return !host.includes('.')
}
