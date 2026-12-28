import type { TaskAccess } from '../task-access.js'
import type {
  AgentExtensionPolicy,
  AgentHostKind,
  AgentSandboxMode,
} from '../../../agent-runtime/index.js'
import type { ChatMediaStore } from '../../../capability-tools/index.js'
import type { GuiControlService } from '../../../execution-sandbox/index.js'
import { isSuppressedExternalCuaSkill } from '../../../execution-sandbox/index.js'
import type { ScopeAccess, WorkspaceMap } from '../related-folders.js'
import type { SpecGovernanceRepository, Workbench } from '../../../spec-governance/index.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { BotPermission } from '../../../../protocol/contracts/bot-access.js'
import type { CliBundleProfilePort } from '../../domain/bundle-profiles-port.js'
import type { UserImageAttachmentDto } from '../../../../protocol/contracts/bot-media.js'
import type { EffectiveGuiControlPolicy } from '../../../../protocol/contracts/gui-control.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { ChannelMatterRuntime } from '../matters/matter-runtime.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import type { BotEpisodicLogService } from '../../infrastructure/bot-episodic-log.js'
import type { BotMemoryFactsService } from '../../infrastructure/bot-memory-facts.js'
import type { BotQueuedNotesService } from '../../infrastructure/bot-queued-notes.js'
import type { BotStructuredInputService } from '../../infrastructure/bot-structured-input.js'
import type {
  BotFolderScope,
  DiscoveredBotSkill,
  LocalBotsAdmin,
} from '../admin/local-bots-admin.js'
import type { BotAutoTitleService } from '../bot-auto-title.js'
import type {
  BotContextSyncService,
  SeenBaselineItem,
  SeenSkillItem,
} from '../bot-context-sync.js'
import type { BotSearchService } from '../bot-search.js'
import type { BotConversationalSetupService } from '../conversational-setup-service.js'
import type { BotHandoffService } from '../handoff/bot-handoff-service.js'
import type { BotHomeService } from '../home-workspace.js'
import type { FileDiffRecord } from '../local-bot-prompt.js'
import type { LocalBots } from '../local-bots.js'

export const BOT_CATALOG_KIND = 'botCatalog'
export const BOT_CONVERSATION_KIND = 'botConversation'
export const BOT_OPTIONS_KIND = 'botAssistantOptions'
export const BOT_EVIDENCE_KIND = 'botEvidence'
export const BOT_SESSION_KIND = 'botConversationSession'
export const BOT_FIRST_RUN_SHAPING_KIND = 'botFirstRunShaping'

export type ProjectWriteClaimAcquirer = (
  rootPath: string,
  title: string,
) => Promise<{ release: () => void }> | { release: () => void }

export type RoundJobLedger = Pick<JobLedgerPort, 'findJob' | 'listJobs' | 'listJobsByConversationId'>

export interface BotRoundsDeps {
  readonly pendingAccepts?: Map<string, string>
  readonly chatMedia?: ChatMediaStore
  readonly homeWorkspace?: BotHomeService
  readonly guiControl?: GuiControlService
  readonly memoryFacts?: BotMemoryFactsService
  readonly queuedNotes?: BotQueuedNotesService
  readonly conversationalSetup?: BotConversationalSetupService
  readonly structuredInputs?: BotStructuredInputService
  readonly contextSync?: BotContextSyncService
  readonly episodicLog?: BotEpisodicLogService
  readonly handoff?: BotHandoffService
  readonly botSearch?: BotSearchService
  readonly delegation?: () => BotDelegationService | undefined
  readonly matters?: ChannelMatterRuntime
  readonly acquireProjectWriteClaim?: ProjectWriteClaimAcquirer
  readonly directoryRepo?: BotDirectoryRepository
  readonly memoryRepo?: BotMemoryRepository
  readonly jobLedger?: RoundJobLedger
  readonly specGovernance?: Pick<SpecGovernanceRepository, 'listHomes' | 'recordedChannelHomes' | 'channelHomeBindings' | 'assertProjectPreparation' | 'confirmationDiff'>
  readonly bundleProfiles?: CliBundleProfilePort
  readonly isStalled?: () => boolean
  readonly onUnconsumedSteers?: (items: ReadonlyArray<{
    readonly steerId: string
    readonly requestId: string
    readonly conversationId: string
    readonly jobId: string
    readonly deviceId: string
    readonly text: string
    readonly createdAt: string
  }>) => void
}

export interface RoundDelegationContext {
  sourceChannel?: string
  matterInvitationId?: string
  attempt?: number
  delegationId: string
  traceId: string
  rootConversationId: string
  rootConversationTitle: string
  rootJobId: string
  hopDepth: number
  ancestorAssistantIds: string[]
  deadlineMs: number
  effectivePermission: BotPermission
  homeDelegation?: boolean
  treeRoot?: string
  holdsProjectWriteLock: string | null
}

// A live server capability for this one dispatch. Never deserialize callback
// authority from a draft, replay, conversation, model response or channel.
interface BoardWorkspace {
  boardProjects?: string[]
  boardCommands?: ((input: {
    project: string; argv: string[]; signal: AbortSignal; root: string; sandboxMode?: 'required' | 'off'
    prepare?:'scripts'|'build'|'all'; verifyScope?:()=>Promise<void>
  }) => Promise<string>) & { structured?:()=>Promise<{answer?:string; prepared:boolean; schema?:Record<string,unknown>}|undefined> }
}

export interface RoundInternalOptions extends BoardWorkspace {
  readonlyTaskProjects?: string[]
  readonly localHandoffSend?: boolean
  taskAccess?: TaskAccess
  singleWaitingMember?: boolean
  retryImages?: string[]
  consultation?: import('../../../../protocol/contracts/bot-professional-routing.js').Consultation
  matterId?: string | null
  matterContinuation?: { manual: boolean; evidenceVersion?: number; repairVersion?: number; requestId: string; expertId?: string; scheduled?: boolean }
  restrictMatters?: boolean
  directRetryOf?: string
  fromGuidance?: boolean
  queuedDeliveryTag?: string
  fromQueuedNote?: boolean
  queuedDraft?: ModelRow
  stageQueuedNote?: () => { kind: string; id: string; payload: ModelRow }
  homeOwner?: boolean
  workspaceAccess?: ScopeAccess
  manageAudience?: boolean
  externalRequest?: boolean
  clientScope?: 'desktop' | 'mobile'
  recheckMobile?: () => void
  mobileDeviceId?: string
  mobileDeviceName?: string
  delegation?: RoundDelegationContext
  delegationWakeup?: {
    transfer?: import('../../../../protocol/contracts/bot-delegation.js').TransferWakeup
    manualSummary?: boolean
    batchId: string
    summaryLabel: string
  }
}

export interface RoundWaiter {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export interface ActiveRun {
  channelAccess?: ScopeAccess
  switchingContext?: boolean
  pendingSteerRequestId?: string
  restrictions?: import('./operation-intent.js').OperationIntent[]
  jobId: string
  conversationId: string
  host?: AgentHostKind
  assistantId?: string
  controller: AbortController
  promise: Promise<void>
  diffs: Map<string, FileDiffRecord>
  waiters: Map<string, RoundWaiter>
}

export interface ExecuteRoundParams extends BoardWorkspace {
  secondaryOnly?: boolean
  taskAccess: TaskAccess
  channelReaders?: string[]
  approvedSpec?: boolean
  limitToPreview?: boolean
  perFileApproval?: boolean
  channelCall?: 'coordinator' | 'member' | 'summary'
  playbookAutomatic?: boolean
  playbookBlocked?: string
  playbookProofOnly?: boolean
  playbook?: import('./playbook.js').PlaybookRun
  operations?: import('./operation-intent.js').OperationIntent
  projectAccess?: import('../related-folders.js').ScopeAccess
  verifySubagentRecipient?: () => void
  allowDesktopMemory?: boolean
  matterId?: string
  matterExpert?: boolean
  channelMaterials?: boolean
  channelTarget?: { main: string; explicit?: string; assigned: boolean; intent: import('./operation-intent.js').OperationIntent }
  matterManualSummary?: boolean
  receiptTransfer?: import('../../../../protocol/contracts/bot-delegation.js').TransferWakeup
  receivingSummary?: boolean
  onMatterWrite?: (path: string) => void
  automatedMatter?: boolean
  systemDispatch?: boolean
  matterIntent?: import('../../../../protocol/contracts/bot-matter.js').MatterTurnIntent
  assignedIds?: string[]
  invitedId?: string
  jobId: string
  convId: string
  assistantId: string
  channelId: string | null
  convTitle: string
  boundProjectId: string | null
  isChannel: boolean
  isFirstRunShaping?: boolean
  contextMode?: import('./memory-selection.js').ContextMode
  candidateEpoch?: number
  ignoredMemoryIds?: string[]
  transientContext?: boolean
  rawPrompt: string
  contextSourceId?: string
  verifyTaskRecipient?: () => void
  rebuildPrompt?: () => string
  nativeResumed?: boolean
  automaticContext?: ModelRow
  historyGap?: boolean
  unknownReceipt?: boolean
  uncertainWrites?: Set<string>
  comparedFiles?: Map<string, string>
  priorWrites?: { paths: Set<string>, unknown: boolean }
  staticBaselineDigest: string
  seenMemories: SeenBaselineItem[]
  seenProjectFacts: SeenBaselineItem[]
  seenSkills: SeenSkillItem[]
  seenRepoFactsDigest: string | null
  seenRepoFactsSecurityState: 'clean' | 'blocked_or_removed'
  priorReadSkillIds: string[]
  enabledSkills: DiscoveredBotSkill[]
  selectedSkills: DiscoveredBotSkill[]
  usedManualSkill: boolean
  nextRoundCount: number
  host: AgentHostKind
  prompt: string
  historyScope?: string
  professional?: boolean
  separateAnswer?: boolean
  imageSourceJob?: string
  verifyChannelDelivery?: () => void
  userImages?: UserImageAttachmentDto[]
  modelImageResize?: { readonly maxDimension?: number, readonly maxBytes?: number }
  checkoutSnapshot: ModelRow | null
  checkoutRoot: string | null
  home?: { conversation: ModelRow, maps: WorkspaceMap[], access?: ScopeAccess, fileOnly: boolean }
  folderScope: BotFolderScope | null
  accessMode: BotPermission
  sandboxMode: AgentSandboxMode
  sandboxTriggerSource: 'none' | 'session' | 'channel' | 'assistant'
  extensionPolicy: AgentExtensionPolicy
  extensionSkipReason: string | null
  workingDir: string | null
  hasValidCheckout: boolean
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  sessionsDir: string
  priorDshSessionId: string | null
  priorPiSessionFile: string | null
  controller: AbortController
  diffs: Map<string, FileDiffRecord>
  waiters: Map<string, RoundWaiter>
  writeClaim?: { release: () => void } | null
  guiPolicy?: EffectiveGuiControlPolicy
  assistantName?: string
  fromQueuedNote?: boolean
  fromExternalRequest?: boolean
  delegation?: RoundDelegationContext
}

export interface RoundRuntimeContext {
  readonly workbench: Workbench
  readonly store: WorkbenchStore
  readonly bots: LocalBots
  readonly admin: LocalBotsAdmin
  readonly directoryRepo: BotDirectoryRepository
  readonly memoryRepo: BotMemoryRepository
  readonly jobLedger: RoundJobLedger
  readonly specGovernance?: Pick<SpecGovernanceRepository, 'listHomes' | 'recordedChannelHomes' | 'channelHomeBindings' | 'assertProjectPreparation' | 'confirmationDiff'>
  readonly pendingAccepts: Map<string, string>
  readonly activeJobs: Map<string, ActiveRun>
  readonly autoTitle: BotAutoTitleService
  readonly onChanged?: () => void
  readonly onCancelDelivery?: (jobId: string) => ModelRow | null
  readonly chatMedia?: ChatMediaStore
  readonly home?: BotHomeService
  readonly guiControl?: GuiControlService
  readonly memoryFacts?: BotMemoryFactsService
  readonly queuedNotes?: BotQueuedNotesService
  readonly conversationalSetup?: BotConversationalSetupService
  readonly structuredInputs?: BotStructuredInputService
  readonly contextSync?: BotContextSyncService
  readonly episodicLog?: BotEpisodicLogService
  readonly handoff?: BotHandoffService
  readonly botSearch?: BotSearchService
  readonly bundleProfiles?: CliBundleProfilePort
  readonly isStalled?: () => boolean
  readonly onUnconsumedSteers?: BotRoundsDeps['onUnconsumedSteers']
  readonly projectWriteClaimAcquirer?: ProjectWriteClaimAcquirer
  readonly getDelegation: () => BotDelegationService | undefined
  readonly matters?: ChannelMatterRuntime
  readonly isClosing: () => boolean
  readonly setClosing: (value: boolean) => void
  readonly startRound: (
    conversationId: string,
    body: unknown,
    internal?: RoundInternalOptions,
  ) => Promise<ModelRow>
}

export function selectionKey(items: readonly ModelRow[]): string {
  return JSON.stringify(items.map(item => [item.kind, item.id, item.kind === 'skill' || item.kind === 'history' ? item.fingerprint : null, item.kind === 'history' ? item.query : item.kind === 'ignore_memory' ? item.revision : null]))
}

export function resolveSelectedSkill(
  reference: { id: string, name: string, fingerprint: string },
  skills: readonly DiscoveredBotSkill[],
): DiscoveredBotSkill {
  if (
    isSuppressedExternalCuaSkill(reference.name)
    || isSuppressedExternalCuaSkill(reference.id.split('/').pop() ?? reference.id)
  ) {
    throw new WorkbenchError(
      'CONFLICT',
      `外部技能「${reference.name}」已由工作台内置受控桌面控制纪律接管，请从草稿移除该技能引用后再发送。`,
      409,
    )
  }
  const skill = skills.find(
    row => row.id === reference.id && row.name === reference.name && row.fingerprint === reference.fingerprint && row.selectable,
  )
  if (!skill) {
    throw new WorkbenchError('CONFLICT', `技能「${reference.name}」的版本或可用范围已变化，请从草稿移除并重新选择。`, 409)
  }
  return skill
}

export { inferModelSupportsVision } from '../../domain/model-vision.js'
