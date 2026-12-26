// Local delivery projection. File contents, grants, raw logs and channel drafts stay on the original device.
export type ProgressConfig = {
  targets: { project: string; channel: string; member: string; verifier: string; files: string[] }[]
  reviewer: string
  reviewChannel: string
  jointVerifier: string
  jointProject: string
}
export type ProgressOption = {
  related?: boolean
  testable?: boolean
  unbound?: string[]
  readOnly?: boolean
  project: string
  name: string
  verifiers: { id: string; name: string; reportsAcceptance: boolean }[]
  channels: {
    id: string
    name: string
    coordinator: string
    ready?: boolean
    members: { id: string; name: string; writable: boolean }[]
  }[]
}
export type ProgressScope = { kind: 'all' | 'requirement' | 'selected'; requirement?: string; clauses?: string[] }
export type ProgressPhase =
  | 'queued'
  | 'waiting'
  | 'checking'
  | 'developing'
  | 'validating'
  | 'writing'
  | 'retesting'
  | 'repairing'
  | 'passed'
  | 'blocked'
  | 'failed'
  | 'paused'
  | 'stopped'
export type ProgressJob = {
  project: string
  bot: string
  job: string
  conversation: string
  stage: string
  status: string
}
export type ProgressEvidence = {
  stage: string
  result: 'passed' | 'failed' | 'unverified'
  at: string
  detail: string
  combination: string
  repairs?: { project: string; files: string[] }[]
  receipt?: string
}
export type ProgressRun = {
  batch?: string
  issued?: string
  token?: string
  config?: ProgressConfig
  id: string
  clause: string
  task: string
  phase: ProgressPhase
  reason: string
  round: number
  updated: string
  projects: string[]
  jobs: ProgressJob[]
  evidence: ProgressEvidence[]
}
export type Preparation = {
  verificationOnly?: string[]
  revision: string
  clauses: string[]
  updated: string
}
export type Inspection = {
  clause: string
  action: 'create' | 'resume' | 'done' | 'blocked'
  task?: string
  reason?: string
  run?: string
  observations: number
}
export type ProgressView = {
  /** Freshness of the saved verification-only setup. Never grants permission. */
  verificationKey?: string
  otherPreparations?: { spec: string; version: string; count: number }[]
  preparation?: Preparation
  inspection?: Inspection[]
  recommended?: ProgressConfig
  authorizedClauses?: string[]
  accepted?: string[]
  runs: ProgressRun[]
  options: ProgressOption[]
  config?: ProgressConfig
  authorized: boolean
  notice?: string
}
export type ProgressRequest = {
  verificationKey?: string
  identity: string
  spec: string
  version: string
  revision?: string
  verificationOnly?: boolean
  tokens?: Record<string, string>
  action: 'prepare' | 'withdraw' | 'start' | 'pause' | 'resume' | 'stop' | 'configure'
  scope?: ProgressScope
  config?: ProgressConfig
  runs?: string[]
}
