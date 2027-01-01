<script setup lang="ts">
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { computed, nextTick, provide, reactive, ref, shallowRef, watch, watchPostEffect } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { useElementSize, useMediaQuery } from '@vueuse/core'
import { CloudOff, Maximize2, Minimize2, Ellipsis, Inbox, Users, RefreshCw, Plus, SlidersHorizontal, ArrowLeft, X, LockKeyhole, ArrowUpRight } from '@lucide/vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import DrawerTitle from './DrawerTitle.vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import CollaborationSettings from './CollaborationSettings.vue'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { dispatchBoardWork } from '../hooks/dispatchBoardWork'
import { isPrivatePlan, progressReceipt, workStatus, boardCombinations, type BoardAction, type Work, type Attempt, type ChannelSettings } from '@/services/acceptance-board'
import { ProjectForm } from '@/features/project-management'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { useProjectScope } from '@/hooks/useProjectScope'
import { canManage, remainingSelection, useBoard, useBoardRound, takeVerification, verifiedDelivery } from '@/features/acceptance-board'
import { choices, names, progress, removed } from '../schemas/board'
import ClauseActions from './ClauseActions.vue'
import BoardRows from './BoardRows.vue'
import ClauseWork from './ClauseWork.vue'
import ExecutionProcess from './ExecutionProcess.vue'
import { taskExecution } from '../hooks/taskExecution'
import ProgressDrawer from './ProgressDrawer.vue'
import type { ProgressJob } from '@yss/protocol/board-progress'
import { useBoardProgress } from '../hooks/useBoardProgress'
import { provideExperience } from '../hooks/useExperience'
import { recordMeasurement, submitTrial } from '../hooks/useRecheck'
import { canDelegate, inspectionSummary, recheckScope, readyToReview, finishForReview } from '../schemas/recheck'
import { controlRequest } from '@/features/acceptance-board'
import ProgressAction from './ProgressAction.vue'
import { editionActions, canReview, canRecord, progressLabel, promotableObservation, availableForVerification, verificationAction } from '../schemas/acceptance'
import { canResume, exiting, fullScope, currentReceipt, outcomeRows, inScope, selectedScope, requirementScope, type ProgressIntent, type ProgressPanel, type ProgressOperation } from '../schemas/delivery'
import type { IntakeSession, IntakeView } from '../hooks/useIntake'
import { takeBoardReturn, tripAccess, visitFromBoard, type BoardFrame, type ProgressDraft } from '../hooks/boardReturn'
import BoardIntake from './BoardIntake.vue'
import BoardWork from './BoardWork.vue'
import WorkPane from './WorkPane.vue'
import ScopeCorrection from './ScopeCorrection.vue'
import PlanDestination from './PlanDestination.vue'
import { readSpec, type Reader } from '@/services/spec-reader'
import { ApiError, apiRequest, dshReadOnlyView } from '@/services/workbench'
import './board.css'
import './guidance.css'

const props = defineProps<{
  view: string
  active: boolean
  reading?: { doc: Reader; clause: string; requirement: boolean; team: string }
}>()
const navigation = ref<HTMLElement>()
const { width: navigationWidth } = useElementSize(navigation)
const route = useRoute()
const router = useRouter()
const team = computed(() => props.reading?.team ?? (typeof route.query.team === 'string' ? route.query.team : ''))
const { projectId } = useProjectScope()
const { data, reader, spec, version, busy, writing, error, readError, epoch, draftEpoch, refresh, run, uncertain, retry, configure, replies, carryReplies } = useBoard(
  () => team.value,
  () => props.active,
  !!props.reading,
  () => !team.value && (props.view === 'scope' || props.view==='board') ? projectId.value : undefined,
)
// A clause link is tied to the named manuscript. A missing or changed
// version stays unmatched in the view, even if another Spec is available.
watch([()=>data.value?.identity,()=>route.query.boardSpec,()=>props.view],()=>{
  const id=route.query.boardSpec
  if (props.reading || !['board','team'].includes(props.view) || typeof id!=='string') return
  if (data.value?.specs.some(s=>s.id===id && (team.value || !projectId.value || s.project===projectId.value))) spec.value=id
})
const dispatching = ref(false)
async function dispatch(t:Work) {
  const b = data.value
  if (!b || dispatching.value || writing.value || !t.dispatchRequest || uncertain.value) return
  dispatching.value = true
  error.value = ''
  const group = team.value
  const same = () => b.identity === data.value?.identity && group === team.value &&
    data.value?.tasks.some(w=>w.id===t.id && w.revision===t.revision && w.dispatchRequest===t.dispatchRequest)
  try {
    await dispatchBoardWork(b,t,group,()=>!!same())
  } catch (e) {
    if (same()) error.value = '任务已保留。' + (e instanceof Error ? e.message : '请核对原请求。')
  } finally {
    dispatching.value = false
    await refresh()
  }
}
const additional = shallowRef<Work[]>([])
const partial = ref(false)
const linking = ref(false)
let linkedScope = ''
const contextBoard = computed(() => data.value && {...data.value,related:additional.value})
watch([data,reader,team,()=>props.reading?.doc,()=>props.view], async ([snapshot,current,group,reading,view],_,onCleanup)=>{
  const doc = reading ?? current
  const controller = new AbortController()
  onCleanup(()=>controller.abort())
  const scopeKey = snapshot?.teams.length && doc?.version && (reading || view==='scope')
    ? JSON.stringify([snapshot.identity, snapshot.actor, snapshot.teams, group, doc.specId, doc.version]) : ''
  if (!scopeKey || scopeKey !== linkedScope) additional.value = []
  linkedScope = scopeKey
  linking.value = false
  partial.value = !!snapshot?.notice
  if (!scopeKey || !snapshot || !doc?.version) return
  linking.value = true
  try {
    const cross = await apiRequest<{identity:string;tasks:Work[];partial:boolean}>(
      '/api/acceptance-board/related?'+new URLSearchParams({spec:doc.specId,team:group,version:doc.version}),
      {signal:controller.signal})
    if (controller.signal.aborted) return
    additional.value = cross.identity===snapshot.identity ? cross.tasks : []
    partial.value = cross.partial || cross.identity!==snapshot.identity
  } catch {
    if (!controller.signal.aborted) {
      additional.value = []
      partial.value = true
    }
  }
  finally { if (!controller.signal.aborted) linking.value = false }
})
const selected = ref<string[]>([])
const outsideIds = computed(() => props.reading || single.value ? [] : rows.value?.outsideIds() ?? [])
const feedback = ref('')
watch(() => props.view, () => { feedback.value = '' })
function keepIntake() {
  close()
  feedback.value = '已在本次会话暂存，从相同入口可恢复。未新建任务或发送消息。'
}
function configureChannel() {
  showSettings()
}
const readingIds = computed(() => {
  const entry = props.reading
  if (!entry) return []
  return progress([],entry.doc).filter(({valid,c}) => valid &&
    (entry.requirement ? c.frRefs?.includes(entry.clause) : c.id === entry.clause)).map(({c}) => c.id)
})
const readable = computed(() => props.reading?.doc.version && !readError.value &&
  data.value?.specs.some(s => s.id === props.reading?.doc.specId))
function startReading(next: string) {
  if (!props.reading || !readable.value || !readingIds.value.length || !canWrite.value || mode.value) return
  selected.value = [...readingIds.value]
  compose(next)
}
watch(() => props.reading?.clause, () => {
  if (mode.value) close()
})
const single = ref<string>()
// An ambiguous response can be resolved after the original sheet was closed.
let batchCreation: string | undefined
function startSingle(next: string, id: string) {
  const plan = props.view === 'inbox' && next === '建个人计划'
  if (mode.value || (props.view !== 'scope' && !plan) || !canWrite.value || !reader.value?.acs.some(c => c.id === id && !removed(c))) return
  single.value = id
  compose(next)
}
const project = ref('')
const drafts = reactive(new Map<string, IntakeSession>())
// This map belongs only to this authorised board. Carry it on the same
// in-memory return trip as the intake drafts, never in history or storage.
const progressDrafts = reactive(new Map<string, ProgressDraft>())
function pruneProgress() {
  const b = data.value
  if (!b) return
  for (const id of progressDrafts.keys()) {
    const t = b.tasks.find(w => w.id === id)
    if (!t || t.hidden || !canManage(t, b) || (t.scope && !b.specs.some(s => s.id === t.scope?.spec)))
      progressDrafts.delete(id)
  }
}
watch(data, pruneProgress)
const intake = ref<InstanceType<typeof BoardIntake>>()
const correction = ref<InstanceType<typeof ScopeCorrection>>()
const preparing = computed(() => mode.value === '准备 Bot 草稿' && intake.value?.brief !== false)
function forgetRegistration(key: string) {
  for (const [id, session] of drafts) {
    for (const [purpose, copy] of session.transfers)
      if (copy.draft.key === key) session.transfers.delete(purpose)
    if ([...session.drafts.values()].some(d => d.key === key)) drafts.delete(id)
  }
}
async function checkRequest() {
  const cmd = uncertain.value
  const panel = progressPanel.value
  const id = await retry()
  if (cmd?.action.kind==='resumeSelf' || (cmd?.action.kind==='create' && cmd.action.startSelf)) void refreshFinding()
  if (id && cmd?.action.kind === 'finding') {
    await findingSaved(cmd.action,id,panel)
  }
  if (id && cmd?.action.kind === 'stage') await stageSaved(id)
  if (id && cmd?.action.kind === 'create') finishCreate(id, cmd.action, cmd.key)
  else if (id && ((cmd?.action.kind === 'move' && mode.value === '调整上级') ||
    (cmd?.action.kind === 'bind' && mode.value === '更正范围'))) returnToParent()
}
const mode = ref('')
const nonce = ref(0)
const taskId = ref('')
const expanded = ref(false)
const wide = useMediaQuery('(min-width: 1000px)')
const showContext = computed(() => mode.value === 'task' && wide.value && expanded.value)
function priorPage() {
  const { back, fromBot, fromChannel, fromClause } = window.history.state ?? {}
  if (props.reading || typeof back !== 'string' || route.path !== '/tasks') return
  if (fromChannel && back.startsWith('/bots?')) return '返回原频道'
  if (fromBot && (back === '/bots' || back.startsWith('/bots?'))) return '返回 Bot 总览'
  if (fromClause && back.startsWith('/specs/')) return '返回原条款'
}
const target = ref('')
const clauseId = ref('')
const focus = ref<HTMLElement>()
const observing=shallowRef<{identity:string;task:string;spec:string;version:string}>()
function hasTimeline(t: Work) {
  return !!t.scope && !team.value && !dshReadOnlyView.value && !t.hidden && !t.personal && !t.remoteOrigin && !t.originLink && !t.shared
}
const observedTask = computed(() => {
  const row = observing.value
  if (!row || !props.active || row.identity !== data.value?.identity) return
  return data.value.tasks.find(t => t.id === row.task && hasTimeline(t) &&
    t.scope?.spec === row.spec && t.scope.version === row.version)
})
provide(taskExecution, {
  available: t => hasTimeline(t) && !!data.value?.tasks.some(w => w.id === t.id && hasTimeline(w) &&
    w.scope?.spec === t.scope?.spec && w.scope?.version === t.scope?.version),
  show(t, trigger) {
    if (!data.value || !t.scope) return
    if (!mode.value && trigger instanceof HTMLElement) focus.value = trigger
    observing.value = { identity: data.value.identity, task: t.id, spec: t.scope.spec, version: t.scope.version }
  },
})
function viewObservedAttempt(attempt: Attempt, action: 'record' | 'collaboration') {
  const current = observedTask.value
  if (!current) return
  observing.value = undefined
  bot(action, attempt, current)
}
watch([team,()=>data.value?.identity,()=>props.active,()=>props.view],()=>{observing.value=undefined})
function executionJob(job:{conversation:string;job:string}, taskId?:string) {
  const board=taskId ?? observedTask.value?.id
  observing.value=undefined
  if (board) visit({path:'/bots',query:{conversation:job.conversation,round:job.job,board,record:'trace'}},route.fullPath)
}
const work = ref<InstanceType<typeof BoardWork>>()
const canWrite = computed(() => !!data.value?.members.some(m => m.id === data.value?.actor && m.roles.includes('manage')))
const deliverySource = computed(() => props.reading?.doc ?? reader.value)
const progressPanel = shallowRef<ProgressPanel>()
const progressDrawer = ref<InstanceType<typeof ProgressDrawer>>()
const progressMode = 'Bot 推进'
// A task may belong to another Spec. Look up its ledger without changing the user's page or selection.
const origin = computed(() => mode.value === progressMode ? progressPanel.value?.origin : undefined)
const deliveryEnabled = computed(() => props.active && !team.value && !version.value && !!data.value &&
  !!deliverySource.value?.version && !readError.value && (!props.reading || !!readable.value))
const { view: delivery, reading: readingProgress, pending: advancing, notice: commandError, problem: deliveryError, read: readDelivery, refreshFinding, submit: sendDelivery } =
  useBoardProgress(() => {
    const doc = deliverySource.value
    if (origin.value && props.active && !team.value && data.value && !readError.value)
      return { identity:data.value.identity, ...origin.value }
    if (deliveryEnabled.value && doc?.version && data.value)
      return { identity:data.value.identity, spec:doc.specId, version:doc.version }
  }, refresh)
const pageDelivery = computed(() => origin.value ? undefined : delivery.value)
const deliveryBusy = computed(() => advancing.value || writing.value || !!uncertain.value || dispatching.value)
const deliveryRows = computed(() => deliverySource.value && contextBoard.value
  ? outcomeRows(progress([...contextBoard.value.tasks,...additional.value], deliverySource.value), pageDelivery.value?.runs, pageDelivery.value?.inspection) : [])
const readingScope = computed(() => props.reading?.requirement ? requirementScope(props.reading.clause) : selectedScope(readingIds.value))
const readingRows = computed(() => deliveryRows.value.filter(row => inScope(row,readingScope.value) && row.valid))
const readingWork = computed(()=>{
  const visible=new Map<string,Work>()
  for (const row of readingRows.value) for (const t of row.work) {
    const origin=t.originLink
    visible.set(JSON.stringify(origin?[origin.team,origin.task]:[team.value,t.id]),t)
  }
  return [...visible.values()]
})
function openReadingBoard() {
  const r=props.reading
  if (!r || !readable.value || !readingIds.value.length || !r.doc.version) return
  void router.push({path:'/tasks',query:{view:'board',team:r.team||undefined,
    boardSpec:r.doc.specId,boardVersion:r.doc.version,boardClause:r.clause,boardKind:r.requirement?'fr':'ac'},
    state:{fromClause:true}})
}
const readingPassed = computed(() => readingRows.value.filter(row => row.outcome === '已通过').length)
const channelLabel = computed(()=>{
  const context=pageDelivery.value
  if (!context) return ''
  const ids=new Set(context.runs.map(r=>r.config?.reviewChannel).filter(Boolean))
  if (!ids.size && context.config?.reviewChannel) ids.add(context.config.reviewChannel)
  if (ids.size>1) return ids.size+' 个协作频道'
  const [id]=ids
  if (!id) return ''
  return data.value?.channels.find(c=>c.id===id)?.name || context.options.flatMap(p=>p.channels).find(c=>c.id===id)?.name
})
const readingActions = computed(() => pageDelivery.value && editionActions(readingRows.value,pageDelivery.value,false,readingScope.value.requirement))
const currentClause = computed(() => detailReader.value?.specId === deliverySource.value?.specId &&
  detailReader.value?.version === deliverySource.value?.version ? deliveryRows.value.find(row => row.c.id === clauseId.value) : undefined)
const currentRun = computed(() => currentClause.value?.run)
const freshClause = computed(() => currentClause.value && availableForVerification(currentClause.value,
  pageDelivery.value?.inspection?.find(item => item.clause===clauseId.value)))
const pauseReceipt = ref<{stop:boolean; ids:string[]}>()
const handoff = computed(() => {
  if (!pauseReceipt.value) return feedback.value
  const {stop,ids} = pauseReceipt.value
  const list = delivery.value?.runs.filter(r => ids.includes(r.id)) ?? []
  if (list.length!==ids.length || list.some(r => r.phase!==(stop ? 'stopped':'paused'))) return ''
  if (list.some(exiting)) return '已停止派发，正在确认作业退出'
  return (stop ? '已停止 ' : '已暂停 ') + list.length + ' 条'
})
const acceptedClause = ref('')
watch([() => reader.value?.specId, () => reader.value?.version, draftEpoch], () => { acceptedClause.value = '' })
watch(feedback, value => { pauseReceipt.value=undefined; if (!value) acceptedClause.value = '' }, {flush:'sync'})
const deliveryHint = computed(() => commandError.value || deliveryError.value || delivery.value?.notice)
function deliverySheet(panel:ProgressPanel) {
  if (origin.value && panel.mode !== 'scope') panel.origin ??= origin.value
  if (mode.value !== progressMode || panel.mode !== progressPanel.value?.mode) show(progressMode)
  progressPanel.value = panel
}
async function executeDelivery(operation:ProgressOperation, fromRow=false) {
  if (!canWrite.value || (!origin.value && !deliveryEnabled.value) || deliveryBusy.value ||
      (origin.value && ['auto','start','prepare','withdraw'].includes(operation.action))) return
  feedback.value = ''
  const association = operation.action==='associate' ? progressDrawer.value?.snapshot() : undefined
  const doc = deliverySource.value
  const identity = data.value?.identity
  const filling = operation.action==='resume' && progressPanel.value?.mode==='gap' && mode.value===progressMode
  const submitted = await sendDelivery(operation)
  if (!submitted || !delivery.value) return
  if (operation.action==='associate') {
    if (association && doc && identity) await restoreProjects(association,doc,identity)
    feedback.value = '已关联所选工程，请核对验收分工。未派发任务。'
    return
  }
  const accepted = new Set(delivery.value.accepted)
  if (operation.action === 'review') {
    if (operation.review?.decision === 'feedback') {
      feedback.value = '已记录体验反馈，未重新执行，签收状态不变。'
      return
    }
    const use = operation.review?.decision === 'use'
    const label = use ? '已采信 ' : operation.review?.decision === 'recheck' ? '已列为待补验 ' : '已撤回采信 '
    feedback.value = label+accepted.size+' 条实测。未派发任务，签收状态不变。'
    if (use) selected.value = remainingSelection(selected.value, [...accepted])
    return
  }
  if (['auto','start','prepare'].includes(operation.action) && !props.reading) {
    selected.value = remainingSelection(selected.value,[...accepted,...(delivery.value.retained ?? [])],fromRow)
  }
  if (mode.value === progressMode && progressPanel.value?.mode !== 'runs') returnToParent()
  if (operation.action === 'auto' && mode.value === '交办任务' && accepted.size) close()
  if (['auto','start'].includes(operation.action) && accepted.size && !props.reading && !origin.value) {
    if (accepted.size===1) acceptedClause.value = [...accepted][0]
  }
  const receipt = progressReceipt(delivery.value, true)
  feedback.value = ({
    auto:receipt,
    prepare:props.reading || props.view!=='scope' || !operation.verificationOnly ?
      '已保留 '+accepted.size+' 条 · 未派发' : '',
    withdraw:'已撤回 '+accepted.size+' 条 · 原任务和证据保留',
    start:delivery.value.skipped?.length ? receipt : accepted.size ? '已登记 '+accepted.size+' 条' : '无新增委托，请核对执行记录。',
    pause:'已暂停派发', stop:'已撤销委托',
    resume:delivery.value.skipped?.length || !accepted.size ? receipt :
      filling ? '已提交 '+accepted.size+' 条补验，可在执行记录查看进度。' : operation.currentTargets ? accepted.size+' 条已接续，原任务和证据已保留。' : '已继续 '+accepted.size+' 条', configure:operation.saveProduct?'已保存产品偏好，未授权新工作。':'已保存本版设置，未授权新工作。',
  })[operation.action]
  if ((operation.action==='pause' || operation.action==='stop') && operation.runs)
    pauseReceipt.value = {stop:operation.action==='stop', ids:operation.runs}
}
// A channel receipt can navigate to its exact spec. History, URL state and
// restored drafts never authorize a progress command.
const receiptSpec = window.history.state?.progressSpec
if (!props.reading && !team.value && typeof receiptSpec === 'string' && receiptSpec) {
  watch(data, snapshot => {
    if (snapshot?.specs.some(s => s.id === receiptSpec && s.project === projectId.value)) spec.value = receiptSpec
  }, {once:true})
}
let verification = props.reading ? undefined : takeVerification(window.history.state?.verificationPreview)
watch([data,reader,delivery,readError,deliveryError,team], () => {
  const target = verification
  if (!target || !data.value) return
  if (team.value || data.value.identity !== target.identity || !data.value.specs.some(s=>s.id===target.spec)) {
    verification = undefined
    error.value = '原规格或访问权限已变化。'
    return
  }
  if (spec.value !== target.spec) {
    spec.value = target.spec
    return
  }
  if (readError.value || deliveryError.value) { verification = undefined; return }
  if (!delivery.value || reader.value?.specId !== target.spec) return
  verification = undefined
  if (reader.value.version !== target.version) {
    error.value = '原规格已换版，请重新核对验收条件。'
    return
  }
  const scope = target.requirement ? requirementScope(target.id) : selectedScope([target.id])
  const first = deliveryRows.value.find(row => row.valid && inScope(row,scope))
  if (!first) { error.value = '本版没有可核实的关联验收条件。'; return }
  rows.value?.locate(first.c.id)
  deliverySheet({mode:'scope',scope,verificationOnly:true,revision:delivery.value.preparation?.revision})
}, {flush:'post'})
const pendingPreparation = shallowRef<{spec:string;version:string;identity:string}>()
watch([spec, delivery, deliveryError, readError, team, () => data.value?.identity], () => {
  const expected = pendingPreparation.value
  if (!expected) return
  if (expected.spec !== spec.value || expected.identity !== data.value?.identity || team.value || readError.value || deliveryError.value) {
    pendingPreparation.value = undefined
    return
  }
  if (!delivery.value || reader.value?.specId !== expected.spec) return
  pendingPreparation.value = undefined
  const request = delivery.value.preparation
  if (reader.value.version !== expected.version || !request) {
    feedback.value = '原准备清单或规格已变化，请查看当前范围。'
    return
  }
  deliverySheet({mode:'prepare',scope:selectedScope(request.clauses),revision:request.revision})
})
// Work on the rendered task only. A filter, stale view or newer decision must
// never expand a confirmation to other conditions, tasks or editions.
provideExperience(() => {
  const doc = deliverySource.value
  if (canWrite.value && deliveryEnabled.value && !origin.value && doc?.version && data.value)
    return { identity:data.value.identity, spec:doc.specId, version:doc.version }
})
provide(submitTrial, async (id, trial) => {
  const own = data.value?.tasks.find(t => t.id === id)
  const checks = 'checks' in trial ? trial.checks : [trial.check]
  const groups = pageDelivery.value?.rechecks?.filter(g => g.task===id && g.revision===own?.revision)
  if (!own || deliveryBusy.value || !canWrite.value || !deliveryEnabled.value || origin.value ||
      !checks.length || !checks.every(({clause,token}) => groups?.some(g =>
        g.checks.some(c => c.clause===clause && c.trial?.token===token))))
    return '本次范围已更新，请查看最新结果。'
  if (trial.kind==='confirm') {
    if (progressDrafts.has(id)) return '上次的状态说明尚未提交，请在任务中保存或放弃草稿。'
    if (data.value?.tasks.some(t => t.parent===id && t.stage!=='已结束')) return '请先完成这个任务下的子任务。'
  }
  feedback.value = ''
  if (!await sendDelivery({action:'trial',trial}) || !pageDelivery.value)
    return commandError.value || '暂时没有收到结果，请刷新查看。'
  const returned = pageDelivery.value.accepted
  if (!returned || checks.some(c=>!returned.includes(c.clause))) return '未收到完整结果，请刷新查看。'
  if (trial.kind==='confirm') {
    const task = data.value?.tasks.find(t=>t.id===id)
    if (task?.stage!=='已结束' || task.result!=='成功' ||
        !checks.every(c=>pageDelivery.value?.inspection?.some(i=>i.clause===c.clause && (i.reviewedAt || i.experience?.measuredAt))))
      return '任务或实测已变化，请刷新核对当前进度。'
    if (taskId.value===id) { target.value=''; nonce.value++ }
    selected.value=remainingSelection(selected.value,returned)
    const pending=pageDelivery.value.inspection?.filter(i=>i.experience && !i.experience.recorded &&
      checks.some(c=>c.clause===i.clause)) ?? []
    feedback.value='任务 #'+task.number+' 已完成，'+checks.length+' 条实测已确认。'+
      (pending.length ? '另有 '+pending.length+' 条等待'+[...new Set(pending.map(i=>i.experience!.role))].join('、')+'体验。' : '')
  }
})
// Both the requirement and its task use the same command. Return the actual
// acknowledgement so an unsuccessful save never advances the active test.
provide(recordMeasurement, async (measurement, visible) => {
  const group = pageDelivery.value?.rechecks?.find(group => group.checks.some(c =>
    c.clause === measurement.clause && c.capture?.token === measurement.token))
  if (deliveryBusy.value || !canWrite.value || !deliveryEnabled.value || origin.value || !group)
    return '实测范围有变化，请重新检查。'
  feedback.value = ''
  const saved = await sendDelivery({ action:'measure', measurement })
  if (!saved || !pageDelivery.value) {
    const message = commandError.value || '未收到保存结果，请检查新结果后再操作。'
    // The visible form owns its validation error. If it closed during the
    // request, retain the board notice so a missing receipt is still visible.
    if (visible()) commandError.value = ''
    return message
  }
  if (!mode.value && measurement.result === 'passed' && selected.value.includes(measurement.clause))
    selected.value = remainingSelection(selected.value, [measurement.clause])
  const current = data.value?.tasks.find(t => t.id === group.task && t.revision === group.revision)
  const summary = current?.scope?.clauses.length ?
    '任务 #' + current.number + '，' + inspectionSummary(pageDelivery.value, current.scope.clauses) : ''
  feedback.value = measurement.result === 'failed' ?
    '已保存 ' + measurement.clause + ' 的未通过记录，修复后可在原任务复验。' :
    '已保存 ' + measurement.clause + ' 的实测。' + summary
})
async function refreshNotice() {
  commandError.value = ''
  await Promise.all([refreshFinding(), refresh()])
}
async function checkResults(ids: string[]) {
  const doc = deliverySource.value
  const identity = data.value?.identity
  if (!doc || !ids.length || origin.value) return
  feedback.value = ''
  await Promise.all([refresh(), refreshFinding()])
  if (!pageDelivery.value || deliveryError.value || readError.value || identity !== data.value?.identity ||
      deliverySource.value?.specId !== doc.specId || deliverySource.value.version !== doc.version) return
  feedback.value = '已检查当前版本，' + inspectionSummary(pageDelivery.value, ids)
}
function progressIntent(intent: ProgressIntent) {
  if (deliveryBusy.value || !props.active || team.value || !data.value || readError.value) return
  if (intent.action === 'otherPreparation') {
    if (!canWrite.value || !delivery.value?.otherPreparations?.some(p => p.spec === intent.spec && p.version === intent.version)) return
    pendingPreparation.value = {spec:intent.spec, version:intent.version, identity:data.value.identity}
    spec.value = intent.spec
    return
  }
  if (intent.action === 'original') {
    const own = data.value.tasks.find(t => t.id === intent.task && !t.hidden && !t.unsynced)
    const item = own?.delivery?.find(r => r.run === intent.run && r.version === own.scope?.version)
    if (!own?.scope || !item || !currentReceipt(own, item.version, deliverySource.value)) {
      error.value = '原版无法核实，请查看任务记录。'
      return
    }
    const { spec, version } = own.scope
    if (intent.group?.length) {
      const inGroup = new Set(intent.group)
      const items = data.value.tasks.filter(t => t.scope?.spec===spec && currentReceipt(t, version, deliverySource.value))
        .flatMap(t => t.delivery ?? []).filter(d => d.version===version && inGroup.has(d.run) &&
          d.status==='blocked' && d.reason?.trim() === item.reason?.trim())
      if (!items.length || items.length !== inGroup.size) return
      return deliverySheet({mode:'scope',runs:items.map(d=>d.run),scope:selectedScope(items.map(d=>d.clause)),origin:{spec,version}})
    }
    return deliverySheet({mode:'runs',runs:[item.run],scope:selectedScope([item.clause]),origin:{spec,version}})
  }
  if ((!deliveryEnabled.value && !origin.value) || (!canWrite.value && intent.action !== 'history')) return
  commandError.value = ''
  const snapshot = delivery.value
  if (!snapshot) return
  if (intent.action === 'scenarios') {
    if (mode.value || linking.value || origin.value || !intent.checks.length ||
        !intent.checks.every(c=>snapshot.inspection?.some(i=>i.clause===c.clause && i.scenarioToken===c.token))) {
      commandError.value = '本次验证范围已变化，请核对当前需求。'
      return
    }
    feedback.value = ''
    void sendDelivery({action:'trial',trial:{kind:'start',requirement:intent.requirement,checks:intent.checks}})
    return
  }
  if (intent.action === 'finishReview') {
    const own = data.value.tasks.find(task => task.id === intent.task)
    if (mode.value || origin.value || !own || own.revision !== intent.revision ||
        own.scope?.spec !== deliverySource.value?.specId || own.scope?.version !== deliverySource.value?.version ||
        !readyToReview(own, data.value, snapshot)) {
      commandError.value = '任务或实测已更新，请检查当前范围。'
      return
    }
    open(own.id)
    if (progressDrafts.has(own.id)) {
      feedback.value = '上次的状态说明尚未提交，请在任务中处理。'
      return
    }
    return void action(finishForReview, own)
  }
  if (intent.action === 'checkResults') return void checkResults(intent.clauses)
  if (intent.action === 'recheck') {
    const { clauses, requirement } = intent
    const receiver = snapshot.receiver
    const scope = !origin.value && deliverySource.value &&
      recheckScope(deliverySource.value, snapshot, data.value.tasks, new Set(clauses))
    if (!scope || !receiver || scope.ids.length !== clauses.length || !canDelegate(scope, receiver)) {
      commandError.value = '复验范围或助手已变化，请检查新结果。'
      return
    }
    const tokens = Object.fromEntries(scope.affected.flatMap(({ group, checks }) =>
      checks.map(({ ac }) => [ac.id, group.token])))
    return void executeDelivery({action:'auto', scope:selectedScope(clauses, requirement), verificationOnly:true,
      recheck:{...receiver, tokens}, revision:snapshot.preparation?.revision})
  }
  if (intent.action === 'channel') return deliveryChannel(deliverySource.value?.projectId ?? '')
  if (intent.action === 'self') {
    if (origin.value || linking.value || mode.value || !intent.clauses.length || intent.clauses.length>200 ||
        intent.clauses.some(id => outsideIds.value.includes(id))) return
    if (!intent.resume) {
      if (intent.single) single.value=intent.clauses[0]
      beginSelf(intent.clauses,false,true,false,intent.requirement)
      if (!mode.value) single.value=undefined
      return
    }
    const work = data.value.tasks.find(t => t.id===intent.resume)
    if (!work?.canResumeSelf || !work.scope || work.scope.spec!==deliverySource.value?.specId ||
        work.scope.version!==deliverySource.value?.version || work.scope.clauses.length!==intent.clauses.length ||
        work.delivery?.length || !intent.clauses.every(id=>work.scope!.clauses.includes(id))) {
      error.value = '原任务已变化，请核对本人任务。'
      return
    }
    if (intent.single) single.value=intent.clauses[0]
    open(work.id)
    void action({kind:'resumeSelf'},work)
    return
  }
  if ('scope' in intent) {
    const {scope, action} = intent
    const revision = snapshot.preparation?.revision
    if (action === 'auto' || action === 'retain') {
      const rows = deliveryRows.value.filter(row => row.valid && inScope(row, scope))
      if (!rows.length || (scope.kind === 'selected' && rows.length !== new Set(scope.clauses).size)) {
        error.value = '所选验收条件已变化，请核对当前规格。'
        return
      }
      void executeDelivery(action==='retain' ? {action:'prepare',scope,revision,verificationOnly:true}
        : {action,scope,revision,verificationOnly:intent.verificationOnly},intent.single)
      return
    }
    const {initial, outside} = intent
    deliverySheet({mode:action==='configure'?'setup':action==='prepare'?'prepare':'scope',scope,initial,outside,revision})
    return
  }
  const runs = snapshot.runs.filter(r => intent.runs.includes(r.id))
  if (runs.length !== intent.runs.length || !runs.length) return
  const tokens = Object.fromEntries(runs.map(r=>[r.id,r.token ?? '']))
  if (intent.action!=='history' && runs.some(r=>!r.token)) {
    commandError.value = '执行凭证缺失，请刷新执行记录。'
    return
  }
  if (intent.action === 'renew' || intent.action === 'finding' || intent.action === 'gap') {
    const task = data.value.tasks.find(t=>t.id===runs[0].task)
    if (intent.action==='finding' && (runs.length!==1 || !canRecord(runs[0],task))) return
    if (intent.action!=='finding' && !canReview(intent.action,runs,data.value.tasks)) {
      commandError.value = '验收范围已变化，请核对最新记录。'
      void readDelivery()
      return
    }
    const panel:ProgressPanel = {mode:intent.action, runs:intent.runs, tokens, scope:selectedScope(runs.map(r=>r.clause)),
      currentTargets:intent.action==='finding' ? undefined : Object.fromEntries(runs.map(r=>[r.id,intent.action==='gap' ? r.currentTarget! : r.renewal!.token!])),
      taskRevision:task?.revision}
    if (intent.action==='finding' && intent.promote) {
      const saved = promotableObservation(runs[0],task)
      if (mode.value || props.reading || props.view!=='scope' || !task?.scope || task.scope.spec!==reader.value?.specId ||
          task.scope.version!==reader.value?.version || !saved || saved.revision!==intent.promote.revision ||
          saved.token!==intent.promote.token || saved.observation!==intent.promote.observation) {
        error.value = '任务或实测已变化，请核对最新记录。'
        return
      }
      return void recordFinding(saved.observation,'counterexample',panel)
    }
    return deliverySheet(panel)
  }
  if (intent.action === 'resume' && runs.every(r => r.config?.automatic)) {
    if (!runs.every(canResume)) {
      commandError.value = '原作业尚未结束或进度已变化，请刷新执行记录。'
      return
    }
    const request=controlRequest('resume',runs)
    if (request) void executeDelivery(request)
    return
  }
  if (intent.action === 'pause') {
    const request = controlRequest('pause',runs)
    if (request) void executeDelivery(request)
    return
  }
  deliverySheet({mode:intent.action==='history'?'runs':intent.action, runs:intent.runs, tokens, scope:selectedScope(runs.map(r=>r.clause))})
}
async function recordFinding(observation:string, category:'observation'|'counterexample', inline?:ProgressPanel) {
  const panel = inline ?? progressPanel.value
  const item = delivery.value?.runs.find(r=>r.id===panel?.runs?.[0])
  const task = data.value?.tasks.find(t=>t.id===item?.task)
  if (deliveryBusy.value || !canWrite.value || team.value || panel?.mode!=='finding') return
  if (!item || !task?.scope || !canRecord(item,task) || item.token!==panel.tokens?.[item.id] ||
      task.revision!==panel.taskRevision) {
    error.value = '验收条件或任务已变化，请返回重新核对。'
    return
  }
  feedback.value = ''
  const command = {kind:'finding' as const,version:task.scope.version,run:item.id,clause:item.clause,observation,category}
  const id = await run(command,task)
  if (id) await findingSaved(command,id,inline ? undefined : panel)
}
async function findingSaved(command:Extract<BoardAction,{kind:'finding'}>, id:string, panel?:ProgressPanel) {
  const current = () => props.active && !team.value && progressPanel.value===panel &&
    data.value?.tasks.find(t=>t.id===id && t.scope?.version===command.version)
  if (!current()) return
  const counter = command.category==='counterexample'
  // A saved observation already belongs to the task. Refresh the confirmation
  // tokens in the background. A hold must be read back before navigating to it.
  if (counter) await refreshFinding()
  const task = current()
  if (!task) return
  // Stay in nested task and evidence views. Only follow a direct save on this edition's results.
  if (!props.reading && props.view==='scope' && !stack.value.length && (!mode.value || panel?.mode==='finding') &&
    task.scope?.spec===reader.value?.specId && command.version===reader.value?.version) {
    const saved = await rows.value?.showFinding(command.run,counter)
    if (!current()) return
    if (saved) {
      if (panel) focus.value = saved
      else saved.focus({preventScroll:true})
      saved.scrollIntoView({block:'nearest'})
    }
  }
  // Leave the saved form before the background read locks navigation.
  if (panel?.mode==='finding') back()
  if (!counter) void refreshFinding()
  const status = delivery.value?.runs.find(r=>r.id===command.run)
  const result = counter && status?.precheckHold && progressLabel(status)==='待复验' ? '，已单列待复验' : !status ? '，进度待刷新' : ''
  feedback.value = command.clause+(counter ? ' 反例' : ' 实测')+'已记入任务 #'+task.number+result+'。正式结论未变。'
}
function deliveryJob(job:ProgressJob, task:string) {
  visit({path:'/bots',query:{conversation:job.conversation,round:job.job,board:task || undefined}},route.fullPath)
}
const registrationOpen = ref(false)
const associationKey = ref(0)
const {catalog, refreshCatalog} = useWorkbenchCatalog()
async function registerImplementation() {
  if (dshReadOnlyView.value || !canWrite.value || !deliveryEnabled.value || origin.value) return
  const panel = progressPanel.value
  if (!await refreshCatalog()) { commandError.value = '工程目录读取失败，请稍后重试。'; return }
  if (panel === progressPanel.value && mode.value === progressMode && canWrite.value) registrationOpen.value = true
}
async function registered(project:string) {
  const panel = progressDrawer.value?.snapshot()
  const doc = deliverySource.value
  const identity = data.value?.identity
  if (!panel || !doc || !identity || !['scope','prepare'].includes(panel.mode)) return
  await restoreProjects(panel,doc,identity,project)
}
async function restoreProjects(panel:ProgressPanel,doc:{specId:string;version?:string},identity:string,project?:string) {
  // The board discards drafts on a catalog change. Restore only the exact
  // current selection, after checking the identity, source and revision again.
  await refresh()
  await readDelivery()
  await nextTick()
  if (!props.active || team.value || !canWrite.value || !delivery.value || identity !== data.value?.identity ||
      doc.specId !== deliverySource.value?.specId || doc.version !== deliverySource.value.version ||
      delivery.value.preparation?.revision !== panel.revision || (project && !delivery.value.options.some(p=>p.project===project))) return
  if (mode.value && (mode.value!==progressMode || progressPanel.value?.mode!==panel.mode)) return
  const draft = project ? { targets:[], jointProject:project, jointVerifier:'', reviewChannel:'', reviewer:'' } : panel.draft
  associationKey.value++
  deliverySheet({...panel,draft})
}
const settingsProject = ref('')
function deliveryChannel(project:string) {
  if (project && !team.value && data.value && !data.value.channels.length && pageDelivery.value?.receiver===null)
    return manageChannel(undefined,project)
  settingsProject.value = project
  show('协作设置')
}
function deliveryVerifier(project:string, acceptance:boolean) {
  visit({path:'/projects/'+encodeURIComponent(project),query:{section:'verifiers'},
    state:{boardVerifierProject:project, boardNeedsAcceptance:acceptance}},route.fullPath)
}
function refreshAll() {
  void refresh()
  void readDelivery()
}
const resume = ref<IntakeView>()
const restoring = shallowRef<BoardFrame>()
const pane = () => document.querySelector<HTMLElement>('.acb-sheet .acb-scroll')
const controlName = (el: Element) =>
  el.getAttribute('data-return-id') || el.getAttribute('data-child') || el.getAttribute('data-work') ||
  el.getAttribute('data-clause') || el.getAttribute('aria-label') || el.textContent?.trim()
const summary = (el: HTMLDetailsElement) => {
  const label = el.querySelector('summary')
  return label?.dataset.returnId ?? label?.textContent?.trim() ?? ''
}
function remember(): BoardFrame {
  const body = pane()
  const w = work.value
  const editor = intake.value
  return {
    task: taskId.value, clause: clauseId.value, mode: mode.value, target: target.value, expanded: expanded.value,
    combination: combination.value,
    top: body?.scrollTop || 0,
    focus: w && document.activeElement?.closest('.process-dialog') ? 'execution' :
      document.activeElement?.closest('[role="menuitem"]') ? 'more' :
      document.activeElement ? controlName(document.activeElement) : undefined,
    details: new Map(Array.from(body?.querySelectorAll('details') ?? [], d => [summary(d), d.open])),
    inputs: w?.rememberInputs(),
    editor: editor?.rememberView(),
    progressPanel: progressDrawer.value?.snapshot() ?? progressPanel.value,
  }
}
const stack = ref<BoardFrame[]>([])
// A confirmation inside a drawer is one step above its form, not a new board frame.
const localBack = computed(() => {
  const plan = progressDrawer.value?.plan
  if (plan?.withdrawing) return { label: '返回准备清单', run: plan.cancelWithdrawal }
  if (correction.value?.review) return { label: '返回修改', run: correction.value.edit }
  if (work.value?.adding) return { label: '返回计划 #' + task.value?.number, run: work.value.closeChild }
  const editor = intake.value
  if (editor?.review && !editor.direct) return { label: '返回填写', run: editor.back }
  if (editor?.transferred) return { label: '返回 Bot 草稿', run: editor.back }
  return undefined
})
const backLabel = computed(() => {
  if (localBack.value) return localBack.value.label
  const prior = stack.value.at(-1)
  if (!prior) return ''
  if (prior.mode === 'task') {
    const t = data.value?.tasks.find(item => item.id === prior.task)
    return t ? (t.personal && t.responsibility !== '本人处理' ? '返回计划 #' : '返回任务 #') + t.number : '返回上一页'
  }
  if (prior.mode === '协作设置') return '返回协作设置'
  if (prior.mode === '我来处理') return '返回相关工作'
  if (prior.mode === 'clause') return '返回 ' + prior.clause
  if (prior.mode === progressMode) return prior.progressPanel?.mode==='scope' ? '返回推进范围' :
    prior.progressPanel?.mode==='prepare' ? '返回准备清单' : '返回执行详情'
  if (prior.mode === '建个人计划') return '返回计划编辑'
  return prior.editor?.brief ? '返回 Bot 草稿' : '返回交办任务'
})
const returnLabel = computed(() => {
  if (backLabel.value) return backLabel.value
  if (linkedParent()) return '返回 ' + (crossing?.saved.trail.at(-1)?.clause || '需求与验收')
  if (recordReturn()) return '返回工作记录'
  return '返回' + (props.reading ? '规格' : props.view === 'scope' ? '需求与验收' : props.view === 'team' ? '执行记录' : props.view==='board' ? '任务看板' : '我的事项')
})
const originalTask = computed(() => data.value?.tasks.find(t => t.id === taskId.value))
const fromRound = computed(() => (!!route.query.boardJob || route.query.boardRun !== undefined) && route.query.work === taskId.value)
const sourceAttempt = computed(() => {
  const t = originalTask.value
  if (!t || !fromRound.value || route.query.boardRun !== undefined || t.remoteOrigin || t.originLink || t.unsynced || t.hidden) return
  const owner = window.history.state?.boardOwner
  if (owner && owner !== data.value?.identity) return
  const rows = t.attempts.filter(a => a.job === route.query.boardJob && !a.cleared &&
    a.bot === route.query.assignedBot && !!a.conversation && a.conversation === route.query.boardConversation)
  return rows.length === 1 ? rows[0] : undefined
})
// An acceptance job has its own delivery. Never attach it to a nearby
// user-dispatched attempt, even when the assistant and channel are the same.
const inspectionSource = computed(() => {
  const t = originalTask.value
  const { boardRun: run, boardJob: job, boardConversation: conversation, assignedBot: bot } = route.query
  if (!props.active || team.value || !fromRound.value || !t?.channel || !t.scope || t.hidden ||
      t.remoteOrigin || t.originLink || t.unsynced || t.executor !== bot ||
      !run || typeof run !== 'string' || !job || typeof job !== 'string' ||
      !conversation || typeof conversation !== 'string' || !bot || typeof bot !== 'string') return
  const owner = window.history.state?.boardOwner
  if (owner && owner !== data.value?.identity) return
  if (!t.delivery?.some(d => !d.partial && d.run === run && d.version === t.scope?.version &&
      d.channel === t.channel && d.bot === bot && t.scope.clauses.includes(d.clause))) return
  return { channel: t.channel, job, conversation, bot }
})
const { round: inspection, loading: checkingSource, failed: sourceFailed, reload: reloadSource } = useBoardRound(
  inspectionSource, () => inspectionSource.value && JSON.stringify([data.value?.identity, taskId.value, route.query.boardRun, originalTask.value?.revision]))
const verifiedSource = computed(() => {
  if (!inspectionSource.value || !route.query.boardRun) return
  const check = verifiedDelivery(data.value, originalTask.value, inspection.value)
  return check?.run === route.query.boardRun ? check : undefined
})
const task = computed(() => fromRound.value && !sourceAttempt.value && !verifiedSource.value ? undefined : originalTask.value)
// Opening another task's original version must not change the outer list's source or selection.
const original = shallowRef<Reader>()
const sourceError = ref('')
const requested = computed(() => ['clause','建个人计划','准备 Bot 草稿','交办任务'].includes(mode.value) ? task.value?.scope : undefined)
const detailReader = computed(() => {
  const scope = requested.value
  if (!scope) return props.reading?.doc ?? reader.value
  return [reader.value,original.value].find(r => r?.specId === scope.spec && r?.version === scope.version)
})
watch([requested,reader,data], async ([scope],_,onCleanup) => {
  if (!scope || scope.spec !== original.value?.specId || scope.version !== original.value.version)
    original.value = undefined
  sourceError.value = ''
  if (!scope || (reader.value?.specId === scope.spec && reader.value.version === scope.version)) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const {signal} = controller
  try {
    const current = await readSpec(scope.spec,!!team.value,signal)
    const result = current.version === scope.version ? current : await apiRequest<Reader>(
      '/api/acceptance-board/archive?' + new URLSearchParams({ team:team.value, spec:scope.spec,version:scope.version }), { signal })
    if (!signal.aborted) {
      original.value = result
      if (!detailReader.value) sourceError.value = '原版范围已变化，请返回核对'
    }
  } catch (e) {
    if (!signal.aborted) {
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
        drafts.clear()
        progressDrafts.clear()
        close()
        error.value = '原版范围已失效或不再可见，请重新核对'
        return
      }
      original.value = undefined
      sourceError.value = '原版范围不可读取，请返回核对权限'
    }
  }
})
const ac = computed(() => {
  if (!data.value || !detailReader.value) return
  // The scope catalogue counts the viewer's plans. Keep the original evidence
  // view for a task or document, and always derive evidence from work only.
  const viewer = props.view === 'scope' && !props.reading && !task.value ? data.value.actor : undefined
  return progress([...data.value.tasks, ...additional.value], detailReader.value, viewer)
    .find(row => row.c.id === clauseId.value)
})
const evidence = computed(() => {
  const facts =
    ac.value?.work.flatMap((w) => w.proofs.filter((p) => p.version === detailReader.value?.version && p.clauses.includes(clauseId.value))) ??
    []
  return [...new Map(facts.map((p) => [p.id, p])).values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
})
function observationAuthor(actor: string, job?: string) {
  if (!job) return actor
  const matches = ac.value?.work.flatMap((w) => w.attempts.filter((a) => a.job === job && a.bot === actor))
  return matches?.length === 1 ? matches[0].actor : actor
}
const combination = ref('')
const combinations = computed(() => boardCombinations(evidence.value))
const currentCombination = computed(() => combination.value.trim() || combinations.value[0])
const observed = computed(() => evidence.value.filter((p) => p.combination === currentCombination.value))
const opinions = computed(
  () =>
    ac.value?.work.flatMap((w) =>
      w.decisions.filter(
        (d) =>
          d.review?.version === detailReader.value?.version &&
          d.review?.combination === currentCombination.value &&
          d.review.clauses.includes(clauseId.value) &&
          d.answer,
      ),
    ) ?? [],
)
const dateLabel = (stamp?: string) =>
  stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp).toLocaleString('zh-CN', { hour12: false }) : stamp
watch([clauseId, () => reader.value?.version], () => {
  combination.value = ''
}, { flush: 'sync' })
const teams = computed(() => [
  { value: '', label: '本机工作' },
  ...(data.value?.teams.map((t) => ({ value: t.id, label: t.title })) ?? []),
])

const sheetTitle = computed(() =>
  mode.value === progressMode && progressPanel.value ? ({renew:'核对原委托',gap:'核对补验范围',finding:'记录预验收实测',scope:'核对推进范围',setup:'产品验收偏好',runs:'执行与验收依据',resume:'核对并继续',stop:'确认撤销范围',prepare:'准备独立验收'})[progressPanel.value.mode] :
  mode.value === '建个人计划' && task.value ? '添加子任务' :
  mode.value === 'task' ? (task.value?.personal && task.value.responsibility !== '本人处理' ? '个人计划 #' : '任务 #') + (task.value?.number ?? '不可用') : mode.value === 'clause' ? clauseId.value :
    mode.value === '交办任务' || (mode.value === '准备 Bot 草稿' && !preparing.value) ? '交办任务' : mode.value,
)
function visit(destination: RouteLocationRaw, link = '') {
  if (!data.value || (props.reading && !link)) return void router.push(destination)
  const trail = [...stack.value, remember()]
  void visitFromBoard(router, destination, link, {
    trail, access: tripAccess(team.value, data.value, trail), single: single.value, view:rows.value?.rememberView(),
    progress: new Map(progressDrafts), drafts: new Map(drafts), trigger: focus.value && controlName(focus.value),
    spec: spec.value, version: reader.value?.version, archive: version.value,
    selected: [...selected.value], readingVersion: props.reading?.doc.version,
  }).catch(() => { error.value = '无法打开目标页面，请重试' })
}
let returning = takeBoardReturn(route.path, route.fullPath)
const rows = ref<InstanceType<typeof BoardRows>>()
const linkedView = shallowRef<ReturnType<NonNullable<typeof rows.value>['rememberView']>>()
let crossing: {
  from:string; to:string; position:number; saved:NonNullable<typeof returning>
  view:typeof linkedView.value; self:string[]; primary:string; project:string
} | undefined
function linkedParent() {
  return crossing && route.fullPath===crossing.to && window.history.state?.position===crossing.position+1
}
onBeforeRouteUpdate(to => {
  if (!crossing || to.fullPath===crossing.to) return
  if (to.fullPath===crossing.from && window.history.state?.position===crossing.position &&
      (!mode.value || (!backLabel.value && !writing.value))) {
    returning = crossing.saved
  } else if (to.fullPath!==crossing.from) crossing=undefined
})
function resumeTrip(saved: NonNullable<typeof returning>) {
  if (mode.value || !data.value) return
  if (saved.access !== tripAccess(team.value, data.value, saved.trail)) {
    error.value = '原工作或权限已变化，请重新核对'
    return
  }
  if (saved.readingVersion !== props.reading?.doc.version || saved.version && (reader.value?.specId !== saved.spec || reader.value.version !== saved.version)) {
    error.value = '原规格版本已变化，请重新核对'
    return
  }
  if (crossing?.saved===saved) {
    selfIds.value=crossing.self
    selfProject.value=crossing.project
    selfPrimary.value=crossing.primary
    crossing=undefined
  }
  const frame = saved.trail.pop()
  if (!frame) return
  sheetPosition = window.history.state?.position
  stack.value = saved.trail
  single.value = saved.single
  if (saved.selected) selected.value = saved.selected
  for (const [id, draft] of saved.progress ?? []) progressDrafts.set(id, draft)
  pruneProgress()
  for (const [key, session] of saved.drafts) drafts.set(key, session)
  restore(frame)
  void nextTick(() => {
    focus.value = Array.from(document.querySelectorAll<HTMLElement>('.task-page button'))
      .find(el => controlName(el) === saved.trigger && el.getClientRects().length)
    if (!frame.mode && saved.trigger?.startsWith('process:') && !mode.value) {
      focus.value?.focus({ preventScroll: true })
    }
  })
}
watch(
  [() => data.value?.identity, () => route.query.work, () => route.query.request, () => props.active],
  (_, previous) => {
    if (returning && data.value) {
      const saved = returning
      returning = undefined
      if (saved.access !== tripAccess(team.value, data.value, saved.trail)) {
        crossing = undefined
        error.value = '原工作或权限已变化，请重新核对'
        return
      }
      if (saved.view || crossing?.saved===saved) {
        linkedView.value = saved.view ?? crossing?.view
        void nextTick(()=> { linkedView.value=undefined })
      }
      if (saved.spec) spec.value = saved.spec
      version.value = saved.archive
      if (!saved.version || reader.value) resumeTrip(saved)
      else watch([reader, readError, draftEpoch, spec, mode], () => resumeTrip(saved), { once: true })
      return
    }
    if (props.reading) return
    const work = route.query.work
    // A task opened from a URL belongs to that URL. A project or tab switch
    // must not leave its modal over the newly selected manuscript.
    if (!work && mode.value === 'task' && taskId.value && !stack.value.length &&
        (!task.value || (previous?.[1] === taskId.value && !writing.value && !advancing.value))) close(true)
    if (typeof work === 'string' && props.active && data.value) {
      const request = typeof route.query.request === 'string' ? route.query.request : ''
      // A direct link to the owner's review should resolve the task's manuscript
      // within the selected project. Never jump across projects or out of history.
      if (request === 'review' && !team.value && props.view === 'scope' && !version.value) {
        const owner = data.value.tasks.find(t => t.id === work)
        const id = owner?.scope?.spec
        if (id && owner && !owner.hidden && canManage(owner, data.value) &&
            data.value.specs.some(s => s.id === id && (!projectId.value || s.project === projectId.value))) spec.value = id
      }
      open(work, request)
    }
  },
  { immediate: true },
)
// Hide the selection while disconnected. Never restore across accounts, permissions or revisions.
let suspended: { spec: string; version: string; ids: string[] } | undefined
watch([reader, draftEpoch], ([current, access], [previous, priorAccess]) => {
  if (access !== priorAccess) suspended = undefined
  if (previous?.specId === current?.specId && previous?.version === current?.version) return
  if (previous && (mode.value === '我来处理' || mode.value === progressMode || intake.value || stack.value.some(s => s.editor || s.progressPanel))) close()
  if (!current && !data.value && previous?.version && access === priorAccess && selected.value.length)
    suspended = { spec: previous.specId, version: previous.version, ids: selected.value }
  selected.value = current && suspended && current.specId === suspended.spec && current.version === suspended.version
    ? suspended.ids.filter(id => current.acs.some(c => c.id === id))
    : []
  if (current) suspended = undefined
})
watch(draftEpoch, () => {
  feedback.value = ''
  progressDrafts.clear()
  selected.value = []
  drafts.clear()
  if (mode.value && mode.value !== '协作设置') close()
})
watch([epoch, team], ([, current], [, prior]) => {
  close(current !== prior)
  project.value = ''
  selected.value = []
})
watch(
  () => props.active,
  (v) => {
    if (!v) close()
  },
)
function correctScope() {
  show('更正范围', taskId.value)
}
function close(keepTarget = false) {
  registrationOpen.value = false
  progressPanel.value = undefined
  commandError.value = ''
  restoring.value = undefined
  single.value = undefined
  resume.value = undefined
  mode.value = ''
  target.value = ''
  taskId.value = ''
  expanded.value = false
  clauseId.value = ''
  stack.value = []
  if (!keepTarget && route.path === '/tasks' && route.query.work) void router.replace({ query: { ...route.query, view: props.view, work: undefined, request: undefined, boardJob: undefined, boardRun: undefined, boardConversation: undefined } })
}
function returnFocus() {
  const dest = focus.value
  const fallback = document.querySelector<HTMLElement>('.task-page .results .groups [aria-pressed=true]') ??
    document.querySelector<HTMLElement>('.acb-navigation .acb-menu')
  ;(dest?.isConnected && dest.getClientRects().length ? dest : fallback)?.focus({ preventScroll:true })
}
// In a history traversal the browser has already moved, whereas router.push
// leaves the current position intact until the guards accept it.
let sheetPosition: number | undefined
function backThroughSheet() {
  if (!mode.value || sheetPosition === undefined || !(window.history.state?.position < sheetPosition)) return
  if (!backLabel.value && route.query.work && !props.reading && !writing.value && !advancing.value) {
    close(true)
    return
  }
  back()
  return false
}
onBeforeRouteUpdate(backThroughSheet)
onBeforeRouteLeave(backThroughSheet)
function show(next: string, id = '', clause = '') {
  sheetPosition = window.history.state?.position
  restoring.value = undefined
  feedback.value = ''
  if (mode.value) stack.value.push(remember())
  else focus.value = document.activeElement as HTMLElement
  if (!uncertain.value) error.value = ''
  target.value = ''
  resume.value = undefined
  mode.value = next
  if (stack.value.length) void nextTick(() => {
    pane()?.scrollTo(0,0)
    if (next===progressMode && progressPanel.value?.mode==='finding' && pane()?.querySelector('textarea:focus')) return
    document.querySelector<HTMLElement>('.acb-back')?.focus({preventScroll:true})
  })
  taskId.value = id
  clauseId.value = clause
}
function recordReturn() {
  const path = window.history.state?.recordReturn
  if (typeof path !== 'string' || !path.startsWith('/bots?')) return
  const dest = router.resolve(path)
  if (dest.path === '/bots' && dest.query.board === taskId.value && dest.query.team === route.query.team &&
      dest.query.inspect === 'record' && dest.query.conversation) return dest.fullPath
}
function back() {
  if (writing.value || advancing.value) return
  if (localBack.value) return localBack.value.run()
  returnToParent()
}
function returnToParent() {
  const prior = stack.value.pop()
  if (!prior) {
    if (linkedParent()) return router.back()
    const path = recordReturn()
    if (path && task.value) {
      const { query } = router.resolve(path)
      void router.replace({ path: '/bots', query, state: { boardTransfer: carryReplies(task.value), recordFocus: target.value } })
      return
    }
    return close()
  }
  restore(prior)
}
function restore(prior: BoardFrame) {
  if (prior.task && !data.value?.tasks.some(t => t.id === prior.task)) {
    close()
    error.value = '原任务已失效或不可见'
    return
  }
  progressPanel.value = prior.progressPanel
  resume.value = prior.editor
  mode.value = prior.mode
  expanded.value = !!prior.expanded
  target.value = prior.target
  taskId.value = prior.task
  clauseId.value = prior.clause
  combination.value = prior.combination
  if (!uncertain.value) error.value = ''
  restoring.value = prior
}
// The task's source and the editor can mount after the first render. Restore
// only the requested frame, once its controls exist, without a timer.
watchPostEffect(async () => {
  const prior = restoring.value
  if (!prior || prior.mode !== mode.value || prior.task !== taskId.value) return
  if (prior.mode === 'task' && !work.value) return
  if (prior.editor && !intake.value) return
  if (prior.mode===progressMode && !progressDrawer.value) return
  if (prior.mode === 'clause' && !detailReader.value && !sourceError.value) return
  if (linking.value && prior.focus?.includes('linked:')) return
  if (work.value && prior.inputs) {
    work.value.restoreInputs(prior.inputs)
    prior.inputs = undefined
  }
  if (work.value && !work.value.sourceReady) return
  await nextTick()
  if (restoring.value !== prior) return
  restoring.value = undefined
  const body = pane()
  if (!body) return
  for (const d of body.querySelectorAll('details')) d.open = prior.details.get(summary(d)) ?? d.open
  // The original round and expanded side panel are siblings of the editor.
  const parent = prior.focus === 'source-clause' || prior.focus?.startsWith('side-clause:')
    ? body.closest('.work-pane') ?? body : body
  const trigger = Array.from(parent.querySelectorAll<HTMLElement>('button,summary,a')).find(
    c => controlName(c) === prior.focus && c.getClientRects().length,
  )
  body.scrollTop = prior.top
  ;(trigger ?? body)?.focus({ preventScroll: true })
  if (trigger?.hasAttribute('data-child')) trigger.scrollIntoView({ block: 'nearest' })
})
function open(id: string, request = '') {
  const link = additional.value.find(w=>w.id===id)?.originLink
  if (link && data.value) {
    const destination = {path:'/tasks',query:{team:link.team||undefined,view:'scope',work:link.task}}
    const trail = mode.value ? [...stack.value, remember()] : []
    crossing = {
      from:route.fullPath, to:router.resolve(destination).fullPath, position:window.history.state?.position,
      view:rows.value?.rememberView(), self:[...selfIds.value], primary:selfPrimary.value, project:selfProject.value,
      saved:{trail,progress:new Map(progressDrafts),access:tripAccess(team.value,data.value,trail),single:single.value,drafts:new Map(drafts),
        trigger:focus.value && controlName(focus.value),spec:spec.value,version:reader.value?.version,archive:version.value},
    }
    void router.push(destination)
    return
  }
  show('task', id)
  target.value = request
}
function finishCreate(id:string,a:Extract<BoardAction,{kind:'create'}>, key:string) {
  if (key === batchCreation && !a.parent && reader.value?.specId === a.spec && reader.value.version === a.version)
    selected.value = remainingSelection(selected.value,a.clauses)
  const inline = mode.value === 'task' && taskId.value === a.parent
  if (a.personal && a.parent && (inline || (stack.value.at(-1)?.task === a.parent && mode.value === '建个人计划'))) {
    if (!inline) {
      if (intake.value?.review) intake.value.back()
      back()
      // The parent's reader can finish after the new child is already visible.
      // Restore focus to that child as well when the remaining fields mount.
      if (restoring.value?.task === a.parent) restoring.value.focus = id
    }
    void nextTick(async () => {
      await nextTick()
      if (taskId.value !== a.parent) return
      work.value?.closeChild()
      await nextTick()
      const child = Array.from(pane()?.querySelectorAll<HTMLElement>('[data-child]') ?? []).find(el=>el.dataset.child === id)
      child?.classList.add('acb-created')
      child?.focus({preventScroll:true})
      child?.scrollIntoView({block:'nearest'})
    })
  } else {
    // The editor is replaced by its result. Keep the originating task and its ancestors.
    mode.value = 'task'
    taskId.value = id
    target.value = ''
    void nextTick(() => pane()?.focus({preventScroll:true}))
  }
  void nextTick(() => forgetRegistration(key))
  const saved = data.value?.tasks.find(t=>t.id===id)
  if (a.dispatchRequest && saved?.dispatchRequest === a.dispatchRequest) void dispatch(saved)
}
async function stageSaved(id: string) {
  progressDrafts.delete(id)
  const saved = data.value?.tasks.find(t => t.id === id)
  if (taskId.value === id) {
    target.value = ''
    nonce.value++
  }
  if (!saved) return
  const scope = saved.scope
  const notice = (isPrivatePlan(saved) ? '计划 #' : '任务 #') + saved.number + (saved.stage === '已结束' ? ' 已结束 · ' + workStatus(saved) : ' · ' + saved.stage)
  feedback.value = notice
  if (isPrivatePlan(saved) || !scope || !deliveryEnabled.value || scope.spec !== deliverySource.value?.specId ||
      scope.version !== deliverySource.value.version || origin.value) return
  await refreshFinding()
  if (taskId.value !== id || !pageDelivery.value || feedback.value !== notice ||
      data.value?.tasks.find(t => t.id === id)?.revision !== saved.revision ||
      scope.spec !== deliverySource.value?.specId || scope.version !== deliverySource.value.version) return
  if (scope.clauses.length && saved.stage === '已结束' && saved.result === '成功')
    feedback.value = notice + '。' + inspectionSummary(pageDelivery.value, scope.clauses)
}
async function action(a: BoardAction, t = task.value, key?: string) {
  feedback.value = ''
  const self = a.kind==='resumeSelf' || (a.kind==='create' && a.startSelf) ? a : undefined
  if (self && !team.value) {
    const scope = self.kind==='create' ? self : t?.scope
    const entry = pageDelivery.value?.preparation
    const inView = pageDelivery.value && scope && scope.spec===deliverySource.value?.specId && scope.version===deliverySource.value?.version
    const revision = inView ? entry?.awaitingReceiver?.some(item => scope.clauses.includes(item.clause)) && entry.revision
      : self.kind==='resumeSelf' && t?.preparationRevision
    if (revision) a = {...self, preparationRevision:revision}
  }
  if (a.kind === 'create' && !uncertain.value && !writing.value)
    batchCreation = !single.value && !props.reading && (props.view === 'scope' || mode.value === '建个人计划') ? key : undefined
  const fromRow = !!single.value
  const id = await run(a, a.kind === 'create' ? undefined : t, key)
  if (self && !team.value) {
    if (id && a.kind==='resumeSelf') selected.value = remainingSelection(selected.value,t?.scope?.clauses ?? [],fromRow)
    void refreshFinding()
  }
  if (id && a.kind === 'stage') return stageSaved(id)
  if (a.kind === 'remind') {
    if (id) feedback.value = a.done ? '个人提醒已处理，任务进度不变。' : '已加入待处理提醒，任务进度不变。'
    if (id && t?.personal && taskId.value===id) nonce.value++
    return
  }
  if (id && mode.value && data.value?.tasks.some((w) => w.id === id)) {
    if (a.kind === 'create' && key) return finishCreate(id,a,key)
    if (a.kind === 'move' || a.kind === 'bind') return returnToParent()
    if (a.kind === 'answer') target.value = a.id + '/' + a.decision
    nonce.value++
    mode.value = 'task'
    taskId.value = id

  }
}
const selfIds = ref<string[]>([])
const selfSource = computed(() => props.reading?.doc ?? reader.value)
const selfRows = computed(() => selfSource.value?.acs.filter(c=>selfIds.value.includes(c.id)) ?? [])
const selfMatches = computed(() => {
  const doc = selfSource.value
  if (!doc || !data.value) return []
  return [...new Set(progress([...data.value.tasks,...additional.value],doc).filter(r=>selfIds.value.includes(r.c.id)).flatMap(r=>r.work).filter(t=>!t.deliveryHistory))]
})
const remaining = computed(() => selfIds.value.filter(id =>
  !pageDelivery.value?.inspection?.some(item=>item.clause===id && (item.reviewedAt || item.reviewAvailable || item.experience ||
    (item.action==='blocked' && item.reviewIssue))) &&
  !selfMatches.value.some(t=>t.stage!=='已结束' && t.scope?.clauses.includes(id))))
const selfVisible = computed(() => selfIds.value.filter(id => !outsideIds.value.includes(id)))
function adjustSelf(ids: string[]) {
  selfIds.value = [...ids]
  selfPrimary.value = selfOptions.value.length === 1 ? selfOptions.value[0].value : ''
}
const selfProject = ref('')
const selfPrimary = ref('')
const selfOptions = computed(() => {
  const refs = [...new Set(selfRows.value.flatMap(c=>c.frRefs ?? []))]
  const common = refs.filter(f=>selfRows.value.every(c=>c.frRefs?.includes(f)))
  return (common.length ? common : refs).map(value=>({value,label:value+' '+(selfSource.value?.frs.find(f=>f.id===value)?.title ?? '')}))
})
function beginSelf(ids:string[], independent = false, review = true, fromBot = false, source?:string) {
  const b = data.value, doc = selfSource.value
  if (!b || !doc?.version || !canWrite.value || writing.value || uncertain.value || !ids.length) return
  if (linking.value) {
    error.value = '正在核实已有工作，请稍候。'
    return
  }
  if (review) {
    selfIds.value = [...ids]
    const hidden = selfVisible.value.length !== ids.length
    const live = selfMatches.value.filter(t=>t.stage!=='已结束')
    const only = live[0]
    if (!hidden && !fromBot && live.length===1 && !only.originLink && only.owner===b.actor && !only.blocked &&
        ids.every(id=>only.scope?.clauses.includes(id))) return open(only.id)
    selfProject.value = b.projects.find(p=>p.id===doc.projectId)?.id ?? (b.projects.length===1 ? b.projects[0].id : '')
    selfPrimary.value = source && selfOptions.value.some(o=>o.value===source) ? source :
      selfOptions.value.length===1 ? selfOptions.value[0].value : ''
    if (mode.value!=='我来处理') show('我来处理')
    if (hidden || fromBot || selfMatches.value.length || !selfPrimary.value || !selfProject.value) return
  }
  const first = selfRows.value[0]
  if (!first || !selfOptions.value.some(o => o.value === selfPrimary.value) ||
      !b.projects.some(p => p.id === selfProject.value) || selfRows.value.length !== ids.length) return
  const subject = first.title.replace(/^(?:AV-AC\d+|(?:AC|FR)(?:-[A-Z0-9]+)+)[\s:：·-]*/i,'').trim()
  const requirement = doc.frs.find(f=>f.id===selfPrimary.value)?.title.trim()
  const name = ids.length===1 && subject && subject.length<=28 ? subject : requirement || subject || '所选条款'
  const label = ids.length===1 ? first.id : selfPrimary.value+' · '+ids.length+' 条'
  void action({ kind:'create',startSelf:true,independent,personal:!!team.value,
    owner:b.actor,projects:[selfProject.value],channel:'',parent:'',responsibility:'本人处理',
    spec:doc.specId,version:doc.version,primary:selfPrimary.value,clauses:[...ids],
    title:((independent?'复验 ':'核对 ')+label+' · '+name).slice(0,100),
    product:'逐条核对验收条件，记录进展和待解决的问题。',needsAcceptance:false,
  },undefined,crypto.randomUUID())
}
function compose(next: string, parent?: Work) {
  if (!canWrite.value) return
  if (linking.value && ['我来处理','交办任务'].includes(next)) {
    error.value='正在核实关联工作，请稍后再试。'
    return
  }
  if (next === '我来处理') return beginSelf(single.value ? [single.value] : selected.value)
  show(next, parent?.id)
}
function clause(id: string) {
  show('clause', task.value?.id, id)
}
function source(id: string, c?: string, fact?: string, section?: string) {
  const link = props.reading ? route.fullPath : router.resolve({
    path: '/tasks', query: { ...route.query, view: props.view, work: task.value?.id, request: target.value || undefined },
  }).fullPath
  visit({
    path: '/specs/' + (team.value ? 'team/' : '') + encodeURIComponent(id),
    query: section && !team.value ? { section, return: link } :
      { tab: fact ? 'playbook' : 'clauses', clause: c, fact, return: link },
  }, link)
}
function openRecord(t:Work,job:string) {
  const task=data.value?.tasks.find(row=>row.id===t.id && row.revision===t.revision && !row.hidden && !row.unsynced)
  const matches=task?.attempts.filter(a=>a.job===job && a.conversation && !a.cleared)
  if (matches?.length!==1 || !task || task.remoteOrigin || task.originLink) {
    error.value='原轮次已变化或不再可见，请回到任务核对。'
    return
  }
  if (!document.activeElement?.closest('.process-dialog')) focus.value=document.activeElement as HTMLElement
  visit({path:'/bots',query:{conversation:matches[0].conversation,round:job,board:t.id,team:team.value||undefined,inspect:'record'}},route.fullPath)
}
function bot(next: string, a?: Attempt, t = task.value) {
  if (!t) return
  const conversation = a ? a.conversation : data.value?.channels.find((c) => c.id === t.channel)?.conversation
  if (!conversation || a?.cleared) {
    error.value = '原话题不可用，仅保留可查的工作记录。'
    return
  }
  if (next === 'record' && a) return openRecord(t, a.job)
  if (next === 'collaboration') {
    if (!a?.job || t.hidden || t.unsynced || t.originLink || t.remoteOrigin ||
      t.attempts.filter(row => !row.cleared && row.job === a.job && row.conversation === conversation).length !== 1) {
      error.value = '原轮次不可核实，无法定位协作记录。'
      return
    }
    visit({ path: '/bots', query: { collaboration: 'round', collaborationJob: a.job, collaborationSource: conversation },
      state: { fromCollaborationTask: true } }, route.fullPath)
    return
  }
  visit({
    path: '/bots',
    query: { conversation, round: a?.job, board: t.id, team: team.value || undefined, inspect: next },
  })
}
function showSettings() {
  settingsProject.value = ''
  show('协作设置')
}
function manageChannel(conversation?:string, verificationProject?:string) {
  visit({path:'/bots',query:{conversation},state:{boardChannelSetup:true,
    boardCollaborationProject:conversation ? undefined : verificationProject || settingsProject.value || undefined,
    boardVerificationOnly:!!verificationProject}}, route.fullPath)
}
async function saveChannel(settings:ChannelSettings) {
  if (await configure(settings)) {
    back()
    await readDelivery()
  }
}
</script>
<template>
  <template v-if="reading">
    <ClauseWork v-if="readable && readingIds.length" :key="reading.clause" :tasks="readingWork" :visible="!linking" :partial="partial"
      :rows="readingRows" :local="!reading.team" :clause="reading.clause" :failed="!!deliveryError" :ready="!!pageDelivery"
      @open="open" @board="openReadingBoard"/>
    <template v-if="deliveryEnabled && canWrite && readingRows.length">
      <button v-if="delivery" class="text-xs text-primary" @click="progressIntent({action:'inspect',scope:readingScope})">
        查看范围 · {{readingPassed}}/{{readingRows.length}} 已通过
      </button>
      <Button v-else-if="deliveryError" variant="ghost" size="sm" @click="readDelivery"><RefreshCw />重试读取进度</Button>
      <small v-else role="status">正在核对进度…</small>
      <ProgressAction v-if="readingActions?.primary" :action="readingActions.primary" :busy="deliveryBusy" @progress="progressIntent" />
      <ProgressAction v-if="readingActions?.pause" :action="readingActions.pause" :busy="deliveryBusy" @progress="progressIntent" />
      <small v-if="!mode && (handoff || deliveryHint)" role="status">{{deliveryHint || handoff}}</small>
    </template>
    <ClauseActions v-if="team && canWrite && readable && readingIds.length" :label="reading.clause" full @choose="startReading" />
    <small v-else-if="canWrite && readable && !readingIds.length">无有效验收条件</small>
    <small v-else-if="readError || (canWrite && !readable)">请核对来源和访问权限</small>
    <button v-if="uncertain && !mode" class="accent" @click="checkRequest">核对原请求</button>
  </template>
  <template v-else>
  <div ref="navigation" class="acb-navigation">
    <h2 class="sr-only">任务</h2>
    <Button v-if="priorPage()" variant="ghost" size="sm" class="board-return" @click="router.back()"><ArrowLeft/>{{ priorPage() }}</Button>
    <slot :totals="rows?.totals" :placeholder="readError || deliveryError ? '—' : '…'" />
    <header class="acb-line acb-heading">
    <SingleSelect
      v-if="teams.length > 1 || team"
      aria-label="团队范围"
      :options="teams"
      :model-value="team"
      @update:model-value="router.push({ query: { ...route.query, team: $event || undefined, work: undefined, request: undefined, boardSpec:undefined, boardVersion:undefined, boardClause:undefined, boardKind:undefined, boardRange:undefined, assignedBot:undefined } })"
    />
    <SingleSelect
      v-if="(view === 'scope' || version) && data?.specs.find((s) => s.id === spec)?.versions?.length"
      v-model="version"
      aria-label="阅读版本"
      :options="[{ value: '', label: '当前版本' }, ...choices(data.specs.find((s) => s.id === spec)?.versions ?? [])]"
    />
    <small v-if="channelLabel" class="acb-line"><Users />{{channelLabel}}</small>
    <Button v-if="(view === 'team' || view === 'board') && canWrite && navigationWidth >= 760" class="board-compose" size="sm"
      :disabled="!data || busy || writing || !!uncertain" @click="compose('交办任务')"><Plus />普通交办</Button>
    </header>
    <DropdownMenu :modal="false">
      <DropdownMenuTrigger class="acb-menu" aria-label="更多任务操作"><Ellipsis /></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem v-if="view!=='inbox' && !rows?.totals?.inbox" @select="router.push({query:{...route.query,view:'inbox',work:undefined,request:undefined}})"><Inbox />我的事项</DropdownMenuItem>
        <DropdownMenuItem v-if="(view === 'team' || view === 'board') && canWrite && navigationWidth < 760" :disabled="!data || busy || writing || !!uncertain" @select="compose('交办任务')"><Plus />普通交办</DropdownMenuItem>
        <DropdownMenuItem :disabled="busy || writing" @select="refreshAll"><RefreshCw />刷新看板</DropdownMenuItem>
        <DropdownMenuItem :disabled="!data" @select="showSettings"><SlidersHorizontal />协作设置</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
  <LoadingSkeleton v-if="!data && busy" :variant="view === 'board' ? 'cards' : 'table'" :rows="4"
    :columns="5" label="正在读取可见工作…" show-status />
  <div v-else-if="!data && !readError" class="acb-empty" role="status">
    尚未读取到任务数据
    <Button variant="outline" @click="refresh"><RefreshCw />重新读取</Button>
  </div>
  <div v-if="readError && !data && !busy" class="acb-empty acb-read-error" role="alert">
    <CloudOff aria-hidden="true" :size="24" />
    <strong>暂时无法读取{{ view==='scope'?'需求与验收':view==='inbox'?'我的事项':view==='team'?'执行记录':'任务看板' }}</strong>
    <span>{{ readError }}</span>
    <div class="acb-line">
      <Button variant="outline" @click="refresh"><RefreshCw />重试</Button>
      <Button v-if="team" variant="ghost" @click="router.push('/tasks')">回本机工作</Button>
    </div>
  </div>
  <div v-else-if="data && (readError || data.notice)" role="alert">
    {{ readError || data.notice }} <Button variant="outline" :disabled="busy" @click="refresh">重试</Button>
    <Button v-if="team" variant="ghost" @click="router.push('/tasks')">回本机工作</Button>
  </div>
  <div v-if="!mode && handoff" role="status" class="acb-line">
    <small>{{ handoff }}</small>
    <Button v-if="acceptedClause" variant="ghost" size="sm" @click="rows?.showClause(acceptedClause)">查看条款<ArrowUpRight /></Button>
    <Button variant="ghost" size="sm" aria-label="关闭操作提示" @click="feedback=''"><X /></Button>
  </div>
  <div v-if="!mode && deliveryHint" role="status" class="acb-line">
    {{deliveryHint}}<Button variant="outline" :disabled="deliveryBusy" @click="refreshNotice">重新核对</Button>
  </div>
  <small v-if="advancing && !mode" role="status">正在核对范围和执行回执…</small>
  <div v-if="!mode && error" role="alert">{{ error }}<Button v-if="uncertain" @click="checkRequest">核对原请求</Button></div>
  <small v-if="view==='scope' && (linking || partial)" role="status">
    {{linking?'正在核实其他来源的工作…':'部分来源无法核实，当前仅统计可确认的关联。'}}
  </small>
  <BoardRows
    ref="rows"
    :saved-view="linkedView"
    :read-failed="!!readError"
    v-if="contextBoard"
    :key="epoch"
    v-model:selected="selected"
    v-model:spec="spec"
    :board="contextBoard"
    :reader="reader"
    :view="view"
    :busy="deliveryBusy"
    :loading-progress="readingProgress && !pageDelivery && deliveryEnabled && !origin"
    :delivery="pageDelivery"
    :local="!team && !version"
    @progress="progressIntent"
    :project="team ? project : (projectId ?? '')"
    @project-change="team ? (project = $event) : router.push({ query: { ...route.query, project: $event || undefined } })"
    @open="open"
    @record="openRecord"
    @clause="clause"
    @source="source"
    @compose="compose"
    @single="startSingle"
    @remind="(t) => action({ kind: 'remind', done: !t.reminderDone }, t)"
  />
  </template>
  <Sheet
    :open="!!mode && !!data && (!reading || !!readable)"
    @update:open="
      (v) => {
        if (!v && !writing && !advancing) close()
      }
    "
  >
    <SheetContent v-if="data" class="acb-sheet" :class="{'compact-settings':mode==='协作设置','expanded-task':showContext}" @pointer-down-outside.prevent="back" @escape-key-down.prevent="back" @close-auto-focus.prevent="returnFocus">
      <SheetHeader>
        <Button class="acb-back accent" variant="ghost" :disabled="writing || advancing"
          :aria-label="returnLabel" :title="returnLabel" @click="back">
          <ArrowLeft /><span class="acb-destination">{{ returnLabel }}</span><span class="acb-short-back">返回</span>
        </Button>
        <SheetTitle>{{ sheetTitle }}</SheetTitle>
        <Button v-if="wide && mode==='task' && task" size="sm" variant="ghost" :aria-expanded="expanded" @click="expanded=!expanded">
          <Minimize2 v-if="expanded"/><Maximize2 v-else/>{{ expanded?'收起两侧':'展开详情' }}
        </Button>
        <SheetDescription class="ms-auto inline-flex items-center gap-1">
          <LockKeyhole v-if="!team" class="size-3" />{{
          preparing ? '仅本页暂存' : mode==='我来处理' || mode==='建个人计划' || task?.personal ? '仅本人可见' :
            team ? '团队共享摘要 · ' + data.actor : '本机可见'
        }}</SheetDescription></SheetHeader
      >
      <div v-if="error" role="alert">{{ error }} <Button v-if="uncertain" @click="checkRequest">核对原请求</Button></div>
      <small v-if="handoff" class="px-5 pt-2" role="status">{{ handoff }}</small>
      <p v-if="dispatching || advancing" role="status">正在核对原请求和执行回执…</p>
      <div v-if="deliveryHint && (mode === progressMode || mode === '交办任务' || mode === 'clause' || !!task)" role="status" class="acb-line">
        {{deliveryHint}}<Button variant="outline" :disabled="deliveryBusy" @click="refreshNotice">重新核对</Button>
      </div>
      <template v-if="mode === progressMode">
        <ProgressDrawer v-if="progressPanel && delivery && (deliverySource || origin) && contextBoard && (canWrite || progressPanel.mode==='runs')" ref="progressDrawer"
          :can-write="canWrite"
          :key="progressPanel.mode + associationKey" :panel="progressPanel" :view="delivery" :board="contextBoard" :reader="origin ? undefined : deliverySource"
          :busy="deliveryBusy" :uncertain="!!uncertain && !writing" @open="open" @cancel="back" @progress="progressIntent" @submit="executeDelivery" @record="recordFinding" @projects="registerImplementation"
          @channel="deliveryChannel" @verifier="deliveryVerifier" @job="deliveryJob" />
        <p v-else class="acb-scroll" role="status">{{deliveryError || '正在核实范围和权限…'}}</p>
        <ProjectForm v-if="!dshReadOnlyView && !origin && canWrite" v-model="registrationOpen" :revision="catalog?.revision"
          :refresh-after="refreshCatalog" :after-registration="registered" />
      </template>
      <CollaborationSettings v-else-if="mode === '协作设置'" :board="data" :view="pageDelivery" :source="deliverySource?.projectId"
        :team="team" :busy="deliveryBusy" :project="settingsProject" :can-configure="canWrite && deliveryEnabled && !settingsProject"
        @preferences="progressIntent({action:'configure',scope:fullScope})"
        @manage="manageChannel" @save="saveChannel" @cancel="back" />
      <div v-else-if="mode==='我来处理'" class="acb-scroll" tabindex="-1">
        <p v-if="writing" role="status">正在核对并开始处理…</p>
        <template v-else>
          <h3>{{ selfMatches.length ? '优先继续已有工作' : '确认处理范围' }}</h3>
          <p>已选 {{selfIds.length}} 条 · 仍需安排 {{remaining.length}} 条</p>
          <small>{{ selfSource?.title }} · {{ selfSource?.version?.slice(0,12) }}</small>
          <div v-for="c in selfRows" :key="c.id" class="acb-line">
            <span class="grow"><b>{{ c.id }}{{ outsideIds.includes(c.id) ? ' · 筛选外' : '' }}</b> {{ c.title }}
              <small>{{ c.frRefs?.join('、') }}{{ c.line ? ' · 第 ' + c.line + ' 行' : '' }}</small>
            </span>
            <Button v-if="selfIds.length > 1" variant="ghost" :aria-label="'本次移除 ' + c.id" @click="adjustSelf(selfIds.filter(id => id !== c.id))">移除</Button>
          </div>
          <Button v-if="selfVisible.length && selfVisible.length < selfIds.length" variant="outline" @click="adjustSelf(selfVisible)">只处理当前可见</Button>
          <button v-for="w in selfMatches" :key="w.id" class="acb-jump" :data-work="w.id" @click="open(w.id)">
            {{w.originLink?.title}} #{{w.number}} {{w.title}} · {{workStatus(w)}} · 覆盖 {{w.scope?.clauses.filter(c=>selfIds.includes(c)).length}} 条
          </button>
          <Button v-if="remaining.length && remaining.length < selfIds.length" variant="outline"
            @click="beginSelf(remaining)">只安排剩余 {{remaining.length}} 条</Button>
          <label v-if="selfOptions.length>1">主需求<SingleSelect v-model="selfPrimary" aria-label="主需求" :options="selfOptions" />
            <small>仅用于分组，各条款归属不变。</small>
          </label>
          <small v-else-if="selfPrimary">主需求 · {{ selfPrimary }}（共同关联）</small>
          <label v-if="data.projects.length>1">执行工程<SingleSelect v-model="selfProject" :options="names(data.projects)" /></label>
          <small v-if="!team && remaining.length < selfIds.length">已由原任务承接或有工程实测的条款，请回到原任务核对。</small>
          <small v-else-if="selfMatches.length">独立复验保留原任务，不沿用成果或签收。</small>
          <div class="acb-line">
            <Button variant="ghost" @click="back">取消</Button><span class="grow" />
            <Button v-if="team || remaining.length === selfIds.length" :disabled="!selfPrimary || !selfProject || !!uncertain"
              @click="beginSelf(selfIds,!!selfMatches.length,false)">{{selfMatches.length?'独立复验全部条款':'开始处理'}}</Button>
          </div>
        </template>
      </div>
      <PlanDestination v-else-if="mode === '调整上级' && task && canWrite" :board="data" :task="task" :busy="writing || dispatching || !!uncertain" @move="action" @cancel="back" />
      <template v-else-if="mode === 'task'">
        <WorkPane v-if="task" :task="task" :board="data" :expanded="showContext"
          :source="sourceAttempt" :verification="verifiedSource" :busy="deliveryBusy" @record="openRecord" @clause="clause" @clauses="work?.revealClauses()">
        <BoardWork ref="work" :context-shown="showContext" @execution-bot="executionJob($event,task.id)"
          :key="task.id + ':' + nonce"
          :progress-drafts="progressDrafts"
          :drafts="drafts"
          @create="(a,k) => action(a, undefined, k)"
          :target-request="target"
          :replies="replies"
          @reload="nonce++"
          @draft="(key, value) => replies[key] = value"
          :board="data"
          :task="task"
          :team="team"
          :busy="deliveryBusy"
          @refresh="refresh"
          @configure-channel="configureChannel"
          @dispatch="dispatch(task)"
          :can-advance="canWrite && deliveryEnabled && !!delivery && task.scope?.spec === deliverySource?.specId && task.scope?.version === deliverySource?.version"
          :missing-receiver="pageDelivery?.receiver === null"
          :selected="selected"
          :preview-page="deliveryEnabled && task.scope?.spec === deliverySource?.specId && task.scope?.version === deliverySource?.version
            ? { inspection: pageDelivery?.inspection, rechecks: pageDelivery?.rechecks, receiver: pageDelivery?.receiver,
                reading: readingProgress, unavailable: !!deliveryError } : undefined"
          @refresh-preview="readDelivery()"
          :review-loading="!!task.scope && !team && !version && spec === task.scope.spec && !readError && !deliveryError &&
            (!deliverySource || task.scope.version === deliverySource.version && readingProgress && !pageDelivery)"
          :reviews="task.scope?.spec === deliverySource?.specId && task.scope?.version === deliverySource?.version ? pageDelivery?.reviews : undefined"
          @review="review => executeDelivery({action:'review', review})"
          :runs="task.scope?.spec === deliverySource?.specId && task.scope?.version === deliverySource?.version ? pageDelivery?.runs : undefined"
          @progress="progressIntent"
          @run="action"
          @open="open"
          @move="show('调整上级',task.id)"
          @brief="compose('准备 Bot 草稿',task)"
          @child="compose(task.personal ? '建个人计划' : '交办任务', task)"
          @source="source"
          @clause="clause"
          @bot="bot"
          @rebind="correctScope"
        />
        </WorkPane>
        <p v-else-if="checkingSource" role="status">正在核对原验收作业…</p>
        <p v-else-if="sourceFailed" role="alert">暂时无法核对原作业。<Button variant="ghost" size="sm" @click="reloadSource"><RefreshCw />重试</Button></p>
        <p v-else role="alert">原任务或轮次不可用，请核对访问权限。</p>
      </template>
      <ScopeCorrection ref="correction" v-else-if="mode === '更正范围' && task && canWrite" :task="task" :board="data" :team="team"
        :busy="writing || dispatching || !!uncertain" @cancel="back" @bind="action" />
      <div v-else-if="mode === 'clause'" class="acb-scroll" tabindex="-1">
        <template v-if="ac && detailReader && (!task || task.scope?.version === detailReader.version)">
          <DrawerTitle :title="ac.c.title" />
          <div class="acb-line">
            <b class="acb-badge">{{ deliveryEnabled && !pageDelivery ? '进度待核实' : currentClause?.outcome ?? ac.status }}</b>
            <small>{{ ac.c.frRefs?.join(' · ') }} · {{ ac.work.length }} 项工作<template v-if="ac.plans.length"> · {{ ac.plans.length }} 项个人计划</template></small>
          </div>
          <div v-if="(canWrite || currentRun) && deliveryEnabled && ac.valid && detailReader.version===deliverySource?.version && detailReader.specId===deliverySource?.specId" class="acb-line">
            <Button v-if="currentRun" variant="outline" @click="progressIntent({action:'history',runs:[currentRun.id]})">查看验收依据</Button>
            <ProgressAction v-if="canWrite && freshClause && pageDelivery" :busy="deliveryBusy"
              :action="verificationAction([ac.c.id],pageDelivery,'验收此项',ac.c.frRefs?.find(id=>id===rows?.activeRequirement),true)" @progress="progressIntent" />
          </div>
          <p v-if="ac.c.cells?.length">
            {{ ac.c.cells[ac.c.headers?.findIndex((h) => h.includes('可观察结果')) ?? -1] || ac.c.cells[2] }}
          </p>
          <p v-else>{{ ac.c.summary }}</p>
          <details v-if="ac.c.cells?.length">
            <summary>验收要求与主稿原文</summary>
            <p v-for="(cell, i) in ac.c.cells" :key="i">
              <b>{{ ac.c.headers?.[i] }}</b> {{ cell }}
            </p>
          </details>
          <button v-for="w in ac.work" :key="w.id" :data-return-id="'work:' + w.id" class="acb-jump" @click="open(w.id)">
            {{w.originLink?.title}} #{{ w.number }} {{ w.title }} <small>{{workStatus(w)}}</small>
          </button>
          <button v-for="plan in ac.plans" :key="plan.id" :data-return-id="'work:' + plan.id" class="acb-jump" @click="open(plan.id)">
            我的计划 #{{ plan.number }} {{ plan.title }} <small>{{workStatus(plan)}}</small>
          </button>
          <template v-if="evidence.length">
            <label>受测组合<Input v-model="combination" :placeholder="combinations[0]" /></label>
            <div class="acb-line">
              <button
                v-for="value in combinations"
                :key="value"
                class="accent"
                @click="combination = value"
              >
                {{ value }}
              </button>
            </div>
            <p v-if="!observed.length">本组合待验证，历史观察和业务意见仅适用于原组合。</p>
            <div v-for="p in observed" :key="p.id" class="acb-box">
              <b>{{ p.scenario }} · {{ p.combination }}</b>
              <small>{{ p.kind }} · {{ observationAuthor(p.actor, p.job) }} · {{ dateLabel(p.at) }}</small>
              <p>{{ p.action }} · {{ p.observation }}</p>
              <small>范围限制 · {{ p.limits || '仅限本次观察' }} · {{ p.version.slice(0, 12) }}</small>
              <button v-if="!version && reader?.version === detailReader.version" class="accent" @click="source(detailReader.specId, clauseId, p.id)">在 Playbook 查证</button>
            </div>
            <div v-for="d in opinions" :key="d.id" class="acb-box">
              <b>{{ d.answer }} · {{ d.review?.branch }}</b>
              <small
                >{{ d.to }} · {{ dateLabel(d.answeredAt) }} · {{ d.review?.combination }} · {{ d.review?.version.slice(0, 12) }}</small
              >
              <p v-if="d.reason">{{ d.reason }}</p>
              <p>未覆盖 · {{ d.review?.uncovered }}</p>
            </div>
          </template>
          <Button v-if="!version && reader?.version === detailReader.version" variant="outline" @click="source(detailReader.specId, clauseId)">查看原版条款</Button>
        </template>
        <p v-else>所选原版条款暂不可读</p>
      </div>
      <p v-else-if="taskId && !task || !canWrite" class="acb-scroll">原任务不可用，请核对访问权限。</p>
      <p v-else-if="task?.scope && !detailReader" class="acb-scroll">{{sourceError || '正在核实原版范围…'}}</p>
      <BoardIntake
        v-else-if="mode"
        ref="intake"
        @refresh="refresh"
        :board="contextBoard ?? data"
        :mode="mode"
        :team="team"
        :resume="resume"
        :show-scope="!!reading?.requirement && !task"
        :outside="task ? [] : outsideIds"
        @self="beginSelf($event, false, true, true)"
        @configure-channel="configureChannel"
        @keep="keepIntake"
        :origin="taskId || (reading ? 'reader:' + reading.clause : single ? 'single:' + single : undefined)"
        :parent="mode === '准备 Bot 草稿' ? undefined : task"
        :selected="task?.scope?.clauses ?? (single ? [single] : reading || view === 'scope' || mode === '建个人计划' ? selected : [])"
        :reader="detailReader"
        :drafts="drafts"
        :busy="deliveryBusy || linking"
        :automatic="canWrite && deliveryEnabled && !!pageDelivery && detailReader?.specId === deliverySource?.specId && detailReader?.version === deliverySource?.version"
        @verify="progressIntent({action:'auto',scope:selectedScope($event),verificationOnly:true})"
        @open="open"
        @cancel="back"
        @create="(a, k) => action(a, undefined, k)"
      />
    </SheetContent>
  </Sheet>
  <ExecutionProcess v-if="observedTask && observing && data" :key="[observing.identity, observing.task, observing.spec, observing.version].join('|')"
    :board="data" :task="observedTask" :busy="deliveryBusy" @attempt="viewObservedAttempt"
    @close="observing=undefined" @bot="executionJob" />
</template>
