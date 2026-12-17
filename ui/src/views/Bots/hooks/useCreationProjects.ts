import { computed, reactive, ref, shallowRef, watch } from 'vue'
import type { ProjectConfirmation, ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import { checkCreationProjects } from '@/services/workbench-bots'
import { ApiError, errorMessage } from '@/services/workbench'

export interface CreationTarget { id?: string | null; label: string }

export function useCreationProjects(targets: () => CreationTarget[], revision?: () => string, options?: { confirmGit?: boolean; profile?: () => string | undefined }) {
  const confirmGit = !!options?.confirmGit
  const labels = computed(() => {
    const grouped = new Map<string, Set<string>>()
    for (const { id, label } of targets()) {
      if (!id) continue
      if (!grouped.has(id)) grouped.set(id, new Set())
      grouped.get(id)!.add(label)
    }
    return grouped
  })
  const ids = computed(() => [...labels.value.keys()].sort())
  const items = shallowRef<ProjectReadiness[]>([])
  const loading = ref(false)
  const issue = ref('')
  const detail = ref('')
  const retry = ref(false)
  const confirmed = ref<string[]>([])
  const refresh = ref(0)
  const finished = ref(0)
  const preparing = ref(false)
  const required = computed(() => items.value.filter(p => p.canInitialize))
  const count = computed(() => new Set(required.value.map(p => p.path)).size)
  // A template switch can immediately create an assistant. Reuse the same filesystem snapshot.
  const rows = computed(() => items.value.map(p => {
    const profile = options?.profile?.()
    const mismatch = profile && p.profile && profile !== p.profile && (p.yss === 'installed' || p.yss === 'none')
    return {
      ...p, roles: [...(labels.value.get(p.projectId) ?? [])].join('、'),
      yss: mismatch ? 'mismatch' as const : p.yss,
      actions: mismatch ? p.actions?.filter(action => action !== 'attach') : p.actions,
    }
  }))
  const blocked = computed(() => loading.value || !!issue.value || items.value.length !== ids.value.length ||
    items.value.some(p => (!p.canInitialize && p.status !== 'ready') ||
      ((p.status === 'needs_independent_repo' || (confirmGit && p.canInitialize)) && !confirmed.value.includes(p.projectId))))
  const confirmations = computed<ProjectConfirmation[] | undefined>(() => !items.value.length || blocked.value
    ? undefined
    : items.value.map(p => ({ projectId: p.projectId, digest: p.digest, independent: p.status === 'needs_independent_repo' })))
  const progress = computed(() => finished.value >= count.value ? '正在核对创建结果…'
    : '正在初始化工程（' + (finished.value + 1) + '/' + count.value + '）…')

  function recheck() {
    detail.value = ''
    refresh.value++
  }
  function label(normal: string, action = '创建') {
    if (preparing.value) return progress.value
    if (loading.value) return '正在检查工程…'
    if (retry.value && !blocked.value) return count.value ? '继续初始化并' + action : '继续' + action
    return count.value ? '初始化并' + action : normal
  }
  function confirm(id: string, value: boolean) {
    confirmed.value = confirmed.value.filter(key => key !== id)
    if (value) confirmed.value.push(id)
  }
  watch([() => JSON.stringify(ids.value), refresh], ([selection], previous, cleanup) => {
    issue.value = ''
    rowsReset()
    if (selection !== previous?.[0]) { detail.value = ''; retry.value = false }
    const selected = ids.value
    loading.value = !!selected.length
    if (!selected.length) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const data = await checkCreationProjects(selected, controller.signal)
        if (!controller.signal.aborted) items.value = data.items
      } catch (error) {
        if (!controller.signal.aborted) issue.value = errorMessage(error)
      } finally {
        if (!controller.signal.aborted) loading.value = false
      }
    }, 100)
    cleanup(() => { clearTimeout(timer); controller.abort() })
  }, { immediate: true, flush: 'sync' })

  function rowsReset() {
    items.value = []
    confirmed.value = []
    preparing.value = false
  }
  if (revision) watch(revision, () => {
    confirmed.value = []
    detail.value = ''
    retry.value = false
  }, { flush: 'sync' })

  // Only poll while the user is applying a multi-project creation. Never replace the confirmed snapshot in flight.
  watch(preparing, (active, _, cleanup) => {
    if (!active || count.value < 2) return
    const controller = new AbortController()
    const selected = required.value.map(p => p.projectId)
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await checkCreationProjects(selected, controller.signal)
        if (!controller.signal.aborted)
          finished.value = new Set(result.items.filter(p => p.status === 'ready').map(p => p.path)).size
      } catch { /* Progress is advisory. Only the create response determines success. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 700)
    }
    timer = setTimeout(poll, 700)
    cleanup(() => { clearTimeout(timer); controller.abort() })
  })
  function start() {
    finished.value = 0
    preparing.value = count.value > 0
  }
  function stop() { preparing.value = false }
  function failed(error: unknown) {
    stop()
    if (!ids.value.length) return
    retry.value = error instanceof ApiError && error.context.recovery === 'recheck'
    recheck()
    if (error instanceof ApiError) detail.value = String(error.context.detail ?? '')
  }
  return reactive({ rows, issue, detail, loading, retry, confirmed, confirmGit, confirmations, blocked, preparing, count, label, recheck, confirm, start, stop, failed })
}
export type CreationProjects = ReturnType<typeof useCreationProjects>
