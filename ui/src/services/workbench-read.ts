import { apiRequest } from './workbench'
import type {
  ChangeEvent,
  ContentView,
  Health,
  MaterialChange,
  ProjectRecord,
  ProjectView,
  SavedView,
  Snapshot,
  SpecRecord,
  WorkItem,
  WorkQuery
} from './workbench-model'
import type { DeliveryTarget, ProgressSummary, StageSummary } from './workbench-progress'
import type { TeamTask } from './workbench-team'
import type { JobRecord } from './workbench-platform'

export type Verification = 'pending' | 'current' | 'stale' | 'failed'

export interface ProjectionState {
  readBasis?: 'recorded'
  changeSequence?: number
  projectionVersion?: string | null
  verification: Verification
  verificationError?: string | null
}

export interface WorkbenchCatalog {
  revision: number
  readAt: string
  projects: ProjectRecord[]
  specs: CatalogSpec[]
  savedViews: SavedView[]
}

export interface SpecDetailRead {
  snapshot: Snapshot
  specVersion: string
  observationId: number
}

export interface ProjectSummary {
  revision: number
  readAt: string
  project: ProjectView
}

export interface ProjectDirectoryStatus {
  rootPath: string
  available: boolean
  message: string | null
}

export type CatalogSpec = Pick<
  SpecRecord,
  'id' | 'projectId' | 'title' | 'sourcePath' | 'active' | 'stage' | 'status' | 'updatedAt' | 'lastVisitedAt'
>

export type CompactProgress = Pick<
  ProgressSummary,
  'sourceKind' | 'roundId' | 'toSign' | 'pending' | 'teamFreshness' | 'teamReadAt' | 'goalVersion' | 'primaryStage' | 'status' | 'validity' | 'attention' | 'summary' | 'blocker' |
  'nextAction' | 'lastVerifiedAt' | 'evidenceDigest' | 'hasOverride' | 'materialReview' | 'activeStages' | 'remoteIssue' |
  'acceptance' | 'completion' | 'targetedReviews'
> & {
  target?: DeliveryTarget | null
  diagnosisStage?: StageSummary['stage'] | null
  cancellation?: ProgressSummary['cancellation']
  lastDelivery?: Pick<NonNullable<ProgressSummary['lastDelivery']>, 'recordedAt'>
  stages: Pick<StageSummary, 'stage' | 'progress'>[]
}

export interface WorkReminder {
  kind: string
  question?: { id: string; title: string; blocking: boolean }
  round?: string
  item?: string
  pending?: number
  task?: TeamTask
}

export type CompactWorkItem = Omit<WorkItem, 'progress'> & {
  progress?: CompactProgress
  registrationToken?: string
  sourceHealth?: Health
  effectiveStatus?: WorkItem['status']
  adoptedScope?: ContentView['adoptedScope']
  reminders?: WorkReminder[]
}

export function withSavedContentConfirmation(item: CompactWorkItem): CompactWorkItem {
  if (item.entity !== 'spec' || item.contentStatus === 'confirmed') return item
  return {
    ...item,
    contentStatus: 'confirmed',
    adoptedScope: undefined,
    hasUnadoptedChanges: false,
    needsReconfirmation: false,
    reminders: item.reminders?.filter(reminder => reminder.kind !== 'ready'),
    reminderCounts: { ...item.reminderCounts, ready: 0 }
  }
}

export type WorkbenchJob = Pick<JobRecord, 'id' | 'title' | 'roots' | 'status' | 'updatedAt'>
export type WorkbenchJobs = Group<WorkbenchJob> & { version: string }

export interface ReminderItem {
  task?: TeamTask
  round?: string
  item?: string
  pending?: number
  specId: string
  title: string
  sourcePath: string
  projectName: string
  count: number
  needsReconfirmation?: boolean
  materialChange?: Pick<MaterialChange, 'target' | 'reason'> | null
  questions: { id: string; title: string; blocking: boolean }[]
}

interface Group<T> {
  total: number
  items: T[]
}

export interface WorkbenchOverview extends ProjectionState {
  revision: number
  readAt: string
  nextReviewAt?: string | null
  projectCount: number
  activeSpecCount: number
  groups: Record<'attention' | 'blocked' | 'doing' | 'exploring' | 'completed' | 'source', Group<CompactWorkItem>>
  reminders: Record<string, Group<ReminderItem> & { specTotal: number; pending?: number }>
  recent: SpecRecord[]
  activity: ChangeEvent[]
}

export interface CompactWorkPage extends ProjectionState {
  revision: number
  readAt: string
  total: number
  items: CompactWorkItem[]
  queryVersion?: string | null
  nextReviewAt?: string | null
  coverage?: { total: number; inactive: number; closed: number }
}

const projectSearch = (project?: string) => project ? '?project=' + encodeURIComponent(project) : ''

export const loadWorkbenchJobs = (signal?: AbortSignal, project?: string) =>
  apiRequest<WorkbenchJobs>('/api/workbench/jobs' + projectSearch(project), { signal })

export const setWorkbenchJobDismissed = (job: WorkbenchJob, dismissed: boolean, signal: AbortSignal, project?: string) =>
  apiRequest<WorkbenchJobs>(`/api/workbench/jobs/${encodeURIComponent(job.id)}/visibility` + projectSearch(project), {
    body: { expectedUpdatedAt: job.updatedAt, dismissed },
    signal
  })

export const loadWorkbenchCatalog = (signal?: AbortSignal) =>
  apiRequest<WorkbenchCatalog>('/api/workbench/catalog', { signal })

export function loadWorkbenchOverview(signal?: AbortSignal, project?: string, fresh = false) {
  const query = new URLSearchParams()
  if (project) query.set('project', project)
  if (fresh) query.set('fresh', '1')
  const search = query.toString()
  return apiRequest<WorkbenchOverview>('/api/workbench/overview' + (search ? '?' + search : ''), { signal })
}

export const loadProjectSummary = (id: string, signal: AbortSignal) =>
  apiRequest<ProjectSummary>(`/api/projects/${encodeURIComponent(id)}/summary`, { signal })

export const loadProjectDirectoryStatus = (id: string, signal: AbortSignal) =>
  apiRequest<ProjectDirectoryStatus>(`/api/projects/${encodeURIComponent(id)}/directory-status`, { signal, priority: 'low' })

export const loadSpecDetail = (id: string, fresh: boolean, signal: AbortSignal) =>
  apiRequest<SpecDetailRead>(
    `/api/specs/${encodeURIComponent(id)}/detail${fresh ? '?fresh=1' : ''}`,
    { signal }
  )

export const loadCompactWorkPage = (
  query: WorkQuery,
  page: {
    offset?: number
    limit?: number
    expectedProjectionVersion?: string
    expectedQueryVersion?: string
  },
  signal?: AbortSignal
) => apiRequest<CompactWorkPage>('/api/work-items', { body: { query, compact: true, ...page }, signal })

export const requestWorkbenchReadRefresh = (signal?: AbortSignal) =>
  apiRequest<{ requested: boolean; minimumObservationId: number }>('/api/workbench/refresh', { body: {}, signal })

export type RegistrationOperation = 'release' | 'delete'
export const changeSpecRegistrations = (operation: RegistrationOperation, items: CompactWorkItem[]) =>
  apiRequest<{ operation: RegistrationOperation; count: number; revision: number }>('/api/specs/registrations', {
    body: {
      requestId: crypto.randomUUID(), operation,
      targets: items.map(({ specId, projectId, registrationToken }) => ({ specId, projectId, token: registrationToken }))
    }
  })
