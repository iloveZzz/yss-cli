export type Health = 'available' | 'missing' | 'unreadable' | 'unsupported' | 'oversized'
export const healthLabels = { available: '可访问', missing: '缺失', unreadable: '不可读', unsupported: '不支持', oversized: '超过读取上限', external: '外部链接，未探测' }
export type ProjectDisposition = 'registered' | 'archived' | 'removed'
export interface ProjectRecord { id: string; name: string; rootPath: string; active: boolean; disposition?: ProjectDisposition; deletionPending?: boolean; createdAt: string; updatedAt: string }
export interface ResourceRef { kind: 'supplement' | 'prototype' | 'interaction' | 'other'; label: string; targetType: 'local' | 'web'; target: string; usage?: 'confirm' | 'reference' }
export interface SpecRecord { titleOrigin?: 'document' | 'custom' | 'unknown'; id: string; projectId: string; sourcePath: string; title: string; active: boolean; createdAt: string; updatedAt: string }
export interface ProjectView { sourceDirectories: string[]; record: ProjectRecord; available: boolean; message: string | null }
export interface SourceProblem { message: string; resourcePath?: string }
export interface SpecView { sourceTitle?: string; content?: { artifactDigest?: string }; record: SpecRecord; sourceHealth: Health; sourceMessage: string | null; sourceProblem?: SourceProblem; sourceModifiedAt: string | null; resources: { record: ResourceRef; health: Health | 'external'; message: string | null }[] }
export interface Snapshot {
  revision: number
  readAt: string
  projects: ProjectView[]
  specs: SpecView[]
  savedViews: SavedView[]
}
export interface Candidate { sourcePath: string; title: string; modifiedAt: string | null; alreadyRegistered: boolean }
export interface DiscoverResult { candidates: Candidate[]; warnings: string[]; complete: boolean }
export interface SourceDocument { specId: string; text: string; digest: string; readAt: string }
export type Action =
  | { kind: 'setProjectDisposition'; projectId: string; disposition: ProjectDisposition }
  | { kind: 'deleteProject'; projectId: string }
  | { kind: 'addProject'; rootPath: string; name?: string }
  | { kind: 'updateProject'; projectId: string; name: string; rootPath: string; active: boolean }
  | { kind: 'addSpec'; projectId: string; sourcePath: string }
export interface MutationRequest {
  expectedRevision: number
  action: Action
  expectedTarget?: string
  requestId?: string
}
export interface MutationResult {
  revision: number
  deletionPending?: boolean
  projectId: string | null
  specId: string | null
}
export interface WorkQuery {
  entity: 'spec'
  q: string
  projectIds: string[]
  specIds: string[]
  activity: 'active' | 'inactive' | 'all'
  sourceProblemsOnly: boolean
  sort: 'updatedDesc' | 'titleAsc'
}
export interface SavedView { id: string; name: string; query: WorkQuery }
export function defaultWorkQuery(): WorkQuery {
  return {
    entity: 'spec', q: '', projectIds: [], specIds: [],
    activity: 'active', sourceProblemsOnly: false, sort: 'updatedDesc'
  }
}

export interface ProjectDocument extends SourceDocument { sourcePath: string }
