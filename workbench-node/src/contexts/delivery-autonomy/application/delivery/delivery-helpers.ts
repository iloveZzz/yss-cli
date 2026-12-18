import { canReadScope, requireLive, revisionHistory } from './delivery-access.js'
import { deliveryInputs } from './delivery-continuity.js'
import { existsSync } from 'node:fs'
import type { z } from 'zod'
import {
  getDefaultAgentRuntimeRegistry,
  isActiveAgentHost,
  type AgentHostKind,
} from '../../../agent-runtime/index.js'
import {
  pinProjectCheckout,
  type DeliveryCandidate,
  type ScopedVerifierService,
} from '../../../execution-sandbox/index.js'
import { acceptedClauses, getRoot, type Workbench } from '../../../spec-governance/index.js'
import { isRepoFactFile, normalizeRelativePath } from '../../../../kernel/paths.js'
import { recordedJob } from '../../../../kernel/storage/history.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../../store.js'
import {
  acceptanceItem,
  isEvidenceBasisAvailable,
  MAX_ACCEPTANCE_ITEMS,
  MAX_ACCEPTANCE_TEXT_BYTES,
  parseSpecAcceptanceItems,
  type DeliveryAcceptanceItem,
} from '../../infrastructure/bot-delivery-evidence.js'
import type { DeliveryRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import {
  asDeliveryTask,
  candidateBranch,
  candidatePath,
  currentScope,
  DELIVERY_CANDIDATE_KIND,
  DELIVERY_FROZEN_KIND,
  DELIVERY_SESSION_KIND,
  DELIVERY_TASK_KIND,
  sessionKey,
  sessionsDirForRound,
  targetSchema,
  toBotCheckout,
  type DeliveryTeamBinding,
  type DeliveryWindow,
  type InFlightRun,
  type ResolvedTarget,
  type StoredDeliveryTask,
  type StoredFrozenRef,
  type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'

export interface DeliveryTeamBridgePort {
  verifyDeliveryManagement?: (task: StoredDeliveryTask) => Promise<void>
  deliveryQueueBlocker?: (task: StoredDeliveryTask) => string | null
  resolveTeamBindingForCreate: (params: {
    deliveryId: string
    specId: string
    specDigest: string
    implementProjectId: string
    selectedItems: readonly string[]
    input?: {
      mode: 'teamBound' | 'localOnly'
      projectId?: string
      teamSpecId?: string
      roundId?: string
      goalVersion?: string
      stepId?: string
      offlineDraft?: boolean
    }
  }) => Promise<DeliveryTeamBinding | undefined>
  checkTeamConsistency: (
    task: StoredDeliveryTask,
    options?: { allowCachedWhenOffline?: boolean, persistDrift?: boolean },
  ) => Promise<{ ok: boolean, reason?: string, window?: DeliveryWindow }>
}

export interface DeliveryMemoryFactsPort {
  getInjectableFactsForProject: (
    projectId: string,
    recallInput: string,
  ) => {
    resident: ReadonlyArray<{ topic: string, text: string }>
    topicRecalled: ReadonlyArray<{ topic: string, text: string }>
    memoryUsage?: import('../../../../kernel/runtime/memory-security.js').MemoryUsage
    topicHitReasons: ReadonlyArray<{ topic: string, hitReason: string }>
  }
}

export interface DeliveryEpisodicLogPort {
  record: (entry: {
    scopeKind: 'delivery' | 'mandate'
    projectId: string
    deliveryId: string
    mandateId?: string
    specId: string
    title: string
    summary: string
    filesChangedCount: number
    outcome: 'accepted' | 'rejected' | 'frozen' | 'suspended'
  }) => unknown
  buildRecentWorkBrief: (opts: {
    layer: 'project'
    projectId: string
    isMandateClean?: boolean
  }) => { text: string | null, count?: number }
}

export interface DeliveryRepoFactsBundle {
  readonly files: ReadonlyArray<{ status: string }>
  readonly securityState: 'clean' | 'blocked_or_removed'
}

export interface DeliverySkillDescriptor {
  readonly sourceFingerprint?: string
  readonly referenceContents?: Record<string,string>
  readonly referenceDigests?: Record<string,string>
  readonly id: string
  readonly name: string
  readonly description: string
  readonly source: string
  readonly projectId: string | null
  readonly relPath: string
  readonly absPath?: string
  readonly fingerprint: string
  readonly content: string
  readonly available: boolean
  readonly reason: string | null
  readonly enabled: boolean
}

export interface DeliveryAssistantOptions {
  readonly defaultSandbox?: boolean
  readonly [key: string]: unknown
}

export interface DeliveryScopedReadOnlyToolHandlers {
  readonly onSearchMemoryAndHistory: (input: {
    query: string
    scope?: string
    since?: string
    cursor?: string
  }) => Promise<{ text: string, isError?: boolean }>
  readonly onReadProjectWiki: (input: {
    action: 'list' | 'search' | 'read'
    target?: 'project' | 'home'
    path?: string
    query?: string
  }) => Promise<{ text: string, isError?: boolean }>
  readonly onReadSkill: (input: { skillId: string }) => Promise<{ text: string, isError?: boolean }>
}

export interface DeliveryCognitionPorts {
  readonly loadRepoProjectFacts?: (rootPath: string) => DeliveryRepoFactsBundle
  readonly formatRepoFactsForPrompt?: (
    bundle: DeliveryRepoFactsBundle | null | undefined,
    allowReadOriginal?: (relPath: string) => boolean,
  ) => string | null
  readonly isRepoFactExplicitlyAuthorized?: (relPath: string, explicitWritePaths: readonly string[]) => boolean
  readonly parseBotAssistantOptions?: (raw: ModelRow | null) => DeliveryAssistantOptions
  readonly discoverDeliverySkills?: (
    workbench: Workbench,
    assistantId: string,
    projectId: string,
    root: string,
    options: DeliveryAssistantOptions,
    projectPathAllowed?: (relPath: string) => boolean,
  ) => Promise<DeliverySkillDescriptor[]>
  readonly freezeSkill?: (row: DeliverySkillDescriptor,root:string)=>Promise<{content:string,referenceContents:Record<string,string>,referenceDigests?:Record<string,string>}>
  readonly createScopedReadOnlyTools?: (config: {
    sessionKey: string
    workbench: Workbench
    store: WorkbenchStore
    searchService: unknown
    scope: { kind: 'delivery', projectId: string }
    skillCheckoutRoot?: string
    skillPathAllowed?: (relPath: string) => boolean
    enabledSkills: readonly DeliverySkillDescriptor[]
    onTrace?: (evt: Record<string, unknown>) => void
  }) => DeliveryScopedReadOnlyToolHandlers
}

export interface DeliveryCiVerificationResult {
  readonly outcome: 'passed' | 'unverified'
  readonly reference: string
  readonly basisText: string
  readonly reason: string
  readonly repoOrigin: string
  readonly repoSlug: string
  readonly targetId?: string | number | null
  readonly jobId?: string | number | null
}

export interface DeliveryCiVerifierPorts {
  readonly mergeRequestSources: (
    store: WorkbenchStore,
    signal: AbortSignal,
  ) => Promise<{
    projects: ReadonlyArray<{
      projectId: string
      candidates: ReadonlyArray<{ selected: boolean, repositoryId: string }>
    }>
    repositories: ReadonlyArray<{ id: string, platform: string, [key: string]: unknown }>
  }>
  readonly verifyGitHubCiRun: (params: {
    repoRoot: string
    repo: { id: string, platform: string, [key: string]: unknown }
    frozen: {
      id: string
      revision: number
      digest: string
      baseline: string
      prefix: string
      losslessTreeOid: string | null
      changes: unknown[]
    }
    ciRef: string
    resolveBlob: (hash: string, size?: number) => Uint8Array
  }) => Promise<DeliveryCiVerificationResult>
  readonly verifyGitLabCiJob: (params: {
    repoRoot: string
    repo: { id: string, platform: string, [key: string]: unknown }
    frozen: {
      id: string
      revision: number
      digest: string
      baseline: string
      prefix: string
      losslessTreeOid: string | null
      changes: unknown[]
    }
    jobRef: string
    resolveBlob: (hash: string, size?: number) => Uint8Array
  }) => Promise<DeliveryCiVerificationResult>
}

export interface BotDeliveryServiceDeps {
  readonly verifiers?: ScopedVerifierService
  readonly deliveryRepo?: DeliveryRepository
  readonly findJob?: (jobId: string) => ModelRow | null
  readonly findBotCatalog?: () => ModelRow | null
  readonly findAssistantOptions?: (assistantId: string) => ModelRow | null
  readonly assertProjectNotLockedByRecovery?: (store: WorkbenchStore, projectId: string) => void
  readonly ciVerifier?: DeliveryCiVerifierPorts
  readonly teamBridge?: DeliveryTeamBridgePort
  readonly acquireProjectWriteClaim?: (
    rootPath: string,
    title: string,
  ) => Promise<{ canonicalKey?: string, release: () => void }> | { canonicalKey?: string, release: () => void }
  readonly memoryFacts?: DeliveryMemoryFactsPort
  readonly episodicLog?: DeliveryEpisodicLogPort
  readonly botSearch?: unknown
  readonly cognition?: DeliveryCognitionPorts
}

export interface DeliveryRuntimeContext {
  readonly workbench: Workbench
  readonly store: WorkbenchStore
  readonly deliveryRepo: DeliveryRepository
  readonly deps?: BotDeliveryServiceDeps
  readonly onChanged?: () => void
  readonly activeRuns: Map<string, InFlightRun>
  readonly dispatching: Map<string, string>
  readonly canceling: Set<string>
  readonly accepting: Map<string, string>
  readonly preparingWorkspaces: Set<string>
  readonly isClosing: () => boolean
  readonly setClosing: (value: boolean) => void
  readonly isMandateOccupied: (deliveryId: string) => boolean
  readonly findJob: (jobId: string) => ModelRow | null
  readonly findBotCatalog: () => ModelRow | null
  readonly findAssistantOptions: (assistantId: string) => ModelRow | null
}

export function defaultIsRepoFactExplicitlyAuthorized(relPath: string, explicitWritePaths: readonly string[]): boolean {
  if (!isRepoFactFile(relPath)) return true
  const target = relPath.trim().replace(/^\/+/, '').toLowerCase()
  return explicitWritePaths.some(p => p.trim().replace(/^\/+|\/+$/g, '').toLowerCase() === target)
}

export function defaultParseAssistantOptions(raw: ModelRow | null): DeliveryAssistantOptions {
  if (!raw || typeof raw !== 'object') return { defaultSandbox: false }
  return {
    ...raw,
    defaultSandbox: raw.defaultSandbox === true,
  }
}

export function loadDeliveryTask(ctx: DeliveryRuntimeContext, id: string): StoredDeliveryTask {
  const task = asDeliveryTask(ctx.deliveryRepo.find(DELIVERY_TASK_KIND, opaqueId.parse(id)))
  if (!task) throw new WorkbenchError('NOT_FOUND', 'Bot 交付任务不存在。', 404)
  return task
}

export function assertDeliveryTaskVersion(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask): void {
  if (loadDeliveryTask(ctx, task.id).version !== task.version) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '交付任务已被更新，请刷新当前状态后重试。', 409)
  }
}

export function assertProjectReadable(ctx: DeliveryRuntimeContext, projectId: string): void {
  if (ctx.workbench.project(projectId).active !== true) {
    throw new WorkbenchError('NOT_FOUND', '原任务关联的工程已不可访问。', 404)
  }
}

export function loadDeliveryJob(ctx: DeliveryRuntimeContext, jobId: string): ModelRow | null {
  const raw = ctx.findJob(jobId)
  return raw ? recordedJob(raw) : null
}

export function hasDeliveryJobReport(ctx: DeliveryRuntimeContext, jobId: string): boolean {
  let cursor = 0
  for (;;) {
    const events = ctx.store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
    const last = events[events.length - 1]
    if (!last) return false
    if (
      events.some((evt) => {
        if (evt.kind !== 'item/completed') return false
        const item = evt.payload.item as Record<string, unknown> | undefined
        return item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim().length > 0
      })
    ) {
      return true
    }
    cursor = last.id
  }
}

export async function resolveDeliverySource(ctx: DeliveryRuntimeContext, specId: string): Promise<{
  source: Record<string, unknown> & { specId: string, title: string, version: string }
  items: DeliveryAcceptanceItem[]
  markdown: string
  spec: ModelRow
  project: ModelRow
}> {
  const spec = ctx.workbench.spec(opaqueId.parse(specId))
  const project = ctx.workbench.project(String(spec.projectId))
  const rootPath = getRoot(project)
  const adopted = acceptedClauses(ctx.workbench, spec)
  const markdown = adopted?.text ?? ctx.workbench.source(specId).text
  const version = adopted?.digest ?? ctx.workbench.adoptedVersion(spec, rootPath)
  const pinned = await pinProjectCheckout(String(project.id), rootPath)
  const items = adopted ? adopted.clauses.filter(clause => !adopted.unavailable.includes(clause.id))
    .map(clause => acceptanceItem(clause.id, clause.rule)) : parseSpecAcceptanceItems(markdown)
  const artifactDigest = adopted?.sourceDigest ?? (typeof spec.artifactDigest === 'string' ? spec.artifactDigest : sha256(markdown))
  return {
    source: {
      specId,
      title: String(spec.title ?? specId),
      checkout: toBotCheckout(project, pinned),
      version,
      artifactDigest,
      ...(adopted && { partial: true, unavailable: adopted.unavailable }),
    },
    items,
    markdown,
    spec,
    project,
  }
}

export function inspectAssistantScope(
  ctx: DeliveryRuntimeContext,
  assistantId: string,
  projectId: string,
  paths: readonly string[],
  requireEdit: boolean,
): {
  assistant: ModelRow
  settings: Record<string, unknown>
  permissionLimit: 'readOnly' | 'requestEdit'
  folderMode: 'default' | 'selected' | 'blocked'
  allowedFolders: string[]
  effectiveConfigDigest: string
  runtimeHost: AgentHostKind
} {
  const catalog = ctx.findBotCatalog()
  const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
  const assistant = assistants.find(a => a.id === assistantId && a.archived !== true)
  if (!assistant) {
    throw new WorkbenchError('CONFLICT', `助手 ${assistantId} 不存在或已归档，请重新核对配置。`, 409)
  }
  const settings = (assistant.settings ?? {}) as Record<string, unknown>
  const runtime = (settings.runtime ?? {}) as Record<string, unknown>
  const adapter = typeof runtime.host === 'string' && getDefaultAgentRuntimeRegistry().get(runtime.host)
  if (!isActiveAgentHost(runtime.host) || !adapter || !adapter.automation?.isolatedExecution ||
      !(requireEdit ? adapter.automation.candidateWrite : adapter.automation.readOnly)) {
    throw new WorkbenchError('INVALID_INPUT', '当前助手的运行时不支持本次隔离交付。')
  }
  const model = runtime.model as { provider?: unknown; id?: unknown } | undefined
  if (adapter.requiresExplicitModel && (!model || typeof model.id !== 'string' || typeof model.provider !== 'string')) {
    throw new WorkbenchError('INVALID_INPUT', '请先为交付助手选择服务商和模型。')
  }
  adapter.validateTarget?.(ctx.store.directory, model as { provider: string; id: string } | undefined)
  const runtimeHost: AgentHostKind = runtime.host
  const rawOpts = ctx.findAssistantOptions(assistantId)
  const permissionLimit: 'readOnly' | 'requestEdit' =
    rawOpts?.permission === 'readOnly' ? 'readOnly' : 'requestEdit'
  if (requireEdit && permissionLimit !== 'requestEdit') {
    throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 当前权限上限为仅只读，禁止授权编辑。`, 409)
  }
  const rawFolders =
    rawOpts?.folders && typeof rawOpts.folders === 'object' && !Array.isArray(rawOpts.folders)
      ? (rawOpts.folders as Record<string, Record<string, unknown>>)
      : {}
  const projFolder = rawFolders[projectId]
  const folderMode: 'default' | 'selected' | 'blocked' =
    projFolder?.mode === 'blocked' ? 'blocked' : projFolder?.mode === 'selected' ? 'selected' : 'default'
  const allowedFolders =
    folderMode === 'selected' && projFolder?.directories && typeof projFolder.directories === 'object' && !Array.isArray(projFolder.directories)
      ? Object.keys(projFolder.directories as Record<string, unknown>).map(normalizeRelativePath).sort()
      : []
  if (folderMode === 'blocked') {
    throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 已被禁止访问目标工程 ${projectId} 的文件。`, 409)
  }
  if (folderMode === 'selected') {
    if (allowedFolders.length === 0) {
      throw new WorkbenchError('CONFLICT', `助手 ${String(settings.name ?? assistantId)} 在目标工程未配置有效允许目录。`, 409)
    }
    for (const rel of paths) {
      const covered = allowedFolders.some(dir => rel === dir || rel.startsWith(`${dir}/`))
      if (!covered) {
        throw new WorkbenchError('CONFLICT', `路径 ${rel} 超出助手 ${String(settings.name ?? assistantId)} 的允许目录范围。`, 409)
      }
    }
  }
  const skillsObj =
    rawOpts?.skills && typeof rawOpts.skills === 'object' && !Array.isArray(rawOpts.skills)
      ? (rawOpts.skills as Record<string, unknown>)
      : {}
  const effectiveConfigDigest = sha256(
    JSON.stringify({
      assistantId,
      version: typeof assistant.version === 'number' ? assistant.version : 0,
      archived: assistant.archived === true,
      instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
      profile: typeof settings.profile === 'string' ? settings.profile : 'custom',
      runtime,
      optionsRevision: typeof rawOpts?.revision === 'number' ? rawOpts.revision : 0,
      permissionLimit,
      folderMode,
      allowedFolders,
      skills: Object.keys(skillsObj).sort().map(k => [k, skillsObj[k]]),
    }),
  )
  return { assistant, settings, permissionLimit, folderMode, allowedFolders, effectiveConfigDigest, runtimeHost }
}

export function verifyTargetStillValid(
  ctx: DeliveryRuntimeContext,
  target: ResolvedTarget,
  requireEdit: boolean,
): void {
  const project = ctx.workbench.project(target.projectId)
  if (project.active === false) {
    throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? target.projectId)} 已停用或归档。`, 409)
  }
  const inspected = inspectAssistantScope(ctx, target.assistantId, target.projectId, target.paths, requireEdit)
  if (inspected.folderMode === 'selected' && !target.paths.length) {
    throw new WorkbenchError('CONFLICT', '原任务缺少有效目录限制，请核对新修订。', 409)
  }
  if (target.effectiveConfigDigest && inspected.effectiveConfigDigest !== target.effectiveConfigDigest) {
    throw new WorkbenchError(
      'CONCURRENT_CHANGE',
      `助手 ${target.assistantName} 的生效配置（指令、权限、目录或技能）已发生变化，请重新核对后再执行。`,
      409,
    )
  }
}

export async function verifySpecSourceUnchanged(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
): Promise<DeliveryWindow | undefined> {
  requireLive(task)
  if (task.teamBinding?.mode === 'teamBound') {
    const check = await ctx.deps?.teamBridge?.checkTeamConsistency(task, { persistDrift: true })
    if (!check?.ok) throw new WorkbenchError('CONFLICT', check?.reason || '无法在线核实团队原步骤及授权，已暂停。', 409)
    assertDeliveryTaskVersion(ctx, task)
    deliveryInputs(ctx.store, task)
    return check.window
  }
  deliveryInputs(ctx.store, task)
  const resolved = await resolveDeliverySource(ctx, task.source.specId)
  if (task.source.partial && resolved.source.partial && resolved.source.version === task.source.version) {
    if (currentScope(task).items.some(item => !resolved.items.some(row => row.id === item.id && row.text === item.text))) {
      throw new WorkbenchError('CONFLICT', '委托采用的原条款或关联材料待核对。', 409)
    }
    return
  }
  const expectedDigest = typeof task.source.artifactDigest === 'string' ? task.source.artifactDigest : null
  const currentDigest = typeof resolved.source.artifactDigest === 'string' ? resolved.source.artifactDigest : null
  if (resolved.source.version !== task.source.version || (expectedDigest && currentDigest && expectedDigest !== currentDigest)) {
    throw new WorkbenchError(
      'CONCURRENT_CHANGE',
      '规格或材料已变化，请查看差异后更新任务版本或创建关联任务。',
      409,
    )
  }
}

export async function resolveDeliveryTarget(
  ctx: DeliveryRuntimeContext,
  raw: z.infer<typeof targetSchema>,
  _specProjectId: string,
  role: 'implement' | 'review' = 'implement',
): Promise<ResolvedTarget> {
  const project = ctx.workbench.project(raw.projectId)
  if (project.active === false) {
    throw new WorkbenchError('CONFLICT', `目标工程 ${String(project.name ?? raw.projectId)} 已停用或归档。`, 409)
  }
  const rootPath = getRoot(project)
  if (raw.paths.some(path => path.trim() === '*' || path.trim() === '**')) {
    throw new WorkbenchError('INVALID_INPUT', '请填写具体文件或目录，全部范围请直接选择「全部允许路径」。')
  }
  const paths = [...new Set(raw.paths.map(normalizeRelativePath))].sort()
  const inspected = inspectAssistantScope(ctx, raw.assistantId, raw.projectId, paths, false)
  const settings = inspected.settings
  const runtime = (settings.runtime ?? {}) as Record<string, unknown>
  const rawModel = runtime.model as { provider?: string, id?: string } | null | undefined
  const model =
    rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
      ? { provider: rawModel.provider, id: rawModel.id }
      : null
  const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null
  const pinned = await pinProjectCheckout(raw.projectId, rootPath)
  const base = raw.base?.trim()
  if (role === 'implement' && base && ![pinned.expectedHead, pinned.expectedBranch, 'HEAD'].includes(base)
      && !(/^[0-9a-f]{7,64}$/i.test(base) && pinned.expectedHead.startsWith(base.toLowerCase()))) {
    throw new WorkbenchError('CONFLICT', '候选基线与登记工程的当前检出不一致，请先核对实际提交。', 409)
  }
  return {
    projectId: raw.projectId,
    assistantId: raw.assistantId,
    assistantName: String(settings.name ?? raw.assistantId),
    runtimeHost: inspected.runtimeHost,
    model,
    thinkingLevel,
    instruction: typeof settings.instruction === 'string' ? settings.instruction : '',
    checkout: pinned,
    base: raw.base?.trim() || null,
    // Draft keeps the chosen mode. Only the resolved target may feed tools and previews.
    paths: paths.length || inspected.folderMode !== 'selected' ? paths : inspected.allowedFolders,
    effectiveConfigDigest: inspected.effectiveConfigDigest,
    permissionLimit: inspected.permissionLimit,
    folderMode: inspected.folderMode,
    allowedFolders: inspected.allowedFolders,
  }
}

export function filterScopeItems(
  allItems: DeliveryAcceptanceItem[],
  selectedIds: string[],
  mode?: DeliveryTeamBinding['mode'],
): DeliveryAcceptanceItem[] {
  const selected = new Set(selectedIds.map(s => s.trim().toUpperCase()))
  const missingId = [...selected].find(id => !allItems.some(item => item.id === id))
  if (missingId) {
    throw new WorkbenchError('INVALID_INPUT', `Spec 中不存在验收项：${missingId}`)
  }
  // Team mandatory items are enforced by the bound step, never by another step in the same document.
  const filtered = allItems.filter(item => selected.has(item.id) || (mode !== 'teamBound' && item.mandatory))
  if (!filtered.length) throw new WorkbenchError('INVALID_INPUT', '请至少选择一项验收项。')
  if (filtered.length > MAX_ACCEPTANCE_ITEMS || filtered.some(i => Buffer.byteLength(i.text, 'utf8') > MAX_ACCEPTANCE_TEXT_BYTES)) {
    throw new WorkbenchError('INVALID_INPUT', '选定验收范围超过单轮可核对上限（48 项 / 12 KiB）。')
  }
  return filtered
}

export function computeAcceptanceBasis(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  frozen: StoredFrozenRef,
) {
  const scope = currentScope(task)
  const evidence = task.evidences.filter(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const missing = []
  let readyAt = frozen.createdAt
  for (const item of scope.items) {
    const rows = evidence.filter(row => row.input.itemId === item.id)
    const failed = rows.some(row => row.input.outcome === 'failed')
    const valid = !failed && rows.findLast(row => row.input.outcome === 'passed' && row.input.kind
      && isEvidenceBasisAvailable(ctx.store, row.id, frozen))
    if (valid) {
      // For new tasks an explicit experience requirement needs an operator observation.
      const experience = scope.draft.purpose && /约定体验|体验签收|需人工体验/.test(item.text)
      if (experience && !rows.some(row => row.basisKind === 'manualObservation' && row.input.outcome === 'passed'
          && row.input.kind && isEvidenceBasisAvailable(ctx.store, row.id, frozen))) {
        missing.push({ id: item.id, reason: '待体验' })
        continue
      }
      if (experience && /客观实测/.test(item.text) && !rows.some(row => row.basisKind !== 'manualObservation'
          && row.input.outcome === 'passed' && row.input.kind && isEvidenceBasisAvailable(ctx.store, row.id, frozen))) {
        missing.push({ id: item.id, reason: '待客观实测' })
        continue
      }
      if (valid.createdAt > readyAt) readyAt = valid.createdAt
      continue
    }
    const outcome = failed ? 'failed' : rows.at(-1)?.input.outcome
    const reason = outcome === 'passed' ? '逐项实测依据或原件缺失'
      : outcome === 'failed' ? '验证失败'
        : outcome === 'unverified' ? '待核实'
          : outcome === 'notRun' ? '尚未执行'
            : task.evidences.some(row => row.frozenId !== frozen.id && row.input.itemId === item.id && row.input.outcome === 'passed')
              ? '仅有旧版凭证' : '尚未执行'
    missing.push({ id: item.id, reason })
  }
  const reviewRequired = Boolean(scope.review || (scope.draft.purpose && scope.items.some(item => item.independentReview)))
  const review = task.reviews.findLast(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const reviewClear = Boolean(review?.clear && hasDeliveryJobReport(ctx, review.jobId))
  if (reviewClear && review && review.createdAt > readyAt) readyAt = review.createdAt
  return { missing, reviewRequired, reviewClear, review, readyAt }
}

export function buildDeliveryTaskView(
  ctx: DeliveryRuntimeContext,
  task: StoredDeliveryTask,
  requestedSpecId?: string,
) {
  if (requestedSpecId && task.source.specId !== requestedSpecId) {
    throw new WorkbenchError('CONFLICT', '交付任务与当前查看的 Spec 不匹配。', 409)
  }
  const scope = currentScope(task)
  const candidate = ctx.deliveryRepo.find(DELIVERY_CANDIDATE_KIND, scope.candidateKey) as DeliveryCandidate | null
  const candidateMissing = Boolean(candidate && !existsSync(candidate.worktree))
  const canRevise = !task.trash && ['draft','review','returned'].includes(task.status)
  const allowed = new Map(task.scopes.filter(s => canReadScope(ctx, task, s.revision)).map(s => [s.revision, s]))

  const attempts = task.attempts
    .filter(a => a.readable && (!a.withdrawn || a.jobId) && allowed.has(a.revision))
    .map((a) => {
      const job = a.jobId ? loadDeliveryJob(ctx, a.jobId) : null
      const original = allowed.get(a.revision)!
      const target = a.input.role === 'review' && original.review ? original.review : original.implement
      const sess = ctx.deliveryRepo.find(
        DELIVERY_SESSION_KIND,
        sessionKey(task.id, a.revision, a.input.role),
      )
      const sessionHost: AgentHostKind = isActiveAgentHost(sess?.host) ? sess.host : (a.runtimeHost ?? 'dsh')
      const sessionId = typeof sess?.sessionId === 'string' ? sess.sessionId : null
      const sessionAvailable =
        sessionId !== null &&
        getDefaultAgentRuntimeRegistry().prepareSession(sessionHost, {
          sessionsDir: sessionsDirForRound(ctx.store.directory, task.id, a.revision, a.input.role, sess?.contextGeneration),
          sessionId,
          sessionFile: typeof sess?.piSessionFile === 'string' ? sess.piSessionFile : null,
        }).available
      const jobError =
        job?.error && typeof job.error === 'object'
          ? { message: String((job.error as Record<string, unknown>).message ?? '执行失败') }
          : undefined
      return {
        id: a.id,
        requestId: a.requestId,
        revision: a.revision,
        role: a.input.role,
        inspect: a.input.inspect,
        findings: a.findings,
        checks: a.checks,
        edit: a.input.edit,
        readable: a.readable,
        withdrawn: a.withdrawn,
        stopRequested: a.stopRequested,
        settledLocallyAt: a.settledLocallyAt,
        frozenId: a.frozenId,
        job: job
          ? {
              id: String(job.id),
              status: String(job.status),
              assistant: target.assistantName,
              startedAt: typeof job.agentStartedAt === 'string' ? job.agentStartedAt : null,
              dispatchUncertain: job.agentDispatchUncertain === true,
              ...(jobError ? { error: jobError } : {}),
            }
          : null,
        sessionId,
        sessionAvailable,
      }
    })

  const currentFreezes = task.freezes.filter(f => f.revision === scope.revision)
  const latestFrozenRef = currentFreezes[currentFreezes.length - 1] ?? null
  const frozenDetail = latestFrozenRef
    ? (ctx.deliveryRepo.find(DELIVERY_FROZEN_KIND, latestFrozenRef.id) as StoredFrozenSnapshot | null)
    : null

  let currentReport = false
  if (latestFrozenRef) {
    const reviewAttempt = [...task.attempts]
      .reverse()
      .find(a => a.revision === scope.revision && a.input.role === 'review' && a.frozenId === latestFrozenRef.id && a.jobId)
    if (reviewAttempt?.jobId) {
      const job = loadDeliveryJob(ctx, reviewAttempt.jobId)
      if (job?.status === 'completed' && typeof job.agentStartedAt === 'string' && hasDeliveryJobReport(ctx, reviewAttempt.jobId)) {
        currentReport = true
      }
    }
    if (!currentReport) {
      currentReport = task.reviews.some(
        r => r.revision === scope.revision && r.frozenId === latestFrozenRef.id && hasDeliveryJobReport(ctx, r.jobId),
      )
    }
  }

  const project = ctx.workbench.project(scope.implement.projectId)
  const implementCheckout = toBotCheckout(project, scope.implement.checkout)
  const reviewCheckout = scope.review
    ? toBotCheckout(ctx.workbench.project(scope.review.projectId), scope.review.checkout)
    : null

  const evidence = task.evidences.filter(ev => allowed.has(ev.revision))
    .map((ev) => {
      const ref = task.freezes.find(f => f.id === ev.frozenId && f.revision === ev.revision)
      const basisAvailable = ref
        ? isEvidenceBasisAvailable(ctx.store, ev.id, { id: ref.id, revision: ref.revision, digest: ref.digest })
        : false
      const current = latestFrozenRef !== null && ev.revision === scope.revision && ev.frozenId === latestFrozenRef.id
      const effectiveOutcome =
        ev.input.outcome === 'passed' && (!ev.input.kind || !basisAvailable) ? 'unverified' : ev.input.outcome
      return {
        id: ev.id,
        frozenId: ev.frozenId,
        input: ev.input,
        checkout: ev.checkout,
        operator: ev.operator,
        createdAt: ev.createdAt,
        basisKind: ev.basisKind,
        basisAvailable,
        canAttachBasis: !task.trash && current && ev.basisKind === null,
        effectiveOutcome,
        current,
      }
    })

  const reviews = task.reviews.filter(r => allowed.has(r.revision)).map((r) => {
    const events = ctx.store.eventsThrough(r.jobId, 0, Number.MAX_SAFE_INTEGER)
    let reportText = ''
    for (const evt of events) {
      if (evt.kind !== 'item/completed') continue
      const item = evt.payload.item as Record<string, unknown> | undefined
      if (typeof item?.text === 'string' && item.text.trim()) {
        reportText = item.text.trim()
      }
    }
    return {
      ...r,
      ...(reportText ? { reportExcerpt: reportText.slice(0, 8000) } : {}),
    }
  })

  return {
    id: task.id,
    version: task.version,
    status: task.status,
    source: task.source,
    blocked: task.blocked,
    canRevise,
    currentReport,
    scope: {
      revision: scope.revision,
      draft: scope.draft,
      items: scope.items,
      implement: {
        checkout: implementCheckout,
        base: scope.implement.base ?? scope.implement.checkout.expectedBranch ?? 'HEAD',
        paths: scope.implement.paths,
      },
      review: scope.review && reviewCheckout
        ? {
            checkout: reviewCheckout,
            base: scope.review.base ?? scope.review.checkout.expectedBranch ?? 'HEAD',
            paths: scope.review.paths,
          }
        : null,
    },
    candidate: {
      path: candidatePath(ctx.store.directory, scope.candidateKey),
      branch: candidateBranch(scope.candidateKey),
      created: Boolean(candidate),
      missing: candidateMissing,
    },
    rounds: attempts,
    attempts,
    frozen: frozenDetail,
    trash: task.trash,
    revisions: revisionHistory(ctx, task, allowed),
    freezes: task.freezes.filter(f => allowed.has(f.revision)),
    acceptanceBasis: latestFrozenRef && frozenDetail ? computeAcceptanceBasis(ctx, task, latestFrozenRef) : null,
    evidence,
    reviews,
    receipts: task.receipts.filter(r => allowed.has(r.frozen.revision)),
    ...(task.teamBinding ? { teamBinding: task.teamBinding } : {}),
    ...(task.handoffOrigin ? { handoffOrigin: task.handoffOrigin } : {}),
    ...(task.returnedOrigin ? { returnedOrigin: task.returnedOrigin } : {}),
  }
}
