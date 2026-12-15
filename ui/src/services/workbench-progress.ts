import type { Stage, StageRecord, Status } from './workbench-model'
import type { RemoteRound } from './workbench-issue-lifecycle'

export type Progress =
  | 'unmarked'
  | 'todo'
  | 'doing'
  | 'blocked'
  | 'done'
  | 'skipped'
export type Validity = 'current' | 'unverified' | 'needsSync' | 'needsReview'
export type EffectiveGoalState = 'present' | 'unverified' | 'missing' | 'active' | 'completed' | 'canceled'
export type ParticipantRole = 'spec' | 'backend' | 'frontend' | 'integration'
export type ProgressSource =
  | 'unmarked'
  | 'evidence'
  | 'content'
  | 'manual'
  | 'goal'
  | 'historical'
export const progressLabels: Record<Progress, string> = {
  unmarked: '未记录',
  todo: '待开始',
  doing: '进行中',
  blocked: '受阻',
  done: '已完成',
  skipped: '已跳过'
}
export const validityLabels: Record<Validity, string> = {
  current: '有效',
  unverified: '待核实',
  needsSync: '待核实',
  needsReview: '需复核'
}
export const roleLabels: Record<ParticipantRole, string> = {
  spec: 'Spec',
  backend: 'Backend',
  frontend: 'Frontend',
  integration: '联调'
}
export const sourceLabels: Record<ProgressSource, string> = {
  unmarked: '尚无依据',
  evidence: '进展报告',
  content: '内容确认',
  manual: '人工更正',
  goal: '交付目标',
  historical: '历史凭证'
}
export const attentionLabels: Record<string, string> = {
  awaitingConfirmation: '待自动核实',
  confirmationRequired: '待核实',
  goalMissing: '未设置本轮目标',
  manualOverride: '人工更正',
  blocked: '受阻',
  unverified: '未核实',
  needsReview: '需复核',
  conflict: '有冲突'
}
export interface DeliveryTarget {
  kind: 'pending' | 'handoff' | 'local' | 'merged' | 'environment'
  label: string
  reference?: string | null
}
export const targetKinds: Record<DeliveryTarget['kind'], string> = {
  pending: '完成终点待明确',
  handoff: '规格交接',
  local: '本地实现',
  merged: '目标分支合并',
  environment: '指定环境验收',
}
export function targetLabel(target: DeliveryTarget) {
  return [...new Set([targetKinds[target.kind], target.label, target.reference].filter(Boolean))].join(' · ')
}
export interface StageScope {
  stage: Stage
  applicable: boolean
  reason: string
}
export interface Participant {
  projectId: string
  role: ParticipantRole
  label: string
}
export interface ExecutionStep {
  id: string
  stage: Stage
  title: string
  projectId?: string | null
  dependsOn?: string[]
  acceptanceRefs?: string[]
}
export interface LifecycleGoalInput {
  specId: string
  scope: string
  target: DeliveryTarget
  stages: StageScope[]
  participants: Participant[]
  acceptanceRefs: string[]
  acceptanceSignoffs?: string[]
  acceptanceExclusions?: { reference: string; reason: string; source: string }[]
  steps?: ExecutionStep[]
  specDigest: string
}
export interface GoalRecord extends LifecycleGoalInput {
  schemaVersion: number
  goalVersion: string
  createdAt: string
}
export interface ProjectVersion {
  projectId: string
  commit?: string | null
  workingTreeDigest?: string | null
}
export interface Evidence {
  kind:
    | 'document'
    | 'artifact'
    | 'command'
    | 'test'
    | 'merge'
    | 'environment'
    | 'acceptance'
    | 'handoff'
    | 'other'
  label: string
  reference: string
  outcome?: 'passed' | 'failed' | 'observed' | null
  acceptanceRefs?: string[]
  replay?: string
  resolvesFailures?: { reportId: string; disposition: "repaired" | "inapplicable"; reason: string }[]
}
export interface ProgressReportInput {
  id: string
  specId: string
  goalVersion: string
  specDigest: string
  targetedReview?: TargetedReview
  stage: Stage
  projectId?: string | null
  role: ParticipantRole
  progress: Progress
  validity: Validity
  summary: string
  blocker: string
  nextAction: string
  scopeRefs: string[]
  versions: ProjectVersion[]
  evidence: Evidence[]
  inputPaths?: { projectId: string; paths: string[]; observedDigest?: string }[]
}
export interface ReportRecord extends ProgressReportInput {
  schemaVersion: number
  recordedAt: string
}
export interface ProgressHistory {
  goals: GoalRecord[]
  roundIds?: Record<string, string>
  historicalReviews?: HistoricalReview[]
  reports: ReportRecord[]
  overrides: OverrideRecord[]
  decisions: DecisionRecord[]
  cancellations?: GoalCancellation[]
  reopens?: { specId: string; goalVersion: string; previousGoalVersion: string; recordedAt: string }[]
  lateReports?: { specId: string; goalVersion: string; reportId: string; inputLimitations: string[] }[]
}
export interface HistoricalReview {
  goalVersion: string
  decisionId: string
  reportId: string
  acceptanceRef: string
  confirmedAt: string
  observedAt: string
  corrected: boolean
}
export interface GoalCancellation {
  specId: string
  goalVersion: string
  reason: string
  recordedAt: string
  source?: string
}
export interface ConfirmationInput {
  specId: string
  goalVersion: string
  stage: Stage
  scope: string
  evidenceDigest: string
  source: string
  decision: 'confirm' | 'reject'
  acceptanceRefs?: string[]
  expectedRemoteVersion?: string
  sharedReason?: string
}
export interface DecisionRecord extends ConfirmationInput {
  origin?: 'automatic' | 'manual'
  stageEvidenceDigest?: string | null
  schemaVersion: number
  id: string
  recordedAt: string
}
export interface OverrideInput {
  specId: string
  goalVersion: string
  stage: Stage
  progress: Progress
  reason: string
  projectId?: string | null
}
export interface ClearOverrideInput {
  specId: string
  goalVersion: string
  stage: Stage
  projectId?: string | null
}
export interface OverrideRecord extends OverrideInput {
  schemaVersion: number
  id: string
  recordedAt: string
  clearedAt: string | null
}
export interface ParticipantProgress {
  projectId: string
  role: ParticipantRole
  label: string
  progress: Progress
  validity: Validity
  source: ProgressSource
  summary: string
  blocker: string
  nextAction: string
  evidence: Evidence[]
  reportId: string | null
  lastVerifiedAt: string | null
  hasOverride: boolean
  conflicts: string[]
  versions: ProjectVersion[]
  currentVersion: ProjectVersion | null
  overrideRecord: OverrideRecord | null
}
export interface StageSummary {
  stage: Stage
  applicable: boolean
  scopeReason: string
  progress: Progress
  validity: Validity
  source: ProgressSource
  summary: string
  blocker: string
  nextAction: string
  evidence: Evidence[]
  participants: ParticipantProgress[]
  confirmationRequired: boolean
  confirmation: DecisionRecord | null
  lastVerifiedAt: string | null
  hasOverride: boolean
  conflicts: string[]
  legacy: StageRecord | null
  versions: ProjectVersion[]
  overrideRecord: OverrideRecord | null
}
export interface ProgressSummary {
  sourceKind?: 'team' | 'archive'
  toSign?: string[]
  pending?: number
  teamFreshness?: 'online' | 'cached'
  teamReadAt?: string
  remoteIssue?: RemoteRound | null
  roundId?: string | null
  autoConfirmableStages?: Stage[]
  currentVersions?: ProjectVersion[]
  lastDelivery?: DecisionRecord
  materialReview?: boolean
  completion?: { completed: number; total: number }
  acceptance?: AcceptanceCoverage | null
  targetedReviews?: ReviewSummary[]
  cancellation?: GoalCancellation
  goal: GoalRecord | null
  goalVersion: string | null
  stages: StageSummary[]
  participants: Participant[]
  activeStages: Stage[]
  primaryStage: Stage
  status: Status
  validity: Validity
  attention: string[]
  summary: string
  blocker: string
  nextAction: string
  lastVerifiedAt: string | null
  evidenceDigest: string
  hasOverride: boolean
  conflicts: string[]
}
export interface TargetedReview {
  id: string
  entries: string[]
  state: 'pending' | 'clear' | 'needsAttribution' | 'regression' | 'unrelated'
  observation?: string | null
  correctsReportId?: string
}
export interface ReviewSummary extends TargetedReview {
  reportId: string
  observedAt: string
}
export interface AcceptanceCoverage {
  passed: number
  total: number | null
  adoptedSourceCurrent?: boolean
  pendingAdoption?: string[]
  items?: {
    reference: string
    status: 'missing' | 'pendingSignoff' | 'passed' | 'failed' | 'rejected' | 'pendingReview'
    reportId: string | null
    observedAt: string | null
    signedBy?: string
    rejection?: {
      decisionId: string
      goalVersion: string
      recordedAt: string
      source: string
      reason?: string
    }
  }[]
}
export type LifecycleGoalChange =
  | { kind: 'cancelLifecycleGoal'; input: { specId: string; goalVersion: string; reason: string } }
  | { kind: 'reopenLifecycleGoal'; input: { specId: string; goalVersion: string; goal: LifecycleGoalInput } }

export type ProgressAction = LifecycleGoalChange
  | { kind: 'beginLifecycleGoal'; input: { specId: string; specDigest: string; stage: Stage; localAcceptance?: boolean } }
  | { kind: 'setLifecycleGoal'; input: LifecycleGoalInput; baseGoalVersion?: string }
  | { kind: 'reportProgress'; input: ProgressReportInput }
  | { kind: 'confirmProgress'; input: ConfirmationInput }
  | { kind: 'setProgressOverride'; input: OverrideInput }
  | { kind: 'clearProgressOverride'; input: ClearOverrideInput }
  | { kind: 'reconcileProgress'; specId: string }

export function decisionLabel(record: DecisionRecord) {
  if (record.decision === 'reject') return '用户已退回'
  return record.origin === 'automatic' ? '已自动核实' : '用户已确认'
}

export function stageState(stage: StageSummary, autoConfirmableStages?: Stage[]) {
  if (
    stage.applicable === false &&
    !(stage.stage === 'delivery' && stage.confirmationRequired)
  )
    return '不适用'
  if (stage.confirmation?.decision === 'reject') return '已退回'
  if (stage.stage === 'delivery' && stage.confirmation?.decision === 'confirm' && stage.source === 'historical') {
    return stage.confirmation.origin === 'automatic' ? '该版本已自动核实' : '该版本已验收'
  }
  if (stage.validity && stage.validity !== 'current') return validityLabels[stage.validity]
  if (stage.progress === 'done' || stage.progress === 'skipped') {
    if (stage.confirmationRequired && !stage.confirmation) {
      return autoConfirmableStages?.includes(stage.stage) ? '待自动核实' : '待确认'
    }
    if (stage.confirmation?.origin === 'automatic') return '已自动核实'
  }
  return progressLabels[stage.progress]
}
