import { computed, onScopeDispose, shallowReactive, watch, type Ref } from 'vue'
import { useWorkbenchFeedback, type WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, errorMessage } from '@/services/workbench'
import { readAgentSessionPage, type AgentSessionPage } from '@/services/workbench-agent'
import type { useAgentScope } from './useAgentScope'
import type { usePiWorkspace } from './usePiWorkspace'

type Scope = ReturnType<typeof useAgentScope>['scopeOptions']['value'][number]
type Workspace = Pick<ReturnType<typeof usePiWorkspace>, 'context' | 'contextError' | 'listMatchesFilters' |
  'listBusy' | 'listCurrent' | 'query' | 'attentionOnly' | 'loadMore' | 'refresh'>

export interface AgentSessionFolder extends Scope {
  open: boolean
  page?: AgentSessionPage
  busy: boolean
  error?: string
  limit: number
  liveUpdate?: WorkbenchFeedbackReceipt
}

const visibleBatch = 5

export function useAgentSessionTree(
  specId: Readonly<Ref<string>>,
  options: Readonly<Ref<Scope[]>>,
  singleSpec: Readonly<Ref<boolean>>,
  workspace: Workspace,
  limits: Map<string, number>
) {
  const { sourceState } = useWorkbench()
  const feedback = useWorkbenchFeedback()
  const updates = shallowReactive(new Map<string, { version: string; receipt: WorkbenchFeedbackReceipt }>())
  const { context, contextError, listMatchesFilters, listBusy, listCurrent, query, attentionOnly } = workspace
  const open = shallowReactive(new Set<string>())
  const reads = shallowReactive(new Map<string, {
    filter: string
    version?: string
    page?: AgentSessionPage
    request?: AbortController
    error?: string
  }>())
  const filter = computed(() => JSON.stringify([query.value, attentionOnly.value]))
  function sourceVersion(id: string) {
    const state = sourceState.value
    return JSON.stringify([state?.agentSessionVersions?.[id], state?.specVersions?.[id],
      state?.sourceVersions?.[id], state?.verification])
  }
  const scopes = computed(() => {
    if (!singleSpec.value) return options.value
    const current = context.value?.spec
    return [{ value: specId.value, label: current?.title ?? '当前规格', description: undefined }]
  })
  const folders = computed<AgentSessionFolder[]>(() => scopes.value.map((scope) => {
    const id = scope.value
    const primary = id === specId.value
    const read = reads.get(id)
    const cached = read?.filter === filter.value ? read : undefined
    const page = primary ? (listMatchesFilters.value ? context.value : undefined) : cached?.page
    const update = updates.get(id)
    return {
      ...scope, page, open: open.has(id), liveUpdate: update && update.version === page?.version ? update.receipt : undefined, limit: limits.get(id) ?? visibleBatch,
      busy: primary ? listBusy.value : !!cached?.request,
      error: primary ? contextError.value : cached?.error
    }
  }))

  async function readFolder(id: string, append = false) {
    const old = reads.get(id)
    const currentFilter = filter.value
    const previous = old?.filter === currentFilter ? old.page : undefined
    const cursor = append ? previous?.nextCursor : undefined
    if (append && (!cursor || old?.request)) return
    old?.request?.abort()
    const request = new AbortController()
    const state = { filter: currentFilter, version: sourceVersion(id), page: previous }
    reads.set(id, { ...state, request })
    const params = { search: query.value, attention: attentionOnly.value }
    try {
      const retainedCount = Math.max(limits.get(id) ?? 0, previous?.sessions.length ?? 0)
      const { page } = await readAgentSessionPage(id, params, retainedCount, request.signal, append ? previous : undefined)
      if (request.signal.aborted) return
      reads.set(id, { ...state, page })
    } catch (cause) {
      if (!request.signal.aborted) {
        const unavailable = cause instanceof ApiError && [401, 403, 404].includes(cause.status)
        reads.set(id, { ...state, page: unavailable ? undefined : previous, error: errorMessage(cause) })
      }
    }
  }

  watch(specId, (id) => open.add(id), { immediate: true })
  watch([context, listMatchesFilters], ([page, matches]) => {
    if (page && matches) reads.set(page.spec.id, { filter: filter.value, page, version: sourceVersion(page.spec.id) })
  })
  watch(filter, () => {
    limits.clear()
    updates.clear()
  }, { flush: 'sync' })
  watch(() => sourceState.value?.agentSessionVersions, (versions, previous) => {
    const receipt = feedback.captureLive()
    for (const id of open) {
      const version = versions?.[id]
      if (version === previous?.[id]) continue
      if (receipt && version && previous?.[id]) updates.set(id, { version, receipt })
      else updates.delete(id)
    }
  }, { flush: 'sync' })
  watch(() => ({
    filter: filter.value,
    primary: specId.value,
    folders: scopes.value.filter(({ value }) => open.has(value)).map(({ value }) =>
      [value, sourceVersion(value)] as const)
  }), ({ filter, primary, folders }) => {
    const background = new Map(folders.filter(([id]) => id !== primary))
    for (const [id, read] of reads) {
      if (read.request && !background.has(id)) {
        read.request.abort()
        reads.set(id, { filter: read.filter, page: read.page })
      }
    }
    for (const [id, version] of background) {
      const read = reads.get(id)
      if (read?.filter !== filter || read.version !== version || (!read.page && !read.request && !read.error)) void readFolder(id)
    }
  }, { immediate: true })
  onScopeDispose(() => reads.forEach((read) => read.request?.abort()))

  function setOpen(id: string, expanded: boolean) {
    if (expanded) open.add(id)
    else {
      open.delete(id)
      updates.delete(id)
    }
  }

  async function showMore(id: string) {
    const folder = folders.value.find((item) => item.value === id)
    if (!folder?.open || !folder.page || folder.busy) return
    const before = filter.value
    const count = folder.limit + visibleBatch
    if (count > folder.page.sessions.length && folder.page.nextCursor) {
      if (id === specId.value) {
        if (!listCurrent.value) return
        await workspace.loadMore()
      } else await readFolder(id, true)
    }
    const current = folders.value.find((item) => item.value === id)
    if (before !== filter.value || !current?.open || !current.page) return
    const available = Math.min(count, current.page.sessions.length)
    if (available > folder.limit) limits.set(id, available)
  }

  function refreshFolder(id: string) {
    return id === specId.value ? workspace.refresh() : readFolder(id)
  }

  function refreshTree() {
    void workspace.refresh()
    for (const folder of folders.value) {
      if (folder.open && folder.value !== specId.value) void readFolder(folder.value)
    }
  }

  function forgetFolderSession(id: string, sessionId: string) {
    const read = reads.get(id)
    if (read?.page) reads.set(id, { ...read, page: { ...read.page,
      sessions: read.page.sessions.filter((item) => item.id !== sessionId) } })
    if (id !== specId.value && open.has(id)) void readFolder(id)
  }

  return { folders, setOpen, showMore, refreshFolder, refreshTree, forgetFolderSession }
}
