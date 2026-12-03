import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiBase = env.VITE_API_BASE_URL ?? 'http://127.0.0.1:19080'
  // RAG 管理面现在直达 HolaRAG 引擎，但**必须经 DubheHub 网关**（注入身份头与共享凭证），
  // 因此开发环境的 /rag 代理同样指向网关，而不是旧的 mcp-servers(:8090)。
  const ragProxyTarget = env.VITE_RAG_PROXY_TARGET ?? apiBase

  return {
    plugins: [react()],
    build: {
      rollupOptions: {
        external: ['node:util', 'node:process', 'node:buffer'],
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),
    },
    server: {
      proxy: {
        // 开发时若直连遇 CORS，可将 api 地址改为相对路径 /chat、/user
        '/chat': {
          target: apiBase,
          changeOrigin: true,
        },
        '/user': {
          target: apiBase,
          changeOrigin: true,
        },
        '/rag': {
          target: ragProxyTarget,
          changeOrigin: true,
        },
      },
    },
  }
})
