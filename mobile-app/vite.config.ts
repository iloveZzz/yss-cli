import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
      '@yss/mobile-e2ee': resolve(import.meta.dirname, '../mobile-e2ee/src/index.ts'),
    },
  },
  build: {
    // Older system WebViews cannot parse range syntax such as (width <= 359px).
    target: ['chrome91', 'safari15'],
    cssTarget: ['chrome91', 'safari15'],
    outDir: 'dist',
    emptyOutDir: true,
  },
})
