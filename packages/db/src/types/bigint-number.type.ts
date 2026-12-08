import { Type } from '@mikro-orm/core'

/**
 * PostgreSQL `bigint` ↔ JS `number`。
 *
 * 设计文档 D7 约定：主键/外键使用 `BIGSERIAL` / `BIGINT`，API 输出 `number`。
 * 本项目的 id 远小于 `Number.MAX_SAFE_INTEGER`（2^53-1），因此统一在 ORM 类型层
 * 直接转换为 number，避免每个 DTO 都做一次 `Number(...)` 转换。
 */
export class BigIntNumberType extends Type<number, string> {
  override getColumnType(): string {
    return 'bigint'
  }

  override convertToDatabaseValue(value: number | string): string {
    return String(value)
  }

  override convertToJSValue(value: string | number | bigint): number {
    return typeof value === 'number' ? value : Number(value)
  }

  override compareAsType(): string {
    return 'number'
  }

  override get runtimeType(): string {
    return 'number'
  }
}
