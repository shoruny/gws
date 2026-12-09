/**
 * 角色、账号状态与审计动作枚举。
 * 与数据库 CHECK 约束及设计文档第 2 节权限矩阵保持一致。
 */

export enum Role {
  Admin = 'admin',
  Backend = 'backend',
  Service = 'service',
}

export enum AccountStatus {
  Active = 'active',
  Disabled = 'disabled',
}

export enum AuditAction {
  CreateBackend = 'CREATE_BACKEND',
  CreateService = 'CREATE_SERVICE',
  UpdateNotifyUrl = 'UPDATE_NOTIFY_URL',
  UpdateStatus = 'UPDATE_STATUS',
  ResetPassword = 'RESET_PASSWORD',
  ChangePassword = 'CHANGE_PASSWORD',
  RotateJwtKey = 'ROTATE_JWT_KEY',
  RotatePushKey = 'ROTATE_PUSH_KEY',
  ViewJwtKey = 'VIEW_JWT_KEY',
  ViewPushKey = 'VIEW_PUSH_KEY',
}

export const ROLES: readonly Role[] = [Role.Admin, Role.Backend, Role.Service];

export const ACCOUNT_STATUSES: readonly AccountStatus[] = [
  AccountStatus.Active,
  AccountStatus.Disabled,
];

export const AUDIT_ACTIONS: readonly AuditAction[] = [
  AuditAction.CreateBackend,
  AuditAction.CreateService,
  AuditAction.UpdateNotifyUrl,
  AuditAction.UpdateStatus,
  AuditAction.ResetPassword,
  AuditAction.ChangePassword,
  AuditAction.RotateJwtKey,
  AuditAction.RotatePushKey,
  AuditAction.ViewJwtKey,
  AuditAction.ViewPushKey,
];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isAccountStatus(value: unknown): value is AccountStatus {
  return typeof value === 'string' && (ACCOUNT_STATUSES as readonly string[]).includes(value);
}

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && (AUDIT_ACTIONS as readonly string[]).includes(value);
}
