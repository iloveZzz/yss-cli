import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { apiRequest, currentSessionToken, dshReadOnlyView, expired } from '@/services/workbench'
import { addActivity, type AvatarActivity } from '../schemas/avatar-activity'

type Round = { id: string; assistantId: string; conversationId: string; version: number; status: string }
const phaseByStatus: Record<string, AvatarActivity['phase']> = {
  waitingInput: 'waiting', waitingApproval: 'approval', running: 'running', thinking: 'thinking', queued: 'queued', preparing: 'queued',
  stopping: 'checking', recoveryRequired: 'blocked', interrupted: 'blocked', failed: 'failed',
  stopped: 'blocked', canceled: 'blocked', cancelled: 'blocked',
}

// A read-only view can only acknowledge locally. Keep its marks across route changes
// but never carry them across sessions or promote them to writable receipts.
let localSession = ''
const localSeen = new Set<string>()
const key = (row: Round) => row.id + '/' + row.version

export function useAvatarActivity(enabled: Ref<boolean>, selected: Ref<string>, revision: () => unknown) {
  const rows = shallowRef<Round[]>([])
  const fresh = shallowRef(false)
  const live = shallowRef(new Set<string>())
  const pending = new Set<string>()
  let disposed = false
  let loading = false
  let dirty = false
  let readOnly = true
  let generation = 0
  let initialized = false
  const active = () => !disposed && enabled.value && !document.hidden
  function invalidate() {
    generation++
    fresh.value = false
    initialized = false
    live.value = new Set()
  }
  async function refresh() {
    if (!active()) return
    if (loading) { dirty = true; return }
    const token = currentSessionToken()
    const request = generation
    loading = true
    try {
      const result = await apiRequest<{ items: Round[]; readOnly: boolean }>('/api/bots/avatar-activity', {
        signal: AbortSignal.timeout(5000),
      })
      if (request !== generation || token !== currentSessionToken() || !active()) return
      if (localSession !== token) {
        localSession = token
        localSeen.clear()
        initialized = false
      }
      const previous = new Set(rows.value.map(key))
      readOnly = result.readOnly
      const items = result.items.filter(item => !(readOnly && localSeen.has(key(item))))
      live.value = new Set(items.filter(item => initialized && item.status === 'failed' &&
        !previous.has(key(item))).map(key))
      rows.value = items
      initialized = true
      fresh.value = true
    } catch {
      if (!disposed) invalidate()
    } finally {
      loading = false
      if (dirty) { dirty = false; void refresh() }
    }
  }
  const schedule = useDebounceFn(refresh, 110, { maxWait: 750 })
  function restart() { invalidate(); void refresh() }
  useRealtimeTopic(() => dshReadOnlyView.value ? 'directory' : ['directory', 'bots:overview'], event => {
    if (event.type === 'resync') restart()
    else void schedule()
  }, { includeResync: true })
  watch([enabled, dshReadOnlyView, expired], () => {
    // Losing connectivity invalidates progress, not an unacknowledged failure.
    if (expired.value || localSession !== currentSessionToken()) rows.value = []
    restart()
  }, { immediate: true })
  watch([selected, revision], () => void schedule())
  useEventListener(document, 'visibilitychange', restart)
  useEventListener(window, 'online', restart)
  // DSH read-only sessions cannot subscribe to job events. Reconcile missed changes
  // without relying on the lifetime of individual history cards.
  const timer = setInterval(() => {
    if (!fresh.value || dshReadOnlyView.value || rows.value.some(r => r.status !== 'failed')) void refresh()
  }, 5000)
  onScopeDispose(() => { disposed = true; clearInterval(timer) })

  function apply(map: Map<string, AvatarActivity>, topic?: string) {
    for (const row of rows.value) {
      if (topic && row.conversationId !== topic) continue
      const phase = phaseByStatus[row.status]
      if (phase && (fresh.value || phase === 'failed')) addActivity(map, row.assistantId, {
        id: row.id, phase, version: row.version, animate: live.value.has(key(row)),
      })
    }
  }
  const failures = computed(() => new Map(rows.value.filter(r =>
    r.status === 'failed' && r.conversationId === selected.value).map(r => [r.id, r.version])))
  async function seen(id: string, version: number) {
    const row = rows.value.find(item => item.id === id && item.version === version &&
      item.status === 'failed' && item.conversationId === selected.value)
    if (!row || !active() || !fresh.value || pending.has(id) || localSession !== currentSessionToken()) return
    if (readOnly || dshReadOnlyView.value) {
      localSeen.add(key(row))
      rows.value = rows.value.filter(item => item !== row)
      return
    }
    pending.add(id)
    try {
      await apiRequest('/api/bots/' + row.conversationId + '/rounds/' + id + '/failure-seen', {
        body: { assistantId: row.assistantId, version }, trackIntent: false, signal: AbortSignal.timeout(5000),
      })
    } catch {
      // Reconcile uncertain writes from the server. Never infer success or mark a different failure.
    } finally {
      pending.delete(id)
      void refresh()
    }
  }
  return { fresh, apply, failures, seen }
}
