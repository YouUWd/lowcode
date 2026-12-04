import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // 允许任意预览/代理域名访问 dev server
    allowedHosts: true,
    proxy: {
      // 前端统一请求同源 /api，由 dev server 转发到 NestJS 后端，
      // 浏览器侧不再依赖写死的 http://localhost:3001。
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
})
