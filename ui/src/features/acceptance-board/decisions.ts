import type { BoardSnapshot, Decision, Work } from '@/services/acceptance-board'

export const decisionKey = (d: Decision) => d.id + '/' + d.revision
export const draftKey = (t: Work, d: Decision) => JSON.stringify([t.id, d.id, d.revision])
export const canManage = (t: Work, b: BoardSnapshot) =>
  !t.unsynced && (t.personal || b.members.some(m => m.id === b.actor && m.roles.includes('manage'))) &&
  [t.creator, t.owner].includes(b.actor)

export const hasPendingRequest = (t: Work) =>
  !!t.unavailableReview || t.decisions.some((d) => !d.invalid && !d.receivedAt && (!d.expires || Date.parse(d.expires) > Date.now()))

export const executionIssue = (t: Work) =>
  t.stage === '待确认' && ['failed', 'interrupted', 'stopped', 'recoveryRequired', 'canceled'].includes(t.attempts.at(-1)?.status ?? '')

export function assigned(d: Decision, b: BoardSnapshot) {
  return !d.invalid && d.to === b.actor && b.members.some(m =>
    m.id === b.actor && m.roles.includes(d.review ? 'accept' : 'decide'))
}

export function actionable(t: Work, d: Decision, b: BoardSnapshot) {
  return assigned(d, b) && !d.answer && !d.receivedAt && !t.blocked && !t.unsynced && t.stage !== '已结束' &&
    (!d.expires || Date.parse(d.expires) > Date.now())
}

export function receipt(d: Decision) {
  if (d.invalid) return '已失效'
  if (d.receivedAt) return '原端已接收'
  if (d.reuseAfterExit) return '原尝试中断，核实退出并由原助手续办时可沿用'
  return '已保存，等待原端接收'
}

export function sourceLabel(task: Work, d: Decision, job?: string) {
  if (!d.job) return '任务问题'
  if (d.job === job) return '本轮问题'
  const index = task.attempts.findIndex(a => a.job === d.job)
  return index < 0 ? '关联问题' : '关联问题 · ' + task.attempts[index].actor + ' · 第 ' + (index + 1) + ' 次执行'
}

export function localTime(at: string) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return at || '时间未知'
  return date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
}
