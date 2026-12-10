import { asDeliveryTask } from '../../../delivery-autonomy/index.js'
import { historicalJob, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import type { JobLedgerPort } from '../../../../kernel/storage/job-ledger-repository.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import {
  computeSuppressionFingerprint,
  detectLiveWorkStatePollution,
  scanStructuredSecrets,
} from '../../domain/bot-memory-security.js'
import type { BotDirectoryRepository, BotMemoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { assertNoMemorySecrets, type BotMemoryFactsService } from '../../infrastructure/bot-memory-facts.js'
import { parseBotAssistantOptions, validateBotMemoryText } from '../admin/local-bots-admin.js'
import type { BotContextSyncService } from '../bot-context-sync.js'
import {
  resolvePreferredZeroToolRuntime,
  runIsolatedZeroToolPrompt,
  type PreferredZeroToolRuntime,
  type ZeroToolRuntimeLookup,
} from '../handoff/handoff-runtime.js'
import {
  asDistillRun,
  BOT_DISTILL_RUN_KIND,
  DEFAULT_EVOLUTION_TIMEOUT_MS,
  distillModelOutputSchema,
  extractJsonObject,
  MAX_DISTILL_CANDIDATES,
  type DistillModelRunner,
  type DistillRawCandidate,
  type DistillTargetKind,
  type MemoryEvolutionActor,
  type MemoryEvolutionCallbacks,
  type StoredDistillRun,
} from './types.js'

export interface DistillServiceDeps {
  readonly store: WorkbenchStore
  readonly memoryFacts: BotMemoryFactsService
  readonly contextSync: BotContextSyncService
  readonly directoryRepo: Pick<BotDirectoryRepository, 'find' | 'list' | 'save'>
  readonly memoryRepo: Pick<BotMemoryRepository, 'find' | 'list' | 'save' | 'delete'>
  readonly jobLedger: Pick<JobLedgerPort, 'listJobsByConversationId'>
  readonly runtimeLookup: ZeroToolRuntimeLookup
  readonly findDelivery?: (deliveryId: string) => ModelRow | null
  readonly findMandate?: (mandateId: string) => ModelRow | null
  readonly findDeliveryCycle?: (mandateId: string) => ModelRow | null
  readonly getCallbacks: () => MemoryEvolutionCallbacks
}

interface CollectedDistillSource {
  allowPersonal: boolean
  allowProjectFact: boolean
  degradedPersonalOnly: boolean
  assistantId: string | null
  projectId: string | null
  sourceLabel: string
  sourceText: string
}

/**
 * FR-06: /learn Smart Distillation sub-service.
 * Zero-tool, zero-write analysis into human-gated review candidates with triple deduplication and Fail-Closed secret scanning.
 */
export class BotDistillService {
  private readonly inFlightDistill = new Map<string, { runId: string, controller: AbortController }>()
  private readonly activeControllers = new Map<string, AbortController>()
  private runnerOverride?: DistillModelRunner

  constructor(private readonly deps: DistillServiceDeps) {}

  setRunnerOverride(runner: DistillModelRunner | undefined): void {
    this.runnerOverride = runner
  }

  reconcileInFlight(now: string): void {
    for (const row of this.deps.memoryRepo.list(BOT_DISTILL_RUN_KIND)) {
      const r = asDistillRun(row)
      if (r && r.status === 'distilling') {
        this.deps.memoryRepo.save(BOT_DISTILL_RUN_KIND, r.id, {
          ...r,
          status: 'failed',
          failureReason: '服务冷重启已终止在途记忆蒸馏任务（绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
  }

  cleanupByTarget(filter: {
    assistantId?: string
    projectId?: string
    conversationIds?: readonly string[]
  }): void {
    const convSet = filter.conversationIds ? new Set(filter.conversationIds) : null
    for (const row of this.deps.memoryRepo.list(BOT_DISTILL_RUN_KIND)) {
      const r = asDistillRun(row)
      if (!r) continue
      if (
        (filter.assistantId && r.assistantId === filter.assistantId)
        || (filter.projectId && r.projectId === filter.projectId)
        || (convSet && r.targetKind === 'conversation' && convSet.has(r.targetId))
      ) {
        this.activeControllers.get(r.id)?.abort()
        this.activeControllers.delete(r.id)
        this.deps.memoryRepo.delete(BOT_DISTILL_RUN_KIND, r.id)
      }
    }
    // Also clear pending candidate memories from assistant options if conversation deleted
    if (convSet && convSet.size > 0) {
      const catalog = this.deps.directoryRepo.find('botCatalog', 'main')
      const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
      for (const a of assistants) {
        const aid = String(a.id)
        const stored = this.deps.directoryRepo.find('botAssistantOptions', aid)
        if (!stored) continue
        const memories = Array.isArray(stored.memories) ? (stored.memories as Array<Record<string, unknown>>) : null
        if (!memories) continue
        const filtered = memories.filter(m => !(m.state === 'candidate' && typeof m.conversationId === 'string' && convSet.has(m.conversationId)))
        if (filtered.length !== memories.length) {
          this.deps.directoryRepo.save('botAssistantOptions', aid, {
            ...stored,
            memories: filtered,
            revision: Number(stored.revision ?? 0) + 1,
          })
        }
      }
    }
  }

  listDistillRuns(targetKind?: DistillTargetKind, targetId?: string): StoredDistillRun[] {
    return this.deps.memoryRepo.list(BOT_DISTILL_RUN_KIND)
      .map(asDistillRun)
      .filter((r): r is StoredDistillRun =>
        r !== null
        && (!targetKind || r.targetKind === targetKind)
        && (!targetId || r.targetId === targetId),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 20)
  }

  private async runZeroToolPrompt(
    prompt: string,
    signal: AbortSignal,
    preferredRuntime?: PreferredZeroToolRuntime | null,
  ): Promise<string> {
    const { text } = await runIsolatedZeroToolPrompt({
      dataDir: this.deps.store.directory,
      dirPrefix: 'distill',
      prompt,
      signal,
      preferredRuntime,
    })
    return text
  }

  private collectDistillSource(
    targetKind: DistillTargetKind,
    targetId: string,
    actor?: MemoryEvolutionActor,
  ): CollectedDistillSource {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止代人类发起记忆或项目事实智能蒸馏。', 403)
    }

    if (targetKind === 'conversation') {
      const cid = opaqueId.parse(targetId)
      const conv = this.deps.directoryRepo.find('botConversation', cid)
      if (!conv) throw new WorkbenchError('NOT_FOUND', '目标会话不存在。', 404)
      if (conv.archived === true) throw new WorkbenchError('CONFLICT', '已归档会话不可发起 /learn 蒸馏。', 409)
      if (this.deps.contextSync.isConversationInvalidated(cid)) {
        throw new WorkbenchError('CONFLICT', '当前会话已触发类别 B 敏感失效，禁止基于失效上下文蒸馏。', 409)
      }
      if (this.deps.getCallbacks().isConversationBusy?.(cid)) {
        throw new WorkbenchError('CONFLICT', '会话正在运行或等待答复，请等待本轮结束后再执行 /learn。', 409)
      }
      const rounds = this.deps.jobLedger.listJobsByConversationId(cid)
        .filter(historicalJob)
        .map(recordedJob)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
        throw new WorkbenchError('CONFLICT', '会话仍有未结束轮次，请等待结束后再发起 /learn。', 409)
      }

      const catalog = this.deps.directoryRepo.find('botCatalog', 'main')
      const channels = Array.isArray(catalog?.channels) ? (catalog.channels as ModelRow[]) : []
      const isChannel = channels.some(c => c.id === conv.ownerId)
      const checkout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
        ? (conv.checkout as ModelRow)
        : null
      const boundProjectId = typeof checkout?.projectId === 'string' ? checkout.projectId : null
      const projectActive = Boolean(boundProjectId && this.deps.store.find('projects', boundProjectId)?.active === true)

      if (isChannel) {
        // FR-06.1: Unbound channel -> 400/409 zero model call!
        if (!boundProjectId || !projectActive) {
          throw new WorkbenchError('CONFLICT', '未绑定活跃工程的频道禁止发起 /learn 提炼（频道不支持提炼个人记忆）。', 409)
        }
        if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(boundProjectId)) {
          throw new WorkbenchError('FORBIDDEN', '当前账号无权访问该频道绑定工程。', 403)
        }
        if (actor?.hasProjectReportPermission === false) {
          throw new WorkbenchError('FORBIDDEN', '当前成员对该工程仅具只读 view 权（缺少 report 权），禁止提炼项目共享事实。', 403)
        }
      }

      const hasReportForBoundProject = Boolean(
        boundProjectId
        && projectActive
        && (!actor?.allowedProjectIds || actor.allowedProjectIds.has(boundProjectId))
        && actor?.hasProjectReportPermission !== false,
      )
      const degradedPersonalOnly = Boolean(!isChannel && boundProjectId && projectActive && actor?.hasProjectReportPermission === false)

      const chunks: string[] = []
      for (const r of rounds.slice(-20)) {
        const bot = (r.bot && typeof r.bot === 'object' ? r.bot : {}) as ModelRow
        const prompt = String(bot.prompt ?? '').trim().slice(0, 1200)
        let reply = typeof r.replyExcerpt === 'string' ? r.replyExcerpt : ''
        if (!reply) {
          let cursor = 0
          for (;;) {
            const page = this.deps.store.jobEvents(String(r.id), cursor)
            for (const evt of page.items) {
              if (evt.kind === 'item/completed') {
                const payload = (evt.payload && typeof evt.payload === 'object' ? evt.payload : {}) as ModelRow
                const item = (payload.item && typeof payload.item === 'object' ? payload.item : {}) as ModelRow
                if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
                  reply = item.text.trim()
                }
              }
            }
            if (!page.hasMore || page.items.length === 0) break
            cursor = page.nextAfter
          }
        }
        chunks.push(`用户：${prompt}\n助手：${reply.slice(0, 1800)}`)
      }

      return {
        allowPersonal: !isChannel,
        allowProjectFact: hasReportForBoundProject,
        degradedPersonalOnly,
        assistantId: isChannel ? null : String(conv.ownerId ?? ''),
        projectId: hasReportForBoundProject ? boundProjectId : null,
        sourceLabel: isChannel ? `频道会话「${String(conv.title ?? cid)}」` : `单聊会话「${String(conv.title ?? cid)}」`,
        sourceText: chunks.join('\n---\n').slice(0, 32_000),
      }
    }

    if (targetKind === 'delivery') {
      const did = opaqueId.parse(targetId)
      const task = asDeliveryTask(this.deps.findDelivery?.(did) ?? null)
      if (!task) throw new WorkbenchError('NOT_FOUND', '找不到目标 Spec 交付任务。', 404)
      const latestScope = task.scopes.at(-1)
      const projectId = latestScope?.implement.projectId ?? null
      if (!projectId || this.deps.store.find('projects', projectId)?.active !== true) {
        throw new WorkbenchError('CONFLICT', '交付任务绑定的工程不存在或已归档。', 409)
      }
      if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) {
        throw new WorkbenchError('FORBIDDEN', '无权访问该交付所属工程。', 403)
      }
      if (actor?.hasProjectReportPermission === false) {
        throw new WorkbenchError('FORBIDDEN', '仅具只读 view 权（缺少 report 权），禁止从交付提炼项目共享事实。', 403)
      }
      // Strictly read ONLY non-controlled summaries & acceptance receipts (NEVER raw `.patch` or verifier logs!)
      const receiptText = task.receipts.map(r => `[${r.passed ? '通过' : '退回'}] ${r.reason}`).join('\n')
      const reviewText = task.reviews.map(r => `[核对:${r.clear ? '清晰' : '有疑问'}] ${r.basis}`).join('\n')
      const sourceText = [
        `Spec：${task.source.title} (${task.source.specId})`,
        `交付目标：${latestScope?.draft.goal ?? ''}`,
        `预期交付物：${latestScope?.draft.deliverable ?? ''}`,
        receiptText ? `验收回执：\n${receiptText}` : '',
        reviewText ? `只读核对结论：\n${reviewText}` : '',
      ].filter(Boolean).join('\n\n').slice(0, 24_000)

      return {
        allowPersonal: false,
        allowProjectFact: true,
        degradedPersonalOnly: false,
        assistantId: null,
        projectId,
        sourceLabel: `Spec 交付「${task.source.title}」`,
        sourceText,
      }
    }

    if (targetKind === 'cognitive_review') {
      const rid = opaqueId.parse(targetId)
      const review = this.deps.directoryRepo.find('botCognitiveReview', rid)
      if (!review) throw new WorkbenchError('NOT_FOUND', '找不到目标只读协同复核记录。', 404)
      const projectId = typeof review.projectId === 'string' ? review.projectId : null
      if (!projectId || this.deps.store.find('projects', projectId)?.active !== true) {
        throw new WorkbenchError('CONFLICT', '该协同复核未关联活跃工程，无法提炼项目共享事实。', 409)
      }
      if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) {
        throw new WorkbenchError('FORBIDDEN', '无权访问该复核所属工程。', 403)
      }
      if (actor?.hasProjectReportPermission === false) {
        throw new WorkbenchError('FORBIDDEN', '仅具只读 view 权（缺少 report 权），禁止从协同复核提炼项目共享事实。', 403)
      }
      const consensus = Array.isArray(review.consensus) ? (review.consensus as Array<Record<string, unknown>>) : []
      const rounds = Array.isArray(review.rounds) ? (review.rounds as Array<Record<string, unknown>>) : []
      const lines = [
        `复核模式：${String(review.mode ?? '')} · 状态：${String(review.status ?? '')}`,
        ...consensus.map(c => `[共识 ${String(c.severity ?? '')}] ${String(c.title ?? '')}：${String(c.evidence ?? '')} -> ${String(c.suggestion ?? '')}`),
        ...rounds.flatMap(rd => {
          const outputs = Array.isArray(rd.outputs) ? (rd.outputs as Array<Record<string, unknown>>) : []
          return outputs.map(o => `[${String(o.perspective ?? '')}] ${String(o.summary ?? '')}`)
        }),
      ]
      return {
        allowPersonal: false,
        allowProjectFact: true,
        degradedPersonalOnly: false,
        assistantId: null,
        projectId,
        sourceLabel: `协同复核（${rid.slice(0, 8)}）`,
        sourceText: lines.join('\n').slice(0, 24_000),
      }
    }

    // mandate
    const mid = opaqueId.parse(targetId)
    const mandate = this.deps.findMandate?.(mid) ?? null
    if (!mandate) throw new WorkbenchError('NOT_FOUND', '找不到目标 Mandate。', 404)
    const implement = (mandate.implement && typeof mandate.implement === 'object' ? mandate.implement : {}) as ModelRow
    const projectId = typeof implement.projectId === 'string' ? implement.projectId : null
    if (!projectId || this.deps.store.find('projects', projectId)?.active !== true) {
      throw new WorkbenchError('CONFLICT', 'Mandate 所属工程不存在或已归档。', 409)
    }
    if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) {
      throw new WorkbenchError('FORBIDDEN', '无权访问该 Mandate 所属工程。', 403)
    }
    if (actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '仅具只读 view 权（缺少 report 权），禁止从 Mandate 提炼项目共享事实。', 403)
    }
    const cycle = this.deps.findDeliveryCycle?.(mid) ?? null
    const subTurns = Array.isArray(cycle?.subTurns) ? (cycle.subTurns as Array<Record<string, unknown>>) : []
    const sourceText = [
      `Mandate v${String(mandate.revisionNo ?? 1)} · Spec ${String(mandate.specId ?? '')}`,
      ...subTurns.map(st => `第 ${String(st.roundNo ?? '')} 轮总结：${String(st.textExcerpt ?? '').slice(0, 1200)}`),
    ].join('\n\n').slice(0, 24_000)

    return {
      allowPersonal: false,
      allowProjectFact: true,
      degradedPersonalOnly: false,
      assistantId: null,
      projectId,
      sourceLabel: `Mandate v${String(mandate.revisionNo ?? 1)}`,
      sourceText,
    }
  }

  /** FR-06: Execute explicit `/learn` or closure-guided zero-tool distillation into pending review proposals. */
  async runDistill(
    targetKind: DistillTargetKind,
    targetId: string,
    actor?: MemoryEvolutionActor,
  ): Promise<StoredDistillRun> {
    if (this.deps.getCallbacks().isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断 /learn 记忆蒸馏。', 503)
    }
    const src = this.collectDistillSource(targetKind, targetId, actor)
    const flightKey = `${targetKind}:${targetId}`
    if (this.inFlightDistill.has(flightKey)) {
      throw new WorkbenchError('CONFLICT', '同一对象的记忆/事实蒸馏任务正在进行中，请勿重复发起。', 409)
    }

    const runId = newId()
    const now = new Date().toISOString()
    const run: StoredDistillRun = {
      id: runId,
      targetKind,
      targetId,
      assistantId: src.assistantId,
      projectId: src.projectId,
      status: 'distilling',
      generatedCount: 0,
      skippedDuplicateCount: 0,
      skippedLiveStateCount: 0,
      blockedSecretCount: 0,
      degradedPersonalOnly: src.degradedPersonalOnly,
      notice: '',
      createdCandidateIds: [],
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    }
    this.deps.memoryRepo.save(BOT_DISTILL_RUN_KIND, runId, run as unknown as ModelRow)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_EVOLUTION_TIMEOUT_MS)
    timer.unref()
    this.inFlightDistill.set(flightKey, { runId, controller })
    this.activeControllers.set(runId, controller)
    this.deps.getCallbacks().onChanged?.()

    try {
      let rawCandidates: DistillRawCandidate[]
      if (this.runnerOverride) {
        rawCandidates = await this.runnerOverride({
          allowPersonal: src.allowPersonal,
          allowProjectFact: src.allowProjectFact,
          sourceLabel: src.sourceLabel,
          sourceText: src.sourceText,
          signal: controller.signal,
        })
      } else {
        const layerGuide = src.allowPersonal && src.allowProjectFact
          ? '允许同时输出 personal（个人协作偏好，≤500字且≤4行）与 project_fact（项目客观架构/规则/术语事实，≤2000字）。'
          : src.allowPersonal
            ? '仅允许输出 personal（个人协作偏好，≤500字且≤4行），严禁输出 project_fact。'
            : '仅允许输出 project_fact（项目客观架构/规则/术语事实，≤2000字），严禁输出 personal。'
        const prompt = [
          '你是严格只读、零工具、零写盘的 YSS 长期记忆与项目事实蒸馏器。',
          layerGuide,
          '最多输出 6 条高价值长期候选；严禁输出 PR/MR 编号、临时分支名、Commit SHA、单次 CI 报错堆栈、临时等待态等短期工作态；严禁输出任何真实密钥/Token/私钥/URL 凭据。',
          '仅输出一个 JSON 对象：{"candidates":[{"layer":"personal"|"project_fact","topic":"专题名","text":"精炼事实","aliases":["可选关键词"],"sourceExcerpt":"来源摘录"}]}',
          `## 蒸馏来源：${src.sourceLabel}`,
          '<<<DISTILL_SOURCE_BEGIN>>>',
          src.sourceText || '（无正文内容）',
          '<<<DISTILL_SOURCE_END>>>',
        ].join('\n\n')
        const preferredRuntime = resolvePreferredZeroToolRuntime(this.deps.runtimeLookup, {
          conversationId: targetKind === 'conversation' ? targetId : null,
          deliveryId: targetKind === 'delivery' ? targetId : null,
          mandateId: targetKind === 'mandate' ? targetId : null,
          assistantId: src.assistantId,
          projectId: src.projectId,
        })
        const raw = await this.runZeroToolPrompt(prompt, controller.signal, preferredRuntime)
        const parsed = distillModelOutputSchema.safeParse(extractJsonObject(raw))
        rawCandidates = parsed.success ? parsed.data.candidates : []
      }

      // Build dedupe sets for triple deduplication (confirmed + pending + 30-day suppression fingerprints)
      const existingPersonalFps = new Set<string>()
      const existingFactFps = new Set<string>()
      if (src.allowPersonal && src.assistantId) {
        const opts = parseBotAssistantOptions(this.deps.directoryRepo.find('botAssistantOptions', src.assistantId))
        for (const m of opts.memories) {
          if ((m.state === 'saved' || m.state === 'candidate') && m.archived !== true && typeof m.text === 'string') {
            existingPersonalFps.add(computeSuppressionFingerprint(m.text))
          }
        }
      }
      if (src.allowProjectFact && src.projectId) {
        const bundle = this.deps.memoryFacts.getProjectFacts(src.projectId)
        for (const f of bundle.doc.facts) {
          if ((f.state === 'saved' || f.state === 'candidate') && !f.archived) {
            existingFactFps.add(computeSuppressionFingerprint(f.text))
          }
        }
      }

      let generatedCount = 0
      let skippedDuplicateCount = 0
      let skippedLiveStateCount = 0
      let blockedSecretCount = 0
      const createdCandidateIds: string[] = []
      const seenBatchFps = new Set<string>()

      for (const cand of rawCandidates) {
        if (generatedCount >= MAX_DISTILL_CANDIDATES) break
        const text = cand.text.trim()
        if (!text) continue

        // Strict layer boundary enforcement (FR-06.2)
        if (cand.layer === 'personal' && (!src.allowPersonal || !src.assistantId)) continue
        if (cand.layer === 'project_fact' && (!src.allowProjectFact || !src.projectId)) continue

        // Live-work-state filter (FR-06.3)
        if (detectLiveWorkStatePollution(text)) {
          skippedLiveStateCount += 1
          continue
        }

        // Per-candidate Fail-Closed secret scan (FR-06.3)
        const secretCheck = scanStructuredSecrets('distill-candidate', text)
        if (!secretCheck.clean) {
          blockedSecretCount += 1
          continue
        }
        try {
          if (cand.layer === 'personal') validateBotMemoryText(text)
          else assertNoMemorySecrets('distill-project-fact', text)
        } catch {
          blockedSecretCount += 1
          continue
        }

        // Triple deduplication (FR-06.3): confirmed + pending + 30-day suppression fingerprints
        const fp = computeSuppressionFingerprint(text)
        const batchKey = `${cand.layer}:${fp}`
        if (seenBatchFps.has(batchKey)) {
          skippedDuplicateCount += 1
          continue
        }
        if (cand.layer === 'personal' && src.assistantId) {
          if (existingPersonalFps.has(fp) || this.deps.memoryFacts.isSuppressed('personal', src.assistantId, text)) {
            skippedDuplicateCount += 1
            continue
          }
          const opts = parseBotAssistantOptions(this.deps.directoryRepo.find('botAssistantOptions', src.assistantId))
          const candId = `learn-${newId().slice(0, 12)}`
          opts.memories.push({
            id: candId,
            text,
            topic: cand.topic?.trim() || '默认',
            ...(cand.aliases?.length ? { aliases: cand.aliases } : {}),
            ...(cand.pathPrefixes?.length ? { pathPrefixes: cand.pathPrefixes } : {}),
            pinned: true,
            locked: false,
            archived: false,
            state: 'candidate',
            conversationId: targetKind === 'conversation' ? targetId : null,
            roundId: null,
            sourceExcerpt: cand.sourceExcerpt ?? null,
            updatedAt: new Date().toISOString(),
          })
          opts.revision += 1
          this.deps.directoryRepo.save('botAssistantOptions', src.assistantId, opts)
          existingPersonalFps.add(fp)
          seenBatchFps.add(batchKey)
          createdCandidateIds.push(candId)
          generatedCount += 1
        } else if (cand.layer === 'project_fact' && src.projectId) {
          if (existingFactFps.has(fp) || this.deps.memoryFacts.isSuppressed('project_fact', src.projectId, text)) {
            skippedDuplicateCount += 1
            continue
          }
          const created = this.deps.memoryFacts.proposeCandidateFact(src.projectId, {
            topic: cand.topic?.trim() || '默认',
            text,
            aliases: cand.aliases,
            pathPrefixes: cand.pathPrefixes,
            sourceConversationId: targetKind === 'conversation' ? targetId : null,
            sourceReviewId: targetKind === 'cognitive_review' ? targetId : null,
          })
          existingFactFps.add(fp)
          seenBatchFps.add(batchKey)
          createdCandidateIds.push(created.id)
          generatedCount += 1
        }
      }

      const degradePrefix = src.degradedPersonalOnly
        ? '当前对该项目仅具只读权，已跳过项目共享事实提炼。'
        : ''
      const notice = generatedCount > 0
        ? `${degradePrefix}已生成 ${generatedCount} 条待审候选，自动跳过 ${skippedDuplicateCount + skippedLiveStateCount} 条重复/已拒绝/活体工作态项，阻断 ${blockedSecretCount} 条敏感项。`
        : `${degradePrefix}无新增建议（跳过 ${skippedDuplicateCount + skippedLiveStateCount} 条重复/已拒绝/活体工作态项、阻断 ${blockedSecretCount} 条敏感项）。`

      const finalRun: StoredDistillRun = {
        ...run,
        status: generatedCount > 0 ? 'proposalPending' : 'filteredEmpty',
        generatedCount,
        skippedDuplicateCount,
        skippedLiveStateCount,
        blockedSecretCount,
        notice,
        createdCandidateIds,
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_DISTILL_RUN_KIND, runId, finalRun as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return finalRun
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const failedRun: StoredDistillRun = {
        ...run,
        status: 'failed',
        failureReason: msg,
        notice: `蒸馏未完成：${msg}`,
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_DISTILL_RUN_KIND, runId, failedRun as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      throw error
    } finally {
      clearTimeout(timer)
      this.inFlightDistill.delete(flightKey)
      this.activeControllers.delete(runId)
    }
  }

  stopDistill(
    runId: string,
    stalled = false,
    actor?: { delegatedBy?: string | null },
  ): { run: StoredDistillRun, stalledNotice: string | null } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止停止人类蒸馏任务。', 403)
    }
    const id = opaqueId.parse(runId)
    const existing = asDistillRun(this.deps.memoryRepo.find(BOT_DISTILL_RUN_KIND, id))
    if (!existing) throw new WorkbenchError('NOT_FOUND', '未找到指定的蒸馏任务。', 404)
    this.activeControllers.get(id)?.abort()
    this.activeControllers.delete(id)
    if (existing.status !== 'distilling') return { run: existing, stalledNotice: null }
    try {
      const stopped: StoredDistillRun = {
        ...existing,
        status: 'failed',
        failureReason: '操作者已手动停止蒸馏任务。',
        updatedAt: new Date().toISOString(),
      }
      this.deps.memoryRepo.save(BOT_DISTILL_RUN_KIND, id, stopped as unknown as ModelRow)
      this.deps.getCallbacks().onChanged?.()
      return { run: stopped, stalledNotice: stalled ? '止损已下发并落账；蒸馏任务已停止。' : null }
    } catch (error) {
      if (stalled) return { run: existing, stalledNotice: '止损已下发、终态待重启核对。' }
      throw error
    }
  }

  close(): void {
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.inFlightDistill.clear()
  }
}
