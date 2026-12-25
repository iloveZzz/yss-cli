import { onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { ApiError, errorMessage, expired } from '@/services/workbench'
import { readMemoryScope, type MemoryScope, type ScopeKey } from '@/services/memory-context'
import { updateBotOptions, type BotOptionsChange } from '@/services/workbench-bots'

export function useMemoryScope(scope: () => ScopeKey, changed: () => void) {
  const data = shallowRef<MemoryScope>()
  const error = shallowRef('')
  const busy = shallowRef(false)
  const loading = shallowRef(false)
  const notice = shallowRef('')
  const undoRevision = shallowRef<number>()
  const retryable = shallowRef(false)
  const transient = (cause: unknown) => !(cause instanceof ApiError) || cause.status === 0 ||
    cause.status === 408 || cause.status >= 500 || cause.context.uncertain === true
  let uncertain = false
  let read: AbortController | undefined
  let generation = 0
  async function reload(clear = false) {
    read?.abort()
    if (clear) {
      retryable.value = false
      data.value = undefined
    }
    error.value = ''
    const key = scope()
    if (expired.value || !key.ownerId) { loading.value = false; return }
    const request = read = new AbortController()
    loading.value = true
    try {
      const response = await readMemoryScope(key, request.signal)
      if (request.signal.aborted) return
      if (undoRevision.value != null && response.options?.revision !== undoRevision.value) {
        undoRevision.value = undefined
        if (notice.value === '已归档') notice.value = '原件已变更，请重新核对。'
      }
      uncertain = retryable.value = false
      if (JSON.stringify(response) !== JSON.stringify(data.value)) data.value = response
    } catch (cause) {
      if (!request.signal.aborted) {
        retryable.value = transient(cause)
        data.value = undefined
        error.value = errorMessage(cause)
      }
    } finally {
      if (!request.signal.aborted) loading.value = false
    }
  }
  watch([scope, expired], () => {
    generation++
    notice.value = ''
    busy.value = false
    undoRevision.value = undefined
    uncertain = false
    void reload(true)
  }, { immediate: true, flush: 'sync' })
  useEventListener(window, 'focus', () => { if (!busy.value) void reload() })
  onScopeDispose(() => { generation++; read?.abort() })
  async function save(change: BotOptionsChange, revision = data.value?.options?.revision) {
    if (busy.value || loading.value || uncertain || revision == null || revision !== data.value?.options?.revision) return false
    if (change.action === 'undoMemory' && revision !== undoRevision.value) return false
    const current = generation
    busy.value = true
    notice.value = ''
    try {
      const result = await updateBotOptions(scope().ownerId, revision, change)
      if (current !== generation) return false
      undoRevision.value = change.action === 'archiveMemory' ? result.revision : undefined
      await reload()
      if (current !== generation) return false
      changed()
      notice.value = undoRevision.value != null ? '已归档' : '已保存'
      return true
    } catch (cause) {
      if (current !== generation) return false
      uncertain = transient(cause)
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) data.value = undefined
      await reload()
      if (current === generation) notice.value = transient(cause)
        ? '保存结果待核对，请先查看原件，避免重复提交。' : errorMessage(cause)
      return false
    } finally {
      if (generation === current) busy.value = false
    }
  }
  return { data, error, busy, loading, notice, reload, save, retryable }
}
