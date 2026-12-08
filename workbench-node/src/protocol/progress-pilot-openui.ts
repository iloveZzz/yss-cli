export const PILOT_OPENUI_ACTION = 'SpecProgressAction' as const

export const PILOT_OPENUI_COMPONENTS = [
  'Board',
  'SummaryCallout',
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
}

export type PilotSummaryBlock = {
  type: 'SummaryCallout'
  reason: PilotReasonCode
  project?: string
  acIds?: string[]
  compareIndex?: number
}

export type PilotMatrixBlock = {
  type: 'AcEvidenceMatrix'
  project?: string
  onlyBlocked?: boolean
  highlightAcIds?: string[]
  expandAcIds?: string[]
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
  | PilotMatrixBlock
  | PilotComparisonBlock
  | PilotEngineeringBlock
  | PilotFollowUpBlock

export const PILOT_BLOCK_STATEMENT_IDS: Record<PilotViewBlock['type'], string> = {
  SummaryCallout: 'summary',
  AcEvidenceMatrix: 'matrix',
  RoundDiffPanel: 'comparison',
  EngineeringHandoff: 'engineering',
  FollowUpSuggestions: 'followups',
}

function lit(value: unknown): string {
  if (value === undefined || value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return '[' + value.map(lit).join(', ') + ']'
  return 'null'
}

function call(name: string, args: unknown[]): string {
  const trimmed = [...args]
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === undefined) trimmed.pop()
  return `${name}(${trimmed.map(lit).join(', ')})`
}

/**
 * Serialize host-validated PilotViewBlock[] into canonical OpenUI Lang.
 * Uses deterministic statement IDs so OpenUI mergeStatements and keyed Vue rendering stay stable.
 */
export function serializePilotOpenUi(blocks: PilotViewBlock[]): string {
  const ids: string[] = []
  const statements: string[] = []
  for (const block of blocks) {
    const id = PILOT_BLOCK_STATEMENT_IDS[block.type]
    ids.push(id)
    switch (block.type) {
      case 'SummaryCallout':
        statements.push(`${id} = ${call('SummaryCallout', [block.reason, block.project, block.acIds, block.compareIndex])}`)
        break
      case 'AcEvidenceMatrix':
        statements.push(`${id} = ${call('AcEvidenceMatrix', [block.project, block.onlyBlocked, block.highlightAcIds, block.expandAcIds])}`)
        break
      case 'RoundDiffPanel':
        statements.push(`${id} = ${call('RoundDiffPanel', [block.compareIndex, block.onlyDiff])}`)
        break
      case 'EngineeringHandoff':
        statements.push(`${id} = ${call('EngineeringHandoff', [block.project, block.projects, block.focusLinkId])}`)
        break
      case 'FollowUpSuggestions':
        statements.push(`${id} = ${call('FollowUpSuggestions', [block.items])}`)
        break
    }
  }
  return [`root = Board([${ids.join(', ')}])`, ...statements].join('\n')
}
