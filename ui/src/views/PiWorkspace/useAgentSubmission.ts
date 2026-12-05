import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { flushDesktopDrafts } from '@/services/desktop-storage'
import { acknowledgeRequest, ApiError, errorMessage, resolvePendingRequest } from '@/services/workbench'
import { admitAgent } from '@/services/workbench-agent'
import { getReceipt, requestId, type JobRecord } from '@/services/workbench-platform'
import type { DraftText, PendingPiRequest, usePiDrafts } from './usePiDrafts'

type Submission = Omit<PendingPiRequest, 'id' | 'editVersion' | 'snapshot'>

interface Options {
  key: Readonly<Ref<string>>
  drafts: ReturnType<typeof usePiDrafts>
  recordAccepted: (specId: string, runId: string, job: JobRecord) => void
  onAccepted: (item: PendingPiRequest, job: JobRecord, runId: string) => void
  onRejected: (item: PendingPiRequest, cause: ApiError) => void
}

function matchesReceipt(value: unknown, item: PendingPiRequest): value is JobRecord {
  if (!value || typeof value !== 'object') return false
  const job = value as Partial<JobRecord>
  const { specId, host, resumeRunId } = item.input
  return job.kind === 'agent' && typeof job.id === 'string' && !!job.id && typeof job.status === 'string' &&
    job.requestId === item.id && (job.agentSpecId === specId || (!item.editVersion && !job.agentSpecId)) &&
    (!host || job.agentHost === host) &&
    (!resumeRunId || job.agentRunId === resumeRunId || (!item.editVersion && !job.agentRunId))
}

export function wasDispatched(job: JobRecord) {
  return !!(job.agentStartedAt || job.handoffSubmitted || job.status === 'completed')
}

function recoverySnapshot(item: PendingPiRequest): DraftText {
  // Earlier pending records stored only the fixed request and its visible excerpts.
  const { input, snapshot } = item
  const ci = input.ciJob
  return {
    ...snapshot,
    prompt: input.prompt,
    citations: snapshot?.citations ?? item.excerpts ?? [],
    cli: input.host ?? 'pi',
    selectedModel: input.selectedModel,
    thinkingLevel: input.thinkingLevel,
    nativeForkDigest: input.nativeForkSource?.expectedForkDigest,
    ciRecovery: ci ? { projectId: ci.projectId, linkId: ci.linkId, jobId: ci.jobId, mode: ci.mode } : snapshot?.ciRecovery
  }
}

function permitsRetry(item: PendingPiRequest) {
  const { input } = item
  return input.host !== 'grok' && (input.commandExecution !== 'host' || (input.hostExecutionConfirmed === true && !!input.expectedRepositoryKeys))
}

function definitelyRejected(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && cause.status >= 400 && cause.status < 500 &&
    cause.status !== 401 && cause.status !== 408 && cause.context.uncertain !== true
}

export function useAgentSubmission({ key, drafts, recordAccepted, onAccepted, onRejected }: Options) {
  const { getDraft, persistDraft, pending, pendingFor, setPending, rememberAdmitted, snapshotDraft, clearSubmittedDraft } = drafts
  const sending = shallowRef(false)
  const receiptBusy = shallowRef(false)
  const missingReceipt = shallowRef<string>()
  const receiptError = shallowRef('')
  const accepted = shallowRef<{ key: string; runId: string; jobId: string }>()
  const visibleAcceptance = computed(() => accepted.value?.key === key.value ? accepted.value : undefined)
  const legacyHostPending = computed(() => !!pending.value && !permitsRetry(pending.value))
  let receiptRead: AbortController | undefined
  let disposed = false

  function owns(item: PendingPiRequest) {
    return !disposed && pendingFor(item.key)?.id === item.id
  }

  function status(item: PendingPiRequest, message: string) {
    if (item.key === key.value) receiptError.value = message
  }

  function settle(item: PendingPiRequest, value: unknown) {
    if (!owns(item)) return
    if (!matchesReceipt(value, item)) throw new Error('受理记录与原请求不一致，请重新核对。')
    const job = value
    const runId = job.agentRunId || item.input.resumeRunId || job.id
    const unchanged = !!item.editVersion && getDraft(item.key).editVersion === item.editVersion
    const clearedVersion = unchanged ? requestId() : undefined
    const restoreVersion = clearedVersion ?? drafts.admittedDraft(job.id)?.restoreVersion ?? item.editVersion
    recordAccepted(item.input.specId, runId, job)
    if ((!wasDispatched(job) || !item.editVersion) &&
        !rememberAdmitted(job.id, item.key, recoverySnapshot(item), restoreVersion)) {
      status(item, '任务已受理，未能保存恢复草稿，请核对回执后重试。')
      return
    }
    const cleared = clearedVersion ? clearSubmittedDraft(item, clearedVersion) : false
    if (!setPending(item.key)) {
      status(item, '任务已受理，未能清除待核对记录，请重新核对回执。')
      return
    }
    resolvePendingRequest(item.id)
    void acknowledgeRequest(item.id)
    accepted.value = cleared ? undefined : { key: item.key, runId, jobId: job.id }
    if (item.key !== key.value) return
    receiptError.value = ''
    if (cleared) onAccepted(item, job, runId)
  }

  async function checkPending() {
    const item = pending.value
    if (!item || sending.value || receiptBusy.value) return
    const read = new AbortController()
    receiptRead = read
    receiptBusy.value = true
    missingReceipt.value = undefined
    status(item, '正在核对原请求')
    try {
      const response = await getReceipt(item.id, read.signal)
      if (read.signal.aborted || item.key !== key.value || !owns(item)) return
      if (response.found === false) {
        missingReceipt.value = item.id
        status(item, item.input.host === 'grok' ? '未查到原请求的受理记录，Grok Build 已下线。'
          : permitsRetry(item) ? '目前尚未查到受理记录，可以核对回执或按原请求重试。'
            : '目前尚未查到受理记录。此旧请求缺少可核对的工程授权，请继续核对原回执。')
        return
      }
      if (response.found !== true) throw new Error('受理回执格式无效')
      settle(item, response.result)
    } catch (cause) {
      if (!read.signal.aborted && owns(item)) status(item, '提交结果待核对 · ' + errorMessage(cause))
    } finally {
      if (receiptRead === read) {
        receiptRead = undefined
        receiptBusy.value = false
      }
    }
  }

  function cancelReceiptRead() {
    receiptRead?.abort()
    receiptRead = undefined
    receiptBusy.value = false
  }

  watch(key, () => {
    cancelReceiptRead()
    missingReceipt.value = undefined
    receiptError.value = ''
    void checkPending()
  }, { immediate: true })
  onScopeDispose(() => {
    disposed = true
    cancelReceiptRead()
  })

  async function dispatch(item: PendingPiRequest, firstAttempt: boolean) {
    let recheck = false
    try {
      if (!await flushDesktopDrafts()) {
        if (!owns(item)) return
        if (firstAttempt) setPending(item.key)
        getDraft(item.key).error = '未能保存桌面草稿和待核对记录，本次请求尚未发送。'
        return
      }
      if (!owns(item)) return
      settle(item, await admitAgent(item.input, item.id))
    } catch (cause) {
      if (!owns(item)) return
      // Rejection of a retry says nothing about the earlier attempt.
      if (!firstAttempt || !definitelyRejected(cause)) {
        status(item, '提交结果待核对 · ' + errorMessage(cause))
        recheck = true
        return
      }
      if (!setPending(item.key)) {
        status(item, '未能清除待核对记录。' + errorMessage(cause))
        return
      }
      const current = getDraft(item.key)
      current.error = errorMessage(cause)
      if (current.editVersion === item.editVersion) onRejected(item, cause)
    } finally {
      sending.value = false
      if (!disposed && (recheck || item.key !== key.value) && pending.value) void checkPending()
    }
  }

  async function submit(value: Submission, confirm?: (item: PendingPiRequest) => Promise<boolean>) {
    if (sending.value || receiptBusy.value || pending.value || value.key !== key.value) return
    sending.value = true
    if (accepted.value?.key === value.key) accepted.value = undefined
    try {
      const item: PendingPiRequest = {
        ...value,
        input: JSON.parse(JSON.stringify(value.input)) as Submission['input'],
        ...snapshotDraft(value.key),
        id: requestId()
      }
      if (confirm && !await confirm(item)) return
      if (disposed || item.key !== key.value) return
      const current = getDraft(item.key)
      if (current.editVersion !== item.editVersion) return
      if (!persistDraft(item.key)) {
        current.error = '此标签页无法保存草稿，任务尚未发送。'
        return
      }
      if (!setPending(item.key, item)) {
        setPending(item.key)
        current.error = '此标签页无法保存本次请求，任务尚未发送。'
        return
      }
      performance.mark('yss.pi.request.clicked', { detail: { requestId: item.id } })
      await dispatch(item, true)
    } finally {
      sending.value = false
      if (!disposed && value.key !== key.value && pending.value) void checkPending()
    }
  }

  const retiredPending = computed(() => {
    const item = pending.value
    if (!item || item.input.host !== 'grok' || sending.value || receiptBusy.value ||
      missingReceipt.value !== item.id || !item.key.endsWith(':new')) return undefined
    return item
  })
  const canRestoreRetiredRequest = computed(() => {
    const item = retiredPending.value
    if (!item) return false
    const current = getDraft(item.key)
    if (current.cli === 'dsh' || current.handoff || current.crossHandoff || current.ciAttachment || current.ciRecovery) return false
    if (!current.prompt.trim() && !current.citations.length) return true
    return current.prompt === item.input.prompt && (!current.editVersion || current.editVersion === item.editVersion)
  })
  function recoverRetiredRequest() {
    const item = retiredPending.value
    if (!item) return
    const current = getDraft(item.key)
    if (!drafts.preserveRetiredRequest(item)) {
      status(item, '此标签页未能保存原请求，待核对记录仍可查看。')
      return
    }
    if (canRestoreRetiredRequest.value) {
      const snapshot = recoverySnapshot(item)
      if (!current.citations.length) current.citations = snapshot.citations
      current.prompt = snapshot.prompt
      current.cli = 'pi'
      current.selectedModel = undefined
      current.thinkingLevel = undefined
      current.runtimeReview = undefined
      current.migratedFromGrok = true
      current.primaryReadOnly = true
      current.sandboxOnly = true
      current.projectGrants = {}
    }
    if (!persistDraft(item.key) || !setPending(item.key)) {
      status(item, '此标签页未能保存恢复结果，原请求仍可核对。')
      return
    }
    resolvePendingRequest(item.id)
    missingReceipt.value = undefined
    status(item, '')
  }

  function retryPending() {
    const item = pending.value
    if (!item || sending.value || receiptBusy.value) return
    if (!permitsRetry(item) || missingReceipt.value !== item.id) {
      void checkPending()
      return
    }
    sending.value = true
    missingReceipt.value = undefined
    receiptError.value = ''
    void dispatch(item, false)
  }

  return { sending, receiptBusy, receiptError, missingReceipt, legacyHostPending, visibleAcceptance, submit, checkPending, retryPending,
    retiredPending, canRestoreRetiredRequest, recoverRetiredRequest }
}
