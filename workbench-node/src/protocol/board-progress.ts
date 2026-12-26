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
  readOnly?: boolean
  project: string
  name: string
  verifiers: { id: string; name: string; reportsAcceptance: boolean }[]
  channels: {
    id: string
    name: string
    coordinator: string
    members: { id: string; name: string; writable: boolean }[]
  }[]
}
export type ProgressScope = { kind: 'all' | 'requirement' | 'selected'; requirement?: string; clauses?: string[] }
export type ProgressPhase =
  | 'queued'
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
  receipt?: string
}
export type ProgressRun = {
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
export type ProgressView = {
  runs: ProgressRun[]
  options: ProgressOption[]
  config?: ProgressConfig
  authorized: boolean
  notice?: string
}
export type ProgressRequest = {
  identity: string
  spec: string
  version: string
  action: 'start' | 'pause' | 'resume' | 'stop' | 'configure'
  scope?: ProgressScope
  config?: ProgressConfig
  runs?: string[]
}
