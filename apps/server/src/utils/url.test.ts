import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import {
  isValidNotifyUrl,
  setNotifyUrlResolver,
  validateNotifyUrl,
  type ResolvedAddress,
} from './url'
import { publicTestResolver } from './url-test-resolver'

const INSECURE_DISALLOWED = { allowInsecure: false }
const INSECURE_ALLOWED = { allowInsecure: true }

/** 单测专用假 DNS：默认把所有主机名解析到公网示例 IP（93.184.216.34）。 */
const PUBLIC_V4: ResolvedAddress[] = [{ address: '93.184.216.34', family: 4 }]

function useResolver(map: Record<string, ResolvedAddress[]>): void {
  setNotifyUrlResolver(async (host) => map[host] ?? PUBLIC_V4)
}

// 基线：所有主机名解析到公网 IP，使本文件不依赖真实网络 DNS。
beforeAll(() => {
  setNotifyUrlResolver(publicTestResolver)
})

afterEach(() => {
  setNotifyUrlResolver(publicTestResolver)
})

describe('validateNotifyUrl 白名单', () => {
  test('接受公网域名（解析到公网 IP）', async () => {
    expect(
      await validateNotifyUrl('https://api.example.com/notify', INSECURE_DISALLOWED),
    ).toBe('https://api.example.com/notify')
    expect(
      await validateNotifyUrl('https://hooks.example.com:8443/cb?x=1', INSECURE_DISALLOWED),
    ).toContain('https://hooks.example.com:8443/cb?x=1')
  })

  test('接受公网 IP 字面量（不走 DNS）', async () => {
    expect(await validateNotifyUrl('https://8.8.8.8/hook', INSECURE_DISALLOWED)).toBe(
      'https://8.8.8.8/hook',
    )
    expect(await isValidNotifyUrl('https://172.32.0.1/hook', INSECURE_DISALLOWED)).toBe(true)
  })
})

describe('validateNotifyUrl 协议', () => {
  test('默认拒绝 http', async () => {
    expect(await isValidNotifyUrl('http://example.com/hook', INSECURE_DISALLOWED)).toBe(false)
    expect(validateNotifyUrl('http://example.com/hook', INSECURE_DISALLOWED)).rejects.toThrow(
      'https',
    )
  })

  test('allowInsecure 时允许 http', async () => {
    expect(await isValidNotifyUrl('http://example.com/hook', INSECURE_ALLOWED)).toBe(true)
  })

  test('拒绝非 http(s) 协议', async () => {
    expect(await isValidNotifyUrl('ftp://example.com/hook', INSECURE_ALLOWED)).toBe(false)
    expect(await isValidNotifyUrl('file:///etc/passwd', INSECURE_ALLOWED)).toBe(false)
  })
})

describe('validateNotifyUrl 字面量黑名单', () => {
  test('拒绝本机与回环', async () => {
    for (const url of [
      'https://localhost/hook',
      'https://api.localhost/hook',
      'https://127.0.0.1/hook',
      'https://127.1.2.3/hook',
      'https://[::1]/hook',
    ]) {
      expect(await isValidNotifyUrl(url, INSECURE_DISALLOWED)).toBe(false)
    }
  })

  test('拒绝内网与链路本地', async () => {
    for (const url of [
      'https://10.1.2.3/hook',
      'https://172.16.0.1/hook',
      'https://172.31.255.255/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[fc00::1]/hook',
      'https://[fd12:3456::1]/hook',
      'https://[fe80::1]/hook',
      // S29.1：NAT64 内嵌内网 IPv4
      'https://[64:ff9b::169.254.169.254]/hook',
      'https://[64:ff9b::127.0.0.1]/hook',
    ]) {
      expect(await isValidNotifyUrl(url, INSECURE_DISALLOWED)).toBe(false)
    }
  })

  test('拒绝文档保留段（RFC 5737）', async () => {
    for (const url of [
      'https://192.0.2.55/hook',
      'https://198.51.100.7/hook',
      'https://203.0.113.9/hook',
    ]) {
      expect(await isValidNotifyUrl(url, INSECURE_DISALLOWED)).toBe(false)
    }
  })

  test('拒绝带 userinfo 的地址', async () => {
    expect(
      await isValidNotifyUrl('https://user:pass@example.com/hook', INSECURE_DISALLOWED),
    ).toBe(false)
  })

  test('拒绝格式无效或缺少主机名的地址', async () => {
    expect(await isValidNotifyUrl('not-a-url', INSECURE_DISALLOWED)).toBe(false)
    expect(await isValidNotifyUrl('https:///hook', INSECURE_DISALLOWED)).toBe(false)
    expect(await isValidNotifyUrl('https://intranet/hook', INSECURE_DISALLOWED)).toBe(false)
  })
})

describe('validateNotifyUrl DNS 解析校验（S29.1）', () => {
  test('拒绝解析到回环的主机名（nip.io 型绕过）', async () => {
    useResolver({
      '127-0-0-1.nip.io': [{ address: '127.0.0.1', family: 4 }],
    })
    expect(
      await isValidNotifyUrl('https://127-0-0-1.nip.io/hook', INSECURE_DISALLOWED),
    ).toBe(false)
    await expect(
      validateNotifyUrl('https://127-0-0-1.nip.io/hook', INSECURE_DISALLOWED),
    ).rejects.toThrow('内网或保留地址')
  })

  test('拒绝解析到元数据地址（169.254.169.254）', async () => {
    useResolver({
      'metadata.internal': [{ address: '169.254.169.254', family: 4 }],
    })
    expect(
      await isValidNotifyUrl('https://metadata.internal/latest/meta-data', INSECURE_DISALLOWED),
    ).toBe(false)
  })

  test('拒绝解析到私网/IPv6 唯一本地地址', async () => {
    useResolver({
      'intranet.example.net': [{ address: '10.9.8.7', family: 4 }],
      'v6internal.example.net': [{ address: 'fd00::15', family: 6 }],
    })
    expect(await isValidNotifyUrl('https://intranet.example.net/hook', INSECURE_DISALLOWED)).toBe(
      false,
    )
    expect(
      await isValidNotifyUrl('https://v6internal.example.net/hook', INSECURE_DISALLOWED),
    ).toBe(false)
  })

  test('多条解析记录中任意一条命中即拒绝（防 DNS rebinding）', async () => {
    useResolver({
      'rebind.example.net': [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    })
    expect(await isValidNotifyUrl('https://rebind.example.net/hook', INSECURE_DISALLOWED)).toBe(
      false,
    )
  })

  test('拒绝 IPv4-mapped 形式的解析结果', async () => {
    useResolver({
      'mapped.example.net': [{ address: '::ffff:10.0.0.5', family: 6 }],
    })
    expect(await isValidNotifyUrl('https://mapped.example.net/hook', INSECURE_DISALLOWED)).toBe(
      false,
    )
  })

  test('解析失败时 fail-closed（拒绝）', async () => {
    setNotifyUrlResolver(async (host) => {
      if (host === 'nx.example.net') throw new Error('ENOTFOUND')
      return PUBLIC_V4
    })
    expect(await isValidNotifyUrl('https://nx.example.net/hook', INSECURE_DISALLOWED)).toBe(false)
    await expect(
      validateNotifyUrl('https://nx.example.net/hook', INSECURE_DISALLOWED),
    ).rejects.toThrow('无法解析')
  })

  test('解析不到任何地址时 fail-closed（拒绝）', async () => {
    useResolver({
      'empty.example.net': [],
    })
    await expect(
      validateNotifyUrl('https://empty.example.net/hook', INSECURE_DISALLOWED),
    ).rejects.toThrow('解析不到任何地址')
  })

  test('接受解析到公网地址的主机名', async () => {
    useResolver({
      'api.example.com': [
        { address: '104.20.23.154', family: 4 },
        { address: '2606:4700:10::6814:179a', family: 6 },
      ],
    })
    expect(
      await validateNotifyUrl('https://api.example.com/webhook/notify', INSECURE_DISALLOWED),
    ).toBe('https://api.example.com/webhook/notify')
  })
})
