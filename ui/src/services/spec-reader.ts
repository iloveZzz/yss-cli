import { apiRequest } from './workbench'
export const evidenceStages = [
  'research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery',
] as const
export type EvidenceStage = typeof evidenceStages[number]

export interface Clause {
  id: string
  title: string
  summary: string
  line?: number
  headers?: string[]
  cells?: string[]
  frRefs?: string[]
}

export interface Evidence {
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
  scenario?: string
  kind?: string
  /** Only when authorized to read the original. Never a URL to fetch implicitly. */
  original?: string
  jobId?: string
  related?: string[]
  title?: string
  target?: string
}

export interface Reader {
  adoption?: import('@yss/protocol/spec-reader').ReaderAdoption
  specId: string
  title: string
  projectId?: string
  projectName?: string
  sourcePath?: string
  text?: string
  version?: string
  frs: Clause[]
  acs: Clause[]
  evidence: Evidence[]
  inline?: ReaderResource[]
  issues?: ClauseIssue[]
  attachments?: ReaderAttachment[]
  notices: string[]
  mentions?: SourceMention[]
  mentionCoverage?: 'complete' | 'partial'
}

export interface SourceMention {
  id: string
  clauses: string[]
  excluded?: string[]
  sourceRef: string
  sourceVersion: string
  lineStart: number
  lineEnd: number
  heading: string
  kind: 'observation' | 'expected' | 'reference' | 'navigation'
  interaction?: boolean
  scenario?: string
  environment?: string
  excerpt: string
  anchorDigest: string
  anchorLength: number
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

export const readSpec = (id: string, team: boolean, signal: AbortSignal) =>
  apiRequest<Reader>('/api/' + (team ? 'team/' : '') + 'specs/' + encodeURIComponent(id) + '/reader', { signal })
export const readOriginal = (id: string, fact: string, signal: AbortSignal) =>
  apiRequest<{ text: string; version: string }>('/api/specs/' + encodeURIComponent(id) +
    '/reader/original/' + encodeURIComponent(fact), { signal })
export const recoverPrivateDrafts = (signal: AbortSignal) =>
  apiRequest<{items: { specId: string; title?: string; sourcePath?: string; text: string; base: string | null; revision: number }[]}>(
    '/api/private/spec-notes', { signal },
  )
