import { apiRequest } from './workbench'
import type { IssuePlatform } from './workbench-issues'
import type { SourceDocument, Stage } from './workbench-model'
import { progressLabels, validityLabels, type DeliveryTarget, type Evidence, type ExecutionStep, type Progress, type Validity } from './workbench-progress'

export type RoundState = 'todo' | 'doing' | 'awaitingAcceptance' | 'done' | 'canceled'
export const roundLabels: Record<RoundState, string> = {
  todo: '待办', doing: '进行中', awaitingAcceptance: '待验收', done: '已完成', canceled: '已取消',
}
export const platformNames: Record<IssuePlatform, string> = { github: 'GitHub', gitlab: 'GitLab' }

interface IssueKey {
  platform: IssuePlatform
  origin: string
  repositoryId: number
  issueId: number
  number: number
}
interface Observation { open: boolean; closeReason: string | null }
export interface RemoteRound {
  issue: IssueKey
  round: string
  url: string
  state: RoundState | null
  readAt: string | null
  version: string | null
  pending: boolean
}
export interface RoundScope {
  source: { repository: string; path: string; digest: string; commit?: string | null }
  round: string
  adopted: string
  target: DeliveryTarget['kind']
  targetReference: string | null
  acceptance: string[]
  labels?: Partial<Record<Stage, string>>
  requirementVersion?: string
  plan?: { scope: string; targetLabel: string; steps: ExecutionStep[] }
}
export interface RoundStage {
  stage: Stage
  applicable: boolean
  progress: Progress
  validity: Validity
  verified?: boolean
  verifiedAt?: string
}
export interface RoundStep {
  id: string
  progress: Progress
  validity: Validity
  blocker?: string
  nextAction?: string
  evidence?: { kind: Evidence['kind']; fingerprint: string; outcome?: Evidence['outcome']; reference?: string | null }[]
}
export function roundStepLabel(step?: RoundStep) {
  if (!step || step.progress === 'todo') return '待开始'
  if (step.validity === 'needsReview' || step.validity === 'needsSync') return validityLabels[step.validity]
  if (step.progress === 'done') return step.validity === 'current' ? '已核实' : '待核实'
  return progressLabels[step.progress]
}
export interface RoundOutcome {
  state: RoundState
  primaryStage: Stage
  completion: { completed: number; total: number }
  stages: RoundStage[]
  steps?: RoundStep[]
  rejected: Stage[]
  verifiedAt: string | null
}
export function roundStageLabel(stage: RoundStage, rejected: Stage[]) {
  if (rejected.includes(stage.stage)) return '已退回'
  if (!stage.applicable) return '不适用'
  if (stage.validity !== 'current') return validityLabels[stage.validity]
  if (stage.verified === true) return '已核实'
  if (stage.verified === false && ['done', 'skipped'].includes(stage.progress)) return '待确认'
  return progressLabels[stage.progress]
}
type Decision = 'bind' | 'verify' | 'accept' | 'reject' | 'cancel' | 'restore' | 'correct' | 'continue' | 'target' | 'plan'
interface RoundEvent {
  id: number
  recordedAt: string
  proposal: { author: number; decision: Decision; reason: string | null; outcome: RoundOutcome }
}
export const decisionLabels: Record<Decision, string> = {
  bind: '绑定远程工单', verify: '按证据核实进展', accept: '人工确认', reject: '人工退回',
  target: '明确本轮完成终点', plan: '调整执行步骤',
  cancel: '取消本轮', restore: '恢复已核对状态', correct: '纠正原轮验收结果', continue: '开启新一轮',
}
export interface IssueRoundView {
  bound: boolean
  adoptedLocally: boolean
  summary: RemoteRound | null
  title: string | null
  observed: Observation | null
  managedLabels: string[]
  version: string | null
  issueVersion: string | null
  canWrite: boolean
  scope: RoundScope | null
  outcome: RoundOutcome | null
  problem: string | null
  history: RoundEvent[]
  rounds: RemoteRound[]
  canRetry: boolean
  externalChange: boolean
  requirementChanged: boolean
}
export interface BindingPreview {
  issue: { key: IssueKey; url: string; title: string; state: Observation }
  scope: RoundScope
  outcome: RoundOutcome
  token: string
  canWrite: boolean
  alreadyBound: boolean
}
export interface CreatePreview {
  repository: { platform: IssuePlatform; slug: string; url: string }
  title: string
  scope: RoundScope
  outcome: RoundOutcome
  token: string
  canWrite: boolean
}
export interface IssueRoundMatch {
  scope: RoundScope | null
  summary: RemoteRound | null
  outcome: RoundOutcome | null
  specId: string | null
  adoptedAvailable: boolean
  projectId: string | null
  problem: string | null
}

type Mutation =
  | { kind: 'bind'; sourceId: string; number: number; token: string; requestId: string; issueAsRequirement: boolean }
  | { kind: 'openNext'; sourceId: string; number: number; token: string; requestId: string }
  | { kind: 'create'; sourceId: string; title: string; token: string; requestId: string }
  | { kind: 'verify'; version: string; requestId: string; round?: string }
  | { kind: 'cancel'; version: string; requestId: string; reason: string; round?: string }
  | { kind: 'restore'; version: string; issueVersion: string; requestId: string; reason: string; round?: string }
  | { kind: 'retry'; requestId: string; round?: string }
  | { kind: 'resumePending'; round?: string }
  | { kind: 'setTarget'; version: string; requestId: string; target: DeliveryTarget; round?: string }

const route = (spec: string) => `/api/specs/${encodeURIComponent(spec)}/lifecycle-issue`
export const readIssueRound = (spec: string, round: string | undefined, signal: AbortSignal) =>
  apiRequest<IssueRoundView>(`${route(spec)}${round ? `?round=${encodeURIComponent(round)}` : ''}`, { signal })
export const previewIssueBinding = (spec: string, sourceId: string, number: number, next: boolean, issueAsRequirement: boolean, signal: AbortSignal) =>
  apiRequest<BindingPreview>(route(spec), {
    body: next ? { kind: 'previewNext', sourceId, number } : { kind: 'preview', sourceId, number, issueAsRequirement }, signal,
  })
export const previewIssueCreate = (spec: string, sourceId: string, title: string, signal: AbortSignal) =>
  apiRequest<CreatePreview>(route(spec), { body: { kind: 'previewCreate', sourceId, title }, signal })
export const changeIssueRound = (spec: string, body: Mutation) =>
  apiRequest<IssueRoundView>(route(spec), { body })
export const lookupIssueRound = (sourceId: string, number: number, signal: AbortSignal) =>
  apiRequest<IssueRoundMatch>('/api/issues/lifecycle', { body: { sourceId, number }, signal })

export function readAdoptedSpec(spec: string, digest: string, round: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams({ digest })
  if (round) query.set('round', round)
  return apiRequest<SourceDocument>(`/api/specs/${encodeURIComponent(spec)}/lifecycle-adopted?${query}`, { signal })
}
