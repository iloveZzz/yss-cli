import type { WorkbenchStore } from '../../store.js'
import type { GuiMediaStore } from '../capability-tools/index.js'
import { GuiControlService } from './application/gui-control/gui-control-service.js'
import { OrphanGcService } from './worktree/orphan-gc-service.js'
import { SandboxLeaseRepository } from './infrastructure/sandbox-lease-repository.js'
import { ScopedVerifierService } from './infrastructure/scoped-verifier.js'
import type { Workbench } from '../spec-governance/index.js'

export interface ExecutionSandboxContextDeps {
  readonly store: WorkbenchStore
  readonly workbench: Workbench
  readonly guiMedia?: GuiMediaStore
}

export function createExecutionSandboxContext(deps: ExecutionSandboxContextDeps) {
  const sandboxLeaseRepo = new SandboxLeaseRepository(deps.store)
  const verifiers = new ScopedVerifierService(deps.workbench)
  const guiControl = new GuiControlService({ dataDir: deps.store.directory, mediaStore: deps.guiMedia })
  const orphanGc = new OrphanGcService(deps.store.directory)
  return { sandboxLeaseRepo, verifiers, guiControl, orphanGc }
}
