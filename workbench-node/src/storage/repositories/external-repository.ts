import { identifier } from '../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'

/**
 * Typed persistence boundary for external links, lifecycle goal summaries,
 * and spec material review flags used by read projections and external link routes.
 */
export class ExternalAndLifecycleRepository {
  constructor(private readonly store: WorkbenchStore) {}

  listExternalLinks(): ModelRow[] {
    return this.store.extensionRows('externalLink')
  }

  deleteExternalLink(linkId: string): boolean {
    return this.store.deleteExtension('externalLink', identifier.parse(linkId))
  }

  listLifecycleGoalSpecIds(): Set<unknown> {
    return new Set(
      this.store.extensionRows('lifecycleGoal')
        .map(record => (record.goal as ModelRow | undefined)?.specId),
    )
  }

  hasSpecMaterialReview(specId: string): boolean {
    return this.store.extensionById('specMaterialReview', specId) !== null
  }
}
