import { attentionLabels, type AttentionItem } from './lifecycle'
import { objectLabel, roundIsActive, statusLabel, type Bot, type Channel, type Conversation, type Project, type Scene, type Session } from './model'

export type OverviewSection = 'attention' | 'running' | 'recent'
export type OverviewKind = 'conversation' | 'channel' | 'engineering'
export type OverviewRead = 'ready' | 'stale' | 'error'

export const kindLabels: Record<OverviewKind, string> = {
  conversation: '助手会话', channel: '频道', engineering: '工程交付',
}

export const overviewSections = [
  { id: 'attention', label: '待你处理', empty: '当前没有需要你处理的事项' },
  { id: 'running', label: '进行中', empty: '当前没有进行中的事项' },
  { id: 'recent', label: '近期结果', empty: '当前没有近期结果' },
] as const

export interface ConversationTarget {
  kind: 'conversation'
  id: string
  round?: string
  question?: string
  state?: AttentionItem['state']
}

export interface EngineeringTarget {
  kind: 'engineering'
  id: string
  candidate?: string
  view: 'task' | 'queue' | 'spec' | 'triage'
}

export type OverviewTarget = ConversationTarget | EngineeringTarget

export interface OverviewRow {
  id: string
  section: OverviewSection
  kind: OverviewKind
  title: string
  description: string
  context?: string
  state: string
  tone: 'attention' | 'running' | 'success' | 'neutral'
  bot: string
  botLabel: string
  profile?: Bot['profile']
  owner?: string
  project: string
  projectLabel: string
  host: string
  time: string
  endedAt?: number
  action: string
  target: OverviewTarget
  triage?: Triage
}

const overviewClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function formatOverviewTime(at: number) {
  return overviewClock.format(at)
}

const sourceActions: Record<AttentionItem['state'], string> = {
  question: '查看原问题', receipt: '核对原请求', stop: '查看停止记录', interrupted: '查看中断结果',
}

export const noProject = '未关联工程'
function conversationRows(
  current: Conversation,
  fallback: Bot | undefined,
  kind: 'conversation' | 'channel',
  channelName: string | undefined,
  bots: Bot[],
  projects: Project[],
  pendingItems: AttentionItem[],
): OverviewRow[] {
  const rows: OverviewRow[] = []
  const items = pendingItems.filter(item => item.conversationId === current.id)
  for (const item of items) {
    const round = current.rounds.find(record => record.id === item.roundId)
    const assistant = round?.assistant ?? (item.state === 'receipt'
      ? bots.find(bot => bot.id === current.pending?.botId) ?? fallback : fallback)
    const local = item.localOnly
    const project = round ? round.project : projects.find(record => record.id === current.projectId)
    rows.push({
      id: current.id + '-' + (item.roundId || item.state), section: 'attention', kind,
      title: item.state === 'question' ? round?.question?.prompt ?? item.prompt : item.prompt,
      description: item.state === 'question' ? round?.question?.reason ?? current.title : current.title,
      state: local ? '本入口待核对' : attentionLabels[item.state], tone: 'attention',
      bot: assistant?.id ?? '', botLabel: assistant ? objectLabel(assistant, bots) : item.assistant,
      profile: assistant?.profile, owner: channelName, project: project?.id ?? '', projectLabel: project?.name ?? noProject,
      host: local ? '宿主待核对' : round?.engine ?? '宿主待核对', time: round?.time ?? '', action: sourceActions[item.state],
      target: { kind: 'conversation', id: current.id, round: item.roundId, question: round?.question?.id, state: item.state },
    })
  }
  for (const round of current.rounds) {
    if (items.some(item => item.roundId === round.id)) continue
    const running = roundIsActive(round)
    const endedAt = running ? undefined : round.endedAt ?? round.trace?.endedAt
    const assistant = round.assistant ?? fallback
    rows.push({
      id: current.id + '-' + round.id, section: running ? 'running' : 'recent', kind,
      title: round.prompt, description: running ? round.activity.at(-1) ?? statusLabel[round.status] : round.answer,
      state: statusLabel[round.status], tone: running ? 'running' : round.status === 'done' ? 'success' : 'neutral',
      bot: assistant?.id ?? '', botLabel: assistant ? objectLabel(assistant, bots) : '接手助手',
      profile: assistant?.profile, owner: channelName, project: round.project?.id ?? '', projectLabel: round.project?.name ?? noProject,
      host: round.engine, time: endedAt === undefined ? round.time ?? '' : formatOverviewTime(endedAt), endedAt,
      action: running ? '查看原轮次' : '查看原回报',
      target: { kind: 'conversation', id: current.id, round: round.id },
    })
  }
  return rows
}

export function collectConversationRows(
  sessions: Session[], channels: Channel[], bots: Bot[], projects: Project[], items: AttentionItem[],
) {
  return [
    ...sessions.flatMap(session => conversationRows(session, bots.find(bot => bot.id === session.botId), 'conversation',
      undefined, bots, projects, items)),
    ...channels.flatMap(channel => channel.conversations.flatMap(current => conversationRows(current,
      bots.find(bot => bot.id === channel.defaultBotId), 'channel', objectLabel(channel, channels), bots, projects, items))),
  ]
}

export type EvidenceState = 'running' | 'failed' | 'not-run' | 'unverified' | 'missing' | 'previous' | 'valid'

export const evidenceDescriptions: Record<EvidenceState, string> = {
  running: '本候选的只读核对已受理，等待回报',
  failed: '上一次核对失败，需处理阻塞意见并取得通过凭证',
  'not-run': '该必验项尚未执行',
  unverified: '已收到结果，仍需核实是否适用于本候选',
  missing: '通过记录的凭证原件无法读取',
  previous: '现有通过凭证只适用于上一冻结版',
  valid: '本候选已有可查的通过凭证',
}

export interface Evidence {
  id: string
  label: string
  state: EvidenceState
  artifact?: string
}

export type Decision = 'pass' | 'return'
export const decisionLabels: Record<Decision, string> = { pass: '通过', return: '退回' }

export interface AcceptanceRequest {
  id: string
  decision: Decision
  note: string
  outcome: 'unknown' | 'saved' | 'failed'
  reported?: 'saved' | 'failed'
  reportedAt?: number
  failure?: string
}

interface AcceptanceReceipt {
  request: string
  decision: Decision
  note: string
  time: string
  endedAt?: number
}

export interface Candidate {
  id: string
  revision: string
  specVersion: string
  digest: string
  evidence: Evidence[]
  humanMayAmend: boolean
  request?: AcceptanceRequest
  receipt?: AcceptanceReceipt
}

export type OperationKind = 'dispatch' | 'stop' | 'cancel'
export type OperationOutcome = 'unknown' | 'confirmed' | 'not-received'

export const operationLabels: Record<OperationKind, string> = {
  dispatch: '受理待核对', stop: '停止待核对', cancel: '取消待核对',
}

export const operationOutcomes: Record<OperationKind, string> = {
  dispatch: '原轮已受理', stop: '原轮已停止', cancel: '原父任务取消已确认',
}

export interface Operation {
  kind: OperationKind
  id: string
  round: string
  remaining?: string
  outcome: OperationOutcome
  checked: boolean
}

export interface Triage {
  mergeRequest: string
  title: string
  note: string
  checkedAt: string
}

export interface DeliveryTask {
  id: string
  title: string
  project: string
  projectLabel: string
  bot: string
  botLabel: string
  profile: Bot['profile']
  host: string
  time: string
  spec: string
  stage: 'candidate' | 'mandate' | 'running' | 'recovery' | 'operation' | 'closed'
  note: string
  current?: string
  listed?: string
  hiddenHistory?: string
  candidates: Candidate[]
  triage?: Triage
  operation?: Operation
  recovery?: 'revoke' | 'paused' | 'closed'
  mandateAnswer?: string
}

function candidate(id: string, revision: string, specVersion: string, smoke: EvidenceState, review: EvidenceState): Candidate {
  return {
    id, revision, specVersion, digest: id === 'A' ? 'sha256:1bf882af' : 'sha256:74be960d',
    humanMayAmend: smoke !== 'valid' && review !== 'running',
    evidence: [
      { id: 'smoke', label: '三个导入样本的验证回报', state: smoke,
        artifact: smoke === 'valid' ? 'import-smoke-' + id + '.json' : undefined },
      { id: 'review', label: '独立只读核对', state: review,
        artifact: review === 'valid' ? 'readonly-review-' + id + '.md' : undefined },
    ],
  }
}

function task(id: string, title: string, stage: DeliveryTask['stage'], note: string, fields: Partial<DeliveryTask> = {}): DeliveryTask {
  return {
    id, title, stage, note, candidates: [],
    project: 'crm-backend', projectLabel: 'CRM 后端', bot: 'backend', botLabel: 'YSS Backend',
    profile: 'backend', host: 'Pi', time: '14:24', spec: '联系人批量导入',
    ...fields,
  }
}

const frontendTask = {
  project: 'crm', projectLabel: 'CRM 前端', bot: 'frontend', botLabel: 'YSS Frontend',
  profile: 'frontend', spec: '员工目录交互',
} as const

export function sampleOperation(kind: OperationKind): Operation {
  return {
    kind, id: { dispatch: 'REQ-D41', stop: 'REQ-S42', cancel: 'REQ-C43' }[kind],
    round: 'ENG-R42', remaining: kind === 'cancel' ? 'ENG-R43 · 写入子轮尚待封闭确认' : undefined,
    outcome: 'unknown', checked: false,
  }
}

export function sampleDeliveryTasks(scene: Scene): DeliveryTask[] {
  if (scene === 'overview-evidence') {
    return [task('ENG-41', '核对联系人导入候选', 'candidate', '执行 Bot 已完成，正在收集冻结候选的验收依据。', {
      current: 'A', candidates: [candidate('A', 'R3', 'v1.2', 'previous', 'running')],
    })]
  }
  if (scene === 'overview-queue') {
    return [
      task('ENG-38', '确认联系人导入的失败行验收范围', 'mandate', 'Mandate M-38 等你确认失败行的验收范围。', { time: '14:13' }),
      task('ENG-46', '核对员工目录的窄屏回归', 'closed', '', {
        ...frontendTask, time: '14:22',
        triage: { mergeRequest: '!126', title: '1 条 CI 分诊建议',
          note: '窄屏快照检查发现焦点回落到页面顶部。可据此准备一条待审草稿。', checkedAt: '14:22' },
      }),
    ]
  }
  if (scene === 'overview-recovery') {
    return [
      task('ENG-52', '恢复员工目录组件调整', 'recovery', '旧宿主未回报原进程已经封闭，仍占用本工程写入。', {
        ...frontendTask, recovery: 'revoke', time: '14:08', host: 'Pi',
      }),
      task('ENG-53', '恢复联系人导入测试修订', 'recovery', '重启后原任务暂停。核对本任务的旧进程和写入条件。', {
        recovery: 'paused', time: '14:09', host: 'DeepSeek Harness',
      }),
    ]
  }
  if (scene === 'overview-operations') {
    return [task('ENG-42', '联系人导入写入轮次', 'operation', '从队列或工程任务核对这一原请求。', {
      operation: sampleOperation('dispatch'), time: '14:20', host: '宿主待核对',
    })]
  }
  if (scene === 'overview') {
    return [
      task('ENG-41', '验收联系人导入修复', 'candidate', '冻结候选已通过验证及独立只读核对。', {
        current: 'A', candidates: [candidate('A', 'R3', 'v1.2', 'valid', 'valid')],
      }),
      task('ENG-46', '复核员工目录窄屏与键盘回焦', 'running', '独立只读核对正在核验焦点回到部门节点的证据。', {
        ...frontendTask, time: '14:21',
      }),
    ]
  }
  return []
}

export function missingEvidence(candidate: Candidate) {
  return candidate.evidence.filter(item => item.state !== 'valid' || !item.artifact)
}

export function nextCandidate(task: DeliveryTask) {
  if (task.current !== 'A') return false
  task.candidates.push(candidate('B', 'R4', 'v1.2', 'previous', 'running'))
  task.note = '已冻结候选 B。样本回报仍属旧版，当前候选的独立只读核对在途。'
  task.listed = 'A'
  task.current = 'B'
  return true
}

export interface DeliveryState {
  section: OverviewSection
  state: string
  description: string
  action: string
  view: EngineeringTarget['view']
  tone: OverviewRow['tone']
  context?: string
}

function deliveryProgressLabel(task: DeliveryTask) {
  if (task.mandateAnswer || task.recovery === 'closed') return '准备中'
  if (task.operation?.checked) return task.operation.kind === 'dispatch' ? '等待执行' : '写入占用中'
  return '核对中'
}

export function deliveryState(task: DeliveryTask, candidate?: Candidate): DeliveryState | undefined {
  if (task.stage === 'mandate') {
    return { section: 'attention', state: '待你答复', description: task.note, action: '查看原任务', view: 'task', tone: 'attention' }
  }
  if (task.stage === 'recovery') {
    return {
      section: 'attention', state: task.recovery === 'revoke' ? '撤权待核对' : '重启后暂停',
      description: task.note, action: '查看原队列', view: 'queue', tone: 'attention',
    }
  }
  const operation = task.operation
  if (task.stage === 'operation' && operation) {
    return {
      section: 'attention', state: operationLabels[operation.kind],
      description: operation.remaining ?? (operation.kind === 'dispatch' ? '等待确认派发是否已形成原执行轮。' : '等待原执行轮的停止回报。'),
      context: operation.id + ' · ' + operation.round, action: '核对原请求', view: 'task', tone: 'attention',
    }
  }
  if (task.stage === 'running') {
    return {
      section: 'running', state: deliveryProgressLabel(task), description: task.note, action: '查看执行进度',
      view: 'task', tone: 'running',
    }
  }
  if (!candidate) return
  if (candidate.receipt) {
    return {
      section: 'recent', state: '验收' + decisionLabels[candidate.receipt.decision], description: candidate.receipt.note,
      action: '查看原回执', view: 'spec', tone: candidate.receipt.decision === 'pass' ? 'success' : 'neutral',
    }
  }
  if (candidate.request?.outcome === 'unknown') {
    return {
      section: 'attention', state: '验收结果待核对', description: '本入口待核对 · ' + candidate.request.id,
      action: '核对验收结果', view: 'spec', tone: 'attention',
    }
  }
  const missing = missingEvidence(candidate)
  if (!missing.length) {
    return {
      section: 'attention', state: '待人工验收', description: candidate.request?.failure ?? '验证与独立只读核对已齐备，等待你判断通过或退回。',
      action: '回原 Spec 验收', view: 'spec', tone: 'attention',
    }
  }
  const actionable = missing.find(item => item.state !== 'running')
  const human = candidate.humanMayAmend && !!actionable
  const displayed = (human ? actionable : missing.find(item => item.state === 'running')) ?? missing[0]!
  const verifying = missing.find(item => item.state === 'running' && item.id !== displayed.id)
  return {
    section: human ? 'attention' : 'running', state: human ? '待补验收依据' : '等待在途核对',
    description: displayed.label + ' · ' + evidenceDescriptions[displayed.state],
    context: verifying ? '同时等待 · ' + verifying.label : undefined,
    action: human ? '查看缺项' : '查看核对进度', view: 'task', tone: human ? 'attention' : 'running',
  }
}

export function collectDeliveryRows(tasks: DeliveryTask[], otherEntry: boolean) {
  return tasks.flatMap<OverviewRow>(task => {
    const listed = otherEntry ? task.current : task.listed ?? task.current
    const current = task.candidates.find(item => item.id === listed)
    const older = task.candidates.filter(item => item.id !== listed && (item.receipt || (!otherEntry && item.request?.outcome === 'unknown'))
      && item.id !== task.hiddenHistory)
    const candidates = current ? [current, ...older] : [undefined]
    return candidates.flatMap(item => {
      const candidate = otherEntry && item?.request?.outcome === 'unknown' ? { ...item, request: undefined } : item
      const summary = deliveryState(task, candidate)
      if (!summary) return []
      const historical = item && item.id !== listed
      return [{
        id: task.id + (item ? '-' + item.id : ''), kind: 'engineering', ...summary,
        title: task.title, bot: task.bot, botLabel: task.botLabel, profile: task.profile,
        project: task.project, projectLabel: task.projectLabel, host: task.host,
        time: item?.receipt?.time ?? task.time, endedAt: item?.receipt?.endedAt,
        context: [item ? (historical ? '历史记录 · ' : '') + '候选 ' + item.id + ' · ' + item.revision + ' · Spec ' + item.specVersion : '', summary.context].filter(Boolean).join(' · '),
        target: { kind: 'engineering', id: task.id, candidate: item?.id, view: summary.view },
        triage: historical ? undefined : task.triage,
      }]
    })
  })
}
