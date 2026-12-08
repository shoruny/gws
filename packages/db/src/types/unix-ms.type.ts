import { Type } from '@mikro-orm/core'

/**
 * PostgreSQL `BIGINT` 存 Unix 毫秒时间戳，JS 侧为 `number`。
 *
 * 设计文档 D8 约定：所有时间戳统一使用 Unix ms，API 输出 `number`。
 * 该类型同时负责 DB 字符串（`pg` 驱动对大整数默认返回 string）→ number 的转换。
 */
export class UnixMsType extends Type<number, string> {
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
