import type { WorkbenchStore } from '../../store.js'
import { ExternalAndLifecycleRepository } from './external-repository.js'
import { JobRepository } from './job-repository.js'
import { PreferenceRepository } from './preference-repository.js'

/**
 * Unified typed repository facade over WorkbenchStore (FR-10 / Store Surface Rule).
 */
export interface WorkbenchRepositories {
  readonly jobs: JobRepository
  readonly preferences: PreferenceRepository
  readonly external: ExternalAndLifecycleRepository
}

export function createWorkbenchRepositories(store: WorkbenchStore): WorkbenchRepositories {
  return {
    jobs: new JobRepository(store),
    preferences: new PreferenceRepository(store),
    external: new ExternalAndLifecycleRepository(store),
  }
}

export { ExternalAndLifecycleRepository, JobRepository, PreferenceRepository }
