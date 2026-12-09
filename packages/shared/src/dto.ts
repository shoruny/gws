/**
 * 前后端共享的 API 请求 / 响应类型。
 * 约定：数据库 BIGINT 主键与 Unix ms 时间戳在 API 层统一为 `number`（见 PROGRESS D7/D8）。
 */

import type { AccountStatus, AuditAction, Role } from './enums';
import type { ErrorCode } from './errors';

// ---------------------------------------------------------------------------
// 通用结构
// ---------------------------------------------------------------------------

export interface ApiResponse<T> {
  code: ErrorCode;
  message: string;
  data: T;
}

export interface Paginated<T> {
  total: number;
  items: T[];
}

export interface PaginationQuery {
  page?: number;
  page_size?: number;
}

// ---------------------------------------------------------------------------
// 认证与个人接口
// ---------------------------------------------------------------------------

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  user: AuthUser;
}

export interface MeResponse extends AuthUser {
  must_change_password: boolean;
}

export interface ChangePasswordRequest {
  old_password: string;
  new_password: string;
}

// ---------------------------------------------------------------------------
// 管理员：创建账号与账号管理
// ---------------------------------------------------------------------------

export interface CreateBackendRequest {
  username: string;
  notify_url: string;
}

/** 仅创建成功时返回一次明文凭证。 */
export interface CreateBackendResponse {
  id: number;
  username: string;
  backend_id: string;
  notify_url: string;
  initial_password: string;
  jwt_key: string;
  push_key: string;
}

export interface CreateServiceRequest {
  username: string;
}

/** 仅创建成功时返回一次明文密码。 */
export interface CreateServiceResponse {
  id: number;
  username: string;
  initial_password: string;
}

/**
 * 管理员账号列表项。密钥字段只允许出现掩码，禁止 `*_enc` 与明文。
 * backend_id / notify_url / 密钥掩码仅对 backend 角色存在。
 */
export interface AdminAccountItem {
  id: number;
  username: string;
  role: Role;
  status: AccountStatus;
  backend_id?: string;
  notify_url?: string;
  jwt_key_mask?: string;
  push_key_mask?: string;
  jwt_key_updated_at?: number;
  push_key_updated_at?: number;
  created_at: number;
  updated_at: number;
}

export interface AdminAccountListQuery extends PaginationQuery {
  role?: Role;
  status?: AccountStatus;
  keyword?: string;
}

export interface UpdateBackendRequest {
  notify_url?: string;
  status?: AccountStatus;
}

export interface UpdateServiceRequest {
  status?: AccountStatus;
}

/** 重置密码成功时返回一次明文密码。 */
export interface ResetPasswordResponse {
  id: number;
  username: string;
  initial_password: string;
}

// ---------------------------------------------------------------------------
// 后端账号自助接口
// ---------------------------------------------------------------------------

export interface BackendMeResponse {
  id: number;
  username: string;
  role: Role.Backend;
  backend_id: string;
  notify_url: string;
  jwt_key_mask: string;
  push_key_mask: string;
  jwt_key_updated_at: number;
  push_key_updated_at: number;
  status: AccountStatus;
}

/** 后端账号修改自己的通知 URL（仅能修改本人，服务端忽略请求体中的任何账号 id）。 */
export interface UpdateOwnNotifyUrlRequest {
  notify_url: string;
}

/** 修改成功后返回更新后的本人完整配置（与 `GET /backend/me` 同构）。 */
export type UpdateOwnNotifyUrlResponse = BackendMeResponse;

/** 轮换密钥成功时返回一次明文密钥。 */
export interface RotateJwtKeyResponse {
  jwt_key: string;
}

export interface RotatePushKeyResponse {
  push_key: string;
}

/** 后端账号查看自己当前 JWT 密钥时返回明文（审计记录每次查看）。 */
export interface RevealJwtKeyResponse {
  jwt_key: string;
}

/** 后端账号查看自己当前推送密钥时返回明文（审计记录每次查看）。 */
export interface RevealPushKeyResponse {
  push_key: string;
}

// ---------------------------------------------------------------------------
// 服务账号接口（严格零密钥：本类型不得新增任何 key/mask 字段）
// ---------------------------------------------------------------------------

export interface ServiceBackendItem {
  id: number;
  username: string;
  backend_id: string;
  notify_url: string;
  status: AccountStatus;
  created_at: number;
}

export interface ServiceBackendListQuery extends PaginationQuery {
  keyword?: string;
}

export type ServiceBackendListResponse = Paginated<ServiceBackendItem>;

// ---------------------------------------------------------------------------
// 审计日志
// ---------------------------------------------------------------------------

export type AuditDetail = Record<string, unknown> | null;

export interface AuditLogItem {
  id: number;
  action: AuditAction;
  actor_id: number;
  actor_username: string;
  actor_role: Role;
  target_account_id: number | null;
  target_username: string | null;
  detail: AuditDetail;
  ip: string | null;
  created_at: number;
}

export interface AuditLogListQuery extends PaginationQuery {
  start_time?: number;
  end_time?: number;
  /** 仅 admin 允许使用，其他角色传入应被拒绝（见 PROGRESS D11）。 */
  account_id?: number;
}

export type AuditLogListResponse = Paginated<AuditLogItem>;
export type AdminAccountListResponse = Paginated<AdminAccountItem>;
