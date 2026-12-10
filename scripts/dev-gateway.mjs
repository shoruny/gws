import fs from 'node:fs';
import https from 'node:https';
import { createProxyMiddleware } from 'http-proxy-middleware';
const sslOptions = {
  key: fs.readFileSync('scripts/certs/custom.key'),
  cert: fs.readFileSync('scripts/certs/custom.crt'),
};
// 1. 后端 API 代理 (保留原始 /api/xxx 路径直接转发给 3000)
const apiProxy = createProxyMiddleware({
  target: 'http://127.0.0.1:3000',
  changeOrigin: true,
});

// 2. 前端 Vite 代理 (包含普通页面、模块依赖以及 HMR 热更新 WebSocket)
const viteProxy = createProxyMiddleware({
  target: 'http://127.0.0.1:5173',
  changeOrigin: true,
  ws: true,
});

// 3. Rust WebSocket 服务代理 (apps/ws，默认监听 8081)
const wsProxy = createProxyMiddleware({
  target: 'http://127.0.0.1:8081',
  changeOrigin: true,
  ws: true,
});

const server = https.createServer(sslOptions, (req, res) => {
  const url = req.url || '/';

  // 精确匹配 /api 或 /api/ 开头，防止误伤前端名为 /apiv2 或 /api-docs 的页面路由
  if (url === '/api' || url.startsWith('/api/')) {
    return apiProxy(req, res);
  }

  // apps/ws 的 WebSocket 升级入口
  if (url === '/ws' || url.startsWith('/ws/') || url.startsWith('/ws?')) {
    return wsProxy(req, res);
  }

  return viteProxy(req, res);
});

// 将所有 WebSocket 升级请求转发：/ws 交给 apps/ws，其余（Vite HMR）交给 Vite
server.on('upgrade', (req, socket, head) => {
  const url = req.url || '/';
  if (url === '/ws' || url.startsWith('/ws/') || url.startsWith('/ws?')) {
    return wsProxy.upgrade(req, socket, head);
  }
  return viteProxy.upgrade(req, socket, head);
});

const PORT = 443;
server.listen(PORT, () => {
  console.log(`\n🚀 开发网关已启动: https://192.168.123.10`);
  console.log(`   ├─ /api/*  -> http://127.0.0.1:3000`);
  console.log(`   ├─ /ws*    -> ws://127.0.0.1:8081`);
  console.log(`   └─ /*      -> https://localhost:${PORT}/`);
});
