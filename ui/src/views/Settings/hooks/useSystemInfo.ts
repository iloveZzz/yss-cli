import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { getSystem, type SystemInfo } from '@/services/workbench-platform'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
export function useSystemInfo() {
  const info = shallowRef<SystemInfo>()
  const readAt = shallowRef<string>()
  const loading = shallowRef(false)
  const error = shallowRef('')
  let controller: AbortController | undefined
  async function load(force: boolean) {
    if (loading.value || dshReadOnlyView.value) return
    const current = new AbortController()
    controller = current
    loading.value = true
    try {
      const result = await getSystem(current.signal, force)
      if (!current.signal.aborted) {
        info.value = result
        readAt.value = new Date().toISOString()
        error.value = ''
      }
    } catch (cause) {
      if (!current.signal.aborted) error.value = errorMessage(cause)
    } finally {
      if (controller === current) loading.value = false
    }
  }
  const refresh = () => load(true)
  onMounted(() => void load(false))
  onBeforeUnmount(() => controller?.abort())
  return { info, readAt, loading, error, refresh }
}
