/**
 * E2E 预加载：为自动启动的 server 子进程安装确定性的公网 DNS 解析器，
 * 使 `notify_url` 校验不依赖真实网络 DNS（E2E 夹具使用 api.example.com 等）。
 * 通过 `bun --preload ./scripts/e2e-resolver.ts src/index.ts` 加载。
 */
import '../src/utils/url-test-setup'
