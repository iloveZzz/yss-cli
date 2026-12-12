import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  server: { fs: { allow: [path('.'), path('../../ui'), path('../../workbench-node/src/protocol')] } },
  resolve: {
    alias: [
      // Share the workbench renderers. The prototype never loads the workbench client.
      { find: /^(?:@\/services|\.)\/workbench$/, replacement: path('./src/offline.ts') },
      { find: /^@\/domains\/bot$/, replacement: path('./src/destination.ts') },
      // In the preview, decorate only the shared Bot avatar. Do not fork the desktop views.
      {
        find: /^(?:\.|@\/views\/Bots\/components)\/BotAvatar\.vue$/,
        replacement: path('./src/FeltAvatar.vue'),
      },
      { find: '@', replacement: path('../../ui/src') },
      { find: '@yss/protocol', replacement: path('../../workbench-node/src/protocol') },
    ],
    dedupe: ['vue', 'vue-router', 'reka-ui', '@vueuse/core', '@lucide/vue'],
  },
})
