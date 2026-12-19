export const evidenceStages = [
  'research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery',
] as const
export type EvidenceStage = typeof evidenceStages[number]

export interface ReaderClause {
  id: string
  title: string
  summary: string
  line?: number
  headers?: string[]
  frRefs?: string[]
}

export interface SpecEvidence {
  id: string
  stages: EvidenceStage[]
  observation: string
  source: string
  clauses: string[]
  version?: string
  actor?: string
  at?: string
  limits?: string
  environment?: string
  action?: string
  kind?: string
  /** Only when authorized to read the original. Never a URL to fetch implicitly. */
  original?: string
}

export interface SpecReader {
  specId: string
  title: string
  projectId?: string
  projectName?: string
  sourcePath?: string
  text?: string
  version?: string
  frs: ReaderClause[]
  acs: ReaderClause[]
  evidence: SpecEvidence[]
  inline?: { path: string; label: string }[]
  notices: string[]
}
