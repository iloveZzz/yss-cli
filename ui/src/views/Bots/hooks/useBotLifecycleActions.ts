import { shallowRef } from 'vue'
import { dismissBotAttention } from '@/services/workbench-bots'
import { errorMessage } from '@/services/workbench'

export function useBotLifecycleActions(onRefreshed: () => Promise<void>) {
  const lifecycleBusy = shallowRef(false)
  const lifecycleError = shallowRef('')

  async function dismissAttentionItem(id: string): Promise<boolean> {
    if (lifecycleBusy.value) return false
    lifecycleBusy.value = true
    lifecycleError.value = ''
    try {
      await dismissBotAttention(id)
      await onRefreshed()
      return true
    } catch (cause) {
      lifecycleError.value = errorMessage(cause)
      return false
    } finally {
      lifecycleBusy.value = false
    }
  }

  return {
    lifecycleBusy,
    lifecycleError,
    dismissAttentionItem,
  }
}
