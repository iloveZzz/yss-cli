import type {
  BotTraceContextUsageSnapshot,
  BotTraceStep,
  BotTraceUsageSnapshot,
} from '@/services/workbench-bots'

export type TraceStepFilter = 'all' | 'model' | 'reasoning' | 'tool' | 'wait'

export interface TraceRenderRow {
  step: BotTraceStep
  outcome: BotTraceStep['outcome']
  error: string | null
  errorDetail: string | null
  end: number
  state: string
  activeAtCursor: boolean
}

export interface WallClockSegment {
  key: 'model' | 'reasoning' | 'tool' | 'wait' | 'idle'
  label: string
  ms: number
  percent: number
}

export interface NormalizedTokenBreakdown {
  total: number
  totalInput: number
  nonCachedInput: number
  cacheRead: number
  cacheWrite: number
  output: number
  cacheHitRate: number
  hasCacheMetrics: boolean
}

export interface RepeatedAnomalyGroup {
  key: string
  kind: 'failed' | 'denied'
  label: string
  title: string
  reason: string
  count: number
  stepIds: string[]
}

const ESC = String.fromCharCode(0x1b)
const BEL = String.fromCharCode(0x07)
const ANSI_OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g')
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g')
const ANSI_SINGLE_RE = new RegExp(`${ESC}[@-Z\\\\-_]`, 'g')

/** Strip terminal ANSI color/cursor escape sequences and normalize line endings for clean log display. */
export function cleanCommandLog(raw: string): string {
  return raw
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_SINGLE_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
}

const numberFmt = new Intl.NumberFormat('zh-CN')
const moneyFmt = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 5 })

export function formatCount(value: number): string {
  return numberFmt.format(value)
}

export function formatUsd(value: number): string {
  return moneyFmt.format(value)
}

export function formatTraceTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0 秒'
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`
  const min = Math.floor(ms / 60_000)
  const sec = ((ms % 60_000) / 1000).toFixed(1)
  return `${min} 分 ${sec} 秒`
}

export function formatCompactDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const min = Math.floor(ms / 60_000)
  const sec = Math.floor((ms % 60_000) / 1000)
  return `${min}m${sec}s`
}

export const STEP_KIND_LABELS: Record<BotTraceStep['kind'], string> = {
  model: '模型调用',
  reasoning: '思考过程',
  tool: '工具调用',
  wait: '人工等待',
}

export const TOOL_SOURCE_LABELS: Record<string, string> = {
  workbench: '工作台',
  builtin: '内置',
  extension: '扩展',
}

export const WAIT_TYPE_LABELS: Record<string, string> = {
  question: '用户提问',
  structuredInput: '结构化输入',
  writeApproval: '写入确认',
  guiForeground: '单次切前台审批',
  guiUpload: '跨边界文件上传',
  guiHandoff: '人工浏览器接管 · 登录/认证',
}

export const WAIT_RESOLUTION_LABELS: Record<string, string> = {
  pending: '等待中',
  answered: '已答复',
  approved: '已批准写入',
  denied: '已拒绝（继续只读）',
  invalidated: '已失效',
  timedOut: '接管超时（已释放）',
  stopped: '已停止',
  closed: '已结束',
}

export function formatWaitResolutionLabel(waitType: BotTraceStep['waitType'], resolution: BotTraceStep['waitResolution']): string {
  if (!resolution) return '等待中'
  if (waitType === 'guiForeground') {
    if (resolution === 'approved') return '已批准（单次切前台）'
    if (resolution === 'denied') return '已拒绝（保持后台）'
  }
  if (waitType === 'guiUpload') {
    if (resolution === 'approved') return '已批准上传'
    if (resolution === 'denied') return '已拒绝上传'
  }
  if (waitType === 'guiHandoff') {
    if (resolution === 'approved') return '已接管完成（继续执行）'
    if (resolution === 'denied') return '已放弃接管（转替代方案）'
    if (resolution === 'timedOut') return '接管超时（已释放）'
  }
  return WAIT_RESOLUTION_LABELS[resolution] ?? resolution
}

export function formatToolSourceLabel(step: BotTraceStep): string {
  if (step.operation?.startsWith('cua_')) return '工作台 · 桌面控制'
  return step.source ? (TOOL_SOURCE_LABELS[step.source] ?? step.source) : '未标注'
}

export const ACCESS_MODE_LABELS: Record<string, string> = {
  readOnly: '仅工作区',
  requestEdit: '先询问',
  fullAccess: '完全访问',
}

export function formatSandboxModeLabel(mode: string | null | undefined): string | null {
  if (!mode) return null
  switch (mode.trim()) {
    case 'off':
    case 'none':
      return null
    case 'piTools':
      return '受控工具隔离'
    case 'offline':
      return '离线沙箱'
    case 'docker':
    case 'container':
      return '容器沙箱'
    default:
      return mode.trim()
  }
}

export function formatStepState(step: BotTraceStep, outcome: BotTraceStep['outcome']): string {
  if (step.kind === 'wait' && outcome !== null && step.waitResolution) {
    return formatWaitResolutionLabel(step.waitType, step.waitResolution)
  }
  switch (outcome) {
    case 'completed': return '已完成'
    case 'failed': return '执行失败'
    case 'denied': return '策略拒访'
    case 'stopped': return '已停止'
    case 'unknown': return '结果待核对'
    default: return step.kind === 'wait' ? '等待中' : '执行中'
  }
}

export function isStepAnomaly(outcome: BotTraceStep['outcome']): boolean {
  return outcome === 'failed' || outcome === 'denied'
}

/**
 * O(N log N) sweep-line deduplicated wall-clock breakdown (FR-02 / P1-4).
 * Resolves overlapping parallel intervals and carves nested `reasoning` out of outer `model`
 * via priority: wait > tool > reasoning > model > idle. Sums strictly to 100%.
 */
export function computeWallClockBreakdown(rows: readonly TraceRenderRow[], totalDuration: number): WallClockSegment[] {
  const total = Math.max(0, totalDuration)
  if (total <= 0) {
    return [{ key: 'idle', label: '其他/空闲', ms: 0, percent: 100 }]
  }

  // Event sweep: kindIndex 0=model, 1=reasoning, 2=tool, 3=wait
  const kindToIdx: Record<'model' | 'reasoning' | 'tool' | 'wait', number> = {
    model: 0,
    reasoning: 1,
    tool: 2,
    wait: 3,
  }
  const events: Array<{ t: number; idx: number; delta: 1 | -1 }> = []
  for (const row of rows) {
    const start = Math.max(0, Math.min(total, row.step.start))
    const end = Math.max(start, Math.min(total, row.end))
    if (end <= start) continue
    const idx = kindToIdx[row.step.kind]
    events.push({ t: start, idx, delta: 1 }, { t: end, idx, delta: -1 })
  }

  if (!events.length) {
    return [{ key: 'idle', label: '其他/空闲', ms: total, percent: 100 }]
  }

  events.sort((a, b) => a.t - b.t)

  const active = [0, 0, 0, 0]
  const totals: Record<WallClockSegment['key'], number> = {
    model: 0,
    reasoning: 0,
    tool: 0,
    wait: 0,
    idle: 0,
  }

  const pickWinner = (): WallClockSegment['key'] => {
    if (active[3]! > 0) return 'wait'
    if (active[2]! > 0) return 'tool'
    if (active[1]! > 0) return 'reasoning'
    if (active[0]! > 0) return 'model'
    return 'idle'
  }

  let prevT = 0
  let i = 0
  while (i < events.length) {
    const curT = events[i]!.t
    if (curT > prevT) {
      totals[pickWinner()] += curT - prevT
      prevT = curT
    }
    while (i < events.length && events[i]!.t === curT) {
      const ev = events[i]!
      active[ev.idx] = (active[ev.idx] ?? 0) + ev.delta
      i += 1
    }
  }
  if (total > prevT) {
    totals[pickWinner()] += total - prevT
  }

  const labels: Record<WallClockSegment['key'], string> = {
    model: '模型生成',
    reasoning: '思考过程',
    tool: '工具调用',
    wait: '人工等待',
    idle: '其他/空闲',
  }

  const order: WallClockSegment['key'][] = ['model', 'reasoning', 'tool', 'wait', 'idle']
  const activeSegments = order
    .map(key => ({
      key,
      label: labels[key],
      ms: totals[key],
      percent: Math.round(((totals[key] / total) * 100) * 10) / 10,
    }))
    .filter(seg => seg.ms > 0)

  if (!activeSegments.length) return [{ key: 'idle', label: '其他/空闲', ms: total, percent: 100 }]

  const sum = activeSegments.reduce((acc, item) => acc + item.percent, 0)
  const drift = Math.round((100 - sum) * 10) / 10
  if (Math.abs(drift) > 0) {
    const largest = activeSegments.reduce((best, cur) => (cur.ms > best.ms ? cur : best), activeSegments[0]!)
    largest.percent = Math.max(0, Math.round((largest.percent + drift) * 10) / 10)
  }
  return activeSegments
}

/**
 * Normalized token breakdown without double-counting cache tokens (FR-02 / OTel GenAI).
 */
export function computeNormalizedTokenBreakdown(usage: BotTraceUsageSnapshot | null | undefined): NormalizedTokenBreakdown | null {
  if (!usage) return null
  const hasAny = [usage.tokens, usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
    .some(val => typeof val === 'number' && Number.isFinite(val))
  if (!hasAny) return null

  const nonCachedInput = typeof usage.input === 'number' && Number.isFinite(usage.input) ? Math.max(0, usage.input) : 0
  const cacheRead = typeof usage.cacheRead === 'number' && Number.isFinite(usage.cacheRead) ? Math.max(0, usage.cacheRead) : 0
  const cacheWrite = typeof usage.cacheWrite === 'number' && Number.isFinite(usage.cacheWrite) ? Math.max(0, usage.cacheWrite) : 0
  const output = typeof usage.output === 'number' && Number.isFinite(usage.output) ? Math.max(0, usage.output) : 0
  const sumParts = nonCachedInput + cacheRead + cacheWrite + output
  const total = typeof usage.tokens === 'number' && Number.isFinite(usage.tokens)
    ? Math.max(0, usage.tokens)
    : sumParts

  const totalInput = nonCachedInput + cacheRead + cacheWrite > 0
    ? nonCachedInput + cacheRead + cacheWrite
    : Math.max(0, total - output)

  const cacheHitRate = totalInput > 0 ? Math.min(100, Math.round((cacheRead / totalInput) * 1000) / 10) : 0
  const hasCacheMetrics = typeof usage.cacheRead === 'number' || typeof usage.cacheWrite === 'number'

  return {
    total,
    totalInput,
    nonCachedInput: Math.max(0, totalInput - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output,
    cacheHitRate,
    hasCacheMetrics,
  }
}

export function resolveUsageAt(
  timeline: readonly BotTraceUsageSnapshot[] | undefined,
  fallback: BotTraceUsageSnapshot | null | undefined,
  at: number,
  isFullView: boolean,
): BotTraceUsageSnapshot | null {
  if (isFullView) return fallback ?? null
  if (timeline && timeline.length > 0) {
    let latest: BotTraceUsageSnapshot | null = null
    for (const snap of timeline) {
      if (snap.reportedAt <= at) latest = snap
      else break
    }
    return latest
  }
  return fallback && fallback.reportedAt <= at ? fallback : null
}

export function resolveContextUsageAt(
  timeline: readonly BotTraceContextUsageSnapshot[] | undefined,
  fallback: BotTraceContextUsageSnapshot | null | undefined,
  at: number,
  isFullView: boolean,
): BotTraceContextUsageSnapshot | null {
  if (isFullView) return fallback ?? null
  if (timeline && timeline.length > 0) {
    let latest: BotTraceContextUsageSnapshot | null = null
    for (const snap of timeline) {
      if (snap.reportedAt <= at) latest = snap
      else break
    }
    return latest
  }
  return fallback && fallback.reportedAt <= at ? fallback : null
}

/**
 * Extract sorted unique key timestamps (step start, end, failure/denial moment) for single-step replay (FR-07 / P0-2).
 */
export function computeKeyTimestamps(steps: readonly BotTraceStep[], duration: number): number[] {
  const points = new Set<number>([0, Math.max(0, duration)])
  for (const step of steps) {
    points.add(Math.max(0, Math.min(duration, Math.round(step.start))))
    if (step.end !== null) {
      points.add(Math.max(0, Math.min(duration, Math.round(step.end))))
    }
  }
  return [...points].sort((a, b) => a - b)
}

/**
 * Aggregate repeated tool failures and repeated policy denials separately (FR-04 / RQ1).
 */
export function aggregateRepeatedAnomalies(rows: readonly TraceRenderRow[]): RepeatedAnomalyGroup[] {
  const map = new Map<string, RepeatedAnomalyGroup>()
  for (const row of rows) {
    if (row.outcome !== 'failed' && row.outcome !== 'denied') continue
    const reason = (row.error ?? '').trim()
    const baseTitle = row.step.operation ? row.step.title.split(' · ')[0] || row.step.title : row.step.title
    const key = `${row.outcome}::${baseTitle}::${reason}`
    const existing = map.get(key)
    if (existing) {
      existing.count += 1
      existing.stepIds.push(row.step.id)
    } else {
      map.set(key, {
        key,
        kind: row.outcome,
        label: reason ? `${baseTitle} · ${reason}` : baseTitle,
        title: baseTitle,
        reason,
        count: 1,
        stepIds: [row.step.id],
      })
    }
  }
  return [...map.values()].filter(group => group.count > 1).sort((a, b) => b.count - a.count)
}
