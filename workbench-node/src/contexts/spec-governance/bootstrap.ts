import { resumeProjectDeletions } from '../../kernel/storage/project-deletion.js'
import type { WorkbenchStore } from '../../store.js'
import type { OpenUiModelExecutionPort } from '../../kernel/ports/openui-ports.js'
import type { JobLedgerPort } from '../../kernel/storage/job-ledger-repository.js'
import { LocalExternal } from './application/external-links-service.js'
import { LocalDrafts } from './infrastructure/local-drafts.js'
import { SpecReadModel, type TeamProgressResolver } from './application/spec-reads.js'
import { WorkbenchViews } from './application/dsh-views.js'
import { WorkbenchWiki } from './application/wiki.js'
import { SpecGovernanceRepository } from './infrastructure/spec-governance-repository.js'
import { reconcileHomeProjectNames } from './infrastructure/home-maps.js'
import { Workbench } from './infrastructure/workbench.js'

export interface SpecGovernanceContextDeps {
  readonly store: WorkbenchStore
  readonly jobLedger: Pick<JobLedgerPort, 'writeJobInTx'>
  readonly openUiModelPort: OpenUiModelExecutionPort
  readonly teamProgressResolver: () => TeamProgressResolver
}

export function createSpecGovernanceContext(deps: SpecGovernanceContextDeps) {
  resumeProjectDeletions(deps.store)
  reconcileHomeProjectNames(deps.store)
  const workbench = new Workbench(deps.store)
  const specGovernance = new SpecGovernanceRepository(deps.store, workbench)
  const specReads = new SpecReadModel(workbench, {
    refresh: (fresh, signal, roots) => deps.teamProgressResolver().refresh(fresh, signal, roots),
    canSync: ids => deps.teamProgressResolver().canSync?.(ids) ?? false,
  })
  const wiki = new WorkbenchWiki(workbench)
  const drafts = new LocalDrafts(workbench)
  const external = new LocalExternal(workbench, deps.jobLedger, specGovernance)
  const views = new WorkbenchViews()
  return { workbench, specGovernance, specReads, wiki, drafts, external, views }
}
