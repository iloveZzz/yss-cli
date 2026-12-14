import { fileURLToPath } from 'node:url'
import { mergeConfig } from 'vite'
import base from '../vite.config'

export default mergeConfig(base, {
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: { alias: { '@/services/workbench-bots': fileURLToPath(new URL('./demo.ts', import.meta.url)) } },
})
