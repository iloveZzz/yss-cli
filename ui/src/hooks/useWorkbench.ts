import { computed, inject, provide, shallowReadonly, shallowRef, type InjectionKey, type Ref } from 'vue'
import {
  ApiError,
  errorMessage,
  executeCommand,
  expired,
  loadSnapshot,
  type Action,
  type Snapshot
} from '@/services/workbench'
import { getSourceState, readNdjson, type SourceState } from '@/services/workbench-platform'

const sourceState = shallowRef<SourceState>()
const liveChangeConnection = shallowRef<AbortSignal>()
const changesError = shallowRef('')
const sourceVersions = computed(() => sourceState.value?.sourceVersions ?? {})
const externalVersion = computed(() => sourceState.value?.externalVersion ?? '')
let changesController: AbortController | undefined
let changesConnected = false
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let reconnectDelay = 500

const snapshot = shallowRef<Snapshot | null>(null)
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
let pendingSnapshot: Promise<boolean> | undefined
let snapshotController: AbortController | undefined
let snapshotRequired = false
let observed = 0
let loadedAt = -1

export function clearWorkbenchSnapshot() {
  snapshotController?.abort()
  snapshotController = undefined
  pendingSnapshot = undefined
  snapshot.value = null
  loading.value = false
  error.value = ''
  loadedAt = -1
  if (snapshotRequired && !expired.value) void refresh()
}

function refresh(): Promise<boolean> {
  if (expired.value) return Promise.resolve(false)
  if (pendingSnapshot) return pendingSnapshot
  const observing = observed
  loading.value = true
  const controller = new AbortController()
  snapshotController = controller
  pendingSnapshot = loadSnapshot(controller.signal)
    .then((next) => {
      if (controller.signal.aborted || expired.value) return false
      snapshot.value = next
      loadedAt = observing
      error.value = ''
      return true
    })
    .catch((cause) => {
      if (controller.signal.aborted) return false
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) snapshot.value = null
      error.value = errorMessage(cause)
      return false
    })
    .finally(() => {
      if (snapshotController !== controller) return
      snapshotController = undefined
      pendingSnapshot = undefined
      loading.value = false
      if (snapshotRequired && loadedAt === observing && observed > loadedAt) void refresh()
    })
  return pendingSnapshot
}

function requireSnapshot(required: boolean) {
  snapshotRequired = required
  if (required && (!snapshot.value || loadedAt !== observed)) void refresh()
}

async function submit(
  action: Action,
  expectedRevision = snapshot.value?.revision,
  expectedTarget?: string,
  refreshAfter?: (revision?: number) => Promise<unknown>
) {
  if (saving.value) throw new Error('请等待当前保存完成')
  if (expectedRevision === undefined) throw new Error('请先读取工作台')
  saving.value = true
  try {
    const result = await executeCommand({
      action,
      expectedRevision,
      expectedTarget,
      requestId: crypto.randomUUID()
    })
    if (refreshAfter) await refreshAfter(result.revision)
    else if (await refresh() && (snapshot.value?.revision ?? 0) < result.revision) await refresh()
    return result
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 409) {
      if (refreshAfter) await refreshAfter()
      else await refresh()
    }
    throw cause
  } finally {
    saving.value = false
  }
}

function applySourceState(value: SourceState, liveConnection?: AbortSignal) {
  const previous = sourceState.value
  // A queued focus request can resolve after the stream delivers a newer change.
  if (previous && value.changeSequence !== undefined && previous.changeSequence !== undefined &&
    value.changeSequence < previous.changeSequence) return
  liveChangeConnection.value = liveConnection
  changesError.value = ''
  if (previous && value.changeSequence !== undefined && value.changeSequence === previous.changeSequence) return
  sourceState.value = value
  const revisionChanged = previous ? value.revision !== previous.revision : value.revision !== snapshot.value?.revision
  if (revisionChanged ||
    (previous && (
      JSON.stringify(previous.sourceVersions) !== JSON.stringify(value.sourceVersions) ||
      previous.inputVersions !== value.inputVersions
    ))) {
    observed++
    if (snapshotRequired) void refresh()
  }
}

async function checkChanges(signal?: AbortSignal, allowConnected = false) {
  if (expired.value || (changesConnected && !allowConnected) || signal?.aborted) return
  try {
    const state = await getSourceState(signal)
    if (signal?.aborted) return
    applySourceState(state)
    if (snapshotRequired && loadedAt !== observed) await refresh()
  } catch (cause) {
    if (!signal?.aborted) changesError.value = errorMessage(cause)
  }
}

function startChanges() {
  if (changesController || expired.value) return
  const own = new AbortController()
  changesController = own
  void readNdjson<SourceState>('/api/changes', own.signal, (value) => {
    if (own.signal.aborted) return
    // The first frame also covers changes accumulated while disconnected.
    applySourceState(value, changesConnected ? own.signal : undefined)
    changesConnected = true
    reconnectDelay = 500
    if (snapshotRequired && loadedAt !== observed && !pendingSnapshot) void refresh()
  })
    .catch((cause) => {
      if (!own.signal.aborted) changesError.value = errorMessage(cause)
    })
    .finally(() => {
      if (changesController !== own) return
      changesController = undefined
      changesConnected = false
      liveChangeConnection.value = undefined
      if (!own.signal.aborted && !expired.value) {
        changesError.value ||= '实时状态连接中断，正在重连。'
        reconnectTimer = setTimeout(startChanges, reconnectDelay)
        reconnectDelay = Math.min(reconnectDelay * 2, 5000)
      }
    })
}

function stopChanges() {
  clearTimeout(reconnectTimer)
  changesController?.abort()
  changesController = undefined
  changesConnected = false
  liveChangeConnection.value = undefined
}

const activeSpecs = computed(
  () =>
    snapshot.value?.specs.filter(
      (s) =>
        s.record.active &&
        snapshot.value?.projects.some((p) => p.record.id === s.record.projectId && p.record.active)
    ) ?? []
)
const workbench = {
  snapshot: shallowReadonly(snapshot),
  loading: shallowReadonly(loading),
  saving: shallowReadonly(saving),
  error: shallowReadonly(error),
  expired: shallowReadonly(expired),
  activeSpecs,
  sourceState: shallowReadonly(sourceState),
  liveChangeConnection: shallowReadonly(liveChangeConnection),
  changesError: shallowReadonly(changesError),
  sourceVersions,
  externalVersion,
  startChanges,
  stopChanges,
  checkChanges,
  requireSnapshot,
  refresh,
  submit
}

interface WorkbenchScope {
  snapshot: Readonly<Ref<Snapshot | null>>
  loading: Readonly<Ref<boolean>>
  error: Readonly<Ref<string>>
  refresh: () => Promise<boolean>
  submit: typeof submit
}

const workbenchScopeKey: InjectionKey<WorkbenchScope> = Symbol('scoped workbench')

export function provideWorkbenchScope(scope: WorkbenchScope) {
  provide(workbenchScopeKey, scope)
  return { ...workbench, ...scope }
}

export function useWorkbench() {
  return { ...workbench, ...inject(workbenchScopeKey, undefined) }
}
