import type { Role } from '@gws/shared'
import { homePathForRole } from '../../router/guard'

/**
 * 登录成功后的跳转地址。
 *
 * 优先使用守卫写入的 `redirect` 查询参数（仅接受站内绝对路径），
 * 非法值或缺失时回退到角色默认首页。`/login` 自身与协议相对地址
 * （`//host`、`/\host`）一律拒绝，避免登录后被重定向到站外或原地循环。
 */
export function resolveLoginRedirect(raw: unknown, role: Role): string {
  const candidate = Array.isArray(raw) ? raw[0] : raw

  if (
    typeof candidate === 'string' &&
    candidate.startsWith('/') &&
    !candidate.startsWith('//') &&
    !candidate.includes('\\') &&
    candidate !== '/login' &&
    !candidate.startsWith('/login?') &&
    !candidate.startsWith('/login/')
  ) {
    return candidate
  }

  return homePathForRole(role)
}
