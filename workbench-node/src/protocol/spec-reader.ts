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
  cells?: string[]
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
  related?: string[]
  title?: string
  target?: string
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
  inline?: ReaderResource[]
  issues?: ClauseIssue[]
  attachments?: ReaderAttachment[]
  notices: string[]
}

export interface ClauseIssue {
  kind: string
  dimension: 'fr' | 'ac'
  clauseId?: string
  line: number
  message: string
  excerpt: string
}

export interface ReaderAttachment {
  path: string
  label: string
  type: string
  clauses: string[]
  version?: string
}

export interface ReaderResource {
  path: string
  label: string
  kind: 'prototype' | 'interaction'
  reference?: boolean
  image?: boolean
  clauses?: string[]
  version?: string
}
