import { contentStatuses } from './workbench-model'
import type { ContentView, QuestionHistoryEntry, QuestionResponse, QuestionView } from './workbench-model'
import { formatCliDataDirFlag } from './workbench-session-info'

function validReviewOffset(offset: QuestionResponse['reviewUtcOffsetMinutes']): offset is number {
  return typeof offset === 'number' && Number.isInteger(offset) && Math.abs(offset) <= 840
}

export function nextReviewDeadline(items: QuestionView[], readAt: string): number | undefined {
  const asOf = Date.parse(readAt)
  let next = Infinity
  for (const { response } of items) {
    if (response?.kind !== 'defer' || !response.reviewAt || !validReviewOffset(response.reviewUtcOffsetMinutes)) continue
    const deadline = Date.parse(`${response.reviewAt}T00:00:00Z`) - response.reviewUtcOffsetMinutes * 60_000
    if (deadline > asOf && deadline < next) next = deadline
  }
  return Number.isFinite(next) ? next : undefined
}

function reviewRequirement(item: QuestionView, response: QuestionResponse): { state: 'needsReview' | 'overdue'; reason: string } | undefined {
  if (!response.id || !response.questionDigest || !item.digest)
    return { state: 'needsReview', reason: '无法核实原答复 ID 或原问题摘要。' }
  if (response.questionDigest !== item.digest) return { state: 'needsReview', reason: '问题内容已变化，请核对当前问题。' }
  if (response.kind === 'defer') {
    if (item.question.blocking && response.excludedScope.trim() !== item.question.affectedScope.trim())
      return { state: 'needsReview', reason: '延期排除范围未覆盖当前关键问题。' }
    if (response.reviewAt) {
      if (!validReviewOffset(response.reviewUtcOffsetMinutes)) return { state: 'needsReview', reason: '原延期的复查时区未知。' }
      if (response.reviewAt <= dateAtOffset(response.reviewUtcOffsetMinutes))
        return { state: 'overdue', reason: '延期已到复查日期，需重新决定。' }
    }
    if (response.reviewWhen && item.question.status === 'open' && item.question.appliedDecisionId === response.id)
      return { state: 'needsReview', reason: '原规格已重新打开这项延期，请核对复查条件。' }
  }
  if (item.state === 'overdue') return { state: 'overdue', reason: '延期已到复查日期，需重新决定。' }
  if (item.state === 'needsReview' || item.state === 'open')
    return { state: 'needsReview', reason: '来源中的问题或延期安排需要复查。' }
}

export function dateAtOffset(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString().slice(0, 10)
}
export function reviewDateLabel(response: QuestionResponse): string {
  const offset = response.reviewUtcOffsetMinutes
  if (!validReviewOffset(offset)) return `${response.reviewAt}（时区未知）`
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0')
  return `${response.reviewAt}（UTC${offset < 0 ? '-' : '+'}${hours}:${minutes}）`
}
export function currentQuestionResponse(item: QuestionView): QuestionResponse | null {
  return item.response && !reviewRequirement(item, item.response) ? item.response : null
}
export function questionState(item: QuestionView): QuestionView['state'] {
  return (item.response && reviewRequirement(item, item.response)?.state) || item.state
}
export function questionHistory(item: QuestionView): QuestionHistoryEntry[] {
  const history = item.history ?? []
  const previous = item.response
  if (!previous) return history
  const reason = reviewRequirement(item, previous)?.reason
  return reason && !history.some((entry) => entry.response.id === previous.id)
    ? [{ response: previous, reason }, ...history]
    : history
}
export function responseText(response: QuestionResponse): string {
  if (response.kind === 'answer') return response.answer
  return [
    `延期原因：${response.reason || '未知'}`,
    `影响：${response.impact || '未知'}`,
    `本次排除范围：${response.excludedScope || '未知'}`,
    ...(response.reviewAt ? [`复查日期：${reviewDateLabel(response)}`] : []),
    ...(response.reviewWhen ? [`复查触发条件：${response.reviewWhen}`] : []),
    ...(!response.reviewAt && !response.reviewWhen ? ['复查日期或条件：未知'] : [])
  ].join('\n')
}
export function questionStateLabel(item: QuestionView): string {
  if (item.tampered) return '账本篡改待核查'
  if (item.conflict) return '冲突待裁决'
  const state = questionState(item)
  if (state === 'deferred' && item.response?.reviewWhen.trim()) return '已延期，需核对条件'
  if (state === 'open') return item.question.kind === 'research' ? '待补充' : '待你决定'
  if (state === 'needsReview') {
    const previous = item.response ?? item.history?.[0]?.response
    if (previous?.questionDigest && item.digest && previous.questionDigest !== item.digest) return '问题有变，待复查'
    return previous?.kind === 'defer' ? '延期待复查' : '待复查'
  }
  return {
    pendingWriteback: '待回写',
    resolved: '已解决',
    deferred: '已延期',
    overdue: '复查到期',
    responseUnverified: '答复记录待核对'
  }[state]
}
export function canCopyQuestionResponse(item: QuestionView): boolean {
  return !!currentQuestionResponse(item)
}
export function responseUse(item: QuestionView, response: QuestionResponse): string {
  if (item.state === 'resolved' || item.state === 'deferred') return '已回写，引用已有结果'
  return response.kind === 'defer' ? '仅回写延期安排' : '回写业务答复'
}
export function formatQuestionReplies(
  sourcePath: string,
  items: QuestionView[],
  projectRoot?: string,
  context?: { specId: string; dataDir?: string; isDefaultDataDir?: boolean }
): string {
  const replies = items.flatMap((item) => {
    const response = currentQuestionResponse(item)
    if (!response) return []
    const lines = [
      `问题 ID：${item.question.id}`,
      `问题：${item.question.title}`,
      `问题摘要：${item.digest}`,
      `涉及范围：${item.question.affectedScope || '未说明'}`,
      `答复 ID：${response.id}`,
      `状态：${questionStateLabel(item)} · ${responseUse(item, response)}`,
      ...(item.pendingLedgerFlush
        ? ['警告：该答复尚未写入仓库账本（.yss/spec-ledger/），提交 Git 前请先完成落盘。']
        : [])
    ]
    if (response.kind === 'answer') {
      lines.push(
        `${item.question.kind === 'research' ? '已保存补充依据' : '已保存答复'}：\n${response.answer}`
      )
    } else {
      lines.push(responseText(response))
      if (response.reviewWhen) lines.push('请核对复查条件。已触发时转入复查。')
    }
    if ((item.state === 'resolved' || item.state === 'deferred') && item.question.resolution)
      lines.push(`已回写结果：${item.question.resolution}`)
    return [lines.join('\n')]
  })
  if (!replies.length) return ''
  return [
    '请根据以下已保存的答复与延期安排，继续处理主规格及关联产物。',
    ...(projectRoot ? [`项目根目录：${projectRoot}`] : []),
    `主规格：${sourcePath}`,
    ...(context ? [`Spec ID：${context.specId}`] : []),
    ...(context?.dataDir
      ? [
          context.isDefaultDataDir === false
            ? `工作台数据目录（--data-dir）：${context.dataDir}（非默认自定义目录；后续工作台命令请务必沿用：${formatCliDataDirFlag(context.dataDir)}）`
            : `工作台数据目录（--data-dir）：${context.dataDir}（默认目录；后续工作台命令可沿用：${formatCliDataDirFlag(context.dataDir)}）`
        ]
      : []),
    '',
    replies.join('\n\n'),
    '',
    '先核对当前问题摘要、答复 ID、范围与复查期限。只处理仍待回写的记录。业务答复落实到相关规格、验收、交互说明及原型，核验后写为 resolved。延期仅回写原因、影响、排除范围与复查日期（含时区）或条件，写为 deferred。以 appliedDecisionId 引用实际采用的答复 ID，在 resolution 记录回写结果。已回写项引用已有条款，已有明确指令直接沿用，只补核未覆盖的范围与后果。'
  ].join('\n')
}
export function matchesContentReminder(item: QuestionView, kind: string): boolean {
  const state = questionState(item)
  if (kind === 'decision' || kind === 'research')
    return (state === 'open' || state === 'needsReview') && item.question.kind === kind
  if (kind === 'overdue')
    return state === 'overdue' || state === 'responseUnverified' ||
      (state === 'deferred' && !!item.response?.reviewWhen.trim())
  if (kind === 'writeback') return state === 'pendingWriteback'
  return kind !== 'ready' && kind !== 'signoff'
}
export function contentReminders(content: ContentView | undefined) {
  const questions = content?.questions ?? []
  const reminders = [
    { id: 'decision', label: '待你决定' }, ...(!content ? [{ id: 'signoff', label: '待签收' }] : []), { id: 'research', label: '待补充' },
    { id: 'overdue', label: '需要复查' }, { id: 'writeback', label: '待回写' }
  ].map((item) => ({ ...item, count: questions.filter((q) => matchesContentReminder(q, item.id)).length }))
  return [...reminders, {
    id: 'ready',
    label: content?.needsReconfirmation ? '新版待确认' : '可确认',
    count: content && !content.adoptedScope && (!content.hasUnadoptedChanges || content.needsReconfirmation) && canPrepareContentConfirmation(content) ? 1 : 0,
  }]
}

export function materialNeedsReview(content: ContentView | undefined) {
  return content?.materialChanges?.some((change) =>
    change.kind === 'dependencyReview' || change.kind === 'historyUnavailable') ?? false
}

export function hasCurrentAdoption(content?: ContentView) {
  if (!content || content.needsReconfirmation) return false
  return content.adoptedScope ? !content.adoptedScope.unavailable.length
    : content.status === 'confirmed' && !content.hasUnadoptedChanges
}

export function approvalLabel(content: ContentView) {
  if (content.adoptedScope) return content.adoptedScope.unavailable.length ? '部分已确认 · 材料待核实' : '部分已确认'
  if (content.ledger?.renameAmbiguous || content.ledger?.anomalies.length) return '账本待核实'
  if (content.needsReconfirmation) return '材料待核实'
  if (content.questions.some(q => q.state === 'responseUnverified')) return '答复依据待核实'
  if (content.questions.some(q => q.state === 'pendingWriteback')) return '已答复，待回写'
  if (content.hasUnadoptedChanges) return '有未采用的变化'
  if (content.blockers.length) return '有待核实项'
  return contentStatuses[content.status]
}

export function canPrepareContentConfirmation(content: ContentView) {
  return content.status !== 'confirmed' && content.canConfirm && !!content.artifactDigest
}

export function lifecycleLabel(item: {
  progress?: { status: string; sourceKind?: string; validity?: string; teamFreshness?: string } | null
  effectiveStatus?: string
  adoptedScope?: ContentView['adoptedScope']
  status?: string; contentStatus?: string | null; goalState?: string; hasSourceProblem?: boolean
}) {
  const status = item.effectiveStatus ?? item.progress?.status ?? item.status
  if (item.progress?.teamFreshness === 'cached') return '待核实 · 离线缓存'
  const team = item.progress?.sourceKind === 'team'
  if (item.goalState === 'unverified' || item.progress?.validity === 'unverified') return '待核实'
  if (!team && item.hasSourceProblem) return '来源异常'
  if (team && status === 'todo') return '进行中'
  if (status === 'canceled') return '已取消'
  if (status === 'done') return '已完成'
  if (status === 'doing' || status === 'blocked') return '进行中'
  if (item.adoptedScope || item.contentStatus === 'confirmed') {
    if (item.progress === null || item.goalState === 'missing') return '未开启跟踪'
    return status === 'todo' || (status === 'unmarked' && item.goalState === 'present') ? '尚未开工' : '进度未知'
  }
  if (status === 'todo' || (item.contentStatus && item.contentStatus !== 'unmarked')) return '探索中'
  return '无记录'
}
