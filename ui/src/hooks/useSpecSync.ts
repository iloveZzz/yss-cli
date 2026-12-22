import { computed, inject, onScopeDispose, provide, shallowRef, watch, type InjectionKey } from 'vue'
import { apiRequest, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { useWorkbench } from './useWorkbench'
import { useWorkbenchCatalog } from './useWorkbenchReads'

export type SyncScope =
  | { kind: 'all' }
  | { kind: 'projects'; projectIds: string[] }
  | { kind: 'home'; homeId: string; projectIds?: string[] }
  | { kind: 'spec'; specId: string }

interface SyncResult {
  projectId: string
  specId?: string
  checked: number
  added: number
  contentChanged: number
  stateChanged: number
  deliveryChanged?: number
  deliveryReadAt?: string
  deliveryRemoved?: number
  deliveryVersion?: string
  contentVersion?: string
  stateVersion?: string
  warnings: string[]
  finishedAt: string
  lastSuccess?: string
  team: 'local' | 'online' | 'cached' | 'unavailable'
  teamReadAt?: string
}

interface SyncRun {
  skipped?: number
  results: SyncResult[]
  status: 'running' | 'partial' | 'complete'
}

const endpoint = '/api/workbench/spec-sync'
const skippedMessage = (run: SyncRun) => run.skipped ? run.skipped + ' 个工程权限暂不可核实，已跳过。' : ''
const syncKey: InjectionKey<ReturnType<typeof provideSpecSync>> = Symbol('spec sync')

export function useSpecSync() {
  const sync = inject(syncKey)
  if (!sync) throw new Error('页面未注册规格同步。')
  return sync
}

function query(scope: SyncScope) {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(scope)) {
    if (Array.isArray(value)) value.forEach(id => params.append(name, id))
    else params.set(name, value)
  }
  return params.toString()
}

export function provideSpecSync(
  getScope: () => SyncScope | undefined, reread: () => Promise<unknown>, trackChanges = true,
  onDeliveryChange?: () => void,
) {
  const { sourceState, checkChanges, expired } = useWorkbench()
  const { catalog, refreshCatalog } = useWorkbenchCatalog()
  const scope = computed(() => !expired.value && !dshWorkbenchView.value ? getScope() : undefined)
  const key = computed(() => scope.value && query(scope.value))
  const busy = shallowRef(false)
  const failure = shallowRef('')
  const results = shallowRef<SyncResult[]>([])
  const manual = shallowRef(false)
  let skipped = 0
  const sequence = computed(() => sourceState.value?.specSyncSequence)
  const versions = computed(() => {
    const current = scope.value
    if (!current) return ''
    if (current.kind === 'spec') return sourceState.value?.specVersions?.[current.specId]
    const map = sourceState.value?.specProjectVersions ?? {}
    if (current.kind === 'all' || !current.projectIds) return JSON.stringify(map)
    return JSON.stringify(current.projectIds.map(id => map[id]))
  })
  let active: AbortController | undefined
  let statusRequest: AbortController | undefined
  let statusTimer: ReturnType<typeof setTimeout> | undefined
  let notify: (() => void) | undefined

  function stop() {
    clearTimeout(statusTimer)
    statusTimer = undefined
    active?.abort()
    active = undefined
    statusRequest?.abort()
    notify?.()
    busy.value = false
  }
  onScopeDispose(stop)

  async function readStatus() {
    if (!key.value || busy.value) return
    statusRequest?.abort()
    const request = new AbortController()
    statusRequest = request
    try {
      const data = await apiRequest<SyncRun>(endpoint + '/status?' + key.value, { signal: request.signal })
      if (request.signal.aborted) return
      const before = results.value[0]
      const after = data.results[0]
      results.value = data.results
      if (scope.value?.kind === 'spec' && before && after && before.specId === after.specId &&
          before.deliveryVersion !== after.deliveryVersion) onDeliveryChange?.()
      manual.value = false
      skipped = data.skipped ?? 0
      failure.value = skippedMessage(data)
    } catch (cause) {
      if (request.signal.aborted) return
      results.value = []
      failure.value = errorMessage(cause)
    }
  }

  watch(key, () => {
    stop()
    skipped = 0
    results.value = []
    failure.value = ''
    void readStatus()
  }, { immediate: true, flush: 'sync' })
  watch(sequence, () => {
    if (busy.value) notify?.()
    else if (key.value && !statusTimer) {
      statusTimer = setTimeout(() => {
        statusTimer = undefined
        void readStatus()
      }, 80)
    }
  })
  watch(versions, (value, previous) => {
    // The list and detail hooks already track per-Spec fingerprints.
    if (trackChanges && !busy.value && value && previous !== value && scope.value) void reread()
  })

  async function refresh(retry = false): Promise<boolean> {
    if (busy.value) return false
    const current = scope.value
    if (!current) return (await reread()) !== false
    let target = current
    if (retry && current.kind !== 'spec' && (skipped || !failure.value)) {
      const successful = new Set(results.value.filter(row => !row.warnings.length).map(row => row.projectId))
      const requested = current.kind === 'all'
        ? catalog.value?.projects.filter(project => project.active).map(project => project.id)
        : current.projectIds
      const projectIds = skipped ? requested?.filter(id => !successful.has(id))
        : results.value.filter(row => row.warnings.length).map(row => row.projectId)
      if (projectIds?.length) target = current.kind === 'home'
        ? { kind: 'home', projectIds, homeId: current.homeId }
        : { kind: 'projects', projectIds }
    }
    statusRequest?.abort()
    const request = new AbortController()
    const signal = request.signal
    active = request
    failure.value = ''
    busy.value = true
    try {
      const { runId } = await apiRequest<{ runId: string }>(endpoint, { body: target, signal })
      const started = performance.now()
      while (!signal.aborted) {
        const run = await apiRequest<SyncRun>(endpoint + '/status?runId=' + runId, { signal })
        if (signal.aborted) return false
        if (run.status !== 'running') {
          const completed = new Set(run.results.map(row => row.projectId))
          results.value = [...(retry ? results.value.filter(row => !completed.has(row.projectId)) : []), ...run.results]
          manual.value = true
          skipped = run.skipped ?? 0
          failure.value = skippedMessage(run)
          await checkChanges(signal, true)
          if (signal.aborted) return false
          const revision = sourceState.value?.revision
          if (revision && revision > (catalog.value?.revision ?? 0)) await refreshCatalog(revision)
          if (signal.aborted) return false
          return (await reread()) !== false && run.status === 'complete'
        }
        if (performance.now() - started > 60_000) throw new Error('同步仍在后台进行，完成后会更新结果。')
        // A changes frame normally wakes this wait. Only a pending manual request needs a fallback.
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => notify?.(), 1500)
          notify = () => { clearTimeout(timer); notify = undefined; resolve() }
        })
      }
    } catch (error) {
      if (!signal.aborted) {
        failure.value = errorMessage(error)
        await reread()
      }
    } finally {
      if (active === request) {
        active = undefined
        busy.value = false
      }
    }
    return false
  }

  const sync = { busy, failure, results, manual, refresh, enabled: computed(() => !!scope.value) }
  provide(syncKey, sync)
  return sync
}
