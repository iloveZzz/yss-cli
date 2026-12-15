export interface TeamRoundGoalItem {
  id: string
  step: string
  rule: string
  paths?: string[]
  required: boolean
  manual: boolean
  originalRequired: boolean
  evidenceKind: 'actual' | 'integration' | 'environment'
}

export interface TeamRoundStep {
  id: string
  stage: string
  repository: string
  title: string
  assignee?: string
  required: boolean
}

export interface TeamRoundReportView {
  id: string
  actor: string
  at: string
  delegatedBy?: string
  attribution: string
  reusable?: boolean
  invalidated?: boolean
  input: {
    step: string
    goalVersion: string
    state: string
    summary: string
    deliveryArtifact?: {
      repository: string
      baselineHead: string
      losslessTreeOid: string
      frozenDigest: string
      files: Array<{ path: string, kind: string, previousPath?: string, beforeMode?: number, afterMode?: number }>
      patchArtifact?: { digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }
      logArtifacts?: Array<{ digest?: string, kind: string, name: string, byteLength: number, restricted?: boolean }>
    }
    evidence?: Array<{ item: string, result: string, check: string }>
  }
}

export interface TeamRoundView {
  id: string
  specId: string
  projectId: string
  revision: number
  active: boolean
  goal: {
    version: string
    value: {
      scope: string
      specDigest: string
      candidate: string
      target: { kind: string, reference?: string }
      steps: TeamRoundStep[]
      items: TeamRoundGoalItem[]
      exclusions: Array<{ id: string }>
      autoClose: boolean
    }
  }
  bindings?: Array<{
    id: string
    actor: string
    delegatedBy?: string
    step: string
    goalVersion: string
    specDigest?: string
    candidate: string
    items?: string[]
  }>
  versions?: Array<TeamRoundView['goal']>
  outcomes: Array<{ kind: string, reason: string, at: string }>
  reports: TeamRoundReportView[]
  decisions: Array<{
    id: string
    actor: string
    at: string
    input: { item: string, decision: 'accept' | 'return', reason: string, goalVersion: string }
  }>
  invalidations: Array<{ id: string, actor: string, at: string, reportId: string, item?: string, reason: string }>
  progress: {
    status: string
    steps: Array<TeamRoundStep & { state: string, lastReport?: string, independentFrom?: string[] }>
    items: Array<TeamRoundGoalItem & {
      state: string
      passed: boolean
      independentFrom?: string[]
      returnedHasNewEvidence?: boolean
      itemVersion: string
      decision?: { actor: string, at: string, input: { decision: string, reason: string } }
      evidence: Array<{ reportId: string, result: string, originalUrl?: string, managedArtifacts?: string[] }>
    }>
  }
}
