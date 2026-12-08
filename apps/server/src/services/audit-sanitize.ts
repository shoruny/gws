/**
 * 审计详情脱敏。
 *
 * 设计文档要求 `audit_logs.detail` 严禁出现明文密码 / 密钥（3.3、5）。
 * 这里从机制上保证：只要键名命中敏感词，其值一律替换为 `***`，
 * 且只保留 JSON 可安全表达的标量、数组与普通对象。
 */

/** 键名命中即脱敏（不区分大小写）。 */
const SENSITIVE_KEY_PATTERN = /password|passwd|secret|token|jwt|push_key|key/i

export const REDACTED_VALUE = '***'

/** 防止恶意/异常深层结构导致栈溢出。 */
const MAX_DEPTH = 20

const UNSUPPORTED_VALUE = '[unsupported]'
const MAX_DEPTH_VALUE = '[max-depth]'
const CIRCULAR_VALUE = '[circular]'

export type SanitizedValue =
  | string
  | number
  | boolean
  | null
  | SanitizedValue[]
  | { [key: string]: SanitizedValue }

/** 判断键名是否属于需要脱敏的敏感字段。 */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key)
}

/** 只接受 `{}` / `Object.create(null)` 这类普通对象，拒绝 Date、Map、类实例等。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): SanitizedValue {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return value.toString()

  if (depth >= MAX_DEPTH) return MAX_DEPTH_VALUE

  if (Array.isArray(value)) {
    if (seen.has(value)) return CIRCULAR_VALUE
    seen.add(value)
    const result = value.map((item) => sanitizeValue(item, depth + 1, seen))
    seen.delete(value)
    return result
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) return CIRCULAR_VALUE
    seen.add(value)
    const result: Record<string, SanitizedValue> = {}
    for (const [key, item] of Object.entries(value)) {
      result[key] = isSensitiveKey(key)
        ? REDACTED_VALUE
        : sanitizeValue(item, depth + 1, seen)
    }
    seen.delete(value)
    return result
  }

  // 函数、Symbol、undefined、Date、Map 等不允许写入审计详情。
  return UNSUPPORTED_VALUE
}

/**
 * 递归清洗审计详情。
 *
 * - 根必须是普通对象或 null；其它类型直接视为无详情。
 * - 敏感键名的值替换为 `***`（不再递归其内部）。
 * - 数组与嵌套对象逐个清洗；非 JSON 安全值转为占位符。
 * - 不修改入参对象。
 */
export function sanitizeDetail(
  detail: unknown,
): Record<string, SanitizedValue> | null {
  if (detail === undefined || detail === null) return null
  if (!isPlainObject(detail)) return null

  const sanitized = sanitizeValue(detail, 0, new WeakSet<object>())
  // 根已通过 isPlainObject 校验，sanitizeValue 必然返回对象。
  return sanitized as Record<string, SanitizedValue>
}
