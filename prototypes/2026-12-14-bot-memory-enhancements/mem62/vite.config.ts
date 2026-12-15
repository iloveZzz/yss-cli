import { fileURLToPath } from 'node:url'
import base from '../vite.config'

const stub=fileURLToPath(new URL('./demo.ts',import.meta.url))
export default {
  ...base,
  root:fileURLToPath(new URL('.',import.meta.url)),
  resolve:{...base.resolve,alias:{
    '@/services/workbench-platform':stub,
    ...base.resolve?.alias,
    '@/services/workbench':stub,
    '@/services/workbench-bots':stub,
  }},
}
