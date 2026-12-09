import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import {
  isValidNotifyUrl,
  setNotifyUrlResolver,
  validateNotifyUrl,
  type ResolvedAddress,
} from './url'
import { publicTestResolver } from './url-test-resolver'
import { resetConfigCache } from '@gws/config'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const INSECURE_DISALLOWED = { allowInsecure: false }
const INSECURE_ALLOWED = { allowInsecure: true }
const PRIVATE_ALLOWED = { allowInsecure: false, allowPrivateIp: true }
const HTTP_AND_PRIVATE_ALLOWED = { allowInsecure: true, allowPrivateIp: true }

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

  test('allowInsecure 单独开启时仍拒绝内网地址（两开关独立）', async () => {
    expect(
      await isValidNotifyUrl('http://192.168.1.10/hook', {
        allowInsecure: true,
        allowPrivateIp: false,
      }),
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

describe('validateNotifyUrl 内网放行（allowPrivateIp）', () => {
  test('allowPrivateIp 时允许本机与内网字面量、单标签主机名', async () => {
    for (const url of [
      'https://localhost/hook',
      'https://api.localhost/hook',
      'https://127.0.0.1/hook',
      'https://192.168.1.10/hook',
      'https://10.1.2.3/hook',
      'https://[fd12:3456::1]/hook',
      'https://intranet/hook',
    ]) {
      expect(await isValidNotifyUrl(url, PRIVATE_ALLOWED)).toBe(true)
    }
  })

  test('allowPrivateIp 单独开启时仍拒绝 http（两开关独立）', async () => {
    expect(await isValidNotifyUrl('http://192.168.1.10/hook', PRIVATE_ALLOWED)).toBe(false)
    expect(await isValidNotifyUrl('http://192.168.1.10/hook', HTTP_AND_PRIVATE_ALLOWED)).toBe(true)
    expect(await isValidNotifyUrl('http://example.com/hook', HTTP_AND_PRIVATE_ALLOWED)).toBe(true)
  })

  test('allowPrivateIp 时允许域名解析到内网，解析失败仍拒绝', async () => {
    useResolver({
      'intranet.example.net': [{ address: '10.9.8.7', family: 4 }],
    })
    expect(await isValidNotifyUrl('https://intranet.example.net/hook', PRIVATE_ALLOWED)).toBe(
      true,
    )

    setNotifyUrlResolver(async (host) => {
      if (host === 'nx.example.net') throw new Error('ENOTFOUND')
      return PUBLIC_V4
    })
    expect(await isValidNotifyUrl('https://nx.example.net/hook', PRIVATE_ALLOWED)).toBe(false)
  })
})

describe('validateNotifyUrl 默认策略来自共享配置', () => {
  test('未传选项时读取 GWS_ALLOW_INSECURE_NOTIFY_URL / GWS_ALLOW_PRIVATE_IP_NOTIFY_URL', async () => {
    const envKeys = [
      'GWS_ALLOW_INSECURE_NOTIFY_URL',
      'GWS_SECURITY_ALLOW_INSECURE_NOTIFY_URL',
      'GWS_ALLOW_PRIVATE_IP_NOTIFY_URL',
      'GWS_SECURITY_ALLOW_PRIVATE_IP_NOTIFY_URL',
    ] as const
    const previous = new Map(envKeys.map((key) => [key, process.env[key]]))
    const previousConfigPath = process.env.GWS_CONFIG_PATH
    // 自带最小合法 config.yaml，避免本测试依赖工作区现有的 packages/config/config.yaml
    const tempDir = mkdtempSync(join(tmpdir(), 'gws-url-policy-'))
    const tempConfigPath = join(tempDir, 'config.yaml')
    writeFileSync(
      tempConfigPath,
      [
        'server:',
        '  port: 3000',
        '  corsOrigin: http://localhost:5173',
        'database:',
        '  url: postgresql://user:pass@localhost:5432/gws',
        '  debug: false',
        'auth:',
        '  jwtSecret: test-secret-at-least-32-characters-long',
        '  accessTokenTtl: 2h',
        'security:',
        `  appMasterKey: '${'0'.repeat(64)}'`,
        '  allowInsecureNotifyUrl: false',
        '  allowPrivateIpNotifyUrl: false',
        'web:',
        '  apiBaseUrl: /api/v1',
        '',
      ].join('\n'),
    )
    process.env.GWS_CONFIG_PATH = tempConfigPath
    process.env.GWS_ALLOW_INSECURE_NOTIFY_URL = 'true'
    process.env.GWS_ALLOW_PRIVATE_IP_NOTIFY_URL = 'true'
    delete process.env.GWS_SECURITY_ALLOW_INSECURE_NOTIFY_URL
    delete process.env.GWS_SECURITY_ALLOW_PRIVATE_IP_NOTIFY_URL
    resetConfigCache()

    try {
      // http + 内网字面量仅在两个共享开关都开启时通过
      expect(await isValidNotifyUrl('http://192.168.1.10/hook')).toBe(true)
      expect(await validateNotifyUrl('http://example.com/hook')).toBe('http://example.com/hook')
    } finally {
      for (const key of envKeys) {
        const value = previous.get(key)
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      if (previousConfigPath === undefined) {
        delete process.env.GWS_CONFIG_PATH
      } else {
        process.env.GWS_CONFIG_PATH = previousConfigPath
      }
      resetConfigCache()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
