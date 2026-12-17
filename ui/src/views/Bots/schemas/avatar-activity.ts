export type AvatarExpression = 'idle' | 'thinking' | 'running' | 'waiting' | 'completed' | 'blocked' | 'wink'
export type AvatarActivity = {
  id: string
  phase: Exclude<AvatarExpression, 'idle' | 'wink'> | 'checking'
}

export const activityLabel: Record<AvatarActivity['phase'], string> = {
  thinking: '正在思考', running: '执行中', waiting: '等你答复',
  completed: '已完成', blocked: '执行受阻', checking: '结果待核对',
}

export const compactLabel: Record<AvatarActivity['phase'], string> = {
  thinking: '思考中', running: '执行中', waiting: '待答复',
  completed: '已完成', blocked: '受阻', checking: '待核对',
}

// Multiple conversations may share one assistant. Never clear an active task
// merely because another job reached a terminal state.
const priority = { completed: 0, blocked: 1, checking: 2, waiting: 3, running: 4, thinking: 5 }
export function addActivity(map: Map<string, AvatarActivity>, bot: string, next: AvatarActivity) {
  const previous = map.get(bot)
  if (!previous || priority[next.phase] >= priority[previous.phase]) map.set(bot, next)
}
