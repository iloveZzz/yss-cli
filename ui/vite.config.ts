import { workbenchStyles } from './workbench-styles.ts'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, searchForWorkspaceRoot, type ProxyOptions } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const LOOPBACK_HTTP_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})$/

function isValidPort(raw: string): boolean {
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function resolveDevBackendOrigin(): string | undefined {
  const raw = process.env.YSS_WORKBENCH_DEV_BACKEND?.trim()
  if (!raw) return undefined
  const match = LOOPBACK_HTTP_ORIGIN.exec(raw)
  if (!match || !isValidPort(match[1])) {
    throw new Error(`YSS_WORKBENCH_DEV_BACKEND 仅允许本机回环地址（http://127.0.0.1:<端口>），收到：${raw}`)
  }
  return raw
}

function isSameDevLoopbackOrigin(origin: unknown, host: unknown): boolean {
  if (typeof origin !== 'string' || typeof host !== 'string') return false
  const hostMatch = LOOPBACK_HOST.exec(host)
  if (!hostMatch || !isValidPort(hostMatch[1])) return false
  return origin === `http://${host}`
}

function createWorkbenchProxy(backendOrigin: string): Record<string, ProxyOptions> {
  const rewriteOrigin: ProxyOptions['configure'] = (proxy) => {
    proxy.on('proxyReq', (proxyReq, req) => {
      if (isSameDevLoopbackOrigin(req.headers.origin, req.headers.host)) {
        proxyReq.setHeader('origin', backendOrigin)
      }
    })
    proxy.on('proxyReqWs', (proxyReq, req) => {
      if (isSameDevLoopbackOrigin(req.headers.origin, req.headers.host)) {
        proxyReq.setHeader('origin', backendOrigin)
      }
    })
  }
  return {
    '/api': {
      target: backendOrigin,
      changeOrigin: true,
      ws: true,
      configure: rewriteOrigin,
    },
    '/bot-canvas-sandbox': {
      target: backendOrigin,
      changeOrigin: true,
      configure: rewriteOrigin,
    },
  }
}

const devBackendOrigin = resolveDevBackendOrigin()

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  css: { postcss: workbenchStyles },
  resolve: {
    // Let each package resolve its own Zod major. @a2ui/web_core inspects Zod 3 schemas at runtime.
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@yss/protocol': fileURLToPath(new URL('../workbench-node/src/protocol', import.meta.url)),
    },
  },
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))),
        fileURLToPath(new URL('../workbench-node/src/protocol', import.meta.url)),
      ],
    },
    ...(devBackendOrigin ? { proxy: createWorkbenchProxy(devBackendOrigin) } : {}),
  },
  build: {
    // The workbench CSP loads fonts as same-origin files.
    assetsInlineLimit: filePath => /\.(?:woff2?|ttf)$/iu.test(filePath) ? false : undefined,
  },
})
