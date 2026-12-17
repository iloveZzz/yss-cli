export type ProjectReadinessStatus = 'ready' | 'needs_init' | 'needs_initial_commit'
  | 'needs_independent_repo' | 'manual_required' | 'unavailable'

export interface ProjectReadiness {
  projectId: string
  name: string
  path?: string
  parentRoot?: string
  status: ProjectReadinessStatus
  reason: string
  detail?: string
  digest: string
  canInitialize: boolean
}

export interface ProjectConfirmation {
  projectId: string
  digest: string
  independent: boolean
}
