import { scenarioHomeRegistration } from './admin/scenario-home-registration.js'
import { templateRouting, type ChannelRouting } from '../../../protocol/contracts/bot-professional-routing.js'
import { assertAssignedCoordinator, memberUnassigned, retainedMemberSettings } from '../domain/channel-member-skills.js'
import { CreationProjects } from './creation-projects.js'
import { freshConversation } from './setup-conversation.js'
import { checkConsultationRemoval, checkCoordinator, collaborationIssue, restoreChannelMembers, routingForMembers } from './channel-membership.js'
import { deriveDefaultConversationGuiControlConfig } from '../../execution-sandbox/index.js'
import { botProfileMetadataList } from '../../../protocol/contracts/bot-profiles.js'
import { assembleEffectiveContextPreview, buildCliProfileInspectList } from './effective-context-preview.js'
import type { CliBundleProfilePort } from '../domain/bundle-profiles-port.js'
import { botPermissionLabels, botPermissions } from '../../../protocol/contracts/bot-access.js'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  chooseBotAvatar,
  isBotAvatar,
  type BotAvatarChoice,
} from '../../../protocol/bot-avatar.js'
import {
  assertNoMemorySecrets,
  type BotMemoryFactsService,
} from '../infrastructure/bot-memory-facts.js'
import { bindSkill, emptyComposition, legacyChoices, readComposition } from '../domain/skill-composition.js'
import { normalizeHistory } from './admin/skill-migration.js'
import { assertReusedSkills, creationSelection, resolveNewMemberScopes, validateSelection, verifyNewSkillSources } from './setup-skill-selection.js'
import { compositionFor, skillCatalog, resolveComposition } from './admin/skill-discovery-service.js'
import { validateChannelTemplate } from '../domain/channel-template.js'
import { checkSetupOperations, scanOperationSecrets } from './setup-operation-security.js'
import { probeAvailableRuntimes, resolveChannelSeats, resolveSetupRuntime, sameSetupRuntime } from './setup-runtime.js'
import { getDefaultAgentRuntimeRegistry } from '../../agent-runtime/index.js'
import { isProtectedFileName } from '../../../kernel/paths.js'
import { JobLedgerRepository } from '../../../kernel/storage/job-ledger-repository.js'
import { recordedJob } from '../../../kernel/storage/history.js'
import { MAX_SKILL_INDEX_BYTES, PROFILE_INSTRUCTIONS, formatSkillPointerIndexBlock } from './memory-context-compiler.js'
import {
  computeBotFolderScope,
  parseBotAssistantOptions,
} from './admin/local-bots-admin.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'
import {
  batchCreatedChannelsCheck,
  BOT_CATALOG_KIND,
  BOT_CONFIG_SNAPSHOT_KIND,
  BOT_CONVERSATION_KIND,
  BOT_OPTIONS_KIND,
  BOT_SETUP_GUIDE_KIND,
  BOT_SETUP_PROPOSAL_KIND,
  BOT_SETUP_RECEIPT_KIND,
  MANUAL_SNAPSHOT_MERGE_WINDOW_MS,
  MAX_CONFIG_SNAPSHOTS,
  MAX_PROPOSAL_OPS,
  proposeBotSetupInputSchema,
  setupOperationSchema,
  type AppliedSetupEntity,
  type SetupActorContext,
  type SetupInFlightChecker,
  type SetupOperation,
  type SetupRuntime,
  type SetupProposalStatus,
  type StoredBotConfigSnapshot,
  type StoredBotSetupProposal,
  type StoredBotSetupReceipt,
  type StoredCatalog,
} from '../domain/setup-schema.js'
import {
  defaultAssistantGuiControlConfig,
  type AssistantGuiControlConfig,
} from '../../../protocol/contracts/gui-control.js'
import {
  sanitizeAssistantGuiControlConfig,
} from '../../execution-sandbox/index.js'
import { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import { asProposal, asReceipt, asSnapshot, BotSetupRepository } from '../infrastructure/setup-repository.js'

export {
  BOT_CONFIG_SNAPSHOT_KIND,
  BOT_SETUP_GUIDE_KIND,
  BOT_SETUP_PROPOSAL_KIND,
  BOT_SETUP_RECEIPT_KIND,
  BotSetupRepository,
  proposeBotSetupInputSchema,
  type AppliedSetupEntity,
  type SetupActorContext,
  type SetupInFlightChecker,
  type SetupOperation,
  type SetupProposalStatus,
  type StoredBotConfigSnapshot,
  type StoredBotSetupProposal,
  type StoredBotSetupReceipt,
}

function asArray(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value.filter((x): x is ModelRow => Boolean(x && typeof x === 'object' && !Array.isArray(x))) : []
}

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

export class BotConversationalSetupService {
  readonly projects: CreationProjects
  private checkout?: (id: string) => Promise<ModelRow>
  private memoryFacts?: BotMemoryFactsService
  private bundleProfiles?: CliBundleProfilePort
  private inFlightChecker?: SetupInFlightChecker
  private channelCapabilities?: (id: string, allowed?: readonly string[]) => Promise<Record<string, unknown>>
  private onChanged?: () => void

  constructor(
    private readonly workbench: Workbench,
    callbacks?: {
      channelCapabilities?: BotConversationalSetupService['channelCapabilities']
      claimInitialization?: (key: string) => () => void
      checkout?: (id: string) => Promise<ModelRow>
      memoryFacts?: BotMemoryFactsService
      bundleProfiles?: CliBundleProfilePort
      inFlightChecker?: SetupInFlightChecker
      onChanged?: () => void
    },
  ) {
    this.projects = new CreationProjects(workbench, callbacks?.claimInitialization)
    this.checkout = callbacks?.checkout
    this.memoryFacts = callbacks?.memoryFacts
    this.bundleProfiles = callbacks?.bundleProfiles
    this.inFlightChecker = callbacks?.inFlightChecker
    this.channelCapabilities = callbacks?.channelCapabilities
    this.onChanged = callbacks?.onChanged
  }

  setCallbacks(callbacks: {
    memoryFacts?: BotMemoryFactsService
    bundleProfiles?: CliBundleProfilePort
    inFlightChecker?: SetupInFlightChecker
    onChanged?: () => void
  }): void {
    if (callbacks.memoryFacts) this.memoryFacts = callbacks.memoryFacts
    if (callbacks.bundleProfiles) this.bundleProfiles = callbacks.bundleProfiles
    if (callbacks.inFlightChecker) this.inFlightChecker = callbacks.inFlightChecker
    if (callbacks.onChanged) this.onChanged = callbacks.onChanged
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  private get setupRepo(): BotSetupRepository {
    return new BotSetupRepository(this.store)
  }

  private get directoryRepo(): BotDirectoryRepository {
    return new BotDirectoryRepository(this.store)
  }

  private checkWaitingMembers(conversationId: string, removed: Set<string>) {
    const rows = new JobLedgerRepository(this.store).listJobsByConversationId(conversationId)
    checkConsultationRemoval(rows.map(row => recordedJob(row)), removed)
  }

  private loadCatalog(): StoredCatalog {
    const raw = this.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    return {
      version: typeof raw?.version === 'number' ? raw.version : 0,
      assistants: asArray(raw?.assistants),
      channels: asArray(raw?.channels),
      folders: asArray(raw?.folders),
    }
  }

  private occupiedAvatars(catalog: StoredCatalog): BotAvatarChoice[] {
    return catalog.assistants.flatMap(a => {
      const avatar = asObject(a.settings).avatar
      return a.archived !== true && isBotAvatar(avatar) ? [avatar] : []
    })
  }

  private listVisibleProjects(allowedProjectIds?: ReadonlySet<string> | null): ModelRow[] {
    const rows = this.store.rows('projects')
    return rows.filter(p => {
      if (p.active !== true) return false
      const pid = String(p.id ?? '')
      if (!pid) return false
      if (allowedProjectIds && !allowedProjectIds.has(pid)) return false
      return true
    })
  }

  private discoverVisibleSkillsMap(allowedProjectIds?: ReadonlySet<string> | null, targets?: Set<string>) {
    const opts = parseBotAssistantOptions(null)
    const bundle = this.bundleProfiles?.cachedCatalogSync()
    const rows = skillCatalog(this.workbench,opts,null,null,'custom',null,undefined,bundle)
    for (const project of this.listVisibleProjects(allowedProjectIds)) {
      const pid = String(project.id)
      if (!targets || targets.has(pid)) rows.push(...skillCatalog(this.workbench,opts,pid))
    }
    return new Map(rows.map(s=>[s.id,s]))
  }

  /** Project only recorded choices. Never use today's scenario to infer historical consent. */
  async migrateSkillCompositions(previewOnly = false) {
    const catalog = this.loadCatalog()
    const records: Array<{kind: string,id: string,payload: ModelRow | null}> = []
    const changes: Array<{id:string,previous:number,assigned:number,pending:string[]}> = []
    const archived = new Set(catalog.assistants.filter(a=>a.archived).map(a=>a.id))
    const pending = catalog.assistants.filter(a => !this.directoryRepo.findForWrite(BOT_OPTIONS_KIND,String(a.id))?.skillComposition)
    if (!pending.length) return changes
    const evidence = {proposals:this.directoryRepo.list(BOT_SETUP_PROPOSAL_KIND),sessions:this.directoryRepo.list('botConversationSession'),
      snapshots:this.directoryRepo.list(BOT_CONFIG_SNAPSHOT_KIND)}
    await this.bundleProfiles?.ensureCatalog().catch(()=>null)
    for (const bot of pending) {
      const id = String(bot.id)
      const raw = this.directoryRepo.findForWrite(BOT_OPTIONS_KIND,id)
      const opts = parseBotAssistantOptions(raw)
      if (opts.skillComposition) continue
      const settings = asObject(bot.settings)
      const group = normalizeHistory(this.workbench,this.bundleProfiles?.cachedCatalogSync(),id,opts,settings,evidence,!archived.has(id))
      changes.push({id,previous:Object.keys(opts.skills).length,assigned:group.items.length,
        pending:group.items.filter(i=>!i.bindings.length || i.bindings.some(b=>b.legacy || i.bindings.filter(t=>t.scope === b.scope).length>1)).map(i=>i.name)})
      const snapshots = this.prepareSnapshotRecord('assistant',id,bot,{...opts,includeGlobalSkills:raw?.includeGlobalSkills === true,includeBundleSkills:raw?.includeBundleSkills === true},'migration','技能组合迁移前的配置')
      records.push(...snapshots.filter(r=>r.payload !== null))
      records.push({kind:BOT_OPTIONS_KIND,id,payload:{
        ...raw,revision:opts.revision+1,includeBundleSkills:false,includeGlobalSkills:false,
        skillComposition:group,skills:legacyChoices(group),skillMigration:changes.at(-1),
      }})
    }
    if (records.length && !previewOnly) this.store.commitEffects({records})
    return changes
  }

  private skillTargets(operations: SetupOperation[]) {
    const ids = new Set<string>()
    for (const op of operations) {
      const id = op.kind === 'create_assistant' ? op.projectBindingId ?? op.skillProjectId :
        op.kind === 'update_assistant' ? parseBotAssistantOptions(this.directoryRepo.findForWrite(BOT_OPTIONS_KIND,op.assistantId)).projectBinding.projectId : null
      if (id) ids.add(id)
    }
    return ids
  }

  /**
   * FR-02.2: Controlled read-only setup inspection returning stable IDs and strictly sanitized metadata.
   * NEVER exposes private personal memories, chat transcripts, delivery diffs, credentials, or unauthorized/archived projects.
   */
  async inspectBotSetup(
    input: { scope?: 'overview' | 'assistant' | 'channel', id?: string, name?: string },
    actor: SetupActorContext = {}, current?: {channelId: string, conversationId: string},
  ): Promise<Record<string, unknown>> {
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止盘点个人工作台助手与频道目录配置。', 403)
    }
    const catalog = this.loadCatalog()
    const activeAssistants = catalog.assistants.filter(a => a.archived !== true)
    const activeChannels = catalog.channels.filter(c => c.archived !== true)
    const visibleProjects = this.listVisibleProjects(actor.allowedProjectIds)
    await this.bundleProfiles?.ensureCatalog().catch(() => null)
    const runtimes = await probeAvailableRuntimes(this.store.directory)

    const serializeAssistant = (a: ModelRow) => {
      const settings = asObject(a.settings)
      const opts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, String(a.id)))
      const scope = opts.projectBinding.enabled ? opts.projectBinding.projectId : null
      const profile = String(settings.profile ?? 'custom')
      const project = scope ? visibleProjects.find(p=>p.id === scope) : null
      const rows = scope && !project ? [] : skillCatalog(this.workbench,opts,scope,null,profile,
        project && scope ? computeBotFolderScope(opts,scope,getRoot(project)) : null,undefined,this.bundleProfiles?.cachedCatalogSync())
      const enabledSkills = resolveComposition(this.workbench,compositionFor(opts,profile),scope,rows)
        .filter(s=>s.selectable).map(s=>s.id)
      return {
        id: String(a.id),
        version: Number(a.version ?? 0),
        name: String(settings.name ?? a.id),
        title: String(settings.title ?? ''),
        profile: String(settings.profile ?? 'custom'),
        runtime: asObject(settings.runtime),
        instruction: String(settings.instruction ?? ''),
        permission: opts.permission,
        enabledSkills,
        folderId: typeof a.folderId === 'string' ? a.folderId : null,
      }
    }

    const serializeChannel = async (c: ModelRow) => {
      const topic = current && current.channelId === c.id ? current.conversationId : String(c.currentId ?? '')
      const settings = asObject(c.settings)
      return {
        id: String(c.id),
        version: Number(c.version ?? 0),
        name: String(settings.name ?? c.id),
        title: String(settings.title ?? ''),
        purpose: String(settings.purpose ?? ''),
        expectedDelivery: String(settings.expectedDelivery ?? ''),
        instruction: String(settings.instruction ?? ''),
        memberIds: Array.isArray(settings.memberIds) ? settings.memberIds.map(String) : [],
        memberDuties: asObject(settings.memberDuties),
        defaultAssistantId: String(settings.defaultAssistantId ?? ''),
        coordinatorId: String(settings.coordinatorId ?? settings.defaultAssistantId ?? ''),
        unassignedMemberIds: settings.unassignedMemberIds ?? [],
        memberProjects: asObject(settings.memberProjects), memberProjectDefault: settings.memberProjectDefault ?? 'assistant',
        capabilities: topic ? await this.channelCapabilities?.(topic, visibleProjects.map(p=>String(p.id))).catch(() => ({ unavailable: true })) : undefined,
        channelReadOnly: !!settings.channelReadOnly,
        folderId: typeof c.folderId === 'string' ? c.folderId : null,
      }
    }

    if (input.scope === 'assistant') {
      if (input.id) {
        const hit = activeAssistants.find(a => String(a.id) === input.id)
        if (!hit) return { scope: 'assistant', matches: [], note: `未找到在用助手 ID：${input.id}` }
        return { scope: 'assistant', matches: [serializeAssistant(hit)] }
      }
      if (input.name) {
        const q = input.name.trim().toLowerCase()
        // FR-02.2: Return ALL active assistants matching the name (never silently pick one!)
        const hits = activeAssistants.filter(a => String(asObject(a.settings).name ?? '').trim().toLowerCase() === q)
        return {
          scope: 'assistant',
          queryName: input.name,
          matches: hits.map(serializeAssistant),
          ...(hits.length > 1 ? { disambiguationNotice: `存在 ${hits.length} 个同名在用助手「${input.name}」，请根据稳定 id 精准指定修改目标。` } : {}),
        }
      }
    }

    if (input.scope === 'channel') {
      if (input.id) {
        const hit = activeChannels.find(c => String(c.id) === input.id)
        if (!hit) return { scope: 'channel', matches: [], note: `未找到在用频道 ID：${input.id}` }
        return { scope: 'channel', matches: [await serializeChannel(hit)] }
      }
      if (input.name) {
        const q = input.name.trim().toLowerCase()
        const hits = activeChannels.filter(c => String(asObject(c.settings).name ?? '').trim().toLowerCase() === q)
        return {
          scope: 'channel',
          queryName: input.name,
          matches: await Promise.all(hits.map(serializeChannel)),
          ...(hits.length > 1 ? { disambiguationNotice: `存在 ${hits.length} 个同名在用频道「${input.name}」，请根据稳定 id 精准指定修改目标。` } : {}),
        }
      }
    }

    const emptyOpts = parseBotAssistantOptions(null)
    const projectsSummary = visibleProjects.map(p => {
      const pid = String(p.id)
      let skills: string[] = []
      try {
        skills = skillCatalog(this.workbench, emptyOpts, pid, getRoot(p), 'custom', null)
          .map(s => s.id)
      } catch {
        skills = []
      }
      return {
        id: pid,
        name: String(p.name ?? pid),
        discoveredSkills: skills,
      }
    })
    return {
      scope: 'overview',
      profiles: botProfileMetadataList,
      cliProfiles: buildCliProfileInspectList(this.bundleProfiles?.cachedCatalogSync()),
      runtimes: runtimes.hosts,
      defaultRuntime: runtimes.defaultRuntime,
      assistants: activeAssistants.map(serializeAssistant),
      channels: await Promise.all(activeChannels.map(serializeChannel)),
      folders: catalog.folders.map(f => ({ id: String(f.id), name: String(f.name ?? f.id) })),
      projects: projectsSummary,
      globalSkills: [],
    }
  }

  /**
   * FR-02.4 & FR-03.2: Deterministic server-side dry-run validation, auto-avatar pre-selection,
   * risk warning classification, and target revision snapshot.
   * Does NOT reject on in-flight rounds during dry-run (so self-edit & first-run shaping succeed!).
   */
  async dryRunProposal(
    rawInput: unknown,
    options: {
      actor?: SetupActorContext
      shapingOnlyAssistantId?: string | null
      scenarioCreation?: boolean
      perSeat?: boolean
      channelTemplateId?: string
      reusedRevisions?: Record<string, number>
      guideRuntime?: SetupRuntime
      guideProposal?: StoredBotSetupProposal
    } = {},
  ): Promise<{
    summary: string
    operations: SetupOperation[]
    riskWarnings: string[]
    requiresRiskAck: boolean
    advisoryNotes: string[]
    inFlightNotice: string | null
    targetRevisions: Record<string, number>
  }> {
    if (options.actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止提交配置变更提案。', 403)
    }
    checkSetupOperations(rawInput)
    const parsed = proposeBotSetupInputSchema.safeParse(rawInput)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      throw new WorkbenchError('INVALID_INPUT', `配置提案干跑校验未通过：${first?.path.join('.') || 'input'} - ${first?.message || '格式无效'}`, 400)
    }

    const { summary, operations } = parsed.data
    resolveNewMemberScopes(operations)
    const channelTemplateId = options.guideProposal?.scenarioRequest?.channelTemplateId ?? options.channelTemplateId
    assertNoMemorySecrets('setup-proposal-summary', summary)

    // FR-04.2: First-run shaping strict scope enforcement
    if (options.shapingOnlyAssistantId) {
      if (operations.length !== 1 || operations[0]!.kind !== 'update_assistant' || operations[0]!.assistantId !== options.shapingOnlyAssistantId) {
        throw new WorkbenchError(
          'FORBIDDEN',
          '显式首轮任务塑形仅允许提交 1 项修改当前助手自身的提案（仅限角色指令、称号与推荐已发现技能），严禁改动其他对象或放宽权限/目录。',
          403,
        )
      }
      const op = operations[0]!
      if (op.permission !== undefined || (op.projectFolders && op.projectFolders.length > 0) || op.folderId !== undefined || op.folderName !== undefined || op.runtime !== undefined || op.name !== undefined || op.profile !== undefined) {
        throw new WorkbenchError(
          'FORBIDDEN',
          '显式首轮塑形固化提案仅允许填写角色指令（instruction）、称号（title）与推荐技能（enableSkills），严禁顺带修改权限、工程目录、宿主或文件夹。',
          403,
        )
      }
    }

    const catalog = this.loadCatalog()
    const templateSummary = validateChannelTemplate(operations, catalog.folders.map(f => String(f.name)), channelTemplateId, options.guideProposal)
    const visibleProjects = new Map(this.listVisibleProjects(options.actor?.allowedProjectIds).map(p => [String(p.id), p]))
    const bundleCatalog = await this.bundleProfiles?.ensureCatalog().catch(() => null)
    const discoveredSkills = this.discoverVisibleSkillsMap(options.actor?.allowedProjectIds,this.skillTargets(operations))
    const creates = operations.filter(op => op.kind === 'create_assistant')
    let creationRuntime: SetupRuntime | undefined
    const activeAssistantById = new Map(catalog.assistants.filter(a => a.archived !== true).map(a => [String(a.id), a]))
    let seats = new Map<string, SetupRuntime>()
    const targetRevisions: Record<string, number> = {}
    const perSeat = options.perSeat || options.guideProposal?.scenarioRequest?.perSeat
    if (perSeat) {
      const reviewOnly = operations.some(op => op.kind === 'create_channel' && op.channelReadOnly) ||
        options.guideProposal?.operations.some(op => op.kind === 'create_channel' && op.channelReadOnly)
      for (const op of operations) {
        if (op.kind !== 'create_channel') continue
        for (const id of op.memberIds ?? []) {
          const member = activeAssistantById.get(id)
          const settings = member?.settings as ModelRow | undefined
          if (channelTemplateId) {
            const expected = options.guideProposal?.targetRevisions ?? options.reusedRevisions
            const version = Number(member?.version ?? 0)
            const revision = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, id)).revision
            if (expected?.['assistant:' + id] !== version || expected['assistantOptions:' + id] !== revision) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '复用成员的设置已变化，请重新核对。', 409)
            }
            targetRevisions['assistant:' + id] = version
            targetRevisions['assistantOptions:' + id] = revision
          }
          const issue = collaborationIssue(settings, 'receiveDelegation', this.store.directory)
          if (issue || !parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, id)).delegation.allowBeingDelegated && id !== op.coordinatorId)
            throw new WorkbenchError('CONFLICT', String(settings?.name || id) + '：' + (issue || '该成员没有开启接收委派。'),409)
        }
      }
      seats = await resolveChannelSeats(this.store.directory, creates, !!reviewOnly, options.guideProposal)
    } else if (creates.length && options.guideProposal?.sessionKind === 'setup_guide') {
      // Even a renamed or reduced batch must use the reviewed card, never today's toolbar.
      const pinned = options.guideProposal.operations.find(op => op.kind === 'create_assistant')?.runtime
      if (!pinned || (getDefaultAgentRuntimeRegistry().requiresExplicitModel(pinned.host) && !pinned.model) ||
          creates.some(op => !op.runtime || !sameSetupRuntime(op.runtime, pinned))) {
        throw new WorkbenchError('INVALID_INPUT', '提案缺少已确认的模型或选择已变化，请核对顶部设置并重新生成提案。', 400)
      }
      creationRuntime = await resolveSetupRuntime(this.store.directory, pinned)
    } else if (creates.length && options.guideRuntime) {
      // A live guide turn or scenario has already verified its selection before reaching this point.
      creationRuntime = options.guideRuntime
    }

    const activeAssistantNames = new Set(
      catalog.assistants.filter(a => a.archived !== true).map(a => String(asObject(a.settings).name ?? '').trim().toLowerCase()),
    )
    const activeChannelNames = new Set(
      catalog.channels.filter(c => c.archived !== true).map(c => String(asObject(c.settings).name ?? '').trim().toLowerCase()),
    )
    const activeFolderNames = new Set(
      catalog.folders.map(f => String(f.name ?? '').trim().toLowerCase()),
    )
    const activeChannelById = new Map(catalog.channels.filter(c => c.archived !== true).map(c => [String(c.id), c]))
    const activeFolderById = new Map(catalog.folders.map(f => [String(f.id), f]))

    const batchCreatedAssistants = new Map<string, { name: string, opIndex: number }>()
    const batchCreatedFolders = new Map<string, { name: string, opIndex: number }>()
    const occupiedAvatars = [...this.occupiedAvatars(catalog)]

    const normalizedOps: SetupOperation[] = []
    const riskWarnings: string[] = []
    const advisoryNotes: string[] = []
    const inFlightTargets: string[] = []

    let runtimeProbe: ReturnType<typeof probeAvailableRuntimes> | undefined
    const validateRuntime = async (rt: SetupRuntime | undefined, idx: number): Promise<SetupRuntime> => {
      runtimeProbe ??= probeAvailableRuntimes(this.store.directory)
      const runtimes = await runtimeProbe
      const effective = rt ?? runtimes.defaultRuntime
      const port = getDefaultAgentRuntimeRegistry().get(effective.host)
      if (port?.setupProbePolicy === 'idleSelectedModel') {
        throw new WorkbenchError('INVALID_INPUT', `请在「用对话搭建」顶部或对应频道席位选择 ${port.displayName} 的服务商和模型。`, 400)
      }
      const hostInfo = runtimes.hosts.find(h => h.host === effective.host)
      if (!hostInfo) {
        throw new WorkbenchError('INVALID_INPUT', `子操作 #${idx + 1}：不支持的宿主「${effective.host}」。`, 400)
      }
      if (!hostInfo.available) {
        advisoryNotes.push(`子操作 #${idx + 1} 所选宿主「${effective.host}」当前尚未登录或未就绪（仍可先保存配置，待宿主就绪后再使用）。`)
        return effective
      }
      if (effective.model) {
        const matched = hostInfo.models.find(m => m.provider === effective.model!.provider && m.id === effective.model!.id)
        if (!matched) {
          const sample = hostInfo.models.slice(0, 6).map(m => `${m.provider}/${m.id}`).join('、')
          throw new WorkbenchError(
            'INVALID_INPUT',
            `子操作 #${idx + 1}：宿主 ${effective.host} 不提供模型 ${effective.model.provider}/${effective.model.id}。合法候选：${sample || '留空继承默认模型'}。`,
            400,
          )
        }
      }
      return effective
    }

    const validateSkills = validateSelection.bind(null, discoveredSkills)
    const skillVersions = (ids: string[]) => Object.fromEntries(ids.map(id=>[id,discoveredSkills.get(id)!.fingerprint]))

    const validateProjectFolders = (rules: Array<{ projectId: string, mode: 'default' | 'selected' | 'blocked', directories: string[] }>, idx: number) => {
      for (const rule of rules) {
        const project = visibleProjects.get(rule.projectId)
        if (!project) {
          throw new WorkbenchError('FORBIDDEN', `子操作 #${idx + 1}：工程「${rule.projectId}」不存在、已停用或当前账号无 view 权。`, 403)
        }
        if (rule.mode === 'selected') {
          const rootPath = getRoot(project)
          for (const dir of rule.directories) {
            const clean = dir.trim().replace(/^\/+|\/+$/g, '')
            const segs = clean.split('/')
            if (!clean || clean.includes('\\') || clean.includes('\0') || segs.some(s => !s || s === '.' || s === '..' || isProtectedFileName(s))) {
              throw new WorkbenchError('UNSAFE_PATH', `子操作 #${idx + 1}：工程目录路径不安全或属于受保护路径：${dir}`, 400)
            }
            const abs = join(rootPath, clean)
            if (!existsSync(abs) || !lstatSync(abs).isDirectory()) {
              throw new WorkbenchError('INVALID_INPUT', `子操作 #${idx + 1}：工程 ${rule.projectId} 中不存在目录「${clean}」。`, 400)
            }
          }
        }
      }
    }

    const validateCoordinator = (key: string) => {
      if (key.startsWith('id:')) {
        const id = key.slice(3)
        checkCoordinator([id], id, activeAssistantById.get(id),
          parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, id)).delegation.canDelegate, this.store.directory)
        return
      }
      const name = key.slice(5)
      const created = normalizedOps.find(op => op.kind === 'create_assistant' && op.name.toLowerCase() === name)
      checkCoordinator([key], key, { settings: created }, true, this.store.directory)
    }
    const validateFolderRef = (folderId: string | null | undefined, folderName: string | undefined, idx: number) => {
      if (folderId !== undefined && folderId !== null) {
        if (!activeFolderById.has(folderId)) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${idx + 1}：引用的文件夹 ID「${folderId}」不存在。`, 400)
        }
      }
      if (folderName !== undefined) {
        if (!batchCreatedFolders.has(folderName.toLowerCase())) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${idx + 1}：按名引用的新文件夹「${folderName}」必须在同批次前序 create_folder 中先创建（已有文件夹请改用稳定 folderId）。`, 400)
        }
      }
    }

    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i]!
      scanOperationSecrets(op, i)

      if (op.kind === 'create_folder') {
        const lower = op.name.toLowerCase()
        if (activeFolderNames.has(lower) || batchCreatedFolders.has(lower)) {
          throw new WorkbenchError('CONFLICT', `子操作 #${i + 1}：文件夹名称「${op.name}」与现有在用文件夹或同批次新建文件夹重名，请更换名称。`, 409)
        }
        batchCreatedFolders.set(lower, { name: op.name, opIndex: i })
        normalizedOps.push(op)
        continue
      }

      if (op.kind === 'create_assistant') {
        const lower = op.name.toLowerCase()
        if (activeAssistantNames.has(lower) || batchCreatedAssistants.has(lower)) {
          throw new WorkbenchError('CONFLICT', `子操作 #${i + 1}：助手名称「${op.name}」与在用助手或同批次新建助手重名，请使用唯一名称。`, 409)
        }
        const effectiveRuntime = seats.get(op.scenarioId ?? '') ?? creationRuntime ?? await validateRuntime(op.runtime, i)
        const skillScope = op.projectBindingId ?? op.skillProjectId ?? null
        if (skillScope && !visibleProjects.has(skillScope)) throw new WorkbenchError('FORBIDDEN','无法使用该工程来源。',403)
        const implicit = !Object.hasOwn((rawInput as { operations: object[] }).operations[i]!, 'skills')
        const { refs, pending, defaultSelectionDigest } = creationSelection(
          op, implicit || !!options.scenarioCreation, bundleCatalog, discoveredSkills,
          options.guideProposal ? op.defaultSelectionDigest : undefined, !!options.scenarioCreation,
        )
        const resolvedSkills = validateSkills(refs,i,op.profile,skillScope,op.skillVersions)
        if (op.projectBindingId && !visibleProjects.has(op.projectBindingId)) {
          throw new WorkbenchError('FORBIDDEN', `子操作 #${i + 1}：工程「${op.projectBindingId}」不存在、已停用或当前账号无 view 权。`, 403)
        }
        validateProjectFolders(op.projectFolders, i)
        validateFolderRef(op.folderId, op.folderName, i)

        // FR-02.4: Auto-select deduplicated avatar (degrades cleanly when all 48 occupied)
        const chosenAvatar = op.avatar && isBotAvatar(op.avatar)
          ? op.avatar
          : chooseBotAvatar(occupiedAvatars, `proposal:${op.name}:${i}`)
        occupiedAvatars.push(chosenAvatar)

        if (op.permission !== 'readOnly' && (op.scenarioId === 'channel-coordinator' || op.profile === 'review')) {
          throw new WorkbenchError('FORBIDDEN', op.name + '：此角色仅限只读。',403)
        }
        if (op.permission !== 'readOnly') {
          const project = op.projectBindingId && visibleProjects.get(op.projectBindingId)
          const scope = project ? ' · ' + project.name : ''
          const action = op.permission === 'fullAccess' ? '有效工作区内可直接写入' : '首次写入前询问'
          riskWarnings.push(`新建助手「${op.name}」${scope} · ${botPermissionLabels[op.permission]}，${action}。`)
        }
        if (op.projectFolders.length > 0) {
          riskWarnings.push(`新建助手「${op.name}」预设了 ${op.projectFolders.length} 项工程目录范围（落盘时将统一保持「待核对关闭」，需人工在规则→文件夹核对后手动启用）。`)
        }
        batchCreatedAssistants.set(lower, { name: op.name, opIndex: i })
        normalizedOps.push({
          ...op,
          avatar: chosenAvatar,
          runtime: effectiveRuntime,
          defaultSelectionDigest,
          skills: resolvedSkills, skillVersions: skillVersions(resolvedSkills), manualSkills: resolvedSkills.filter(id=>discoveredSkills.get(id)?.manualOnly), pendingSkills: [...pending],
        })
        continue
      }

      if (op.kind === 'update_assistant') {
        const existing = activeAssistantById.get(op.assistantId)
        if (!existing) {
          throw new WorkbenchError('NOT_FOUND', `子操作 #${i + 1}：目标在用助手 ID「${op.assistantId}」不存在或已归档。`, 404)
        }
        const existingSettings = asObject(existing.settings)
        const existingName = String(existingSettings.name ?? op.assistantId)
        const existingOpts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, op.assistantId))
        targetRevisions[`assistant:${op.assistantId}`] = Number(existing.version ?? 0)
        targetRevisions[`assistantOptions:${op.assistantId}`] = existingOpts.revision

        if (op.name && op.name.trim().toLowerCase() !== existingName.trim().toLowerCase()) {
          const lower = op.name.trim().toLowerCase()
          if (activeAssistantNames.has(lower) || batchCreatedAssistants.has(lower)) {
            throw new WorkbenchError('CONFLICT', `子操作 #${i + 1}：改名目标「${op.name}」与其他在用助手重名。`, 409)
          }
        }
        const targetProfile = op.profile ?? String(existingSettings.profile ?? 'custom')
        const targetPort = op.runtime && getDefaultAgentRuntimeRegistry().get(op.runtime.host)
        if (targetPort?.setupProbePolicy === 'idleSelectedModel') {
          throw new WorkbenchError('INVALID_INPUT', `请在助手设置中将既有助手改为 ${targetPort.displayName}。`, 400)
        }
        const effectiveRuntime = op.runtime ? await validateRuntime(op.runtime, i) : undefined
        const resolvedEnableSkills = op.enableSkills ? validateSkills(op.enableSkills,i,targetProfile,existingOpts.projectBinding.projectId,op.skillVersions) : undefined
        const resolvedDisableSkills = op.disableSkills?.map(ref => {
          const item = compositionFor(existingOpts,targetProfile).items.find(row => row.name === ref || row.bindings.some(b=>b.id === ref))
          if (!item) throw new WorkbenchError('INVALID_INPUT','仅能停用已分配的技能。')
          return item.name
        })
        if (op.projectFolders) validateProjectFolders(op.projectFolders, i)
        validateFolderRef(op.folderId, op.folderName, i)

        // Risk warnings (pure tightening / pure rename / pure avatar / pure folder move do NOT trigger!)
        if (op.permission === 'requestEdit' && existingOpts.permission === 'readOnly') {
          riskWarnings.push(`助手「${existingName}」权限上限将从「仅只读」放宽为「可申请本轮编辑（requestEdit）」。`)
        }
        if (op.projectFolders && op.projectFolders.length > 0) {
          for (const rule of op.projectFolders) {
            const prev = existingOpts.folders[rule.projectId]
            const isRelaxing = !prev
              || (prev.mode === 'blocked' && rule.mode !== 'blocked')
              || (prev.mode === 'selected' && rule.mode === 'default')
              || (rule.mode === 'selected' && rule.directories.some(d => !prev.directories[d]))
            if (isRelaxing) {
              riskWarnings.push(`助手「${existingName}」将新增或放宽工程 ${rule.projectId} 的目录范围（落盘时统一保持「待核对关闭」，须人工核对启用）。`)
            }
          }
        }
        if (op.instruction !== undefined && op.instruction !== String(existingSettings.instruction ?? '')) {
          riskWarnings.push(`将修改已有助手「${existingName}」的角色指令（修改前自动留存配置历史快照）。`)
        }
        if (op.profile !== undefined && op.profile !== String(existingSettings.profile ?? 'custom')) {
          riskWarnings.push(`将切换已有助手「${existingName}」的 Profile（${String(existingSettings.profile ?? 'custom')} → ${op.profile}）。`)
          if (op.profile === 'review' && (existingOpts.permission !== 'readOnly' || op.permission === 'requestEdit')) advisoryNotes.push(`助手「${existingName}」切换为代码审查（review）角色后，权限将自动收紧为只读（readOnly）。`)
        }
        if (resolvedEnableSkills && resolvedEnableSkills.some(sid => !existingOpts.skills[sid]?.enabled)) {
          riskWarnings.push(`将为已有助手「${existingName}」新启用技能：${resolvedEnableSkills.join('、')}。`)
        }
        if (this.inFlightChecker?.hasAssistantInFlight(op.assistantId)) {
          inFlightTargets.push(`助手「${existingName}」`)
        }
        normalizedOps.push({
          ...op,
          ...(effectiveRuntime ? { runtime: effectiveRuntime } : {}),
          ...(resolvedEnableSkills ? { enableSkills: resolvedEnableSkills, skillVersions: skillVersions(resolvedEnableSkills), manualSkills: resolvedEnableSkills.filter(id=>discoveredSkills.get(id)?.manualOnly) } : {}),
          ...(resolvedDisableSkills ? { disableSkills: resolvedDisableSkills } : {}),
        })
        continue
      }

      if (op.kind === 'create_channel') {
        const lower = op.name.toLowerCase()
        if (activeChannelNames.has(lower) || batchCreatedChannelsCheck(normalizedOps, lower)) {
          throw new WorkbenchError('CONFLICT', `子操作 #${i + 1}：频道名称「${op.name}」与在用频道或同批次新建频道重名。`, 409)
        }
        validateFolderRef(op.folderId, op.folderName, i)
        const resolvedMemberKeys = new Set<string>()
        for (const mid of op.memberIds) {
          if (!activeAssistantById.has(mid)) {
            throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：频道成员助手 ID「${mid}」不存在或已归档。`, 400)
          }
          resolvedMemberKeys.add(`id:${mid}`)
        }
        for (const mName of op.memberNames) {
          const hit = batchCreatedAssistants.get(mName.toLowerCase())
          if (!hit) {
            throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：按名引用的新助手「${mName}」必须在同批次前序 create_assistant 中先创建（已有助手请使用稳定 memberIds）。`, 400)
          }
          resolvedMemberKeys.add(`name:${hit.name.toLowerCase()}`)
        }
        if (resolvedMemberKeys.size === 0) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：新建频道「${op.name}」必须至少包含 1 位成员助手。`, 400)
        }
        let defaultKey: string | null = null
        if (op.defaultAssistantId) defaultKey = `id:${op.defaultAssistantId}`
        else if (op.defaultAssistantName) defaultKey = `name:${op.defaultAssistantName.toLowerCase()}`
        else defaultKey = [...resolvedMemberKeys][0]!

        const hostKey = op.coordinatorId ? 'id:' + op.coordinatorId : op.coordinatorName ? 'name:' + op.coordinatorName.toLowerCase() : defaultKey
        if (op.starterCaseId) {
          const selected = op.suggestedCases.filter(example => example.caseId === op.starterCaseId)
          const recipients = selected[0]?.recipientRefs
          if (selected.length !== 1 || !recipients?.length || new Set(recipients).size !== recipients.length) {
            throw new WorkbenchError('INVALID_INPUT', '起步案例或指定成员已变化，请重新核对。')
          }
        }
        const refs = [...op.unassignedMemberRefs ?? [], ...Object.keys(op.memberProjects ?? {}), ...(op.suggestedCases ?? []).flatMap(c => c.recipientRefs ?? [])]
        if (op.coordinatorId && op.coordinatorName || !resolvedMemberKeys.has(hostKey) ||
            refs.some(ref => !resolvedMemberKeys.has(ref.startsWith('name:') ? ref.toLowerCase() : ref.startsWith('id:') ? ref : 'id:' + ref))) {
          throw new WorkbenchError('INVALID_INPUT', '协调员、工程和案例收件人必须对应唯一的频道成员。')
        }
        validateCoordinator(hostKey)
        if ([op.mainProjectId, ...Object.values(op.memberProjects ?? {})].some(pid => pid && !visibleProjects.has(pid))) {
          throw new WorkbenchError('FORBIDDEN','所选频道工程不可用，请重新选择。',403)
        }
        if (!resolvedMemberKeys.has(defaultKey)) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：频道「${op.name}」的默认接手助手必须属于频道成员列表。`, 400)
        }
        normalizedOps.push({
          ...op,
          ...(op.defaultAssistantId || op.defaultAssistantName
            ? {}
            : op.memberIds[0]
              ? { defaultAssistantId: op.memberIds[0] }
              : { defaultAssistantName: op.memberNames[0] }),
        })
        continue
      }

      if (op.kind === 'update_channel') {
        const existing = activeChannelById.get(op.channelId)
        if (!existing) {
          throw new WorkbenchError('NOT_FOUND', `子操作 #${i + 1}：目标在用频道 ID「${op.channelId}」不存在或已归档。`, 404)
        }
        const existingSettings = asObject(existing.settings)
        const existingName = String(existingSettings.name ?? op.channelId)
        targetRevisions[`channel:${op.channelId}`] = Number(existing.version ?? 0)
        validateFolderRef(op.folderId, op.folderName, i)

        const currentMembers = Array.isArray(existingSettings.memberIds) ? existingSettings.memberIds.map(String) : []
        const removedSet = new Set(op.removeMemberIds ?? [])
        const nextMemberKeys = new Set<string>(currentMembers.filter(m => !removedSet.has(m)).map(m => `id:${m}`))
        for (const mid of op.addMemberIds ?? []) {
          if (!activeAssistantById.has(mid)) {
            throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：新增频道成员 ID「${mid}」不存在或已归档。`, 400)
          }
          nextMemberKeys.add(`id:${mid}`)
        }
        for (const mName of op.addMemberNames ?? []) {
          const hit = batchCreatedAssistants.get(mName.toLowerCase())
          if (!hit) {
            throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：按名引用的新成员「${mName}」未在同批前序创建。`, 400)
          }
          nextMemberKeys.add(`name:${hit.name.toLowerCase()}`)
        }
        if (nextMemberKeys.size === 0) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：频道「${existingName}」修改后至少须保留 1 位在用成员。`, 400)
        }
        const nextDefaultKey = op.defaultAssistantId
          ? `id:${op.defaultAssistantId}`
          : op.defaultAssistantName
            ? `name:${op.defaultAssistantName.toLowerCase()}`
            : `id:${String(existingSettings.defaultAssistantId ?? '')}`
        const hostKey = op.coordinatorName ? 'name:' + op.coordinatorName.toLowerCase() :
          'id:' + String(op.coordinatorId ?? existingSettings.coordinatorId ?? existingSettings.defaultAssistantId)
        if (op.coordinatorId && op.coordinatorName || !nextMemberKeys.has(hostKey) ||
            Object.values(op.memberProjects ?? {}).some(pid => !visibleProjects.has(pid))) {
          throw new WorkbenchError('INVALID_INPUT', '请核对频道协调员与成员工程，移除原协调员须明确指定接替者。')
        }
        validateCoordinator(hostKey)
        assertAssignedCoordinator(hostKey.startsWith('id:') && memberUnassigned(existingSettings, hostKey.slice(3)) &&
          !op.memberProjects?.[hostKey] && !op.memberProjects?.[hostKey.slice(3)])
        if (op.coordinatorName || op.coordinatorId || op.memberProjects) riskWarnings.push('将变更频道分工，仅新事项使用新协调员。')
        if (!nextMemberKeys.has(nextDefaultKey)) {
          throw new WorkbenchError('INVALID_INPUT', `子操作 #${i + 1}：频道「${existingName}」修改后的默认助手不在有效成员中，请同步指定新默认助手。`, 400)
        }

        if ((op.removeMemberIds?.length ?? 0) > 0 && op.removeMemberIds!.some(id => currentMembers.includes(id))) {
          riskWarnings.push(`将从频道「${existingName}」移除成员，受影响草稿的 @点名与待发送编辑授权将作废。`)
        }
        if (
          (op.defaultAssistantId && op.defaultAssistantId !== String(existingSettings.defaultAssistantId ?? ''))
          || Boolean(op.defaultAssistantName)
        ) {
          riskWarnings.push(`将更换频道「${existingName}」的默认接手助手。`)
        }
        if (op.instruction !== undefined && op.instruction !== String(existingSettings.instruction ?? '')) {
          riskWarnings.push(`将改写频道「${existingName}」的频道指令（修改前自动留存配置历史快照）。`)
        }
        if (this.inFlightChecker?.hasChannelInFlight(op.channelId)) {
          inFlightTargets.push(`频道「${existingName}」`)
        }
        normalizedOps.push(op)
      }
    }

    return {
      summary: templateSummary ?? summary,
      operations: normalizedOps,
      riskWarnings,
      requiresRiskAck: riskWarnings.length > 0,
      advisoryNotes,
      inFlightNotice: inFlightTargets.length
        ? `${[...new Set(inFlightTargets)].join('、')}当前存在在途轮次，需待其结束后方可点击应用。`
        : null,
      targetRevisions,
    }
  }

  /** Persist a dry-run validated setup proposal inside a conversation round (`FR-02.4`). */
  async createProposal(
    params: {
      conversationId: string
      jobId: string
      scenarioRequest?: StoredBotSetupProposal['scenarioRequest']
      reusedRevisions?: Record<string, number>
      rawInput: unknown
      actor?: SetupActorContext
      shapingOnlyAssistantId?: string | null
    } & (
      | { sessionKind: 'setup_guide', guideRuntime: SetupRuntime }
      | { sessionKind: 'conversation' }
    ),
  ): Promise<StoredBotSetupProposal> {
    const dryRun = await this.dryRunProposal(params.rawInput, {
      actor: params.actor,
      shapingOnlyAssistantId: params.shapingOnlyAssistantId,
      scenarioCreation: !!params.scenarioRequest,
      perSeat: params.scenarioRequest?.perSeat,
      channelTemplateId: params.scenarioRequest?.channelTemplateId, reusedRevisions: params.reusedRevisions,
      guideRuntime: params.sessionKind === 'setup_guide' ? params.guideRuntime : undefined,
    })
    if (params.sessionKind === 'setup_guide') {
      const session = this.setupRepo.findGuide(params.conversationId)
      if (!session || session.status === 'cleared') {
        throw new WorkbenchError('CONCURRENT_CHANGE', '搭建会话已切换，请在当前会话中重试。', 409)
      }
    }
    const now = new Date().toISOString()
    if (params.scenarioRequest?.key && this.setupRepo.listProposalsForConversation(params.conversationId)
      .some(p => p.scenarioRequest?.key === params.scenarioRequest?.key)) {
      throw new WorkbenchError('CONCURRENT_CHANGE','创建请求已受理，请核对原请求。',409)
    }
    const proposal: StoredBotSetupProposal = {
      scenarioRequest: params.scenarioRequest,
      id: newId(),
      conversationId: params.conversationId,
      jobId: params.jobId,
      sessionKind: params.sessionKind,
      status: 'pending',
      summary: dryRun.summary,
      operations: dryRun.operations,
      riskWarnings: dryRun.riskWarnings,
      requiresRiskAck: dryRun.requiresRiskAck,
      advisoryNotes: dryRun.advisoryNotes,
      inFlightNotice: dryRun.inFlightNotice,
      targetRevisions: dryRun.targetRevisions,
      staleReasons: [],
      staleUnrecoverable: false,
      appliedIdempotencyKey: null,
      appliedAt: null,
      appliedEntities: [],
      requireNewChatHint: false,
      dismissFeedback: null,
      dismissedAt: null,
      receiptSyncState: 'none',
      receiptId: null,
      createdAt: now,
      updatedAt: now,
    }
    this.setupRepo.saveProposal(proposal)
    this.onChanged?.()
    return proposal
  }

  listProposalsForConversation(conversationId: string): StoredBotSetupProposal[] {
    const catalog = this.loadCatalog()
    const assistantById = new Map(catalog.assistants.map(a => [String(a.id), a]))
    const channelById = new Map(catalog.channels.map(c => [String(c.id), c]))
    return this.setupRepo.listProposalsForConversation(conversationId)
      .map(p => ({
        ...p,
        // FR-03.3: Annotate applied objects if later archived or deleted without ever reopening creation
        appliedEntities: p.appliedEntities.map(ent => {
          if (ent.kind === 'assistant') {
            const cur = assistantById.get(ent.id)
            const lifecycleState = !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active'
            return { ...ent, lifecycleState } as AppliedSetupEntity & { lifecycleState: string }
          }
          if (ent.kind === 'channel') {
            const cur = channelById.get(ent.id)
            const lifecycleState = !cur ? 'deleted' : cur.archived === true ? 'archived' : 'active'
            return { ...ent, lifecycleState } as AppliedSetupEntity & { lifecycleState: string }
          }
          return ent
        }),
      }))
  }

  listReceiptsForConversation(conversationId: string): StoredBotSetupReceipt[] {
    return this.setupRepo.listReceiptsForConversation(conversationId)
  }

  getProposal(proposalId: string): StoredBotSetupProposal {
    const p = this.setupRepo.findProposal(opaqueId.parse(proposalId))
    if (!p) throw new WorkbenchError('NOT_FOUND', '找不到指定的配置提案卡。', 404)
    return p
  }

  /**
   * FR-03.3: Dual-path atomic apply (Path A one-click & Path B tweaked form/drawer) sharing `proposalId` & `idempotencyKey`.
   * Enforces TOCTOU revision re-check, 5-state in-flight conflict check, preset folder review guardrail,
   * grant invalidation, config snapshot append, and ZERO automatic model execution.
   */
  applyProposal(proposalId: string, body: unknown, actor: SetupActorContext = {}) {
    return this.projects.serial('proposal:' + proposalId, () => this.applyOnce(proposalId, body, actor))
  }

  private async applyOnce(
    proposalId: string,
    body: unknown,
    actor: SetupActorContext = {},
  ): Promise<{
    proposal: StoredBotSetupProposal
    appliedEntities: AppliedSetupEntity[]
    idempotentReplay: boolean
    requireNewChatHint: boolean
  }> {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止应用配置提案卡。', 403)
    }
    const input = z.object({
      idempotencyKey: z.string().trim().min(1).max(128).optional(),
      riskAcknowledged: z.boolean().optional().default(false),
      operationsOverride: z.array(setupOperationSchema).max(MAX_PROPOSAL_OPS).optional(),
    }).parse(body ?? {})

    const proposal = this.getProposal(proposalId)
    const preview = proposal.scenarioRequest?.prototypePreview
    if (preview && (!actor.canGrantPrototypePreview || input.operationsOverride)) {
      throw new WorkbenchError('FORBIDDEN', '本地原型预览须在本机工作台按原选成员与工程应用。请回到场景创建重新选择。', 403)
    }
    const idempotencyKey = input.idempotencyKey ?? `apply_${proposal.id}`

    const overrideDigest = input.operationsOverride && sha256(JSON.stringify(input.operationsOverride))
    if (proposal.status === 'applied') {
      if (proposal.appliedIdempotencyKey === idempotencyKey && proposal.appliedOverrideDigest === overrideDigest) {
        await actor.checkReplay?.(proposal.operations)
        return {
          proposal,
          appliedEntities: proposal.appliedEntities,
          idempotentReplay: true,
          requireNewChatHint: proposal.requireNewChatHint,
        }
      }
      throw new WorkbenchError(
        'CONFLICT',
        '该配置提案已由其他端或先前请求应用，请查看已落盘对象（绝不重复创建）。',
        409,
        { status: 'applied', proposalId: proposal.id },
      )
    }
    if (proposal.status === 'dismissed') {
      throw new WorkbenchError('CONFLICT', '该配置提案已「暂不采用」或作废，不可再应用。', 409)
    }
    if (input.operationsOverride && input.operationsOverride.length === 0) {
      throw new WorkbenchError('INVALID_INPUT', '请至少保留 1 项配置子操作，或改用「暂不采用」。', 400)
    }
    if (proposal.status === 'stale' && proposal.staleUnrecoverable && !input.operationsOverride) {
      throw new WorkbenchError('CONFLICT', '该提案唯一目标已被归档或删除，无法修复应用，请点击「暂不采用」关闭卡片。', 409)
    }

    const effectiveOperations = input.operationsOverride ?? proposal.operations

    // TOCTOU revision & existence re-check BEFORE applying (only when applying original ops or unmodified target refs)
    const catalog = this.loadCatalog()
    const staleReasons: string[] = []
    let unrecoverable = false
    for (let i = 0; i < effectiveOperations.length; i += 1) {
      const op = effectiveOperations[i]!
      if (op.kind === 'update_assistant') {
        const cur = catalog.assistants.find(a => String(a.id) === op.assistantId)
        if (!cur || cur.archived === true) {
          staleReasons.push(`子操作 #${i + 1}：目标助手「${op.assistantId}」已被归档或删除。`)
          if (effectiveOperations.length === 1) unrecoverable = true
        } else if (!input.operationsOverride) {
          const expectedVer = proposal.targetRevisions[`assistant:${op.assistantId}`]
          const expectedOptsRev = proposal.targetRevisions[`assistantOptions:${op.assistantId}`]
          const curOpts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, op.assistantId))
          if (expectedVer !== undefined && Number(cur.version ?? 0) !== expectedVer) {
            staleReasons.push(`子操作 #${i + 1}：助手「${String(asObject(cur.settings).name ?? op.assistantId)}」配置已被修改（修订冲突）。`)
          } else if (expectedOptsRev !== undefined && curOpts.revision !== expectedOptsRev) {
            staleReasons.push(`子操作 #${i + 1}：助手「${String(asObject(cur.settings).name ?? op.assistantId)}」权限/技能/目录设置已被修改。`)
          }
        }
      } else if (op.kind === 'update_channel') {
        const cur = catalog.channels.find(c => String(c.id) === op.channelId)
        if (!cur || cur.archived === true) {
          staleReasons.push(`子操作 #${i + 1}：目标频道「${op.channelId}」已被归档或删除。`)
          if (effectiveOperations.length === 1) unrecoverable = true
        } else if (!input.operationsOverride) {
          const expectedVer = proposal.targetRevisions[`channel:${op.channelId}`]
          if (expectedVer !== undefined && Number(cur.version ?? 0) !== expectedVer) {
            staleReasons.push(`子操作 #${i + 1}：频道「${String(asObject(cur.settings).name ?? op.channelId)}」配置已被修改（修订冲突）。`)
          }
        }
      }
    }

    if (staleReasons.length > 0) {
      const staleUpdated: StoredBotSetupProposal = {
        ...proposal,
        status: 'stale',
        staleReasons,
        staleUnrecoverable: unrecoverable,
        updatedAt: new Date().toISOString(),
      }
      this.setupRepo.saveProposal(staleUpdated)
      this.onChanged?.()
      throw new WorkbenchError('CONCURRENT_CHANGE', `提案已过期需微调：${staleReasons.join('；')}`, 409)
    }

    // Model discovery can outlive the open card or a simultaneous edit in another window.
    const cardChanged = () => {
      const latest = this.getProposal(proposal.id)
      return latest.status !== proposal.status || latest.updatedAt !== proposal.updatedAt
    }
    // Re-run full dry-run validation on effectiveOperations (TOCTOU names, folders, projects, skills, secrets)
    let dryRun: Awaited<ReturnType<BotConversationalSetupService['dryRunProposal']>>
    try {
      dryRun = await this.dryRunProposal(
        { summary: proposal.summary, operations: effectiveOperations },
        { actor, guideProposal: proposal },
      )
    } catch (err) {
      if (err instanceof WorkbenchError && (err.status === 409 || err.status === 404 || err.status === 403 || err.status === 400)) {
        // A restricted session or a rejected draft edit must not invalidate the original proposal.
        if (err.status !== 403 && !input.operationsOverride && !cardChanged()) {
          const staleUpdated: StoredBotSetupProposal = {
            ...proposal,
            status: 'stale',
            staleReasons: [err.message],
            staleUnrecoverable: false,
            updatedAt: new Date().toISOString(),
          }
          this.setupRepo.saveProposal(staleUpdated)
          this.onChanged?.()
        }
      }
      throw err
    }

    if (dryRun.requiresRiskAck && !input.riskAcknowledged) {
      throw new WorkbenchError(
        'CONFLICT',
        '该提案包含敏感权限、工程目录或指令/成员变更，须先勾选「我已核对以上权限/范围变更风险」后方可应用。',
        409,
      )
    }

    const revisions = new Map<string, number>()
    if (proposal.scenarioRequest?.channelTemplateId) {
      for (const [key, rev] of Object.entries(dryRun.targetRevisions)) {
        if (key.startsWith('assistantOptions:')) revisions.set(key.slice('assistantOptions:'.length), rev)
      }
    }
    const assertCurrent = () => {
      if (cardChanged() || this.loadCatalog().version !== catalog.version ||
          [...revisions].some(([id, rev]) => parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, id)).revision !== rev)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '提案或助手目录已变化，请刷新后再核对。', 409)
      }
      // Precise 5-state in-flight round check (FR-03.3)
      for (const op of dryRun.operations) {
        if (op.kind === 'update_assistant') {
          const isPureAvatarOnly = Boolean(op.avatar)
            && op.name === undefined && op.title === undefined && op.profile === undefined
            && op.instruction === undefined && op.runtime === undefined
            && op.enableSkills === undefined && op.disableSkills === undefined
            && op.permission === undefined && op.projectFolders === undefined
            && op.folderId === undefined && op.folderName === undefined
          if (!isPureAvatarOnly && this.inFlightChecker?.hasAssistantInFlight(op.assistantId)) {
            throw new WorkbenchError(
              'CONFLICT',
              `目标助手（${op.assistantId}）当前在单聊、频道或工程交付中存在未终态在途轮次，请待其结束后再应用提案。`,
              409,
            )
          }
        } else if (op.kind === 'update_channel') {
          // Only channel's own conversations block channel update (NOT member busy in another solo chat!)
          if (this.inFlightChecker?.hasChannelInFlight(op.channelId)) {
            throw new WorkbenchError(
              'CONFLICT',
              `目标频道（${op.channelId}）当前存在未终态在途轮次，请待本轮结束后再应用提案。`,
              409,
            )
          }
        }
      }
    }
    assertCurrent()
    // Collect only resolved bindings and channel overrides. skillProjectId is a lookup scope.
    const bindings = new Map<ModelRow, string>()
    const targets = new Set<string>()

    const now = new Date().toISOString()
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    const createdFolderIdsByName = new Map<string, string>()
    const createdAssistantIdsByName = new Map<string, string>()
    const discoveredSkills = this.discoverVisibleSkillsMap(actor.allowedProjectIds,this.skillTargets(dryRun.operations))
    const appliedEntities: AppliedSetupEntity[] = []
    const affectedAssistantIds = new Set<string>()
    const channelMemberUpdates = new Map<string, { removed: Set<string>, defaultChanged: boolean }>()
    let requireNewChatHint = false

    const resolveFolderId = (folderId?: string | null, folderName?: string): string | null | undefined => {
      if (folderName !== undefined) return createdFolderIdsByName.get(folderName.toLowerCase()) ?? null
      return folderId
    }

    const resolveBatchAssistantId = (id?: string, name?: string): string => {
      if (id) return id
      if (name) {
        const hit = createdAssistantIdsByName.get(name.toLowerCase())
        if (hit) return hit
      }
      throw new WorkbenchError('INVALID_INPUT', '无法解析通道或成员助手引用。')
    }

    for (let i = 0; i < dryRun.operations.length; i += 1) {
      const op = dryRun.operations[i]!
      if (op.kind === 'create_folder') {
        const fid = newId()
        catalog.folders.push({ id: fid, name: op.name, collapsed: false })
        createdFolderIdsByName.set(op.name.toLowerCase(), fid)
        appliedEntities.push({ opIndex: i, kind: 'folder', action: 'created', id: fid, name: op.name, conversationId: null })
        continue
      }

      if (op.kind === 'create_assistant') {
        const aid = newId()
        const fid = resolveFolderId(op.folderId, op.folderName) ?? null
        const rt = op.runtime
        if (!rt) throw new WorkbenchError('INVALID_INPUT', '新助手缺少 Agent 设置，请重新生成提案。', 400)
        const conv = freshConversation(aid, '新话题', rt)
        conv.runOverrides = []
        if (op.projectBindingId) bindings.set(conv, op.projectBindingId)
        const guiControl = defaultAssistantGuiControlConfig()
        if (preview && !proposal.scenarioRequest?.perSeat && op.projectBindingId && ['spec','test','frontend'].includes(op.profile)) {
          guiControl.allowProjectPrototypePreview = true
        }
        conv.guiControl = deriveDefaultConversationGuiControlConfig(guiControl)
        const convId = String(conv.id)
        if (op.suggestedPrompts && op.suggestedPrompts.length > 0) {
          conv.suggestedPrompts = op.suggestedPrompts
        }
        if (op.suggestedCases && op.suggestedCases.length > 0) {
          conv.suggestedCases = op.suggestedCases
        }
        records.push({ kind: BOT_CONVERSATION_KIND, id: convId, payload: conv })

        const group = emptyComposition()
        const scope = op.projectBindingId ?? op.skillProjectId ?? null
        if (op.defaultSelectionDigest) creationSelection(op, false, this.bundleProfiles?.cachedCatalogSync(), discoveredSkills, op.defaultSelectionDigest)
        for (const sid of op.skills) {
          const row = discoveredSkills.get(sid)
          if (!row || op.skillVersions?.[sid] !== row.fingerprint) throw new WorkbenchError('CONFLICT','技能来源已变化，请重新预览。',409)
          bindSkill(group,row.name,scope,row,true,op.defaultSelectionDigest ? 'template' : 'user')
        }
        for (const name of op.pendingSkills ?? []) bindSkill(group,name,scope,undefined,true,'template')
        // FR-03.2 / FR-25 Guardrail: ALL project folders preset via conversational proposal MUST land as review=true (待核对关闭)!
        const foldersRecord: Record<string, { mode: 'default' | 'selected' | 'blocked', directories: Record<string, unknown>, review: boolean }> = {}
        for (const rule of op.projectFolders ?? []) {
          const dirs: Record<string, unknown> = {}
          if (rule.mode === 'selected') {
            for (const d of rule.directories) dirs[d.trim().replace(/^\/+|\/+$/g, '')] = true
          }
          foldersRecord[rule.projectId] = {
            mode: rule.mode,
            directories: dirs,
            review: true,
          }
        }
        records.push({
          kind: BOT_OPTIONS_KIND,
          id: aid,
          payload: {
            revision: 0,
            memoryEnabled: op.scenarioId !== 'channel-coordinator',
            memories: [],
            guiControl,
            permission: op.scenarioId === 'channel-coordinator' ? 'readOnly' : op.permission ?? 'readOnly',
            ...(op.projectBindingId ? { projectBinding: { enabled: true, projectId: op.projectBindingId } } : {}),
            includeGlobalSkills: false, includeBundleSkills: false,
            skillComposition: group, skills: legacyChoices(group),
            folders: foldersRecord,
          },
        })
        catalog.assistants.push({
          id: aid,
          version: 0,
          folderId: fid,
          settings: {
            name: op.name,
            title: op.title ?? '',
            profile: op.profile ?? 'custom',
            scenarioId: op.scenarioId,
            avatar: op.avatar,
            instruction: op.instruction ?? '',
            runtime: rt,
          },
          archived: false,
          ...(op.suggestedPrompts?.length ? { suggestedPrompts: op.suggestedPrompts } : {}),
          ...(op.suggestedCases?.length ? { suggestedCases: op.suggestedCases } : {}),
        })
        createdAssistantIdsByName.set(op.name.toLowerCase(), aid)
        appliedEntities.push({ opIndex: i, kind: 'assistant', action: 'created', id: aid, name: op.name, conversationId: convId })
        continue
      }

      if (op.kind === 'update_assistant') {
        const idx = catalog.assistants.findIndex(a => String(a.id) === op.assistantId)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', `助手 ${op.assistantId} 不存在。`, 404)
        const existing = catalog.assistants[idx]!
        const existingSettings = asObject(existing.settings)
        const existingOpts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, op.assistantId))
        revisions.set(op.assistantId, existingOpts.revision)
        const isPureAvatarOnly = Boolean(op.avatar)
          && op.name === undefined && op.title === undefined && op.profile === undefined
          && op.instruction === undefined && op.runtime === undefined
          && op.enableSkills === undefined && op.disableSkills === undefined
          && op.permission === undefined && op.projectFolders === undefined
          && op.folderId === undefined && op.folderName === undefined

        if (!isPureAvatarOnly) {
          // FR-06.1: Record immutable pre-change config snapshot (source='proposal', never merged)
          const snapRecord = this.prepareSnapshotRecord('assistant', op.assistantId, existing, existingOpts, 'proposal', `应用对话提案：${proposal.summary}`)
          records.push(...snapRecord)
          affectedAssistantIds.add(op.assistantId)
        }

        const nextSettings: ModelRow = {
          ...existingSettings,
          ...(op.name !== undefined ? { name: op.name } : {}),
          ...(op.title !== undefined ? { title: op.title } : {}),
          ...(op.profile !== undefined ? { profile: op.profile } : {}),
          ...(op.instruction !== undefined ? { instruction: op.instruction } : {}),
          ...(op.runtime !== undefined ? { runtime: op.runtime } : {}),
          ...(op.avatar !== undefined ? { avatar: op.avatar } : {}),
        }
        const resolvedFolder = resolveFolderId(op.folderId, op.folderName)
        const nextFolderId = resolvedFolder !== undefined ? resolvedFolder : (existing.folderId ?? null)

        catalog.assistants[idx] = {
          ...existing,
          folderId: nextFolderId,
          settings: nextSettings,
          version: isPureAvatarOnly ? Number(existing.version ?? 0) : Number(existing.version ?? 0) + 1,
        }

        let optsChanged = false
        const nextOpts = structuredClone(existingOpts)
        const switchingToReview = op.profile === 'review' && String(existingSettings.profile ?? 'custom') !== 'review'
        const targetPerm = switchingToReview ? 'readOnly' : (op.permission ?? (op.profile === 'review' ? 'readOnly' : undefined))
        if (targetPerm !== undefined && targetPerm !== nextOpts.permission) { nextOpts.permission = targetPerm; optsChanged = true }
        if (op.enableSkills?.length || op.disableSkills?.length) {
          const group = compositionFor(nextOpts,String(existingSettings.profile ?? 'custom'))
          for (const sid of op.enableSkills ?? []) {
            const row = discoveredSkills.get(sid)
            if (!row || op.skillVersions?.[sid] !== row.fingerprint) throw new WorkbenchError('CONFLICT','技能版本已变化。',409)
            bindSkill(group,row.name,nextOpts.projectBinding.projectId,row,true)
          }
          for (const item of group.items) if (op.disableSkills?.includes(item.name)) item.enabled = false
          group.revision++
          nextOpts.skillComposition = group
          nextOpts.skills = legacyChoices(group)
          optsChanged = true
        }
        if (op.projectFolders?.length) {
          for (const rule of op.projectFolders) {
            const dirs: Record<string, unknown> = {}
            if (rule.mode === 'selected') {
              for (const d of rule.directories) dirs[d.trim().replace(/^\/+|\/+$/g, '')] = true
            }
            const prev = nextOpts.folders[rule.projectId]
            const isRelaxing = !prev
              || (prev.mode === 'blocked' && rule.mode !== 'blocked')
              || (prev.mode === 'selected' && rule.mode === 'default')
              || (rule.mode === 'selected' && Object.keys(dirs).some(d => !prev.directories[d]))
            // FR-03.2 guardrail: any added or relaxed folder range MUST land with review=true (待核对关闭)!
            nextOpts.folders[rule.projectId] = {
              mode: rule.mode,
              directories: dirs,
              review: isRelaxing ? true : (prev?.review ?? false),
            }
            optsChanged = true
          }
        }
        if (op.instruction !== undefined && op.instruction !== String(existingSettings.instruction ?? '')) {
          requireNewChatHint = true
        }
        if (optsChanged) {
          nextOpts.revision += 1
          records.push({ kind: BOT_OPTIONS_KIND, id: op.assistantId, payload: nextOpts as unknown as ModelRow })
        }

        const primaryConv = this.directoryRepo.list(BOT_CONVERSATION_KIND).find(c => c.ownerId === op.assistantId && c.archived !== true)
        appliedEntities.push({
          opIndex: i,
          kind: 'assistant',
          action: 'updated',
          id: op.assistantId,
          name: String(nextSettings.name ?? op.assistantId),
          conversationId: primaryConv ? String(primaryConv.id) : null,
        })
        continue
      }

      if (op.kind === 'create_channel') {
        const cid = newId()
        const fid = resolveFolderId(op.folderId, op.folderName) ?? null
        const memberIds = [...new Set([
          ...op.memberIds,
          ...(op.memberNames ?? []).map(n => resolveBatchAssistantId(undefined, n)),
        ])]
        const defaultAssistantId = op.defaultAssistantId ?? (op.defaultAssistantName ? resolveBatchAssistantId(undefined, op.defaultAssistantName) : memberIds[0]!)
        const coordinatorId = op.coordinatorId ?? (op.coordinatorName ? resolveBatchAssistantId(undefined, op.coordinatorName) : defaultAssistantId)
        checkCoordinator(memberIds, coordinatorId, catalog.assistants.find(a => a.id === coordinatorId),
          parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, coordinatorId)).delegation.canDelegate, this.store.directory)
        const resolveSeat = (ref: string) => {
          const id = ref.startsWith('name:') ? resolveBatchAssistantId(undefined, ref.slice(5)) : ref.replace(/^id:/, '')
          if (!memberIds.includes(id)) throw new WorkbenchError('CONFLICT','频道成员已变化，请重新核对。',409)
          return id
        }
        const memberProjects = Object.fromEntries(Object.entries(op.memberProjects ?? {}).map(([key,pid]) => [resolveSeat(key),pid]))
        const unassignedMemberIds = (op.unassignedMemberRefs ?? []).map(resolveSeat)
        const memberPrototypeProjects: Record<string, string> = {}
        if (preview && op.mainProjectId) {
          for (const id of memberIds) {
            const member = catalog.assistants.find(a => a.id === id)
            if (unassignedMemberIds.includes(id) || op.dedicatedCoordinator && id === coordinatorId) continue
            if (['spec','test','frontend'].includes(String(asObject(member?.settings).profile))) {
              memberPrototypeProjects[id] = memberProjects[id] ?? op.mainProjectId
            }
          }
        }
        const memberDuties: Record<string, string> = {}
        for (const [key, duty] of Object.entries(op.memberDuties ?? {})) {
          const resolvedId = createdAssistantIdsByName.get(key.toLowerCase()) ?? key
          if (memberIds.includes(resolvedId)) memberDuties[resolvedId] = duty
        }
        const conv = freshConversation(cid, '话题 1', null)
        if (op.mainProjectId) bindings.set(conv, op.mainProjectId)
        for (const id of Object.values(memberProjects)) targets.add(id)
        const convId = String(conv.id)
        if (op.suggestedPrompts && op.suggestedPrompts.length > 0) {
          conv.suggestedPrompts = op.suggestedPrompts
        }
        if (op.suggestedCases && op.suggestedCases.length > 0) {
          const cases = op.suggestedCases.map(({ recipientRefs, ...example }) => ({
            ...example, recipientIds: recipientRefs?.map(resolveSeat),
          }))
          conv.suggestedCases = cases
          // Only seed the new conversation, in the same transaction as channel creation.
          // Opening an applied proposal or a later topic must never replace an edited draft.
          if (op.starterCaseId) {
            const starter = cases.find(example => example.caseId === op.starterCaseId)
            const ids = starter?.recipientIds
            if (!starter || !ids?.length || new Set(ids).size !== ids.length) {
              throw new WorkbenchError('CONFLICT', '起步案例收件人已变化，请重新核对。', 409)
            }
            conv.draft = {
              ...asObject(conv.draft), text: starter.prompt, recipientIds: ids,
              assistantId: ids.length === 1 ? ids[0] : null, newMatter: true,
            }
          }
        }
        records.push({ kind: BOT_CONVERSATION_KIND, id: convId, payload: conv })
        catalog.channels.push({
          id: cid, version: 0, folderId: fid, currentId: convId,
          ...scenarioHomeRegistration(this.directoryRepo, proposal, op.mainProjectId, memberIds, catalog.assistants),
          ...(op.mainProjectId ? { creationProjectId: op.mainProjectId } : {}),
          settings: {
            name: op.name,
            title: op.title ?? '',
            purpose: op.purpose ?? '',
            expectedDelivery: op.expectedDelivery ?? '',
            instruction: op.instruction ?? '',
            memberIds,
            defaultAssistantId, coordinatorId, memberProjects, unassignedMemberIds, memberProjectDefault: op.memberProjectDefault,
            ...(preview ? { memberPrototypeProjects } : {}),
            channelReadOnly: !!op.channelReadOnly,
            coordinationOnlyIds: memberIds.filter(id => op.dedicatedCoordinator && id === coordinatorId ||
              asObject(catalog.assistants.find(a => a.id === id)?.settings).scenarioId === 'channel-coordinator'),
            memberDuties,
            routing: templateRouting(proposal.scenarioRequest?.channelTemplateId,
              Object.fromEntries(memberIds.map(id => [id, String(asObject(catalog.assistants.find(a => a.id === id)?.settings).profile)])),
              memberDuties),
          },
          archived: false,
          ...(op.suggestedPrompts?.length ? { suggestedPrompts: op.suggestedPrompts } : {}),
          ...(op.suggestedCases?.length ? { suggestedCases: conv.suggestedCases } : {}),
        })
        appliedEntities.push({ opIndex: i, kind: 'channel', action: 'created', id: cid, name: op.name, conversationId: convId })
        continue
      }

      if (op.kind === 'update_channel') {
        const idx = catalog.channels.findIndex(c => String(c.id) === op.channelId)
        if (idx < 0) throw new WorkbenchError('NOT_FOUND', `频道 ${op.channelId} 不存在。`, 404)
        const existing = catalog.channels[idx]!
        const existingSettings = asObject(existing.settings)
        records.push(...this.prepareSnapshotRecord('channel', op.channelId, existing, undefined, 'proposal', `应用对话提案：${proposal.summary}`))

        const currentMembers = Array.isArray(existingSettings.memberIds) ? existingSettings.memberIds.map(String) : []
        const removedSet = new Set(op.removeMemberIds ?? [])
        const addedIds = [
          ...(op.addMemberIds ?? []),
          ...(op.addMemberNames ?? []).map(n => resolveBatchAssistantId(undefined, n)),
        ]
        const nextMembers = [...new Set([...currentMembers.filter(m => !removedSet.has(m)), ...addedIds])]
        const nextDefault = op.defaultAssistantId
          ?? (op.defaultAssistantName ? resolveBatchAssistantId(undefined, op.defaultAssistantName) : String(existingSettings.defaultAssistantId ?? nextMembers[0]!))
        const coordinatorId = op.coordinatorId ?? (op.coordinatorName ? resolveBatchAssistantId(undefined, op.coordinatorName) :
          String(existingSettings.coordinatorId ?? existingSettings.defaultAssistantId))
        checkCoordinator(nextMembers, coordinatorId, catalog.assistants.find(a => a.id === coordinatorId),
          parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, coordinatorId)).delegation.canDelegate, this.store.directory)
        const memberProjects = Object.fromEntries(Object.entries(op.memberProjects ?? asObject(existingSettings.memberProjects))
          .map(([ref, pid]) => [ref.startsWith('name:') ? resolveBatchAssistantId(undefined, ref.slice(5)) : ref.replace(/^id:/, ''), pid] as const)
          .filter(([id]) => nextMembers.includes(id)))
        const nextDuties: Record<string, string> = { ...asObject(existingSettings.memberDuties) as Record<string, string> }
        for (const rem of removedSet) delete nextDuties[rem]
        for (const [key, duty] of Object.entries(op.memberDuties ?? {})) {
          const resolvedId = createdAssistantIdsByName.get(key.toLowerCase()) ?? key
          if (nextMembers.includes(resolvedId)) nextDuties[resolvedId] = duty
        }
        const resolvedFolder = resolveFolderId(op.folderId, op.folderName)
        const nextFolderId = resolvedFolder !== undefined ? resolvedFolder : (existing.folderId ?? null)
        const nextSettings: ModelRow = {
          ...existingSettings,
          ...(op.name !== undefined ? { name: op.name } : {}),
          ...(op.title !== undefined ? { title: op.title } : {}),
          ...(op.purpose !== undefined ? { purpose: op.purpose } : {}),
          ...(op.expectedDelivery !== undefined ? { expectedDelivery: op.expectedDelivery } : {}),
          ...(op.instruction !== undefined ? { instruction: op.instruction } : {}),
          memberIds: nextMembers,
          routing: routingForMembers(existingSettings.routing as ChannelRouting | undefined, nextMembers),
          defaultAssistantId: nextDefault, coordinatorId, memberProjects, ...retainedMemberSettings(existingSettings, nextMembers, memberProjects),
          coordinationOnlyIds: nextMembers.filter(id =>
            (Array.isArray(existingSettings.coordinationOnlyIds) && existingSettings.coordinationOnlyIds.includes(id)) ||
            asObject(catalog.assistants.find(a => a.id === id)?.settings).scenarioId === 'channel-coordinator'),
          memberDuties: nextDuties,
        }
        catalog.channels[idx] = {
          ...existing,
          folderId: nextFolderId,
          settings: nextSettings,
          version: Number(existing.version ?? 0) + 1,
        }
        const actuallyRemoved = new Set(currentMembers.filter(m => !nextMembers.includes(m)))
        const defaultChanged = nextDefault !== String(existingSettings.defaultAssistantId ?? '')
        if (actuallyRemoved.size > 0 || defaultChanged) {
          channelMemberUpdates.set(op.channelId, { removed: actuallyRemoved, defaultChanged })
        }
        appliedEntities.push({
          opIndex: i,
          kind: 'channel',
          action: 'updated',
          id: op.channelId,
          name: String(nextSettings.name ?? op.channelId),
          conversationId: typeof existing.currentId === 'string' ? existing.currentId : null,
        })
      }
    }

    // All seats, cases, skills and permissions have been resolved in memory. Only now may Git change.
    for (const id of bindings.values()) targets.add(id)
    if (targets.size && !this.checkout) throw new WorkbenchError('CONFLICT', '无法核对绑定工程。', 409)
    const checkouts = await actor.prepareProjects?.([...targets], assertCurrent, this.checkout!) ?? new Map<string, ModelRow>()
    if (!actor.prepareProjects) for (const id of targets) checkouts.set(id, await this.checkout!(id))
    assertCurrent()
    if (targets.size && dryRun.operations.some(op => op.kind === 'create_assistant'))
      verifyNewSkillSources(dryRun.operations, this.bundleProfiles?.cachedCatalogSync(),
        this.discoverVisibleSkillsMap(actor.allowedProjectIds, this.skillTargets(dryRun.operations)))
    assertReusedSkills(this.workbench, proposal.scenarioRequest?.reusedSkills, this.bundleProfiles?.cachedCatalogSync(),
      dryRun.operations, new Map(catalog.assistants.map(a => [String(a.id), String(asObject(a.settings).profile ?? 'custom')])))
    for (const [conv, id] of bindings) {
      const checkout = checkouts.get(id)
      if (!checkout || checkout.projectId !== id)
        throw new WorkbenchError('CONFLICT', '工程检出未核实，未创建助手或频道。请重新检查工程。', 409)
      conv.checkout = checkout
    }

    // FR-03.3: Invalidate pending edit grants for affected assistants & stale @mentions for modified channels (preserve drafts!)
    if (affectedAssistantIds.size > 0 || channelMemberUpdates.size > 0) {
      for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
        const cid = String(conv.id)
        const ownerId = String(conv.ownerId ?? '')
        const grant = conv.grant && typeof conv.grant === 'object' && !Array.isArray(conv.grant) ? (conv.grant as ModelRow) : null
        const draft = asObject(conv.draft)
        let dirty = false
        let nextGrant: ModelRow | null = grant
        const nextDraft: ModelRow = { ...draft }

        if (grant && typeof grant.assistantId === 'string' && affectedAssistantIds.has(grant.assistantId)) {
          nextGrant = null
          dirty = true
        }
        const chChange = channelMemberUpdates.get(ownerId)
        if (chChange) {
          if (chChange.removed.size) this.checkWaitingMembers(cid, chChange.removed)
          if (typeof draft.assistantId === 'string' && chChange.removed.has(draft.assistantId)) {
            nextDraft.assistantId = null
            nextDraft.needsRecipient = true
            nextDraft.version = Number(draft.version ?? 0) + 1
            dirty = true
          }
          if (nextGrant && (chChange.defaultChanged || (typeof nextGrant.assistantId === 'string' && chChange.removed.has(nextGrant.assistantId)))) {
            nextGrant = null
            dirty = true
          }
        }
        if (dirty) {
          records.push({
            kind: BOT_CONVERSATION_KIND,
            id: cid,
            payload: {
              ...conv,
              draft: nextDraft,
              grant: nextGrant,
              version: Number(conv.version ?? 0) + 1,
            },
          })
        }
      }
    }

    const appliedProposal: StoredBotSetupProposal = {
      ...proposal,
      status: 'applied',
      summary: dryRun.summary,
      operations: dryRun.operations,
      riskWarnings: dryRun.riskWarnings,
      requiresRiskAck: dryRun.requiresRiskAck,
      staleReasons: [],
      staleUnrecoverable: false,
      appliedIdempotencyKey: idempotencyKey,
      appliedOverrideDigest: overrideDigest,
      appliedAt: now,
      appliedEntities,
      requireNewChatHint,
      updatedAt: now,
    }

    catalog.version += 1
    records.push({ kind: BOT_CATALOG_KIND, id: 'main', payload: catalog })
    records.push({ kind: BOT_SETUP_PROPOSAL_KIND, id: proposal.id, payload: appliedProposal as unknown as ModelRow })
    this.store.commitEffects({ records })
    this.onChanged?.()

    return {
      proposal: appliedProposal,
      appliedEntities,
      idempotentReplay: false,
      requireNewChatHint,
    }
  }

  /**
   * FR-03.4: Dismiss proposal -> writes persistent read-only system receipt record, ZERO model execution!
   */
  dismissProposal(
    proposalId: string,
    body: unknown,
    actor: SetupActorContext = {},
  ): { proposal: StoredBotSetupProposal, receipt: StoredBotSetupReceipt | null } {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止操作配置提案卡。', 403)
    }
    const input = z.object({
      feedback: z.string().trim().max(1000).optional(),
      simulateReceiptFailure: z.boolean().optional(),
    }).parse(body ?? {})

    if (input.feedback) {
      assertNoMemorySecrets('setup-proposal-dismiss-feedback', input.feedback)
    }

    const proposal = this.getProposal(proposalId)
    if (proposal.status === 'applied') {
      throw new WorkbenchError('CONFLICT', '该提案已应用落盘，无法改为「暂不采用」。', 409)
    }
    if (proposal.status === 'dismissed') {
      const existingReceipt = proposal.receiptId ? this.setupRepo.findReceipt(proposal.receiptId) : null
      return { proposal, receipt: existingReceipt }
    }

    const now = new Date().toISOString()
    const canWriteConversationReceipt = this.isConversationWritableForReceipt(proposal)
    let receipt: StoredBotSetupReceipt | null = null
    let receiptSyncState: StoredBotSetupProposal['receiptSyncState'] = 'skipped_readonly'

    if (canWriteConversationReceipt) {
      if (input.simulateReceiptFailure) {
        receiptSyncState = 'failed'
      } else {
        receipt = this.buildReceipt(proposal, input.feedback ?? null, now)
        receiptSyncState = 'synced'
      }
    }

    const updated: StoredBotSetupProposal = {
      ...proposal,
      status: 'dismissed',
      dismissFeedback: input.feedback ?? null,
      dismissedAt: now,
      receiptSyncState,
      receiptId: receipt?.id ?? null,
      updatedAt: now,
    }
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: BOT_SETUP_PROPOSAL_KIND, id: proposal.id, payload: updated as unknown as ModelRow },
    ]
    if (receipt) {
      records.push({ kind: BOT_SETUP_RECEIPT_KIND, id: receipt.id, payload: receipt as unknown as ModelRow })
    }
    this.store.commitEffects({ records })
    this.onChanged?.()
    return { proposal: updated, receipt }
  }

  /** FR-03.4: Retry writing a missing read-only dismiss receipt (never changes proposal status, never runs model). */
  retryDismissReceipt(proposalId: string, actor: SetupActorContext = {}): { proposal: StoredBotSetupProposal, receipt: StoredBotSetupReceipt | null } {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止重试回执。', 403)
    }
    const proposal = this.getProposal(proposalId)
    if (proposal.status !== 'dismissed') {
      throw new WorkbenchError('CONFLICT', '仅「暂不采用」状态的提案支持补写只读回执。', 409)
    }
    if (proposal.receiptSyncState === 'synced' && proposal.receiptId) {
      return {
        proposal,
        receipt: this.setupRepo.findReceipt(proposal.receiptId),
      }
    }
    const now = new Date().toISOString()
    if (!this.isConversationWritableForReceipt(proposal)) {
      const skipped: StoredBotSetupProposal = { ...proposal, receiptSyncState: 'skipped_readonly', updatedAt: now }
      this.setupRepo.saveProposal(skipped)
      this.onChanged?.()
      return { proposal: skipped, receipt: null }
    }
    const receipt = this.buildReceipt(proposal, proposal.dismissFeedback, now)
    const synced: StoredBotSetupProposal = {
      ...proposal,
      receiptSyncState: 'synced',
      receiptId: receipt.id,
      updatedAt: now,
    }
    this.store.commitEffects({
      records: [
        { kind: BOT_SETUP_PROPOSAL_KIND, id: proposal.id, payload: synced as unknown as ModelRow },
        { kind: BOT_SETUP_RECEIPT_KIND, id: receipt.id, payload: receipt as unknown as ModelRow },
      ],
    })
    this.onChanged?.()
    return { proposal: synced, receipt }
  }

  /** Mark all pending/stale proposals of a conversation (e.g. setup guide on clear/reset) as dismissed without touching applied objects. */
  dismissAllPendingInConversation(conversationId: string): number {
    const now = new Date().toISOString()
    const targets = this.setupRepo.listProposalsForConversation(conversationId)
      .filter(p => p.status === 'pending' || p.status === 'stale')
    if (targets.length === 0) return 0
    this.store.commitEffects({
      records: targets.map(p => ({
        kind: BOT_SETUP_PROPOSAL_KIND,
        id: p.id,
        payload: {
          ...p,
          status: 'dismissed',
          dismissFeedback: '会话清空或开启新搭建，未应用提案已作废。',
          dismissedAt: now,
          receiptSyncState: 'skipped_readonly',
          updatedAt: now,
        } as unknown as ModelRow,
      })),
    })
    this.onChanged?.()
    return targets.length
  }

  private isConversationWritableForReceipt(proposal: StoredBotSetupProposal): boolean {
    if (proposal.sessionKind === 'setup_guide') {
      const guide = this.setupRepo.findGuide(proposal.conversationId)
      return Boolean(guide && guide.status !== 'cleared')
    }
    const conv = this.directoryRepo.find(BOT_CONVERSATION_KIND, proposal.conversationId)
    if (!conv || conv.archived === true) return false
    const catalog = this.loadCatalog()
    const owner = [...catalog.assistants, ...catalog.channels].find(o => String(o.id) === String(conv.ownerId))
    if (!owner || owner.archived === true) return false
    const channel = catalog.channels.find(c => String(c.id) === String(conv.ownerId))
    if (channel && String(channel.currentId) !== proposal.conversationId) return false
    return true
  }

  private buildReceipt(proposal: StoredBotSetupProposal, feedback: string | null, createdAt: string): StoredBotSetupReceipt {
    return {
      id: newId(),
      proposalId: proposal.id,
      conversationId: proposal.conversationId,
      sessionKind: proposal.sessionKind,
      summary: proposal.summary,
      feedback,
      text: feedback
        ? `【配置提案已暂不采用】${proposal.summary}（修改意见：${feedback}；未改动任何配置，未自动运行模型）`
        : `【配置提案已暂不采用】${proposal.summary}（未改动任何配置，未自动运行模型）`,
      createdAt,
    }
  }

  // ==================== FR-06.1: Config History Snapshots & Rollback ====================

  /**
   * Build extension records to append (or 60s-merge for manual edits) a pre-change config snapshot
   * and prune beyond 20 snapshots per object.
   */
  prepareSnapshotRecord(
    targetKind: 'assistant' | 'channel',
    targetId: string,
    beforeObject: ModelRow,
    beforeOptions: ReturnType<typeof parseBotAssistantOptions> | undefined,
    source: 'manual' | 'proposal' | 'rollback' | 'migration',
    summary: string,
  ): Array<{ kind: string, id: string, payload: ModelRow | null }> {
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const existing = this.listConfigSnapshots(targetKind, targetId)
    const beforeSettings = structuredClone(asObject(beforeObject.settings))
    // Pure avatar is independent and never stored/overwritten by config history
    delete beforeSettings.avatar

    // FR-06.1: 60-second merge window ONLY for consecutive manual edits; preserves pre-window baseline snapshot!
    if (source === 'manual' && existing.length > 0) {
      const latest = existing[0]!
      if (latest.source === 'manual' && !latest.mergeClosed
        && nowMs - Date.parse(latest.windowStartedAt) <= MANUAL_SNAPSHOT_MERGE_WINDOW_MS) {
        const merged: StoredBotConfigSnapshot = {
          ...latest,
          summary: targetKind === 'channel' ? latest.summary + '。' + summary : summary,
          updatedAt: now,
        }
        return [{ kind: BOT_CONFIG_SNAPSHOT_KIND, id: merged.id, payload: merged as unknown as ModelRow }]
      }
    }

    const snap: StoredBotConfigSnapshot = {
      id: newId(),
      targetKind,
      targetId,
      revision: Number(beforeObject.version ?? 0),
      source,
      summary,
      windowStartedAt: now,
      createdAt: now,
      updatedAt: now,
      snapshot: {
        name: String(beforeSettings.name ?? targetId),
        title: String(beforeSettings.title ?? ''),
        folderId: typeof beforeObject.folderId === 'string' ? beforeObject.folderId : null,
        settings: beforeSettings,
        ...(targetKind === 'assistant' && beforeOptions
          ? {
              options: {
                permission: beforeOptions.permission,
                projectBinding: { ...beforeOptions.projectBinding },
                includeGlobalSkills: beforeOptions.includeGlobalSkills,
                includeBundleSkills: beforeOptions.includeBundleSkills,
                skills: structuredClone(beforeOptions.skills),
                skillComposition: structuredClone(beforeOptions.skillComposition),
                folders: structuredClone(beforeOptions.folders),
                guiControl: structuredClone(beforeOptions.guiControl),
              },
            }
          : {}),
      },
    }

    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = [
      { kind: BOT_CONFIG_SNAPSHOT_KIND, id: snap.id, payload: snap as unknown as ModelRow },
    ]
    // Retain latest MAX_CONFIG_SNAPSHOTS (20) snapshots per object
    if (existing.length >= MAX_CONFIG_SNAPSHOTS) {
      for (const old of existing.slice(MAX_CONFIG_SNAPSHOTS - 1)) {
        records.push({ kind: BOT_CONFIG_SNAPSHOT_KIND, id: old.id, payload: null })
      }
    }
    return records
  }

  /** Record a manual snapshot immediately before a manual edit outside conversational proposals. */
  recordManualSnapshot(
    targetKind: 'assistant' | 'channel',
    targetId: string,
    beforeObject: ModelRow,
    beforeOptions: ReturnType<typeof parseBotAssistantOptions> | undefined,
    summary: string,
  ): Array<{ kind: string, id: string, payload: ModelRow | null }> {
    return this.prepareSnapshotRecord(targetKind, targetId, beforeObject, beforeOptions, 'manual', summary)
  }

  listConfigSnapshots(targetKind: 'assistant' | 'channel', targetId: string, actor?: SetupActorContext): StoredBotConfigSnapshot[] {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止查阅个人助手或频道配置历史快照。', 403)
    }
    return this.setupRepo.listSnapshotsForTarget(targetKind, targetId)
  }

  deleteConfigSnapshot(
    targetKind: 'assistant' | 'channel',
    targetId: string,
    snapshotId: string,
    actor: SetupActorContext,
  ): void {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止删除配置历史快照。', 403)
    }
    const snapshot = this.setupRepo.findSnapshot(snapshotId)
    if (!snapshot) return
    if (snapshot.targetKind !== targetKind || snapshot.targetId !== targetId) {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的配置历史快照。', 404)
    }
    // Deleting the newest entry must not reopen an earlier manual edit's merge window.
    const [latest, previous] = this.setupRepo.listSnapshotsForTarget(targetKind, targetId)
    const closeMergeWindowFor = latest?.id === snapshotId && previous?.source === 'manual' && !previous.mergeClosed
      ? previous
      : undefined
    this.setupRepo.deleteSnapshot(snapshotId, closeMergeWindowFor)
  }

  /** Preview dependencies, warnings, risk escalations, and hard blockers for rolling back to a snapshot. */
  previewRollback(
    targetKind: 'assistant' | 'channel',
    targetId: string,
    snapshotId: string,
    actor: SetupActorContext = {},
  ): {
    snapshot: StoredBotConfigSnapshot
    currentVersion: number
    blockedReason: string | null
    warnings: string[]
    riskWarnings: string[]
    requiresConfirm: boolean
    requiresRiskAck: boolean
  } {
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止查阅或回滚配置快照。', 403)
    }
    const snap = this.setupRepo.findSnapshot(opaqueId.parse(snapshotId))
    if (!snap || snap.targetKind !== targetKind || snap.targetId !== targetId) {
      throw new WorkbenchError('NOT_FOUND', '找不到指定的配置历史快照。', 404)
    }
    const catalog = this.loadCatalog()
    const folderIds = new Set(catalog.folders.map(f => String(f.id)))
    const warnings: string[] = []
    const riskWarnings: string[] = []
    let blockedReason: string | null = null

    if (snap.snapshot.folderId && !folderIds.has(snap.snapshot.folderId)) {
      warnings.push('原归属文件夹已被删除，恢复后将自动落回「未分组」。')
    }

    if (targetKind === 'channel') {
      const current = catalog.channels.find(c => String(c.id) === targetId)
      if (!current || current.archived === true) {
        throw new WorkbenchError('CONFLICT', '目标频道不存在或已归档，无法回滚。', 409)
      }
      const activeAssistants = new Map(catalog.assistants.filter(a => a.archived !== true).map(a => [String(a.id), a]))
      const snapSettings = asObject(snap.snapshot.settings)
      const snapMembers = Array.isArray(snapSettings.memberIds) ? snapSettings.memberIds.map(String) : []
      const snapDefault = String(snapSettings.defaultAssistantId ?? '')
      const invalidMembers = snapMembers.filter(mid => !activeAssistants.has(mid))
      const validMembers = snapMembers.filter(mid => activeAssistants.has(mid))

      if (!activeAssistants.has(snapDefault) || validMembers.length === 0) {
        blockedReason = `原快照的默认助手（${snapDefault}）或全部成员已归档/永久删除，无法安全回滚该频道快照（409）。`
      } else if (invalidMembers.length > 0) {
        warnings.push(`将跳过已归档或已删除的非默认成员：${invalidMembers.join('、')}。`)
      }
      return {
        snapshot: snap,
        currentVersion: Number(current.version ?? 0),
        blockedReason,
        warnings,
        riskWarnings,
        requiresConfirm: warnings.length > 0,
        requiresRiskAck: false,
      }
    }

    const current = catalog.assistants.find(a => String(a.id) === targetId)
    if (!current || current.archived === true) {
      throw new WorkbenchError('CONFLICT', '目标助手不存在或已归档，无法回滚。', 409)
    }
    const curOpts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, targetId))
    const snapOpts = snap.snapshot.options
    const visibleProjects = new Map(this.listVisibleProjects(actor.allowedProjectIds).map(p => [String(p.id), p]))

    if (snapOpts) {
      if (botPermissions.indexOf(snapOpts.permission) > botPermissions.indexOf(curOpts.permission)) {
        riskWarnings.push(`回滚将权限上限从「${botPermissionLabels[curOpts.permission]}」调整为「${botPermissionLabels[snapOpts.permission]}」。`)
      }
      const boundProject = snapOpts.projectBinding?.projectId
      if (boundProject && !visibleProjects.has(boundProject)) {
        warnings.push(`默认项目「${boundProject}」已失效，回滚时保留当前绑定。`)
      }
      for (const [pid, rule] of Object.entries(snapOpts.folders)) {
        const project = visibleProjects.get(pid)
        if (!project) {
          warnings.push(`工程「${pid}」已取消登记或当前无 view 权，回滚时将自动跳过且不恢复。`)
          continue
        }
        const curRule = curOpts.folders[pid]
        if (!curRule || (curRule.mode === 'blocked' && rule.mode !== 'blocked') || (curRule.mode === 'selected' && rule.mode === 'default')) {
          riskWarnings.push(`回滚将放宽工程「${String(project.name ?? pid)}」的目录访问范围。`)
        }
        if (rule.mode === 'selected') {
          const rootPath = getRoot(project)
          const missingDirs = Object.keys(rule.directories).filter(d => {
            try {
              const abs = join(rootPath, d)
              return !existsSync(abs) || !lstatSync(abs).isDirectory()
            } catch {
              return true
            }
          })
          if (missingDirs.length > 0) {
            warnings.push(`工程「${String(project.name ?? pid)}」中历史目录已不存在（${missingDirs.join('、')}），将标为「目录已失效」且绝不回退工程默认范围。`)
          }
        }
      }
      const restoreGroup = readComposition(snapOpts.skillComposition) ?? normalizeHistory(this.workbench,this.bundleProfiles?.cachedCatalogSync(),targetId,parseBotAssistantOptions(snapOpts),snap.snapshot.settings,undefined,false)
      const discovered = this.discoverVisibleSkillsMap(actor.allowedProjectIds,new Set(restoreGroup.items.flatMap(item=>item.bindings.flatMap(b=>b.scope?[b.scope]:[]))))
      for (const [sid, choice] of Object.entries(snapOpts.skills)) {
        if (!choice.enabled) continue
        const found = sid.startsWith('snapshot/') ? resolveComposition(this.workbench,restoreGroup,snapOpts.projectBinding?.projectId ?? null,[]).find(s=>s.id===sid && s.available) : discovered.get(sid)
        if (!found) {
          warnings.push(`技能「${sid}」当前未发现，将保留分配记录并标为「不可用待核对」（不静默换源）。`)
        } else if (found.fingerprint !== choice.fingerprint) {
          warnings.push(`技能「${found.name}」版本已变化，将保留分配记录并标为「版本变化待核对」。`)
        }
      }
    }

    return {
      snapshot: snap,
      currentVersion: Number(current.version ?? 0),
      blockedReason,
      warnings,
      riskWarnings,
      requiresConfirm: warnings.length > 0,
      requiresRiskAck: riskWarnings.length > 0,
    }
  }

  /** FR-06.1: Execute dependency-verified, concurrency-checked rollback preserving independent avatar & revoking pending grants. */
  executeRollback(
    targetKind: 'assistant' | 'channel',
    targetId: string,
    snapshotId: string,
    body: unknown,
    actor: SetupActorContext = {},
  ): {
    targetKind: 'assistant' | 'channel'
    targetId: string
    newVersion: number
    warnings: string[]
    requireNewChatHint: boolean
  } {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止回滚配置历史快照。', 403)
    }
    const input = z.object({
      expectedVersion: z.number().int().nonnegative(),
      confirmWarnings: z.boolean().optional().default(false),
      riskAcknowledged: z.boolean().optional().default(false),
    }).parse(body ?? {})

    const preview = this.previewRollback(targetKind, targetId, snapshotId, actor)
    if (preview.currentVersion !== input.expectedVersion) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '目标配置修订号已变化，请刷新配置历史后重试。', 409)
    }
    if (preview.blockedReason) {
      throw new WorkbenchError('CONFLICT', preview.blockedReason, 409)
    }
    if (preview.requiresConfirm && !input.confirmWarnings) {
      throw new WorkbenchError('CONFLICT', `回滚前存在依赖变化提醒，须人工确认后再恢复：${preview.warnings.join('；')}`, 409)
    }
    if (preview.requiresRiskAck && !input.riskAcknowledged) {
      throw new WorkbenchError('CONFLICT', `回滚将放宽权限或目录范围，须勾选风险确认后再恢复：${preview.riskWarnings.join('；')}`, 409)
    }

    if (targetKind === 'assistant' && this.inFlightChecker?.hasAssistantInFlight(targetId)) {
      throw new WorkbenchError('CONFLICT', '该助手当前存在未终态在途轮次，请待结束后再执行回滚。', 409)
    }
    if (targetKind === 'channel' && this.inFlightChecker?.hasChannelInFlight(targetId)) {
      throw new WorkbenchError('CONFLICT', '该频道当前存在未终态在途轮次，请待结束后再执行回滚。', 409)
    }

    const catalog = this.loadCatalog()
    const folderIds = new Set(catalog.folders.map(f => String(f.id)))
    const records: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
    let newVersion = 0
    let requireNewChatHint = false

    if (targetKind === 'channel') {
      const idx = catalog.channels.findIndex(c => String(c.id) === targetId)
      if (idx < 0) throw new WorkbenchError('NOT_FOUND', '目标频道不存在。', 404)
      const current = catalog.channels[idx]!
      const activeAssistants = new Set(catalog.assistants.filter(a => a.archived !== true).map(a => String(a.id)))
      records.push(...this.prepareSnapshotRecord('channel', targetId, current, undefined, 'rollback', `一键回滚至修订 ${preview.snapshot.revision}`))

      const { settings, validSet, removed } = restoreChannelMembers(
        asObject(preview.snapshot.snapshot.settings), asObject(current.settings), activeAssistants)
      const nextFolderId = preview.snapshot.snapshot.folderId && folderIds.has(preview.snapshot.snapshot.folderId)
        ? preview.snapshot.snapshot.folderId
        : null
      newVersion = Number(current.version ?? 0) + 1
      catalog.channels[idx] = {
        ...current,
        folderId: nextFolderId,
        settings,
        version: newVersion,
      }
      // Invalidate pending grants & invalid @mentions on channel conversations (preserve drafts, never resurrect grants)
      for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
        if (String(conv.ownerId) !== targetId) continue
        if (removed.size) this.checkWaitingMembers(String(conv.id), removed)
        const draft = asObject(conv.draft)
        const nextDraft = { ...draft }
        let dirty = Boolean(conv.grant)
        if (typeof draft.assistantId === 'string' && !validSet.has(draft.assistantId)) {
          nextDraft.assistantId = null
          nextDraft.needsRecipient = true
          nextDraft.version = Number(draft.version ?? 0) + 1
          dirty = true
        }
        if (dirty) {
          records.push({
            kind: BOT_CONVERSATION_KIND,
            id: String(conv.id),
            payload: { ...conv, draft: nextDraft, grant: null, version: Number(conv.version ?? 0) + 1 },
          })
        }
      }
    } else {
      const idx = catalog.assistants.findIndex(a => String(a.id) === targetId)
      if (idx < 0) throw new WorkbenchError('NOT_FOUND', '目标助手不存在。', 404)
      const current = catalog.assistants[idx]!
      const curSettings = asObject(current.settings)
      const curOpts = parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, targetId))
      records.push(...this.prepareSnapshotRecord('assistant', targetId, current, curOpts, 'rollback', `一键回滚至修订 ${preview.snapshot.revision}`))

      const snapSettings = structuredClone(asObject(preview.snapshot.snapshot.settings))
      // FR-06.1: NEVER overwrite current independent avatar!
      if (curSettings.avatar !== undefined) {
        snapSettings.avatar = curSettings.avatar
      }
      if (String(snapSettings.instruction ?? '') !== String(curSettings.instruction ?? '')) {
        requireNewChatHint = true
      }
      const nextFolderId = preview.snapshot.snapshot.folderId && folderIds.has(preview.snapshot.snapshot.folderId)
        ? preview.snapshot.snapshot.folderId
        : null
      newVersion = Number(current.version ?? 0) + 1
      catalog.assistants[idx] = {
        ...current,
        folderId: nextFolderId,
        settings: snapSettings,
        version: newVersion,
      }

      if (preview.snapshot.snapshot.options) {
        const snapOpts = preview.snapshot.snapshot.options
        const snapGui = parseBotAssistantOptions({ guiControl: snapOpts.guiControl }).guiControl
        const curGui = curOpts.guiControl ?? defaultAssistantGuiControlConfig()
        const guiChanged = JSON.stringify(snapGui) !== JSON.stringify(curGui)
        if (guiChanged) {
          if (actor.viewKind === 'dsh') {
            throw new WorkbenchError(
              'FORBIDDEN',
              '涉及 GUI 桌面与浏览器控制权限或白名单变化的配置历史回滚仅限本机桌面（owner）或本机浏览器（local）执行，DSH 可办理禁止借历史回滚修改 GUI 权限。',
              403,
            )
          }
          const validatedGui = sanitizeAssistantGuiControlConfig(snapGui as Partial<AssistantGuiControlConfig>)
          if (!validatedGui.ok) {
            throw new WorkbenchError(
              'FORBIDDEN',
              `历史快照中的 GUI 控制配置未通过当前安全黑名单或白名单校验，已拒绝回滚：${validatedGui.error}`,
              403,
            )
          }
        }
        const visibleProjectIds = new Set(this.listVisibleProjects(actor.allowedProjectIds).map(p => String(p.id)))
        const nextFolders: typeof curOpts.folders = {}
        for (const [pid, rule] of Object.entries(snapOpts.folders)) {
          if (!visibleProjectIds.has(pid)) continue // Never restore revoked/unregistered project!
          nextFolders[pid] = structuredClone(rule)
        }
        const restored = readComposition(snapOpts.skillComposition) ??
          normalizeHistory(this.workbench,this.bundleProfiles?.cachedCatalogSync(),targetId,parseBotAssistantOptions(snapOpts),preview.snapshot.snapshot.settings)
        restored.revision = (curOpts.skillComposition?.revision ?? 0) + 1
        if (JSON.stringify(restored.items) !== JSON.stringify(curOpts.skillComposition?.items) || guiChanged) {
          requireNewChatHint = true
        }
        records.push({
          kind: BOT_OPTIONS_KIND,
          id: targetId,
          payload: {
            ...curOpts,
            revision: curOpts.revision + 1,
            permission: snapOpts.permission,
            ...(snapOpts.projectBinding && (!snapOpts.projectBinding.projectId ||
              visibleProjectIds.has(snapOpts.projectBinding.projectId)) ? { projectBinding: snapOpts.projectBinding } : {}),
            includeGlobalSkills: false, includeBundleSkills: false,
            skillComposition: restored,
            skills: legacyChoices(restored),
            folders: nextFolders,
            guiControl: structuredClone(snapGui),
          },
        })
      }

      // Immediately revoke pending edit grants for this assistant across solo & channel drafts (preserve drafts, never resurrect!)
      for (const conv of this.directoryRepo.list(BOT_CONVERSATION_KIND)) {
        const grant = conv.grant && typeof conv.grant === 'object' && !Array.isArray(conv.grant) ? (conv.grant as ModelRow) : null
        if (!grant || String(grant.assistantId) !== targetId) continue
        records.push({
          kind: BOT_CONVERSATION_KIND,
          id: String(conv.id),
          payload: { ...conv, grant: null, version: Number(conv.version ?? 0) + 1 },
        })
      }
    }

    catalog.version += 1
    records.push({ kind: BOT_CATALOG_KIND, id: 'main', payload: catalog })
    this.store.commitEffects({ records })
    this.onChanged?.()

    return {
      targetKind,
      targetId,
      newVersion,
      warnings: preview.warnings,
      requireNewChatHint,
    }
  }

  // ==================== FR-06.2: Effective Context & Capability Boundaries Preview ====================

  async getEffectiveContextPreview(
    assistantId: string,
    actor: SetupActorContext = {},
  ): Promise<Record<string, unknown>> {
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止查看个人助手生效提示词与能力边界面板。', 403)
    }
    const id = identifier.parse(assistantId)
    const catalog = this.loadCatalog()
    const bot = catalog.assistants.find(a => String(a.id) === id)
    if (!bot) throw new WorkbenchError('NOT_FOUND', `找不到助手：${id}`, 404)
    const bundleCatalog = await this.bundleProfiles?.ensureCatalog().catch(() => null)
      ?? this.bundleProfiles?.cachedCatalogSync()
      ?? null
    return assembleEffectiveContextPreview({
      workbench: this.workbench,
      memoryFacts: this.memoryFacts,
      bundleCatalog,
      assistantId: id,
      settings: asObject(bot.settings),
      options: parseBotAssistantOptions(this.directoryRepo.find(BOT_OPTIONS_KIND, id)),
      allowedProjectIds: actor.allowedProjectIds,
    })
  }
}
