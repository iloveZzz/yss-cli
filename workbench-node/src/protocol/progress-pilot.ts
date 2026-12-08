import type { PilotViewBlock } from './progress-pilot-openui.js'

export * from './progress-pilot-openui.js'

export type PilotSource = 'local' | 'team'
export type PilotMode = 'vue' | 'openui' | 'a2ui'
export type PilotSection = 'matrix' | 'comparison' | 'engineering'
export type PilotState = 'ready' | 'unopened' | 'unknown' | 'conflict'
export type PilotItemState = 'missing' | 'failed' | 'awaitingAcceptance' | 'review' | 'passed' | 'restricted'
export type PilotRoute = { path: string; query?: Record<string, string> } | { url: string }
export type PilotLink = { id: string; label: string }
export type PilotProject = { id: string; label: string; role?: string; assignee?: string }
export type PilotEvidence = { id: string; label: string; at?: string; state: 'available' | 'unavailable' | 'restricted'; link?: PilotLink }
export type PilotItem = {
  id: string; rule?: string; projects: string[]; state: PilotItemState; evidence: PilotEvidence[];
}
export type PilotStage = { id: string; label?: string; state: string; validity?: string }
export type PilotBasis = {
  source: PilotSource | 'issue'; original: string; round: string; target: string; adopted: string;
  endpoint: string; candidate: string[]; status: string; revision: string; readAt: string;
}
export type PilotCompare = {
  basis: PilotBasis; stages: PilotStage[]; items: PilotItem[]; origin?: PilotLink; problem?: string;
}
export type PilotFacts = {
  title: string; state: PilotState; basisKey: string; readAt: string; basis?: PilotBasis; problem?: string;
  projects: PilotProject[]; stages: PilotStage[]; items: PilotItem[];
  coverage: { passed: number; total: number } | null;
  recommendations: { label: string; items: string[]; projects: string[] }[];
  delivery: { project?: string; label: string; state?: string; assignee?: string; receipt?: string; link?: PilotLink }[];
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
  | { state: 'complete'; result: PilotResult };
