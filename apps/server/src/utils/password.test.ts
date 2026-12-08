import { describe, expect, test } from 'bun:test'
import { generatePassword, hashPassword, verifyPassword } from './password'

const UPPERCASE = /[A-Z]/
const LOWERCASE = /[a-z]/
const DIGITS = /[0-9]/
const SPECIAL = /[!@#$%^&*_\-+=?]/
const CONFUSING = /[0O1lI]/

describe('generatePassword', () => {
  test('生成 16 位密码并覆盖四类字符', () => {
    const password = generatePassword()

    expect(password).toHaveLength(16)
    expect(password).toMatch(UPPERCASE)
    expect(password).toMatch(LOWERCASE)
    expect(password).toMatch(DIGITS)
    expect(password).toMatch(SPECIAL)
  })

  test('排除易混淆字符', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(generatePassword()).not.toMatch(CONFUSING)
    }
  })

  test('每次生成结果不同', () => {
    const samples = new Set(Array.from({ length: 100 }, () => generatePassword()))
    expect(samples.size).toBe(100)
  })

  test('支持自定义长度', () => {
    expect(generatePassword(24)).toHaveLength(24)
  })

  test('拒绝过短长度', () => {
    expect(() => generatePassword(3)).toThrow()
  })
})

describe('hashPassword / verifyPassword', () => {
  test('Argon2id 往返校验，且哈希不等于明文', async () => {
    const password = generatePassword()
    const hash = await hashPassword(password)

    expect(hash.startsWith('$argon2id$')).toBe(true)
    expect(hash).not.toContain(password)
    expect(await verifyPassword(password, hash)).toBe(true)
  })

  test('错误密码与非法哈希均返回 false', async () => {
    const password = generatePassword()
    const hash = await hashPassword(password)

    expect(await verifyPassword(`${password}x`, hash)).toBe(false)
    expect(await verifyPassword(password, 'not-a-hash')).toBe(false)
    expect(await verifyPassword('', hash)).toBe(false)
  })
})
