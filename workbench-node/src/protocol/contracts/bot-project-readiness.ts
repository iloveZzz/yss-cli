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
  directory?: 'missing' | 'empty' | 'metadata' | 'populated' | 'unavailable'
  git?: 'none' | 'unborn' | 'empty' | 'ready' | 'nested' | 'manual'
  yss?: 'none' | 'installed' | 'mismatch' | 'invalid' | 'recovery'
  profile?: string
  application?: 'none' | 'ddd7' | 'ddd' | 'mvc' | 'vue' | 'other'
  actions?: ('generate' | 'new' | 'attach' | 'reuse' | 'git')[]
  cli?: 'available' | 'legacy' | 'missing'
}

export interface ProjectConfirmation {
  projectId: string
  digest: string
  independent: boolean
}
