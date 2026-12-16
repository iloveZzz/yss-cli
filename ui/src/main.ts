import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import './styles/main.css'
import './styles/glass.css'
import './styles/appearance.css'
import { initializeAppearance } from './features/appearance'
import { vScrollEdges } from './directives/scrollEdges'
import { registerDesktopSpecNavigation } from '@/services/desktop-spec-navigation'
import { registerDesktopFlush, restoreDesktopDrafts } from '@/services/desktop-storage'
import { getRealtimeClient } from '@/services/realtime-client'
import { connectWorkbenchView, restorePendingRequests } from '@/services/workbench'

async function start() {
  try {
    const destination = await connectWorkbenchView()
    const appearance = initializeAppearance()
    const [{ default: App }, { router }] = await Promise.all([import('./App.vue'), import('./router')])
    if (destination) await router.replace(destination)
    await Promise.all([restoreDesktopDrafts(), appearance])
    restorePendingRequests()
    registerDesktopFlush()
    registerDesktopSpecNavigation(router)
    const pinia = createPinia()
    const app = createApp(App)
      .use(pinia)
      .use(PiniaColada)
      .use(router)
      .directive('scroll-edges', vScrollEdges)
    const queryCache = useQueryCache(pinia)
    getRealtimeClient().setQueryCache({
      invalidateQueries: filter => queryCache.invalidateQueries({ key: [...filter.key] as string[] }),
    })
    if (!destination) {
      const initialPath = router.resolve(window.location.hash.replace(/^#/, '') || '/').path
      if (initialPath === '/' || initialPath === '/workbench') await router.isReady()
    }
    app.mount('#app')
  } catch {
    // No editable page was mounted, so a directory switch can safely detach it.
    registerDesktopFlush()
    const root = document.getElementById('app')
    if (root) {
      root.textContent = '无法读取工作台草稿或待核对请求。请重试，原数据已保留。'
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.textContent = '重试'
      retry.addEventListener('click', () => location.reload())
      root.append(retry)
    }
  }
}
void start()
