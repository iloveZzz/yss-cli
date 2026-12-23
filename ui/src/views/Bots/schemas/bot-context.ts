import type { BotContextReading, BotContextStatusSnapshot, BotRound, BotRuntime, BotTrace } from '@/services/workbench-bots'
import { objectValue, terminalJob } from '@/services/workbench-platform'

type Phase = BotContextStatusSnapshot['phase']
export const phaseLabels: Record<Phase, string> = {
  running: '执行中', organizing: '正在整理上下文', recovering: '正在恢复任务', blocked: '待核对',
  completed: '已完成', failed: '上轮失败', canceled: '上轮已停止', interrupted: '上轮中断',
}

export function sameModel(a: BotRuntime['model'], b: BotRuntime['model']) {
  return a?.provider === b?.provider && a?.id === b?.id
}

function validReading(value: unknown): value is BotContextReading | null {
  if (value === null) return true
  const { used, size, call, reportedAt } = objectValue(value)
  return typeof used === 'number' && Number.isFinite(used) && used >= 0 &&
    (size === null || typeof size === 'number' && Number.isFinite(size) && size > 0) &&
    (call === null || Number.isSafeInteger(call)) && typeof reportedAt === 'string'
}

// A trace refresh, a persisted result and the live event stream can arrive out of order.
export function newestContext(job: BotRound, ...updates: unknown[]) {
  let latest: BotContextStatusSnapshot | undefined
  for (const value of [objectValue(job.result).contextStatus, ...updates]) {
    if (!value || typeof value !== 'object') continue
    const next = value as BotContextStatusSnapshot
    if (next.jobId !== job.id || next.assistantId !== job.bot.assistantId ||
        !job.bot.runtime || next.host !== job.bot.runtime.host || (next.model && job.bot.runtime.model && !sameModel(next.model, job.bot.runtime.model)) ||
        !Number.isSafeInteger(next.attemptId) || !Number.isSafeInteger(next.revision) ||
        !Object.hasOwn(phaseLabels, next.phase) || !next.stats || !next.compression || !next.capabilities ||
        !validReading(next.currentUsage) || !validReading(next.lastMeasuredUsage)) continue
    if (!latest || next.attemptId > latest.attemptId ||
        (next.attemptId === latest.attemptId && next.revision > latest.revision)) latest = next
  }
  return latest
}

export function contextPhase(job?: BotRound, snapshot?: BotContextStatusSnapshot): Phase | undefined {
  if (!job || !terminalJob(job.status)) return snapshot?.phase ?? (job ? 'running' : undefined)
  switch (job.status) {
    case 'failed': return 'failed'
    case 'interrupted': return 'interrupted'
    case 'recoveryRequired': return 'blocked'
    case 'completed': case 'succeeded': return 'completed'
    default: return 'canceled'
  }
}

export function lastOnly(phase?: Phase) {
  return phase === 'failed' || phase === 'canceled' || phase === 'interrupted' || phase === 'blocked'
}

// Older servers only retained a relative timeline. An empty final model event is not a measurement.
export function lastTraceReading(trace: BotTrace) {
  if (!trace.terminal || !lastOnly(contextPhase(trace.job)) || trace.viewerAccess?.restricted ||
      trace.contextStatus || objectValue(trace.job.result).contextStatus) return
  return trace.contextUsageTimeline?.findLast(sample =>
    typeof sample.used === 'number' && Number.isFinite(sample.used) && sample.used >= 0)
}

export function displayReading(snapshot: BotContextStatusSnapshot, phase = snapshot.phase) {
  if (lastOnly(phase)) return snapshot.lastMeasuredUsage ?? snapshot.currentUsage
  if (phase === 'organizing' || phase === 'recovering') return null
  return snapshot.currentUsage
}

export function contextLabel(phase: Phase | undefined, percent: string | undefined, recoveryCount = 0) {
  if (phase === 'recovering') return recoveryCount ? `正在恢复任务 · ${recoveryCount}/1` : phaseLabels[phase]
  if (phase === 'organizing') return phaseLabels[phase]
  if (phase && lastOnly(phase)) return phaseLabels[phase] + (percent ? ` · 末次 ${percent}` : ' · 用量未知')
  return percent ?? (phase === 'running' ? '等待新用量' : '暂无用量')
}

export function occupancyOf(reading?: { used: number | null; size: number | null } | null) {
  if (!reading || reading.used == null || !Number.isFinite(reading.used) || reading.used < 0) return
  const { used, size } = reading
  if (!size || !Number.isFinite(size) || size < 0) return
  const ratio = used / size
  return {
    ratio,
    meter: Math.min(100, ratio * 100),
    compact: ratio > 0 && ratio < 0.001 ? '<0.1%' : `${Number((ratio * 100).toFixed(1))}%`,
    precise: ratio > 0 && ratio < 0.0001 ? '<0.01' : (ratio * 100).toFixed(2),
    tokens: `${used.toLocaleString('zh-CN')} / ${size.toLocaleString('zh-CN')}`,
  }
}
