/**
 * 统一错误码。与设计文档 4.1 的 `{ code, message, data }` 响应格式配套使用。
 */

export const ErrorCode = {
  /** 成功 */
  OK: 0,
  /** 请求参数错误（含 Zod 校验失败） */
  BAD_REQUEST: 40001,
  /** 未认证或 Token 无效/过期 */
  UNAUTHORIZED: 40101,
  /** 用户名或密码错误（不区分具体原因） */
  INVALID_CREDENTIALS: 40102,
  /** 无权限访问该资源 */
  FORBIDDEN: 40301,
  /** 资源不存在 */
  NOT_FOUND: 40401,
  /** 请求方法不允许 */
  METHOD_NOT_ALLOWED: 40501,
  /** 资源冲突（如用户名已存在） */
  CONFLICT: 40901,
  /** 账号已被禁用 */
  ACCOUNT_DISABLED: 42301,
  /** 服务器内部错误 */
  INTERNAL_ERROR: 50001,
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** 错误码对应的默认中文提示，业务层可按需覆盖。 */
export const ErrorMessage: Readonly<Record<ErrorCode, string>> = {
  [ErrorCode.OK]: 'ok',
  [ErrorCode.BAD_REQUEST]: '请求参数错误',
  [ErrorCode.UNAUTHORIZED]: '未认证或登录已过期',
  [ErrorCode.INVALID_CREDENTIALS]: '用户名或密码错误',
  [ErrorCode.FORBIDDEN]: '无权访问该资源',
  [ErrorCode.NOT_FOUND]: '资源不存在',
  [ErrorCode.METHOD_NOT_ALLOWED]: '请求方法不允许',
  [ErrorCode.CONFLICT]: '资源已存在',
  [ErrorCode.ACCOUNT_DISABLED]: '账号已被禁用',
  [ErrorCode.INTERNAL_ERROR]: '服务器内部错误',
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'number' && Object.values(ErrorCode).includes(value as ErrorCode);
}
