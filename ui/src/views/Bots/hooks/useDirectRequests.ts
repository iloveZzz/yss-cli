import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { apiRequest, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { BotConversationView } from '@/services/workbench-bots'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'

const path = (id: string) => '/api/bots/conversations/' + encodeURIComponent(id) + '/direct'
export function supportsDirect(view: BotConversationView) {
  return !view.conversation.archived && !view.conversation.delegationIsolated &&
    !view.contextSession?.invalidatedNeedsFresh && !dshWorkbenchView.value
}
export const readDirectRequests = (id: string, signal: AbortSignal) =>
  apiRequest<{ items: DirectRequest[] }>(path(id), { signal })
export const directRetry = (id: string, roundId: string, version: number, scope: { homeId?: string; scopeRef?: string; scopeVersion?: string }) =>
  apiRequest(path(id) + '/retry', { body: { roundId, version, ...scope }, trackIntent: false, retryUncertain: false })

export function useDirectRequests(source: Ref<string>, initial: (id: string) => { items?: DirectRequest[]; error?: string } | undefined) {
  const items = shallowRef<DirectRequest[]>([])
  const readError = shallowRef('')
  let read: AbortController | undefined

  async function refresh() {
    const id = source.value
    if (!id) return
    invalidate.cancel()
    read?.abort()
    const current = new AbortController()
    read = current
    try {
      const result = await readDirectRequests(id, current.signal)
      if (current.signal.aborted || id !== source.value) return
      items.value = result.items
      readError.value = ''
      return result.items
    } catch (error) {
      if (current.signal.aborted) return
      items.value = []
      readError.value = errorMessage(error)
    } finally {
      if (read === current) read = undefined
    }
  }

  // Never abort a click's authorization check for a reconnect or realtime notification.
  const invalidate = useDebounceFn(() => {
    if (read) void invalidate()
    else void refresh()
  }, 180, { maxWait: 1200 })
  watch(source, () => {
    read?.abort()
    invalidate.cancel()
    const ready = initial(source.value)
    items.value = ready?.items ?? []
    readError.value = ready?.error ?? ''
    if (!ready) void refresh()
  }, { immediate: true, flush: 'sync' })
  useRealtimeTopic(() => source.value ? ['bots:overview', 'directory'] : null, () => void invalidate(), { includeResync: true })
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void invalidate() })
  useEventListener(window, 'online', () => void invalidate())
  onScopeDispose(() => { read?.abort(); invalidate.cancel() })
  return { items, readError, refresh }
}
