import type { EffectiveGoalState, ProgressAction, ProgressSummary, ProgressHistory } from './workbench-progress'
import type { RemoteRound } from './workbench-issue-lifecycle'
export const stages = { unmarked: '未标记', research: '调研', analysis: '分析', spec: '规格', prototype: '原型', handoff: '交接', implementation: '实施', verification: '验证', delivery: '交付' } as const
export const statuses = { unmarked: '未标记', todo: '待处理', doing: '进行中', blocked: '阻塞', done: '已完成', canceled: '已取消' } as const
export type Stage = keyof typeof stages
export type Status = keyof typeof statuses
export type Health = 'available' | 'missing' | 'unreadable' | 'unsupported' | 'oversized'
export const healthLabels = { available: '可访问', missing: '缺失', unreadable: '不可读', unsupported: '不支持', oversized: '超过读取上限', external: '外部链接，未探测' }
export type ProjectDisposition = 'registered' | 'archived' | 'removed'
export interface ProjectRecord { id: string; name: string; rootPath: string; active: boolean; disposition?: ProjectDisposition; deletionPending?: boolean; createdAt: string; updatedAt: string }
export interface ResourceRef { kind: 'supplement' | 'prototype' | 'interaction' | 'other'; label: string; targetType: 'local' | 'web'; target: string; usage?: 'confirm' | 'reference' }
export interface SpecRecord { titleOrigin?: 'document' | 'custom' | 'unknown'; id: string; projectId: string; sourcePath: string; title: string; stage: Stage; status: Status; nextAction: string; blocker: string; notes: string; resources: ResourceRef[]; active: boolean; createdAt: string; updatedAt: string; lastVisitedAt: string | null }
export interface ProjectView { sourceDirectories: string[]; record: ProjectRecord; available: boolean; message: string | null }
export interface SourceProblem { message: string; resourcePath?: string }
export interface SpecView { sourceTitle?: string; progress?: ProgressSummary; content: ContentView; record: SpecRecord; sourceHealth: Health; sourceMessage: string | null; sourceProblem?: SourceProblem; sourceModifiedAt: string | null; resources: { record: ResourceRef; health: Health | 'external'; message: string | null }[] }
export interface ChangeEvent { id: string; projectId: string; specId: string | null; taskId: string | null; lifecycleStage: Stage | null; at: string; changes: Record<string, { before: unknown; after: unknown }> }
export interface Snapshot { progress: Record<string, ProgressSummary>; revision: number; readAt: string; projects: ProjectView[]; specs: SpecView[]; history: ChangeEvent[]; tasks: TaskView[]; stageRecords: StageRecord[]; savedViews: SavedView[] }
export interface Candidate { sourcePath: string; title: string; modifiedAt: string | null; alreadyRegistered: boolean }
export interface DiscoverResult { candidates: Candidate[]; warnings: string[]; complete: boolean }
export interface SourceDocument { specId: string; text: string; digest: string; readAt: string }
export type EditSpec = Pick<SpecRecord, 'sourcePath' | 'title' | 'stage' | 'status' | 'nextAction' | 'blocker' | 'notes' | 'resources' | 'active'>
type ProjectLifecycleAction =
  | { kind: 'setProjectDisposition'; projectId: string; disposition: ProjectDisposition }
  | { kind: 'deleteProject'; projectId: string }
export type Action = ProgressAction | RespondQuestionAction | ProjectLifecycleAction | { kind: 'confirmContent'; specId: string; scope: string; artifactDigest: string } | { kind: 'exportSpecLedger'; specId: string } | { kind: 'retryLedgerFlush'; specId: string } | { kind: 'addProject'; rootPath: string; name?: string } | { kind: 'updateProject'; projectId: string; name: string; rootPath: string; active: boolean } | { kind: 'addSpec'; projectId: string; sourcePath: string } | ({ kind: 'editSpec'; specId: string; followDocumentTitle?: true } & EditSpec) | { kind: 'visitSpec'; specId: string } | {kind:'addTasks'; specId:string; drafts:TaskDraft[]} | {kind:'editTask';taskId:string;edit:TaskEdit} | ({kind:'setStageRecord'} & Omit<StageRecord,'updatedAt'>) | {kind:'setWorkStatus';entity:WorkEntity;id:string;status:Status;blocker:string} | {kind:'setWorkStage';entity:WorkEntity;id:string;stage:Stage} | {kind:'saveView';viewId:string|null;name:string;query:WorkQuery;layout:Layout;groupBy:GroupBy} | {kind:'removeView';viewId:string}
export interface MutationRequest {
  expectedRevision: number
  action: Action
  expectedTarget?: string
  requestId?: string
}
export interface MutationResult { revision: number; deletionPending?: boolean; projectId: string | null; specId: string | null; taskIds: string[]; viewId: string | null; responseId?: string | null; goalVersion?: string | null; confirmation?: ConfirmationRecord; remoteIssue?: { summary: RemoteRound | null; problem: string | null }; flushedCount?: number; remainingCount?: number; errors?: { id: string; message: string }[]; exportedCount?: number }

export type WorkEntity = 'spec' | 'task'
export type Layout = 'list' | 'board'
export type GroupBy = 'status' | 'stage'
export type StageProgress = 'unmarked' | 'doing' | 'blocked' | 'done' | 'skipped'
export const stageProgressLabels: Record<StageProgress,string> = {unmarked:'未记录',doing:'进行中',blocked:'受阻',done:'已完成',skipped:'已跳过'}
export const lifecycleStages = (Object.keys(stages) as Stage[]).filter(s => s !== 'unmarked')
export interface TaskRecord {id:string;specId:string;title:string;stage:Stage;status:Status;blocker:string;notes:string;resources:ResourceRef[];active:boolean;createdAt:string;updatedAt:string}
export type TaskEdit = Pick<TaskRecord,'title'|'stage'|'status'|'blocker'|'notes'|'resources'|'active'>
export interface TaskDraft {title:string;stage:Stage;resources:ResourceRef[]}
export interface TaskView {record:TaskRecord;resources:SpecView['resources']}
export interface StageRecord {specId:string;stage:Stage;progress:StageProgress;note:string;resources:ResourceRef[];updatedAt:string}
export interface WorkQuery {
  entity: WorkEntity
  progressBasis: 'effective' | 'personal'
  attention: string[]
  q: string
  projectIds: string[]
  specIds: string[]
  stages: Stage[]
  statuses: Status[]
  activity: 'active' | 'inactive' | 'all'
  includeClosed: boolean
  sourceProblemsOnly: boolean
  contentStatuses: ContentStatus[]
  reminderKinds: string[]
  needsReconfirmation: boolean
  sort: 'updatedDesc' | 'titleAsc'
}
export interface SavedView {id:string;name:string;query:WorkQuery;layout:Layout;groupBy:GroupBy;createdAt:string;updatedAt:string}
export interface WorkItem {sourceTitle?:string;sourceModifiedAt?:string|null;hasUnadoptedChanges?:boolean;progress?:ProgressSummary;goalState?:EffectiveGoalState;verificationReason?:string;entity:WorkEntity;id:string;projectId:string;projectName:string;projectRoot?:string;specId:string;specTitle:string;sourcePath:string;title:string;stage:Stage;status:Status;nextAction:string;blocker:string;notes:string;active:boolean;updatedAt:string;hasSourceProblem:boolean;sourceProblem?:SourceProblem;contentStatus:ContentStatus|null;reminderCounts:Record<string,number>;needsReconfirmation:boolean;materialReview?:boolean;ledgerIssue?:boolean}
export interface QueryResult {revision:number;readAt:string;total:number;items:WorkItem[]}
export type TaskCounts = Record<Status | 'total',number>
export interface LifecycleView {progressHistory?:ProgressHistory;progress?:ProgressSummary;revision:number;spec:SpecView;stages:{stage:Stage;record:StageRecord|null;taskCounts:TaskCounts}[];tasks:TaskView[];events:ChangeEvent[]}
export function defaultWorkQuery():WorkQuery {return {entity:'spec',progressBasis:'effective',attention:[],q:'',projectIds:[],specIds:[],stages:[],statuses:[],activity:'active',includeClosed:false,sourceProblemsOnly:false,contentStatuses:[],reminderKinds:[],needsReconfirmation:false,sort:'updatedDesc'}}

export const contentStatuses = { unmarked: '未标记', draft: '草稿', ready: '可确认', confirmed: '已确认' } as const
export type ContentStatus = keyof typeof contentStatuses
export interface ContentQuestion { id: string; title: string; kind: 'research' | 'decision'; impact: string; recommendation: string; blocking: boolean; affectedScope: string; status: 'open' | 'resolved' | 'deferred'; resolution: string; appliedDecisionId: string | null }
export interface QuestionResponse { id: string; specId: string; questionId: string; kind: 'answer' | 'defer'; answer: string; reason: string; impact: string; excludedScope: string; reviewAt: string; reviewUtcOffsetMinutes?: number | null; reviewWhen: string; questionDigest: string; createdAt: string; actor?: string; _source?: 'local' | 'ledger' | 'both' }
export interface QuestionHistoryEntry { response: QuestionResponse; reason: string; sourceResolution?: string }
export interface QuestionView { question: ContentQuestion; digest: string; state: 'open' | 'pendingWriteback' | 'resolved' | 'deferred' | 'overdue' | 'needsReview' | 'responseUnverified'; response: QuestionResponse | null; conflict?: boolean; tampered?: boolean; pendingLedgerFlush?: boolean; conflictEntries?: QuestionResponse[]; history?: QuestionHistoryEntry[] }
export interface AgentQuestion extends QuestionView { usage: string }
export interface AgentRequest { specId: string; text: string; readAt: string; projectRoot?: string; sourcePath?: string; sourceDigest?: string; dataDir?: string; databaseId?: string; isDefaultDataDir?: boolean; progress?: ProgressSummary; goalState?: EffectiveGoalState; questions?: AgentQuestion[]; history?: QuestionHistoryEntry[] }
export interface ConfirmationRecord { id: string; specId: string; scope: string; artifactDigest: string; createdAt: string; actor?: string; _source?: 'local' | 'ledger' | 'both' }
export interface MaterialChange {
  target: string
  kind: 'changed' | 'sharedUpdated' | 'dependencyReview' | 'unavailable' | 'historyUnavailable'
  reason: string
  confirmedDigest: string | null
  observedDigest: string | null
}
export interface LedgerAnomaly {
  file: string
  kind: 'invalidJson' | 'invalidSchema' | 'unsafePath' | 'tamperedId' | 'oversized' | 'nonUtf8'
  message: string
  specPath?: string
  eventId?: string
}
export interface SpecLedgerSummary {
  evidence?: { id: string; state: string; reason: string | null }[]
  pendingFlushCount: number
  pendingEvents?: { id: string; failedAt: string; errorMessage: string }[]
  anomalies: LedgerAnomaly[]
  renameAmbiguous: boolean
  renameAmbiguityReason: string | null
  renameCandidates: string[]
  frozenLegacyConfirmed: boolean
  canExportLocal: boolean
  exportBlockedReason: string | null
}
export interface ContentView { adoptedScope?:{scope:string;digest:string;changed:string[];unavailable:string[]}; hasUnadoptedChanges?: boolean; status: ContentStatus; scope: string; artifactDigest: string | null; metadataError: string | null; questions: QuestionView[]; confirmations: ConfirmationRecord[]; canConfirm: boolean; blockers: string[]; needsReconfirmation: boolean; confirmedVersion?: ConfirmationRecord; observedArtifactDigest?: string; materialReviewDigest?: string; materialChanges?: MaterialChange[]; ledger?: SpecLedgerSummary }
export interface RespondQuestionAction { kind: 'respondQuestion'; specId: string; questionId: string; questionDigest: string; responseKind: 'answer' | 'defer'; answer: string; reason: string; impact: string; excludedScope: string; reviewAt: string; reviewUtcOffsetMinutes: number; reviewWhen: string }
export interface ProjectDocument extends SourceDocument { sourcePath: string }
