import { createApp } from 'vue'
import './styles/main.css'
import './styles/glass.css'
import { registerDesktopSpecNavigation } from '@/services/desktop-spec-navigation'
import { registerDesktopFlush, restoreDesktopDrafts } from '@/services/desktop-storage'
import { connectDshWorkbench, restorePendingRequests } from '@/services/workbench'

async function start() {
  try {
    const dshDestination = await connectDshWorkbench()
    const [{ default: App }, { router }] = await Promise.all([import('./App.vue'), import('./router')])
    if (dshDestination) await router.replace(dshDestination)
    await restoreDesktopDrafts()
    restorePendingRequests()
    registerDesktopFlush()
    registerDesktopSpecNavigation(router)
    createApp(App).use(router).mount('#app')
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
