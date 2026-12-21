import { isBotAvatar } from '../../../protocol/bot-avatar.js'
import { channelRuntimeCatalog, supportsCoordination } from './channel-membership.js'
import { z } from 'zod'
import { botProfiles, type BotProfile } from '../../../protocol/contracts/bot-profiles.js'
import {
  findSetupScenarioPreset,
  SETUP_SCENARIO_CATEGORY_LABELS,
  SETUP_SCENARIO_PRESETS,
  type SetupScenarioPreset,
} from '../../../protocol/contracts/bot-setup-scenarios.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'
import { cliDefaultSkills, type CliBundleCatalogSnapshot, type CliBundleProfilePort } from '../domain/bundle-profiles-port.js'
import {
  analyzeChannelReuse,
  scenarioCoordinatorRole,
  validateUnassignedRoles,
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
import { reusedSkillPreview } from './setup-skill-selection.js'
import { creationSkillPreview, initialComposition, skillCatalog } from './admin/skill-discovery-service.js'
import { parseBotAssistantOptions } from './admin/local-bots-admin.js'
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
  skillPreviewDigest: z.string().length(64).optional(),
  prototypePreview: z.boolean().optional(),
  reuseExistingMembers: z.boolean().optional(),
  expectedChannel: z.object({
    name: z.string(), folderName: z.string(),
    members: z.record(identifier, z.object({
      name: z.string(), version: z.number().optional(), optionsRevision: z.number().optional(),
    })),
  }).optional(),
  starterCaseId: identifier.optional(),
  coordinatorRole: identifier.optional(),
  defaultRole: identifier.optional(),
  memberProjects: z.record(identifier, identifier).optional(),
  unassignedRoles: z.array(identifier).max(2).optional(),
  preparationId: opaqueId.optional(),
  memberRuntimes: z.record(identifier, runtimeInputSchema).optional(),
  channelAccess: z.enum(['readOnly','requestEdit','fullAccess']).optional(),
  memberPermissions: z.record(identifier, z.enum(['readOnly','requestEdit','fullAccess'])).optional(),
  riskAcknowledged: z.boolean().default(false),
  memberOverrides: z.record(z.string(), z.string().trim().min(1).max(128)).optional(),
  setupSessionId: identifier.optional(),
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
    return this.bundleProfiles.ensureCatalog(signal).catch(() => null)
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
        const { delegation: policy, projectBinding, permission, revision } = parseBotAssistantOptions(this.directoryRepo.find('botAssistantOptions', String(a.id)))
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
          runtime: settings.runtime, permission, version: Number(a.version ?? 0), optionsRevision: revision,
          canCoordinate: supported && policy.canDelegate,
          canReceive: supportsCoordination(settings, 'receiveDelegation') && policy.allowBeingDelegated,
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

  private collectSkillCandidates(target: ModelRow | null, bundle: CliBundleCatalogSnapshot | null) {
    const rows = skillCatalog(this.workbench,parseBotAssistantOptions(null),target ? String(target.id) : null,
      target ? getRoot(target) : null,'custom',null,undefined,bundle)
    return { candidates: rows, byId: new Map(rows.map(row=>[row.id,row])) }
  }

  private channelSkills(
    members: ChannelReusePlan['members'], main: string | null, projects: Record<string, string> | undefined,
    candidates: ReturnType<SetupScenarioService['collectSkillCandidates']>['candidates'],
    bundle: CliBundleCatalogSnapshot | null, coordinatorRole?: string, unassignedRoles?: string[],
  ) {
    const seats = members.filter(m => !coordinatorRole || coordinatorRole === 'channel-coordinator' ||
      m.roleScenarioId !== 'channel-coordinator').map(m => {
      const role = m.roleScenarioId
      const unassigned = unassignedRoles?.includes(role)
      const projectId = unassigned ? null : projects?.[role] ?? main
      const id = m.selectedAssistantId
      const reused = id ? m.matchedAssistants.find(a => a.id === id) : undefined
      const profile = reused?.profile ?? m.cliProfile
      const items = id ? reusedSkillPreview(this.workbench, id, profile, projectId, bundle, unassigned)
        : creationSkillPreview(initialComposition(profile, projectId, candidates, cliDefaultSkills(profile, bundle))).items
      return { role, profile, projectId, ...(unassigned ? { unassigned } : {}), assistantId: id, revision: reused?.optionsRevision, version: reused?.version, items }
    })
    return { seats, digest: sha256(JSON.stringify(seats)) }
  }

  async previewChannelSkills(scenarioId: string, body: unknown, actor: SetupActorContext) {
    if (actor.dshReadOnly || actor.delegatedBy) throw new WorkbenchError('FORBIDDEN', '请在本机工作台核对成员技能。', 403)
    const preset = findSetupScenarioPreset(scenarioId)
    if (preset?.kind !== 'channel') throw new WorkbenchError('INVALID_INPUT', '请选择频道场景。')
    const input = instantiateScenarioBodySchema.parse(body)
    validateUnassignedRoles(preset.id, input)
    const { activeAssistants, folders } = this.loadCatalogState()
    const plan = analyzeChannelReuse(preset, activeAssistants, folders, input.memberOverrides, input.reuseExistingMembers)
    const bundle = await this.warmBundleCatalog()
    const main = this.resolveTargetProject(input.projectId, actor)
    const { candidates } = this.collectSkillCandidates(main, bundle)
    for (const pid of new Set(Object.values(input.memberProjects ?? {}))) {
      if (pid !== main?.id) candidates.push(...this.collectSkillCandidates(this.resolveTargetProject(pid, actor), null).candidates)
    }
    return this.channelSkills(plan.members, input.projectId ?? null, input.memberProjects, candidates, bundle,
      scenarioCoordinatorRole(preset, plan, input), input.unassignedRoles)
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
    const { candidates, byId } = this.collectSkillCandidates(targetProject, bundleCatalog)

    const cliProfiles = CLI_PROFILE_ORDER.map((id) => {
      const entry = bundleCatalog?.profileCatalog[id]
      return {
        id,
        label: botProfiles[id].label,
        description: botProfiles[id].description,
        bundleAvailable: Boolean(entry),
        initialSkills: entry?.defaultSkills.length
          ? creationSkillPreview(initialComposition(id, null, candidates, cliDefaultSkills(id, bundleCatalog))) : undefined,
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
      const entry = bundleCatalog?.profileCatalog[preset.cliProfile]
      const defaults = preset.kind === 'assistant' && entry?.defaultSkills.length ? cliDefaultSkills(preset.cliProfile, bundleCatalog) : []
      const picked = pickSkillIdsForPreset(defaults, preset.cliProfile, candidates, selectedProjectId)
      const skills = picked.resolvedDetails.map((detail) => {
        const meta = byId.get(detail.skillId ?? '')
        return {
          name: detail.requested,
          resolvedId: detail.skillId,
          source: detail.source,
          available: Boolean(detail.skillId),
          description: meta?.description ?? '',
          fingerprint: meta?.fingerprint,
          manualOnly: meta?.manualOnly ?? false,
          hasExample: !!meta?.referenceDigests?.['references/example.md'],
        }
      })
      const reusePlan = preset.kind === 'channel'
        ? analyzeChannelReuse(preset, activeAssistants, folders, undefined, undefined, suggestedName)
        : null
      const ready = (preset.cliProfiles ?? [preset.cliProfile]).every(profile =>
        profile === 'custom' || !!bundleCatalog?.profileCatalog[profile]?.defaultSkills.length)
      const preview = !ready ? undefined : reusePlan
        ? this.channelSkills(reusePlan.members, selectedProjectId, undefined, candidates, bundleCatalog, scenarioCoordinatorRole(preset, reusePlan))
        : creationSkillPreview(initialComposition(preset.cliProfile, selectedProjectId, candidates, defaults))
      return {
        ...preset,
        recommendedSkills: [...defaults],
        ...(reusePlan ? { folderName: reusePlan.folderName } : {}),
        suggestedName,
        nameConflict,
        skills,
        skillPreviewDigest: preview?.digest,
        profileTotalSkills: entry ? Object.keys(entry.skills).length : 0,
        reusePlan,
      }
    })

    return {
      folderNames: folders.map(folder => folder.name),
      channelRuntimes: channelRuntimeCatalog(),
      cliBundleReady: cliProfiles.every(entry => entry.initialSkills !== undefined),
      bundleDigest: bundleCatalog?.bundleDigest ?? null,
      categoryLabels: SETUP_SCENARIO_CATEGORY_LABELS,
      selectedProject: targetProject ? { id: String(targetProject.id), name: String(targetProject.name ?? targetProject.id) } : null,
      cliProfiles,
      projects: visibleProjects.map(p => ({
        id: String(p.id), name: String(p.name ?? p.id),
        ...(actor.canViewProjectPaths && !actor.readOnly && !actor.allowedProjectIds ? { rootPath: p.rootPath } : {}),
      })),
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
    validateUnassignedRoles(preset.id, input)
    if (input.prototypePreview && (!actor.canGrantPrototypePreview || input.mode !== 'apply_now' || !input.projectId ||
        (preset.kind === 'assistant' && !['spec','test','frontend'].includes(preset.cliProfile)))) {
      throw new WorkbenchError('FORBIDDEN', '请在本机工作台选择工程后为可预览成员直接创建并授权。', 403)
    }
    const { id: sessionId, runtime } = this.guide.activeSelection(actor)
    if (input.setupSessionId && sessionId !== input.setupSessionId) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '搭建会话已切换，请先核对原会话的创建结果。', 409)
    }
    const digest = sha256(JSON.stringify([preset.id, input]))
    const cacheKey = input.idempotencyKey ? sessionId + ':' + input.idempotencyKey : null
    if (cacheKey) {
      const cached = this.idempotencyCache.get(cacheKey)
      const persisted = cached ? this.setup.getProposal(cached.proposal.id) : this.setup.listProposalsForConversation(sessionId)
        .find(p => p.scenarioRequest?.key === input.idempotencyKey || p.appliedIdempotencyKey === input.idempotencyKey)
      if (persisted) {
        if (persisted.scenarioRequest?.digest !== digest) {
          throw new WorkbenchError('CONFLICT', '同一创建请求不能更换模板、成员、权限或模型。请重新核对。',409)
        }
        if (input.mode === 'apply_now' && persisted.status !== 'applied') {
          const applied = await this.setup.applyProposal(persisted.id, {
            idempotencyKey: input.idempotencyKey, riskAcknowledged: input.riskAcknowledged,
          },actor)
          return { mode: input.mode, ...applied, primaryEntity: applied.appliedEntities.find(e => e.kind === preset.kind) ?? null,
            reusePlan: null, idempotentReplay: true }
        }
        await actor.checkReplay?.(persisted.operations)
        return { mode: input.mode, proposal: persisted, appliedEntities: persisted.appliedEntities,
          primaryEntity: persisted.appliedEntities.find(e => e.kind === preset.kind) ?? null,
          reusePlan: cached?.reusePlan ?? null, idempotentReplay: true }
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
    for (const pid of new Set(Object.values(input.memberProjects ?? {}))) {
      if (pid === selectedProjectId) continue
      candidates.push(...this.collectSkillCandidates(this.resolveTargetProject(pid,actor),null).candidates)
    }
    const plan = buildScenarioProposalPlan({
      bundleCatalog,
      channelHosts: channelRuntimeCatalog().filter(rt => rt.receiveDelegation).map(rt => rt.host),
      preset,
      customName: input.customName ?? null,
      projectId: selectedProjectId,
      runtime,
      activeAssistants,
      activeChannels,
      folders,
      skillCandidates: candidates,
      memberOverrides: input.memberOverrides, memberPermissions: input.memberPermissions, channelAccess: input.channelAccess, memberRuntimes: input.memberRuntimes,
      starterCaseId: input.starterCaseId, unassignedRoles: input.unassignedRoles,
      coordinatorRole: input.coordinatorRole, defaultRole: input.defaultRole, memberProjects: input.memberProjects,
      reuseExistingMembers: input.reuseExistingMembers,
    })

    const hostRole = plan.reusePlan && scenarioCoordinatorRole(preset, plan.reusePlan, input)
    const preview = plan.reusePlan
      ? this.channelSkills(plan.reusePlan.members, selectedProjectId, input.memberProjects, candidates, bundleCatalog, hostRole ?? undefined, input.unassignedRoles)
      : creationSkillPreview(initialComposition(preset.cliProfile, selectedProjectId, candidates, cliDefaultSkills(preset.cliProfile, bundleCatalog)))
    if (input.skillPreviewDigest !== preview.digest) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '成员、负责工程、CLI 默认技能或来源已变化，请刷新预览并重新核对。', 409)
    }
    const perSeat = preset.kind === 'channel'
    const expected = input.expectedChannel
    const reusedRevisions: Record<string, number> = {}
    if (perSeat && plan.reusePlan) {
      const changed = () => new WorkbenchError('CONCURRENT_CHANGE', '频道名称、文件夹或成员配置已变化，请刷新后重新核对。', 409)
      if (expected && (expected.name !== plan.primaryName || expected.folderName !== plan.folderName)) throw changed()
      for (const member of plan.reusePlan.members) {
        if (member.roleScenarioId === 'channel-coordinator' && hostRole !== member.roleScenarioId) continue
        const reused = activeAssistants.find(a => a.id === member.selectedAssistantId)
        const preview = expected?.members[member.roleScenarioId]
        if (expected && (!preview || preview.name !== member.selectedAssistantName ||
            preview.version !== reused?.version || preview.optionsRevision !== reused?.optionsRevision)) throw changed()
        if (reused) {
          reusedRevisions['assistant:' + reused.id] = reused.version!
          reusedRevisions['assistantOptions:' + reused.id] = reused.optionsRevision!
        }
      }
    }
    if (input.mode === 'apply_now' && plan.operations.some(op => op.permission === 'requestEdit' || op.permission === 'fullAccess') && !input.riskAcknowledged) {
      throw new WorkbenchError('CONFLICT','请先核对成员工程、运行工具及写入权限。',409)
    }
    const following = plan.operations.filter(op => op.kind === 'create_assistant' && (!perSeat || !input.memberRuntimes?.[String(op.scenarioId)]))
    const guideRuntime = following.length ? await resolveSetupRuntime(this.store.directory, runtime, input.runtime) : runtime
    // Pin the resolved Pi default, so the seat probe cannot silently pick a different model.
    for (const op of following) op.runtime = guideRuntime
    const reusedSkills = 'seats' in preview ? Object.fromEntries(preview.seats.flatMap(seat =>
      seat.assistantId ? [[seat.assistantId, sha256(JSON.stringify([seat.profile, seat.projectId, seat.items]))]] : [])) : undefined
    const proposal = await this.setup.createProposal({
      scenarioRequest: { key: input.idempotencyKey, preparationId: input.preparationId, digest, perSeat, reusedSkills, prototypePreview: input.prototypePreview, ...(perSeat ? { channelTemplateId: preset.id } : {}) },
      reusedRevisions,
      conversationId: sessionId,
      jobId: `scenario:${preset.id}:${newId().slice(0, 8)}`,
      sessionKind: 'setup_guide',
      guideRuntime,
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
        riskAcknowledged: input.riskAcknowledged,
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
