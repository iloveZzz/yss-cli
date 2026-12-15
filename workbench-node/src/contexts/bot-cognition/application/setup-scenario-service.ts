import { isBotAvatar } from '../../../protocol/bot-avatar.js'
import { supportsCoordination } from './channel-membership.js'
import { z } from 'zod'
import { botProfiles, type BotProfile } from '../../../protocol/contracts/bot-profiles.js'
import {
  findSetupScenarioPreset,
  SETUP_SCENARIO_CATEGORY_LABELS,
  SETUP_SCENARIO_PRESETS,
  type SetupScenarioPreset,
} from '../../../protocol/contracts/bot-setup-scenarios.js'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'
import { isSuppressedExternalCuaSkill } from '../../execution-sandbox/index.js'
import type { CliBundleCatalogSnapshot, CliBundleProfilePort } from '../domain/bundle-profiles-port.js'
import {
  analyzeChannelReuse,
  buildScenarioProposalPlan,
  pickSkillIdsForPreset,
  resolveDeduplicatedName,
  type AvailableSkillCandidate,
  type ChannelReusePlan,
  type ExistingAssistantRef,
  type ExistingChannelRef,
  type ExistingFolderRef,
} from '../domain/setup-scenario-planner.js'
import {
  BOT_CATALOG_KIND,
  runtimeInputSchema,
  type AppliedSetupEntity,
  type SetupActorContext,
  type StoredBotSetupProposal,
  type StoredCatalog,
} from '../domain/setup-schema.js'
import { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import { discoverAssistantSkillsWithContent, parseBotAssistantOptions } from './admin/local-bots-admin.js'
import { resolveSetupRuntime } from './setup-runtime.js'
import type { BotSetupGuideService } from './bot-setup-guide.js'
import type { BotConversationalSetupService } from './conversational-setup-service.js'

const CLI_PROFILE_ORDER: readonly BotProfile[] = ['spec', 'frontend', 'backend', 'test', 'deploy', 'maintain', 'review']
const MAX_IDEMPOTENCY_ENTRIES = 200

const instantiateScenarioBodySchema = z.object({
  mode: z.enum(['apply_now', 'create_proposal']).optional().default('apply_now'),
  customName: z.string().trim().max(128).optional(),
  projectId: identifier.nullable().optional(),
  runtime: runtimeInputSchema.optional(),
  reuseExistingMembers: z.boolean().optional().default(true),
  starterCaseId: identifier.optional(),
  coordinatorRole: identifier.optional(),
  defaultRole: identifier.optional(),
  memberProjects: z.record(identifier, identifier).optional(),
  memberOverrides: z.record(z.string(), z.string().trim().min(1).max(128)).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
})

export interface InstantiateScenarioResult {
  readonly mode: 'apply_now' | 'create_proposal'
  readonly proposal: StoredBotSetupProposal
  readonly appliedEntities: AppliedSetupEntity[]
  readonly primaryEntity: AppliedSetupEntity | null
  readonly reusePlan: ChannelReusePlan | null
  readonly idempotentReplay: boolean
}

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

function normalizeProfile(raw: unknown): BotProfile {
  const s = typeof raw === 'string' ? raw : 'custom'
  return s in botProfiles ? (s as BotProfile) : 'custom'
}

export class SetupScenarioService {
  private readonly idempotencyCache = new Map<string, InstantiateScenarioResult>()

  constructor(
    private readonly workbench: Workbench,
    private readonly setup: BotConversationalSetupService,
    private readonly guide: BotSetupGuideService,
    private readonly bundleProfiles?: CliBundleProfilePort,
  ) {}

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  private get directoryRepo(): BotDirectoryRepository {
    return new BotDirectoryRepository(this.store)
  }

  async warmBundleCatalog(signal?: AbortSignal): Promise<CliBundleCatalogSnapshot | null> {
    if (!this.bundleProfiles) return null
    return this.bundleProfiles.ensureCatalog(signal).catch(() => this.bundleProfiles?.cachedCatalogSync() ?? null)
  }

  private loadCatalogState(visibleProjectIds?: ReadonlySet<string>): {
    activeAssistants: ExistingAssistantRef[]
    activeChannels: ExistingChannelRef[]
    folders: ExistingFolderRef[]
  } {
    const raw = this.directoryRepo.find(BOT_CATALOG_KIND, 'main')
    const catalog: StoredCatalog = {
      version: Number(raw?.version ?? 0),
      assistants: Array.isArray(raw?.assistants) ? (raw.assistants as ModelRow[]) : [],
      channels: Array.isArray(raw?.channels) ? (raw.channels as ModelRow[]) : [],
      folders: Array.isArray(raw?.folders) ? (raw.folders as ModelRow[]) : [],
    }
    const activeAssistants: ExistingAssistantRef[] = catalog.assistants
      .filter(a => a.archived !== true)
      .map((a) => {
        const settings = asObject(a.settings)
        const { delegation: policy, projectBinding } = parseBotAssistantOptions(this.directoryRepo.find('botAssistantOptions', String(a.id)))
        const supported = supportsCoordination(settings)
        return {
          id: String(a.id),
          name: String(settings.name ?? a.id),
          title: String(settings.title ?? ''),
          profile: normalizeProfile(settings.profile),
          scenarioId: typeof settings.scenarioId === 'string' ? settings.scenarioId : undefined,
          ...(projectBinding.enabled && projectBinding.projectId && visibleProjectIds
            ? { boundProjectId: visibleProjectIds.has(projectBinding.projectId) ? projectBinding.projectId : null }
            : {}),
          canCoordinate: supported && policy.canDelegate,
          canReceive: supported && policy.allowBeingDelegated,
          avatar: isBotAvatar(settings.avatar) ? settings.avatar : undefined,
        }
      })
    const activeChannels: ExistingChannelRef[] = catalog.channels
      .filter(c => c.archived !== true)
      .map((c) => {
        const settings = asObject(c.settings)
        return { id: String(c.id), name: String(settings.name ?? c.id) }
      })
    const folders: ExistingFolderRef[] = catalog.folders
      .map(f => ({ id: String(f.id), name: String(f.name ?? f.id) }))
    return { activeAssistants, activeChannels, folders }
  }

  private listVisibleActiveProjects(allowedProjectIds?: ReadonlySet<string> | null): ModelRow[] {
    return this.store.rows('projects').filter((p) => {
      if (p.active !== true) return false
      const pid = String(p.id ?? '')
      if (!pid) return false
      if (allowedProjectIds && !allowedProjectIds.has(pid)) return false
      return true
    })
  }

  private resolveTargetProject(
    projectId: string | null | undefined,
    actor: SetupActorContext,
  ): ModelRow | null {
    const clean = projectId?.trim()
    if (!clean) return null
    if (actor.allowedProjectIds && !actor.allowedProjectIds.has(clean)) {
      throw new WorkbenchError('FORBIDDEN', `当前账号无权访问或绑定工程「${clean}」。`, 403)
    }
    let project: ModelRow
    try {
      project = this.workbench.project(clean)
    } catch (error) {
      if (error instanceof WorkbenchError && error.status === 404) {
        throw new WorkbenchError('NOT_FOUND', `找不到所选工程：${clean}`, 404)
      }
      throw error
    }
    if (project.active !== true) {
      throw new WorkbenchError('CONFLICT', `工程「${String(project.name ?? clean)}」当前已停用。`, 409)
    }
    return project
  }

  private collectSkillCandidates(
    targetProject: ModelRow | null,
    bundleCatalog: CliBundleCatalogSnapshot | null,
  ): {
    candidates: AvailableSkillCandidate[]
    descriptions: Map<string, string>
    metaByName: Map<string, { manualOnly: boolean; hasExample: boolean }>
  } {
    const candidates: AvailableSkillCandidate[] = []
    const seenIds = new Set<string>()
    const descriptions = new Map<string, string>()
    const metaByName = new Map<string, { manualOnly: boolean; hasExample: boolean }>()
    const emptyOpts = parseBotAssistantOptions(null)

    if (targetProject) {
      const pid = String(targetProject.id)
      try {
        const rootPath = getRoot(targetProject)
        for (const s of discoverAssistantSkillsWithContent(this.workbench, emptyOpts, pid, rootPath, 'custom', null)) {
          if (!s.available || seenIds.has(s.id)) continue
          seenIds.add(s.id)
          candidates.push({ id: s.id, name: s.name, source: s.source, projectId: pid })
          if (s.description) descriptions.set(s.name, s.description)
        }
      } catch {
        // Unreachable project root should not break scenario listing
      }
    }

    const globalOpts = { ...emptyOpts, includeGlobalSkills: true }
    for (const s of discoverAssistantSkillsWithContent(this.workbench, globalOpts, null, null, 'custom', null)) {
      if (!s.available || seenIds.has(s.id)) continue
      seenIds.add(s.id)
      candidates.push({ id: s.id, name: s.name, source: s.source, projectId: null })
      if (s.description && !descriptions.has(s.name)) descriptions.set(s.name, s.description)
    }

    if (bundleCatalog) {
      for (const [profileId, entry] of Object.entries(bundleCatalog.profileCatalog)) {
        for (const [dirName, fingerprint] of Object.entries(entry.skills)) {
          const summary = bundleCatalog.skillCatalog[fingerprint]
          const skillName = summary?.name || dirName
          if (isSuppressedExternalCuaSkill(skillName) || isSuppressedExternalCuaSkill(dirName)) continue
          const bid = `bundle:${profileId}/${dirName}`
          if (seenIds.has(bid)) continue
          seenIds.add(bid)
          candidates.push({ id: bid, name: skillName, source: 'CLI Bundle', projectId: null })
          if (summary?.description && !descriptions.has(skillName)) descriptions.set(skillName, summary.description)
          if (summary && !metaByName.has(skillName)) {
            metaByName.set(skillName, { manualOnly: summary.manualOnly, hasExample: summary.hasExample })
          }
        }
      }
    }

    return { candidates, descriptions, metaByName }
  }

  private rememberIdempotency(key: string, value: InstantiateScenarioResult): void {
    if (this.idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
      const firstKey = this.idempotencyCache.keys().next().value
      if (firstKey) this.idempotencyCache.delete(firstKey)
    }
    this.idempotencyCache.set(key, value)
  }

  async getCatalog(query: { projectId?: string | null }, actor: SetupActorContext = {}): Promise<Record<string, unknown>> {
    if (actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止读取系统搭建场景模板库。', 403)
    }
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止访问个人场景模板库。', 403)
    }

    const bundleCatalog = await this.warmBundleCatalog()
    const visibleProjects = this.listVisibleActiveProjects(actor.allowedProjectIds)
    const { activeAssistants, activeChannels, folders } = this.loadCatalogState(new Set(visibleProjects.map(p => String(p.id))))
    const targetProject = this.resolveTargetProject(query.projectId, actor)
    const selectedProjectId = targetProject ? String(targetProject.id) : null
    const { candidates, descriptions, metaByName } = this.collectSkillCandidates(targetProject, bundleCatalog)

    const cliProfiles = CLI_PROFILE_ORDER.map((id) => {
      const entry = bundleCatalog?.profileCatalog[id]
      return {
        id,
        label: botProfiles[id].label,
        description: botProfiles[id].description,
        bundleAvailable: Boolean(entry),
        defaultSkillsCount: entry?.defaultSkills.length ?? 0,
        optionalSkillsCount: entry?.optionalSkills.length ?? 0,
        retiredCount: entry ? Object.keys(entry.retiredSkills).length : 0,
        totalSkills: entry ? Object.keys(entry.skills).length : 0,
        defaultSkills: entry ? [...entry.defaultSkills] : [],
        optionalSkills: entry ? [...entry.optionalSkills] : [],
      }
    })

    const assistantNames = activeAssistants.map(a => a.name)
    const channelNames = activeChannels.map(c => c.name)

    const scenarios = SETUP_SCENARIO_PRESETS.map((preset: SetupScenarioPreset) => {
      const existingSameKind = preset.kind === 'assistant' ? assistantNames : channelNames
      const suggestedName = resolveDeduplicatedName(preset.name, existingSameKind)
      const nameConflict = existingSameKind.some(n => n.trim().toLowerCase() === preset.name.trim().toLowerCase())
      const picked = pickSkillIdsForPreset(preset.recommendedSkills, preset.cliProfile, candidates, selectedProjectId)
      const skills = picked.resolvedDetails.map((detail) => {
        const meta = metaByName.get(detail.requested)
        return {
          name: detail.requested,
          resolvedId: detail.skillId,
          source: detail.source,
          available: Boolean(detail.skillId),
          description: descriptions.get(detail.requested) ?? '',
          manualOnly: meta?.manualOnly ?? false,
          hasExample: meta?.hasExample ?? false,
        }
      })
      const reusePlan = preset.kind === 'channel'
        ? analyzeChannelReuse(preset, activeAssistants, folders)
        : null
      const bundleProfileEntry = bundleCatalog?.profileCatalog[preset.cliProfile]
      return {
        ...preset,
        suggestedName,
        nameConflict,
        skills,
        profileTotalSkills: bundleProfileEntry ? Object.keys(bundleProfileEntry.skills).length : 0,
        reusePlan,
      }
    })

    return {
      cliBundleReady: Boolean(bundleCatalog),
      bundleDigest: bundleCatalog?.bundleDigest ?? null,
      categoryLabels: SETUP_SCENARIO_CATEGORY_LABELS,
      selectedProject: targetProject ? { id: String(targetProject.id), name: String(targetProject.name ?? targetProject.id) } : null,
      cliProfiles,
      projects: visibleProjects.map(p => ({ id: String(p.id), name: String(p.name ?? p.id) })),
      activeAssistants,
      scenarios,
    }
  }

  async instantiate(
    scenarioId: string,
    body: unknown,
    actor: SetupActorContext = {},
    options: { stalled?: boolean } = {},
  ): Promise<InstantiateScenarioResult> {
    if (actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止通过场景模板创建助手或频道。', 403)
    }
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止通过场景模板创建助手或频道。', 403)
    }
    if (options.stalled) {
      throw new WorkbenchError('CONFLICT', '工作台当前处于异常只读阻断（stalled）状态，禁止创建场景助手或频道。', 409)
    }

    const preset = findSetupScenarioPreset(scenarioId.trim())
    if (!preset) {
      throw new WorkbenchError('NOT_FOUND', `未找到场景模板：${scenarioId}`, 404)
    }

    const input = instantiateScenarioBodySchema.parse(body ?? {})
    const cacheKey = input.idempotencyKey ? `${preset.id}::${input.mode}::${input.idempotencyKey}` : null
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey)
      if (cached) {
        return { ...cached, idempotentReplay: true }
      }
    }

    const { id: sessionId, runtime } = this.guide.activeSelection(actor)
    if (input.mode === 'apply_now' && input.idempotencyKey) {
      const persisted = this.setup.listProposalsForConversation(sessionId)
        .find(p => p.status === 'applied' && p.appliedIdempotencyKey === input.idempotencyKey)
      if (persisted) {
        const primaryEntity = persisted.appliedEntities.find(e => e.kind === preset.kind)
          ?? persisted.appliedEntities[0]
          ?? null
        const replay: InstantiateScenarioResult = {
          mode: 'apply_now',
          proposal: persisted,
          appliedEntities: persisted.appliedEntities,
          primaryEntity,
          reusePlan: null,
          idempotentReplay: true,
        }
        if (cacheKey) this.rememberIdempotency(cacheKey, replay)
        return replay
      }
    }

    const bundleCatalog = await this.warmBundleCatalog()
    const targetProject = this.resolveTargetProject(input.projectId, actor)
    const selectedProjectId = targetProject ? String(targetProject.id) : null
    const { activeAssistants, activeChannels, folders } = this.loadCatalogState()

    if (input.customName) {
      const lower = input.customName.trim().toLowerCase()
      if (preset.kind === 'assistant' && activeAssistants.some(a => a.name.trim().toLowerCase() === lower)) {
        throw new WorkbenchError('CONFLICT', `助手名称「${input.customName}」与现有在用助手重名，请更换自定义名称或留空自动避重。`, 409)
      }
      if (preset.kind === 'channel' && activeChannels.some(c => c.name.trim().toLowerCase() === lower)) {
        throw new WorkbenchError('CONFLICT', `频道名称「${input.customName}」与现有在用频道重名，请更换自定义名称或留空自动避重。`, 409)
      }
    }

    if (input.memberOverrides) {
      const activeIds = new Set(activeAssistants.map(a => a.id))
      for (const [roleKey, overrideId] of Object.entries(input.memberOverrides)) {
        if (overrideId !== '__create__' && !activeIds.has(overrideId)) {
          throw new WorkbenchError('INVALID_INPUT', `角色「${roleKey}」指定的成员助手 ID「${overrideId}」不存在或已归档。`, 400)
        }
      }
    }

    const { candidates } = this.collectSkillCandidates(targetProject, bundleCatalog)
    const plan = buildScenarioProposalPlan({
      preset,
      customName: input.customName ?? null,
      projectId: selectedProjectId,
      runtime,
      activeAssistants,
      activeChannels,
      folders,
      skillCandidates: candidates,
      memberOverrides: input.memberOverrides,
      starterCaseId: input.starterCaseId,
      coordinatorRole: input.coordinatorRole, defaultRole: input.defaultRole, memberProjects: input.memberProjects,
      reuseExistingMembers: input.reuseExistingMembers,
    })

    const proposal = await this.setup.createProposal({
      conversationId: sessionId,
      jobId: `scenario:${preset.id}:${newId().slice(0, 8)}`,
      sessionKind: 'setup_guide',
      guideRuntime: plan.operations.some(op => op.kind === 'create_assistant')
        ? await resolveSetupRuntime(this.store.directory, runtime, input.runtime)
        : runtime,
      rawInput: {
        summary: plan.summary,
        operations: plan.operations,
      },
      actor,
    })

    if (input.mode === 'create_proposal') {
      const created: InstantiateScenarioResult = {
        mode: 'create_proposal',
        proposal,
        appliedEntities: [],
        primaryEntity: null,
        reusePlan: plan.reusePlan,
        idempotentReplay: false,
      }
      if (cacheKey) this.rememberIdempotency(cacheKey, created)
      return created
    }

    const applied = await this.setup.applyProposal(
      proposal.id,
      {
        idempotencyKey: input.idempotencyKey ?? `scenario_${proposal.id}`,
        riskAcknowledged: false,
      },
      actor,
    )
    const primaryEntity = applied.appliedEntities.find(e => e.kind === preset.kind)
      ?? applied.appliedEntities[0]
      ?? null
    const result: InstantiateScenarioResult = {
      mode: 'apply_now',
      proposal: applied.proposal,
      appliedEntities: applied.appliedEntities,
      primaryEntity,
      reusePlan: plan.reusePlan,
      idempotentReplay: applied.idempotentReplay,
    }
    if (cacheKey) this.rememberIdempotency(cacheKey, result)
    return result
  }
}
