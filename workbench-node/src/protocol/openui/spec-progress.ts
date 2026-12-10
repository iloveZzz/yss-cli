import { z } from 'zod'
import { openUiCall } from './core.js'

/**
 * Single-source OpenUI component schemas & serializer for Phase 1 / Phase 2 `spec_progress` scene.
 * Pure Zod + pure TS (no `@openuidev/lang-core` dependency) shared by both `workbench-node` and `ui`.
 */

export const PILOT_OPENUI_ACTION = 'SpecProgressAction' as const

export const PILOT_OPENUI_COMPONENTS = [
  'Board',
  'SummaryCallout',
  'ClauseCoveragePanel',
  'AcEvidenceMatrix',
  'RoundDiffPanel',
  'EngineeringHandoff',
  'FollowUpSuggestions',
] as const

export type PilotOpenUiComponentName = typeof PILOT_OPENUI_COMPONENTS[number]

export const PILOT_REASON_CODES = [
  'missing_evidence',
  'failed_checks',
  'awaiting_acceptance',
  'pending_review',
  'restricted_access',
  'no_continuable_task',
  'ambiguous_candidates',
  'out_of_scope',
  'ready_for_acceptance',
  'diff_needs_review',
  'no_diff',
  'uncovered_fr',
  'clause_drift_pending_review',
  'oq_blocking_clauses',
] as const

export type PilotReasonCode = typeof PILOT_REASON_CODES[number]

export const PILOT_REASON_LABELS: Record<PilotReasonCode, string> = {
  missing_evidence: '当前轮存在缺凭证验收项，暂不能验收',
  failed_checks: '当前轮存在未通过验收项，需先修复并补证',
  awaiting_acceptance: '当前轮存在待签收项，请核对原验收入口',
  pending_review: '当前轮存在待核实项，需核对最新依据',
  restricted_access: '当前范围存在访问受限记录，部分依据需按权限核对',
  no_continuable_task: '当前轮缺少可接续的同轮 Bot 任务，请从原交付页选择范围',
  ambiguous_candidates: '存在多个候选或归属待核对记录，请先在原列表确认',
  out_of_scope: '问题超出本轮可核对的 Spec、工程或验收范围，请从有权访问的原规格继续',
  ready_for_acceptance: '当前轮适用验收项均已具备有效通过依据，已具备验收条件',
  diff_needs_review: '与对照轮或上一候选存在验收项或凭证变化，请重点核对差异项',
  no_diff: '与对照轮或上一候选在当前可见范围内无差异',
  uncovered_fr: '存在尚无验收条件覆盖的孤立功能需求（FR），建议优先补齐覆盖或核对正文',
  clause_drift_pending_review: '当前磁盘主规格正文相对本轮采用版存在条款新增、修改或移除，旧证据需复核',
  oq_blocking_clauses: '存在受未决待确认问题（OQ）阻塞的规则与验收条款，请先完成澄清答复',
}

export const pilotReasonSchema = z.enum(PILOT_REASON_CODES)

export const pilotOpenUiComponentSchemas = {
  Board: z.object({ children: z.array(z.unknown()) }),
  SummaryCallout: z.object({
    reason: pilotReasonSchema,
    project: z.string().nullable().optional(),
    acIds: z.array(z.string()).nullable().optional(),
    compareIndex: z.number().int().nullable().optional(),
    frIds: z.array(z.string()).nullable().optional(),
  }),
  ClauseCoveragePanel: z.object({
    frIds: z.array(z.string()).nullable().optional(),
    onlyUncovered: z.boolean().nullable().optional(),
    onlyDrifted: z.boolean().nullable().optional(),
    onlyOqBlocked: z.boolean().nullable().optional(),
  }),
  AcEvidenceMatrix: z.object({
    project: z.string().nullable().optional(),
    onlyBlocked: z.boolean().nullable().optional(),
    highlightAcIds: z.array(z.string()).nullable().optional(),
    expandAcIds: z.array(z.string()).nullable().optional(),
    frId: z.string().nullable().optional(),
  }),
  RoundDiffPanel: z.object({
    compareIndex: z.number().int().nullable().optional(),
    onlyDiff: z.boolean().nullable().optional(),
  }),
  EngineeringHandoff: z.object({
    project: z.string().nullable().optional(),
    projects: z.array(z.string()).nullable().optional(),
    focusLinkId: z.string().nullable().optional(),
  }),
  FollowUpSuggestions: z.object({
    items: z.array(z.string()),
  }),
} as const

export const pilotOpenUiActionSchema = z.object({
  kind: z.enum([
    'open',
    'project',
    'evidence',
    'focus_ac',
    'compare',
    'toggle_diff',
    'suggestion',
    'locate_clause',
    'open_question',
    'execute_local_handoff',
  ]),
  id: z.string().max(128).optional(),
  index: z.number().int().optional(),
  value: z.boolean().optional(),
  text: z.string().max(80).optional(),
  sectionHeading: z.string().max(120).optional(),
  actionType: z.enum(['resume_delivery', 'open_delivery']).optional(),
})

export type PilotSummaryBlock = {
  type: 'SummaryCallout'
  reason: PilotReasonCode
  project?: string
  acIds?: string[]
  compareIndex?: number
  frIds?: string[]
}

export type PilotClauseCoverageBlock = {
  type: 'ClauseCoveragePanel'
  frIds?: string[]
  onlyUncovered?: boolean
  onlyDrifted?: boolean
  onlyOqBlocked?: boolean
}

export type PilotMatrixBlock = {
  type: 'AcEvidenceMatrix'
  project?: string
  onlyBlocked?: boolean
  highlightAcIds?: string[]
  expandAcIds?: string[]
  frId?: string
}

export type PilotComparisonBlock = {
  type: 'RoundDiffPanel'
  compareIndex?: number
  onlyDiff?: boolean
}

export type PilotEngineeringBlock = {
  type: 'EngineeringHandoff'
  project?: string
  projects?: string[]
  focusLinkId?: string
}

export type PilotFollowUpBlock = {
  type: 'FollowUpSuggestions'
  items: string[]
}

export type PilotViewBlock =
  | PilotSummaryBlock
  | PilotClauseCoverageBlock
  | PilotMatrixBlock
  | PilotComparisonBlock
  | PilotEngineeringBlock
  | PilotFollowUpBlock

export const PILOT_BLOCK_STATEMENT_IDS: Record<PilotViewBlock['type'], string> = {
  SummaryCallout: 'summary',
  ClauseCoveragePanel: 'clauses',
  AcEvidenceMatrix: 'matrix',
  RoundDiffPanel: 'comparison',
  EngineeringHandoff: 'engineering',
  FollowUpSuggestions: 'followups',
}

export function serializePilotOpenUi(blocks: PilotViewBlock[]): string {
  const ids: string[] = []
  const statements: string[] = []
  for (const block of blocks) {
    const id = PILOT_BLOCK_STATEMENT_IDS[block.type]
    ids.push(id)
    switch (block.type) {
      case 'SummaryCallout':
        statements.push(`${id} = ${openUiCall('SummaryCallout', [block.reason, block.project, block.acIds, block.compareIndex, block.frIds])}`)
        break
      case 'ClauseCoveragePanel':
        statements.push(`${id} = ${openUiCall('ClauseCoveragePanel', [block.frIds, block.onlyUncovered, block.onlyDrifted, block.onlyOqBlocked])}`)
        break
      case 'AcEvidenceMatrix':
        statements.push(`${id} = ${openUiCall('AcEvidenceMatrix', [block.project, block.onlyBlocked, block.highlightAcIds, block.expandAcIds, block.frId])}`)
        break
      case 'RoundDiffPanel':
        statements.push(`${id} = ${openUiCall('RoundDiffPanel', [block.compareIndex, block.onlyDiff])}`)
        break
      case 'EngineeringHandoff':
        statements.push(`${id} = ${openUiCall('EngineeringHandoff', [block.project, block.projects, block.focusLinkId])}`)
        break
      case 'FollowUpSuggestions':
        statements.push(`${id} = ${openUiCall('FollowUpSuggestions', [block.items])}`)
        break
    }
  }
  return [`root = Board([${ids.join(', ')}])`, ...statements].join('\n')
}
