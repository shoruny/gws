import { describe, expect, test } from 'bun:test'
import { generateBackendId, generateJwtKey, generatePushKey } from './keys'

describe('generateJwtKey / generatePushKey', () => {
  test('前缀正确且随机部分为 32 字节 Base64URL', () => {
    for (const [key, prefix] of [
      [generateJwtKey(), 'jk_'],
      [generatePushKey(), 'pk_'],
    ] as const) {
      expect(key.startsWith(prefix)).toBe(true)

      const payload = key.slice(prefix.length)
      expect(payload).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(Buffer.from(payload, 'base64url')).toHaveLength(32)
    }
  })

  test('每次生成结果不同', () => {
    const jwtKeys = new Set(Array.from({ length: 20 }, () => generateJwtKey()))
    const pushKeys = new Set(Array.from({ length: 20 }, () => generatePushKey()))

    expect(jwtKeys.size).toBe(20)
    expect(pushKeys.size).toBe(20)
  })
})

describe('generateBackendId', () => {
  test('形如 bk_ + 12 位 hex', () => {
    const id = generateBackendId()
    expect(id).toMatch(/^bk_[0-9a-f]{12}$/)
  })

  test('每次生成结果不同', () => {
    expect(new Set(Array.from({ length: 20 }, () => generateBackendId())).size).toBe(20)
  })
})
