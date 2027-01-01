<script setup lang="ts">
import { boardReviewDisplay } from '@yss/protocol/contracts/board-review-display'
import { handoffText } from '../schemas/round-activity'
import { computed, toRaw, nextTick, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Ellipsis, Trash2, CircleCheck, LockKeyhole, SquarePen, Check, ChevronDown, ChevronUp, Copy, CornerDownRight, CornerUpLeft, GitBranchPlus, Link2, Quote, RotateCcw, Workflow } from '@lucide/vue'
import { useOnline, useDocumentVisibility, useElementVisibility, useWindowFocus } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { useWorkbenchFeedback } from '@/hooks/useWorkbenchMotion'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import {
  activityRunning,
  ConversationMessage,
  ConversationProcessGroup,
  toolOperationLabel,
  GrokProgress,
  isProcessActivity,
  type ToolScreenshotItem,
} from '@/features/assistant-conversation'
import { PiPlan } from '@/features/pi-runtime'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { guiMediaAssetUrl } from '@/services/workbench-cua'
import { userMediaAssetUrl, type LightboxImageItem } from '@/services/workbench-media'
import { confirmationTool, stoppedRound, summarizeRoundProcess, type Confirmation } from '@yss/protocol/contracts/bot-process.js'
import BotDecisionReceipt from './BotDecisionReceipt.vue'
import { useBotDecision } from '../hooks/useBotDecision'
import { jobStatusLabels, objectValue, terminalJob, type JobActivity } from '@/services/workbench-platform'
import { retryBrowserVerification, composerReferenceLabel, getBotConversation, getBotMessages, type BotAvatarChoice, type BotCanvasSnapshot, type BotContextStatusSnapshot, type BotContextUsageSnapshot, type BotQuestion, type BotReference, type BotRound, type BotStructuredInputCard } from '@/services/workbench-bots'
import BotTurnChanges from './BotTurnChanges.vue'
import { changesFor } from '../schemas/turnChanges'
import { useTurnEvidence } from '../hooks/useTurnEvidence'
import BotBrowserScenarios from './BotBrowserScenarios.vue'
import BotWindow from './BotWindow.vue'
import BotReply from './BotReply.vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import BotDocument from './BotDocument.vue'
import { markdownDocument, roundFiles, roundOutcome } from '../schemas/roundOutcome'
import BotGitResult from './BotGitResult.vue'
import BotRoundDuration from './BotRoundDuration.vue'
import BotRunStatus from './BotRunStatus.vue'
import BotRoundHeading from './BotRoundHeading.vue'
import type { AvatarActivity } from '../schemas/avatar-activity'
import BotGuiHandoffCard from './BotGuiHandoffCard.vue'
import BotQuestionCard from './BotQuestionCard.vue'
import { roundSurface, roundSurfaceStructureKey, type Published, type RoundSurfaceInput } from '../schemas/bot-round'
import { useBotRoundLiveStream } from '../hooks/useBotRoundLiveStream'
import BotInventoryEvidence from './trace/BotInventoryEvidence.vue'
import BotTraceDialog from './BotTraceDialog.vue'

const props = defineProps<{ job: BotRound; unreadEventId?: number; failureVersion?: number; liveHintReady: boolean; archived: boolean; avatar?: BotAvatarChoice; stopPending?: boolean;
  sourceMessage?: { roundId: string; messageId: number }; focusQuestion?: string; needsReview?: boolean; allowRemoval?: boolean;
  hasInlineRequest?: boolean; unsupportedContinuation?: boolean; channelAction?: string; channelActionDisabled?: boolean;
  prepareAction?: string; canBranch?: boolean; branchBusy?: boolean; canChangeRetryModel?: boolean;
  isLatestRound?: boolean; showNext?: boolean; nextTitle?: string; inspectTrace?: boolean;
  stalled?: boolean; isFollowing?: () => boolean;
  canFillAssistantUi?: boolean;
  appendAssistantUi?: (text: string) => Promise<boolean>;
  sendTraceFixTurn?: (text: string) => Promise<boolean>;
  structuredInputs: readonly BotStructuredInputCard[];
  roundCanvases?: readonly BotCanvasSnapshot[];
  latestVersionByLogical?: Readonly<Record<string, number>>;
  prepareQuestionContinuation?: (job: BotRound, question: BotQuestion, answer: string) => Promise<boolean> }>()
const emit = defineEmits<{ prepare: []; read: [jobId: string]; failureSeen: [jobId: string, version: number]; activity: [jobId: string, activity?: AvatarActivity]; next: []; updated: [job: BotRound]; quote: [reference: BotReference];
  source: [reference: BotReference]; continue: [job: BotRound, remaining: string[], retry: boolean, changeModel?: boolean]; reviewed: []; removeRound: [id: string];
  branch: [roundId: string]; context: [job: BotRound, update: { status?: BotContextStatusSnapshot; usage?: BotContextUsageSnapshot }];
  locateInput: [id: string]; pinHistory: [node: HTMLElement];
  structuredInputsUpdated: [conversationId: string, cards: BotStructuredInputCard[]];
  openEmbeddedBrowser: [] }>()
const olderAvailable = shallowRef<boolean>()
const loadingOlder = shallowRef(false)
const olderError = shallowRef('')
const historyRequest = new AbortController()
const traceOpen = shallowRef(false)
const traceRequested = shallowRef(false)
const retry = shallowRef(0)
const manualCopy = shallowRef('')
const copiedReply = shallowRef('')
const copiedPrompt = shallowRef(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined
const card = useTemplateRef<HTMLElement>('card')
const statusTarget = useTemplateRef<HTMLElement>('round-status')
const sourcePreview = shallowRef<JobActivity>()
const sourceError = shallowRef('')
const feedback = useWorkbenchFeedback()

const liveStream = useBotRoundLiveStream({
  conversationId: () => props.job.bot.conversationId,
  jobId: () => props.job.id,
  isTerminal: () => terminal.value,
  version: () => props.job.updatedAt,
  priority: () => {
    const el = card.value
    const panel = el?.closest('.bot-conversation')
    if (!panel || !el) return Infinity
    const rect = el.getBoundingClientRect()
    const view = panel.getBoundingClientRect()
    return Math.max(0, rect.top - view.bottom, view.top - rect.bottom)
  },
  currentJob: () => props.job,
  captureFeedback: () => feedback.capture(),
  onTraceJobUpdated: job => emit('updated', job),
  onContextUsage: usage => emit('context', props.job, { usage }),
  onContextStatus: status => emit('context', props.job, { status }),
})
const { page, rows, trace, error, connected, checkingConnection, checkingResult, liveUpdate } = liveStream
const review = computed(() => boardReviewDisplay(current.value))
const handoff = computed(() => review.value
  ? review.value.title + ' · 版本 ' + review.value.version : handoffText(props.job.bot))
const copyablePrompt = computed(() => {
  const prompt = props.job.bot.prompt?.trim() ?? ''
  if (prompt) return props.job.bot.prompt
  const refs = props.job.bot.composerReferences ?? []
  return refs.map(composerReferenceLabel).join(' ').trim()
})
async function writeClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand below.
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}
async function copyPrompt() {
  if (!await writeClipboard(copyablePrompt.value)) { manualCopy.value = copyablePrompt.value; return }
  copiedPrompt.value = true
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copiedPrompt.value = false }, 1800)
}
const refreshLiveRound = () => { void liveStream.refreshNow() }
const current = computed(() => {
  const snapshot = trace.value?.job
  if (snapshot && terminalJob(snapshot.status) && !terminalJob(props.job.status)) return snapshot
  if (snapshot && props.job.updatedAt > snapshot.updatedAt && (props.job.bot.browserProgress || terminalJob(props.job.status))) return props.job
  if (!snapshot || terminalJob(props.job.status) && !terminalJob(snapshot.status)) return props.job
  if (props.job.status === 'stopping' && !terminalJob(snapshot.status)) return props.job
  return snapshot
})
const terminal = computed(() => terminalJob(current.value.status))
const nearby = useElementVisibility(card, { rootMargin: '480px' })
const needsFiles = computed(() => {
  const bot = current.value.bot
  const result = bot.fileOutcome
  return !!(result ? result.written.length || result.uncertain.length || result.restored?.length ||
    result.failed.length || result.identical.length || result.pending.length :
    bot.edit || bot.accessMode === 'requestEdit' || objectValue(objectValue(current.value.result).writeReceipt).recorded)
})
const { evidence, evidenceError, evidenceRetry, reviewVisible, pause, refresh } = useTurnEvidence(() => ({
  conversation: props.job.bot.conversationId, job: props.job.id,
  details: !dshWorkbenchView.value, running: !terminal.value,
  active: !dshReadOnlyView.value && (!!props.job.bot.expectedDelivery?.length ||
    (!dshWorkbenchView.value && nearby.value && (!terminal.value || needsFiles.value))),
}))
const changes = computed(() => changesFor(evidence.value, current.value.bot.delegation ? '隔离候选' : undefined))
const fileActionsAllowed = computed(() => !evidence.value?.visibleOnly && (!needsFiles.value || !!evidence.value))
const readbackIssue = computed(() => {
  if (!terminal.value || !evidence.value || evidence.value.visibleOnly) return ''
  const receipt = objectValue(objectValue(current.value.result).writeReceipt)
  if (receipt.changed) return '回读发现文件已变化，请核对本轮版本。'
  return !receipt.recorded || Number(receipt.verified || 0) < Number(receipt.recorded) ? '回读尚未核实' : ''
})
const browserProgress = computed(() => current.value.bot.browserProgress)
const verificationBusy = shallowRef('')
const verificationError = shallowRef('')
const requests = new Map<string, string>()
const verificationLabels = { pending: '待补充验证', running: '正在补验', passed: '已取得页面证据', failed: '补验未通过', stale: '目标已变化' }
async function verifyPage(item: string) {
  if (verificationBusy.value) return
  const { id, bot } = current.value
  const requestId = requests.get(item) ?? crypto.randomUUID()
  requests.set(item, requestId)
  verificationBusy.value = item
  verificationError.value = ''
  try {
    const job = await retryBrowserVerification(bot.conversationId, id, item, requestId)
    if (props.job.id !== id) return
    requests.delete(item)
    emit('updated', job)
  } catch (error) {
    if (props.job.id === id) verificationError.value = errorMessage(error)
  } finally {
    const source = await getBotConversation(bot.conversationId).then(view => view.rounds.find(row => row.id === id)).catch(() => undefined)
    if (source && props.job.id === id) emit('updated', source)
    verificationBusy.value = ''
  }
}
const approval = computed(() => current.value.bot.writeApproval)
// A pending patch is intentionally absent from durable events, including trace snapshots.
const patch = shallowRef<{ id: string; text?: string }>()
const patchKey = computed(() => {
  const pending = approval.value
  return (pending?.skillRevision || pending?.scoped) && pending.status === 'pending' && !terminal.value && !dshWorkbenchView.value ? pending.id : ''
})
const reloadPatch = shallowRef(0)
watch([patchKey, reloadPatch], async ([id], _, cleanup) => {
  patch.value = undefined
  if (!id) return
  const abort = new AbortController()
  cleanup(() => abort.abort())
  try {
    const view = await getBotConversation(props.job.bot.conversationId, abort.signal)
    const fresh = view.rounds.find(job => job.id === props.job.id)?.bot.writeApproval
    if (!abort.signal.aborted && fresh?.id === id) patch.value = { id, text: fresh.diff }
  } catch {
    if (!abort.signal.aborted) patch.value = { id }
  }
}, { immediate: true })
const guiApproval = computed(() => current.value.bot.guiApproval)
const online = useOnline()
const blocked = () => Boolean(!online.value || props.archived || props.stopPending || terminal.value || current.value.status === 'stopping')
const writeDecision = useBotDecision(() => current.value, () => approval.value,
  () => blocked() || dshReadOnlyView.value, liveStream.refreshNow, job => emit('updated', job))
const guiDecision = useBotDecision(() => current.value, () => guiApproval.value,
  () => blocked() || dshWorkbenchView.value || Boolean(props.stalled), liveStream.refreshNow, job => emit('updated', job))
const { busy: approvalBusy, decide: decideWrite } = writeDecision
const { busy: guiApprovalBusy, decide: decideGuiApproval } = guiDecision
const copyStatus = shallowRef('')
async function copyDirectories() {
  if (!approval.value) return
  copyStatus.value = await writeClipboard(approval.value.directories.join('\n')) ? '已复制' : '请选中目录复制'
}
watch([approvalBusy, guiApprovalBusy, () => approval.value?.status, () => guiApproval.value?.status], async () => {
  const origin = document.activeElement
  if (!(origin instanceof HTMLElement) || !card.value?.contains(origin)) return
  const area = origin.closest('.approval-card')
  if (!area || !origin.closest('.decision-row,.decision-receipt')) return
  await nextTick()
  if (document.activeElement !== document.body && document.activeElement !== origin) return
  const receipt = area.querySelector<HTMLElement>('.decision-receipt')
  receipt?.focus({ preventScroll: true })
  receipt?.scrollIntoView({ block: 'nearest' })
})
const guiApprovalLabel = computed(() => {
  const g = guiApproval.value
  if (!g) return ''
  switch (g.status) {
    case 'pending': return terminal.value ? '已失效' : (g.kind === 'human_browser_handoff' ? '等待人工接管' : '等待本机确认')
    case 'checking': return terminal.value ? '已失效' : (g.kind === 'human_browser_handoff' ? '复检中' : '正在复核执行条件')
    case 'approved': return g.kind === 'human_browser_handoff' ? '已接管完成（继续执行）' : g.kind === 'cross_boundary_upload' ? '已批准单次上传' : '已批准（单次切前台）'
    case 'denied': return g.kind === 'human_browser_handoff' ? '已放弃接管（转替代方案）' : g.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）'
    case 'timed_out': return '接管超时（已释放）'
    case 'invalidated': return '已失效（零执行）'
    default: return ''
  }
})
let checkingPollTimer: ReturnType<typeof setInterval> | undefined
function stopCheckingPoll() {
  if (checkingPollTimer) {
    clearInterval(checkingPollTimer)
    checkingPollTimer = undefined
  }
}
watch(
  () => (guiApproval.value?.status === 'checking' || approval.value?.status === 'checking') && !terminal.value,
  (isChecking) => {
    stopCheckingPoll()
    if (isChecking) {
      checkingPollTimer = setInterval(() => {
        refreshLiveRound?.()
      }, 600)
    }
  },
  { immediate: true },
)
onScopeDispose(stopCheckingPoll)
const approvalLabel = computed(() => {
  const action = approval.value?.pushTarget ? '推送' : approval.value?.action === 'commit' ? '本地提交' : '写入'
  switch (approval.value?.status) {
    case 'pending': return terminal.value ? action + '确认已失效' : '等待确认'
    case 'checking': return terminal.value ? action + '确认已失效' : '正在核对' + action + '范围'
    case 'approved': return approval.value.pushTarget ? '已批准推送' : approval.value.action === 'commit' ? '已批准本地提交' : approval.value.scoped ? '已允许本次文件修改' : '已允许本轮写入'
    case 'denied': return approval.value.pushTarget ? '未批准推送' : approval.value.action === 'commit' ? '未批准提交，文件已保留' : '本轮继续只读'
    case 'invalidated': return action + '确认已失效'
    default: return ''
  }
})
const observationSummary = computed(() => {
  const value = objectValue(current.value.result).observationSummary
  return typeof value === 'string' ? value : ''
})
const supplementLabels = {
  accepted: '本轮已接收', consumed: '已进入本轮', unused: '本轮未使用，原文已保留',
  unknown: '送达待核对', rejected: '本轮未接收',
}
const guidance = computed(() => {
  if (props.job.supplements?.length) return []
  const rows = objectValue(current.value.result).guidance
  if (!Array.isArray(rows)) return []
  return rows.map(item => {
    const row = objectValue(item)
    return {
      id: String(row.steerId),
      label: row.status === 'consumed' ? '已进入模型处理，执行结果请看本轮答复'
        : row.status === 'unused' ? '本轮未使用，原文已保留' : '处理结果待核对，请勿重复发送',
      text: row.status === 'unused' && typeof row.text === 'string' ? row.text : '',
    }
  })
})
const resultError = computed(() => {
  const message = objectValue(current.value.error).message
  return typeof message === 'string' ? message.trim() : ''
})
// Older runs stored a process-wide extension warning instead of the provider error.
const visibleError = computed(() => /^Pi 本轮模型调用失败。\s*Pi stderr:\s*bili-plugin: legacy id lane bail[^\n]*$/.test(resultError.value)
  ? 'Pi 本轮模型调用失败，原记录未保存上游错误。请稍后重试或换个模型继续。' : resultError.value)
const displayableRows = computed(() => rows.value.filter(row => {
  if (row.kind === 'message') return Boolean(toRaw(row).text.trim())
  if (row.kind === 'reasoning') return false
  if (row.kind === 'error' && terminal.value && /^本轮执行结束[。！!]?$/u.test(row.text.trim())) return false
  if (row.kind === 'error') return Boolean(row.text.trim()) && (!terminal.value || row.text.trim() !== resultError.value)
  return row.kind === 'tool' || row.kind === 'command' || row.kind === 'files' || row.kind === 'progress'
}))
const messages = computed(() => displayableRows.value.filter(row => row.kind === 'message'))
const hasOlder = computed(() => olderAvailable.value ?? page.value?.hasOlder ?? false)
const final = computed(() => terminal.value ? messages.value.at(-1) : undefined)
const conclusionVisible = useElementVisibility(useTemplateRef<HTMLElement>('conclusion'))
const visibility = useDocumentVisibility()
const detailVisible = useElementVisibility(useTemplateRef<HTMLElement>('failureDetail'))
const focused = useWindowFocus()
watch([detailVisible, visibility, focused, visibleError, () => props.failureVersion, () => current.value.id,
  () => current.value.status], ([visible, tab, front, reason, version, id, status], _, cleanup) => {
  if (!visible || !front || tab !== 'visible' || status !== 'failed' || !version || id !== props.job.id ||
    !reason || /^(?:执行|任务|运行)?失败[。！!]?$/.test(reason)) return
  // Keep a newly reported failure visible through its initial animation. Scrolling
  // past a placeholder or switching topics cancels the pending acknowledgement.
  const timer = window.setTimeout(() => emit('failureSeen', id, version), 750)
  cleanup(() => window.clearTimeout(timer))
}, { flush: 'post' })

watch([conclusionVisible, visibility, final, error, () => props.unreadEventId], ([visible, state, message, failure, eventId]) => {
  if (visible && state === 'visible' && !failure && eventId && message?.updatedEventId === eventId) {
    emit('read', props.job.id)
  }
}, { flush: 'post' })
// The trace carries wait IDs, not the card data. Reconcile by ID even if two
// consecutive forms both leave the job in waitingInput, or on stream resume.
const cardWaits = computed(() => trace.value?.steps.filter(step => step.waitType === 'structuredInput' && step.questionId) ?? [])
const cardRefreshKey = computed(() => {
  if (terminal.value) return ''
  return cardWaits.value.filter(step => {
    const card = props.structuredInputs.find(c => c.jobId === props.job.id && c.id === step.questionId)
    return !card || (step.waitResolution === 'answered' && ['pending', 'submitting', 'deliveryFailed'].includes(card.status))
  }).map(step => step.questionId + ':' + step.waitResolution).join('|')
})
const cardReadError = shallowRef('')
const retryCards = shallowRef(0)
watch([cardRefreshKey, () => retryCards.value], async ([missing], _, cleanup) => {
  cardReadError.value = ''
  if (!missing) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const owner = props.job.bot.conversationId
  try {
    const next = await getBotConversation(owner, controller.signal)
    if (!controller.signal.aborted && next.conversation.id === owner && next.structuredInputs) {
      emit('structuredInputsUpdated', owner, next.structuredInputs)
    }
  } catch (cause) {
    if (!controller.signal.aborted) cardReadError.value = errorMessage(cause)
  }
})

// Keep one process disclosure per round, independent of message boundaries and the history cursor.
const processRows = computed(() => displayableRows.value
  .filter(row => isProcessActivity(row) && row.kind !== 'progress')
  .map(row => current.value.status === 'waitingInput' && confirmationTool(row.operation) && activityRunning(row)
    ? { ...row, status: 'waitingInput' } : row))
const process = computed(() => {
  const snapshot = page.value
  if (!snapshot) return
  if (snapshot.process && !processRows.value.some(row => row.updatedEventId > snapshot.cursor)) return snapshot.process
  if (hasOlder.value) return snapshot.process
  const confirmations = snapshot.process?.confirmations ?? []
  return summarizeRoundProcess(processRows.value, confirmations)
})
const processIncomplete = computed(() => {
  const snapshot = page.value
  if (!snapshot || !process.value?.complete || error.value || (terminal.value && !snapshot.terminal)) return true
  return hasOlder.value && (!snapshot.process || processRows.value.some(row => row.updatedEventId > snapshot.cursor))
})
const activeTool = computed(() => processRows.value.findLast(row => activityRunning(row) && !confirmationTool(row.operation)))
const decisionLabels = { question: '问题', structuredInput: '结构化确认', writeApproval: '写入确认', guiApproval: '操作授权' }
const resolutionLabels = { pending: '待答复', answered: '已答复', approved: '已批准', denied: '已拒绝',
  invalidated: '已失效', stopped: '已停止', closed: '已关闭', timedOut: '已超时' }
const cardLabels = { answered: '已答复', pending: '待答复', submitting: '送达中', deliveryFailed: '送达失败',
  cancelled: '已跳过', expired: '已过期' }
function decisionStatus(request: Confirmation) {
  const input = props.structuredInputs.find(c => c.jobId === props.job.id && c.id === request.requestId)
  if (input) return terminal.value && input.status === 'pending' ? '已失效' : cardLabels[input.status]
  const step = trace.value?.steps.find(s => s.kind === 'wait' && (s.questionId === request.requestId || s.id === 'wait-' + request.requestId))
  if (!step?.waitResolution) return '状态待核对'
  return terminal.value && step.waitResolution === 'pending' ? '已失效' : resolutionLabels[step.waitResolution]
}
const published = computed(() => [
  ...displayableRows.value.filter(row => !isProcessActivity(row) || row.kind === 'progress')
    .map(row => ({ kind: 'message' as const, order: row.id, row })),
  ...(trace.value?.questions ?? []).map(question => ({ kind: 'question' as const, order: question.eventId, question })),
].sort((a, b) => a.order - b.order))
const unanswered = computed(() => trace.value?.questions.some(question => question.state === 'closed') ?? false)
const completionIssue = computed(() => {
  if (current.value.status !== 'completed' && current.value.status !== 'succeeded') return undefined
  const bot = current.value.bot
  if (bot.browserProgress?.items.some(item => item.status === 'running')) return '正在补验'
  if (bot.browserProgress?.items.some(item => item.status !== 'passed')) return '待补充验证'
  if (bot.gitPushFailure) return bot.gitReceipt ? '已提交 · 推送失败' : '推送失败'
  if (bot.gitPending || bot.gitPushPending) return 'Git 结果待核对'
  if (bot.gitReceipt?.skipped?.length || bot.gitPushReceipt?.skipped?.length) return '部分完成'
  if (bot.operations?.push && !bot.gitPushReceipt) return bot.gitReceipt ? '仅本地提交' : '未推送'
  if (bot.gitFailure || (bot.operations?.commit && !bot.gitReceipt && !bot.gitPushReceipt)) return '未提交'
  if (unanswered.value) return '本轮已结束 · 有问题待补充'
  return undefined
})
const avatarActivity = computed<AvatarActivity | undefined>(() => {
  const { id, status } = current.value
  if (props.archived || !online.value || props.stopPending || checkingConnection.value) return
  if (status === 'completed' || status === 'succeeded') {
    // A terminal round can still have missing verification or a failed Git operation.
    if (completionIssue.value) {
      const { gitPushFailure, gitFailure } = current.value.bot
      return props.isLatestRound && (gitPushFailure || gitFailure) ? { id, phase: 'blocked' } : undefined
    }
    return { id, phase: 'completed' }
  }
  if (status === 'failed') return // The separate terminal ledger also handles failures without replies.
  if (stoppedRound(status) || status === 'recoveryRequired') {
    return props.needsReview && props.isLatestRound ? { id, phase: 'blocked' } : undefined
  }
  if (props.stalled || error.value) return
  if (status === 'waitingInput' || status === 'waitingApproval') {
    const checking = guiApproval.value?.status === 'checking' || approval.value?.status === 'checking'
    const approving = status === 'waitingApproval' || guiApproval.value?.status === 'pending' || approval.value?.status === 'pending'
    return { id, phase: checking ? 'checking' : approving ? 'approval' : 'waiting' }
  }
  if (status !== 'running' || !props.liveHintReady) return
  // The stream ends before the final snapshot confirms success or failure.
  if (checkingResult.value) return { id, phase: 'checking' }
  const latest = rows.value.at(-1)
  const thinking = latest?.kind === 'reasoning' && latest.status === 'inProgress'
  return { id, phase: thinking ? 'thinking' : 'running' }
})
watch([() => props.job.id, () => avatarActivity.value?.phase], ([id, phase], previous) => {
  if (previous[0] && previous[0] !== id) emit('activity', previous[0])
  // Do not populate the sidebar map with every completed history card.
  if (!previous[1] && (!phase || phase === 'completed' || phase === 'blocked')) return
  emit('activity', id, avatarActivity.value)
}, { immediate: true })
onScopeDispose(() => emit('activity', props.job.id))

const decisionComplete = computed(() =>
  trace.value?.questions.some(question => question.state === 'answered')
  || [approval.value, guiApproval.value].some(item => item?.status === 'approved' || item?.status === 'denied'))
const interrupted = computed(() => current.value.status === 'interrupted' || current.value.status === 'recoveryRequired')
// DSH read-only sessions receive a redacted excerpt, not the full message stream.
const readOnlyReply = computed(() => dshReadOnlyView.value && terminal.value && !final.value
  ? props.job.replyExcerpt?.trim() : undefined)
const outcome = computed(() => review.value?.note ? { label: '规则核对', tone: '' } : roundOutcome(current.value, evidence.value, completionIssue.value, !!final.value || !!readOnlyReply.value))
const files = computed(() => roundFiles(current.value, evidence.value))
const answer = computed(() => final.value ? humanMessage(final.value).text : '')
const documentPreview = computed(() => {
  const doc = markdownDocument(answer.value)
  if (!doc) return
  const written = changes.value.some(f => f.after?.trim() === doc.source)
  return { ...doc, written }
})
const timing = computed(() => {
  const snapshot = trace.value
  return snapshot?.job.id === props.job.id && snapshot.terminal === terminal.value ? snapshot.timing : undefined
})
const waitDuration = computed(() => {
  const ms = timing.value?.waitedMs
  if (!terminal.value || !ms || ms < 1000) return
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return [hours && hours + ' 小时', minutes && minutes + ' 分', seconds % 60 && seconds % 60 + ' 秒'].filter(Boolean).join(' ')
})
const finish = computed(() => {
  const iso = timing.value?.finishedAt
  if (!iso || !terminal.value) return
  const date = new Date(iso)
  if (!Number.isFinite(+date)) return
  return {
    iso,
    label: date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    title: '结束于 ' + date.toLocaleString('zh-CN', { hourCycle: 'h23' }),
  }
})
const timestamp = computed(() => {
  const date = new Date(current.value.createdAt)
  return Number.isNaN(+date) ? '' : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
})
const safeTrace = computed(() => trace.value ? { ...trace.value, contextInjection: undefined, steps: trace.value.steps.filter(step => step.kind !== 'reasoning') } : undefined)
async function copyAnswer(text: string) {
  if (!await writeClipboard(text)) { manualCopy.value = text; return }
  copiedReply.value = '已复制'
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copiedPrompt.value = false; copiedReply.value = '' }, 1800)
}
const status = computed(() => {
  if (current.value.status === 'waitingInput') {
    if (guiApproval.value?.status === 'pending' || guiApproval.value?.status === 'checking') {
      return guiApproval.value.kind === 'human_browser_handoff'
        ? (guiApproval.value.status === 'checking' ? '复检中 · 人工浏览器接管' : '待你答复 · 人工浏览器接管')
        : '待你答复 · 桌面控制确认'
    }
    return approval.value?.status === 'pending' ? '待你答复 · 写入确认' : '待你答复'
  }
  if (terminal.value && props.needsReview && stoppedRound(current.value.status))
    return current.value.status === 'interrupted' ? '已中断 · 结果待核对' : '已终止 · 结果待核对'
  if (terminal.value) return outcome.value.label
  return jobStatusLabels[current.value.status] ?? current.value.status
})
const stopping = computed(() => !terminal.value && (props.stopPending || current.value.status === 'stopping'))
const connectionUncertain = computed(() => !terminal.value && (checkingConnection.value || !online.value || props.stalled))
const runningStep = computed(() => {
  if (current.value.status !== 'running' || props.archived) return
  const tool = activeTool.value
  if (!tool) return trace.value?.plan.find(step => step.status === 'inProgress')?.title
  const action = toolOperationLabel(tool) || (tool.kind === 'command' ? '执行命令' : '执行工具')
  const path = trace.value && !trace.value.viewerAccess?.restricted && tool.displayPath?.split(/[/\\]/).at(-1)
  return path && path.length <= 55 ? action + ' · ' + path : action
})
const liveExecution = computed(() => props.liveHintReady && !props.archived && current.value.status === 'running'
  && connected.value && !connectionUncertain.value && !checkingResult.value && !error.value && !stopping.value
  && approval.value?.status !== 'pending' && guiApproval.value?.status !== 'pending'
  && !trace.value?.questions.some(question => question.state === 'open'))
// A tool can start before any assistant prose arrives. Reasoning alone is still the initial wait.
const thinking = computed(() => !trace.value?.plan.some(step => step.status !== 'pending')
  && !displayableRows.value.some(row => row.kind !== 'reasoning'))
watch([trace, liveUpdate], ([next, update], [previous]) => {
  if (!next || !previous || !update || props.archived) return
  const open = new Set(previous.questions.filter(question => question.state === 'open').map(question => question.id))
  const question = next.questions.find(item => item.state === 'open' && !open.has(item.id) && update.questions.has(item.eventId))
  if (question && !terminal.value) {
    const target = card.value?.querySelector(`[data-bot-question="${CSS.escape(question.id)}"]`)
    feedback.highlight(update.questions.get(question.eventId), target, statusTarget.value)
  } else if (terminalJob(next.job.status) && !terminalJob(previous.job.status)) {
    feedback.highlight(update.result, statusTarget.value)
  }
}, { flush: 'post' })
const incomplete = computed(() => trace.value?.plan.filter(step => step.status !== 'completed').map(step => step.title) ?? [])
const surfaceInput = computed<RoundSurfaceInput>(() => ({
  running: !terminal.value,
  plan: trace.value?.plan ?? [],
  questions: trace.value?.questions ?? [],
  result: terminal.value ? {
    label: status.value,
    final: undefined,
    fallback: review.value?.note || (!final.value && (page.value?.terminal || error.value) ? '本轮没有留下完整结论。' : ''),
    incomplete: incomplete.value,
  } : undefined,
}))
const surfaceKey = computed(() => roundSurfaceStructureKey(surfaceInput.value))
const surface = shallowRef<ReturnType<typeof roundSurface>>()
const invalidSurface = shallowRef(false)
const display = computed(() => {
  const activeSurface = !invalidSurface.value ? surface.value : undefined
  const resolvedPublished: Published[] = activeSurface && activeSurface.resolvedQuestions.size > 0
    ? published.value.map(item =>
      item.kind === 'question'
        ? { kind: 'question', question: activeSurface.resolvedQuestions.get(item.question.id) ?? item.question }
        : item)
    : published.value
  return {
    running: activeSurface ? activeSurface.running : surfaceInput.value.running,
    plan: activeSurface ? activeSurface.plan : surfaceInput.value.plan,
    published: resolvedPublished,
    result: activeSurface ? activeSurface.result : surfaceInput.value.result,
  }
})
const partitionedEntries = computed(() => {
  const parts = display.value.published.map(entry => entry.kind === 'question'
    ? { key: 'q:' + entry.question.id, order: entry.question.eventId, entry }
    : { key: 'm:' + entry.row.id, order: entry.row.id, entry })
  const receipts = (process.value?.confirmations ?? []).flatMap(request => {
    if (request.kind !== 'structuredInput' || trace.value?.viewerAccess?.restricted) return []
    const input = props.structuredInputs.find(c => c.jobId === props.job.id && c.id === request.requestId)
    if (!input || !['answered', 'expired', 'cancelled'].includes(input.status)) return []
    return [{ key: 'decision:' + input.id, order: request.eventId, entry: { kind: 'decision' as const, input } }]
  })
  return [...parts, ...receipts].sort((a, b) => a.order - b.order)
})
type Part = (typeof partitionedEntries.value)[number]
function partVersion(part: Part) {
  if (part.entry.kind === 'decision') return part.entry.input.updatedAt
  return part.entry.kind === 'message' ? toRaw(part.entry.row).updatedEventId : part.entry.question.state
}
function partHeight(part: Part, width: number) {
  if (part.entry.kind === 'decision') return 36
  if (part.entry.kind === 'question') return 120
  const { text, kind } = toRaw(part.entry.row)
  const prose = kind === 'message'
  const columns = Math.max(20, prose ? Math.min(46, width / 15) : width / 14)
  const lines = Math.max(text.split('\n').length, Math.ceil(text.length / columns))
  return 48 + (prose ? 27 : 24) * lines
}
function keepPart(part: Part) {
  if (part.entry.kind === 'decision') return false
  if (part.entry.kind === 'question') return part.entry.question.state === 'open' || part.entry.question.id === props.focusQuestion
  const row = part.entry.row
  return row.id === props.sourceMessage?.messageId || (!terminal.value && !row.status)
}
let jumpTarget = ''
let focusedQuestion: string | undefined
watch([() => props.focusQuestion, () => props.structuredInputs, display, card, approval, guiApproval], ([id]) => {
  if (!id) { focusedQuestion = undefined; return }
  if (focusedQuestion === id) return
  const target = card.value?.querySelector<HTMLElement>(`[data-bot-question="${CSS.escape(id)}"]`)
  if (!target) {
    if (props.structuredInputs.some(input => input.id === id)) {
      focusedQuestion = id
      emit('locateInput', id)
    }
    return
  }
  focusedQuestion = id
  target.scrollIntoView({ block: 'center' })
  target.focus({ preventScroll: true })
}, { flush: 'post' })

function updateSurface() {
  try {
    const next = roundSurface(props.job.bot.conversationId, props.job.id, surfaceInput.value, showTrace)
    surface.value?.dispose()
    surface.value = next
    invalidSurface.value = false
  } catch { invalidSurface.value = true }
}
watch(surfaceKey, updateSurface, { immediate: true })
onScopeDispose(() => { surface.value?.dispose(); historyRequest.abort(); clearTimeout(copyTimer) })

async function readOlder() {
  const before = rows.value[0]?.id
  if (!hasOlder.value || loadingOlder.value || before === undefined) return
  loadingOlder.value = true
  olderError.value = ''
  const { signal } = historyRequest
  try {
    const history = await liveStream.older(before, signal)
    if (signal.aborted) return
    const first = card.value?.querySelector<HTMLElement>('.bot-stream-message, .bot-stream-step')
    if (first) emit('pinHistory', first)
    liveStream.mergeSnapshot(history.items)
    olderAvailable.value = history.hasOlder
  } catch (cause) {
    if (!signal.aborted) olderError.value = errorMessage(cause)
  } finally {
    if (!signal.aborted) loadingOlder.value = false
  }
}

// Watch scalar values only. A shallow ref as a direct source would restart
// the stream whenever the parent replaces the same job with a fresh snapshot.
watch([() => props.job.id, () => retry.value], ([jobId], previous, cleanup) => {
  if (previous && previous[0] !== jobId) {
    liveStream.reset()
  }
  const controller = new AbortController()
  cleanup(() => controller.abort())
  // A read-only embedded session receives redacted matter rows. It cannot fetch
  // the private trace to fill a missing failure reason.
  if (!(dshReadOnlyView.value && props.job.bot.matterId)) liveStream.attach(jobId, controller.signal)
}, { immediate: true })

const deliveryLabels = { delivered: '已交付', partial: '部分完成', incomplete: '未完成', notRun: '尚未执行', unverified: '待核对' }
const remaining = computed(() => evidence.value?.delivery?.filter(row => row.state !== 'delivered').map(row => row.label)
  ?? props.job.bot.expectedDelivery ?? [])
function makeQuestionContinuation(question: BotQuestion) {
  return (answer: string) => props.prepareQuestionContinuation!(current.value, question, answer)
}
function humanMessage(row: JobActivity) {
  const cut = row.text.indexOf('\n```bot-delivery')
  if (cut < 0) return row
  return { ...row, text: row.text.slice(0, cut) }
}
watch([() => props.sourceMessage, () => Boolean(page.value || error.value)], async ([want, loaded], _, cleanup) => {
  sourcePreview.value = undefined
  sourceError.value = ''
  if (!want || !loaded) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  await nextTick()
  if (controller.signal.aborted) return
  let target = card.value?.querySelector<HTMLElement>('#bot-message-' + want.messageId) ?? null
  if (!target) {
    try {
      const result = await getBotMessages(props.job.bot.conversationId, props.job.id, want.messageId + 1, controller.signal)
      if (controller.signal.aborted) return
      sourcePreview.value = result.items.find(row => row.id === want.messageId)
      if (!sourcePreview.value) sourceError.value = '原消息已不可读取。'
    } catch (cause) {
      if (!controller.signal.aborted) sourceError.value = errorMessage(cause)
    }
    await nextTick()
    target = document.getElementById('bot-source-' + props.job.id)
  }
  if (controller.signal.aborted) return
  target?.scrollIntoView({ block: 'center' })
  if (target) emit('pinHistory', target)
  target?.focus({ preventScroll: true })
}, { flush: 'post', immediate: true })

const userImages = computed(() => props.job.bot.images ?? [])
const userImageLightboxItems = computed<LightboxImageItem[]>(() => {
  if (dshReadOnlyView.value) return []
  return userImages.value
    .filter(img => !img.purged && !img.sourceDeleted)
    .map((img) => {
      const url = userMediaAssetUrl(props.job.bot.conversationId, img.mediaId)
      return {
        id: `user:${props.job.id}:${img.mediaId}`,
        url,
        downloadUrl: url,
        sourceKind: 'user_upload',
        name: img.name,
        mimeType: img.mimeType,
        width: img.width,
        height: img.height,
        bytes: img.bytes,
      }
    })
})
function userLightboxIndex(mediaId: string): number {
  const idx = userImageLightboxItems.value.findIndex(item => item.id === `user:${props.job.id}:${mediaId}`)
  return idx >= 0 ? idx : 0
}

const cuaEvidenceScreenshots = computed(() => {
  const byToolCallId = new Map<string, ToolScreenshotItem[]>()
  const readonlyHiddenToolIds = new Set<string>()
  const all: LightboxImageItem[] = []
  const list = trace.value?.guiEvidence ?? []

  for (const ev of list) {
    const key = ev.toolCallId?.trim() || ''
    if (dshReadOnlyView.value || ev.mediaHiddenForReadonly) {
      if (key) readonlyHiddenToolIds.add(key)
      continue
    }
    const items: ToolScreenshotItem[] = []
    if (ev.mediaRefs?.length) {
      for (const ref of ev.mediaRefs) {
        if (!ref.file) continue
        if (ref.kind === 'download' && !ref.mimeType.startsWith('image/')) continue
        const url = guiMediaAssetUrl(props.job.bot.conversationId, props.job.id, ref.file)
        const sent = ref.visionSent === true
        const roleLabel = ref.kind === 'before' ? '操作前' : ref.kind === 'after' ? '操作后' : ref.kind === 'click' ? '点击落点' : ref.kind === 'download' ? '下载图片' : (sent ? '视觉截屏' : '本机回显')
        const lightboxItem: LightboxImageItem = {
          id: `cua:${ev.id}:${ref.mediaId}`,
          url,
          downloadUrl: url,
          sourceKind: ref.kind === 'download' ? 'isolated_download' : 'cua_screenshot',
          name: ref.file.split('/').at(-1) || ref.file,
          mimeType: ref.mimeType,
          stepTitle: `${ev.actionSummary || ev.toolName} · ${roleLabel}`,
          visionSent: sent,
        }
        all.push(lightboxItem)
        items.push({
          id: lightboxItem.id,
          url,
          downloadUrl: url,
          fileName: lightboxItem.name,
          alt: `${ev.actionSummary || ev.toolName} · ${roleLabel}`,
          badge: sent ? '已发模型' : '仅本机回显',
          badgeTone: sent ? 'info' : 'muted',
          lightboxItem,
        })
      }
    } else {
      const legacyFiles: Array<{ file?: string; label: string }> = [
        { file: ev.beforeImageFile, label: '操作前' },
        { file: ev.clickImageFile, label: '点击落点' },
        { file: ev.afterImageFile, label: '操作后' },
      ]
      for (const entry of legacyFiles) {
        if (!entry.file) continue
        const url = guiMediaAssetUrl(props.job.bot.conversationId, props.job.id, entry.file)
        const sent = ev.visionSent === true
        const lightboxItem: LightboxImageItem = {
          id: `cua:${ev.id}:${entry.file}`,
          url,
          downloadUrl: url,
          sourceKind: 'cua_screenshot',
          name: entry.file,
          stepTitle: `${ev.actionSummary || ev.toolName} · ${entry.label}`,
          visionSent: sent,
        }
        all.push(lightboxItem)
        items.push({
          id: lightboxItem.id,
          url,
          downloadUrl: url,
          fileName: entry.file,
          alt: `${ev.actionSummary || ev.toolName} · ${entry.label}`,
          badge: sent ? '已发模型' : '仅本机回显',
          badgeTone: sent ? 'info' : 'muted',
          lightboxItem,
        })
      }
    }
    if (key && items.length) {
      const existing = byToolCallId.get(key)
      if (existing) existing.push(...items)
      else byToolCallId.set(key, items)
    }
  }

  return { byToolCallId, readonlyHiddenToolIds, all }
})

const collapseToolScreenshotsByDefault = computed(() => cuaEvidenceScreenshots.value.all.length > 12)

function screenshotsForRow(row: JobActivity): ToolScreenshotItem[] | undefined {
  if (!row.itemId) return undefined
  return cuaEvidenceScreenshots.value.byToolCallId.get(row.itemId)
}

function isRowScreenshotsReadonly(row: JobActivity): boolean {
  if (!row.itemId) return false
  return cuaEvidenceScreenshots.value.readonlyHiddenToolIds.has(row.itemId)
}

let traceActionTriggered = false
function showTrace() {
  traceActionTriggered = true
  traceRequested.value = true
  traceOpen.value = true
}
// The acceptance view links to this exact round. Reuse its read-only
// trace presentation without dispatching any action to the Bot.
watch(() => props.inspectTrace, inspect => {
  if (inspect) showTrace()
}, { immediate: true })
let traceTrigger: HTMLElement | undefined
async function openTrace() {
  traceTrigger = document.activeElement instanceof HTMLElement && card.value?.contains(document.activeElement)
    ? document.activeElement : undefined
  if (invalidSurface.value || !surface.value) {
    showTrace()
    return
  }
  traceActionTriggered = false
  try {
    await surface.value.openTrace()
  } catch {
    // Fall back to opening the trace dialog directly if A2UI action dispatch fails.
  }
  if (!traceActionTriggered) showTrace()
}
const traceTarget = shallowRef<string>()
function jump(id: string) {
  jumpTarget = id
  traceTarget.value = 'q:' + id
  traceOpen.value = false
}
function restore(event: Event) {
  event.preventDefault()
  const id = jumpTarget
  jumpTarget = ''
  void nextTick(() => {
    const question = [...(card.value?.querySelectorAll<HTMLElement>('[data-bot-question]') ?? [])]
      .find(node => node.dataset.botQuestion === id)
    if (!question && id && props.structuredInputs.some(input => input.id === id)) {
      emit('locateInput', id)
      return
    }
    if (question) question.scrollIntoView({ block: 'nearest' })
    const trigger = traceTrigger?.isConnected ? traceTrigger : card.value?.querySelector<HTMLElement>('[data-bot-trace-open]')
    ;(question ?? trigger)?.focus({ preventScroll: true })
    traceTrigger = undefined
  })
}
const wakeupPromptOpen = shallowRef(false)
</script>

<template>
  <article :id="'bot-round-' + job.id" ref="card" class="bot-round" :data-preserve="traceOpen || reviewVisible || undefined" :aria-label="'任务 ' + job.id.slice(0, 8)" tabindex="-1">
    <div v-if="current.bot.delegationWakeup" class="mb-1.5 rounded-[10px] border border-border/80 bg-muted/35 px-2.5 py-1.5 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="inline-flex items-center gap-1.5 text-muted-foreground">
          <Workflow :size="12.5" class="text-[#3e6ae1] dark:text-primary shrink-0" aria-hidden="true" />
          <span class="font-medium text-foreground/85">{{ current.bot.delegationWakeup.summaryLabel || '委派结果自动汇总' }}</span>
          <span class="opacity-80">· 子任务收敛后自动触发</span>
        </span>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          :aria-expanded="wakeupPromptOpen"
          @click="wakeupPromptOpen = !wakeupPromptOpen"
        >
          <span>{{ wakeupPromptOpen ? '收起回执原文' : '查看回执原文' }}</span>
          <ChevronUp v-if="wakeupPromptOpen" :size="11.5" aria-hidden="true" />
          <ChevronDown v-else :size="11.5" aria-hidden="true" />
        </button>
      </div>
      <pre
        v-if="wakeupPromptOpen && job.bot.prompt"
        class="mt-2 max-h-56 overflow-auto rounded-md border border-border/70 bg-background/80 p-2.5 text-[11.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words font-sans"
      >{{ job.bot.prompt }}</pre>
    </div>
    <p v-else-if="job.bot.directRetryOf" class="my-2 text-xs text-muted-foreground">重新回答原问题</p>
    <details v-else-if="job.bot.continuation && !userImages.length && !job.bot.composerReferences?.length" class="my-2 text-xs text-muted-foreground">
      <summary class="cursor-pointer">续办原任务 · {{ job.bot.continuation.rootRoundId.slice(0, 8) }}</summary>
      <p class="mt-1 whitespace-pre-wrap break-words">{{ job.bot.prompt }}</p>
      <p v-for="text in job.bot.continuation.supplements" :key="text" class="mt-1 whitespace-pre-wrap break-words">{{ text }}</p>
    </details>
    <div v-else-if="!job.bot.consultation || job.bot.consultation.root === job.id" class="bot-user">
      <div class="min-w-0">
        <div
          v-if="userImages.length"
          class="bot-user-images"
          :data-count="Math.min(6, userImages.length)"
          aria-label="附带图片"
        >
          <AuthenticatedMediaImage
            v-for="img in userImages"
            :key="img.mediaId"
            :url="dshReadOnlyView ? '' : userMediaAssetUrl(job.bot.conversationId, img.mediaId)"
            :alt="img.name"
            :download-name="img.name"
            :purged="img.purged"
            :source-deleted="img.sourceDeleted"
            :redacted-for-readonly="dshReadOnlyView"
            :lightbox-sequence="userImageLightboxItems"
            :lightbox-index="userLightboxIndex(img.mediaId)"
          />
        </div>
        <template v-if="handoff">
          <p>{{ handoff }}</p>
          <details class="bot-handoff-original">
            <summary>查看交办原文</summary>
            <p>{{ job.bot.prompt }}</p>
          </details>
        </template>
        <p v-else-if="job.bot.prompt">{{ job.bot.prompt }}</p>
        <div v-if="job.bot.composerReferences?.length" class="flex flex-wrap gap-1.5 px-3 py-1 text-xs" aria-label="本轮引用">
          <span v-for="reference in job.bot.composerReferences" :key="reference.kind + ':' + reference.id"
            class="max-w-full rounded-md border px-1.5 py-0.5 break-all" :title="reference.source">
            {{ composerReferenceLabel(reference) }}
          </span>
        </div>
      </div>
      <div v-if="copyablePrompt || job.bot.reference || !archived" class="bot-user-actions">
        <Button v-if="copyablePrompt" type="button" variant="ghost" size="icon-sm"
          :aria-label="copiedPrompt ? '已复制' : '复制消息'" :title="copiedPrompt ? '已复制' : '复制消息'"
          @click="copyPrompt">
          <Check v-if="copiedPrompt" class="text-emerald-600" aria-hidden="true" />
          <Copy v-else aria-hidden="true" />
        </Button>
        <Button v-if="job.bot.reference" type="button" variant="ghost" size="icon-sm" aria-label="查看引用来源" title="查看引用来源"
          @click="emit('source', job.bot.reference)"><Link2 aria-hidden="true" /></Button>
        <Button v-if="!archived" type="button" variant="ghost" size="icon-sm" aria-label="引用消息" title="引用消息"
          @click="emit('quote', { kind: 'user', roundId: job.id })"><CornerUpLeft aria-hidden="true" /></Button>
      </div>
    </div>
    <section class="bot-round-assistant">
      <BotRoundHeading :identity="job.bot.assistantId" :name="job.bot.assistantName" :avatar="avatar"
        :running="current.status === 'running' && !connectionUncertain && !checkingResult && !current.bot.verificationSource">
        <span ref="round-status" :class="terminal ? ['outcome', outcome.tone] : 'muted'" role="status" tabindex="-1" data-bot-round-result>
          <template v-if="checkingResult && !terminal">本轮已结束，正在核对结果</template>
          <template v-else-if="stopping">正在停止</template>
          <template v-else-if="!terminal && current.bot.verificationSource">正在核验页面</template>
          <BotRunStatus v-else-if="liveExecution" :thinking="thinking" :step="runningStep" />
          <template v-else>
            <template v-if="connectionUncertain">实时连接待核对 · 最近已知：</template>
            <component v-if="terminal" :is="review?.note ? Workflow : outcome.tone === 'warn' ? LockKeyhole : CircleCheck" aria-hidden="true" />
            {{ status }}
          </template>
        </span>
        <BotRoundDuration v-if="timing && timing.activeMs != null" :timing="timing" :check="!!review?.note"
          :terminal="terminal" :paused="connectionUncertain || checkingResult || current.status === 'waitingInput' || current.status === 'waitingApproval'" />
        <span v-if="runningStep && !stopping && !checkingResult && !current.bot.verificationSource"
          class="muted truncate" :title="runningStep">{{ runningStep }}</span>
        <template #actions>
          <Button v-if="display.running && (!display.plan.length || current.status === 'waitingInput')"
            type="button" variant="ghost" class="bot-live-trace" data-bot-trace-open aria-haspopup="dialog" aria-label="查看追踪" title="查看追踪" @click="openTrace">
            <Workflow aria-hidden="true" /><span>查看追踪</span>
          </Button>
        </template>
      </BotRoundHeading>
      <ol v-if="job.supplements?.length && !trace?.viewerAccess?.restricted" aria-label="本轮补充" class="grid gap-2" aria-live="polite">
        <li v-for="item in job.supplements" :key="item.requestId" class="rounded-lg border bg-muted/30 px-3 py-2">
          <div class="mb-1 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>追加给 {{ job.bot.assistantName }} · {{ new Date(item.createdAt).toLocaleTimeString() }}</span>
            <span>{{ supplementLabels[item.status] }}{{ item.status === 'accepted' && !terminal && job.bot.runtime.host === 'pi' ? '，等待读取' : '' }}</span>
          </div>
          <p class="whitespace-pre-wrap break-words select-text">{{ item.text }}</p>
        </li>
      </ol>
      <div v-if="browserProgress?.items.length && !trace?.viewerAccess?.restricted"
        role="status" class="my-1 grid gap-1 text-xs text-muted-foreground">
        <div v-if="!terminal && browserProgress.state === 'busy'" class="flex flex-wrap items-center gap-2">
          <span>浏览器由其他会话使用，正在继续其余工作。</span>
          <RouterLink v-if="browserProgress.holderConversationId && !dshWorkbenchView"
            :to="{ name: 'workbench-bots', query: { conversation: browserProgress.holderConversationId } }"
            class="underline underline-offset-2">查看占用会话</RouterLink>
        </div>
        <div v-else-if="!terminal && browserProgress.state === 'retrying'">浏览器已释放，正在重新准备。</div>
        <span v-else-if="!terminal && browserProgress.state === 'unavailable'">浏览器暂不可用，可先继续其他工作。</span>
        <template v-else-if="terminal">
          <div v-for="item in browserProgress.items" :key="item.id" class="flex flex-wrap items-center gap-2">
            <span class="break-all">{{ verificationLabels[item.status] }} · {{ item.target }}</span>
            <span v-if="item.status !== 'running'" class="muted">{{ item.reason }}</span>
            <Button v-if="!archived && !dshWorkbenchView && !current.bot.matterId && !current.bot.delegation &&
              current.status !== 'canceled' && current.bot.checkout && item.kind !== 'manual' &&
              (item.status === 'pending' || item.status === 'failed')"
              variant="outline" size="sm" :disabled="!!verificationBusy || stalled" @click="verifyPage(item.id)">
              {{ verificationBusy === item.id ? '正在核对…' : '补充验证' }}
            </Button>
            <Button v-if="item.status === 'passed' && !item.verificationRoundId" variant="ghost" size="sm" @click="openTrace">查看验证结果</Button>
            <Button v-if="item.verificationRoundId" variant="ghost" size="sm"
              @click="emit('source', { kind: 'conclusion', roundId: item.verificationRoundId })">查看补验记录</Button>
          </div>
        </template>
        <span v-if="verificationError" role="alert">{{ verificationError }}</span>
      </div>
      <div v-if="error" class="bot-notice bot-round-read-error"
        :class="{ 'bot-round-read-note': current.status === 'completed' && final }">
        <span role="status">{{ error }}</span>
        <Button type="button" size="sm" variant="ghost" @click="retry++">补读原轮</Button>
      </div>
      <div v-if="cardReadError" class="bot-notice bot-round-read-error">
        <span role="status">答复卡片读取失败，{{ cardReadError }}</span>
        <Button type="button" size="sm" variant="ghost" @click="retryCards++">重试读取卡片</Button>
      </div>
      <div v-if="sourcePreview || sourceError" :id="'bot-source-' + job.id" tabindex="-1" class="bot-preference-card">
        <strong>引用来源</strong>
        <ConversationMessage
          v-if="sourcePreview"
          :row="humanMessage(sourcePreview)"
          :job-id="job.id"
          :conversation-id="job.bot.conversationId"
          :read-only-dsh="dshReadOnlyView"
          :assistant-label="job.bot.assistantName"
        />
        <p v-else role="status">{{ sourceError }}</p>
      </div>
      <p v-if="current.bot.effectiveSettings?.guiControl?.notice" role="status" class="muted text-xs">
        {{ current.bot.effectiveSettings.guiControl.notice }}
      </p>
      <div v-if="display.plan.length" class="bot-round-plan">
        <PiPlan :steps="display.plan" :terminal="terminal" :waiting="current.status === 'waitingInput'" />
        <Button v-if="display.running && current.status !== 'waitingInput'" type="button" size="sm" variant="ghost" data-bot-trace-open aria-haspopup="dialog" @click="openTrace"><Workflow />{{ channelAction === '查看进度' ? '查看进度' : '查看追踪' }}</Button>
      </div>
      <BotGitResult :bot="current.bot" />
      <section v-if="approval" class="bot-preference-card approval-card" data-art="files" :aria-label="approval.pushTarget ? '确认推送' : approval.action === 'commit' ? '确认本地提交' : '写入确认'"
        :data-bot-question="approval.id" tabindex="-1">
        <div class="approval-heading">
          <h4>{{ approval.pushTarget ? '确认推送' : approval.action === 'commit' ? '确认本地提交' : '写入确认' }}</h4>
          <span class="approval-phase">{{ terminal ? '历史记录' : approval.status === 'pending' && !approvalBusy ? '等待确认' : '' }}</span>
        </div>
        <p class="approval-path">{{ current.bot.assistantName }} · {{ approval.project }} · {{ approval.branch ?? '分离 HEAD' }}</p>
        <dl class="bot-scope-facts">
          <dt>检出</dt><dd>{{ approval.checkoutPath }} · <code>{{ approval.head }}</code></dd>
          <dt>当前已知改动</dt><dd>{{ approval.pushTarget ? '推送' : approval.action === 'commit' ? '提交' : approval.action === 'write' ? '写入' : '编辑' }} <code>{{ approval.path }}</code></dd>
          <template v-if="approval.commitMessage"><dt>{{ approval.pushTarget ? '远端目标' : '提交说明' }}</dt><dd>{{ approval.commitMessage }}</dd></template>
          <dt>{{ approval.scoped ? '本次范围' : '本轮可写目录' }}</dt>
          <dd class="scope-dirs">
            <code v-for="path in approval.directories" :key="path">{{ path === '.' ? '.（有效工作区内允许的文件）' : path }}</code>
            <Button v-if="approval.directories.length" type="button" size="icon-sm" variant="ghost" title="复制可写目录" aria-label="复制可写目录"
              @click="copyDirectories" @blur="copyStatus = ''"><Check v-if="copyStatus === '已复制'" /><Copy v-else /></Button>
            <span v-if="copyStatus" role="status">{{ copyStatus }}</span>
          </dd>
        </dl>
        <details v-if="(approval.skillRevision || approval.scoped) && approval.status === 'pending'" open class="min-w-0 text-xs">
          <summary v-if="approval.scoped">{{ approval.mixed?.length ? '以下文件包含任务开始前的改动，确认后将整份提交 · ' + approval.mixed.join('、') : '核对本次差异' }}</summary>
          <summary v-else>第 {{ approval.skillRevision }} 版 · 仅本文件，其他文件保持不变</summary>
          <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2">{{ dshWorkbenchView ? '请在桌面或 Web 原话题核对。' : patch ? patch.text || '未读到当前差异。' : '正在核对变更，请稍候' }}</pre>
          <Button v-if="patch && !patch.text" size="sm" variant="outline" @click="reloadPatch++">重新核对</Button>
        </details>
        <BotDecisionReceipt :approval="approval" :decision="writeDecision" :terminal="terminal" :label="approvalLabel" />
        <p v-if="approval.status === 'pending' && !terminal && dshReadOnlyView" class="muted" role="status">当前为只读视图，无法批准写入。</p>
        <div v-if="approval.status === 'pending' && !terminal && !archived && !dshReadOnlyView && !approvalBusy" class="decision-row">
          <span class="decision-hint">{{ approval.pushTarget ? '仅推送至已列出的话题分支。' : approval.action === 'commit' ? '仅本地提交，不会推送。拒绝后保留文件。' : approval.scoped ? '仅授权本次文件修改。' : approval.skillRevision ? '拒绝后停止应用，已写入的文件保留。' : '拒绝后继续只读分析。批准仅对本轮目录生效。' }}</span>
          <Button type="button" size="sm" variant="outline" :disabled="blocked()" @click="decideWrite('deny')">{{ approval.pushTarget ? '暂不推送' : approval.action === 'commit' ? '暂不提交' : '拒绝写入' }}</Button>
          <Button type="button" size="sm" :disabled="blocked() || ((!!approval.skillRevision || approval.scoped) && (patch?.id !== approval.id || !patch?.text))" @click="decideWrite('allow')">{{ approval.pushTarget ? '确认推送' : approval.action === 'commit' ? '确认本地提交' : approval.skillRevision || approval.scoped ? '允许本次写入' : '允许本轮写入' }}</Button>
        </div>
      </section>
      <BotGuiHandoffCard
        v-if="guiApproval && guiApproval.kind === 'human_browser_handoff'"
        :conversation-id="job.bot.conversationId"
        :job-id="job.id"
        :approval="guiApproval"
        :terminal="terminal"
        :archived="archived"
        :stalled="stalled"
        :busy="guiApprovalBusy || !online"
        :stop-pending="stopPending"
        :error-text="guiDecision.failure.value || guiDecision.conflict.value"
        @decide="decideGuiApproval"
        @open-embedded-browser="emit('openEmbeddedBrowser')"
      />
      <section v-else-if="guiApproval" class="bot-preference-card approval-card" :data-art="guiApproval.kind === 'single_foreground' ? 'window' : undefined" aria-label="桌面控制单次审批" :data-bot-question="guiApproval.id" tabindex="-1">
        <div class="approval-heading">
          <h4>
            {{ guiApproval.kind === 'cross_boundary_upload' ? '跨边界本地文件上传确认' : '单次切前台执行审批' }}
          </h4>
          <span v-if="!terminal && !guiApprovalBusy && guiApproval.status === 'pending'" class="approval-phase">{{ guiApprovalLabel }}</span>
        </div>
        <p class="text-sm">{{ guiApproval.summary }}</p>
        <dl class="bot-scope-facts text-xs">
          <dt>接手助手</dt><dd>{{ guiApproval.assistantName || current.bot.assistantName }}</dd>
          <template v-if="guiApproval.kind === 'single_foreground'">
            <dt>目标应用</dt><dd>{{ guiApproval.targetAppName || guiApproval.targetAppId || '白名单原生应用' }}</dd>
            <dt v-if="guiApproval.targetWindowTitle || guiApproval.targetWindowId">精确窗口</dt>
            <dd v-if="guiApproval.targetWindowTitle || guiApproval.targetWindowId">{{ guiApproval.targetWindowTitle || guiApproval.targetWindowId }}</dd>
            <dt>单步动作</dt><dd>{{ guiApproval.toolName === 'focus_window' ? '将该窗口置前一次' : guiApproval.toolName }}</dd>
          </template>
          <template v-else>
            <dt v-if="guiApproval.targetUrl">目标站点</dt>
            <dd v-if="guiApproval.targetUrl"><code>{{ guiApproval.targetUrl }}</code></dd>
            <dt>待上传文件</dt>
            <dd>
              <ul v-if="guiApproval.files?.length" class="list-disc ps-4 space-y-0.5">
                <li v-for="file in guiApproval.files" :key="file.path">
                  <code>{{ file.fileName }}</code>（{{ file.bytes }} B）
                </li>
              </ul>
            </dd>
          </template>
        </dl>
        <p v-if="guiApproval.kind === 'single_foreground' && guiApproval.status === 'pending' && !terminal" class="text-xs text-muted-foreground">
          批准仅对本次动作生效。等待期间，本轮仍保留桌面控制权。
        </p>
        <BotDecisionReceipt :approval="guiApproval" :decision="guiDecision" :terminal="terminal" :label="guiApprovalLabel" />
        <p v-if="guiApproval.status === 'pending' && dshWorkbenchView" class="text-xs text-muted-foreground" role="status">
          此单次审批仅支持本机桌面（owner）或本机浏览器（local）答复，DSH 入口不可代批。
        </p>
        <div v-else-if="guiApproval.status === 'pending' && !terminal && !archived && !guiApprovalBusy" class="decision-row">
          <Button type="button" size="sm" variant="outline" :disabled="blocked() || stalled" @click="decideGuiApproval('deny')">
            {{ guiApproval.kind === 'cross_boundary_upload' ? '拒绝上传' : '拒绝（保持后台）' }}
          </Button>
          <Button type="button" size="sm" :disabled="blocked() || stalled" @click="decideGuiApproval('allow')">
            {{ guiApproval.kind === 'cross_boundary_upload' ? '批准单次上传' : '批准单次切前台' }}
          </Button>
        </div>
      </section>
      <Button v-if="guiApproval?.kind === 'human_browser_handoff' && guiDecision.uncertain.value" variant="outline"
        :disabled="guiDecision.verifying.value" @click="guiDecision.check">重新核对接管结果</Button>
      <div v-if="readOnlyReply" class="my-2 min-w-0">
        <p class="text-xs text-muted-foreground">答复摘要</p>
        <p class="whitespace-pre-wrap break-words">{{ readOnlyReply }}</p>
      </div>
      <LoadingSkeleton v-if="!dshReadOnlyView && !page && !error && terminal" class="bot-round-loading" variant="text" :rows="2" label="正在读取本轮话题" />
      <div v-if="hasOlder" class="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" :aria-disabled="loadingOlder" @click="readOlder">
          <LoadingIndicator :active="loadingOlder" />
          {{ loadingOlder ? '正在读取早期消息' : '查看本轮早期消息' }}
        </Button>
        <span v-if="olderError" class="muted text-xs" role="status">{{ olderError }}</span>
      </div>
      <ConversationProcessGroup v-if="process?.operations || process?.confirmations.length || (processIncomplete && processRows.length)"
        manual-only :job-id="job.id" :rows="processRows" :terminal="terminal" :process="process"
        :has-older="hasOlder" :incomplete="processIncomplete"
        :screenshots-for-row="screenshotsForRow" :all-round-screenshots="cuaEvidenceScreenshots.all"
        :screenshots-collapsed-by-default="collapseToolScreenshotsByDefault" :is-row-screenshots-readonly="isRowScreenshotsReadonly">
        <template #actions>
          <button type="button" data-bot-trace-open aria-haspopup="dialog" @click="openTrace">查看追踪</button>
        </template>
        <template #decisions>
          <div v-if="waitDuration" class="text-xs text-muted-foreground">
            等待答复或授权 {{ waitDuration }}，已从工作时长扣除
          </div>
          <div v-for="request in process?.confirmations" :key="request.requestId" class="text-xs text-muted-foreground">
            {{ decisionLabels[request.kind] }} · {{ decisionStatus(request) }}
          </div>
        </template>
      </ConversationProcessGroup>
      <BotWindow v-if="partitionedEntries.length" v-slot="{ item: part, eager }" :items="partitionedEntries"
        :scope="job.bot.conversationId + '/' + job.id" :gap="4" :identity="part => part.key"
        :version="partVersion" :estimate="partHeight" :keep="keepPart" :target="traceTarget">
        <button v-if="part.entry.kind === 'decision'" type="button" class="bot-decision-link"
          @click="emit('locateInput', part.entry.input.id)">
          <span>{{ cardLabels[part.entry.input.status] }}</span>
          <span class="truncate">{{ part.entry.input.title }}</span>
          <strong v-if="part.entry.input.status === 'answered' && part.entry.input.readableSummary" class="truncate">
            {{ part.entry.input.readableSummary }}
          </strong>
          <CornerDownRight aria-hidden="true" :size="13" /><span class="sr-only">查看原问题</span>
        </button>
        <div v-else-if="part.entry.kind === 'message'" :id="'bot-message-' + part.entry.row.id" tabindex="-1"
          :class="part.entry.row.kind === 'message' ? 'bot-stream-message' : 'bot-stream-step'"
          :data-long-answer="(terminal && part.entry.row.kind === 'message' && part.entry.row.text.length >= 420) || undefined"
          :data-streaming="(part.entry.row.kind === 'message' && !terminal && !part.entry.row.status) || undefined">
          <GrokProgress v-if="part.entry.row.kind === 'progress'" :row="part.entry.row" :terminal="terminal" />
          <p v-else-if="part.entry.row.kind === 'error'" class="bot-notice" role="status">{{ part.entry.row.text }}</p>
          <template v-else>
            <BotReply v-slot="{ row }" :eager="eager" :row="part.entry.row" :historical="terminal || Boolean(part.entry.row.status)"
              :is-following="isFollowing" :show-source="sourceMessage?.messageId === part.entry.row.id"
              :completed="['completed', 'succeeded'].includes(current.status) && part.entry.row.id === final?.id && !documentPreview">
              <ConversationMessage
                v-if="row.id !== final?.id || !documentPreview || documentPreview.rest"
                :row="row.id === final?.id && documentPreview ? { ...row, text: documentPreview.rest } : row"
                bot-history
                :job-id="job.id"
                :conversation-id="job.bot.conversationId"
                :read-only-dsh="dshReadOnlyView"
                :assistant-label="job.bot.assistantName"
                :streaming="!terminal && !part.entry.row.status"
                :assistant-ui="true"
                :append-assistant-ui="isLatestRound && canFillAssistantUi ? appendAssistantUi : undefined"
                :round-prompt="job.bot.prompt"
                :allow-canvas="true"
                :round-canvases="roundCanvases"
                :latest-version-by-logical="latestVersionByLogical"
              />
              <BotDocument v-if="row.id === final?.id && documentPreview && !documentPreview.written" :title="documentPreview.title"
                :source="documentPreview.source" :description="[documentPreview.version, '草稿预览'].filter(Boolean).join(' · ')" @copy="copyAnswer" />
            </BotReply>
            <div v-if="!archived && (terminal || part.entry.row.status) && part.entry.row.id !== final?.id" class="mt-1">
              <Button type="button" variant="ghost" size="sm"
                @click="emit('quote', { kind: 'message', roundId: job.id, messageId: part.entry.row.id })">引用消息</Button>
            </div>
          </template>
        </div>
        <BotQuestionCard v-else-if="part.entry.kind === 'question'" :conversation-id="job.bot.conversationId" :job-id="job.id" :question="part.entry.question"
          :controls="invalidSurface || part.entry.question.state !== 'open' ? undefined : surface?.questions.get(part.entry.question.id)"
          :disabled="archived || dshReadOnlyView || stopPending || current.status === 'stopping' || (terminal && (!interrupted || part.entry.question.state !== 'closed'))"
          :channel-continuation="!!channelAction" :prepare-continuation="!archived && !dshReadOnlyView && interrupted && part.entry.question.state === 'closed' && prepareQuestionContinuation
            ? makeQuestionContinuation(part.entry.question) : undefined"
          @accepted="retry++" />
      </BotWindow>
      <BotBrowserScenarios v-if="!dshReadOnlyView && !trace?.viewerAccess?.restricted && trace?.guiEvidence?.length"
        :evidence="trace.guiEvidence" :screenshots="cuaEvidenceScreenshots.byToolCallId" />
      <template v-if="!trace?.viewerAccess?.restricted">
        <template v-for="(part, index) in trace?.contextInjection?.excerpts" :key="index">
          <BotInventoryEvidence v-if="part.inventory?.rows.length || part.inventory?.truncated"
            :data="part.inventory" :project="part.project" :shown="part.end" inline />
        </template>
      </template>
      <div v-if="showNext && decisionComplete" class="bot-round-actions">
        <Button type="button" variant="ghost" size="sm" class="next-task" aria-keyshortcuts="Alt+J"
          :title="(nextTitle ? '下一条待办 · ' + nextTitle : '返回总览') + '（Option / Alt + J）'" @click="emit('next')">
          <span>{{ nextTitle ? '下一条待办' : '返回总览' }}</span>
          <span v-if="nextTitle" class="truncate">{{ nextTitle }}</span><CornerDownRight />
        </Button>
      </div>
      <BotTurnChanges v-if="!dshWorkbenchView && (changes.length || (needsFiles && evidence?.visibleOnly) || reviewVisible)"
        :files="changes" :latest="!!isLatestRound" :running="!terminal" :visible-only="evidence?.visibleOnly"
        :prompt="evidence?.sourcePrompt || '本轮请求'" :time="timestamp" :refresh="refresh" :pause="pause"
        @review="reviewVisible = $event" />
      <p v-if="evidenceError && needsFiles && !current.bot.expectedDelivery?.length" class="bot-notice" role="status">
        读取本轮文件失败 · {{ evidenceError }} <Button variant="ghost" size="sm" @click="evidenceRetry++">重新读取</Button>
      </p>
      <p v-else-if="evidence && files.written.length && !changes.length && !evidence.visibleOnly && !dshWorkbenchView" class="muted">
        原轮文件快照不完整，无法还原差异。
      </p>
      <div v-if="display.result" ref="conclusion" :id="'bot-conclusion-' + job.id" tabindex="-1" class="bot-round-footer">
        <p v-if="display.result.fallback" class="muted">{{ display.result.fallback }}</p>
        <p v-if="evidence && (files.restored?.length || files.pending.length || files.failed.length || files.identical.length || files.uncertain.length)" class="bot-file-summary wrap-anywhere">
          <span v-if="files.restored?.length">已恢复原状 · {{ files.restored.join('、') }}　</span>
          <span v-if="files.identical.length">内容一致 · {{ files.identical.join('、') }}　</span>
          <span v-if="files.pending.length">尚未写入 · {{ files.pending.join('、') }}　</span>
          <span v-if="files.failed.length">写入失败 · {{ files.failed.join('、') }}　</span>
          <span v-if="files.uncertain.length">待核对 · {{ files.uncertain.join('、') }}</span>
        </p>
        <p v-if="files.written.length && readbackIssue" class="muted">{{ readbackIssue }}</p>
        <p v-if="resultError" ref="failureDetail" class="bot-notice" role="status">{{ visibleError }}</p>
        <p v-if="observationSummary" class="muted" role="status">{{ observationSummary }}</p>
        <ol v-if="guidance.length" aria-label="轮中引导回执" class="grid gap-2">
          <li v-for="(item, index) in guidance" :key="item.id">
            <p class="muted">追加 {{ index + 1 }} · {{ item.label }}</p>
            <p v-if="item.text" class="whitespace-pre-wrap break-words select-text">{{ item.text }}</p>
          </li>
        </ol>
        <p v-if="display.result.incomplete.length" class="muted">未完成 · {{ display.result.incomplete.join('、') }}</p>
        <section v-if="job.bot.expectedDelivery?.length" aria-label="交付核对" class="bot-preference-card">
          <h4 class="text-sm font-semibold">交付核对</h4>
          <p v-if="evidenceError" role="status">{{ evidenceError }} <Button type="button" variant="ghost" size="sm" @click="evidenceRetry++">重新核对</Button></p>
          <p v-else-if="!evidence" class="muted">正在核对交付依据…</p>
          <ul v-else class="grid gap-2">
            <li v-for="item in evidence.delivery" :key="item.label">
              <strong>{{ deliveryLabels[item.state] }} · {{ item.label }}</strong><p class="muted">{{ item.detail }}</p>
            </li>
          </ul>
        </section>

        <div class="bot-round-actions">
          <Button v-if="needsReview" type="button" size="sm" variant="outline" class="bot-round-action-btn" @click="emit('reviewed')">
            <Check :size="13" aria-hidden="true" /><span>标记已核对</span>
          </Button>
          <Button v-if="prepareAction && !archived && fileActionsAllowed" type="button" size="sm" class="bot-round-action-btn advance"
            @click="emit('prepare')"><SquarePen />{{ prepareAction }}</Button>
          <Button v-if="files.uncertain.length" type="button" size="sm" variant="outline" class="bot-round-action-btn"
            data-bot-trace-open aria-haspopup="dialog" @click="openTrace">核对原操作</Button>
          <template v-if="!archived">
            <Button v-if="final" type="button" size="sm" variant="ghost" class="bot-round-action-btn" @click="emit('quote', { kind: 'conclusion', roundId: job.id })">
              <Quote :size="13" aria-hidden="true" /><span>引用结论</span>
            </Button>
            <Button v-if="canBranch && terminal" type="button" size="sm" variant="ghost" class="bot-round-action-btn"
              :disabled="branchBusy" title="复制截至本轮的上下文并分支到独立新话题" @click="emit('branch', job.id)">
              <GitBranchPlus :size="13" aria-hidden="true" /><span>{{ branchBusy ? '分支中…' : '分支到新话题' }}</span>
            </Button>
            <span v-if="unsupportedContinuation && (channelAction === '继续处理' || channelAction === '重试未完成部分')" class="text-xs text-muted-foreground">请更新工作台服务后续办</span>
            <Button v-if="channelAction && !prepareAction && fileActionsAllowed && !files.uncertain.length && (!files.written.length || channelAction === '核对回执') && channelAction !== '查看结果' && !hasInlineRequest" type="button" size="sm" variant="outline" class="bot-round-action-btn bot-round-action-primary"
              :disabled="channelActionDisabled && channelAction !== '查看进度'" @click="channelAction === '查看进度' ? openTrace() : emit('continue', current, remaining, false)">
              <CornerDownRight :size="13" aria-hidden="true" /><span>{{ channelAction }}</span>
            </Button>
            <Button v-else-if="!channelAction && !prepareAction && !files.uncertain.length && !files.written.length && fileActionsAllowed && !['completed','succeeded','failed'].includes(current.status) && !current.bot.verificationSource && !job.bot.consultation" type="button" size="sm" variant="outline" class="bot-round-action-btn bot-round-action-primary" @click="emit('continue', job, remaining, false)">
              <CornerDownRight :size="13" aria-hidden="true" /><span>继续处理</span>
            </Button>
            <Button v-if="!channelActionDisabled && channelAction === '重试未完成部分' && !hasInlineRequest && canChangeRetryModel && current.status === 'failed' && !files.written.length && !files.uncertain.length && fileActionsAllowed" type="button" size="sm" variant="ghost"
              class="bot-round-action-btn" aria-haspopup="dialog" @click="emit('continue', job, remaining, false, true)">
              <span>更换模型继续</span>
            </Button>
            <Button v-if="!channelAction && !prepareAction && !files.uncertain.length && !files.written.length && fileActionsAllowed && current.status === 'failed' && !current.bot.verificationSource && !job.bot.consultation" type="button" size="sm" variant="ghost" class="bot-round-action-btn"
              @click="emit('continue', job, job.bot.expectedDelivery ?? [], true)">
              <RotateCcw :size="13" aria-hidden="true" /><span>再次尝试</span>
            </Button>
          </template>
          <Button v-if="answer" type="button" size="sm" variant="ghost" class="bot-round-action-btn"
            aria-label="复制答复" title="复制答复" @click="copyAnswer(answer)">
            <Check v-if="copiedReply" /><Copy v-else /><span role="status" class="sr-only">{{ copiedReply }}</span>
          </Button>
          <DropdownMenu v-if="allowRemoval && terminal && !archived && !needsReview">
            <DropdownMenuTrigger as-child>
              <Button type="button" variant="ghost" size="icon-sm" class="bot-round-action-btn" title="更多对话操作" aria-label="更多对话操作">
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" @select="emit('removeRound', job.id)">
                <Trash2 />移除本轮对话
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <time v-if="finish" class="bot-round-finished" :datetime="finish.iso" :title="finish.title"
            :aria-label="finish.title">{{ finish.label }}</time>
        </div>
      </div>
    </section>
    <Dialog :open="!!manualCopy" @update:open="open => { if (!open) manualCopy = '' }">
      <DialogContent>
        <DialogTitle>手动复制</DialogTitle>
        <DialogDescription>剪贴板不可用，请选中下方内容复制。</DialogDescription>
        <textarea readonly class="min-h-48 w-full select-text" aria-label="可复制内容" :value="manualCopy" @focus="($event.target as HTMLTextAreaElement).select()" />
      </DialogContent>
    </Dialog>
    <BotTraceDialog v-if="traceRequested" v-model="traceOpen" :trace="safeTrace" :assistant="job.bot.assistantName"
      :conversation-id="job.bot.conversationId" :job-id="job.id" :error="error"
      :can-fill-draft="Boolean(isLatestRound && canFillAssistantUi && appendAssistantUi)"
      :can-send-fix-turn="Boolean(canFillAssistantUi && sendTraceFixTurn)"
      :fill-draft-action="isLatestRound && appendAssistantUi ? appendAssistantUi : undefined"
      :send-fix-turn-action="sendTraceFixTurn"
      @fill-draft="text => { void appendAssistantUi?.(text) }"
      @send-fix-turn="text => { void sendTraceFixTurn?.(text) }"
      @question="jump" @retry="retry++" @closed="restore" />
  </article>
</template>
