import { mergeConfig } from 'vite'
import existing from './vite.config.ts'

// Keep the existing P3 review and its pinned digest intact.
export default mergeConfig(existing, {
  build: { outDir: 'review', emptyOutDir: false, rollupOptions: { input: 'bot-led.html' } },
})
