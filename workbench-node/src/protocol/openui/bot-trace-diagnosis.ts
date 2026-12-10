import { z } from 'zod'
import { openUiCall, type OpenUiModelMetrics } from './core.js'

/**
 * Pure leaf OpenUI schemas & serializer for Phase 3b `bot_trace_diagnosis` (BotTraceDialog smart diagnosis).
 * Obeys `anchored_brief_prose` (OQ-OPENUI-05) + explicit local fix turn action (OQ-OPENUI-09).
 * Pure Zod + pure TS ONLY (R1 LEAF_BOUNDARY compliant).
 */

export const TRACE_DIAGNOSIS_OPENUI_ACTION = 'BotTraceDiagnosisAction' as const

export const TRACE_DIAGNOSIS_CATEGORIES = [
  'tool_failure_chain',
  'context_compaction_impact',
  'permission_or_policy_block',
  'latency_bottleneck',
  'loop_or_retry_spike',
  'normal_completed',
  'out_of_scope',
] as const

export type TraceDiagnosisCategory = typeof TRACE_DIAGNOSIS_CATEGORIES[number]

export const TRACE_DIAGNOSIS_CATEGORY_LABELS: Record<TraceDiagnosisCategory, string> = {
  tool_failure_chain: '工具调用链失败导致本轮异常或中断',
  context_compaction_impact: '上下文水位偏高或触发宿主压缩，影响了本轮连续性',
  permission_or_policy_block: '受控策略拦截或权限限制阻断了关键读取/写入步骤',
  latency_bottleneck: '本轮耗时集中在少数长耗时模型推理或工具步骤',
  loop_or_retry_spike: '本轮出现重复失败或多次重试循环，放大了耗时与成本',
  normal_completed: '本轮执行正常完成，未观测到关键报错或异常拦截',
  out_of_scope: '问题超出本轮可核对的追踪记录范围，请针对当前轮次步骤提问',
}

export const traceDiagnosisCategorySchema = z.enum(TRACE_DIAGNOSIS_CATEGORIES)

export const anchoredTraceFindingSchema = z.object({
  text: z.string().min(1).max(80),
  stepIds: z.array(z.string().min(1)).min(1).max(4),
})

export type AnchoredTraceFinding = z.infer<typeof anchoredTraceFindingSchema>

export const traceDiagnosisComponentSchemas = {
  TraceDiagnosisBoard: z.object({ children: z.array(z.unknown()) }),
  TraceDiagnosisSummary: z.object({
    category: traceDiagnosisCategorySchema,
    findings: z.array(anchoredTraceFindingSchema).max(3),
  }),
  CriticalPathSteps: z.object({
    stepIds: z.array(z.string()).min(1).max(12),
    focusStepId: z.string().nullable().optional(),
  }),
  ToolFailureCluster: z.object({
    groupBy: z.enum(['kind', 'error']).nullable().optional(),
    highlightStepIds: z.array(z.string()).nullable().optional(),
  }),
  ContextImpactCard: z.object({
    showCompaction: z.boolean().nullable().optional(),
    showReadOnlyTools: z.boolean().nullable().optional(),
  }),
  TraceActionSuggestions: z.object({
    items: z.array(z.string()).max(2),
  }),
} as const

export const traceDiagnosisActionSchema = z.object({
  kind: z.enum(['locate_step', 'fill_draft', 'send_fix_turn', 'copy_summary']),
  stepId: z.string().max(128).optional(),
  text: z.string().max(240).optional(),
})

export type TraceDiagnosisBlock =
  | { type: 'TraceDiagnosisSummary'; category: TraceDiagnosisCategory; findings: AnchoredTraceFinding[] }
  | { type: 'CriticalPathSteps'; stepIds: string[]; focusStepId?: string }
  | { type: 'ToolFailureCluster'; groupBy?: 'kind' | 'error'; highlightStepIds?: string[] }
  | { type: 'ContextImpactCard'; showCompaction?: boolean; showReadOnlyTools?: boolean }
  | { type: 'TraceActionSuggestions'; items: string[] }

export const TRACE_DIAGNOSIS_BLOCK_IDS: Record<TraceDiagnosisBlock['type'], string> = {
  TraceDiagnosisSummary: 'summary',
  CriticalPathSteps: 'critical',
  ToolFailureCluster: 'failures',
  ContextImpactCard: 'context',
  TraceActionSuggestions: 'actions',
}

export function serializeTraceDiagnosisOpenUi(blocks: TraceDiagnosisBlock[]): string {
  const ids: string[] = []
  const statements: string[] = []
  for (const block of blocks) {
    const id = TRACE_DIAGNOSIS_BLOCK_IDS[block.type]
    ids.push(id)
    switch (block.type) {
      case 'TraceDiagnosisSummary':
        statements.push(`${id} = ${openUiCall('TraceDiagnosisSummary', [block.category, block.findings])}`)
        break
      case 'CriticalPathSteps':
        statements.push(`${id} = ${openUiCall('CriticalPathSteps', [block.stepIds, block.focusStepId])}`)
        break
      case 'ToolFailureCluster':
        statements.push(`${id} = ${openUiCall('ToolFailureCluster', [block.groupBy, block.highlightStepIds])}`)
        break
      case 'ContextImpactCard':
        statements.push(`${id} = ${openUiCall('ContextImpactCard', [block.showCompaction, block.showReadOnlyTools])}`)
        break
      case 'TraceActionSuggestions':
        statements.push(`${id} = ${openUiCall('TraceActionSuggestions', [block.items])}`)
        break
    }
  }
  return [`root = TraceDiagnosisBoard([${ids.join(', ')}])`, ...statements].join('\n')
}

export interface TraceDiagnosisStepSummary {
  id: string
  title: string
  kind: string
  state: string
  durationMs: number
  isPolicyBlock: boolean
  errorSummary?: string
}

export interface TraceDiagnosisFacts {
  conversationId: string
  jobId: string
  basisKey: string
  stepCount: number
  live: boolean
  host: string
  hostCapabilities: { hasCost: boolean; hasCache: boolean; hasToolDetails: boolean }
  totalDurationMs: number
  errorCount: number
  policyBlockCount: number
  hostCompacted: boolean
  contextUsageRatio: number | null
  restrictedProjectAccess: boolean
  canTriggerLocalFix: boolean
  steps: TraceDiagnosisStepSummary[]
  generation: boolean
  problem?: string
}

export interface TraceDiagnosisPlan {
  blocks: TraceDiagnosisBlock[]
  openui: string
  boundary?: boolean
}

export interface TraceDiagnosisResult {
  id: string
  basisKey: string
  stepCount: number
  createdAt: string
  question: string
  plan: TraceDiagnosisPlan
  model?: OpenUiModelMetrics
}

export type TraceDiagnosisRun =
  | { state: 'pending'; basisKey: string; preview?: TraceDiagnosisPlan }
  | { state: 'failed'; message: string; model?: OpenUiModelMetrics }
  | { state: 'complete'; result: TraceDiagnosisResult }
