import { z } from 'zod'
import { openUiCall, type OpenUiModelMetrics } from './core.js'

/**
 * Pure leaf OpenUI schemas & serializer for Phase 3a `spec_portfolio` (cross-Spec situational Q&A).
 * Strictly obeys `strict_zero_prose` (OQ-OPENUI-05) and R1 LEAF_BOUNDARY (no `@openuidev/lang-core`).
 */

export const PORTFOLIO_OPENUI_ACTION = 'SpecPortfolioAction' as const

export const PORTFOLIO_REASON_CODES = [
  'blocked_specs_present',
  'uncovered_frs_present',
  'oq_blocking_multiple_specs',
  'drifted_clauses_present',
  'offline_team_state_pending',
  'all_visible_clear',
  'out_of_scope',
] as const

export type PortfolioReasonCode = typeof PORTFOLIO_REASON_CODES[number]

export const PORTFOLIO_REASON_LABELS: Record<PortfolioReasonCode, string> = {
  blocked_specs_present: '当前可见范围内存在验收阻塞或待处理 Spec，建议按受阻优先级跟进',
  uncovered_frs_present: '当前可见范围内存在无验收条件覆盖的孤立 FR，需补齐覆盖或核对主规格',
  oq_blocking_multiple_specs: '存在受未决待确认问题（OQ）阻塞的 Spec 与条款，请先推进澄清答复',
  drifted_clauses_present: '存在磁盘正文相对本轮采用版已发生条文漂移的 Spec，需复核旧证据有效性',
  offline_team_state_pending: '部分团队项目处于离线待核对态，已按实有口径保留未知态（未静默降级）',
  all_visible_clear: '当前可见且已核对范围内无明显阻塞项、孤立 FR 或未决 OQ 风险',
  out_of_scope: '问题超出当前账号可见项目与 Spec 作用域，请调整筛选范围后重试',
}

export const portfolioReasonSchema = z.enum(PORTFOLIO_REASON_CODES)
export const portfolioFilterModeSchema = z.enum(['all', 'blocked', 'drifted', 'oq_impacted'])
export type PortfolioFilterMode = z.infer<typeof portfolioFilterModeSchema>

export const portfolioOpenUiComponentSchemas = {
  PortfolioBoard: z.object({ children: z.array(z.unknown()) }),
  PortfolioSummaryCallout: z.object({
    reason: portfolioReasonSchema,
    projectIds: z.array(z.string()).nullable().optional(),
    specIds: z.array(z.string()).nullable().optional(),
  }),
  SpecRiskTable: z.object({
    projectId: z.string().nullable().optional(),
    filterMode: portfolioFilterModeSchema.nullable().optional(),
    highlightSpecIds: z.array(z.string()).nullable().optional(),
  }),
  GlobalFrGapList: z.object({
    projectId: z.string().nullable().optional(),
    onlyUncovered: z.boolean().nullable().optional(),
    onlyDrifted: z.boolean().nullable().optional(),
    onlyOqBlocked: z.boolean().nullable().optional(),
  }),
  ProjectBottleneckCards: z.object({
    projectIds: z.array(z.string()).nullable().optional(),
  }),
  FollowUpSuggestions: z.object({
    items: z.array(z.string()),
  }),
} as const

export const portfolioOpenUiActionSchema = z.object({
  kind: z.enum(['open_spec', 'open_spec_clauses', 'open_spec_analysis', 'filter_project', 'suggestion', 'open_fixed_clauses']),
  specId: z.string().max(128).optional(),
  source: z.enum(['local', 'team']).optional(),
  projectId: z.string().max(128).optional(),
  clauseId: z.string().max(80).optional(),
  text: z.string().max(80).optional(),
})

export type PortfolioViewBlock =
  | { type: 'PortfolioSummaryCallout'; reason: PortfolioReasonCode; projectIds?: string[]; specIds?: string[] }
  | { type: 'SpecRiskTable'; projectId?: string; filterMode?: PortfolioFilterMode; highlightSpecIds?: string[] }
  | { type: 'GlobalFrGapList'; projectId?: string; onlyUncovered?: boolean; onlyDrifted?: boolean; onlyOqBlocked?: boolean }
  | { type: 'ProjectBottleneckCards'; projectIds?: string[] }
  | { type: 'FollowUpSuggestions'; items: string[] }

export const PORTFOLIO_BLOCK_IDS: Record<PortfolioViewBlock['type'], string> = {
  PortfolioSummaryCallout: 'summary',
  SpecRiskTable: 'risks',
  GlobalFrGapList: 'frgaps',
  ProjectBottleneckCards: 'projects',
  FollowUpSuggestions: 'followups',
}

export function serializePortfolioOpenUi(blocks: PortfolioViewBlock[]): string {
  const ids: string[] = []
  const statements: string[] = []
  for (const block of blocks) {
    const id = PORTFOLIO_BLOCK_IDS[block.type]
    ids.push(id)
    switch (block.type) {
      case 'PortfolioSummaryCallout':
        statements.push(`${id} = ${openUiCall('PortfolioSummaryCallout', [block.reason, block.projectIds, block.specIds])}`)
        break
      case 'SpecRiskTable':
        statements.push(`${id} = ${openUiCall('SpecRiskTable', [block.projectId, block.filterMode, block.highlightSpecIds])}`)
        break
      case 'GlobalFrGapList':
        statements.push(`${id} = ${openUiCall('GlobalFrGapList', [block.projectId, block.onlyUncovered, block.onlyDrifted, block.onlyOqBlocked])}`)
        break
      case 'ProjectBottleneckCards':
        statements.push(`${id} = ${openUiCall('ProjectBottleneckCards', [block.projectIds])}`)
        break
      case 'FollowUpSuggestions':
        statements.push(`${id} = ${openUiCall('FollowUpSuggestions', [block.items])}`)
        break
    }
  }
  return [`root = PortfolioBoard([${ids.join(', ')}])`, ...statements].join('\n')
}

export interface PortfolioSpecItem {
  id: string
  source: 'local' | 'team'
  title: string
  projectId: string
  projectName: string
  active: boolean
  frTotal: number
  uncoveredFrCount: number
  acTotal: number
  acPassed: number
  acBlocked: number
  oqOpenCount: number
  driftedCount: number
  offlinePending: boolean
  riskScore: number
}

export interface PortfolioFrGapItem {
  specId: string
  source: 'local' | 'team'
  specTitle: string
  projectId: string
  projectName: string
  frId: string
  frTitle: string
  uncovered: boolean
  drifted: boolean
  oqIds: string[]
}

export interface PortfolioProjectSummary {
  id: string
  name: string
  specCount: number
  blockedSpecCount: number
  uncoveredFrCount: number
  oqBlockedCount: number
  driftedSpecCount: number
  offlineSpecCount: number
}

export interface PortfolioFacts {
  basisKey: string
  readAt: string
  scope: { projectId?: string; sourceFilter: 'all' | 'local' | 'team'; includeInactive: boolean }
  totalVisibleSpecs: number
  analyzedSpecsCount: number
  truncated: boolean
  offlineTeamPendingCount: number
  projects: PortfolioProjectSummary[]
  specs: PortfolioSpecItem[]
  frGaps: PortfolioFrGapItem[]
  generation: boolean
  problem?: string
}

export interface PortfolioPlan {
  blocks: PortfolioViewBlock[]
  openui: string
  boundary?: boolean
}

export interface PortfolioResult {
  id: string
  basisKey: string
  createdAt: string
  question: string
  plan: PortfolioPlan
  summaryText: string
  specRefs: { id: string; source: 'local' | 'team'; title: string; projectId: string }[]
  hidden?: boolean
  model?: OpenUiModelMetrics
}

export type PortfolioRun =
  | { state: 'pending'; basisKey: string; preview?: PortfolioPlan }
  | { state: 'failed'; message: string; model?: OpenUiModelMetrics }
  | { state: 'complete'; result: PortfolioResult }
