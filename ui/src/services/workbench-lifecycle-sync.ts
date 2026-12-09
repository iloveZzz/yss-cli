import { apiRequest, type Evidence, type Stage } from './workbench'

export type SyncRecordKind = 'goal' | 'report' | 'manualDecision' | 'automaticDecision'
  | 'cancellation' | 'reopen' | 'lateReport' | 'round' | 'resolution'

export interface SyncRecord {
  id: string
  kind: SyncRecordKind
  device: string
  title: string | null
  goalVersion: string
  stage: Stage | null
  scope: string | null
  evidenceDigest: string | null
  source: string | null
  recordedAt: string | null
  blocker: string | null
  nextAction: string | null
  evidence: Evidence[] | null
  needsLocalEvidence: boolean
  resolvedFrom: string[] | null
  selected: string | null
  resultId: string | null
}
interface HeldRecord { id: string; kind: SyncRecordKind; reason: string }
export interface SyncConflict {
  token: string
  stage: Stage
  scope: string
  goalVersion: string
  local: SyncRecord
  remote: SyncRecord
  canResolve: boolean
  reason: string
}
interface SyncMapping {
  projectId: string
  name: string
  path: string
  repository: string
  subpath: string
}
export type SyncStatus = { readOnly?: true } & ({
  configured: false
  path: string
  project: string
  rootPath: string
  branch: string
  remote: string
} | {
  configured: true
  remote: string
  branch: string
  repository: string
  path: string
  sharedPath: string | null
  stableId: string | null
  head: string | null
  hasRead: boolean
  lastReadAt: string | null
  publication: { token: string; version: string; count: number; held: number } | null
  unknown: string | null
  pending: SyncRecord[]
  shared: SyncRecord[]
  held: HeldRecord[]
  conflicts: SyncConflict[]
  mapping: SyncMapping[]
  goalDiverged: boolean
  localGoal: string | null
  sharedGoal: string | null
})
export interface SyncPreview {
  token: string
  head: string | null
  stableId: string
  canPublish: boolean
  path: string
  repository: string
  branch: string
  records: SyncRecord[]
  held: HeldRecord[]
  count: number
  pathChanged: boolean
  selectedChanged: boolean
  selectedGoal: string | null
}
type Change = { kind: 'configure'; remote: string; branch: string }
  | { kind: 'pull' | 'adoptSharedGoal' }
  | { kind: 'publish'; token: string }
  | { kind: 'resolve'; token: string; selected: string; source: string }

const route = (id: string) => `/api/specs/${encodeURIComponent(id)}/lifecycle-sync`
export const readLifecycleSync = (id: string, signal?: AbortSignal, round?: string) =>
  apiRequest<SyncStatus>(round ? `${route(id)}?${new URLSearchParams({ round })}` : route(id), { signal })
export const previewLifecycleSync = (id: string, signal?: AbortSignal) =>
  apiRequest<SyncPreview>(route(id), { body: { kind: 'preview' }, signal })
export const changeLifecycleSync = (id: string, body: Change) =>
  apiRequest<SyncStatus>(route(id), { body })

export const syncRecordLabels: Record<SyncRecordKind, string> = {
  goal: '目标', report: '阶段报告', manualDecision: '人工决定', automaticDecision: '自动确认',
  cancellation: '取消目标', reopen: '重开目标', lateReport: '历史报告', round: '轮次', resolution: '决定处理结果',
}
