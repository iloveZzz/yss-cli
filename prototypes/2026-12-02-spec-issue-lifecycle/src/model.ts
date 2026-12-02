export const scenarios = [
  { id: 'resume', name: '续办自动结案' },
  { id: 'drift', name: '平台直接编辑' },
  { id: 'evidence', name: '结案证据失效' },
  { id: 'bind', name: '本机轮次切换' },
  { id: 'round', name: '开启独立新轮' },
  { id: 'receipt', name: '写入回执丢失' },
] as const

export type Scenario = typeof scenarios[number]['id']

export const evidenceInputs = [
  { id: 'valid', name: '正确环境验收通过' },
  { id: 'unavailable', name: '凭据暂时不可读' },
  { id: 'invalid', name: '确认验收跑错环境' },
  { id: 'waiting', name: '尚无验收结果' },
] as const

type Evidence = typeof evidenceInputs[number]['id']
type Phase = 'todo' | 'doing' | 'review' | 'done' | 'canceled'
type PlatformState = 'open' | 'closed'

export const phaseNames: Record<Phase, string> = {
  todo: '待办',
  doing: '进行中',
  review: '待验收',
  done: '已完成',
  canceled: '已取消',
}

export const evidenceDisplay: Record<Evidence, { title: string, detail: string }> = {
  waiting: { title: '待验收', detail: '等待读取预发布环境验收记录。' },
  valid: { title: '已核实', detail: '预发布环境实际使用本轮候选 9be42af，AC-03、AC-04 通过。' },
  unavailable: { title: '待核对', detail: '验收记录暂时无法读取，上次核对结果可查。' },
  invalid: { title: '已失效', detail: '原报告来自集成环境，无法覆盖本轮约定的预发布环境。' },
}

export const issueCandidates = [
  { issue: '#106', label: '产品规格 #106 · 已用于第 1 轮', inUse: true },
  { issue: '#107', label: '产品规格 #107 · 联系人导出', inUse: false },
] as const

export const specVersions = {
  'v1.2': '联系人导出须核对数据范围和权限，目标为预发布环境验收。',
  'v1.3': '在预发布环境核对导出数据范围，并分别验证有权与无权角色的导出结果。',
} as const
export const nextRoundSpecVersion = 'v1.3'

type Entry = { id: number; title: string; detail: string; at: string }

export interface DemoBranchSync {
  pending: number
  shared: number
  hasRead: boolean
}

export interface DemoRound {
  number: number
  issue: string | null
  specVersion: keyof typeof specVersions
  phase: Phase
  entries: Entry[]
  branchSync?: DemoBranchSync
}

export interface DemoState {
  platform: 'GitHub' | 'GitLab'
  current: DemoRound
  previous: DemoRound | null
  remoteState: PlatformState
  evidence: Evidence
  observed: Evidence
  hold: string
  receiptPending: boolean
  readAt: string
  verifiedAt: string | null
  notice: string
}

export function createDemo(id: Scenario): DemoState {
  const terminal = id === 'evidence' || id === 'round'
  const platform = ['drift', 'bind', 'round'].includes(id) ? 'GitLab' : 'GitHub'
  const initial: Entry = {
    id: 1,
    title: '采用规格版本并登记本轮',
    detail: 'v1.2 · AC-03、AC-04 · 目标为预发布环境验证',
    at: '15:46',
  }
  const state: DemoState = {
    platform,
    current: {
      number: id === 'round' ? 1 : 2,
      issue: id === 'bind' ? null : platform === 'GitLab' ? '#106' : '#184',
      specVersion: 'v1.2',
      phase: id === 'round' ? 'canceled' : id === 'evidence' ? 'done' : id === 'bind' ? 'doing' : 'review',
      entries: [initial],
      ...(id === 'bind' ? { branchSync: { pending: 60, shared: 0, hasRead: false } } : {}),
    },
    previous: null,
    remoteState: terminal || id === 'drift' ? 'closed' : 'open',
    evidence: id === 'round' || id === 'bind' ? 'waiting' : 'valid',
    observed: id === 'evidence' ? 'valid' : 'waiting',
    hold: '',
    receiptPending: false,
    readAt: '16:08',
    verifiedAt: '16:08',
    notice: '',
  }
  if (state.current.phase === 'done') {
    record(state.current, 'YSS 自动结案', '基于当时的预发布验收回读，关联原报告。', '16:08')
  }
  if (state.current.phase === 'canceled') {
    record(state.current, '已取消第 1 轮', '验收环境超出本轮使用窗口。已取得的成果可查。', '16:08')
  }
  return state
}

export function hasDrift(state: DemoState): boolean {
  if (!state.current.issue || state.receiptPending) return false
  const terminal = state.current.phase === 'done' || state.current.phase === 'canceled'
  return (state.remoteState === 'closed') !== terminal
}

export function record(round: DemoRound, title: string, detail: string, at = '16:12') {
  round.entries.unshift({ id: round.entries.length + 1, title, detail, at })
}

export function refresh(state: DemoState) {
  state.readAt = '16:12'
  state.notice = state.receiptPending
    ? '仍有一次写入待核对。'
    : hasDrift(state)
      ? '读到平台状态变化，请核对当前轮次。'
      : '已重新读取。'
}

function confirmCompletion(state: DemoState) {
  state.current.phase = 'done'
  state.remoteState = 'closed'
  state.verifiedAt = state.readAt
  record(state.current, 'YSS 自动结案', '预发布环境候选 9be42af，AC-03、AC-04 通过。')
  state.notice = '已回读原工单，本轮已完成。'
}

export function reconcile(state: DemoState, scenario: Scenario) {
  refresh(state)
  if (state.receiptPending) {
    state.receiptPending = false
    confirmCompletion(state)
    state.notice = '已查回首次写入结果。本轮只有一条结案记录。'
    return
  }
  if (!state.current.issue || state.current.phase === 'canceled') return

  state.observed = state.evidence
  if (hasDrift(state)) {
    state.notice = '受管状态有差异，已暂停冲突范围的写入。'
    return
  }
  if (state.evidence === 'unavailable') {
    state.notice = '验收凭据暂时无法读取，等待核对。'
    return
  }
  state.verifiedAt = state.readAt
  if (state.hold) {
    state.notice = '人工退回仍适用于本轮，补证已可查看。'
    return
  }
  if (state.current.phase === 'done') {
    if (state.evidence === 'invalid') {
      state.current.phase = 'review'
      state.remoteState = 'open'
      record(state.current, 'YSS 自动退回原轮', evidenceDisplay.invalid.detail)
      state.notice = '已回读原工单。本轮退回待验收，原结案记录可查。'
    } else {
      state.notice = '本轮结案记录仍有效。'
    }
    return
  }
  if (state.evidence !== 'valid') {
    state.notice = evidenceDisplay[state.evidence].detail
    return
  }
  if (scenario === 'receipt') {
    state.receiptPending = true
    state.remoteState = 'closed'
    state.notice = '状态写入的回执丢失。请核对原操作结果。'
    return
  }
  confirmCompletion(state)
}

export function bindIssue(state: DemoState, issue: string) {
  state.current.issue = issue
  state.remoteState = 'open'
  state.readAt = '16:12'
  record(state.current, '已切换为远程工单', '沿用原目标与范围。切换前的本机进展可查。')
  state.notice = '已读回绑定，本轮现在使用远程工单。'
}

export function recordLocalProgress(state: DemoState, summary: string) {
  const { current } = state
  if (current.issue || !current.branchSync) return
  record(current, '记录本机进展', summary)
  current.branchSync.pending += 1
  state.notice = '已记录本机进展。'
}

export function pullBranchProgress(state: DemoState) {
  const { current } = state
  if (current.issue || !current.branchSync) return
  current.branchSync.hasRead = true
  state.notice = '已读取 Git 分支共享记录。'
}

export function publishBranchProgress(state: DemoState) {
  const { current } = state
  if (current.issue || !current.branchSync) return
  current.branchSync.shared += current.branchSync.pending
  current.branchSync.pending = 0
  current.branchSync.hasRead = true
  state.notice = '已发布并读回 Git 分支进展。'
}

export function startNextRound(state: DemoState, issue: string) {
  state.previous = state.current
  state.current = {
    number: state.previous.number + 1,
    issue,
    specVersion: nextRoundSpecVersion,
    phase: 'todo',
    entries: [{
      id: 1,
      title: '新一轮已绑定',
      detail: `采用规格 ${nextRoundSpecVersion}，关联独立工单与本轮验收凭据。`,
      at: '16:12',
    }],
  }
  state.remoteState = 'open'
  state.evidence = 'waiting'
  state.observed = 'waiting'
  state.hold = ''
  state.readAt = '16:12'
  state.verifiedAt = null
  state.notice = '新一轮已开工单，原轮的结果仍可查看。'
}

export function logLateResult(state: DemoState) {
  if (!state.previous || state.previous.entries.some(entry => entry.title === '收到迟到流水线结果')) return
  record(state.previous, '收到迟到流水线结果', '原绑定的第 1 轮 CI 已通过，归入第 1 轮历史。', '16:16')
  state.notice = '已将迟到结果记入第 1 轮。'
}

export type Decision = 'reject' | 'clear' | 'cancel'

export function recordDecision(state: DemoState, decision: Decision, reason: string) {
  state.readAt = '16:12'
  state.verifiedAt = state.readAt
  if (decision === 'cancel') {
    state.hold = ''
    state.current.phase = 'canceled'
    state.remoteState = 'closed'
    record(state.current, '取消本轮 · 人工决定', reason)
    state.notice = '已读回取消结果。'
    return
  }
  state.hold = decision === 'reject' ? reason : ''
  state.current.phase = 'review'
  state.remoteState = 'open'
  record(state.current, decision === 'reject' ? '退回验收 · 人工决定' : '纠正退回 · 人工决定', reason)
  state.notice = decision === 'reject' ? '已记录本轮人工退回。' : '已核对纠正，可按当前凭据续办。'
}
