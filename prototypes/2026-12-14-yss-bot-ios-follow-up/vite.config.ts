import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  base: './',
  server: { fs: { allow: [
    fileURLToPath(new URL('.', import.meta.url)),
    fileURLToPath(new URL('../../mobile-app/src/ui/art/felt', import.meta.url)),
  ] } },
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: [
      { find: '@mobile', replacement: fileURLToPath(new URL('../../mobile-app/src/ui', import.meta.url)) },
      {
        find: '@/registry/new-york-v4/ui',
        replacement: fileURLToPath(new URL('./src/components/ui', import.meta.url)),
      },
      { find: '@/lib', replacement: fileURLToPath(new URL('./src/lib', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    ],
    dedupe: ['vue', 'reka-ui', '@vueuse/core'],
  },
})
