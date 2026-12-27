// Local delivery projection. File contents, grants, raw logs and channel drafts stay on the original device.
export type ProgressHome = {
  id: string
  revision: string
  bound: string[]
  rows: { entry: string; choices: { key: string; project?: string; name: string; branch?: string }[] }[]
}
export type ProgressChanges = {
  project: string
  head: string
  files: {
    path: string
    digest: string
    diff: string
    reason: string
    recommended: boolean
    source: 'staged' | 'working'
  }[]
  notice?: string
}
export type ProgressConfig = {
  /** Resolution is server-owned. These fields are never accepted as a client configuration. */
  automatic?: boolean
  verificationOnly?: boolean
  inputs?: { project: string; head?: string; clauses?: string[]; files?: { path: string; digest: string }[] }[]
  targets: { project: string; channel: string; member: string; verifier: string; files: string[] }[]
  reviewer: string
  reviewChannel: string
  jointVerifier: string
  jointProject: string
}
export type ProgressOption = {
  checkout?: string
  reason?: string
  suggested?: { channel: string; member: string; verifier: string; saved?: boolean }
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
    development?: boolean
    members: { id: string; name: string; writable: boolean; tester?: boolean }[]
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
  channel?: string
  project: string
  bot: string
  job: string
  conversation: string
  stage: string
  status: string
}
export type ProgressTrial = {
  key:string
  project:string
  runner:string
  scope:'project'|'home'
  environment:string
  plan?:string
  repeatedErrors?:{code:string; count:number}[]
  total:number
  partial:number
  service?:number
  failed:number
  skipped?:number
  reused:boolean
}
export type ProgressEvidence = {
  trial?:ProgressTrial
  missing?:number[]
  missingText?:string[]
  check?:{index:number; expected:string; assertion:string; line:number; source:string; project:string; caseKey?:string}
  stage: string
  result: 'passed' | 'failed' | 'unverified'
  at: string
  detail: string
  combination: string
  versions?: { project: string; head: string; snapshot: string }[]
  repairs?: { project: string; files: string[] }[]
  receipt?: string
}
export type ProgressRun = {
  /** A server classification. Never use assistant prose to decide what to dispatch. */
  blocker?: 'changed' | 'evidence' | 'receipt' | 'interrupted' | 'access'
  /** Pausing stops dispatch immediately. The last worker may still be draining. */
  exiting?: boolean
  exitUnknown?: boolean
  pauseToken?: string
  /** Explicit, current-Home verification for a pre-upgrade, read-only assignment. */
  currentTarget?: string
  /** Read-only projection. A previous Home observation is still missing proof, and the inputs have changed. */
  gapUpdate?: { group: string; projects: string[]; model?: string }
  taskRevision?: number
  /** An explicit comparison, limited to an unchanged original inspection scope. */
  renewal?: { group: string; previous: string; current: string; token?: string }
  precheckHold?: boolean
  priorReason?: string
  followUp?: { at: string; reason: string; source?: string }
  gap?: 'service'|'assertion'|'environment'
  events?: { at:string; action:'start'|'resume'|'pause'|'stop'; batch:string }[]
  needsDecision?: boolean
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
  channel?: string
  clause: string
  action: 'create' | 'resume' | 'done' | 'blocked'
  task?: string
  reason?: string
  run?: string
  observations: number
}
export type ProgressView = {
  members?: {project:string;entry:string;role:string;readOnly:boolean}[]
  home?: ProgressHome
  product?: { id: string; name: string; revision: string; saved: boolean }
  /** Freshness of the saved verification-only setup. Never grants permission. */
  verificationKey?: string
  otherPreparations?: { spec: string; version: string; count: number }[]
  preparation?: Preparation
  inspection?: Inspection[]
  recommended?: ProgressConfig
  authorizedClauses?: string[]
  accepted?: string[]
  skipped?: string[]
  runs: ProgressRun[]
  options: ProgressOption[]
  config?: ProgressConfig
  authorized: boolean
  notice?: string
}
export type ProgressRequest = {
  associations?: { revision: string; choices: string[] }
  saveProduct?: boolean
  productRevision?: string
  verificationKey?: string
  identity: string
  spec: string
  version: string
  revision?: string
  verificationOnly?: boolean
  tokens?: Record<string, string>
  currentTargets?: Record<string,string>
  channel?: string
  action: 'auto' | 'associate' | 'prepare' | 'withdraw' | 'start' | 'pause' | 'resume' | 'stop' | 'configure'
  scope?: ProgressScope
  config?: ProgressConfig
  runs?: string[]
}
