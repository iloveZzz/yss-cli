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
  /** Recorded on a live review only. Absent on old or unverifiable jobs. */
  dispatch?: 'checked' | 'mismatch' | 'noModel'
  /** A preflight rejection is not a model start. One mark per original request. */
  intercepted?: boolean
  /** Local rule check in a live authorized job, before dispatching a model. */
  structured?: boolean
  /** Reference to a completed review, never an extra dispatch. */
  sharedFrom?: string
  channel?: string
  project: string
  bot: string
  job: string
  conversation: string
  stage: string
  status: string
}
export type TrialReadback = {
  before:Record<string,Record<string,number|boolean>>
  after:Record<string,Record<string,number|boolean>>
  screenshots:{name:string;digest:string}[]
}
/** One test-runner launch, including launches interrupted before a receipt. */
export type TestStart = {
  key:string
  at:string
  runner:string
  project:string
  reason:'counterexample'|'followUp'|'browser'|'request'|'prepare'
  /** Positions in a discovered plan. Used for lookup only, never passed to a runner. */
  selection?: { group: string; positions: string[] }
  receipt?:string
}
export type ProgressTrial = {
  via?: 'started'|'batch'|'project'|'waiting'|'shared'|'suite'|'unavailable'
  key:string
  project:string
  runner:string
  scope:'project'|'home'
  environment:string
  plan?:string
  repeatedErrors?:{code:string; count:number}[]
  /** Single occurrences may form a group across different plans on the same input. */
  singleErrors?:string[]
  total:number
  partial:number
  service?:number
  failed:number
  skipped?:number
  reused:boolean
}
export type ProgressEvidence = {
  /** This role must report their own experience. A human-only AC has no test receipt. */
  experience?: string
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
  renewal?: { group: string; previous: string; current: string; token?: string; branch?: string; currentHome?: true }
  /** A verified historical receipt. Never counted as a current pass. */
  priorPass?: boolean
  /** Recommendation only. An input change alone does not suggest a batch rerun. */
  testUpdate?: 'candidate' | 'unknown'
  testGroup?: string
  /** A local observation was recorded this round. It is not a sign-off. */
  experienceRecorded?: boolean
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
  testStarts?:TestStart[]
  evidence: ProgressEvidence[]
}
export type Preparation = {
  verificationOnly?: string[]
  /** Kept for later, never authority to dispatch. Includes the source of a partial selection. */
  awaitingReceiver?: { clause: string; requirement?: string }[]
  revision: string
  clauses: string[]
  updated: string
}
/** An owner-reviewed local observation. Never an execution grant or a sign-off. */
type ProofFile = { path: string; sha256: string }
export type ExperienceNote = { at: string; observation: string }
export type ProjectCheck = {
  localTrial?: TrialResult
  references?: { source: string; title: string }[]
  referenceChanged?: boolean
  commits?: { original: string; current: string }
  /** The original fact retains its own task and edition. A fresh decision is required. */
  reusedFrom?: { number: number; version: string; at: string }
  experience?: { role: string; notes?: ExperienceNote[] }
  clause: string
  record: string
  digest: string
  fact: string
  at: string
  previous: { fact: string; at: string }[]
  points?: { expected: string; observed: string }[]
  files?: ProofFile[]
  artifacts?: ProofFile[]
  verified?: {
    cases: number; readings: number; contract?: string
    runtime?: { operation: string; compared: boolean; endpoints: number; outputs: number; implementations?: number }
  }
  /** A deployment observation is distinct from a runtime or a checkout. */
  deployment?: {
    target: string
    services: { entry: string; head: string; revision: number; artifact: string; instances: number; original?: string }[]
  }
  /** Corrections are isolated from first reviews, even within the same manifest. */
  repairGroup?: string
  /** First review only. The server recomputes this together with the evidence. */
  selectableTogether?: true
  otherChanges?: string
  needsRetest?: boolean
  priorReview?: { at: string; decision: MeasurementDecision; changed: boolean }
  issue?: string
  reviewedAt?: string
}
export type ProjectReview = {
  revision: string
  combined?: string
  task: string
  number: number
  source: string
  project: string
  files: ProofFile[]
  operations: {
    id: string
    scope: string
    environment: string
    revisions: { entry: string; head: string }[]
    files?: ProofFile[]
    artifacts: ProofFile[]
    checks: ProjectCheck[]
  }[]
}
export const maxReviewSelection = 500
export type MeasurementDecision = 'use' | 'withdraw' | 'recheck'
export type ReviewChoice = { revision: string; clauses: string[] } & (
  { decision: MeasurementDecision } | { decision: 'feedback'; observation: string }
)
/** A read-only observation on a specific revision of an in-progress self task.
 * No review token, delivery authority, verdict or completion is implied. */
export type EvidencePreview = {
  revision: number
  state: 'affected' | 'reuse' | 'current' | 'verify'
  reason: string
  source?: {
    number: number; version: string; record: string; at: string; file: string
    original?: string; current?: string
  }
}
export type ManualMeasurement = {
  clause: string
  token: string
  environment: string
  observation: string
  original: string
  result: 'passed' | 'failed'
  confirmed: true
}
/** Read-only preview. Never an execution instruction or a previous verdict. */
export type VerificationScenario = {
  kind: 'local' | 'service' | 'experience' | 'uncovered'
  via?: 'label' | 'title' | 'outcome' | 'steps' | 'checklist' | 'table' | 'reused' | 'composed' | 'provider' | 'generated' | 'library'
  generated?: { target:'函数'|'页面'|'接口'; source?:'边界值'|'规格样例'|'计算规则'; assertions:number; saved?:boolean }
  count: number
  entries: number
  examples?: string[]
  note?: string
  role?: string
}

/** The server chooses the projects and entry points. An execution receipt is
 * never a business decision, including after the last technical check. */
export type TrialResult = {
  scenario?: VerificationScenario
  state: 'available' | 'ready' | 'service' | 'failed' | 'blocked' | 'reported'
  /** Only a previous, explicit grant for this still-open assignment can schedule another local run. */
  following?: boolean
  serviceStarted?: string
  localService?: {
    phase: 'queued' | 'preparing' | 'database' | 'server' | 'interaction' | 'cleanup' | 'retry' | 'paused' | 'unavailable'
    issue?: string
    retryAt?: string
  }
  token: string
  /** Stable across automatic service queue transitions, never accepted as a result token. */
  experienceToken?: string
  scope: '本地交互' | '真实服务'
  at?: string
  cases?: string[]
  detail?: string
  service?: ServiceReading
  previous?: string
  sources: { entry: string; head: string; files: number; changes: number }[]
}
export type ServiceReading = {
  at: string
  environment: string; observation: string; result: 'passed' | 'failed'
  samples: { action: string; status: number; readback: string }[]
}
export type TrialSelection = { clause: string; token: string }
export type TrialCommand =
  | { kind:'start'; requirement:string; checks:TrialSelection[] }
  | { kind: 'run'; checks: TrialSelection[]; follow?: boolean }
  | { kind: 'automatic'; checks: TrialSelection[] }
  | { kind: 'confirm' | 'pause' | 'follow'; checks: TrialSelection[] }
  | { kind: 'report'; check: TrialSelection; observation: string }
  | { kind: 'claim' | 'release'; check: TrialSelection; job: string }
  | { kind: 'verify'; check: TrialSelection }
  | { kind: 'retry'; check: TrialSelection }
  | { kind: 'service'; check: TrialSelection; job: string; reading: ServiceReading }
/** One diagnostic per task, project and set of changed or unreadable files.
 * It carries no receipt or execution authority. Each check retains its origin. */
export type ProjectRecheck = {
  task: string
  revision: number
  token: string
  source: string
  changed: string[]
  unavailable: string[]
  checks: {
    clause: string; record: string; source?: string; failure?: string; requirements?: string[]
    capture?: { token: string; project: string; scope: '本地交互' | '真实服务'; target?: string }
    trial?: TrialResult
  }[]
}
export type Inspection = {
  /** A fresh preview for starting new, private work. No executable inputs. */
  scenarioToken?:string
  scenario?: VerificationScenario
  trial?: TrialResult['state']
  preview?: EvidencePreview
  recheck?: 'changed' | 'unavailable' | 'failed'
  /** Only present while the original and the scoped receipt still match. */
  reviewedAt?: string
  experience?: { role: string; measuredAt: string; recorded: boolean }
  reviewAvailable?: boolean
  reviewIssue?: string
  /** A visible, still-open assignment on a comparable earlier edition. */
  priorOpen?: boolean
  channel?: string
  clause: string
  action: 'create' | 'resume' | 'done' | 'blocked'
  task?: string
  reason?: string
  run?: string
  observations: number
}
export type ProgressView = {
  /** Default new work only. An absent recommendation preserves the original all-AC selection. */
  defaultClauses?: string[]
  /** Null means no eligible automatic receiver. An absent preview is inconclusive. */
  receiver?: { channel: string; member: string } | null
  /** Retained by this submission, never included in accepted runs. */
  retained?: string[]
  members?: {project:string;entry:string;role:string;readOnly:boolean}[]
  home?: ProgressHome
  product?: { id: string; name: string; revision: string; saved: boolean }
  /** Freshness of the saved verification-only setup. Never grants permission. */
  verificationKey?: string
  otherPreparations?: { spec: string; version: string; count: number; retained?: number }[]
  preparation?: Preparation
  inspection?: Inspection[]
  rechecks?: ProjectRecheck[]
  reviews?: ProjectReview[]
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
  trial?: TrialCommand
  measurement?: ManualMeasurement
  /** An explicit, bounded recheck. Revalidate the projected work and receiver before dispatch. */
  recheck?: { tokens: Record<string, string>; channel: string; member: string }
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
  testGroup?: string
  channel?: string
  review?: ReviewChoice
  action: 'trial' | 'measure' | 'review' | 'auto' | 'associate' | 'prepare' | 'withdraw' | 'start' | 'pause' | 'resume' | 'stop' | 'configure'
  scope?: ProgressScope
  config?: ProgressConfig
  runs?: string[]
}
