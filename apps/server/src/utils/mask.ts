/**
 * 密钥掩码（设计文档 5.2）：保留两字母前缀与末 4 位，例如 `jk_****a1b2`。
 * 掩码仅用于展示，不能反推出明文。
 */

const KEY_PREFIXES = new Set(['jk', 'pk'])

export function maskKey(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error('密钥不能为空')

  const match = /^([A-Za-z]{2})_(.+)$/.exec(trimmed)
  const prefix = match?.[1]?.toLowerCase() ?? trimmed.slice(0, 2).toLowerCase()
  const last4 = trimmed.slice(-4)

  return `${prefix}_****${last4}`
}

/** 校验密钥前缀并生成掩码；前缀不是 `jk_` / `pk_` 时抛错。 */
export function maskPrefixedKey(value: string, expectedPrefix?: 'jk' | 'pk'): string {
  const match = /^([A-Za-z]{2})_/.exec(value.trim())
  const prefix = match?.[1]?.toLowerCase()

  if (!prefix || !KEY_PREFIXES.has(prefix)) {
    throw new Error('密钥前缀无效')
  }
  if (expectedPrefix && prefix !== expectedPrefix) {
    throw new Error(`密钥前缀必须是 ${expectedPrefix}_`)
  }

  return maskKey(value)
}

export function maskJwtKey(value: string): string {
  return maskPrefixedKey(value, 'jk')
}

export function maskPushKey(value: string): string {
  return maskPrefixedKey(value, 'pk')
}
