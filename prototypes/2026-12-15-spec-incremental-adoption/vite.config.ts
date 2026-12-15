import { viteSingleFile } from 'vite-plugin-singlefile'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import tsconfig from './tsconfig.json' with { type: 'json' }

// Use the workbench's Vue components and styles directly. Replace only host integrations.
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss(), viteSingleFile()],
  resolve: {
    dedupe: ['vue', 'vue-router', 'reka-ui', '@vueuse/core', '@lucide/vue'],
    alias: Object.entries(tsconfig.compilerOptions.paths).map(([key, [target]]) => ({
      find: key.replace('/*',''), replacement: path(target.replace('/*','')),
    })),
  },
  server: { fs: { allow: [path('./'), path('../../ui')] } },
})
