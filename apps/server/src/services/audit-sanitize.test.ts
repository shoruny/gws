import { describe, expect, test } from 'bun:test'
import { REDACTED_VALUE, isSensitiveKey, sanitizeDetail } from './audit-sanitize'

describe('audit-sanitize', () => {
  test('识别敏感键名（不区分大小写、按子串匹配）', () => {
    for (const key of [
      'password',
      'initial_password',
      'oldPassword',
      'passwd',
      'secret',
      'client_secret',
      'token',
      'access_token',
      'jwt',
      'jwt_key',
      'push_key',
      'apiKey',
      'public_key',
    ]) {
      expect(isSensitiveKey(key)).toBe(true)
    }

    for (const key of ['username', 'notify_url', 'old_url', 'new_url', 'status', 'backend_id']) {
      expect(isSensitiveKey(key)).toBe(false)
    }
  })

  test('递归脱敏对象、数组与嵌套结构，同时保留非敏感值', () => {
    const detail = {
      backend_id: 'bk_0123456789ab',
      notify_url: 'https://example.com/hook',
      jwt_key: 'jk_plaintext_jwt',
      push_key: 'pk_plaintext_push',
      initial_password: 'PlainPassword123!',
      nested: {
        token: 'token-value',
        safe: 'visible',
        list: [{ secret: 'nested-secret' }, 'plain', 42, true, null],
      },
    }

    const sanitized = sanitizeDetail(detail)

    expect(sanitized).toEqual({
      backend_id: 'bk_0123456789ab',
      notify_url: 'https://example.com/hook',
      jwt_key: REDACTED_VALUE,
      push_key: REDACTED_VALUE,
      initial_password: REDACTED_VALUE,
      nested: {
        token: REDACTED_VALUE,
        safe: 'visible',
        list: [{ secret: REDACTED_VALUE }, 'plain', 42, true, null],
      },
    })
  })

  test('不修改入参对象', () => {
    const detail = {
      jwt_key: 'jk_plaintext',
      nested: { password: 'plain' },
    }

    sanitizeDetail(detail)

    expect(detail.jwt_key).toBe('jk_plaintext')
    expect(detail.nested.password).toBe('plain')
  })

  test('根不是普通对象时返回 null', () => {
    expect(sanitizeDetail(undefined)).toBeNull()
    expect(sanitizeDetail(null)).toBeNull()
    expect(sanitizeDetail('text')).toBeNull()
    expect(sanitizeDetail(123)).toBeNull()
    expect(sanitizeDetail(['array'])).toBeNull()
    expect(sanitizeDetail(new Date())).toBeNull()
  })

  test('非 JSON 安全值与循环引用使用占位符', () => {
    const circular: Record<string, unknown> = { safe: 'ok' }
    circular.self = circular

    const sanitized = sanitizeDetail({
      fn: () => 'x',
      sym: Symbol('s'),
      missing: undefined,
      date: new Date(0),
      big: 10n,
      nan: Number.NaN,
      circular,
    })

    expect(sanitized?.fn).toBe('[unsupported]')
    expect(sanitized?.sym).toBe('[unsupported]')
    expect(sanitized?.missing).toBe('[unsupported]')
    expect(sanitized?.date).toBe('[unsupported]')
    expect(sanitized?.big).toBe('10')
    expect(sanitized?.nan).toBeNull()
    expect(sanitized?.circular).toEqual({ safe: 'ok', self: '[circular]' })
  })

  test('超深嵌套替换为 [max-depth]', () => {
    let value: Record<string, unknown> = { leaf: 'value' }
    for (let i = 0; i < 30; i += 1) {
      value = { level: value }
    }

    const sanitized = sanitizeDetail(value)
    expect(JSON.stringify(sanitized)).toContain('[max-depth]')
  })
})
