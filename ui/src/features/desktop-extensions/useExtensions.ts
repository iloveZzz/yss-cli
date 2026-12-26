import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useWorkbench } from '@/hooks/useWorkbench'
import { errorMessage } from '@/services/workbench'
import {
  choosePackage, manageExtensions, type LocalPackage,
  type ExtensionAction, type ExtensionId, type ExtensionItem, type ExtensionOverview,
} from './api'
import { canOpenExtensions } from './availability'

function failure(cause: unknown) {
  return errorMessage(cause).replace(/^Error invoking remote method 'yss:desktop-extensions': (?:Error: )?/, '')
}

interface ExtensionChange {
  item: ExtensionItem
  action: ExtensionAction
  version?: string
  file?: LocalPackage
}

export function useExtensions(active: () => boolean) {
  const { sourceState } = useWorkbench()
  const stalled = computed(() => sourceState.value?.runtimeHealth?.status === 'stalled')
  const data = shallowRef<ExtensionOverview>()
  const pending = shallowRef<ExtensionChange>()
  const loading = shallowRef(false)
  const submitting = shallowRef<ExtensionId>()
  const error = shallowRef('')
  const notice = shallowRef('')
  const readAt = shallowRef<string>()
  const allowed = computed(() => active() && canOpenExtensions.value)
  const job = computed(() => data.value?.job)
  const running = computed(() => !!job.value && ['downloading', 'verifying', 'installing'].includes(job.value.phase))
  const locked = computed(() => !allowed.value || !data.value?.supported || stalled.value ||
    running.value || loading.value || !!submitting.value)
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function updateData(value: ExtensionOverview) {
    data.value = value
    readAt.value = new Date().toISOString()
  }

  function stopReads() {
    clearTimeout(timer)
    generation++
    loading.value = false
  }

  function poll() {
    clearTimeout(timer)
    if (!disposed && allowed.value && running.value && !document.hidden)
      timer = setTimeout(() => void refresh(false, true), error.value ? 3000 : 650)
  }

  async function refresh(online = false, quiet = false) {
    if (!allowed.value || submitting.value || pending.value || (online && (!data.value?.online || locked.value))) return
    stopReads()
    const request = generation
    loading.value = !quiet
    if (!quiet) notice.value = error.value = ''
    try {
      const next = await manageExtensions({ action: 'list', refresh: online })
      if (request !== generation) return
      updateData(next)
      error.value = ''
      if (online && !next.items.some(item => item.issue || item.availableVersion)) notice.value = '已检查，暂无可用更新。'
    } catch (cause) {
      if (request !== generation) return
      error.value = failure(cause)
    } finally {
      if (request === generation) {
        loading.value = false
        poll()
      }
    }
  }

  async function prepare(item: ExtensionItem, action: ExtensionAction, offline = false) {
    if (locked.value || pending.value || item.source === 'external') return
    notice.value = error.value = ''
    let file: LocalPackage | null = null
    if (offline) {
      submitting.value = item.id
      try { file = await choosePackage(item.id) }
      catch (cause) { error.value = failure(cause); return }
      finally { submitting.value = undefined }
      if (!file) return
    }
    if (!offline && action === 'install' && !item.sharedVersion && !item.availableVersion) {
      await refresh(true)
      if (disposed || locked.value || error.value) return
      const latest = data.value?.items.find(row => row.id === item.id)
      if (!latest || latest.source === 'external') return
      if (!latest.sharedVersion && !latest.availableVersion) {
        notice.value = '目录中没有适用于当前工作台的版本，可改用离线导入。'
        return
      }
      item = latest
    }
    const version = file ? file.version : action === 'rollback' ? item.previousVersion
      : action === 'uninstall' ? item.version
        : action === 'install' ? item.sharedVersion ?? item.availableVersion : item.availableVersion
    if (!disposed && !locked.value) pending.value = { item, action, version, file: file ?? undefined }
  }

  async function execute(cancel = false) {
    if (!allowed.value || stalled.value || submitting.value) return
    const change = pending.value
    const current = job.value
    let input: Parameters<typeof manageExtensions>[0]
    if (cancel) {
      if (current?.phase !== 'downloading') return
      input = { action: 'cancel', id: current.component, jobId: current.id }
    } else {
      if (!change || locked.value) return
      input = change.file ? { action: 'import', id: change.item.id, ticket: change.file.ticket }
        : { action: change.action, id: change.item.id, expectedVersion: change.version }
    }
    stopReads()
    submitting.value = input.id
    pending.value = undefined
    notice.value = error.value = ''
    try {
      const result = await manageExtensions(input)
      if (!disposed) updateData(result)
    } catch (cause) {
      if (!disposed) error.value = failure(cause)
    } finally {
      submitting.value = undefined
      poll()
    }
  }

  watch(allowed, enabled => {
    if (enabled) void refresh()
    else {
      stopReads()
      pending.value = undefined
      if (!canOpenExtensions.value) data.value = undefined
    }
  }, { immediate: true })

  useEventListener(document, 'visibilitychange', () => {
    if (!document.hidden && !loading.value && !error.value) void refresh(false, true)
  })
  onScopeDispose(() => {
    disposed = true
    stopReads()
  })

  return { data, job, loading, readAt, locked, stalled, error, notice, pending, submitting, refresh, prepare, execute }
}
