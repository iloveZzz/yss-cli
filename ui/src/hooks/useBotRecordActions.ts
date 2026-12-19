import { nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import { errorMessage } from '@/services/workbench'

/** Keep the deep link local to the record list. Opening an old link never acts on another row. */
export function useBotRecordActions(
  load: (signal: AbortSignal) => Promise<void>,
  changed: () => void,
  options: { target?: () => string | undefined; clearRecords: () => void },
) {
  const { target, clearRecords } = options
  const busy = ref(false)
  const errorBanner = ref('')
  const statusBanner = ref('')
  let reader: AbortController | undefined
  let disposed = false
  function clearNotice() {
    statusBanner.value = errorBanner.value = ''
  }
  async function refresh(focus = false) {
    if (disposed) return
    reader?.abort()
    const controller = reader = new AbortController()
    errorBanner.value = ''
    try {
      await load(controller.signal)
      await nextTick()
      if (controller.signal.aborted || !focus) return
      const id = target?.()
      if (!id) return
      const row = document.getElementById(id)
      if (!row) {
        errorBanner.value = '原记录不存在或当前不可访问。'
        return
      }
      row.scrollIntoView({ block: 'nearest' })
      row.focus({ preventScroll: true })
    } catch (cause) {
      if (controller.signal.aborted) return
      clearRecords()
      errorBanner.value = errorMessage(cause)
    }
  }
  async function acknowledge(message: string) {
    changed()
    await refresh()
    statusBanner.value = message
  }
  async function runAction(action: () => Promise<void | string>, message: string) {
    if (busy.value) return
    clearNotice()
    busy.value = true
    try {
      const result = await action()
      await acknowledge(result || message)
    } catch (cause) {
      errorBanner.value = errorMessage(cause)
    } finally {
      busy.value = false
    }
  }
  onMounted(() => refresh(true))
  if (target) watch(target, () => {
    clearNotice()
    clearRecords()
    void refresh(true)
  })
  onScopeDispose(() => {
    disposed = true
    reader?.abort()
  })
  return { busy, statusBanner, errorBanner, clearNotice, refresh, runAction, acknowledge }
}
