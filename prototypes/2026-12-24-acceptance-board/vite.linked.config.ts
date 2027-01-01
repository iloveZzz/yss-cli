import { mergeConfig } from 'vite'
import existing from './vite.config.ts'

export default mergeConfig(existing, {
  build: { emptyOutDir: false, rollupOptions: { input: 'linked.html' } },
})
