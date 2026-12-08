import { setNotifyUrlResolver } from './url'
import { publicTestResolver } from './url-test-resolver'

/**
 * 测试入口副作用：安装确定性的公网 DNS 解析器。
 * 路由测试与 E2E 预加载本模块即可，避免依赖真实网络 DNS。
 * `url.test.ts` 会在每个用例后重置回该解析器，保持基线一致。
 */
setNotifyUrlResolver(publicTestResolver)
