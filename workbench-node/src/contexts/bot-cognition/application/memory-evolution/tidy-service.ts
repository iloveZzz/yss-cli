import { identifier, opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import {
  assertNoMemorySecrets,
  computeMemoryBudget,
  type BotMemoryFactsService,
  type StoredProjectFact,
} from '../../infrastructure/bot-memory-facts.js'
import {
  countActiveSavedMemories,
  MAX_MEMORY_ENTRIES,
  parseBotAssistantOptions,
  validateBotMemoryText,
  type LocalBotsAdmin,
} from '../admin/local-bots-admin.js'
import {
  resolvePreferredZeroToolRuntime,
  runIsolatedZeroToolPrompt,
  type PreferredZeroToolRuntime,
  type ZeroToolRuntimeLookup,
} from '../handoff/handoff-runtime.js'
import {
  asTidyPlan,
  BOT_TIDY_PLAN_KIND,
  DEFAULT_EVOLUTION_TIMEOUT_MS,
  extractJsonObject,
  tidyModelOutputSchema,
  type MemoryEvolutionActor,
  type MemoryEvolutionCallbacks,
  type StoredTidyPlan,
  type TidyModelRunner,
  type TidyOperation,
  type TidyScope,
} from './types.js'

export interface TidyServiceDeps {
  readonly store: WorkbenchStore
  readonly memoryFacts: BotMemoryFactsService
  readonly botsAdmin: LocalBotsAdmin
  readonly directoryRepo: Pick<BotDirectoryRepository, 'find' | 'list'>
  readonly memoryRepo: Pick<BotMemoryRepository, 'find' | 'list' | 'save' | 'delete'>
  readonly runtimeLookup: ZeroToolRuntimeLookup
  readonly getCallbacks: () => MemoryEvolutionCallbacks
}

/**
 * FR-07: Guided Tidy-up sub-service.
 * Zero-tool read-only analysis enforcing all 4 deterministic guardrails, revision optimistic lock,
 * composite LIFO Undo journal, 30-day suppression fingerprints, and Category B invalidation on retire/merge.
 */
export class BotTidyService {
  private readonly inFlightTidy = new Map<string, { planId: string, controller: AbortController }>()
  private readonly activeControllers = new Map<string, AbortController>()
  private runnerOverride?: TidyModelRunner

  constructor(private readonly deps: TidyServiceDeps) {}

  setRunnerOverride(runner: TidyModelRunner | undefined): void {
    this.runnerOverride = runner
  }

  reconcileInFlight(now: string): void {
    for (const row of this.deps.memoryRepo.list(BOT_TIDY_PLAN_KIND)) {
      const p = asTidyPlan(row)
      if (p && p.status === 'analyzing') {
        this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, p.id, {
          ...p,
          status: 'failed',
          failureReason: '服务冷重启已终止在途记忆体检任务（绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
  }

  cleanupByTarget(filter: {
    assistantId?: string
    projectId?: string
  }): void {
    for (const row of this.deps.memoryRepo.list(BOT_TIDY_PLAN_KIND)) {
      const p = asTidyPlan(row)
      if (!p) continue
      if (
        (filter.assistantId && p.scope === 'personal' && p.ownerId === filter.assistantId)
        || (filter.projectId && p.scope === 'project_fact' && p.ownerId === filter.projectId)
      ) {
        this.activeControllers.get(p.id)?.abort()
        this.activeControllers.delete(p.id)
        this.deps.memoryRepo.delete(BOT_TIDY_PLAN_KIND, p.id)
      }
    }
  }

  listTidyPlans(scope?: TidyScope, ownerId?: string): StoredTidyPlan[] {
    return this.deps.memoryRepo.list(BOT_TIDY_PLAN_KIND)
      .map(asTidyPlan)
      .filter((p): p is StoredTidyPlan =>
        p !== null
        && (!scope || p.scope === scope)
        && (!ownerId || p.ownerId === ownerId),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 10)
  }

  getTidyPlan(planId: string): StoredTidyPlan {
    const plan = asTidyPlan(this.deps.memoryRepo.find(BOT_TIDY_PLAN_KIND, opaqueId.parse(planId)))
    if (!plan) throw new WorkbenchError('NOT_FOUND', '未找到指定的记忆体检提案。', 404)
    return plan
  }

  private assertTidyPermission(scope: TidyScope, ownerId: string, actor?: MemoryEvolutionActor): void {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）严禁发起或应用记忆体检。', 403)
    }
    if (scope === 'project_fact') {
      if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(ownerId)) {
        throw new WorkbenchError('FORBIDDEN', '当前账号无权操作该项目共享事实。', 403)
      }
      if (actor?.hasProjectReportPermission === false) {
        throw new WorkbenchError('FORBIDDEN', '仅具只读 view 权（缺少 report 权），禁止对项目共享事实执行记忆体检。', 403)
      }
    }
  }

  private loadActiveEntriesForTidy(scope: TidyScope, ownerId: string): {
    revision: number
    entries: Array<{ id: string, topic: string, text: string, pinned: boolean, locked: boolean }>
  } {
    if (scope === 'personal') {
      const catalog = this.deps.directoryRepo.find('botCatalog', 'main')
      const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
      const bot = assistants.find(a => a.id === ownerId)
      if (!bot || bot.archived === true) {
        throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档，无法执行记忆体检。', 409)
      }
      const opts = parseBotAssistantOptions(this.deps.directoryRepo.find('botAssistantOptions', ownerId))
      const entries = opts.memories
        .filter(m => m.state === 'saved' && m.archived !== true && typeof m.id === 'string' && typeof m.text === 'string')
        .map(m => ({
          id: String(m.id),
          topic: typeof m.topic === 'string' ? m.topic : '默认',
          text: String(m.text),
          pinned: m.pinned !== false,
          locked: m.locked === true,
        }))
      return { revision: opts.revision, entries }
    }
    const proj = this.deps.store.find('projects', ownerId)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，无法执行项目事实体检。', 409)
    }
    const bundle = this.deps.memoryFacts.getProjectFacts(ownerId)
    const entries = bundle.doc.facts
      .filter(f => f.state === 'saved' && !f.archived)
      .map(f => ({
        id: f.id,
        topic: f.topic,
        text: f.text,
        pinned: f.pinned,
        locked: f.locked === true,
      }))
    return { revision: bundle.doc.revision, entries }
  }

  private async runZeroToolPrompt(
    prompt: string,
    signal: AbortSignal,
    preferredRuntime?: PreferredZeroToolRuntime | null,
  ): Promise<string> {
    const { text } = await runIsolatedZeroToolPrompt({
      dataDir: this.deps.store.directory,
      dirPrefix: 'tidy-up',
      prompt,
      signal,
      preferredRuntime,
    })
    return text
  }

  /**
   * FR-07.2: On-demand zero-tool Guided Tidy-up analysis enforcing all 4 hard guardrails:
   * 1) Locked entries 100% exempt
   * 2) Disjoint item IDs across operations
   * 3) Reduction cap based on unlocked active count U (U=0 -> noOp; U>=4 -> floor(U*0.25); 1<=U<4 -> max 1 with notice)
   * 4) Merge text validated against Fail-Closed secret scan, char/line limits, and resident budget.
   */
  async runTidyAnalysis(
    scope: TidyScope,
    rawOwnerId: string,
    actor?: MemoryEvolutionActor,
  ): Promise<StoredTidyPlan> {
    if (this.deps.getCallbacks().isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断发起记忆体检。', 503)
    }
    const ownerId = identifier.parse(rawOwnerId)
    this.assertTidyPermission(scope, ownerId, actor)

    const flightKey = `${scope}:${ownerId}`
    if (this.inFlightTidy.has(flightKey)) {
      throw new WorkbenchError('CONFLICT', '同一对象的记忆体检正在进行中，请勿重复发起。', 409)
    }

    const { revision, entries } = this.loadActiveEntriesForTidy(scope, ownerId)
    const unlockedEntries = entries.filter(e => !e.locked)
    const exemptLockedCount = entries.length - unlockedEntries.length
    const U = unlockedEntries.length
    const maxReduction = U === 0 ? 0 : U >= 4 ? Math.floor(U * 0.25) : 1
    const highRatioNotice = U >= 1 && U < 4
      ? `当前未锁定活跃条目较少（共 ${U} 条），单次最多允许精简 1 条（占比偏高），请审慎核对后再勾选应用。`
      : null

    const now = new Date().toISOString()
    const planId = newId()

    // Guardrail #3: U === 0 -> deterministic immediate noOp (zero model call!)
    if (U === 0) {
      const noOpPlan: StoredTidyPlan = {
        id: planId,
        scope,
        ownerId,
        baseRevision: revision,
        status: 'noOp',
        unlockedActiveCount: 0,
        exemptLockedCount,
        maxReductionAllowed: 0,
        highRatioNotice: null,
        operations: [],
        appliedOpIds: [],
        appliedJournalId: null,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      }
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, planId, noOpPlan as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return noOpPlan
    }

    const plan: StoredTidyPlan = {
      id: planId,
      scope,
      ownerId,
      baseRevision: revision,
      status: 'analyzing',
      unlockedActiveCount: U,
      exemptLockedCount,
      maxReductionAllowed: maxReduction,
      highRatioNotice,
      operations: [],
      appliedOpIds: [],
      appliedJournalId: null,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    }
    this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, planId, plan as unknown as ModelRow)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_EVOLUTION_TIMEOUT_MS)
    timer.unref()
    this.inFlightTidy.set(flightKey, { planId, controller })
    this.activeControllers.set(planId, controller)
    this.deps.getCallbacks().onChanged?.()

    try {
      let rawOps: Array<{
        kind: 'merge' | 'demote' | 'retire'
        sourceIds: string[]
        mergedText?: string
        mergedTopic?: string
        mergedPinned?: boolean
        reason: string
      }>

      if (this.runnerOverride) {
        rawOps = await this.runnerOverride({ scope, entries, maxReduction, signal: controller.signal })
      } else {
        const prompt = [
          '你是严格只读、零工具、零写盘的 YSS 记忆体检整理分析器。',
          '仅允许输出 merge（合并 2～8 条语义重复项）、demote（将低频长条目从常驻降为按专题按需召回）或 retire（淘汰明显过时/临时工作态条目），严禁凭空新增事实。',
          `硬红线：标为 locked=true 的强约束条目绝对不可触碰；单次归档淘汰净减少总数不得超过 ${maxReduction} 条；各操作涉及的 ID 必须互不相交。`,
          '仅输出一个 JSON 对象：{"operations":[{"kind":"merge"|"demote"|"retire","sourceIds":["id1"],"mergedText":"仅merge必填","mergedTopic":"可选","mergedPinned":true,"reason":"理由"}]}',
          '## 当前活跃条目快照',
          JSON.stringify(entries, null, 2).slice(0, 32_000),
        ].join('\n\n')
        const preferredRuntime = resolvePreferredZeroToolRuntime(this.deps.runtimeLookup, {
          assistantId: scope === 'personal' ? ownerId : null,
          projectId: scope === 'project_fact' ? ownerId : null,
        })
        const raw = await this.runZeroToolPrompt(prompt, controller.signal, preferredRuntime)
        const parsed = tidyModelOutputSchema.safeParse(extractJsonObject(raw))
        rawOps = parsed.success ? parsed.data.operations : []
      }

      // Deterministic enforcement of ALL 4 guardrails (FR-07.2)
      const entryById = new Map(entries.map(e => [e.id, e]))
      const claimedIds = new Set<string>()
      let reductionUsed = 0
      const validatedOps: TidyOperation[] = []

      for (const rawOp of rawOps) {
        const uniqueSourceIds = [...new Set(rawOp.sourceIds)]
        if (uniqueSourceIds.length === 0) continue

        // Guardrail #1: 100% exempt locked entries & unknown IDs
        const resolvedItems = uniqueSourceIds.map(id => entryById.get(id)).filter((e): e is NonNullable<typeof e> => Boolean(e))
        if (resolvedItems.length !== uniqueSourceIds.length) continue
        if (resolvedItems.some(e => e.locked)) continue

        // Guardrail #2: Disjoint target sets across all operations
        if (uniqueSourceIds.some(id => claimedIds.has(id))) continue

        if (rawOp.kind === 'demote') {
          if (uniqueSourceIds.length !== 1) continue
          const target = resolvedItems[0]!
          if (!target.pinned) continue // Already non-resident
          claimedIds.add(target.id)
          validatedOps.push({
            opId: newId().slice(0, 12),
            kind: 'demote',
            sourceIds: [target.id],
            reason: rawOp.reason,
            beforeTexts: [target.text],
          })
          continue
        }

        if (rawOp.kind === 'retire') {
          if (uniqueSourceIds.length !== 1) continue
          // Guardrail #3: Reduction ceiling
          if (reductionUsed + 1 > maxReduction) continue
          const target = resolvedItems[0]!
          reductionUsed += 1
          claimedIds.add(target.id)
          validatedOps.push({
            opId: newId().slice(0, 12),
            kind: 'retire',
            sourceIds: [target.id],
            reason: rawOp.reason,
            beforeTexts: [target.text],
          })
          continue
        }

        if (rawOp.kind === 'merge') {
          if (uniqueSourceIds.length < 2 || uniqueSourceIds.length > 8) continue
          const netReduction = uniqueSourceIds.length - 1
          // Guardrail #3: Reduction ceiling includes merge-archived old entries
          if (reductionUsed + netReduction > maxReduction) continue
          const mergedText = (rawOp.mergedText ?? '').trim()
          if (!mergedText) continue
          // Guardrail #4: Fail-Closed secret scan + length/line validation on mergedText
          try {
            if (scope === 'personal') validateBotMemoryText(mergedText)
            else {
              if (mergedText.length > 2000) continue
              assertNoMemorySecrets('tidy-merge', mergedText)
            }
          } catch {
            continue
          }
          reductionUsed += netReduction
          for (const id of uniqueSourceIds) claimedIds.add(id)
          validatedOps.push({
            opId: newId().slice(0, 12),
            kind: 'merge',
            sourceIds: uniqueSourceIds,
            mergedText,
            mergedTopic: rawOp.mergedTopic?.trim() || resolvedItems[0]!.topic,
            mergedPinned: rawOp.mergedPinned ?? resolvedItems.some(e => e.pinned),
            reason: rawOp.reason,
            beforeTexts: resolvedItems.map(e => e.text),
          })
        }
      }

      const finalPlan: StoredTidyPlan = {
        ...plan,
        status: validatedOps.length > 0 ? 'planPending' : 'noOp',
        operations: validatedOps,
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, planId, finalPlan as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return finalPlan
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const failedPlan: StoredTidyPlan = {
        ...plan,
        status: 'failed',
        failureReason: msg,
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, planId, failedPlan as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      throw error
    } finally {
      clearTimeout(timer)
      this.inFlightTidy.delete(flightKey)
      this.activeControllers.delete(planId)
    }
  }

  stopTidy(
    planId: string,
    stalled = false,
    actor?: { delegatedBy?: string | null },
  ): { plan: StoredTidyPlan, stalledNotice: string | null } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止停止记忆体检任务。', 403)
    }
    const id = opaqueId.parse(planId)
    const plan = this.getTidyPlan(id)
    this.activeControllers.get(id)?.abort()
    this.activeControllers.delete(id)
    if (plan.status !== 'analyzing') return { plan, stalledNotice: null }
    try {
      const stopped: StoredTidyPlan = {
        ...plan,
        status: 'failed',
        failureReason: '操作者已手动停止记忆体检任务。',
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, id, stopped as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return { plan: stopped, stalledNotice: stalled ? '止损已下发并落账；体检任务已停止。' : null }
    } catch (error) {
      if (stalled) return { plan, stalledNotice: '止损已下发、终态待重启核对。' }
      throw error
    }
  }

  dismissTidyPlan(planId: string, actor?: MemoryEvolutionActor): StoredTidyPlan {
    const plan = this.getTidyPlan(planId)
    this.assertTidyPermission(plan.scope, plan.ownerId, actor)
    const updated: StoredTidyPlan = {
      ...plan,
      status: 'dismissed',
      updatedAt: new Date().toISOString(),
    }
    this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, plan.id, updated as unknown as ModelRow)
    this.deps.getCallbacks().onChanged?.()
    return updated
  }

  /**
   * FR-07.3: Atomically apply user-selected subset of a Guided Tidy-up plan with revision optimistic lock (409),
   * single composite LIFO Undo journal, 30-day suppression fingerprints, and Category B invalidation on retire/merge.
   */
  applyTidyPlan(
    planId: string,
    selectedOpIds: readonly string[],
    actor?: MemoryEvolutionActor,
  ): { plan: StoredTidyPlan, journalId: string } {
    if (this.deps.getCallbacks().isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断应用记忆体检提案。', 503)
    }
    const plan = this.getTidyPlan(planId)
    this.assertTidyPermission(plan.scope, plan.ownerId, actor)
    if (plan.status !== 'planPending') {
      throw new WorkbenchError('CONFLICT', `当前体检提案状态（${plan.status}）不可应用。`, 409)
    }
    const idSet = new Set(selectedOpIds)
    const chosenOps = plan.operations.filter(op => idSet.has(op.opId))
    if (chosenOps.length === 0) {
      throw new WorkbenchError('INVALID_INPUT', '请至少勾选 1 项体检建议再应用。', 400)
    }

    // Re-check current revision (409 conflict if mutated since analysis!)
    const live = this.loadActiveEntriesForTidy(plan.scope, plan.ownerId)
    if (live.revision !== plan.baseRevision) {
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, plan.id, {
        ...plan,
        status: 'staleConflict',
        updatedAt: new Date().toISOString(),
      } as unknown as ModelRow)
      throw new WorkbenchError('CONCURRENT_CHANGE', '数据已更新，请重新体检。', 409)
    }

    const now = new Date().toISOString()
    const retiredTexts: string[] = []
    let hasRemovalOrMergeArchive = false

    if (plan.scope === 'personal') {
      const opts = parseBotAssistantOptions(this.deps.directoryRepo.find('botAssistantOptions', plan.ownerId))
      const nextMemories = structuredClone(opts.memories)

      for (const op of chosenOps) {
        if (op.kind === 'demote') {
          const item = nextMemories.find(m => m.id === op.sourceIds[0] && m.state === 'saved' && m.archived !== true)
          if (item && item.locked !== true) {
            item.pinned = false
            item.updatedAt = now
          }
        } else if (op.kind === 'retire') {
          const item = nextMemories.find(m => m.id === op.sourceIds[0] && m.state === 'saved' && m.archived !== true)
          if (item && item.locked !== true) {
            if (typeof item.text === 'string' && item.text.trim()) retiredTexts.push(item.text)
            item.archived = true
            item.pinned = false
            item.updatedAt = now
            hasRemovalOrMergeArchive = true
          }
        } else if (op.kind === 'merge' && op.mergedText) {
          validateBotMemoryText(op.mergedText)
          const sources = op.sourceIds
            .map(sid => nextMemories.find(m => m.id === sid && m.state === 'saved' && m.archived !== true))
            .filter((m): m is Record<string, unknown> => Boolean(m && m.locked !== true))
          if (sources.length < 2) continue
          for (const srcItem of sources) {
            if (typeof srcItem.text === 'string' && srcItem.text.trim()) retiredTexts.push(srcItem.text)
            srcItem.archived = true
            srcItem.pinned = false
            srcItem.updatedAt = now
          }
          nextMemories.push({
            id: `tidy-${newId().slice(0, 12)}`,
            text: op.mergedText,
            topic: op.mergedTopic || '默认',
            pinned: op.mergedPinned !== false,
            locked: false,
            archived: false,
            state: 'saved',
            conversationId: null,
            roundId: null,
            updatedAt: now,
          })
          hasRemovalOrMergeArchive = true
        }
      }

      if (countActiveSavedMemories(nextMemories) > MAX_MEMORY_ENTRIES) {
        throw new WorkbenchError('CONFLICT', '应用后活跃个人记忆超过 64 条上限。', 409)
      }
      const budget = computeMemoryBudget(
        nextMemories.filter(m => m.state === 'saved' && m.pinned !== false && m.archived !== true && typeof m.text === 'string').map(m => String(m.text)),
      )
      if (budget.exceeded) {
        throw new WorkbenchError('CONFLICT', '应用后常驻个人记忆超过 200 行/24 KiB 上限，请取消部分常驻后再试。', 409)
      }

      const applied = this.deps.botsAdmin.applyTidyMemories(
        plan.ownerId,
        plan.baseRevision,
        nextMemories,
        retiredTexts,
        `记忆体检批量应用（${chosenOps.length} 项操作）`,
        hasRemovalOrMergeArchive,
      )
      const donePlan: StoredTidyPlan = {
        ...plan,
        status: 'applied',
        appliedOpIds: chosenOps.map(o => o.opId),
        appliedJournalId: applied.journalId,
        updatedAt: now,
      }
      this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, plan.id, donePlan as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return { plan: donePlan, journalId: applied.journalId }
    }

    // project_fact scope
    const bundle = this.deps.memoryFacts.getProjectFacts(plan.ownerId)
    const nextFacts: StoredProjectFact[] = structuredClone(bundle.doc.facts)
    for (const op of chosenOps) {
      if (op.kind === 'demote') {
        const item = nextFacts.find(f => f.id === op.sourceIds[0] && f.state === 'saved' && !f.archived)
        if (item && !item.locked) {
          item.pinned = false
          item.updatedAt = now
        }
      } else if (op.kind === 'retire') {
        const item = nextFacts.find(f => f.id === op.sourceIds[0] && f.state === 'saved' && !f.archived)
        if (item && !item.locked) {
          retiredTexts.push(item.text)
          item.archived = true
          item.pinned = false
          item.updatedAt = now
          hasRemovalOrMergeArchive = true
        }
      } else if (op.kind === 'merge' && op.mergedText) {
        assertNoMemorySecrets('tidy-merge-fact', op.mergedText)
        const sources = op.sourceIds
          .map(sid => nextFacts.find(f => f.id === sid && f.state === 'saved' && !f.archived))
          .filter((f): f is StoredProjectFact => Boolean(f && !f.locked))
        if (sources.length < 2) continue
        for (const srcItem of sources) {
          retiredTexts.push(srcItem.text)
          srcItem.archived = true
          srcItem.pinned = false
          srcItem.updatedAt = now
        }
        nextFacts.push({
          id: newId(),
          projectId: plan.ownerId,
          topic: op.mergedTopic || sources[0]!.topic,
          text: op.mergedText,
          state: 'saved',
          pinned: op.mergedPinned !== false,
          locked: false,
          archived: false,
          sourceConversationId: null,
          sourceReviewId: null,
          createdAt: now,
          updatedAt: now,
        })
        hasRemovalOrMergeArchive = true
      }
    }

    const applied = this.deps.memoryFacts.applyTidyFacts(
      plan.ownerId,
      plan.baseRevision,
      nextFacts,
      retiredTexts,
      `项目共享事实体检批量应用（${chosenOps.length} 项操作）`,
      hasRemovalOrMergeArchive,
      actor,
    )
    const donePlan: StoredTidyPlan = {
      ...plan,
      status: 'applied',
      appliedOpIds: chosenOps.map(o => o.opId),
      appliedJournalId: applied.journalId,
      updatedAt: now,
    }
    this.deps.memoryRepo.save(BOT_TIDY_PLAN_KIND, plan.id, donePlan as unknown as ModelRow)
    this.deps.getCallbacks().onChanged?.()
    return { plan: donePlan, journalId: applied.journalId }
  }

  close(): void {
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.inFlightTidy.clear()
  }
}
