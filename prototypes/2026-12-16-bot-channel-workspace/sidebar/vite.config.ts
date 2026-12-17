import { fileURLToPath } from 'node:url'
import { viteSingleFile } from 'vite-plugin-singlefile'
import workbench from '../../../ui/vite.config.ts'

const ui = fileURLToPath(new URL('../../../ui/', import.meta.url))
export default {
  ...workbench,
  base: './',
  plugins: [...workbench.plugins!, viteSingleFile()],
  resolve: { alias: { ...workbench.resolve!.alias, vue: ui + 'node_modules/vue/dist/vue.runtime.esm-bundler.js' } },
  build: { outDir: 'dist' },
}
