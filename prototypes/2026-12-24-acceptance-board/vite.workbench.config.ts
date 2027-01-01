import { mergeConfig } from 'vite'
import existing from './vite.config.ts'

// P3 is a cited review snapshot. The enhanced shell reuses its Vue sources.
export default mergeConfig(existing, {
  resolve: { dedupe: ['vue', '@vueuse/core', '@lucide/vue', 'reka-ui'] },
  build: { emptyOutDir: false, rollupOptions: { input: 'workbench.html' } },
})
