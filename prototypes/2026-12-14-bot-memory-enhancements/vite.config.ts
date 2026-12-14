import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// Use the same New York v4 components as the desktop app. The built HTML is standalone.
export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: {
      '@/services/workbench-bots': local('./src/demo.ts'),
      '@/services/workbench': local('./src/demo.ts'),
      '@/hooks/useWorkbenchMotion': local('./src/demo.ts'),
      '@/hooks/useRealtimeTopic': local('./src/demo.ts'),
      '@': local('../../ui/src'),
    },
    dedupe: ['vue', 'reka-ui', '@vueuse/core', '@lucide/vue', 'clsx', 'class-variance-authority', 'tailwind-merge'],
  },
  server: { fs: { allow: [local('.'), local('../../ui/src'), local('../../ui/node_modules')] } },
})
