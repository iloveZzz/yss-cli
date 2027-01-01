<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import AcceptanceGroups, { type AcceptanceGroup, type GroupedClause } from '@/components/workflow/AcceptanceGroups.vue'
import AcceptanceLanes, { type AcceptanceCard } from '@/components/workflow/AcceptanceLanes.vue'
import { useDecisionTime, workNext } from '@/features/acceptance-board'
import { coverage } from '../schemas/board'
import { Archive, CircleDot, FileQuestion, History, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Clock3, ListChecks, ListFilter, Pause, Search, Settings2, Square, UserRound, UserRoundCheck, X } from '@lucide/vue'
import { matchesReaderText, observationIndex } from '@yss/protocol/spec-reader'
import type { ProgressRun, ProgressView, TrialResult } from '@yss/protocol/board-progress'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import type { Reader } from '@/services/spec-reader'
import RequirementFacts from './RequirementFacts.vue'
import ExecutionLink from './ExecutionLink.vue'
import RecheckPanel from './RecheckPanel.vue'
import ScenarioOverview from './ScenarioOverview.vue'
import TrialDetails from './TrialDetails.vue'
import { canDelegate, recheckScope, readyToReview, splitRechecks } from '../schemas/recheck'
import CopyReference from '@/components/CopyReference.vue'
import { currentPreview, previewLabels } from '../schemas/evidence-preview'
import { feedbackReference, reviewLinks } from '../schemas/requirement-facts'
import { workStatus, type BoardSnapshot } from '@/services/acceptance-board'
import { requirementFilters, requirementGroups } from '../schemas/requirements'
import { needsDecision, outcomes, type outcomeRows, type ProgressIntent } from '../schemas/delivery'
import ClauseActions from './ClauseActions.vue'
import ProgressAction from './ProgressAction.vue'
import { availableForVerification, canFillGap, canRecord, describe, editionActions, observationSummary, precheckNotes, precheckSummary, progressLabel,
  manualWork, experienceRole, findingLabel, recheckHeld, reviewedLabel, ruleSection, statusLabel, verificationAction, verificationContext, attentionLabels } from '../schemas/acceptance'

type Row = ReturnType<typeof outcomeRows>[number]
const props = defineProps<{
  board: BoardSnapshot
  reader: Reader
  entries: Row[]
  labels: Map<string,string>
  delivery?: ProgressView
  busy: boolean
  canWrite: boolean
  local: boolean
}>()
const emit = defineEmits<{
  progress: [intent: ProgressIntent]
  open: [id: string, target?: string]
  clause: [id: string]
  source: [id:string, clause:string, fact?:string, section?:string]
  single: [mode: string, id: string]
  compose: [mode: string]
  records: []
  showTasks: [id: string]
}>()
const selected = defineModel<string[]>('selected', { required: true })
const current = defineModel<string>('current', { required: true })
const query = defineModel<string>('query', { required: true })
const status = defineModel<string>('status', { required: true })
const expanded = defineModel<string[]>('expanded', { required: true })
const layout = defineModel<string>('layout', { required: true })
const lane = defineModel<string>('lane', { required: true })
const folded = defineModel<string[]>('folded', { required: true })
const overviewLayout = computed(() => layout.value !== '列表')
const stages = [...coverage, '待核实归属']
const symbols = [CircleDot, CircleDashed, History, Archive, FileQuestion]
const side = ref<HTMLElement>()
const pane = ref<HTMLElement>()
const mobileList = ref(false)
const search = computed(() => query.value.trim())
const taskNumber = computed(() => /^#\d+$/.test(search.value) ? Number(search.value.slice(1)) : undefined)
const historicalSearch = computed(() => taskNumber.value !== undefined &&
  props.entries.some(row => row.work.some(work => work.number === taskNumber.value && work.deliveryHistory)))
const filtering = computed(() => !!(search.value || status.value))
const defaults = computed(() => props.delivery?.defaultClauses && new Set(props.delivery.defaultClauses))
const byRequirement = computed(() => status.value.startsWith('fr:'))
const known = computed(() => !!props.delivery || !props.local)
const canStart = computed(() => props.local && props.canWrite && !!props.delivery)
const hasDecision = (r: Row) => canStart.value && r.run && needsDecision(r.run)
const inventory = computed(() => new Map(props.delivery?.inspection?.map(item => [item.clause, item])))
const previews = computed(() => {
  const hints = new Map<string, { label: string; reason: string }>()
  if (props.local) for (const item of inventory.value.values()) {
    if (!item.preview || item.recheck) continue
    const preview = currentPreview(props.board.tasks.find(t => t.id === item.task), item)
    if (preview) hints.set(item.clause, { label: previewLabels[preview.state], reason: preview.reason })
  }
  return hints
})
const observations = computed(() => observationIndex(props.reader))
const factLabels = computed(() => {
  const labels = new Map<string, string>()
  for (const group of props.delivery?.reviews ?? []) for (const op of group.operations) for (const row of op.checks) {
    if (row.reviewedAt && !row.issue) labels.set(row.fact, '已采信')
    for (const prior of row.previous) labels.set(prior.fact, '查看反例')
  }
  return labels
})
const obstacle = (r: Row) => {
  if (r.run || !r.valid || !canStart.value) return
  const item = inventory.value.get(r.c.id)
  if (!item) return '本版工作尚未核实'
  if (item.reviewedAt || item.experience || item.recheck || item.trial) return
  if (item.reviewIssue) return item.reviewIssue
  if (item.action === 'blocked') return item.reason || '请先核对原任务'
  if (item.action === 'done') return '原任务已有验收依据，需核对当前版本'
}
const available = (r: Row) => canStart.value && availableForVerification(r, inventory.value.get(r.c.id))
const passed = (r: Row) => r.outcome === '已通过'
// Only search work already linked to a visible clause in this edition.
function matchesClause(c: Row['c']) {
  return matchesReaderText(c.id + ' ' + c.title, search.value) ||
    (!/^(?:ac-|fr-|av-ac)/i.test(search.value) && matchesReaderText(c.id.startsWith('FR-') ? describe(c) : c.summary, search.value))
}
const relevant = (r: Row) => taskNumber.value === undefined ? matchesClause(r.c) :
  r.work.some(work => work.number === taskNumber.value) || r.plans.some(plan=>plan.number===taskNumber.value)
// An existing task can still be tracked in a private plan. Only available rows can be dispatched.
const selectableForPlan = (r: Row) => r.valid && known.value && (!props.local || available(r) || !!r.run || !!manualWork(r) || !!r.recheck)
const saved = computed(() => new Map(props.delivery?.preparation?.awaitingReceiver?.map(item => [item.clause, item])))
const held = (row:Row) => available(row) && saved.value.has(row.c.id)
function phase(row:Row) {
  if (!row.valid) return row.outcome
  if (!known.value) return '待核实'
  if (row.run) return progressLabel(row.run)
  return props.labels.get(row.c.id) ?? row.outcome
}
function matchesState(r:Row, name:string) {
  if (!name || r.outcome===name) return true
  return r.run ? statusLabel(r.run)===name : phase(r)===name
}
function icon(r:Row) {
  if (passed(r)) return CircleCheck
  if (r.trial==='ready') return UserRoundCheck
  if (r.trial==='service') return Clock3
  if (r.experience) return r.experience.recorded ? UserRoundCheck : UserRound
  if (r.run && experienceRole(r.run)) return r.run.experienceRecorded ? UserRoundCheck : UserRound
  if (r.run && (r.run.blocker==='evidence' || r.run.testUpdate==='unknown' && r.run.gap) &&
      !r.run.needsDecision && !r.run.precheckHold) return Clock3
  if (r.recheck || hasDecision(r) || r.run?.phase==='blocked' || r.outcome==='未通过' || obstacle(r)) return CircleAlert
  if (r.run?.phase==='paused') return Pause
  if (r.run?.phase==='stopped') return Square
  const state = phase(r)
  if (state===reviewedLabel || state==='实测待核对' || state==='待采信') return UserRoundCheck
  if (state==='人工跟进') return UserRound
  return r.run || ['本人等待中','待配置','已保留'].includes(state) ? Clock3 : CircleDashed
}

// A shared clause belongs to every referenced requirement. The ledger, selection
// and filter use the clause id, never the number of times it appears in the tree.
const allGroups = computed(() => requirementGroups(props.reader, props.entries))
const total = computed(() => allGroups.value.filter(g => g.valid).length)
const accepted = computed(() => allGroups.value.filter(g => g.state==='已通过').length)
const groups = computed(() => allGroups.value.map(group => {
  const { fr, rows } = group
  const full = taskNumber.value === undefined && matchesClause(fr)
  const included = !byRequirement.value || status.value === 'fr:' + group.state
  const hits = included ? rows.filter(r => (full || relevant(r)) && (byRequirement.value || matchesState(r,status.value))) : []
  return {
    ...group, hits, passed: rows.filter(passed).length,
    pendingReview: rows.filter(r => r.measured || r.reviewAvailable).length,
    matched: !!hits.length || (!rows.length && full && included && (!status.value || byRequirement.value)),
  }
}))
const matched = computed(() => groups.value.filter(g => g.matched))
const matchedIds = computed(() => new Set(matched.value.flatMap(g => g.hits.map(row => row.c.id))))
// A condition with broken references can have no requirement row. It stays
// readable on the board, never selectable or silently counted as unlinked.
const matching = computed(() => props.entries.filter(row => matchedIds.value.has(row.c.id) ||
  (!row.valid && !byRequirement.value && matchesState(row, status.value) && relevant(row))))
const boardRows = computed(() => matching.value.filter(row => !lane.value || row.status === lane.value))
const visible = computed(() => overviewLayout.value ? new Set(boardRows.value.map(row => row.c.id)) : matchedIds.value)
const stageCounts = computed(() => stages.map(stage => matching.value.filter(r => r.status === stage).length))
const decisionTime = useDecisionTime(() => props.board.tasks)
const nextAction = (task: BoardSnapshot['tasks'][number]) => workNext(task, props.board, decisionTime.value).text
const cards = computed((): AcceptanceCard[] => boardRows.value.map(row => {
  const { c, status, work, plans, valid } = row
  const tasks = [...work, ...plans]
  const focus = tasks.find(t => !t.deliveryHistory && t.stage !== '已结束' && t.blocked) ??
    tasks.find(t => !t.deliveryHistory && t.stage !== '已结束')
  const hint = status === coverage[3] ? '已裁剪或延后，仅供查阅' : !valid ? '请核对规格中的编号和所属需求' :
    focus ? '#' + focus.number + ' · ' + (nextAction(focus) || workStatus(focus)) :
    tasks.length ? '工作已结束，查看验收依据' : ''
  return {
    id: c.id, title: c.title.replace('【已裁剪/延后】', ''), stage: status,
    refs: new Set(c.frRefs).size, count: tasks.length, summary: hint,
    verdict: valid && (row.run || row.reviewed || row.measured || row.outcome === '未通过' || passed(row)) ? phase(row) : '',
    attention: !!focus?.blocked || status === '待核实归属',
    selectable: props.canWrite && selectableForPlan(row), selected: selected.value.includes(c.id),
  }
}))
function workLabel(row: Row, card: AcceptanceCard) {
  if (card.count) return '查看 ' + card.count + ' 项'
  if (!card.selectable) return
  if (!props.local) return '我来处理'
  if (available(row)) return '安排工作'
}
// A shared condition is rendered once. An exact FR search takes precedence
// over the work's primary requirement, then the first remaining match.
const groupedCards = computed((): AcceptanceGroup[] => {
  const owners = new Map<string, string>()
  const term = search.value.toLowerCase()
  for (const { fr, hits } of matched.value) {
    for (const row of hits) {
      const owner = owners.get(row.c.id)
      if (!owner || fr.id.toLowerCase() === term || (owner.toLowerCase() !== term && row.fr === fr.id))
        owners.set(row.c.id, fr.id)
    }
  }
  const buckets = new Map<string, GroupedClause[]>()
  for (const [i, card] of cards.value.entries()) {
    const row = boardRows.value[i]
    const owner = owners.get(card.id) ?? row.outcome
    const bucket = buckets.get(owner) ?? []
    bucket.push({ ...card, references: row.c.frRefs, workLabel: workLabel(row, card) })
    buckets.set(owner, bucket)
  }
  return matched.value.flatMap(({ fr, valid, rows }) => {
    const items = buckets.get(fr.id)
    if (!items) return []
    return [{
      key: fr.id, title: valid ? fr.id + ' ' + fr.title : fr.title,
      total: valid ? rows.length : 0, linked: rows.filter(row => row.work.length || row.plans.length).length,
      rows: items.sort((a,b) => stages.indexOf(a.stage) - stages.indexOf(b.stage)),
    }]
  }).sort((a,b) => Number(!a.total) - Number(!b.total) ||
    Number(a.rows[0].stage !== coverage[0]) - Number(b.rows[0].stage !== coverage[0]))
})
// Searching reveals matches without disturbing the unfiltered fold state.
const filteredFolds = ref<string[]>([])
watch([search, status, lane], () => { filteredFolds.value = [] })
const collapsed = computed({
  get: () => filtering.value || lane.value ? filteredFolds.value : folded.value,
  set: (ids: string[]) => {
    if (filtering.value || lane.value) filteredFolds.value = ids
    else folded.value = ids
  },
})
function showRequirement(id: string) {
  layout.value = '列表'
  choose(id, true)
}
function pickGrouped(ids: string[], checked: boolean, group: string) {
  if (checked) current.value = group
  pick(toggle(selected.value, ids, checked))
}
function openGrouped(id: string, group: string) {
  current.value = group
  emit('clause', id)
}
function groupedAction(mode: string, id: string, group: string) {
  current.value = group
  if (mode === 'detail') locate(id)
  else if (mode === 'source') emit('source', props.reader.specId, id)
  else emit('single', mode, id)
}
function openWork(id: string, group: string) {
  const row = boardRows.value.find(row => row.c.id === id)
  if (!row) return
  if (row.work.length || row.plans.length) openGrouped(id, group)
  // Local work is arranged through the existing verification controls in the detail view.
  else if (props.local && available(row)) groupedAction('detail', id, group)
  else if (!props.local && props.canWrite && selectableForPlan(row)) groupedAction('我来处理', id, group)
}
function inspect(id: string) {
  const group = groupFor(id, true)
  if (!group) return emit('source', props.reader.specId, id)
  current.value = group.fr.id
  layout.value = '列表'
  locate(id)
}
function clearBoard() {
  lane.value = ''
  clearFilters()
}
const outside = computed(() => selected.value.filter(id => !visible.value.has(id)))
watch(saved, items => {
  if (current.value || filtering.value || !items.size) return
  const first = items.values().next().value
  const target = groups.value.find(g => g.fr.id===first?.requirement) ??
    groups.value.find(g => g.rows.some(r => r.c.id===first?.clause))
  if (target) {
    current.value = target.fr.id
    void nextTick(scrollToCurrent)
  }
}, {immediate:true})
const active = computed(() => matched.value.find(group => group.fr.id === current.value) ?? matched.value[0])
const rows = computed(() => active.value?.hits ?? [])
const recheck = computed(() => canStart.value && active.value?.valid ?
  recheckScope(props.reader, props.delivery, props.board.tasks,
    new Set(rows.value.filter(r => r.valid && !r.run).map(r => r.c.id))) : undefined)
const openTasks = computed(() => {
  const shown = new Set(rows.value.filter(r => r.valid && !r.run).map(r => r.c.id))
  const tasks = new Map<string,NonNullable<ReturnType<typeof manualWork>>>()
  for (const row of rows.value) {
    const task = manualWork(row)
    if (task && !task.hidden && !task.originLink && !task.unsynced && !recheck.value?.seen.has(row.c.id))
      tasks.set(task.id,task)
  }
  return [...tasks.values()].filter(t => !recheck.value?.affected.some(g => g.task.id === t.id) &&
    !recheck.value?.unavailable.some(g => g.task.id === t.id)).map(task => {
      const complete = canStart.value && !selecting.value && active.value?.valid && !active.value.blocked &&
        task.scope?.spec === props.reader.specId && task.scope.version === props.reader.version &&
        task.scope.clauses.every(id => shown.has(id)) && readyToReview(task, props.board, props.delivery)
      return { task, complete }
    })
})
const evidenceTasks = computed(() => {
  if (!canStart.value || !active.value?.valid) return []
  const ids = new Set(rows.value.filter(r => !recheck.value?.seen.has(r.c.id)).map(r => r.c.id))
  const targets = new Map<string, { task: string; number: number; ready: number; reviewed: number; experience: number }>()
  for (const group of props.delivery?.reviews ?? []) {
    const checks = group.operations.flatMap(op => op.checks).filter(row => ids.has(row.clause))
    if (!checks.length) continue
    const item = targets.get(group.task) ?? { task: group.task, number: group.number, ready: 0, reviewed: 0, experience: 0 }
    item.ready += checks.filter(row => !row.issue && !row.reviewedAt && !row.needsRetest).length
    item.reviewed += checks.filter(row => row.reviewedAt).length
    item.experience += checks.filter(row => row.reviewedAt && row.experience && !row.experience.notes?.length).length
    targets.set(group.task, item)
  }
  return [...targets.values()]
})
const summary = computed(()=>active.value?.valid && props.local ? precheckSummary(active.value.rows) : undefined)
const planned = computed(()=>active.value?.rows.filter(row=>row.plans.some(t=>t.stage!=='已结束')).length)
const work = (row:Row) => row.work.find(w=>!w.deliveryHistory && w.id===row.run?.task)
const notes = (row:Row) => row.run ? precheckNotes(row.run,work(row)) : []
const selectable = computed(() => rows.value.filter(selectableForPlan))
const choosing = ref(false)
const selecting = computed(() => props.canWrite && (choosing.value || !!selected.value.length))
const selectedRecheck = computed(() => !selecting.value ? recheck.value : !outside.value.length && canStart.value ?
  recheckScope(props.reader, props.delivery, props.board.tasks,
    new Set(rows.value.filter(row => row.valid && !row.run && selected.value.includes(row.c.id)).map(row => row.c.id))) : undefined)
// Keep a single checklist when the requirement and the local task cover
// the same conditions. Filtered sets and mixed verification retain their
// own controls and must never expand the set the user is confirming.
const integrated = computed(() => {
  if (!props.local || filtering.value || selecting.value || !active.value?.valid) return
  if (!selectedRecheck.value) {
    // Keep the same list after confirmation. Never project a partial,
    // superseded or unreviewed result as completed.
    if (evidenceTasks.value.length!==1 || !rows.value.length || !rows.value.every(passed)) return
    const task=props.board.tasks.find(t=>t.id===evidenceTasks.value[0].task)
    if (!task?.scope || task.stage!=='已结束' || task.result!=='成功' ||
        task.scope.spec!==props.reader.specId || task.scope.version!==props.reader.version) return
    const checks=new Map<string,TrialResult>()
    for (const review of props.delivery?.reviews??[]) {
      if (review.task!==task.id) continue
      for (const operation of review.operations) for (const check of operation.checks) {
        if (check.localTrial?.state==='ready' && check.reviewedAt && !check.issue && !check.needsRetest && !check.experience)
          checks.set(check.clause,check.localTrial)
      }
    }
    if (checks.size===rows.value.length && checks.size===task.scope.clauses.length &&
        rows.value.every(r=>checks.has(r.c.id))) return {checks,task,confirmed:true}
    return
  }
  const {trials,remaining}=splitRechecks(selectedRecheck.value)
  if (remaining.seen.size || trials.length!==1) return
  const batch=trials[0]
  const checks=new Map(batch.checks.map(c=>[c.ac.id,c.trial]))
  const clauses=batch.task.scope?.clauses
  if (!clauses || clauses.length!==checks.size || !clauses.every(id=>checks.has(id)) ||
      checks.size!==rows.value.length || !rows.value.every(r=>checks.has(r.c.id))) return
  return {checks,task:batch.task,confirmed:false}
})
// A finished task no longer has a trial panel. Keep its execution
// reachable here, including authorized work dispatched to a Bot.
const historyTasks = computed(() => {
  if (!props.local || selecting.value || integrated.value || !active.value?.valid) return []
  const ids=new Set(evidenceTasks.value.map(item=>item.task))
  for (const row of rows.value) {
    if (row.run?.task) ids.add(row.run.task)
    for (const task of row.work) if (task.stage==='已结束' && !task.deliveryHistory) ids.add(task.id)
  }
  for (const {task} of openTasks.value) ids.delete(task.id)
  if (selectedRecheck.value) for (const {task} of splitRechecks(selectedRecheck.value).trials) ids.delete(task.id)
  return props.board.tasks.filter(task=>ids.has(task.id) && task.scope?.spec===props.reader.specId &&
    task.scope.version===props.reader.version && !task.hidden && !task.unsynced)
})
const feedback = computed(() => {
  if (!canStart.value || filtering.value) return undefined
  const pending = rows.value.filter(r=>r.run && experienceRole(r.run) && !r.run.experienceRecorded)
  const row = pending[0]
  return pending.length===1 && row.run && !expanded.value.includes(row.c.id) && canRecord(row.run,work(row)) ? row.run : undefined
})
const allSelected = computed(() => selectable.value.every(r => selected.value.includes(r.c.id)))
const chosen = computed(() => props.entries.filter(row => selected.value.includes(row.c.id) && available(row)))
const canVerify = computed(() => canStart.value && !outside.value.length && !!chosen.value.length && selected.value.length<=1000)
const activeRequirement = computed(() => active.value?.valid ? active.value.fr.id : undefined)
function sourceFor(items:Row[], id = activeRequirement.value) {
  return id && items.every(r => r.c.frRefs?.includes(id)) ? id : undefined
}
const batch = computed(() => canVerify.value && props.delivery ?
  verificationAction(chosen.value.map(r=>r.c.id),props.delivery,
    chosen.value.length === selected.value.length ? '验收所选' : '仅验收可办 '+chosen.value.length+' 条',sourceFor(chosen.value)) : undefined)
function selfAction(items:Row[], single=false) {
  const clauses = items.map(r=>r.c.id)
  const sources = new Set(clauses.map(id=>saved.value.get(id)?.requirement))
  const requirement = sources.size===1 ? sourceFor(items,[...sources][0]) : sourceFor(items)
  const matches = [...new Set(items.flatMap(r=>r.work).filter(w=>!w.deliveryHistory))]
  const task = matches.length===1 && matches[0].canResumeSelf && !matches[0].originLink && !matches[0].delivery?.length &&
    matches[0].scope?.clauses.length===clauses.length && clauses.every(id=>matches[0].scope?.clauses.includes(id)) ? matches[0] : undefined
  const label = task ? '由我继续 #'+task.number+(single ? ' · 仅此条' : '') : single ? '我来处理此项' : '我来处理'
  return {label,intent:{action:'self' as const,clauses,
    requirement,resume:task?.id,single}}
}
const heldGroup = computed(() => {
  if (props.delivery?.receiver!==null || rows.value.length===1) return undefined
  const items = rows.value.filter(held)
  return items.length && items.length<=200 ? selfAction(items) : undefined
})
const scopeStats = computed(() => {
  const counts = new Map<string,number>()
  const group = active.value
  if (!group) return []
  for (const row of group.rows) {
    const label = row.run?.phase==='passed' ? '已通过' : row.run ? statusLabel(row.run) : phase(row)
    counts.set(label,(counts.get(label) ?? 0)+1)
  }
  return [...counts].map(([label,count])=>({label,count}))
})
const allStates=ref(false)
const focusStats=computed(()=>scopeStats.value.filter(part=>attentionLabels.includes(part.label)))
const compactStats=computed(()=>!filtering.value && !!focusStats.value.length && focusStats.value.length<scopeStats.value.length)
watch(activeRequirement,()=>{ allStates.value=false })
function filterGroup(label:string) {
  if (active.value) current.value = active.value.fr.id
  status.value = status.value===label ? '' : label
}
// When the last item leaves this status, stay on its requirement. Preserve
// search text, explicit selections and filters the user just changed.
watch([status,query,()=>props.reader.version,()=>active.value?.fr.id],
  ([label,term,version,id],[prior,text,previous,from]) => {
    if (!overviewLayout.value && known.value && !selecting.value && label && label===prior && term===text && version===previous &&
        from && from===current.value && from!==id) status.value=''
  })
const modeButton = ref<HTMLButtonElement>()
watch([() => props.reader.specId,() => props.reader.version,canStart], () => { choosing.value=false })
// Only explicit selection changes keep an empty picker open. A completed
// batch can still clear its selection in the parent and exit the mode.
function pick(ids: string[]) {
  choosing.value = !overviewLayout.value && !ids.length
  selected.value = ids
}
function chooseScope() {
  if (!selecting.value) choosing.value = true
  else pick(toggle(selected.value, selectable.value.map(r => r.c.id), !allSelected.value))
}
function cancelSelection(event?: KeyboardEvent) {
  if (!selecting.value || event?.defaultPrevented) return
  const target = event?.target
  if (target instanceof Element && !target.closest('.pick, .ac-row, .scope-action, .selection-bar')) return
  event?.preventDefault()
  event?.stopPropagation()
  const row = target instanceof Element ? target.closest('.check-body')?.querySelector<HTMLButtonElement>('.ac-row') : null
  choosing.value = false
  selected.value = []
  void nextTick(() => {
    const button = modeButton.value
    const destination = row ?? (button?.getClientRects().length ? button : side.value?.querySelector('input'))
    destination?.focus({ preventScroll: true })
  })
}
const states = computed(() => {
  const names = new Set([...props.labels.values(), ...props.entries.flatMap(r => r.run ? [statusLabel(r.run)] : []), ...outcomes])
  if (status.value && !byRequirement.value) names.add(status.value)
  names.delete('验收通过')
  return [{value:'',label:'全部状态'}, ...requirementFilters(allGroups.value,status.value), ...[...names].flatMap(name => {
    const count = props.entries.filter(r => matchesState(r,name)).length
    return count || status.value === name
      ? [{ value:name, group:outcomes.includes(name) ? '条件结果' : '当前进展', label:name + ' · ' + count + ' 条' }]
      : []
  })]
})
const fullGoal = ref(false)
const goal = computed(() => active.value ? describe(active.value.fr) : '')
const section = computed(() => props.local && active.value?.valid ? ruleSection(active.value.fr.summary) : undefined)
const longGoal = computed(() => goal.value.length > 200 && !search.value)
const actions = computed(() => {
  const group = active.value
  if (!group?.valid || !canStart.value || !props.delivery || !group.hits.length) return
  return editionActions(group.hits, props.delivery, false, group.fr.id, group.hits.length !== group.rows.length || group.blocked)
})
// The preview and the command are derived from exactly the same visible
// conditions. Never silently include another requirement or a filtered row.
const scenarios = computed(() => {
  if (!canStart.value || !active.value?.valid || active.value.blocked || selecting.value &&
      (outside.value.length || selected.value.some(id=>!rows.value.some(r=>r.c.id===id)))) return []
  return rows.value.flatMap(row=>{
    if (!available(row) || (selecting.value ? !selected.value.includes(row.c.id) :
        defaults.value && !defaults.value.has(row.c.id) && !held(row))) return []
    const fact=inventory.value.get(row.c.id)
    if (!fact?.scenario || fact.priorOpen || fact.action!=='create' || fact.reviewIssue || fact.observations ||
        (!fact.scenarioToken && (fact.scenario.kind==='local' || fact.scenario.kind==='service'))) return []
    return [{ac:row.c,plan:fact.scenario,token:fact.scenarioToken}]
  })
})
const autoChecks = computed(()=>scenarios.value.flatMap(({ac,token})=>token ? [{clause:ac.id,token}] : []))
const hasAutomatic = computed(()=>!!autoChecks.value.length && autoChecks.value.length<=200)
function startScenarios(clause?:string) {
  const checks=autoChecks.value.filter(c=>!clause || clause===c.clause)
  const requirement=activeRequirement.value
  if (!requirement || props.busy || !checks.length || checks.length>200) return
  emit('progress',{action:'scenarios',requirement,checks})
}
const startSelf = computed(() => {
  if (!canStart.value || props.delivery?.receiver !== null || !active.value?.valid ||
      !['retain','channel'].includes(actions.value?.primary?.intent.action ?? '')) return
  const items = rows.value.filter(r => available(r) && !inventory.value.get(r.c.id)?.priorOpen &&
    (!defaults.value || defaults.value.has(r.c.id) || held(r)))
  if (!items.length || items.length > 200) return
  const start = selfAction(items)
  return { ...start, label:start.intent.resume ? start.label : '我来验收 ' + items.length + ' 条' }
})
function scrollToCurrent() {
  side.value?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
}
function choose(id: string, focus = false) {
  if (!matched.value.some(g => g.fr.id === id)) clearFilters(false)
  current.value = id
  const move = focus || mobileList.value
  mobileList.value = false
  void nextTick(() => {
    if (move) pane.value?.querySelector('h2')?.focus({ preventScroll: true })
    pane.value?.scrollTo(0, 0)
    scrollToCurrent()
  })
}
function groupFor(id:string, filtered=false) {
  const candidates = groups.value.filter(g => (filtered ? g.hits : g.rows).some(r => r.c.id===id))
  const row = candidates[0]?.rows.find(r => r.c.id===id)
  if (!row) return
  const origin = work(row)?.scope?.primary || saved.value.get(id)?.requirement || row.fr
  return candidates.find(g => g.fr.id===current.value) ?? candidates.find(g => g.fr.id===origin) ?? candidates[0]
}
function locate(id: string) {
  layout.value = '列表'
  const target = groupFor(id)
  if (!target) return
  if (!target.hits.some(r => r.c.id === id)) clearFilters(false)
  choose(target.fr.id)
  expanded.value = toggle(expanded.value,[id],true)
  void nextTick(() => {
    const el = [...(pane.value?.querySelectorAll<HTMLElement>('[data-clause]') ?? [])].find(node => node.dataset.clause === id)
    el?.focus({preventScroll:true})
    el?.scrollIntoView({block:'nearest'})
  })
}
function readingPosition() {
  return {
    current: activeRequirement.value, list: side.value?.querySelector('.fr-list')?.scrollTop ?? 0,
    pane: pane.value?.scrollTop ?? 0, mobileList: mobileList.value, fullGoal: fullGoal.value, filteredFolds: filteredFolds.value,
  }
}
function restoreReadingPosition(saved: ReturnType<typeof readingPosition>) {
  // Group folds belong to the filter, independently of the selected detail pane.
  filteredFolds.value = saved.filteredFolds ?? []
  if (saved.current && saved.current !== activeRequirement.value) return
  mobileList.value = saved.mobileList
  fullGoal.value = saved.fullGoal
  void nextTick(() => {
    side.value?.querySelector('.fr-list')?.scrollTo(0, saved.list)
    pane.value?.scrollTo(0, saved.pane)
  })
}
defineExpose({
  readingPosition, restoreReadingPosition,
  locate, openList, focusRows: computed(() => overviewLayout.value ? boardRows.value : rows.value), activeRequirement,
  showMatches: () => { mobileList.value=true; side.value?.querySelector('.fr-list')?.scrollTo(0,0) },
  outsideIds: () => outside.value,
})
watch(() => active.value?.fr.id, () => { fullGoal.value = false; pane.value?.scrollTo(0, 0) })
function openList(anchor?:string) {
  layout.value = '列表'
  // Keep the open condition in context without clearing a filter or hiding the list on small screens.
  if (anchor) {
    const target = groupFor(anchor,true)
    if (target) {
      current.value=target.fr.id
      expanded.value=toggle(expanded.value,[anchor],true)
    }
  }
  mobileList.value = true
  void nextTick(() => {
    side.value?.querySelector('input')?.focus()
    if (anchor) scrollToCurrent()
  })
}
function clearFilters(focus = true) {
  query.value = status.value = ''
  if (focus) void nextTick(() => side.value?.querySelector('input')?.focus())
}
function toggle(list: string[], ids: string[], add: boolean) {
  return add ? [...new Set([...list, ...ids])] : list.filter(id => !ids.includes(id))
}
function command(action: 'history', run: ProgressRun) {
  emit('progress', {action, runs:[run.id]})
}
</script>
<template>
  <div class="requirements-workspace">
    <div :class="overviewLayout ? 'criteria-board' : ['requirements-layout', { 'show-list': mobileList, single: groups.length===1 && total===1 }]" @keydown.esc="cancelSelection">
      <template v-if="overviewLayout">
        <div ref="side" class="lane-tools">
          <div class="searchbox">
            <Search aria-hidden="true" />
            <Input v-model="query" type="search" aria-label="搜索需求或验收条件" placeholder="搜需求、验收或 #任务号" />
            <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="query=''; side?.querySelector('input')?.focus()"><X /></Button>
          </div>
          <SingleSelect v-if="known" v-model="status" aria-label="按进展或验收结果筛选" :options="states" :searchable="false" />
          <Button v-if="filtering || lane" variant="ghost" @click="clearBoard">清除筛选</Button>
          <small role="status">{{ historicalSearch ? '历史关联' : '本版可见' }} · {{ cards.length }} 条验收</small>
        </div>
        <div class="board-sections coverage-filter" role="group" aria-label="关联状态">
          <button :aria-pressed="!lane" @click="lane=''">全部 <b>{{ matching.length }}</b></button>
          <template v-for="(stage,i) in stages" :key="stage">
            <button v-if="i < 4 || stageCounts[i] || lane===stage" :aria-pressed="lane===stage" @click="lane=lane===stage?'':stage">
              <component :is="symbols[i]" aria-hidden="true" />{{ stage }} <b>{{ stageCounts[i] }}</b>
            </button>
          </template>
        </div>
        <AcceptanceGroups v-if="layout === '分组' && cards.length" v-model:folded="collapsed"
          :groups="groupedCards" :readonly="!canWrite" @open="openGrouped" @work="openWork"
          @pick="pickGrouped">
          <template #group="{ group }">
            <button v-if="group.total" class="subtle view-requirement" title="在列表中查看需求" :aria-label="'查看需求 ' + group.key"
              @click="showRequirement(group.key)"><span>查看需求</span><ChevronRight aria-hidden="true" /></button>
          </template>
          <template #actions="{ row, group }">
            <ClauseActions v-if="canWrite && (local ? group.total : row.selectable)" :label="row.id"
              :local="local" :allow-plan="row.selectable" @choose="groupedAction($event, row.id, group.key)" />
          </template>
        </AcceptanceGroups>
        <AcceptanceLanes v-else-if="cards.length" :cards="cards" :stages="stages" @open="inspect" @work="emit('showTasks',$event)">
          <template #pick="{row}">
            <label v-if="canWrite && (row.selectable || row.selected)" class="lane-pick pick">
              <Checkbox class="batch-checkbox" :aria-label="'选择 ' + row.id" :model-value="row.selected"
                @update:model-value="pick(toggle(selected,[row.id],$event===true))" />
            </label>
          </template>
          <template #actions="{row}">
            <ClauseActions v-if="!local && row.selectable" :label="row.id" @choose="emit('single',$event,row.id)" />
          </template>
        </AcceptanceLanes>
        <div v-else class="acb-empty">
          <ListChecks />{{ entries.length ? '没有匹配的验收条件' : '本版尚无验收条件' }}
          <Button v-if="!lane && matched.some(g => g.valid)" variant="outline" @click="openList()">查看需求列表</Button>
          <Button v-if="filtering || lane" variant="outline" @click="clearBoard">清除筛选</Button>
        </div>
      </template>
      <template v-else>
      <aside ref="side" class="requirements" aria-label="需求列表">
        <div class="searchbox">
          <Search />
          <Input v-model="query" aria-label="搜索需求或验收条件" aria-description="输入 # 和任务号可查关联条件" placeholder="搜需求、验收或 #任务号" />
          <Button v-if="query" class="clear" variant="ghost" aria-label="清空搜索" @click="query=''; side?.querySelector('input')?.focus()"><X /></Button>
        </div>
        <div class="list-head">
          <span v-if="filtering">匹配 {{ matched.filter(g => g.valid).length }} 项需求</span>
          <span v-else-if="!total">本期无验收需求</span>
          <span v-else-if="known">需求 {{ accepted }}/{{ total }} 已通过</span>
          <span v-else>需求 {{ total }} 项</span>
          <SingleSelect v-if="known" v-model="status" aria-label="按进展或验收结果筛选" :options="states" :searchable="false" />
        </div>
        <div v-if="filtering" class="filter-note">
          <span role="status">{{ historicalSearch ? '历史关联' : '命中' }} {{ visible.size }} 条<template v-if="rows.length!==visible.size"> · 本组 {{rows.length}} 条</template></span>
          <Button variant="ghost" @click="clearFilters()"><X />清除筛选</Button>
        </div>
        <div class="fr-list">
          <Button v-for="group in matched" :key="group.fr.id" variant="ghost" :aria-pressed="active === group" @click="choose(group.fr.id)">
            <span class="fr-title">
              <small v-if="group.valid">{{ group.fr.id }}</small>
              {{ group.fr.title }}
            </span>
            <span v-if="group.valid" class="frac">
              <small :class="{green:group.state==='已通过',warn:group.state==='未通过'}">{{ known ? group.state : '待核实' }}</small>
              <small v-if="group.blocked">归属待核对</small>
              <small v-else-if="group.rows.length" :aria-label="'已通过条件 '+group.passed+' 条，共 '+group.rows.length+' 条'">{{ known ? group.passed : '—' }}/{{ group.rows.length }}</small>
              <small v-else>未关联</small>
            </span>
            <small v-else>{{ group.rows.length }} 条</small>
          </Button>
          <p v-if="!matched.length" class="quiet">{{ filtering ? '没有匹配需求。' : '本版尚无需求。' }}
          </p>
        </div>
      </aside>
      <section v-if="!active" class="empty focus-pane">
        <p>{{ filtering ? '没有匹配的需求，已保留原选择。' : '未识别到需求或验收条件，请核对规格原文。' }}</p>
        <Button v-if="filtering" variant="outline" @click="clearFilters()">显示全部需求</Button>
        <Button variant="ghost" class="mobile-back" @click="openList()">查看需求<ChevronDown /></Button>
      </section>
      <section v-else ref="pane" class="focus-pane" :class="{ integrated: !!integrated }" :aria-label="active.fr.title">
        <div class="requirement-content">
        <div class="overview">
        <div class="eyebrow">
          <Button variant="ghost" class="mobile-back" @click="openList()"><ListFilter />需求列表</Button>
          <span v-if="active.valid">{{ active.fr.id }}</span>
          <b v-if="active.valid && known" :class="{green:active.state==='已通过',warn:active.state==='未通过'}">{{ active.state }}</b>
          <span v-if="active.valid && known && active.rows.length && !integrated && active.state!=='已通过'">已通过 {{ active.passed }}/{{ active.rows.length }} 条</span>
          <span v-if="active.valid && known && active.pendingReview && active.pendingReview!==active.rows.length">
            {{ active.pendingReview }} 条实测待核对
          </span>
          <span v-if="planned">我的计划覆盖 {{planned}} 条 · 仅自己可见</span>
          <Button v-if="filtering" class="mobile-back" variant="ghost" @click="clearFilters(false)"><X />清除筛选</Button>
        </div>
        <div class="requirement-title">
          <h2 tabindex="-1">{{ active.fr.title }}</h2>
          <Button v-if="startSelf && !hasAutomatic" :disabled="busy || selecting" @click="emit('progress', startSelf.intent)">{{ startSelf.label }}</Button>
          <ProgressAction v-else-if="actions?.primary && !hasAutomatic" :action="actions.primary" :busy="busy || selecting" @progress="emit('progress',$event)" />
          <ProgressAction v-if="actions?.pause" :action="actions.pause" :busy="busy" @progress="emit('progress',$event)" />
        </div>
        <p v-if="goal || section" class="goal">{{ longGoal && !fullGoal ? goal.slice(0,200)+'…' : goal }}
          <button v-if="longGoal" class="subtle" :aria-expanded="fullGoal" @click="fullGoal=!fullGoal">
            {{ fullGoal ? '收起' : '展开全文' }}<ChevronDown :class="{turned:fullGoal}" />
          </button>
          <button v-if="section" class="subtle" @click="emit('source',reader.specId,active.fr.id,undefined,section)">查看完整规则与例外<ChevronRight /></button>
        </p>
        <ScenarioOverview v-if="scenarios.length" :key="reader.version+active.fr.id" :items="scenarios" :busy="busy"
          @start="startScenarios()" />
        </div>
        <RecheckPanel v-if="selectedRecheck" class="review-next" :integrated="!!integrated" :scope="selectedRecheck" :reader="reader" :busy="busy"
          :with-assistant="canDelegate(selectedRecheck, delivery?.receiver)"
          @open="emit('open',$event)" @refresh="emit('progress',{action:'checkResults',clauses:$event})"
          @verify="emit('progress',{action:'recheck',clauses:$event,requirement:activeRequirement})" />
        <aside v-else-if="integrated?.confirmed" class="review-next reviewed-summary" aria-label="验收结果">
          <div class="tools">
            <button class="subtle" @click="emit('open',integrated.task.id,'review')">
              任务 #{{ integrated.task.number }} · 已完成<ChevronRight aria-hidden="true" />
            </button>
            <ExecutionLink :task="integrated.task" />
          </div>
          <b><CircleCheck aria-hidden="true" />{{integrated.checks.size}} 条已确认</b>
          <p>展开清单中的任一条，可对照预期和实测结果。</p>
        </aside>
        <div class="criteria">
        <div v-for="{task, complete} in openTasks" :key="task.id" class="next-step" :class="{ready:complete}">
          <button type="button" class="subtle" @click="emit('open',task.id)">任务 #{{ task.number }} · {{ workStatus(task) }}<ChevronRight /></button>
          <template v-if="complete">
            <span>实测已齐，逐条核对后计入验收。</span>
            <Button :disabled="busy" @click="emit('progress',{action:'finishReview',task:task.id,revision:task.revision})">
              完成任务并核对 {{ task.scope!.clauses.length }} 条实测<ChevronRight />
            </Button>
          </template>
          <span v-else class="task-next">{{ nextAction(task) }}</span>
          <ExecutionLink :task="task" />
        </div>
        <div v-if="evidenceTasks.length && !integrated?.confirmed" class="tools review-next">
          <Button v-for="item in evidenceTasks" :key="item.task" :variant="item.ready && !selectedRecheck ? 'default' : 'outline'" :disabled="busy"
            @click="emit('open', item.task, 'review')">
            #{{ item.number }} · {{ item.ready ? '核对工程实测 '+item.ready+' 条' : item.experience ? '记录体验' : '查看工程实测' }}<ChevronRight />
          </Button>
          <small v-if="evidenceTasks.some(item=>item.experience)">实测已确认，体验意见单独记录。</small>
          <small v-else-if="evidenceTasks.some(item=>item.reviewed)">实测已确认，签收状态不变。</small>
        </div>
        <div v-if="historyTasks.length" class="tools previous-executions">
          <ExecutionLink v-for="task in historyTasks" :key="task.id" :task="task" :numbered="historyTasks.length>1" />
        </div>
        <p v-if="active.blocked" class="warn">本需求有编号或关联待核对，请查看规格原文。</p>
        <div v-if="active.valid && known && !integrated && (scopeStats.length>1 || status)" class="section-title">
          <div class="scope-status" role="status">
            <button v-for="part in compactStats && !allStates ? focusStats : scopeStats" :key="part.label" :data-state="part.label"
              :disabled="!!search && !matchesClause(active.fr) && !active.rows.some(r=>relevant(r) && matchesState(r,part.label))"
              :aria-pressed="status===part.label" @click="filterGroup(part.label)">
              <i aria-hidden="true" />{{part.label}} {{part.count}} 条
            </button>
            <button v-if="compactStats" :aria-expanded="allStates" @click="allStates=!allStates">
              {{allStates?'收起进度':'其他进度'}}<ChevronDown :class="{turned:allStates}" />
            </button>
          </div>
        </div>
        <div v-if="summary" class="next-step">
          <span role="status">{{summary}}</span>
          <button v-if="feedback" class="subtle" :disabled="busy || selecting" @click="emit('progress',{action:'finding',runs:[feedback.id]})">记录体验</button>
        </div>
        <div v-if="heldGroup && !startSelf && !hasAutomatic" class="next-step">
          <Clock3 aria-hidden="true" />
          <span>暂无可运行测试的频道成员，已保留待验范围。</span>
          <button v-if="actions?.primary?.intent.action!=='channel'" class="subtle channel-action" :disabled="busy" @click="emit('progress',{action:'channel'})"><Settings2 aria-hidden="true" />配置频道</button>
          <button class="subtle" :disabled="busy || selecting" @click="emit('progress',heldGroup.intent)">
            {{heldGroup.label}} · {{heldGroup.intent.clauses.length===1 ? heldGroup.intent.clauses[0] : '待配置 '+heldGroup.intent.clauses.length+' 条'}}
          </button>
        </div>
        <div v-else-if="canStart && !scenarios.length && delivery?.receiver===null && rows.some(available)" class="tools optional-channel">
          <button class="subtle channel-action" :disabled="busy" @click="emit('progress',{action:'channel'})"><Settings2 aria-hidden="true" />配置频道</button>
        </div>
        <div class="section-title checks-title">
          <h3>{{ integrated ? '体验清单' : '验收条件' }} <small>{{ rows.length===active.rows.length ? rows.length : '筛选出 '+rows.length+' 条' }}</small></h3>
          <button v-if="canWrite && selectable.length" ref="modeButton" class="subtle scope-action" :class="{choosing:selecting}" @click="chooseScope">
            <ListChecks aria-hidden="true" />{{ !selecting ? '选择范围' : allSelected ? '取消本组' : '全选本组' }}
          </button>
        </div>
        <p v-if="!rows.length" class="quiet">此需求暂无有效验收条件，暂不能判定通过。</p>
        <div v-for="row in rows" :key="row.c.id" class="check-line">
          <Collapsible class="check-body" :class="{picked:selecting && selected.includes(row.c.id)}"
            :open="expanded.includes(row.c.id)" @update:open="expanded=toggle(expanded,[row.c.id],$event)">
            <label v-if="selecting && (selectableForPlan(row) || selected.includes(row.c.id))" class="pick">
              <Checkbox class="batch-checkbox" :aria-label="'选择 ' + row.c.id" :model-value="selected.includes(row.c.id)"
                @update:model-value="pick(toggle(selected,[row.c.id],$event===true))" />
            </label>
            <CollapsibleTrigger as-child>
              <button class="ac-row" :data-clause="row.c.id" :data-phase="phase(row)">
                <component :is="icon(row)" aria-hidden="true" :class="{green:passed(row),warn:icon(row)===CircleAlert}" />
                <small>{{ row.c.id }}</small>
                <span class="criterion">
                  <b>{{ row.c.title }}<small v-if="(row.c.frRefs?.length ?? 0)>1"> · 共享</small>
                    <small v-if="row.valid && defaults && !defaults.has(row.c.id)"> · 采用范围待核对</small>
                    <small v-if="!integrated && previews.has(row.c.id) && !row.measured"> · {{ previews.get(row.c.id)?.label }}</small>
                    <small v-if="inventory.get(row.c.id)?.priorOpen"> · 原版任务未结束</small></b>
                  <span v-if="!expanded.includes(row.c.id) && describe(row.c) && describe(row.c)!==row.c.title">{{ describe(row.c) }}</span>
                </span>
                <span class="result" :class="{green:passed(row),warn:icon(row)===CircleAlert}">{{ phase(row) }}</span>
                <ChevronDown :class="{turned:expanded.includes(row.c.id)}" aria-hidden="true" />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent class="points">
              <dl class="check-steps">
                <template v-if="verificationContext(row.c).steps && verificationContext(row.c).steps!==describe(row.c)">
                  <dt>前提与操作</dt><dd>{{verificationContext(row.c).steps}}</dd>
                </template>
                <template v-if="verificationContext(row.c).points.length>1">
                  <dt>预期结果</dt>
                  <dd><ol><li v-for="(point,index) in verificationContext(row.c).points" :key="index">{{ point }}</li></ol></dd>
                </template>
                <template v-else-if="describe(row.c)"><dt>预期结果</dt><dd>{{ describe(row.c) }}</dd></template>
                <template v-if="verificationContext(row.c).method || verificationContext(row.c).boundary">
                  <dt>验收方式</dt><dd>{{[verificationContext(row.c).method,verificationContext(row.c).boundary].filter(Boolean).join(' · ')}}</dd>
                </template>
              </dl>
              <p v-if="verificationContext(row.c).invalid" class="warn">验证范围或环境要求不明确，请核对约定。</p>
              <div v-for="note in notes(row)" :key="note.label" class="finding">
                <b>{{note.label}} · 任务 #{{work(row)?.number}}</b>
                <p>{{note.text}}</p>
              </div>
              <div v-if="feedbackReference(row,reader)" class="tools">
                <CopyReference label="复制签收依据" :subject="row.c.id" :text="feedbackReference(row,reader)!" />
                <button class="subtle" @click="emit('open',row.run!.task)">查看原任务</button>
                <small>已记反馈。需签收时，由有权人员核对原件并在团队任务中决定。</small>
              </div>
              <div v-if="!local && row.valid" class="tools">
                <Button v-for="link in reviewLinks(row,board,reader)" :key="link.id+link.target" variant="outline"
                  @click="emit('open',link.id,link.target)">{{ link.label }}</Button>
              </div>
              <template v-if="integrated?.checks.has(row.c.id)">
                <p v-if="integrated.checks.get(row.c.id)?.service" class="reading">
                  实测结果　{{ integrated.checks.get(row.c.id)?.service?.observation }}
                </p>
                <TrialDetails :trial="integrated.checks.get(row.c.id)!" :clause="row.c.id" />
              </template>
              <p v-else-if="previews.has(row.c.id)" class="quiet">验收预览 · {{ previews.get(row.c.id)?.reason }}</p>
              <p v-if="inventory.get(row.c.id)?.priorOpen" class="quiet">本条在原版已有未结束任务，可展开需求摘要回查。明确需要时可在本版单独补验。</p>
              <p v-if="row.experience" class="quiet">{{ row.reason }}</p>
              <p v-if="obstacle(row)" class="warn">{{ obstacle(row) }}</p>
              <p v-if="!integrated?.confirmed && phase(row)===reviewedLabel" class="quiet">已保留本人核对结果。需要正式验收时可单独补验，不会重复安排本人工作。</p>
              <div v-if="row.valid && observations.has(row.c.id)" class="tools references">
                <span>原始实测 {{ observations.get(row.c.id)?.size }} 条</span>
                <button v-for="fact in observations.get(row.c.id)?.values()" :key="fact.id" class="subtle"
                  @click="emit('source',reader.specId,row.c.id,fact.id)">{{ factLabels.get(fact.id) ?? '查看实测' }} · {{fact.scenario}}<ChevronRight /></button>
              </div>
              <p v-if="row.run && observationSummary(row.run)" class="quiet">{{observationSummary(row.run)}}</p>
              <p v-if="row.run?.priorReason && !row.run.renewal && !row.run.priorPass">上次原因 · {{row.run.priorReason}}</p>
              <p v-if="row.run?.reason && row.run.phase!=='passed'"
                :class="{excerpt:row.run.blocker!=='evidence'}">{{ row.run.reason }}</p>
              <p v-if="row.run?.evidence.some(e=>e.stage==='自动写回' && e.result==='passed' && e.receipt)">本机已写回</p>
              <div class="tools">
                <Button v-if="row.run && canStart && canRecord(row.run,work(row))" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'finding',runs:[row.run.id]})">{{findingLabel(row.run)}}</Button>
                <Button v-if="row.run?.renewal?.token && canStart && rows.length>1" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'renew',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只核对本条'}}</Button>
                <Button v-else-if="row.run && canStart && rows.length>1 && canFillGap(row.run,work(row))" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'gap',runs:[row.run.id]})">{{row.run.precheckHold ? '修复后复验' : '只补验本条'}}</Button>
                <Button v-else-if="row.run && canStart && rows.length>1 && recheckHeld(row.run)" variant="outline" :disabled="busy"
                  @click="emit('progress',{action:'resume',runs:[row.run.id]})">{{row.run.currentTarget ? '按当前 Home 验收' : '修复后复验'}}</Button>
                <Button v-if="row.run" variant="outline" @click="command('history',row.run)">执行依据</Button>
                <Button v-else-if="autoChecks.some(c=>c.clause===row.c.id)" variant="outline" :disabled="busy"
                  @click="startScenarios(row.c.id)">只验证此项</Button>
                <template v-else-if="available(row) && delivery">
                  <Button v-if="!delivery.preparation?.clauses.includes(row.c.id) || delivery.receiver!==null" variant="outline" :disabled="busy"
                    @click="emit('progress',verificationAction([row.c.id],delivery,'验收此项',activeRequirement,true).intent)">
                    {{delivery.receiver===null ? '保留此项' : held(row) ? '继续验收此项' : phase(row)===reviewedLabel ? '补验此项' : '验收此项'}}
                  </Button>
                  <Button variant="outline" :disabled="busy" @click="emit('progress',selfAction([row],true).intent)">{{selfAction([row],true).label}}</Button>
                </template>
                <Button variant="ghost" @click="emit('clause',row.c.id)">原文与关联工作</Button>
                <ClauseActions v-if="!local && canWrite && row.valid" :label="row.c.id" @choose="emit('single',$event,row.c.id)" />
              </div>
              <div v-if="row.work.some(t=>t.id!==integrated?.task.id) || row.plans.length || (row.c.frRefs?.length ?? 0)>1" class="tools references">
                <button v-for="plan in row.plans" :key="plan.id" class="subtle" @click="emit('open',plan.id)">
                  我的计划 #{{plan.number}} · {{workStatus(plan)}}
                </button>
                <button v-for="work in row.work.filter(t=>t.id!==integrated?.task.id)" :key="work.id" class="subtle" @click="emit('open',work.id)">
                  {{ work.originLink?.title }} #{{ work.number }} · {{ work.deliveryHistory ? '历史关联' : work.id===row.run?.task ? '当前任务' : workStatus(work) }}
                </button>
                <button v-for="id in row.c.frRefs?.filter(x=>x!==active?.fr.id && groups.some(g=>g.fr.id===x))"
                  :key="id" class="subtle" @click="choose(id,true)">共享 {{ id }}<ChevronRight /></button>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
        <RequirementFacts v-if="active.valid" :key="reader.specId + active.fr.id" :reader="reader" :board="board"
          :fr="active.fr.id" :rows="active.rows" :blocked="active.blocked"
          @open="emit('open',$event)" @source="(id,clause,fact)=>emit('source',id,clause,fact)" />
        </div>
        </div>
      </section>
      </template>
      <div v-if="selecting" class="selection-bar" role="group" aria-label="批量操作">
        <div class="tools selection-info">
          <div class="tools" role="status">
            <b>已选 {{ selected.length }} 条</b>
            <Button v-if="outside.length" variant="ghost" @click="pick(selected.filter(id=>visible.has(id)))">移除筛选外 {{ outside.length }} 条</Button>
            <span v-else-if="selected.length>1000">每次最多 1000 条</span>
            <span v-else-if="selectedRecheck && !overviewLayout">本需求 {{selectedRecheck.seen.size}} 条可在上方查看复验范围</span>
            <span v-else-if="canStart && selected.length!==chosen.length">{{selected.length-chosen.length}} 条已有任务或依据，不重复交办{{selected.length>200 ? '。个人计划最多选 200 条' : ''}}</span>
            <span v-else-if="!overviewLayout && selected.length && selected.some(id=>!rows.some(r=>r.c.id===id))">本组 {{rows.filter(r=>selected.includes(r.c.id)).length}} 条，其余来自其他需求</span>
          </div>
          <Button variant="ghost" @click="cancelSelection()"><X aria-hidden="true" />取消选择</Button>
        </div>
        <div class="tools selection-actions">
          <Button v-if="hasAutomatic && autoChecks.length===selected.length" :disabled="busy"
            @click="startScenarios()">自动验证所选 {{autoChecks.length}} 条</Button>
          <ProgressAction v-else-if="batch" :action="batch" :busy="busy" @progress="emit('progress',$event)" />
          <Button v-else-if="!local" :disabled="busy || !selected.length || !!outside.length" @click="emit('compose','交办任务')">普通交办</Button>
          <Button v-if="canVerify && chosen.length===selected.length && chosen.length<=200 && !hasAutomatic" variant="outline" :disabled="busy"
            @click="emit('progress',selfAction(chosen).intent)">{{selfAction(chosen).label}}</Button>
          <Button v-if="selected.length && !outside.length && selected.length<=200" variant="ghost" :disabled="busy"
            @click="emit('compose','建个人计划')">建个人计划</Button>
          <ClauseActions v-if="!local && selected.length && !outside.length" label="批量" secondary @choose="emit('compose',$event)" />
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped src="./requirement-workspace.css"></style>
