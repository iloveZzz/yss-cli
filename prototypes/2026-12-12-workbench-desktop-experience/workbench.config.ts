// Build the existing application with one extra stylesheet. No fixture or route aliases.
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import base from '../../ui/vite.config.ts'

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url))
export default defineConfig({
  ...base,
  root: path('../../ui'),
  cacheDir: path('./node_modules/.vite-workbench'),
  plugins: [
    ...(base.plugins ?? []),
    {
      name: 'workbench-preview-style',
      transform(src, id) {
        if (id === path('../../ui/src/main.ts')) {
          return src + '\nimport ' + JSON.stringify(path('./src/workbench.css'))
        }
      },
    },
  ],
  build: { ...base.build, outDir: path('./workbench-preview') },
})
