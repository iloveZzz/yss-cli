import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener, useIntervalFn } from '@vueuse/core'
import type { ProgressRequest, ProgressView } from '@yss/protocol/board-progress'
import { apiRequest, ApiError, errorMessage } from '@/services/workbench'
import { isActive } from '../schemas/delivery'

type Context = Pick<ProgressRequest, 'identity' | 'spec' | 'version'>
type Operation = Omit<ProgressRequest, keyof Context>
const path = '/api/acceptance-board/progress'

// Every command is user-initiated. Refresh and route restoration only read existing runs.
export function useBoardProgress(current: () => Context | undefined, refreshBoard: () => Promise<void>) {
  const view = shallowRef<ProgressView>()
  const reading = shallowRef(false)
  const pending = shallowRef(false)
  const problem = shallowRef('')
  const notice = shallowRef('')
  const key = computed(() => JSON.stringify(current()))
  let generation = 0
  let query: AbortController | undefined

  async function read() {
    const context = current()
    if (!context || pending.value || reading.value) return
    const request = (query = new AbortController())
    reading.value = true
    try {
      const snapshot = await apiRequest<ProgressView>(path + '?' + new URLSearchParams({
        spec: context.spec, version: context.version,
      }), { signal: request.signal })
      if (request.signal.aborted) return
      const changed = view.value && JSON.stringify(view.value.runs.map(r => [r.id,r.phase,r.task])) !==
        JSON.stringify(snapshot.runs.map(r => [r.id,r.phase,r.task]))
      view.value = snapshot
      problem.value = ''
      if (changed) void refreshBoard()
    } catch (error) {
      if (request.signal.aborted) return
      view.value = undefined
      problem.value = errorMessage(error)
    } finally {
      if (query === request) reading.value = false
    }
  }
  async function submit(operation: Operation) {
    const context = current()
    if (!context || !view.value || pending.value) return false
    const ticket = generation
    query?.abort()
    reading.value = false
    pending.value = true
    notice.value = ''
    try {
      const result = await apiRequest<ProgressView>(path, {
        body: { ...context, ...operation }, retryUncertain: false,
      })
      if (generation !== ticket) return false
      view.value = result
      problem.value = ''
      void refreshBoard()
      return true
    } catch (error) {
      if (generation !== ticket) return false
      const uncertain = !(error instanceof ApiError) || !error.status || error.status === 408 || error.status >= 500 || error.context.uncertain
      notice.value = errorMessage(error) + (uncertain ? ' · 回执未核实，请在「Bot 执行」核对原记录，避免重复发起。' : '')
      if (error instanceof ApiError && [401,403,404].includes(error.status)) view.value = undefined
      pending.value = false
      await read()
      return false
    } finally {
      if (ticket === generation) pending.value = false
    }
  }
  function clear() {
    generation++
    query?.abort()
    reading.value = pending.value = false
    view.value = undefined
    problem.value = notice.value = ''
  }
  watch(key, () => { clear(); void read() }, { immediate: true, flush: 'sync' })
  useIntervalFn(() => {
    if (!document.hidden && view.value?.runs.some(isActive)) void read()
  }, 3500)
  useEventListener(window, 'focus', () => { void read() })
  onScopeDispose(clear)
  return { view, pending, reading, notice, problem, read, submit }
}
