import { apiRequest } from './workbench'
import type {
  ProjectRecord,
  ProjectView,
  SavedView,
  SpecRecord,
  SourceProblem,
  WorkQuery
} from './workbench-model'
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
  'id' | 'projectId' | 'title' | 'sourcePath' | 'active' | 'updatedAt'
>

export interface CompactWorkItem {
  id: string
  specId: string
  title: string
  sourceTitle?: string
  projectId: string
  projectName: string
  projectRoot?: string
  sourcePath: string
  active: boolean
  hasSourceProblem: boolean
  sourceProblem?: SourceProblem
  sourceModifiedAt?: string | null
  updatedAt: string
}

export type WorkbenchJob = Pick<JobRecord, 'id' | 'title' | 'roots' | 'status' | 'updatedAt'>
export type WorkbenchJobs = Group<WorkbenchJob> & { version: string }

interface Group<T> {
  total: number
  items: T[]
}

export interface WorkbenchOverview extends ProjectionState {
  revision: number
  readAt: string
  projectCount: number
  activeSpecCount: number
  recent: CompactWorkItem[]
}

export interface CompactWorkPage extends ProjectionState {
  revision: number
  readAt: string
  total: number
  items: CompactWorkItem[]
  queryVersion?: string | null
  coverage?: { total: number; inactive: number }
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
