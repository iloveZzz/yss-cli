import type { WorkbenchStore } from '../../store.js'
import type { BotDeliveryService } from '../delivery-autonomy/index.js'
import type { BotL1DraftService } from '../delivery-autonomy/index.js'
import type { ActiveProjectRootPort } from './application/team-progress-resolver.js'
import { createTeamProgressResolver, resolveGitRepoIdentity } from './application/team-progress-resolver.js'
import { BotTeamBridgeService } from './application/bridge/bot-team-bridge-service.js'
import type { TeamBridgeDeliveryPort } from './application/bridge/team-bridge-types.js'
import { MrTriageService } from './application/triage/mr-triage-service.js'
import { ForgeReads } from './infrastructure/forge-reads.js'
import { verifyGitHubCiRun } from './infrastructure/github-ci.js'
import { verifyGitLabCiJob } from './infrastructure/gitlab-ci.js'
import { mergeRequestSources } from './infrastructure/repository-sources.js'
import { TeamForgeRepository } from './infrastructure/team-forge-repository.js'
import { createIsolatedReadOnlyTriageAnalyzer } from './infrastructure/triage-forge-fetcher.js'
import type { SpecGovernanceRepository, Workbench } from '../spec-governance/index.js'
export { startTeamServer } from './infrastructure/team-serve/server.js'

export interface TeamForgeContextDeps {
  readonly store: WorkbenchStore
  readonly workbench: Workbench
  readonly delivery: () => BotDeliveryService
  readonly deliveryPort?: () => TeamBridgeDeliveryPort
  readonly l1Drafts: () => BotL1DraftService
  readonly activeProjects: ActiveProjectRootPort
  readonly specGovernance: SpecGovernanceRepository
}

export function createTeamForgeContext(deps: TeamForgeContextDeps) {
  const forgeReads = new ForgeReads(deps.store)
  const teamForgeRepo = new TeamForgeRepository(deps.store, forgeReads, deps.specGovernance)
  const createBridgeAndTriage = () => {
    const delivery = deps.delivery()
    const l1Drafts = deps.l1Drafts()
    const teamBridge = new BotTeamBridgeService(
      deps.workbench,
      delivery,
      undefined,
      l1Drafts,
      deps.deliveryPort?.(),
    )
    const triage = new MrTriageService(deps.workbench, delivery, undefined, {
      analyzer: createIsolatedReadOnlyTriageAnalyzer({ dataDir: deps.store.directory }),
      l1DraftSink: l1Drafts,
      repo: teamForgeRepo,
    })
    const teamProgressResolver = createTeamProgressResolver(teamBridge.team, deps.activeProjects)
    return { teamBridge, triage, teamProgressResolver, resolveGitRepoIdentity }
  }
  const ciVerifier = {
    mergeRequestSources: (store: WorkbenchStore, signal: AbortSignal) => mergeRequestSources(store, signal, deps.specGovernance),
    verifyGitHubCiRun: (params: unknown) => verifyGitHubCiRun(params as Parameters<typeof verifyGitHubCiRun>[0]),
    verifyGitLabCiJob: (params: unknown) => verifyGitLabCiJob(params as Parameters<typeof verifyGitLabCiJob>[0]),
  }
  return { forgeReads, teamForgeRepo, ciVerifier, createBridgeAndTriage }
}
