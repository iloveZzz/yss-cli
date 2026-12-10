import type { PilotViewBlock } from './openui/spec-progress.js'

export * from './openui/spec-progress.js'

export type PilotSource = 'local' | 'team'
export type PilotMode = 'vue' | 'openui'
export type PilotSection = 'clauses' | 'matrix' | 'comparison' | 'engineering'
export type PilotState = 'ready' | 'unopened' | 'unknown' | 'conflict'
export type PilotItemState = 'missing' | 'failed' | 'awaitingAcceptance' | 'review' | 'passed' | 'restricted'
export type PilotRoute = { path: string; query?: Record<string, string> } | { url: string }
export type PilotLink = { id: string; label: string }
export type PilotProject = { id: string; label: string; role?: string; assignee?: string }
export type PilotEvidence = { id: string; label: string; at?: string; state: 'available' | 'unavailable' | 'restricted'; link?: PilotLink }
export type PilotItem = {
  id: string; rule?: string; projects: string[]; state: PilotItemState; evidence: PilotEvidence[];
  frIds?: string[];
  sectionHeading?: string;
}
export type PilotFrDrift = 'none' | 'added' | 'changed' | 'removed'
export type PilotFrClause = {
  id: string;
  title: string;
  acIds: string[];
  uncovered: boolean;
  oqIds: string[];
  drift: PilotFrDrift;
  passedAcCount: number;
  totalAcCount: number;
  sectionHeading?: string;
}
export type PilotClausesSnapshot = {
  hasSourceDocument: boolean;
  standardFrCount: number;
  uncoveredFrCount: number;
  driftedFrCount: number;
  oqBlockedFrCount: number;
  frs: PilotFrClause[];
  notice?: string;
}
export type PilotStage = { id: string; label?: string; state: string; validity?: string }
export type PilotBasis = {
  source: PilotSource | 'issue'; original: string; round: string; target: string; adopted: string;
  endpoint: string; candidate: string[]; status: string; revision: string; readAt: string;
}
export type PilotCompare = {
  basis: PilotBasis; stages: PilotStage[]; items: PilotItem[]; origin?: PilotLink; problem?: string;
}
export type PilotDeliveryAction = {
  type: 'resume_delivery' | 'open_delivery'
  label: string
  deliveryId?: string
  requiresConfirm?: boolean
  confirmSummary?: string
}
export type PilotFacts = {
  title: string; state: PilotState; basisKey: string; readAt: string; basis?: PilotBasis; problem?: string;
  projects: PilotProject[]; stages: PilotStage[]; items: PilotItem[];
  clauses?: PilotClausesSnapshot;
  coverage: { passed: number; total: number } | null;
  recommendations: { label: string; items: string[]; projects: string[] }[];
  delivery: {
    project?: string; label: string; state?: string; assignee?: string; receipt?: string;
    link?: PilotLink;
    localAction?: PilotDeliveryAction;
  }[];
  comparisons: PilotCompare[]; comparisonProblem?: string; original?: PilotLink;
  generation: boolean;
}
export type PilotPlan = {
  sections: PilotSection[];
  project?: string;
  boundary?: boolean;
  blocks?: PilotViewBlock[];
  openui?: string;
}
export type PilotFinding = { text: string; items: string[]; evidence: PilotEvidence[] }
export type PilotModelMetrics = {
  host?: string;
  provider: string;
  id: string;
  tokens: number | null;
  outputTokens: number | null;
  outputTokensReason?: string;
  characters: number;
  durationMs: number;
  firstReadableMs?: number | null;
  attempts?: number;
  selfCorrected?: boolean;
  fallback?: boolean;
}
export type PilotResult = {
  id: string; basis: PilotBasis; basisKey: string; mode: PilotMode; createdAt: string; question?: string;
  findings: PilotFinding[]; hidden?: boolean; plan?: PilotPlan;
  model?: PilotModelMetrics;
}
export type PilotRun =
  | { state: 'pending'; basisKey: string; preview?: PilotPlan }
  | { state: 'failed'; message: string; model?: PilotModelMetrics }
  | { state: 'complete'; result: PilotResult }

export type PilotCapability = {
  enabled: boolean
  channel: 'local' | 'dsh'
  defaultMode: PilotMode
  modelAvailable: boolean
  activeModel?: { host: string; provider: string; id: string; source: 'env' | 'settings' | 'host_default' }
  channelPolicyReason?: string
}
