import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import type { ProgressRequest, ProgressView } from '@yss/protocol/board-progress'
import { readProgress, submitProgress } from '@/services/acceptance-board'
import { ApiError, errorMessage, expired } from '@/services/workbench'
import { exiting, isActive } from '../schemas/delivery'

type Context = Pick<ProgressRequest, 'identity' | 'spec' | 'version'>
type Operation = Omit<ProgressRequest, keyof Context>
const activeDelay = 3500
const idleDelay = 30000
const maxRetryDelay = 60000

function transient(error: unknown) {
  if (!(error instanceof ApiError)) return error instanceof TypeError
  return !error.status || [408, 429, 500, 502, 503, 504].includes(error.status)
}

// The renderer only observes. The local service owns scheduling across
// navigation, hidden windows and restart.
export function useBoardProgress(current: () => Context | undefined, refreshBoard: () => Promise<void>) {
  const view = shallowRef<ProgressView>()
  const reading = shallowRef(false)
  const pending = shallowRef(false)
  const problem = shallowRef('')
  const notice = shallowRef('')
  const key = computed(() => expired.value ? undefined : JSON.stringify(current()))
  let generation = 0
  let query: AbortController | undefined
  let previous: string | undefined
  let retryDelay = 0
  let wakeAfter = 0
  const delay = shallowRef(activeDelay)
  const poll = useTimeoutFn(() => {
    if (!document.hidden) void read()
  }, delay, { immediate: false })
  // Schedule from completion, never overlap reads or let focus defeat the backoff.
  function schedule(ms: number) {
    delay.value = ms
    wakeAfter = Date.now() + Math.min(ms, retryDelay || activeDelay)
    poll.start()
  }
  function accept(snapshot: ProgressView, source: 'poll' | 'command' | 'finding') {
    // Keep a small comparison key across a failed read, never stale actionable data.
    const signature = JSON.stringify([snapshot.preparation?.revision, snapshot.otherPreparations,
      snapshot.rechecks?.map(group => group.token),
      snapshot.reviews?.map(group => group.revision),
      snapshot.inspection?.filter(i => i.preview).map(i => [i.clause, i.task, i.preview]),
      snapshot.runs.map(r => [r.id, r.phase, r.task, r.taskRevision, r.reason, r.updated, r.blocker, r.precheckHold, exiting(r)])])
    const unchanged = source==='poll' && !retryDelay && previous===signature
    const changed = previous !== undefined ? previous !== signature : !!retryDelay
    previous = signature
    retryDelay = 0
    view.value = snapshot
    const tracking = snapshot.rechecks?.some(g=>g.checks.some(c=>c.trial?.following))
    problem.value = ''
    // Real-time events wake the view. Back off the fallback while the work is unchanged.
    const working = snapshot.runs.some(r => isActive(r) || r.phase === 'waiting' || exiting(r)) ||
      snapshot.inspection?.some(item => item.trial === 'service')
    const live = snapshot.rechecks?.some(g=>g.checks.some(({trial})=>trial?.serviceStarted ||
      (trial?.following && (trial.state==='reported' || trial.state==='available')) || trial?.localService?.phase==='queued'))
    if (live) schedule(activeDelay)
    else schedule(!working ? tracking ? 12000 : idleDelay : unchanged ? Math.min(delay.value*2, idleDelay) : activeDelay)
    // Saving a finding already returned the authoritative task snapshot.
    if (source==='poll' && changed) void refreshBoard()
  }
  async function load(context: Context, source: 'poll' | 'finding' = 'poll') {
    poll.stop()
    events.stop()
    wakeAfter = 0
    const request = (query = new AbortController())
    reading.value = true
    try {
      const snapshot = await readProgress(context.spec, context.version, request.signal)
      if (request.signal.aborted) return
      accept(snapshot, source)
    } catch (error) {
      if (request.signal.aborted) return
      view.value = undefined
      problem.value = errorMessage(error)
      if (transient(error)) {
        retryDelay = Math.min(maxRetryDelay, retryDelay ? retryDelay * 2 : activeDelay)
        schedule(retryDelay)
      }
    } finally {
      if (query === request) {
        query = undefined
        reading.value = false
      }
    }
  }
  async function read() {
    const context = current()
    if (!context || expired.value || pending.value || reading.value) return
    await load(context)
  }
  // Stage changes and findings invalidate the projection behind a confirmation.
  // Ignore a late poll even when the spec and board identity haven't changed.
  async function refreshFinding() {
    const context = current()
    if (!context || expired.value || pending.value) return
    const ticket = generation
    query?.abort()
    pending.value = true
    try { await load(context, 'finding') }
    finally { if (generation === ticket) pending.value = false }
  }
  async function submit(operation: Operation) {
    const context = current()
    if (!context || expired.value || !view.value || pending.value) return false
    const ticket = generation
    poll.stop()
    events.stop()
    wakeAfter = 0
    query?.abort()
    reading.value = false
    pending.value = true
    notice.value = ''
    try {
      const result = await submitProgress({ ...context, ...operation })
      if (generation !== ticket) return false
      accept(result, 'command')
      if (operation.trial?.kind === 'confirm' || operation.trial?.kind === 'start') await refreshBoard()
      else if (operation.action !== 'trial') void refreshBoard()
      if (generation !== ticket) return false
      return true
    } catch (error) {
      if (generation !== ticket) return false
      const uncertain = !(error instanceof ApiError) || !error.status || error.status === 408 || error.status >= 500 || error.context.uncertain
      const recovery = operation.action === 'measure' || operation.action === 'trial'
        ? '请查看最新结果，避免重复提交。' : '请在「执行记录」核对原记录，避免重复发起。'
      notice.value = errorMessage(error) + (uncertain ? ' · 回执未核实，' + recovery : '')
      if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) view.value = undefined
      else await load(context)
      return false
    } finally {
      if (ticket === generation) pending.value = false
    }
  }
  function clear() {
    generation++
    poll.stop()
    events.stop()
    wakeAfter = retryDelay = 0
    previous = undefined
    query?.abort()
    query = undefined
    reading.value = pending.value = false
    view.value = undefined
    problem.value = notice.value = ''
  }
  function wake() {
    if (!document.hidden && wakeAfter && Date.now() >= wakeAfter) void read()
  }
  // A worker event invalidates the projection only. Never replay a command
  // on a reconnect, and coalesce bursts while retaining the polling fallback.
  const events = useTimeoutFn(()=>{ if (!document.hidden && !retryDelay) void read() },450,{immediate:false})
  useRealtimeTopic(()=>key.value ? ['bots:overview','queue'] : undefined, ()=>{
    if (!events.isPending.value && !document.hidden && !retryDelay) events.start()
  },{includeResync:true})
  watch(key, () => { clear(); void read() }, { immediate: true, flush: 'sync' })
  useEventListener(window, 'focus', wake)
  useEventListener(document, 'visibilitychange', wake)
  onScopeDispose(clear)
  return { view, pending, reading, notice, problem, read, refreshFinding, submit }
}
