/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * 是否允许 http:// 的 notify_url（默认 false，仅 https）。
   * 实际值由 vite.config.ts 从共享配置 `security.allowInsecureNotifyUrl` 注入，
   * 见 src/utils/url.ts；apps/web/.env 中的同名变量仅作已弃用的前端覆盖。
   */
  readonly VITE_ALLOW_HTTP_NOTIFY_URL?: string
  /**
   * 是否允许指向本机/内网 IP 的 notify_url（默认 false）。
   * 实际值由 vite.config.ts 从共享配置 `security.allowPrivateIpNotifyUrl` 注入。
   */
  readonly VITE_ALLOW_PRIVATE_IP_NOTIFY_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
