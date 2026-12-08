import { describe, expect, test } from 'bun:test'
import { generateJwtKey, generatePushKey } from './keys'
import { maskJwtKey, maskKey, maskPushKey } from './mask'

describe('maskKey', () => {
  test('保留前缀与末 4 位', () => {
    expect(maskKey('jk_0123456789abcdefa1b2')).toBe('jk_****a1b2')
    expect(maskKey('pk_abcdef01234567893c1d')).toBe('pk_****3c1d')
  })

  test('与生成的密钥末 4 位一致', () => {
    const jwtKey = generateJwtKey()
    const pushKey = generatePushKey()

    expect(maskJwtKey(jwtKey)).toBe(`jk_****${jwtKey.slice(-4)}`)
    expect(maskPushKey(pushKey)).toBe(`pk_****${pushKey.slice(-4)}`)
  })

  test('拒绝空值与错误前缀', () => {
    expect(() => maskKey('')).toThrow()
    expect(() => maskJwtKey('pk_0123456789abcdef')).toThrow()
    expect(() => maskJwtKey('xx_0123456789abcdef')).toThrow()
  })
})
