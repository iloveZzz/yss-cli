<script setup lang="ts">
import { computed, inject, reactive, ref, shallowRef, watch, nextTick, onMounted } from 'vue'
import { Bell, CircleDot, RotateCcw, Settings2, UserRoundCheck, Ellipsis, Bot, ChevronRight, Layers, ListChecks, BookOpen, ArrowRight, Plus, FileText, GitBranch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import DrawerTitle from './DrawerTitle.vue'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useDispatchPreview } from '../hooks/useDispatchPreview'
import BoardIntake from './BoardIntake.vue'
import type { ProgressDraft } from '../hooks/boardReturn'
import type { IntakeSession } from '../hooks/useIntake'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import SignoffScope from './SignoffScope.vue'
import { scopeIssue } from '../schemas/signoff'
import { isPrivatePlan, awaitingBotStart, boardPrompt, workStatus, attemptFinished, attemptHalted, branchKey, reviewConflict, type Signoff, supersedes, type BoardSnapshot, type Work, type BoardAction, type Attempt, type Decision } from '@/services/acceptance-board'
import { historicalClauses } from '@yss/protocol/clause-history'
import { readSpec, type Reader } from '@/services/spec-reader'
import { BoardReply, BoardStatus, actionable, workNext, useDecisionTime, canManage, hasPendingRequest, decisionKey, draftKey, localTime, receipt } from '@/features/acceptance-board'
import BoardMember from './BoardMember.vue'
import ProjectEvidence from './ProjectEvidence.vue'
import WorkEvidencePreview from './WorkEvidencePreview.vue'
import TaskStageEditor from './TaskStageEditor.vue'
import ExecutionProcess from './ExecutionProcess.vue'
import { canTraceCollaboration, hasWorkRecords, taskExecution } from '../hooks/taskExecution'
import RecheckPanel from './RecheckPanel.vue'
import { canDelegate, finishForReview, readyToReview, recheckScope } from '../schemas/recheck'
import { readyPreview } from '../schemas/evidence-preview'
import { canFillGap, observationSummary, precheckNotes, progressLabel } from '../schemas/acceptance'
import { currentReceipt, takeover, type ProgressIntent } from '../schemas/delivery'
import type { ProgressView, ProgressRun, ProjectReview, ReviewChoice } from '@yss/protocol/board-progress'
import '@/components/workflow/clause-actions.css'
import TaskClauseLink from '@/components/workflow/TaskClauseLink.vue'
import TaskProcessEntry from '@/components/workflow/TaskProcessEntry.vue'
import { person, executor, fromEvidence } from '../schemas/board'
import { localProofSource, previewableSelf, resumeBeforeFinish } from '@yss/protocol/acceptance-board'
const props = defineProps<{
  contextShown?: boolean
  reviewLoading?: boolean
  previewPage?: Pick<ProgressView, 'inspection' | 'rechecks' | 'receiver'> & { reading: boolean; unavailable: boolean }
  selected:string[]; runs?: ProgressRun[]; reviews?: ProjectReview[]; canAdvance:boolean; missingReceiver?:boolean; progressDrafts: Map<string, ProgressDraft>; drafts: Map<string, IntakeSession>; board: BoardSnapshot; task: Work; busy: boolean; team: string; targetRequest: string; replies: Record<string, { answer: string; reason: string }> }>()
const emit = defineEmits<{
  progress:[intent:ProgressIntent]
  review:[choice:ReviewChoice]
  configureChannel: []
  dispatch: []
  refresh: []
  refreshPreview: []
  reload: []
  draft: [key: string, value: { answer: string; reason: string }]
  run: [action: BoardAction]
  open: [id: string]
  child: []
  create: [action: BoardAction, key: string]
  move: []
  brief: []
  clause: [id: string]
  source: [id: string, clause?: string, fact?: string]
  bot: [mode: string, attempt?: Attempt]
  executionBot: [job: { conversation: string; job: string }]
  rebind: []
}>()
const t = computed(() => props.task)
const projectNames = computed(() => t.value.projects.map(id =>
  props.board.projects.find(project => project.id === id)?.name).filter(Boolean).join('、'))
// Multi-condition self checks already name their scope in the generated title.
const heading = computed(() => {
  const { scope, responsibility, title } = t.value
  if (scope && scope.clauses.length > 1 && responsibility === '本人处理') {
    const prefix = ['核对', '复验'].map(action => `${action} ${scope.primary} · ${scope.clauses.length} 条`)
      .find(label => title.startsWith(label + ' · '))
    if (prefix && title.length > prefix.length + 3) return { context: prefix, title: title.slice(prefix.length + 3) }
  }
  return { context: scope?.primary, title }
})
const titleExpanded = ref(false)
const kids = computed(() => props.board.tasks.filter((c) => c.parent === t.value.id))
const unfinishedChildren = computed(() => kids.value.filter(c => c.stage !== '已结束').length)
const parent = computed(() => props.board.tasks.find((c) => c.id === t.value.parent))
const bindChannel = ref('')
const canAttach = computed(() => !props.team && !t.value.channel && !t.value.executor && !t.value.parent &&
  !kids.value.length && !t.value.attempts.length && !t.value.dispatchRequest && !t.value.completion &&
  t.value.creator === props.board.actor && t.value.stage === '待开始' && !t.value.blocked && !hasPendingRequest(t.value))
const eligibleChannels = computed(() => props.board.channels.filter(c => c.members.some(m =>
  m.available && m.deliveryTag && t.value.projects.includes(m.project) &&
  (t.value.responsibility !== '独立审查' || m.skills.includes('code-review')) &&
  !reviewConflict(props.board.tasks, t.value, m.id))))
const channel = computed(() => t.value.channel
  ? props.board.channels.find(c => c.id === t.value.channel)
  : eligibleChannels.value.find(c => c.id === bindChannel.value))
const pendingBot = computed(() => awaitingBotStart(t.value))
const showDispatch = computed(() => !!t.value.dispatchRequest && t.value.creator === props.board.actor &&
  !t.value.attempts.length && t.value.stage !== '已结束')
const dispatchMember = computed(() => channel.value?.members.find(m => m.id === t.value.executor))
const matchingTarget = computed(() => !!dispatchMember.value?.available && !!dispatchMember.value.deliveryTag &&
  t.value.dispatchTarget?.tag === dispatchMember.value.deliveryTag &&
  t.value.dispatchTarget.conversation === channel.value?.conversation)
const manage = computed(() => !t.value.hidden && canManage(t.value, props.board))
const scroller = ref<HTMLElement>()
const reviewGroups = computed(() => props.canAdvance && !props.team && manage.value
  ? props.reviews?.filter(group => group.task === t.value.id) ?? [] : [])
const reviewChecks = computed(() => reviewGroups.value.flatMap(group => group.operations.flatMap(op => op.checks)))
const reviewedCount = computed(() => reviewChecks.value.filter(c => c.reviewedAt && !c.issue).length)
const reviewedFacts = computed(() => new Set(reviewChecks.value.flatMap(row => [row.fact, ...row.previous.map(r => r.fact)])))
const selectedRequest = computed(() => t.value.decisions.find(d => decisionKey(d) === props.targetRequest))
const missing = computed(() => {
  if (!props.targetRequest) return false
  if (props.targetRequest === 'signoff')
    return !manage.value || !props.team || t.value.personal || !t.value.scope || t.value.stage === '已结束'
  if (props.targetRequest === 'review') return !props.reviewLoading && sourceReady.value && !reviewing.value
  if (props.targetRequest === 'clauses') return !t.value.scope?.clauses.length
  if (props.targetRequest === 'handoff' || props.targetRequest === 'delivery')
    return !manage.value || t.value.stage === '已结束' || (props.targetRequest === 'handoff' && t.value.personal)
  return !selectedRequest.value || !!selectedRequest.value.invalid
})
async function locateRequest() {
  if (!props.targetRequest) return
  await nextTick()
  const items = scroller.value?.querySelectorAll<HTMLElement>('[data-request]')
  const item = Array.from(items ?? []).find(el => el.dataset.request === (missing.value ? 'missing' : props.targetRequest))
  if (!item) return
  if (item instanceof HTMLDetailsElement) item.open = true
  const focusTarget = item instanceof HTMLDetailsElement ? item.querySelector('summary') ?? item : item
  focusTarget.focus({ preventScroll: true })
  item.scrollIntoView({ block: props.targetRequest === 'review' ? 'start' : 'nearest' })
}
onMounted(locateRequest)
watch(() => props.targetRequest, locateRequest)
const managed = computed(() => !!t.value.delivery?.length)
const partial = computed(() => !!t.value.delivery?.some(d => d.partial))
const delivering = computed(() => t.value.delivery?.some(d => d.status==='running'))
const remaining = computed(() => t.value.scope?.clauses.filter(c => !t.value.delivery?.some(d => d.clause===c)) ?? [])
const unassigned = computed(() => remaining.value.filter(id => !props.runs?.some(r => r.clause===id)))
const stateNames = { running:'推进中', passed:'曾通过，待核实当前证据', blocked:'受阻', failed:'未通过', paused:'已暂停' }
const currentDelivery = computed(() => t.value.delivery?.map(item => {
  const run = props.runs?.find(r => r.id === item.run)
  return { ...item, available: !!run, label: run ? progressLabel(run) : stateNames[item.status],
    verificationOnly:run?.config?.verificationOnly, summary:run && observationSummary(run),
    reason:run?.phase === 'passed' ? '' : run?.reason ?? item.reason, renewal:run?.renewal?.token, held:run?.precheckHold,
    gap:run && canFillGap(run,t.value), notes:run ? precheckNotes(run,t.value).filter(note=>note.recorded) : [] }
}))
const heldFinding = computed(() => currentDelivery.value?.some(item=>item.held && item.notes.length))
const earlierWait = computed(() => {
  const task = t.value
  if (!heldFinding.value || task.stage!=='等待中' || task.blocked || !task.next || task.delivery?.length!==1 || task.scope?.clauses.length!==1) return false
  const last = task.log.at(-1)
  return last?.finding && last.finding.run===task.delivery[0].run &&
    last.finding.observation!==task.next && task.log.findLast(entry=>!entry.finding)?.label==='等待中 · '+task.next
})
const ended = computed(() => t.value.stage === '已结束')
const last = computed(() => t.value.attempts.at(-1))
const canFindCollaboration = computed(() => canTraceCollaboration(t.value))
const source = shallowRef<Reader>()
const problem = ref('')
const reason = ref('')
const handoff = ref('')
const reviewer = ref('')
const redirects = ref<Record<string, string>>({})
function displayRevision(d: Decision) {
  if (!d.review) return d.revision
  return (
    t.value.decisions
      .filter((row) => row.review && d.review && branchKey(row.review) === branchKey(d.review) && row.review.version === d.review.version)
      .indexOf(d) + 1
  )
}
const recipient = ref('')
const question = ref('')
const forward = ref(false)
const options = ref('')
const branch = ref('')
const agreement = ref<Signoff[]>([])
const agreementIssue = computed(() => scopeIssue(agreement.value,t.value.scope?.clauses ?? []))
const confirmedCount = computed(() => t.value.signoffs?.filter(i => t.value.confirmed?.includes(branchKey(i))).length ?? 0)
const newOwner = ref('')
const ownerOptions = computed(() => props.board.members.filter(m => m.id !== t.value.owner &&
  m.roles.includes('manage') && m.roles.includes('view')).map(m => ({value:m.id,label:person(m.id)})))
const activeAttempt = computed(() => t.value.attempts.find(a => !attemptFinished(a.status)))
const canChangeOwner = computed(() => props.team && manage.value && !props.board.notice && t.value.shared &&
  !t.value.hidden && !ended.value && !t.value.blocked && !t.value.personal && ownerOptions.value.length &&
  !hasPendingRequest(t.value) && !activeAttempt.value && !t.value.dispatchRequest)
const quickFinish = computed(() => t.value.stage === '进行中' && !unfinishedChildren.value && !t.value.needsAcceptance &&
  (t.value.personal || t.value.executor === 'human') && !t.value.attempts.length)
const canFinish = computed(() => {
  const task = t.value
  if (task.completion || resumeBeforeFinish(task) || task.blocked || activeAttempt.value || hasPendingRequest(task)) return false
  if (managed.value && (!task.delivery?.every(d => d.partial && d.status === 'passed' && d.evidence.length) ||
      !task.scope?.clauses.every(id => task.delivery?.some(d => d.version === task.scope?.version && d.clause === id)))) return false
  return !task.needsAcceptance ||
    (!unfinishedChildren.value && task.stage === '待确认' && !!task.signoffs?.length && confirmedCount.value === task.signoffs.length)
})
const statusOptions = computed(() => {
  if (t.value.deliveryHistory || delivering.value || ended.value || !manage.value) return []
  if (pendingBot.value || hasPendingRequest(t.value) || t.value.blocked) return ['取消', '未达成']
  const active = activeAttempt.value
  if (active) return attemptHalted(active.status) || t.value.stage === '等待中' ? ['取消'] : ['等待中', '取消']
  if (resumeBeforeFinish(t.value)) return ['进行中', '取消', '未达成']
  return ['进行中', '等待中', '待确认', ...(canFinish.value ? ['成功'] : []), '未达成', '取消'].filter(stage => stage !== t.value.stage)
})
const supplement = ref('')
const uncovered = ref('')
const candidate = ref('')
// Preselect the only eligible channel, never a recipient. Restoring a draft
// must not silently redirect an earlier recipient to a different channel.
watch([canAttach, eligibleChannels, bindChannel], ([allowed, channels, selected]) => {
  if (allowed && !selected && !candidate.value && channels.length === 1) bindChannel.value = channels[0].id
}, { immediate: true })

const corrections = ref<Record<string, string>>({})
const reviewAction = ref('')
const editing = ref(props.targetRequest === 'delivery')
const editButton = ref<InstanceType<typeof Button>>()
const scopeKey = computed(() => JSON.stringify([t.value.projects, t.value.scope?.spec, t.value.scope?.path,
  t.value.scope?.version, t.value.scope?.basis, t.value.blocked, t.value.comparison]))
const savedDraft = computed(() => manage.value ? props.progressDrafts.get(t.value.id) : undefined)
const outdated = computed(() => !!savedDraft.value &&
  (savedDraft.value.revision !== t.value.revision || savedDraft.value.scope !== scopeKey.value))
function discardProgress() {
  props.progressDrafts.delete(t.value.id)
  reason.value = ''
  reviewAction.value = ''
  editing.value = false
  void nextTick(() => editButton.value?.$el?.focus())
}
function restoreProgress() {
  const draft = savedDraft.value
  if (!draft || ended.value || !manage.value) return
  const changed = outdated.value
  reviewAction.value = changed ? '' : draft.reviewAction
  reason.value = draft.reason
  if (changed) props.progressDrafts.set(t.value.id, { ...draft, reviewAction:'', revision:t.value.revision, scope:scopeKey.value })
  editing.value = true
}
if (!outdated.value) restoreProgress()
// Keep other unsubmitted inputs on the nested return stack only.
const adding = ref(false)
const delivery = ref<HTMLElement>()
const handoffPanel = ref<HTMLDetailsElement>()
const clausePanel = ref<HTMLDetailsElement>()
const evidencePreview = ref<InstanceType<typeof WorkEvidencePreview>>()
const otherClauses = computed(() => t.value.scope?.clauses.filter(id => !evidencePreview.value?.represented.has(id)) ?? [])
const execution = inject(taskExecution, undefined)
const processOpen = ref(false)
const timeline = computed(() => !!execution?.available(t.value) && !stale.value)
const hasRecords = computed(() => hasWorkRecords(t.value))
function viewAttempt(attempt: Attempt, mode: 'record' | 'collaboration') {
  processOpen.value = false
  emit('bot', mode, attempt)
}
const childButton = ref<HTMLElement>()
const now=useDecisionTime(()=>[t.value])
const activeDecisions = computed(() => t.value.decisions.filter(d => actionable(t.value, d, props.board, now.value)))
const focusedDecision = ref('')
watch(() => props.targetRequest, () => { focusedDecision.value = '' })
const currentDecision = computed(() => activeDecisions.value.find(d => decisionKey(d) === focusedDecision.value) ?? selectedRequest.value)
const pending = computed(() => activeDecisions.value.find(d => d === currentDecision.value) ?? activeDecisions.value[0])
const orderedDecisions = computed(() => {
  // The jump list and the forms use the same order. Keep older records newest first.
  const open = new Set(activeDecisions.value.map(decisionKey))
  return [...activeDecisions.value, ...t.value.decisions.filter(d => !open.has(decisionKey(d))).reverse()]
})
const nextStep = computed(() => workNext(t.value, props.board, now.value))
const offerBot = computed(() => props.canAdvance && manage.value && !isPrivatePlan(t.value) && !recheck.value &&
  !availableCount.value && !resumeBeforeFinish(t.value) &&
  !ended.value && !t.value.deliveryHistory && unassigned.value.length > 0 && !t.value.blocked && !activeAttempt.value && !pending.value &&
  !t.value.needsAcceptance && !t.value.completion && !t.value.parent && !t.value.dispatchRequest)
const primaryAction = computed(() => {
  if (delivering.value || t.value.deliveryHistory || ended.value || !manage.value || activeAttempt.value || t.value.blocked || hasPendingRequest(t.value)) return ''
  if (pendingBot.value || (!t.value.personal && !t.value.executor && t.value.stage === '待开始')) return ''
  if (t.value.stage === '等待中') return heldFinding.value ? '仅解除任务等待' : '继续处理'
  if (t.value.stage === '待开始') return t.value.personal ? '开始跟进' : '开始处理'
  return '更改状态'
})
function focusPending(d = pending.value) {
  if (!d) return
  const key = decisionKey(d)
  focusedDecision.value = key
  const row = Array.from(scroller.value?.querySelectorAll<HTMLElement>('[data-request]') ?? []).find(el => el.dataset.request === key)
  row?.focus({ preventScroll: true })
  row?.scrollIntoView({ block: 'center' })
}
function reveal(panel?: HTMLDetailsElement) {
  if (!panel) return
  const parent = panel.parentElement?.closest('details')
  if (parent) parent.open = true
  panel.open = true
  panel.querySelector('summary')?.focus({ preventScroll: true })
  panel.scrollIntoView({ block: 'nearest' })
}
function editStatus(stage = '') {
  if (!savedDraft.value) reviewAction.value = stage
  editing.value = true
  void nextTick(() => {
    delivery.value?.scrollIntoView({block:'nearest'})
    const panel = delivery.value
    const choice = panel?.querySelector<HTMLInputElement>('input:checked') ?? panel?.querySelector('input')
    choice?.focus({ preventScroll:true })
  })
}
function nextStage() {
  if (t.value.stage === '等待中' || t.value.stage === '待开始') {
    if (!savedDraft.value && !heldFinding.value && (t.value.personal || previewing.value))
      return run({kind:'stage',stage:'进行中',reason:primaryAction.value})
    return editStatus('进行中')
  }
  editStatus()
}
function addChild() {
  if (!t.value.personal || !mayRead.value) return emit('child')
  adding.value = true
  void nextTick(() => scroller.value?.querySelector<HTMLInputElement>('.inline-plan input')?.focus())
}
function closeChild() {
  adding.value = false
  void nextTick(() => childButton.value?.focus())
}
const inputs = reactive({
  adding, titleExpanded,
  supplement, uncovered, question, options, handoff,
  reviewer, recipient, forward, branch, agreement, bindChannel, candidate, corrections, redirects,
})
function rememberInputs() {
  return { fields: { ...inputs }, reviewAction: reviewAction.value, revision: revision.value }
}
function restoreInputs(saved: ReturnType<typeof rememberInputs>) {
  if (saved.revision !== t.value.revision || !manage.value) return
  // Progress has its own lifetime. A discarded draft must not reappear on Back.
  if (!savedDraft.value) reviewAction.value = saved.reviewAction
  Object.assign(inputs, saved.fields)
}
const sourceReady = computed(() => !t.value.scope || !!source.value || !!problem.value)
defineExpose({ rememberInputs, restoreInputs, closeChild, adding, sourceReady, revealClauses: () => reveal(clausePanel.value) })
const stale = ref(false)
const revision = ref(props.task.revision)
watch([reason, reviewAction], () => {
  if (!manage.value || ended.value || t.value.revision !== revision.value) return
  if (!reason.value.trim()) {
    if (!outdated.value) props.progressDrafts.delete(t.value.id)
    return
  }
  props.progressDrafts.set(t.value.id, { revision: revision.value, scope: scopeKey.value,
    reason: reason.value, reviewAction: reviewAction.value })
}, { flush: 'sync' })
// Follow a dispatched round in an untouched detail. Keep the revision
// guard for any editor, a changed assignment or an unrelated ledger entry.
const edited = ref(false)
watch(t, (task, prior) => {
  if (task.revision === revision.value || stale.value) return
  const run = task.attempts.at(-1)
  const previous = prior.attempts.at(-1)
  const delta = task.revision - prior.revision
  const sameRound = run && run.bot === task.executor && (
    previous ? previous.job === run.job && previous.status !== run.status :
      !!prior.dispatchRequest && prior.dispatchTarget?.conversation === run.conversation)
  if (sameRound && !edited.value && !editing.value && !adding.value && !savedDraft.value &&
      !candidate.value && !recipient.value && !reviewer.value && !handoff.value &&
      !task.decisions.length && !prior.decisions.length && task.id === prior.id &&
      task.executor === prior.executor && task.owner === prior.owner && task.channel === prior.channel &&
      !task.hidden && !task.unsynced && !task.blocked && !task.remoteOrigin &&
      delta > 0 && task.log.length === prior.log.length + delta &&
      task.log.slice(-delta).every(entry => entry.label.startsWith(run.actor + ' · ')) &&
      task.log.at(-1)?.label === run.actor + ' · ' + run.status) {
    revision.value = task.revision
  } else stale.value = true
})
watch(
  () => props.board,
  async (_, prior, onCleanup) => {
    const id = t.value.scope?.spec
    if (!prior || !id || source.value?.specId !== id) source.value = undefined
    problem.value = ''
    if (!id) return
    const c = new AbortController()
    onCleanup(() => c.abort())
    try {
      const view = await readSpec(id, !!props.team, c.signal)
      if (!c.signal.aborted) source.value = view
    } catch {
      if (!c.signal.aborted) {
        source.value = undefined
        problem.value = '当前无法读取原件'
      }
    }
  },
  { immediate: true },
)
const mayRead = computed(() => !!source.value?.version && source.value.specId === t.value.scope?.spec &&
  source.value.version === t.value.scope.version && (source.value.sourcePath ?? source.value.title) === t.value.scope.path)
const previewing = computed(() => !props.team && manage.value && mayRead.value && !stale.value &&
  previewableSelf(t.value) && t.value.owner === props.board.actor && t.value.creator === props.board.actor)
const reviewing = computed(() => !!mayRead.value && reviewGroups.value.length > 0)
const recheck = computed(() => (previewing.value || reviewing.value) && props.canAdvance && source.value && !stale.value ?
  recheckScope(source.value, props.previewPage, [t.value], new Set(t.value.scope?.clauses)) : undefined)
const previousOnly = computed(() => !!recheck.value && !!reviewChecks.value.length &&
  reviewChecks.value.every(c => c.issue && recheck.value?.seen.has(c.clause)))
const availableCount = computed(() => previewing.value ? (props.previewPage?.inspection ?? []).filter(i => {
  return readyPreview(t.value, i)
}).length : 0)
const canCloseReview = computed(() => previewing.value && canFinish.value && !savedDraft.value &&
  !recheck.value && readyToReview(t.value, props.board, props.previewPage))
const trialFlow = computed(() => !!recheck.value?.ids.length && recheck.value.ids.length===t.value.scope?.clauses.length &&
  recheck.value.affected.every(g=>g.checks.every(c=>c.trial && !(c.trial.state==='blocked' && c.capture))) &&
  t.value.stage!=='等待中' && !savedDraft.value)
const canWaitForResults = computed(() => !trialFlow.value && !!recheck.value?.ids.length && t.value.stage === '进行中' &&
  previewing.value && !savedDraft.value && !hasPendingRequest(t.value))
const solo = computed(() => !props.team && !managed.value && t.value.responsibility === '本人处理' &&
  t.value.executor === 'human' && !t.value.personal && !t.value.attempts.length && !t.value.needsAcceptance)
const openHandoff = ref(props.targetRequest === 'handoff')
function showHandoff() {
  openHandoff.value = true
  void nextTick(() => reveal(handoffPanel.value))
}
watch(() => props.targetRequest, target => {
  if (target === 'delivery') editing.value = true
  if (target === 'handoff') openHandoff.value = true
})
watch(reviewing, () => { if (props.targetRequest === 'review') void locateRequest() })
const canResumeSelf = computed(() => !managed.value && ended.value && manage.value && !activeAttempt.value &&
  !hasPendingRequest(t.value) && !t.value.blocked && (t.value.canResumeSelf ||
    (props.team && t.value.personal && t.value.owner === props.board.actor && t.value.executor === 'human' && mayRead.value)))
const changeStatus = computed(() => !!statusOptions.value.length && (trialFlow.value || primaryAction.value !== '更改状态') && !outdated.value)
const moreActions = computed(() => changeStatus.value || ((offerBot.value || recheck.value) && props.missingReceiver) ||
  (manage.value && (!ended.value || ((reviewing.value || solo.value) && !managed.value) ||
    (t.value.personal && !delivering.value) || (t.value.scope?.clauses.length && mayRead.value))))
const historyLinks = computed(() => historicalClauses(source.value, t.value.scope))
const observations = computed(() =>
  mayRead.value
    ? source.value!.evidence.flatMap((f) => {
        const proof = fromEvidence(f, t.value)
        return proof && !reviewedFacts.value.has(f.id) && !t.value.proofs.some((p) => p.id === f.id)
          ? [{proof, measured:f.stages.includes('verification'), linkable:!!props.team || localProofSource(f.source,proof.job)}] : []
      })
    : [],
)
const proofs = computed(() =>
  [...new Map([t.value, ...kids.value].flatMap((w) => w.proofs.map((p) => [p.id, p] as const))).values()].sort((a, b) =>
    b.at.localeCompare(a.at),
  ),
)
const eligible = computed(() => proofs.value.flatMap(p => {
  if (p.result !== 'passed' || !['实测', '联调', '复验'].includes(p.kind) || p.version !== t.value.scope?.version) return []
  const items = t.value.signoffs && !ended.value ? t.value.signoffs :
    [ {branch:p.scenario,clauses:p.clauses}, ...(p.clauses.length > 1 ? p.clauses.map(id => ({branch:p.scenario, clauses:[id]})) : []) ]
  return items.flatMap(item => {
    const part = { ...p, clauses:item.clauses }
    if (item.branch !== p.scenario || !item.clauses.every(id => p.clauses.includes(id)) ||
        t.value.decisions.some(d => d.answer === '确认此分支' && d.review?.proof === p.id && branchKey(d.review) === branchKey(item)) ||
        source.value?.evidence.some(r => supersedes(r,part)) || proofs.value.some(r => supersedes(r,part))) return []
    return [{ ...part, key:JSON.stringify([p.id,branchKey(item)]) }]
  })
}))
const target = computed(() => eligible.value.find((p) => p.key === branch.value))
const reviewers = computed(() =>
  props.board.members.filter((m) => m.roles.includes('accept')).map((m) => ({ value: m.id, label: m.id })),
)
const deciders = computed(() =>
  props.board.members.filter((m) => m.roles.includes('decide')).map((m) => ({ value: m.id, label: person(m.id) })),
)
const choicesForBot = computed(
  () =>
    channel.value?.members.map((m) => {
      const missing =
        reviewConflict(props.board.tasks,t.value,m.id) ? '实现与独立审查冲突' :
          t.value.responsibility === '独立审查' && !m.skills.includes('code-review') ? '缺少 code-review' : ''
      const why =
        missing || (canAttach.value && !m.deliveryTag ? '缺少授权信息' : '') ||
        (!m.available ? m.blocked || '运行时或委派不可用' : !props.team && !t.value.projects.includes(m.project) ? '工程不匹配' : '')
      return {
        value: m.id,
        label: m.name + (why ? ' · ' + why : ''),
        description: [m.duty, m.runtime, props.board.localProjects?.find((p) => p.id === m.project)?.name, m.skills.join('、')]
          .filter(Boolean)
          .join(' · '),
        disabled: !!why,
      }
    }) ?? [],
)
const attaching = computed(() => canAttach.value && candidate.value !== 'human')
const { checking: checkingDispatch, issue: dispatchIssue, recheck: checkRecipient } = useDispatchPreview(
  () => channel.value, () => attaching.value ? candidate.value : '',
)
function attach() {
  if (checkingDispatch.value || dispatchIssue.value) return
  const c = channel.value
  const m = c?.members.find(m => m.id === candidate.value)
  if (!c || !m?.deliveryTag || !eligibleChannels.value.includes(c) ||
      !choicesForBot.value.some(o => o.value === m.id && !o.disabled)) return
  run({ kind: 'attachBot', channel: c.id, executor: m.id, conversation: c.conversation, tag: m.deliveryTag })
}
function run(a: BoardAction) {
  if (!stale.value && !props.busy) emit('run', a)
}
function ask() {
  if (forward.value && t.value.question) {
    run({ kind: 'ask', id: t.value.question.input, to: recipient.value, ...t.value.question })
    return
  }
  const id = crypto.randomUUID()
  run({
    kind: 'ask',
    id,
    to: recipient.value,
    question: question.value,
    options: options.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  })
}
function sendReview() {
  if (target.value)
    run({
      kind: 'submit',
      to: reviewer.value,
      proof: target.value.id,
      clauses: target.value.clauses,
      branch: target.value.scenario,
      uncovered: uncovered.value,
      supplement: supplement.value,
    })
}
</script>
<template>
  <div ref="scroller" class="acb-scroll work-detail" @input.capture="edited = true" @change.capture="edited = true" :class="{ 'has-reviews': reviewGroups.length }" tabindex="-1">
    <p v-if="targetRequest === 'review' && (reviewLoading || !sourceReady)" role="status">正在核对工程实测…</p>
    <p v-else-if="missing" data-request="missing" tabindex="-1" role="alert">指定问题已失效或不可见，请核对原请求。</p>

    <header class="work-heading">
      <small v-if="t.scope" class="acb-line">
        <Layers aria-hidden="true" />
        <template v-if="managed && !contextShown">{{ board.specs.find(s => s.id === t.scope?.spec)?.title }} · </template>
        {{ heading.context }}
        <code v-if="!contextShown">{{ t.scope.version.slice(0, 12) }}</code>
      </small>
      <DrawerTitle v-model:expanded="titleExpanded" :title="heading.title" />
      <dl v-if="projectNames || !contextShown">
        <div v-if="projectNames"><dt>工程</dt><dd>{{ projectNames }}</dd></div>
        <div v-if="!contextShown"><dt>执行</dt><dd>{{ executor(t, board) }}</dd></div>
      </dl>
    </header>
    <small v-if="t.deliveryHistory" class="work-history">历史只读核查 · 不占用当前条款，不计为验收通过。</small>
    <BoardStatus v-else :task="t" :owner-in-sidebar="contextShown" :next-text="nextStep.text" :next-shown-below="trialFlow || earlierWait || currentDelivery?.some(item => item.notes.some(note=>note.text===t.next))">
      <details v-if="earlierWait"><summary>查看原等待说明</summary><p class="whitespace-pre-line">{{t.next}}</p></details>
      <small v-if="!managed && !t.personal && !t.attempts.length && t.executor!=='human'">尚未启动 Bot</small>
      <small v-if="t.completion">本轮完成条件 · {{t.completion==='candidate'?'候选核验通过':'核验通过并收到写回回执'}}</small>
      <span v-if="t.comparison">{{ t.comparison }}</span>
      <small v-if="t.delivered && t.result === '成功' && ended" class="work-delivered">{{ isPrivatePlan(t) ? '计划完成' : '工程交付' }} · {{ localTime(t.delivered) }}</small>
      <small v-if="t.remoteOrigin && t.creator === board.actor">执行与转问请回到原工作台</small>
      <small v-if="t.hidden">已撤回共享</small>
      <nav v-if="activeDecisions.length > 1" class="question-index" aria-label="待我决定的问题">
        <button v-for="(d, i) in activeDecisions" :key="decisionKey(d)" type="button"
          :aria-current="d === currentDecision ? 'true' : undefined" @click="focusPending(d)">
          <span>{{ i+1 }}</span>{{d.question}}<ChevronRight aria-hidden="true" />
        </button>
      </nav>
    </BoardStatus>
    <RecheckPanel v-if="recheck && source && !editing" :scope="recheck" :reader="source" in-task
      :data-request="previousOnly ? 'review' : undefined" tabindex="-1" :busy="busy || stale"
      :with-assistant="canDelegate(recheck, previewPage?.receiver)"
      @refresh="emit('progress',{action:'checkResults',clauses:$event})"
      @verify="emit('progress',{action:'recheck',clauses:$event})" />
    <details v-if="reviewing && source" class="work-review" :data-request="previousOnly ? undefined : 'review'"
      :open="!previousOnly && (targetRequest === 'review' || reviewChecks.some(c => !c.issue && !c.reviewedAt))">
      <summary>{{ previousOnly ? '上次实测' : '核对工程实测' }}
        <small>{{ previousOnly ? reviewChecks.length + ' 条 · 仅供对照' : '已采信 ' + reviewedCount + '/' + t.scope?.clauses.length + ' 条' }}</small>
      </summary>
      <ProjectEvidence :key="t.id" :groups="reviewGroups" :reader="source" :recheck="recheck?.seen"
        :busy="busy || stale" @source="(id,clause,fact) => emit('source',id,clause,fact)" @review="emit('review',$event)" />
    </details>
    <section v-if="managed" class="acb-box">
      <b>{{ partial ? 'Bot 分项验收' : currentDelivery?.every(item=>item.verificationOnly) ? '仅验收 · 核对现有成果' : 'Bot 推进与验收' }}</b>
      <small v-if="partial">{{ person(t.owner) }}负责人工结案<template v-if="remaining.length"> · 另 {{remaining.length}} 条人工跟进</template></small>
      <details v-if="partial && remaining.length">
        <summary>查看人工跟进范围</summary>
        <small>{{ remaining.join('、') }}</small>
      </details>
      <div v-for="item in currentDelivery" :key="item.run" class="acb-line">
        {{item.clause}} · {{item.label}}
        <button v-if="item.available" class="accent" @click="emit('progress',{action:'history',runs:[item.run]})">查看证据</button>
        <button v-else-if="!team && currentReceipt(t,item.version,source)" class="accent" @click="emit('progress',{action:'original',task:t.id,run:item.run})">查看原记录</button>
        <small v-else-if="!team">原版待核实</small>
        <button v-if="manage && !team && item.renewal" class="accent" :disabled="busy || stale"
          @click="emit('progress',{action:'renew',runs:[item.run]})">{{item.held ? '修复后复验' : '核对本条委托'}}</button>
        <button v-else-if="manage && !team && item.gap" class="accent" :disabled="busy || stale"
          @click="emit('progress',{action:'gap',runs:[item.run]})">{{item.held ? '修复后复验' : '核对补验范围'}}</button>
        <small v-if="item.reason">{{item.reason}}</small>
        <small v-if="item.summary">{{item.summary}}</small>
        <p v-for="note in item.notes" :key="note.label" class="basis-full break-words whitespace-pre-line">{{note.label}} · {{note.text}}</p>
      </div>
    </section>
    <div v-if="stale" role="alert">工作已更新。<Button variant="outline" @click="emit('reload')">刷新</Button></div>
    <fieldset :disabled="busy || stale">
      <div class="acb-line work-primary">
        <Button v-if="offerBot && !missingReceiver && unassigned.length" @click="emit('progress',takeover(unassigned,selected))">
          <Bot />{{ managed ? '验收剩余 '+unassigned.length+' 条' : '交给助手验收' }}
        </Button>
        <Button v-if="!pending && manage && !ended && !t.personal && !t.executor && !t.blocked && !activeAttempt"
          :variant="offerBot ? 'outline' : 'default'" @click="showHandoff">配置助手或人工接管</Button>
        <Button v-if="activeDecisions.length === 1 && pending" @click="focusPending()">{{ pending.review ? '查看成果并验收' : '直接答复' }}</Button>
        <Button v-if="canWaitForResults && !editing" variant="outline"
          @click="run({kind:'stage',stage:'等待中',reason:'等待当前版本的 '+recheck!.ids.length+' 条复验结果'})">等待复验</Button>
        <Button v-if="canCloseReview && !editing"
          @click="run(finishForReview)">完成任务并核对 {{availableCount}} 条实测</Button>
        <Button v-if="primaryAction && !editing && !outdated && !trialFlow" ref="editButton"
          :variant="recheck || canCloseReview || (offerBot && !missingReceiver) ? 'outline' : 'default'" @click="nextStage">{{ primaryAction }}</Button>
        <Button v-if="primaryAction && !editing && !solo && !canCloseReview && canFinish && (t.stage === '进行中' || t.stage === '待确认')"
          variant="outline" @click="quickFinish && !savedDraft ? run({kind:'stage',stage:'已结束',result:'成功',reason:'本人确认完成'}) : editStatus('成功')">完成任务</Button>
        <Button v-if="canResumeSelf && !reviewing && !reviewLoading && !solo && !recheck" @click="run({ kind: 'resumeSelf' })">由我继续</Button>
        <Button v-else-if="!reviewing && !managed && ended && manage && !solo && !reviewLoading" :disabled="!!activeAttempt || !!t.blocked || hasPendingRequest(t)" variant="outline" @click="run({ kind: 'stage', stage: '待开始', reason: '明确续办原目标' })">续办原目标</Button>
        <DropdownMenu v-if="!editing && moreActions" :modal="false">
          <DropdownMenuTrigger aria-label="更多操作" title="更多操作" data-return-id="more" class="work-more clause-actions is-icon">
            <Ellipsis aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent class="clause-action-menu" align="end" :side-offset="5" hide-when-detached>
            <DropdownMenuItem v-if="changeStatus"
              :disabled="busy || stale" @select="editStatus()"><CircleDot aria-hidden="true" />更改状态</DropdownMenuItem>
            <DropdownMenuItem v-if="(reviewing || solo) && canResumeSelf" :disabled="busy || stale"
              @select="run({ kind: 'resumeSelf' })"><UserRoundCheck aria-hidden="true" />由我继续原任务</DropdownMenuItem>
            <DropdownMenuItem v-else-if="(reviewing || solo) && !managed && ended && manage"
              :disabled="busy || stale || !!activeAttempt || !!t.blocked || hasPendingRequest(t)"
              @select="run({ kind: 'stage', stage: '待开始', reason: '明确续办原目标' })"><RotateCcw aria-hidden="true" />续办原目标</DropdownMenuItem>
            <DropdownMenuItem v-if="manage && !ended && !t.hidden" :disabled="busy || stale"
              @select="run({kind:'remind',done:t.personal || t.hasReminder ? !t.reminderDone : false})">
              <Bell aria-hidden="true" />{{ t.personal || t.hasReminder ? t.reminderDone ? '恢复提醒' : '处理提醒' : '提醒我' }}
            </DropdownMenuItem>
            <DropdownMenuItem v-if="manage && t.scope?.clauses.length && mayRead" :disabled="busy || stale"
              @select="emit('brief')"><FileText aria-hidden="true" />准备 Bot 草稿</DropdownMenuItem>
            <DropdownMenuItem v-if="(offerBot || recheck) && missingReceiver" :disabled="busy || stale"
              @select="emit('progress',{action:'channel'})"><Settings2 aria-hidden="true" />配置验收频道</DropdownMenuItem>
            <DropdownMenuItem v-if="solo && !ended && manage" :disabled="busy || stale"
              @select="showHandoff"><Bot aria-hidden="true" />配置与派发</DropdownMenuItem>
            <DropdownMenuItem v-if="solo && !ended && manage" :disabled="busy || stale"
              @select="addChild"><Plus aria-hidden="true" />添加子任务</DropdownMenuItem>
            <DropdownMenuItem v-if="manage && t.personal && !delivering" @select="emit('move')"><GitBranch aria-hidden="true" />调整上级</DropdownMenuItem>
            <DropdownMenuItem v-if="manage && t.scope && !ended && !t.personal && !delivering" @select="emit('rebind')"><Layers aria-hidden="true" />更正范围</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div v-if="outdated && savedDraft" class="acb-box">
        <b>任务或版本已变化，请核对上次未提交的说明</b>
        <p class="preserve">{{ savedDraft.reason }}</p>
        <Button v-if="!ended && !stale && !t.blocked" variant="outline" @click="restoreProgress(); editStatus()">沿用说明，重新选择状态</Button>
        <Button variant="ghost" @click="discardProgress">放弃草稿</Button>
      </div>
      <div v-else-if="editing && statusOptions.length" ref="delivery" data-request="delivery" tabindex="-1">
        <TaskStageEditor v-model:target="reviewAction" v-model:reason="reason" :task="t" :options="statusOptions"
          :has-draft="!!savedDraft" :available="availableCount" :recheck="recheck?.ids.length"
          :blocked="recheck ? recheck.seen.size - recheck.ids.length : 0" @submit="run" @discard="discardProgress" />
      </div>
      <details v-if="canChangeOwner">
        <summary>更换负责人</summary>
        <div class="acb-box">
          <label>指定负责人 · 当前 {{person(t.owner)}}
            <SingleSelect aria-label="指定负责人" v-model="newOwner" :options="ownerOptions" />
          </label>
          <small>仅变更负责人，不重新执行。</small>
          <Button variant="outline" :disabled="!ownerOptions.some(m=>m.value===newOwner)" @click="run({kind:'owner',owner:newOwner})">确认指定</Button>
        </div>
      </details>
      <div v-if="showDispatch" class="acb-box" data-request="handoff" tabindex="-1">
        <b>核对只读执行 · #{{ t.number }}</b>
        <small>{{ channel?.name }} · {{ dispatchMember?.name }} · {{ board.localProjects?.find(p => p.id === dispatchMember?.project)?.name }}</small>
        <details>
          <summary>查看发送内容 · 目标、成果与规格范围</summary>
          <p class="whitespace-pre-wrap">{{ boardPrompt(team, t) }}</p>
        </details>
        <small>仅发给上述成员，已受理的请求不重发。</small>
        <template v-if="!matchingTarget || !t.canDispatch">
          <small>原话题、助手或授权不可用。请核对原频道草稿和执行安排。</small>
          <button v-if="manage && !delivering" class="accent" @click="showHandoff">查看配置与派发</button>
        </template>
        <Button :disabled="!matchingTarget || !t.canDispatch" @click="emit('dispatch')">确认发送并只读执行</Button>
      </div>

      <div v-if="manage && t.needsAcceptance && t.scope" class="acb-box">
        <template v-if="t.signoffs">
          <b>业务签收 · {{ t.blocked ? '当前范围待核实' : confirmedCount + ' / ' + t.signoffs.length }}</b>
          <small v-if="!ended && canFinish">签收已齐，可确认完成任务。</small>
          <small v-else-if="!ended && t.signoffs.length > 1">同一条款须使用同一受测组合，变更后需复核。</small>
          <div v-for="item in t.signoffs" :key="branchKey(item)" class="acb-line">
            <span :class="{accent:t.confirmed?.includes(branchKey(item))}">{{ t.confirmed?.includes(branchKey(item)) ? '已签收' : '待核实' }}</span>
            {{ item.branch }} · {{ item.clauses.join('、') }}
          </div>
        </template>
        <template v-else>
          <b>签收范围未明确</b>
          <small>{{ ended ? '保留原结论，仅已记录的意见可查。' : '结案前需由负责人补全范围。保留有效签收。' }}</small>
          <details v-if="!ended && t.owner === board.actor && !t.blocked">
            <summary>补明签收范围</summary>
            <SignoffScope v-model="agreement" :clauses="t.scope.clauses"/>
            <small>{{ agreementIssue || '如已全部签收，确认后将结束任务。' }}</small>
            <Button :disabled="!!agreementIssue" @click="run({kind:'defineSignoffs', signoffs:agreement})">确认约定范围</Button>
          </details>
        </template>
      </div>
      <div v-if="manage && t.unavailableReview" class="acb-box">
        <b>送验材料暂不可核实</b>
        <p>请检查原件和查看权限，或撤回本次送验后重新提交。</p>
        <Button variant="outline" @click="run({ kind: 'redirect', id: t.unavailableReview, to: '' })">撤回送验</Button>
      </div>
      <div v-for="(d, index) in orderedDecisions" :key="decisionKey(d)" class="acb-box"
        :data-request="decisionKey(d)" :class="{ 'request-focus': currentDecision === d && (!missing || !!focusedDecision) }" tabindex="-1">
        <b><template v-if="activeDecisions.length > 1 && index < activeDecisions.length">第 {{ index + 1 }} 题 · </template>{{ d.previousRound ? '上轮业务验收' : d.review ? '业务验收' : d.invalid ? '已失效' : d.answer ? '已答复' : '待答问题' }} · {{ person(d.to) }} · 第 {{ displayRevision(d) }} 版</b>
        <p>{{ d.question }}</p>
        <template v-if="d.review">
          <strong>{{ d.review.branch }} · {{ d.review.combination }} · {{ d.review.clauses.join('、') }}</strong>
          <p>未覆盖 · {{ d.review.uncovered }}</p>
          <p v-if="d.review.supplement">增补 · {{ d.review.supplement }}</p>
          <p>{{ proofs.find((p) => p.id === d.review?.proof)?.observation || '证据受限或已失效' }}</p>
        </template>
        <p v-if="d.invalid">{{ d.invalid }}</p>
        <p v-else-if="!d.answer && d.expires && Date.parse(d.expires)<=now">问题已到期，请核对原请求。</p>
        <p v-if="d.answer">
          {{ d.answer }}{{ d.reason ? ' · ' + d.reason : '' }} · {{ d.answeredAt && localTime(d.answeredAt) }} <small v-if="!d.review">{{ receipt(d) }}</small>
        </p>
        <BoardReply
          v-if="actionable(t, d, board, now)"
          :model-value="replies[draftKey(t, d)]" :request="d" :busy="busy || stale"
          @update:model-value="(value) => value && emit('draft', draftKey(t, d), value)"
          @submit="run"
        />
        <div v-if="manage && !d.receivedAt && !d.invalid" class="acb-line">
          <SingleSelect
            v-if="!d.review"
            v-model="redirects[decisionKey(d)]"
            aria-label="改派成员"
            placeholder="选择成员"
            :options="deciders"
          />
          <Button
            v-if="!d.review"
            variant="outline"
            :disabled="!redirects[decisionKey(d)]"
            @click="run({ kind: 'redirect', id: d.id, to: redirects[decisionKey(d)] })"
            >改派</Button
          >
          <Button variant="ghost" @click="run({ kind: 'redirect', id: d.id, to: '' })">{{ d.review ? '撤回送验' : '撤回' }}</Button>
        </div>
      </div>
      <TaskProcessEntry v-if="timeline || hasRecords" :number="t.number" :attempts="t.attempts.length" :entries="t.log.length"
        @click="processOpen=true" />
      <details v-if="t.scope" ref="clausePanel" class="work-material" data-request="clauses" tabindex="-1"
        :open="targetRequest==='clauses' || (t.personal && t.scope.clauses.length <= 3)">
        <summary data-return-id="basis">验收依据
          <small role="status">
            {{ t.scope.clauses.length }} 条验收<template v-if="proofs.length"> · {{ proofs.length }} 条证据</template><template v-if="t.excerpts?.length"> · {{ t.excerpts.length }} 条摘要</template>
            <span v-if="evidencePreview?.summary"> · {{ evidencePreview.summary }}</span>
          </small>
        </summary>
        <WorkEvidencePreview v-if="previewing && source && !editing && recheck?.seen.size !== t.scope.clauses.length"
          ref="evidencePreview" :key="t.id" :task="t" :reader="source" :excluded="recheck?.seen"
          :page="previewPage" @refresh="emit('refreshPreview')" @clause="emit('clause', $event)" />
        <TaskClauseLink v-for="id in otherClauses" :key="id" :data-return-id="'clause:' + id" class="acb-jump" :code="id"
          :label="mayRead ? source?.acs.find((c) => c.id === id)?.title || '条款待核实' : '原版本待核实'"
          @click="emit('clause', id)" />
        <details v-if="proofs.length || t.excerpts?.length || (manage && !t.personal && observations.length)" :open="proofs.length === 1">
          <summary>证据与成果<small>{{ proofs.length || t.excerpts?.length ? (proofs.length + (t.excerpts?.length ?? 0)) + ' 条' :
            observations.some(o=>o.linkable) ? '可关联' : (observations.every(o => o.measured) ? '参考实测 ' : '参考记录 ')+observations.length+' 条' }}</small></summary>
          <div v-for="p in proofs" :key="p.id" class="acb-box">
            <b>{{ p.kind }} · {{ p.scenario }} · {{ p.actor }}</b
            >{{ p.combination }}
            <p>{{ p.action }} · {{ p.observation }}</p>
            <small>{{ localTime(p.at) }} · {{ p.limits || '仅限记录范围' }}</small>
            <button v-if="mayRead" class="accent" @click="emit('source', t.scope.spec, p.clauses[0], p.id)">在 Playbook 查证</button>
          </div>
          <p v-for="excerpt in t.excerpts" :key="excerpt.id">
            {{ excerpt.kind }} · {{ excerpt.combination }} · {{ excerpt.observation }} · 仅限共享摘要
          </p>
          <template v-if="manage && !t.personal">
            <div v-for="{proof:p,linkable,measured} in observations" :key="p.id">
              <button v-if="linkable" class="acb-jump" @click="run({kind:'evidence',proof:p})">
                关联 {{ p.scenario }} · {{ p.observation }}
              </button>
              <template v-else>
                <button class="acb-jump" @click="emit('source',t.scope.spec,p.clauses[0],p.id)">{{ measured ? '查看实测' : '查看原记录' }} · {{p.scenario}}</button>
                <small v-if="measured">仅供查阅，未计入本次实测通过。</small>
              </template>
            </div>
          </template>
        </details>
        <small v-else-if="!reviewGroups.length && (!evidencePreview?.represented.size || !!currentDelivery?.some(item=>item.notes.length))" class="acb-material">{{ problem || (!source ? '正在核实原件…' : !mayRead ? '原版材料暂不可核实' :
          currentDelivery?.some(item=>item.notes.length) ? '已有预验收记录，尚未关联规格证据。' : '暂无关联证据') }}</small>
        <details class="work-basis">
          <summary>原文与版本<small :title="t.scope.path">{{ t.scope.path.split('/').at(-1) }}</small></summary>
          <p>{{ t.scope.path }}</p>
          <code>{{ t.scope.version }}</code>
          <small v-for="c in t.scope.lines" :key="c.id">{{ c.id }} · 第 {{ c.line }} 行 {{ c.frRefs?.join('、') }}</small>
          <button v-if="mayRead" class="accent" @click="emit('source', t.scope.spec, t.scope.primary)">阅读原文</button>
        </details>
      </details>
      <details><summary>{{ isPrivatePlan(t) ? '计划说明' : '预期成果' }}</summary><p class="preserve">{{ t.product }}</p></details>
      <template v-if="manage && !ended">
        <details v-if="!t.personal && !delivering && (!solo || openHandoff)" ref="handoffPanel" :data-request="showDispatch ? undefined : 'handoff'" tabindex="-1" :open="!t.executor || (!!t.completion && t.stage==='待开始') || (!showDispatch && targetRequest === 'handoff')">
          <summary>配置与派发</summary>
          <div class="acb-box">
            <template v-if="canAttach">
              <label v-if="eligibleChannels.length">选择频道
                <SingleSelect v-model="bindChannel" aria-label="选择频道" :options="eligibleChannels.map(c => ({ value: c.id, label: c.name }))"
                  @update:model-value="candidate = ''" />
              </label>
              <small v-else>暂无可用助手，可改由人工接管。</small>
              <Button variant="outline" @click="emit('configureChannel')">配置频道</Button>
            </template>
            <SingleSelect
              v-model="candidate"
              aria-label="推荐助手"
              :placeholder="canAttach && !eligibleChannels.length ? '选择人工接管' : '查看推荐助手'"
              :options="[...choicesForBot, { value: 'human', label: '人工接管' }]"
            />
            <details v-if="candidate && candidate !== 'human' && choicesForBot.some(m => m.value === candidate)">
              <summary>查看职责、工程与技能</summary>
              <small>{{ choicesForBot.find(m => m.value === candidate)?.description }}</small>
            </details>
            <small v-if="t.canDispatch === false && t.executor && t.executor !== 'human' && t.stage === '待开始'">
              暂不能派发，请核对工作台、工程、助手及权限。
            </small>
            <Input v-if="!attaching" v-model="handoff" aria-label="交接说明" placeholder="交接说明、退出依据与剩余工作" />
            <Button
              v-if="last?.status === 'interrupted' && t.creator === board.actor"
              :disabled="!handoff.trim()"
              @click="run({ kind: 'verifyExit', job: last.job, reason: handoff })"
              >已核实退出和原结果</Button
            >
            <small v-if="last?.status === 'interrupted' && t.creator !== board.actor">请由发起人在原工作台核实退出。</small>
            <small v-if="last?.status === 'recoveryRequired'">请先在原工作台处理待恢复作业。</small>
            <small v-if="checkingDispatch" role="status">正在核对频道和助手…</small>
            <small v-if="dispatchIssue" role="alert">{{ dispatchIssue }}</small>
            <Button v-if="dispatchIssue" @click="emit('refresh'); checkRecipient()">刷新并核对</Button>
            <Button v-else-if="attaching" :disabled="checkingDispatch || !candidate || !choicesForBot.some(o => o.value === candidate && !o.disabled)" @click="attach">
              关联并预览，不发送
            </Button>
            <Button v-else :disabled="!candidate || !handoff.trim() || !!activeAttempt || hasPendingRequest(t)" @click="run({ kind: 'assign', executor: candidate, reason: handoff })"
              >{{ candidate === 'human' ? '确认人工接管' : '确认关联，不派发' }}</Button
            >
            <Button
              v-if="!t.dispatchRequest && t.executor && t.executor !== 'human' && channel && !t.remoteOrigin && t.creator === board.actor && t.stage === '待开始' && t.canDispatch !== false"
              :disabled="!!t.blocked"
              @click="emit('bot', 'dispatch')"
              >{{ t.completion ? '前往原频道授权隔离研发' : '核对本次授权，前往原频道' }} <ArrowRight
            /></Button>
            <BoardMember
              v-if="t.channel && channel && !t.blocked"
              :task="t"
              :team="team"
              :board="board"
              @changed="
                (id) => {
                  candidate = id
                  emit('refresh')
                }
              "
            />
            <RouterLink v-if="channel" class="accent" :to="{ path: '/bots', query: { conversation: channel.conversation } }"
              >管理频道与助手</RouterLink
            >
          </div>
        </details>
        <details v-if="!t.personal && team && !t.remoteOrigin && t.creator === board.actor">
          <summary>转问成员</summary>
          <div class="acb-box">
            <button v-if="t.question" class="accent" @click="forward = !forward">
              {{ forward ? '改为独立问题' : '转问原轮次问题' }}
            </button>
            <template v-if="t.question && forward"
              ><b>{{ t.question.question }}</b>
              <p>{{ t.question.options.join('、') }}</p>
              <small>仅回到原作业，不授予其他权限。</small></template
            >
            <Input v-else v-model="question" aria-label="转问问题" placeholder="需要决定的问题、影响和后果" />
            <Textarea v-if="!forward" v-model="options" aria-label="转问选项" placeholder="每行一个选项，至少两项" />
            <SingleSelect v-model="recipient" aria-label="答复人" placeholder="指定成员" :options="deciders" />
            <Button :disabled="(!forward && !question.trim()) || !recipient" @click="ask">转问</Button>
          </div>
        </details>
      </template>
      <div v-if="t.personal || parent" class="acb-line">
        <small>当前上级</small>
        <button v-if="parent" class="accent" @click="emit('open', parent.id)">#{{ parent.number }} · {{ parent.title }}</button>
        <span v-else>{{ t.parent ? '原位置不可用' : '顶层' }}</span><span class="grow"/>
        <button v-if="t.personal && manage && !delivering" class="accent" @click="emit('move')">调整上级</button>
      </div>
      <div v-if="kids.length">
        <b><ListChecks /> 子任务 {{ kids.filter((c) => c.result === '成功').length }} / {{ kids.length }} 完成</b>
        <div class="acb-line"><i v-for="k in kids" :key="k.id" :class="{ success: k.result === '成功' }" /></div>
        <button v-for="k in kids" :key="k.id" :data-child="k.id" class="acb-jump" @click="emit('open', k.id)">
          <span class="grow"><small>#{{ k.number }}</small>{{ k.title }}</span>
          <span class="acb-badge" :data-stage="workStatus(k)">{{ workStatus(k) }}</span><ChevronRight />
        </button>
      </div>
      <template v-if="manage && !ended">
        <BoardIntake v-if="adding && t.personal && mayRead" inline mode="建个人计划" :team="team" :board="board" :reader="source"
          :busy="busy || stale" :parent="t" :selected="[]" :drafts="drafts" :origin="t.id"
          @cancel="closeChild" @adjust="emit('child')" @create="(a,k) => emit('create',a,k)" />
        <button v-else-if="!solo" ref="childButton" class="acb-line accent self-start work-child" @click="addChild"><Plus />添加子任务</button>
      </template>
      <small v-if="unfinishedChildren && !ended" class="child-notice">
        {{ unfinishedChildren }} 项子任务尚未结束
      </small>
      <template v-if="t.scope">
        <details v-if="historyLinks.length" open>
          <summary>按原需求查现行条件<small>仅供查阅</small></summary>
          <small>以下链接按原需求和验收编号匹配。原任务范围、实测与签收保持不变。</small>
          <div v-for="link in historyLinks" :key="link.fr + ':' + link.original" class="acb-box">
            <strong>{{ link.fr }} · 原 {{ link.original }}</strong>
            <button v-for="item in link.clauses" :key="item.id" class="acb-jump"
              @click="emit('source', t.scope.spec, item.id)">
              <span class="grow"><small>{{ item.id }}</small>{{ item.title }}</span><ChevronRight />
            </button>
          </div>
        </details>
        <details v-if="manage && !t.personal && team && (!ended || t.result === '成功')"
          data-request="signoff" tabindex="-1" :open="targetRequest==='signoff' && !missing">
          <summary>送验指定分支</summary>
          <div class="acb-box">
            <small v-if="!eligible.length">缺少本版实测通过记录，请先核实证据。</small>
            <SingleSelect
              v-model="branch"
              aria-label="实测分支"
              placeholder="选择实测分支"
              :options="eligible.map((p) => ({ value: p.key, label: p.scenario + ' · ' + p.clauses.join('、') + ' · ' + p.combination }))"
            />
            <SingleSelect v-model="reviewer" aria-label="业务验收人" placeholder="指定业务验收人" :options="reviewers" />
            <Input v-model="uncovered" aria-label="未覆盖项" placeholder="未覆盖项" />
            <Textarea v-model="supplement" aria-label="增补材料" placeholder="增补材料" />
            <Button :disabled="!target || !uncovered.trim() || !reviewer || !!t.blocked" @click="sendReview">请验收此分支</Button>
          </div>
        </details>
      </template>
      <div v-if="last?.conversation && !last.cleared" class="acb-line">
        <button class="accent" @click="emit('bot', 'chat', last)"><Bot /> {{ last.actor }} · 原话题</button>
        <button class="accent" @click="emit('bot', 'research', last)"><BookOpen /> 调研与成果</button>
        <button v-if="canFindCollaboration" class="accent" :disabled="busy || stale" @click="emit('bot', 'collaboration', last)">
          <GitBranch />查本轮协作
        </button>
      </div>
      <small v-else-if="last">{{ last.cleared ? '原会话已清空或不可读' : '原件受限' }}，仅展示当前可查记录。</small>
      <div v-for="link in t.links" :key="link.finding + link.product" class="acb-box">
        <b>{{ link.active ? '已采用' : '已解除' }} · {{ link.finding.slice(0, 12) }} → {{ link.product.slice(0, 12) }}</b>
        <small v-for="(change, i) in link.changes" :key="i">{{ person(change.by) }} · {{ localTime(change.at) }} · {{ change.reason }}</small>
        <template v-if="t.owner === board.actor">
          <Input v-model="corrections[link.product + link.finding]" aria-label="更正依据" placeholder="更正依据" />
          <Button
            variant="outline"
            :disabled="!corrections[link.product + link.finding]?.trim()"
            @click="
              run({
                kind: 'correct',
                finding: link.finding,
                job: link.job,
                product: link.product,
                active: !link.active,
                reason: corrections[link.product + link.finding],
              })
            "
            >{{ link.active ? '解除采用' : '恢复采用' }}</Button
          >
        </template>
      </div>
      <template v-if="ended && manage && t.creator === board.actor && last?.status === 'interrupted'">
        <Input v-model="handoff" aria-label="退出依据" placeholder="退出依据与剩余工作" />
        <Button :disabled="!handoff.trim()" @click="run({ kind: 'verifyExit', job: last.job, reason: handoff })"
          >已核实退出和原结果</Button
        >
      </template>
      <Button
        v-if="team && !t.personal && t.creator === board.actor"
        variant="outline"
        @click="run({ kind: 'share', visible: !!t.hidden })"
        >{{ t.hidden ? '恢复共享' : '撤回共享' }}</Button
      >
    </fieldset>
    <ExecutionProcess v-if="processOpen && (timeline || hasRecords)" :key="[board.identity, t.id, t.scope?.version, timeline].join('|')"
      :board="board" :task="t" :timeline="timeline" :busy="busy || stale" @attempt="viewAttempt"
      @close="processOpen=false" @bot="processOpen=false; emit('executionBot', $event)" />
  </div>
</template>

<style scoped>
.question-index { display:grid; grid-template-columns:minmax(0,1fr); gap:2px; }
.question-index button { display:flex; min-height:32px; align-items:center; gap:8px; padding:5px 7px; text-align:start;
  color:var(--acb-ink); border-radius:6px; overflow-wrap:anywhere; background:var(--acb-paper); }
.question-index span, .question-index svg { flex:none; font-variant-numeric:tabular-nums; color:var(--acb-accent); }
.question-index svg { margin-left:auto; width:14px; height:14px; }
.question-index button:is([aria-current],:hover) { color:var(--acb-accent); }
.question-index button:focus-visible { outline:2px solid var(--acb-accent); }
@media (pointer:coarse),(width < 720px) { .question-index button { min-height:44px; } }
/* Keep task transitions and previously recorded results out of the form
   while entering evidence. Their own drafts and disclosure state survive. */
.work-detail:has(> .recheck.recording) > :is(.work-review, fieldset) { display:none; }
.work-material > details { padding-inline-start:12px; }
.work-heading { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.work-heading :deep(h3) { text-wrap: balance; }
.work-heading small { display: flex; gap: 6px; }
.work-heading code { margin-inline-start: auto; }
.work-heading dl { display: flex; flex-wrap: wrap; gap: 4px 20px; font-size: 12px; margin-block-end: 4px; }
.work-heading dl div { display: flex; gap: 7px; min-width: 0; }
.work-heading dt { color: var(--acb-muted); flex: none; }
.work-delivered { margin-inline-start: 0; font-variant-numeric: tabular-nums; }
.work-history { padding: 8px 10px; border-radius: 7px; background: var(--acb-tint); }
.work-primary { margin-block: 2px 4px; container:work-actions / inline-size; }
.work-primary > button[data-slot=button] { min-height: 32px; padding-inline: 11px; gap: 6px; font-size: 13px; }
.work-primary:empty { display: none; }
@container work-actions (width < 350px) {
  .work-primary:has(> button:nth-of-type(4)) > button[data-slot=button]:first-child { flex-basis:100%; }
  .work-primary > button[data-slot=button] { flex-grow:1; height:auto; max-width:100%; white-space:normal; }
}
@container work-actions (width < 320px) {
  .work-primary > button[data-slot=button] { flex-basis:0; min-width:0; padding-inline:6px; text-wrap:balance; }
}
.work-primary:has(.work-more):not(:has(> button[data-slot=button])) { margin-block:0 -6px; }
.work-material > summary { flex-wrap:wrap; row-gap:2px; }
.work-material > .evidence-preview { padding:0 0 6px 12px; }
.work-material > summary > small { text-align:end; text-wrap:balance; }
.work-material > summary > small span { white-space:normal; }
.work-material :is(.acb-material,.work-basis) { display:block; margin-block-start:8px; }
.work-material > .acb-material { margin:0; padding:2px 6px 6px; border:0; }
.work-material .work-basis { margin-inline-start:12px; }
.work-material .work-basis > summary { min-height:38px; font-size:13px; font-weight:500; }
.work-material .work-basis[open] { padding-block-end:6px; }
.work-material .work-basis :is(p,code) { overflow-wrap:anywhere; }
.work-more { margin-inline-start:auto; }
.work-child { min-height: 32px; gap: 6px; }
.work-detail > fieldset > details > summary, .work-review > summary {
  min-height: 40px;
  font-size: 14px;
  font-weight: 550;
}
.work-detail summary > small { margin-inline-start: auto; font-weight: 400; }
.work-review[data-request] { margin-block-start: 2px; scroll-margin-block-start: 0; }
.work-review > summary { flex-wrap: wrap; row-gap: 2px; }
.work-basis summary > small { max-width: 64%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.work-basis code { display: block; margin-block: 6px; font-size: 12px; color: var(--acb-muted); user-select: all; }
.work-basis small { line-height: 1.8; }
@media (width < 720px), (pointer: coarse) {
  .work-more { min-width: 44px; }
  .work-more, .work-primary > button[data-slot=button],
  .work-detail > fieldset > details > summary, .work-material .work-basis > summary, .work-review > summary { min-height: 44px; }
}
</style>
