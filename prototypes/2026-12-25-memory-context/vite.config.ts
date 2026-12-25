import { viteSingleFile } from 'vite-plugin-singlefile'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import { workbenchStyles } from '../../ui/workbench-styles.ts'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  base: './',
  css: { postcss: workbenchStyles },
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: [
      {
        find: '@/registry/new-york-v4/ui',
        replacement: fileURLToPath(new URL('../../ui/src/components/ui', import.meta.url)),
      },
      { find: '@/assets', replacement: fileURLToPath(new URL('../../ui/src/assets', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('../../ui/src', import.meta.url)) },
    ],
  },
})
