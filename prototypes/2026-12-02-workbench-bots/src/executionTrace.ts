export type TraceKind = 'model' | 'tool' | 'wait'
export type TraceOutcome = 'completed' | 'failed' | 'stopped' | 'unknown'

interface TraceStepStart {
  id: string
  kind: TraceKind
  title: string
  summary?: string
  questionId?: string
}

export interface TraceStep extends TraceStepStart {
  start: number
  end?: number
  outcome?: TraceOutcome
  error?: string
}

export interface ExecutionTrace {
  startedAt: number
  endedAt?: number
  partial?: boolean
  steps: TraceStep[]
  usage?: {
    reportedAt: number
    tokens?: number
    cacheRead?: number
    cost?: { amount: number; currency: string }
  }
}

export function startTraceStep(trace: ExecutionTrace | undefined, step: TraceStepStart, at = Date.now()) {
  if (!trace || trace.endedAt !== undefined || trace.steps.some(item => item.id === step.id)) return
  trace.steps.push({ ...step, start: Math.max(at, trace.startedAt) })
}

export function finishTraceStep(
  trace: ExecutionTrace | undefined, id: string, outcome: TraceOutcome,
  detail: Pick<TraceStep, 'summary' | 'error'> = {}, at = Date.now(),
) {
  if (!trace || trace.endedAt !== undefined) return
  const step = trace.steps.find(item => item.id === id)
  if (!step || step.end !== undefined) return
  Object.assign(step, detail, { outcome, end: Math.max(at, step.start) })
}

export function finishTrace(trace: ExecutionTrace | undefined, remaining?: 'stopped' | 'unknown', at = Date.now()) {
  if (!trace || trace.endedAt !== undefined) return
  const cutoff = Math.max(at, trace.startedAt, ...trace.steps.map(step => step.end ?? step.start))
  for (const step of trace.steps) {
    if (step.end !== undefined) continue
    step.end = cutoff
    step.outcome = remaining ?? 'unknown'
    if (remaining !== 'stopped') trace.partial = true
  }
  if (remaining === 'unknown') trace.partial = true
  trace.endedAt = cutoff
}

export function formatTraceDuration(milliseconds: number) {
  const value = Math.max(0, milliseconds)
  if (value === 0) return '0 秒'
  if (value < 1000) return Math.round(value) + ' 毫秒'
  if (value < 60_000) return Number((value / 1000).toFixed(1)) + ' 秒'
  const seconds = Math.floor(value / 1000)
  const remaining = seconds % 60
  return Math.floor(seconds / 60) + ' 分钟' + (remaining ? ' ' + remaining + ' 秒' : '')
}

export function sampleImportTrace(questionId: string, completed: boolean): ExecutionTrace {
  const total = 48_600
  const startedAt = Date.now() - (completed ? total : 21_000)
  const trace: ExecutionTrace = { startedAt, steps: [] }

  function record(step: TraceStepStart, start: number, end: number, detail?: Pick<TraceStep, 'summary' | 'error'>) {
    startTraceStep(trace, step, startedAt + start)
    finishTraceStep(trace, step.id, detail?.error ? 'failed' : 'completed', detail, startedAt + end)
  }

  record({ id: 'scope', kind: 'model', title: '理解任务与验收范围' }, 0, 3_800, { summary: '确认本轮聚焦联系人导入的失败行重试。' })
  record({ id: 'rules', kind: 'tool', title: '读取联系人导入规则' }, 3_800, 8_200, { summary: '已核对批次、重复联系人和结果分类。' })
  record({ id: 'mapping', kind: 'tool', title: '核对失败原因映射' }, 5_850, 10_200, { summary: '已核对校验错误与单行失败原因的对应。' })
  record({ id: 'sample', kind: 'tool', title: '读取失败行样例' }, 10_600, 12_200, { error: '首次读取超时。后续读取记录单独保留。' })
  record({ id: 'sample_retry', kind: 'tool', title: '读取失败行样例 · 第 2 次' }, 12_450, 14_700, { summary: '已读到包含重复项与失败行的示例。' })
  record({ id: 'decide', kind: 'model', title: '整理需要确认的重试规则' }, 14_700, 17_500)
  startTraceStep(trace, {
    id: 'import_wait', kind: 'wait', title: '等待确认重试范围',
    summary: '确认后可以继续整理结果页与验收用例。', questionId,
  }, startedAt + 17_500)
  if (!completed) return trace

  finishTraceStep(trace, 'import_wait', 'completed', { summary: '已在原问题卡收到答复，本轮继续执行。' }, startedAt + 32_400)
  record({ id: 'draft', kind: 'model', title: '整理失败行重试方案' }, 32_400, 40_000)
  record({ id: 'verify', kind: 'tool', title: '核对成功、重复和失败三种样例' }, 39_200, 43_000, { summary: '三类结果都已覆盖。' })
  record({ id: 'publish', kind: 'model', title: '汇总结论与下一步' }, 43_000, total)
  trace.endedAt = startedAt + total
  trace.usage = { reportedAt: trace.endedAt, tokens: 6482, cacheRead: 2304, cost: { amount: 0.0148, currency: 'USD' } }
  return trace
}

export function sampleWriteTrace(path: string): ExecutionTrace {
  const startedAt = Date.now() - 14_500
  return {
    startedAt, partial: true, steps: [
      { id: 'edit', kind: 'tool', title: '写入员工目录组件', start: startedAt + 2400, end: startedAt + 10_600,
        outcome: 'completed', summary: '已确认写入 ' + path + '。' },
      { id: 'receipt', kind: 'wait', title: '等待执行结果', start: startedAt + 10_600 },
    ],
  }
}
