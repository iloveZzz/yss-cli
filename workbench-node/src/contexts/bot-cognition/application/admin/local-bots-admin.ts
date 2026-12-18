import { ScenarioProjects } from './scenario-projects.js'
import { channelSkillUpgrade } from './channel-skill-upgrade.js'
import type { PrepareProjects } from '../../domain/setup-schema.js'
import { ChannelInitialization } from './channel-initialization.js'
import { ChannelHomeSetup } from './channel-home-setup.js'
import { JobLedgerRepository } from '../../../../kernel/storage/job-ledger-repository.js'
import type { UnitOfWork } from '../../../../kernel/storage/unit-of-work.js'
import { identifier, WorkbenchError } from '../../../../protocol.js'
import type { Workbench } from '../../../spec-governance/index.js'
import { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { MemoryBudgetSnapshot } from '../../infrastructure/bot-memory-facts.js'
import {
  BOT_CREATION_KIND, BOT_CONVERSATION_KIND,
  type LocalBotsAdminContext,
  type LocalBotsAdminDeps,
  type LocalBotsConversationViewPort,
  type StoredOptions,
} from './admin-types-and-options.js'
import { AssistantConfigService } from './assistant-config-service.js'
import { CatalogLifecycleService } from './catalog-lifecycle-service.js'
import { ConversationMutationService } from './conversation-mutation-service.js'

export {
  computeBotFolderScope,
  countActiveSavedMemories,
  extractRoundReplyText,
  freshAssistantConversation,
  MAX_MEMORY_ENTRIES,
  parseBotAssistantOptions,
  proposeMemoryCandidate,
  validateBotMemoryText,
  type BotContextMutationEvent,
  type BotFolderScope,
  type BotLifecycleEvent,
  type LocalBotsAdminDelegationGuard,
  type LocalBotsAdminDeps,
  type LocalBotsAdminJobLedger,
  type LocalBotsConversationViewPort,
  type ManualConfigSnapshotRecorder,
  type StoredCatalog,
  type StoredOptions,
} from './admin-types-and-options.js'

export {
  discoverAssistantSkills,
  discoverAssistantSkillsWithContent,
  discoverBotSkills,
  discoverDeliverySkills,
  MAX_SKILL_FILE_BYTES,
  type DiscoveredBotSkill,
} from './skill-discovery-service.js'

/**
 * Provides Bot catalog mutations, idempotent creations, assistant configuration, checkout pinning, and archive impact.
 */
export class LocalBotsAdmin {
  readonly scenarioProjects: ScenarioProjects
  readonly initialization: ChannelInitialization
  readonly homeSetup: ChannelHomeSetup
  private readonly busyConversations = new Map<string, string>()
  private readonly directoryRepo: BotDirectoryRepository
  private readonly config: AssistantConfigService
  readonly channelSkills: (id: string, payload: unknown, check: (project: string) => Promise<void>) => ReturnType<typeof channelSkillUpgrade>
  private readonly catalogLifecycle: CatalogLifecycleService

  constructor(
    workbench: Workbench,
    bots: LocalBotsConversationViewPort,
    unitOfWork?: UnitOfWork,
    deps?: LocalBotsAdminDeps,
  ) {
    const store = workbench.store
    const ctx: LocalBotsAdminContext = {
      workbench,
      store,
      bots,
      unitOfWork,
      directoryRepo: deps?.directoryRepo ?? new BotDirectoryRepository(store),
      memoryRepo: deps?.memoryRepo ?? new BotMemoryRepository(store),
      jobLedger: deps?.jobLedger ?? new JobLedgerRepository(store),
      busyConversations: this.busyConversations,
      protectPersonal: deps?.protectPersonal,
      memoryFacts: deps?.memoryFacts,
      delegationGuard: deps?.delegationGuard,
      onManualConfigSnapshot: deps?.onManualConfigSnapshot,
      bundleProfiles: deps?.bundleProfiles,
    }
    this.directoryRepo = ctx.directoryRepo
    this.channelSkills = (id, payload, check) => channelSkillUpgrade(ctx,id,payload,check)
    this.config = new AssistantConfigService(ctx)
    const conversations = new ConversationMutationService(ctx, this.config)
    this.scenarioProjects = new ScenarioProjects(ctx)
    this.initialization = new ChannelInitialization(ctx, this.config, conversations)
    this.homeSetup = new ChannelHomeSetup(ctx, this.config, conversations)
    this.catalogLifecycle = new CatalogLifecycleService(ctx, this.config, conversations)
  }

  runWithConversationLock<T>(conversationId: string, assistantId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busyConversations.has(conversationId)) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409)
    }
    this.busyConversations.set(conversationId, assistantId)
    return fn().finally(() => {
      this.busyConversations.delete(conversationId)
    })
  }

  initializeAvatars(): void {
    this.catalogLifecycle.initializeAvatars()
  }

  /** Execute Bot catalog or non-draft conversation commands on `POST /api/bots`. */
  async command(
    input: unknown,
    creation?: { requestId: string; fingerprint: string },
    options?: { capPermission?: 'requestEdit' },
  ): Promise<Record<string, unknown>> {
    return this.catalogLifecycle.command(input, creation, options)
  }

  /** Handle idempotent Bot creation (`POST /api/bots/creations/:id`). */
  async create(requestId: string, body: unknown, prepareProjects?: PrepareProjects): Promise<{ selectedId: string }> {
    return this.catalogLifecycle.create(requestId, body, prepareProjects)
  }

  /** Check creation receipt status (`POST /api/bots/creations/:id/receipt`). */
  creationReceipt(requestId: string) {
    const rid = identifier.parse(requestId)
    const rec = this.directoryRepo.find(BOT_CREATION_KIND, rid)
    if (!rec || typeof rec.selectedId !== 'string') {
      return { state: 'notSaved' as const }
    }
    if (!this.directoryRepo.find(BOT_CONVERSATION_KIND, rec.selectedId)) {
      return { state: 'deleted' as const }
    }
    return { state: 'saved' as const, selectedId: rec.selectedId }
  }

  /** Summarize channels and conversations affected by archiving an assistant/channel. */
  archiveImpact(id: string) {
    return this.catalogLifecycle.archiveImpact(id)
  }

  /** Resolve a pinned `BotCheckout` summary for a registered project. */
  async checkout(projectId: string) {
    return this.config.checkout(projectId)
  }

  /** Load assistant preferences, directory scope, and discovered skills. */
  configuration(assistantId: string, query: { projectId?: unknown, path?: unknown, channel?: unknown, channelId?: unknown, importName?: unknown, composer?: unknown, manageSkills?: boolean }) {
    return this.config.configuration(assistantId, query)
  }

  /** Mutate assistant preferences (`POST /api/bots/assistants/:id/configuration`). */
  changeConfiguration(assistantId: string, body: unknown, siblings?: import('../related-folders.js').SavedSibling[]): StoredOptions {
    return this.config.changeConfiguration(assistantId, body, siblings)
  }

  /** FR-07.3: Atomic tidy-up application for personal memories with composite LIFO Undo & Category B cascade. */
  applyTidyMemories(
    assistantId: string,
    expectedRevision: number,
    nextMemories: Array<Record<string, unknown>>,
    retiredTexts: readonly string[],
    summary: string,
    hasRemovalOrMergeArchive: boolean,
  ): { options: StoredOptions, budget: MemoryBudgetSnapshot, journalId: string } {
    return this.config.applyTidyMemories(
      assistantId,
      expectedRevision,
      nextMemories,
      retiredTexts,
      summary,
      hasRemovalOrMergeArchive,
    )
  }
}
