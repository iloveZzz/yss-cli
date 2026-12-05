import { computed, onScopeDispose, reactive, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import type { AgentCiJob, AgentCiMode, AgentCiPreview, AgentContinuationPreview, AgentHandoffPreview, AgentStart, ProjectAccessMode, ReviewExcerpt } from '@/services/workbench-agent'
import { stages, type Stage } from '@/services/workbench'
import { defaultAgentHost, isWorkspaceAgent, requestId, type AgentHost, type PiModel, type PiThinkingLevel } from '@/services/workbench-platform'
import { writeDesktopStorage } from '@/services/desktop-storage'
import type { PiCheckout } from './usePiProjects'

export type DraftText = {
  prompt: string
  citations: ReviewExcerpt[]
  handoff?: AgentContinuationPreview
  crossHandoff?: AgentHandoffPreview
  handoffBinding?: string
  cli?: AgentHost
  selectedModel?: PiModel
  thinkingLevel?: PiThinkingLevel
  nativeForkDigest?: string
  selected?: string[]
  ciRecovery?: PiCiRecovery
}
type StoredRuntime = { runtimeReview?: string }
type StoredDraft = DraftText & StoredRuntime & {
  readProjectIds?: string[]
  primaryReadOnly?: boolean
  migratedFromGrok?: boolean
  sandboxOnly?: boolean
  editVersion?: string
  stageSelection?: PiDraft['stageSelection']
}
type ProjectGrant = { mode: 'read' } | { mode: Exclude<ProjectAccessMode, 'read'>; checkout: PiCheckout }
export type PiCiRecovery = Omit<AgentCiJob, 'expectedSha'>
export interface PiCiAttachment {
  job: AgentCiPreview
  mode: AgentCiMode
  checkout: PiCheckout
}
export function ciSelection(draft: Pick<PiDraft, 'ciAttachment' | 'ciRecovery'>): PiCiRecovery | undefined {
  const attachment = draft.ciAttachment
  if (!attachment) return draft.ciRecovery
  const { projectId, linkId, jobId } = attachment.job
  return { projectId, linkId, jobId, mode: attachment.mode }
}

export interface PiDraft extends DraftText, StoredRuntime {
  selected: string[]
  readOnly: boolean
  sandboxOnly: boolean
  projectGrants: Record<string, ProjectGrant>
  primaryReadOnly?: boolean
  migratedFromGrok?: boolean
  ciAttachment?: PiCiAttachment
  error: string
  stageSelection?: { stage: Stage; goalVersion: string } | null
  editVersion?: string
}

export interface PendingPiRequest {
  id: string
  key: string
  input: AgentStart
  excerpts: ReviewExcerpt[]
  editVersion?: string
  snapshot?: DraftText
}

type AdmittedDraft = { key: string; text: DraftText; restoreVersion?: string }

type StorageKind = 'draft' | 'pending' | 'admitted' | 'retired'

function storageKey(kind: StorageKind, key: string) {
  return 'yss:pi:' + kind + ':1:' + encodeURIComponent(key)
}

function read<T>(kind: StorageKind, key: string): T | undefined {
  try {
    const serialized = sessionStorage.getItem(storageKey(kind, key))
    return serialized ? JSON.parse(serialized) as T : undefined
  } catch {
    return undefined
  }
}

function write(kind: StorageKind, key: string, value?: unknown): boolean {
  try {
    writeDesktopStorage(storageKey(kind, key), value === undefined ? undefined : JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function crossHandoffDraftKey(jobId: string, host: AgentHost) {
  return 'handoff:' + jobId + ':' + host
}

function draftText(value?: DraftText): DraftText {
  const handoff = value?.crossHandoff
  const validHandoff = handoff && typeof handoff.source?.runId === 'string' && typeof handoff.source.jobId === 'string' &&
    isWorkspaceAgent(handoff.sourceHost) && isWorkspaceAgent(handoff.targetHost) && handoff.sourceHost !== handoff.targetHost &&
    typeof handoff.sourceTitle === 'string' && typeof handoff.context === 'string' && typeof handoff.digest === 'string'
  return {
    prompt: typeof value?.prompt === 'string' ? value.prompt : '',
    citations: Array.isArray(value?.citations) ? value.citations.filter((item) => item &&
      typeof item.projectId === 'string' && typeof item.path === 'string' &&
      typeof item.jobId === 'string' && typeof item.reviewToken === 'string' &&
      typeof item.note === 'string' && typeof item.snippet === 'string' &&
      (item.side === 'initial' || item.side === 'result') &&
      Number.isSafeInteger(item.startLine) && Number.isSafeInteger(item.endLine)
    ).slice(0, 12) : [],
    crossHandoff: validHandoff ? handoff : undefined,
    handoffBinding: validHandoff && typeof value?.handoffBinding === 'string' ? value.handoffBinding : undefined,
    cli: isWorkspaceAgent(value?.cli) ? value.cli : undefined,
    selectedModel: typeof value?.selectedModel?.id === 'string' && typeof value.selectedModel.provider === 'string' ? value.selectedModel : undefined,
    thinkingLevel: typeof value?.thinkingLevel === 'string' ? value.thinkingLevel : undefined,
    selected: Array.isArray(value?.selected) ? value.selected.filter((id) => typeof id === 'string') : undefined,
    ciRecovery: value?.ciRecovery && typeof value.ciRecovery.projectId === 'string' && typeof value.ciRecovery.linkId === 'string' &&
      Number.isSafeInteger(value.ciRecovery.jobId) && ['reproduce', 'compare'].includes(value.ciRecovery.mode) ? value.ciRecovery : undefined,
    nativeForkDigest: typeof value?.nativeForkDigest === 'string' ? value.nativeForkDigest : undefined,
    handoff: value?.handoff && typeof value.handoff.runId === 'string' && typeof value.handoff.jobId === 'string' &&
      Array.isArray(value.handoff.projectIds) && Array.isArray(value.handoff.workspaces) ? value.handoff : undefined
  }
}

export function usePiDrafts(key: Readonly<Ref<string>>) {
  const drafts = reactive(new Map<string, PiDraft>())
  const draftWatches = new Map<string, () => void>()
  const admitted = new Map<string, AdmittedDraft>()
  const dirty = new Set<string>()
  let cleaningDraft: string | undefined
  const storageIssue = shallowRef('')
  const pendingVersion = shallowRef(0)
  const admittedVersion = shallowRef(0)

  function getDraft(id: string) {
    if (!drafts.has(id)) {
      const stored = read<StoredDraft>('draft', id)
      const text = draftText(stored)
      const selected = text.selected ?? text.handoff?.projectIds
      const readProjectIds = Array.isArray(stored?.readProjectIds) ? stored.readProjectIds : []
      const migrate = text.cli === 'grok' && id.endsWith(':new')
      const value = reactive<PiDraft>({
        ...text,
        cli: migrate ? 'pi' : text.cli ?? (stored && !stored.editVersion ? 'pi' : undefined),
        selectedModel: migrate ? undefined : text.selectedModel,
        thinkingLevel: migrate ? undefined : text.thinkingLevel,
        migratedFromGrok: migrate || stored?.migratedFromGrok === true,
        runtimeReview: !migrate && typeof stored?.runtimeReview === 'string' ? stored.runtimeReview : undefined,
        selected: selected ?? [],
        projectGrants: Object.fromEntries(readProjectIds.filter((projectId) => typeof projectId === 'string')
          .map((projectId) => [projectId, { mode: 'read' }])),
        readOnly: true,
        primaryReadOnly: migrate || stored?.primaryReadOnly === true ? true : undefined,
        // Drafts saved before the host default used the sandbox on reload.
        sandboxOnly: migrate || (!!stored && stored.sandboxOnly !== false),
        stageSelection: stored?.stageSelection === null ? null :
          stored?.stageSelection && Object.hasOwn(stages, stored.stageSelection.stage) &&
          typeof stored.stageSelection.goalVersion === 'string' ? stored.stageSelection : undefined,
        editVersion: typeof stored?.editVersion === 'string' ? stored.editVersion : undefined,
        error: ''
      })
      drafts.set(id, value)
      // Track each draft even while a different conversation is on screen.
      const stopEdits = watch(() => [value.prompt, value.citations, value.handoff, value.selected, value.projectGrants,
        value.ciRecovery, value.ciAttachment, value.nativeForkDigest, value.cli, value.selectedModel, value.thinkingLevel,
        value.crossHandoff, value.handoffBinding, value.sandboxOnly, value.stageSelection, value.primaryReadOnly, value.migratedFromGrok], () => {
        if (cleaningDraft !== id) touchDraft(id)
      }, { deep: true, flush: 'sync' })
      const stopRuntime = watch(() => value.runtimeReview, () => {
        if (cleaningDraft !== id) queueSave(id)
      }, { deep: true, flush: 'sync' })
      draftWatches.set(id, () => { stopEdits(); stopRuntime() })
    }
    return drafts.get(id)!
  }
  const draft = computed(() => getDraft(key.value))
  function flushDrafts() {
    let ok = true
    for (const id of dirty) {
      const value = drafts.get(id)
      if (!value) continue
      const text = draftText({ ...value, ciRecovery: ciSelection(value) })
      const { runtimeReview, sandboxOnly, editVersion, stageSelection, primaryReadOnly, migratedFromGrok } = value
      // Reloading must not raise a restricted draft to the command-enabled default.
      const readProjectIds = Object.keys(value.projectGrants).filter((projectId) => value.projectGrants[projectId].mode !== 'execute')
      const hasDraft = text.prompt || text.citations.length || text.handoff || text.crossHandoff || text.cli ||
        text.selectedModel || text.thinkingLevel || text.ciRecovery || text.selected?.length || readProjectIds.length ||
        runtimeReview || sandboxOnly || stageSelection || primaryReadOnly || migratedFromGrok
      const saved = write('draft', id, hasDraft || editVersion
        ? { ...text, cli: hasDraft ? text.cli ?? defaultAgentHost : undefined,
          readProjectIds, runtimeReview, sandboxOnly, editVersion, stageSelection, primaryReadOnly, migratedFromGrok }
        : undefined)
      if (saved) dirty.delete(id)
      else ok = false
    }
    storageIssue.value = ok ? '' : '此标签页无法保存草稿，当前输入仍保留。'
    return ok
  }
  const persistSoon = useDebounceFn(flushDrafts, 160)
  function queueSave(id: string) {
    dirty.add(id)
    void persistSoon()
  }
  function touchDraft(id: string) {
    getDraft(id).editVersion = requestId()
    queueSave(id)
  }
  function persistDraft(id: string) {
    dirty.add(id)
    return flushDrafts()
  }
  watch(key, flushDrafts, { flush: 'sync' })
  useEventListener(window, 'pagehide', flushDrafts)
  useEventListener(window, 'yss:desktop-before-flush', (event) => {
    persistSoon.cancel()
    if (!flushDrafts()) (event as CustomEvent<{ failed: boolean }>).detail.failed = true
  })
  onScopeDispose(() => {
    persistSoon.cancel()
    flushDrafts()
    for (const stop of draftWatches.values()) stop()
  })
  function removeDraft(id: string) {
    dirty.delete(id)
    write('draft', id)
    draftWatches.get(id)?.()
    draftWatches.delete(id)
    drafts.delete(id)
  }

  function snapshotDraft(id: string) {
    const current = getDraft(id)
    current.editVersion ??= requestId()
    return {
      editVersion: current.editVersion,
      snapshot: JSON.parse(JSON.stringify(draftText({ ...current, ciRecovery: ciSelection(current) }))) as DraftText
    }
  }

  function clearSubmittedDraft(item: PendingPiRequest, nextVersion: string) {
    const current = getDraft(item.key)
    if (!item.editVersion || current.editVersion !== item.editVersion) return false
    cleaningDraft = item.key
    try {
      current.prompt = ''
      current.citations = []
      current.ciAttachment = undefined
      current.ciRecovery = undefined
      current.handoff = undefined
      current.crossHandoff = undefined
      current.handoffBinding = undefined
      current.nativeForkDigest = undefined
      if (!item.input.resumeRunId) {
        current.selected = []
        current.cli = undefined
        current.selectedModel = undefined
        current.thinkingLevel = undefined
        current.runtimeReview = undefined
      }
      current.readOnly = true
      current.sandboxOnly = false
      current.projectGrants = {}
      current.primaryReadOnly = undefined
      current.migratedFromGrok = undefined
      current.stageSelection = null
      current.error = ''
      current.editVersion = nextVersion
    } finally {
      cleaningDraft = undefined
    }
    return persistDraft(item.key)
  }

  function pendingFor(id: string) {
    // Each request has its own durable key, so writing one draft never serializes other sessions.
    void pendingVersion.value
    const value = read<PendingPiRequest>('pending', id)
    if (typeof value?.id === 'string' && value.id && value.id.length <= 128 && value.key === id &&
      typeof value.input?.specId === 'string' && typeof value.input.prompt === 'string' &&
      (Array.isArray(value.input.projectIds) || Array.isArray(value.input.projectAccess))) {
      const source = value.input.nativeForkSource ?? value.input.continuationSource
      const cross = value.input.handoff
      const target = value.input.resumeRunId || (cross?.source?.jobId && value.input.host
        ? crossHandoffDraftKey(cross.source.jobId, value.input.host) : source ? 'handoff:' + source.jobId : 'new')
      if (value.input.specId + ':' + target === id) return value
    }
    return undefined
  }
  const pending = computed(() => pendingFor(key.value))
  const retiredRequest = computed(() => {
    void pendingVersion.value
    const item = read<PendingPiRequest>('retired', key.value)
    return item?.key === key.value && item.input?.host === 'grok' && typeof item.input.prompt === 'string'
      ? item : undefined
  })
  function preserveRetiredRequest(item: PendingPiRequest) {
    const saved = write('retired', item.key, item)
    pendingVersion.value++
    return saved
  }

  function setPending(id: string, value?: PendingPiRequest) {
    const saved = write('pending', id, value)
    pendingVersion.value++
    return saved
  }

  function rememberAdmitted(id: string, draftKey: string, text: DraftText, restoreVersion?: string) {
    const saved = { key: draftKey, text: draftText(text), restoreVersion }
    admitted.set(id, saved)
    admittedVersion.value++
    const stored = read<string[]>('admitted', 'recent')
    const recent = [...(Array.isArray(stored) ? stored.filter((entry) => entry !== id) : []), id]
    for (const expired of recent.slice(0, -12)) forgetAdmitted(expired)
    if (admitted.size > 12) admitted.delete(admitted.keys().next().value!)
    write('admitted', 'recent', recent.slice(-12))
    return write('admitted', id, saved)
  }
  function admittedDraft(id: string): AdmittedDraft | undefined {
    void admittedVersion.value
    const saved = admitted.get(id) ?? read<AdmittedDraft>('admitted', id)
    return saved && typeof saved.key === 'string'
      ? { key: saved.key, text: draftText(saved.text), restoreVersion: saved.restoreVersion } : undefined
  }
  function forgetAdmitted(id: string) {
    admitted.delete(id)
    write('admitted', id)
    admittedVersion.value++
  }
  return { draft, getDraft, removeDraft, persistDraft, storageIssue, pending, setPending, retiredRequest, preserveRetiredRequest,
    rememberAdmitted, admittedDraft, forgetAdmitted, pendingFor, touchDraft, snapshotDraft, clearSubmittedDraft }
}
