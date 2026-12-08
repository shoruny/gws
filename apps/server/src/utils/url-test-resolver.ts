import type { NotifyUrlResolver, ResolvedAddress } from './url'

const PUBLIC_V4: ResolvedAddress = { address: '93.184.216.34', family: 4 }

/**
 * 测试用 DNS 解析器：把任意主机名解析到一个固定的公网 IP，
 * 让路由 / E2E 测试不依赖真实网络 DNS，保持确定性与可重复性。
 *
 * 字面量 IP、单标签主机名、localhost / *.localhost / *.local 等
 * 在校验早期即被拦截，不会走到本解析器，因此不会掩盖 SSRF 黑名单。
 */
export const publicTestResolver: NotifyUrlResolver = async () => [PUBLIC_V4]
