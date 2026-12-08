import { fileURLToPath, URL } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    dedupe: ['zod'],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@yss/protocol': fileURLToPath(new URL('../workbench-node/src/protocol', import.meta.url)),
    },
  },
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))),
        fileURLToPath(new URL('../workbench-node/src/bot-avatar.ts', import.meta.url)),
        fileURLToPath(new URL('../workbench-node/src/protocol', import.meta.url)),
      ],
    },
  },
  build: {
    // The workbench CSP loads fonts as same-origin files.
    assetsInlineLimit: filePath => /\.(?:woff2?|ttf)$/iu.test(filePath) ? false : undefined,
  },
})
