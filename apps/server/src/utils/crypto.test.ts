import { describe, expect, test } from 'bun:test'
import { decodeMasterKey, decryptSecret, encryptSecret } from './crypto'

// 64 位 Hex = 32 字节
const MASTER_KEY = 'a'.repeat(64)
const OTHER_KEY = 'b'.repeat(64)

describe('decodeMasterKey', () => {
  test('接受 64 位 Hex 与 32 字节 Base64', () => {
    expect(decodeMasterKey(MASTER_KEY)).toHaveLength(32)
    expect(decodeMasterKey(Buffer.alloc(32, 7).toString('base64'))).toHaveLength(32)
  })

  test('拒绝长度不符的密钥', () => {
    expect(() => decodeMasterKey('abcd')).toThrow()
  })
})

describe('AES-256-GCM', () => {
  test('加解密往返一致', async () => {
    const plaintext = 'jk_example-secret-value'
    const encrypted = await encryptSecret(plaintext, MASTER_KEY)

    expect(await decryptSecret(encrypted, MASTER_KEY)).toBe(plaintext)
  })

  test('密文格式为 v1:<iv>:<tag>:<cipher>', async () => {
    const encrypted = await encryptSecret('payload', MASTER_KEY)
    const parts = encrypted.split(':')

    expect(parts).toHaveLength(4)
    expect(parts[0]).toBe('v1')
    expect(Buffer.from(parts[1]!, 'base64')).toHaveLength(12)
    expect(Buffer.from(parts[2]!, 'base64')).toHaveLength(16)
  })

  test('同一明文每次加密使用不同 IV', async () => {
    const first = await encryptSecret('same', MASTER_KEY)
    const second = await encryptSecret('same', MASTER_KEY)

    expect(first).not.toBe(second)
  })

  test('篡改密文后解密失败', async () => {
    const encrypted = await encryptSecret('tamper-me', MASTER_KEY)
    const parts = encrypted.split(':')
    const tampered = [parts[0], parts[1], Buffer.alloc(16).toString('base64'), parts[3]].join(':')

    expect(tampered).not.toBe(encrypted)
    await expect(decryptSecret(tampered, MASTER_KEY)).rejects.toThrow('密文解密失败')
  })

  test('错误密钥解密失败', async () => {
    const encrypted = await encryptSecret('secret', MASTER_KEY)
    await expect(decryptSecret(encrypted, OTHER_KEY)).rejects.toThrow('密文解密失败')
  })

  test('拒绝非法密文格式', async () => {
    await expect(decryptSecret('v2:a:b:c', MASTER_KEY)).rejects.toThrow('密文格式无效')
    await expect(decryptSecret('not-a-cipher', MASTER_KEY)).rejects.toThrow('密文格式无效')
  })
})
