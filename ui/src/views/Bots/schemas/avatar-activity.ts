export type AvatarActivity = {
  id: string
  phase: 'thinking' | 'running' | 'waiting' | 'approval' | 'completed' | 'blocked' | 'checking' | 'failed' | 'queued'
  working?: boolean
  version?: number
  animate?: boolean
}

export const activityLabel: Record<AvatarActivity['phase'], string> = {
  thinking: '正在思考', running: '执行中', waiting: '等你答复', approval: '等待审批',
  completed: '已完成', blocked: '执行受阻', checking: '结果待核对', failed: '执行失败', queued: '排队中',
}
export const compactLabel: Record<AvatarActivity['phase'], string> = {
  ...activityLabel, thinking: '思考中', waiting: '待答复', approval: '待审批', blocked: '受阻', checking: '待核对',
}
const priority = { completed: 0, blocked: 1, checking: 2, queued: 3, running: 4, thinking: 5, failed: 6, waiting: 7, approval: 7 }
const working = (a: AvatarActivity) => a.working || a.phase === 'thinking' || a.phase === 'running'
export function addActivity(map: Map<string, AvatarActivity>, bot: string, next: AvatarActivity) {
  const previous = map.get(bot)
  if (!previous) return map.set(bot, next)
  const delta = priority[next.phase] - priority[previous.phase]
  const winner = delta > 0 || (delta === 0 && (next.version ?? 0) >= (previous.version ?? 0)) ? next : previous
  return map.set(bot, { ...winner, working: working(previous) || working(next) })
}
