import { computed, ref, shallowRef, watch } from 'vue'
import {
  collectConversationRows, collectDeliveryRows, formatOverviewTime, missingEvidence, nextCandidate, operationOutcomes, sampleDeliveryTasks,
  sampleOperation, type Candidate, type Decision, type DeliveryTask, type EngineeringTarget, type EvidenceState,
  type OperationKind, type OperationOutcome, type OverviewRead, type OverviewRow,
} from './overview'
import type { Scene } from './model'
import type { useBotWorkspace } from './useBotWorkspace'

export const demoReadTime = '14:26'

export type OverviewDemoAction = 'read-error' | 'disconnect' | 'refresh' | 'other-entry' | 'remote-answer'
  | 'local-admission' | 'channel-stop' | 'engineering-hold' | 'triage-revoke' | 'new-candidate' | 'new-candidate-hidden'

export type OriginAction =
  | { kind: 'mandate'; reply: string }
  | { kind: 'recover-check' | 'recover' }
  | { kind: 'operation-variant'; variant: OperationKind }
  | { kind: 'operation-outcome'; outcome: OperationOutcome }
  | { kind: 'operation-check' }
  | { kind: 'evidence-smoke'; state: EvidenceState }
  | { kind: 'evidence-review'; state: 'valid' | 'failed' }
  | { kind: 'evidence-open' }
  | { kind: 'evidence-add'; id: string; artifact: string }
  | { kind: 'accept'; decision: Decision; note: string; loseResponse: boolean }
  | { kind: 'accept-outcome'; outcome: 'saved' | 'failed' }
  | { kind: 'accept-check' }

interface DemoRecords {
  tasks: DeliveryTask[]
  triageVisible: boolean
}

function recordKey(scene: Scene) {
  return 'yss-bots-prototype:overview-v1:' + scene
}

function loadRecords(scene: Scene, reset = false): DemoRecords {
  if (!reset) {
    try {
      const data = window.localStorage.getItem(recordKey(scene))
      if (data) {
        const saved = JSON.parse(data) as DemoRecords
        for (const task of saved.tasks) task.listed = undefined
        return saved
      }
    } catch { /* An isolated file preview can work in memory. */ }
  }
  return { tasks: sampleDeliveryTasks(scene), triageVisible: true }
}

function writeReceipt(candidate: Candidate) {
  const request = candidate.request
  if (!request) return
  request.outcome = 'saved'
  const endedAt = request.reportedAt ?? Date.now()
  candidate.receipt = {
    request: request.id, decision: request.decision, note: request.note, time: formatOverviewTime(endedAt), endedAt,
  }
}

export function useBotOverview(workspace: ReturnType<typeof useBotWorkspace>) {
  const records = ref(loadRecords(workspace.scene.value))
  const read = shallowRef<OverviewRead>('ready')
  const staleSource = shallowRef<'conversation' | 'all' | ''>('')
  const cachedRows = shallowRef<{ origin: OverviewRow[]; shared: OverviewRow[] }>()
  const { otherEntry } = workspace
  const demoNotice = shallowRef('')
  const filters = ref({ bot: 'all', project: 'all', kind: 'all' })
  const triageOpen = shallowRef(false)
  const tasks = computed(() => records.value.tasks.filter(task => records.value.triageVisible || !task.triage))
  function projectRows(sharedEntry: boolean) {
    const { sessions, channels, bots, projects } = workspace.data.value
    return [
      ...collectConversationRows(sessions, channels, bots, projects, workspace.attentionFor(sharedEntry)),
      ...collectDeliveryRows(tasks.value, sharedEntry),
    ].sort((a, b) => {
      const order = { attention: 0, running: 1, recent: 2 }
      const sectionOrder = order[a.section] - order[b.section]
      if (sectionOrder) return sectionOrder
      if (a.section === 'attention') return a.time.localeCompare(b.time)
      // Earlier demo records may only have a clock label.
      return (b.endedAt ?? 0) - (a.endedAt ?? 0) || b.time.localeCompare(a.time)
    })
  }

  const liveRows = computed(() => projectRows(otherEntry.value))
  const rows = computed(() => {
    if (read.value === 'error') return []
    if (read.value === 'stale') {
      const allowed = new Set(tasks.value.map(task => task.id))
      const snapshot = otherEntry.value ? cachedRows.value?.shared : cachedRows.value?.origin
      return (snapshot ?? []).filter(row => row.target.kind !== 'engineering' || allowed.has(row.target.id))
    }
    return liveRows.value
  })
  const total = computed(() => read.value === 'error' ? null : rows.value.filter(row => row.section === 'attention').length)

  watch(records, value => {
    try { window.localStorage.setItem(recordKey(workspace.scene.value), JSON.stringify(value)) }
    catch { /* Use the same state for the current rehearsal. */ }
  }, { deep: true })

  function resetFilters() {
    filters.value = { bot: 'all', project: 'all', kind: 'all' }
  }

  function load(scene: Scene, reset: boolean) {
    records.value = loadRecords(scene, reset)
    read.value = 'ready'
    staleSource.value = ''
    cachedRows.value = undefined
    otherEntry.value = false
    demoNotice.value = ''
    triageOpen.value = false
    resetFilters()
  }

  function markStale(source: 'conversation' | 'all') {
    if (read.value !== 'ready') return
    cachedRows.value = { origin: projectRows(false), shared: projectRows(true) }
    staleSource.value = source
    read.value = 'stale'
  }

  function simulate(event: OverviewDemoAction) {
    demoNotice.value = ''
    switch (event) {
      case 'read-error':
        read.value = 'error'
        return
      case 'disconnect':
        markStale('all')
        return
      case 'refresh':
        read.value = 'ready'
        staleSource.value = ''
        cachedRows.value = undefined
        for (const task of tasks.value) task.listed = undefined
        return
      case 'other-entry':
        otherEntry.value = !otherEntry.value
        demoNotice.value = otherEntry.value ? '正在查看另一入口的共享记录。' : '已返回原发起入口。'
        return
      case 'remote-answer':
        markStale('conversation')
        if (workspace.simulateOverviewConversation('answer')) {
          demoNotice.value = '另一入口已保存原问题的答复。可从保留的卡片打开原问题。'
        } else read.value = 'ready'
        return
      case 'local-admission':
        if (workspace.simulateOverviewConversation('admission')) demoNotice.value = '原受理结果只在发起入口等待核对。'
        return
      case 'channel-stop':
        if (workspace.simulateOverviewConversation('channel-stop')) demoNotice.value = '频道原轮已有一个独立的停止核对。'
        return
      case 'engineering-hold': {
        const task = tasks.value.find(item => item.triage)
        if (!task || task.stage !== 'closed') return
        task.stage = 'mandate'
        task.note = '项目负责人需要决定是否先修复窄屏焦点，再继续交付。'
        demoNotice.value = '员工目录交付已进入人工挂起。'
        return
      }
      case 'triage-revoke':
        records.value.triageVisible = false
        demoNotice.value = '已重新核对范围。当前帐号的相关工程与分诊权限已收回。'
        return
      case 'new-candidate':
      case 'new-candidate-hidden': {
        const task = tasks.value.find(item => item.current === 'A')
        if (!task || !nextCandidate(task)) return
        if (event === 'new-candidate-hidden') {
          task.hiddenHistory = 'A'
          task.listed = undefined
          demoNotice.value = '另一入口已冻结候选 B。候选 A 已收起，可验证先前保存的旧链接。'
        } else demoNotice.value = '另一入口已冻结候选 B。可打开原来指向候选 A 的卡片。'
      }
    }
  }

  function apply(target: EngineeringTarget, action: OriginAction): string {
    if (read.value !== 'ready') return '工作台记录尚待更新，请回到总览重新读取。'
    const task = tasks.value.find(item => item.id === target.id)
    if (!task) return '当前范围无法读取这项工程记录。'
    const candidate = task.candidates.find(item => item.id === target.candidate && item.id !== task.hiddenHistory)

    switch (action.kind) {
      case 'mandate':
        if (task.stage !== 'mandate' || !action.reply.trim()) return ''
        task.mandateAnswer = action.reply.trim()
        task.stage = 'running'
        task.note = '原 Mandate 已收到答复，继续准备下一轮。'
        return '答复已记录到原 Mandate。'
      case 'recover-check':
        if (task.recovery === 'revoke') return '原进程仍未确认封闭。本工程继续等待。'
        if (task.recovery !== 'paused') return ''
        task.recovery = 'closed'
        task.note = '本任务的旧进程已封闭，工程检出与写入条件核对通过。'
        return '该任务已具备恢复条件。'
      case 'recover':
        if (task.stage !== 'recovery' || task.recovery !== 'closed') return ''
        task.stage = 'running'
        task.note = '操作者已在原队列恢复本任务，准备受理后续执行。'
        return '已在原队列恢复本任务。'
      case 'operation-variant':
        task.stage = 'operation'
        task.host = action.variant === 'dispatch' ? '宿主待核对' : 'Pi'
        task.operation = sampleOperation(action.variant)
        return ''
      case 'operation-outcome':
        if (task.stage !== 'operation' || !task.operation) return ''
        task.operation.outcome = action.outcome
        return '来源已更新。可核对同一原请求。'
      case 'operation-check': {
        const operation = task.operation
        if (task.stage !== 'operation' || !operation) return ''
        operation.checked = true
        if (operation.outcome === 'unknown') return '尚未读到明确结果。原写入占用继续保留。'
        if (operation.outcome === 'not-received') {
          task.stage = operation.kind === 'dispatch' ? 'closed' : 'running'
          task.note = operation.kind === 'dispatch' ? '来源已确认原派发未受理。可从原处核对再次派发的条件。'
            : '来源已确认原请求未受理。原轮仍可能写入，继续保留本工程写入占用。'
        } else {
          task.stage = operation.kind === 'dispatch' ? 'running' : 'closed'
          task.host = 'Pi'
          task.note = operationOutcomes[operation.kind] + ' · ' + operation.id
        }
        return task.note
      }
      case 'accept-check':
        if (!candidate?.request || candidate.request.outcome !== 'unknown') return ''
        if (candidate.request.reported === 'saved') {
          writeReceipt(candidate)
          return '读到与原请求和冻结候选匹配的验收回执。'
        }
        if (candidate.request.reported === 'failed') {
          candidate.request.outcome = 'failed'
          candidate.request.failure = '确认写回失败 · 原候选具备条件时可显式重提。'
          return candidate.request.failure
        }
        return '原验收请求结果仍未知，继续保留同一事项。'
      case 'accept-outcome':
        if (candidate?.request?.outcome !== 'unknown') return ''
        candidate.request.reported = action.outcome
        candidate.request.reportedAt = Date.now()
        return '原来源已更新。可核对同一验收请求。'
    }

    if (!candidate || candidate.id !== task.current || candidate.receipt || candidate.request?.outcome === 'unknown') {
      return '当前候选状态已变化，请先核对原记录。'
    }

    const smoke = candidate.evidence.find(item => item.id === 'smoke')
    const review = candidate.evidence.find(item => item.id === 'review')
    switch (action.kind) {
      case 'evidence-smoke':
        if (!smoke) return ''
        smoke.state = action.state
        smoke.artifact = undefined
        return ''
      case 'evidence-review':
        if (!review) return ''
        candidate.humanMayAmend = true
        review.state = action.state
        review.artifact = action.state === 'valid' ? 'readonly-review-' + candidate.id + '.md' : undefined
        return action.state === 'valid' ? '已读到本候选的独立只读核对回报。' : '核对失败，已开放人工处理。'
      case 'evidence-open':
        candidate.humanMayAmend = true
        return '已开放人工补录。其他在途环节继续等待原回报。'
      case 'evidence-add': {
        const item = candidate.evidence.find(item => item.id === action.id)
        if (!candidate.humanMayAmend || !item || item.state === 'running' || !action.artifact.trim()) return ''
        item.state = 'valid'
        item.artifact = action.artifact.trim()
        return '已记录本候选的有效通过凭证。'
      }
      case 'accept': {
        if (target.view !== 'spec') return ''
        const missing = missingEvidence(candidate)
        if (!action.note.trim() || (action.decision === 'pass' && missing.length)
          || (action.decision === 'return' && missing.length && !candidate.humanMayAmend)) {
          return '请先核对本候选可办理的验收条件和结论。'
        }
        const sequence = Number(candidate.request?.id.split('-').at(-1) ?? '0') + 1
        candidate.request = {
          id: 'AC-' + task.id + '-' + candidate.id + '-' + sequence,
          decision: action.decision, note: action.note.trim(), outcome: 'unknown',
        }
        if (action.loseResponse) return '响应待核对。已保留原请求、验收决定及冻结候选。'
        writeReceipt(candidate)
        return '已读到原 Spec 的生效验收回执。'
      }
    }
  }

  function observeOriginalAnswer() {
    if (staleSource.value === 'conversation') simulate('refresh')
  }

  function observeCandidate(target: EngineeringTarget) {
    const task = tasks.value.find(item => item.id === target.id)
    if (task?.listed && target.candidate === task.current) task.listed = undefined
  }

  return {
    tasks, rows, total, read, staleSource, otherEntry, demoNotice, filters, triageOpen, load, resetFilters,
    simulate, apply, observeCandidate, observeOriginalAnswer,
  }
}
