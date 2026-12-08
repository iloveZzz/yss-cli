import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  clearWorktreeCleanupFailures,
  pruneOrphanDeliveryWorktrees,
  recentWorktreeCleanupFailures,
  recordWorktreeCleanupFailure,
  type DeliveryCandidate,
  type WorktreeCleanupFailure,
} from '../../../bot-delivery-worktree.js'
import { missing } from '../../../paths.js'

export interface OrphanSweepReport {
  readonly removedWorktreeDirs: string[]
  readonly removedBranches: string[]
  readonly removedTmpEntries: string[]
  readonly failures: WorktreeCleanupFailure[]
}

/**
 * Observable orphan GC service for Worktrees, temporary branches, and `tmp/*` scratch artifacts (FR-09.2 / AC-10).
 * Never silently swallows cleanup failures and never touches active candidates.
 */
export class OrphanGcService {
  constructor(private readonly dataDir: string) {}

  recentFailures(): readonly WorktreeCleanupFailure[] {
    return recentWorktreeCleanupFailures()
  }

  clearFailures(): void {
    clearWorktreeCleanupFailures()
  }

  async sweep(
    activeCandidates: ReadonlyArray<Pick<DeliveryCandidate, 'key' | 'worktree' | 'gitRoot' | 'branch'>>,
    options?: {
      readonly extraGitRoots?: readonly string[]
      readonly activeTmpNames?: ReadonlySet<string>
    },
  ): Promise<OrphanSweepReport> {
    const wt = await pruneOrphanDeliveryWorktrees(
      this.dataDir,
      activeCandidates,
      options?.extraGitRoots ?? [],
    )
    const removedTmpEntries: string[] = []
    const failures: WorktreeCleanupFailure[] = [...wt.failures]
    const tmpRoot = join(this.dataDir, 'tmp')
    try {
      for (const entry of readdirSync(tmpRoot, { withFileTypes: true })) {
        if (options?.activeTmpNames?.has(entry.name)) continue
        const full = join(tmpRoot, entry.name)
        try {
          rmSync(full, { recursive: true, force: true })
          removedTmpEntries.push(full)
        } catch (error) {
          recordWorktreeCleanupFailure('remove_orphan_tmp', full, error)
          failures.push({
            operation: 'remove_orphan_tmp',
            target: full,
            message: error instanceof Error ? error.message : String(error),
            timestamp: new Date().toISOString(),
          })
        }
      }
    } catch (error) {
      if (!missing(error)) {
        recordWorktreeCleanupFailure('scan_orphan_tmp', tmpRoot, error)
        failures.push({
          operation: 'scan_orphan_tmp',
          target: tmpRoot,
          message: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        })
      }
    }
    return {
      removedWorktreeDirs: wt.removedDirs,
      removedBranches: wt.removedBranches,
      removedTmpEntries,
      failures,
    }
  }
}
