import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  server: { fs: { allow: [path('.'), path('../../ui')] } },
  resolve: {
    alias: [
      { find: '@/components/WorkbenchErrorAlert.vue', replacement: path('./src/ProjectFieldFeedback.vue') },
      { find: /^@\/router$/, replacement: path('./src/offline.ts') },
      { find: /^@\/hooks\/(useProjectScope|useWorkbench|useWorkbenchHomes)$/, replacement: path('./src/offline.ts') },
      { find: /^(?:@\/services|\.)\/workbench$/, replacement: path('./src/offline.ts') },
      { find: '@', replacement: path('../../ui/src') },
      { find: '@yss/protocol', replacement: path('../../workbench-node/src/protocol') },
    ],
    dedupe: ['vue', 'vue-router', 'reka-ui', '@vueuse/core', '@lucide/vue'],
  },
})
