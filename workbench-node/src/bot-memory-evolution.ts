import { z } from 'zod'
import type { BotContextSyncService } from './bot-context-sync.js'
import { asDeliveryTask, DELIVERY_TASK_KIND } from './bot-delivery.js'
import {
  resolvePreferredZeroToolRuntime,
  runIsolatedZeroToolPrompt,
  type PreferredZeroToolRuntime,
} from './bot-handoff.js'
import {
  assertNoMemorySecrets,
  computeMemoryBudget,
  type BotMemoryFactsService,
  type StoredProjectFact,
} from './contexts/bot-cognition/index.js'
import {
  computeSuppressionFingerprint,
  detectLiveWorkStatePollution,
  scanStructuredSecrets,
} from './contexts/bot-cognition/index.js'
import { historicalJob, recordedJob, terminalJobStatus } from './kernel/storage/history.js'
import {
  countActiveSavedMemories,
  MAX_MEMORY_ENTRIES,
  parseBotAssistantOptions,
  validateBotMemoryText,
  type LocalBotsAdmin,
} from './contexts/bot-cognition/index.js'
import { identifier, opaqueId, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'

export const BOT_DISTILL_RUN_KIND = 'botDistillRun'
export const BOT_TIDY_PLAN_KIND = 'botMemoryTidyPlan'

export const MAX_DISTILL_CANDIDATES = 6
export const DEFAULT_EVOLUTION_TIMEOUT_MS = 90_000

// ==================== FR-06: /learn Smart Distillation ====================

export type DistillTargetKind = 'conversation' | 'delivery' | 'mandate' | 'cognitive_review'
export type DistillStatus = 'distilling' | 'proposalPending' | 'filteredEmpty' | 'failed'

export interface DistillRawCandidate {
  layer: 'personal' | 'project_fact'
  topic: string
  text: string
  aliases?: string[]
  pathPrefixes?: string[]
  sourceExcerpt?: string
}

export interface StoredDistillRun {
  id: string
  targetKind: DistillTargetKind
  targetId: string
  assistantId: string | null
  projectId: string | null
  status: DistillStatus
  generatedCount: number
  skippedDuplicateCount: number
  skippedLiveStateCount: number
  blockedSecretCount: number
  degradedPersonalOnly: boolean
  notice: string
  createdCandidateIds: string[]
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

const distillModelOutputSchema = z.object({
  candidates: z.array(z.object({
    layer: z.enum(['personal', 'project_fact']),
    topic: z.string().trim().min(1).max(64).default('默认'),
    text: z.string().trim().min(1).max(2000),
    aliases: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
    pathPrefixes: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
    sourceExcerpt: z.string().trim().max(400).optional(),
  })).max(16).default([]),
})

export type DistillModelRunner = (params: {
  allowPersonal: boolean
  allowProjectFact: boolean
  sourceLabel: string
  sourceText: string
  signal: AbortSignal
}) => Promise<DistillRawCandidate[]>

// ==================== FR-07: Guided Tidy-up ====================

export type TidyScope = 'personal' | 'project_fact'
export type TidyPlanStatus = 'analyzing' | 'planPending' | 'noOp' | 'applied' | 'dismissed' | 'staleConflict' | 'failed'

export interface TidyOperation {
  opId: string
  kind: 'merge' | 'demote' | 'retire'
  sourceIds: string[]
  mergedText?: string
  mergedTopic?: string
  mergedPinned?: boolean
  reason: string
  beforeTexts: string[]
}

export interface StoredTidyPlan {
  id: string
  scope: TidyScope
  ownerId: string // assistantId or projectId
  baseRevision: number
  status: TidyPlanStatus
  unlockedActiveCount: number
  exemptLockedCount: number
  maxReductionAllowed: number
  highRatioNotice: string | null
  operations: TidyOperation[]
  appliedOpIds: string[]
  appliedJournalId: string | null
  failureReason: string | null
  createdAt: string
  updatedAt: string
}

const tidyModelOutputSchema = z.object({
  operations: z.array(z.object({
    kind: z.enum(['merge', 'demote', 'retire']),
    sourceIds: z.array(z.string().min(1)).min(1).max(8),
    mergedText: z.string().trim().max(2000).optional(),
    mergedTopic: z.string().trim().max(64).optional(),
    mergedPinned: z.boolean().optional(),
    reason: z.string().trim().min(1).max(400).default('精简优化记忆条目'),
  })).max(32).default([]),
})

export type TidyModelRunner = (params: {
  scope: TidyScope
  entries: Array<{ id: string, topic: string, text: string, pinned: boolean, locked: boolean }>
  maxReduction: number
  signal: AbortSignal
}) => Promise<Array<{
  kind: 'merge' | 'demote' | 'retire'
  sourceIds: string[]
  mergedText?: string
  mergedTopic?: string
  mergedPinned?: boolean
  reason: string
}>>

export interface MemoryEvolutionCallbacks {
  isStalled?: () => boolean
  isConversationBusy?: (conversationId: string) => boolean
  onChanged?: () => void
}

function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1]!.trim() : raw.trim()
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  return JSON.parse(candidate.slice(first, last + 1))
}

function asDistillRun(row: ModelRow | null): StoredDistillRun | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredDistillRun
}

function asTidyPlan(row: ModelRow | null): StoredTidyPlan | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredTidyPlan
}

/**
 * Memory Evolution Service implementing FR-06 (/learn Smart Distillation) and FR-07 (Guided Tidy-up).
 * Strictly zero-tool, zero-write analysis, human-gated confirmation, single-flight concurrency locks,
 * cold-restart -> failed (zero silent rerun), and emergency stop support during `stalled`.
 */
export class BotMemoryEvolutionService {
  private readonly inFlightDistill = new Map<string, { runId: string, controller: AbortController }>()
  private readonly inFlightTidy = new Map<string, { planId: string, controller: AbortController }>()
  private readonly activeControllers = new Map<string, AbortController>()
  private distillRunnerOverride?: DistillModelRunner
  private tidyRunnerOverride?: TidyModelRunner
  private callbacks: MemoryEvolutionCallbacks

  constructor(
    private readonly store: WorkbenchStore,
    private readonly memoryFacts: BotMemoryFactsService,
    private readonly botsAdmin: LocalBotsAdmin,
    private readonly contextSync: BotContextSyncService,
    callbacks: MemoryEvolutionCallbacks = {},
  ) {
    this.callbacks = callbacks
  }

  setCallbacks(callbacks: Partial<MemoryEvolutionCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  setDistillRunnerOverride(runner: DistillModelRunner | undefined): void {
    this.distillRunnerOverride = runner
  }

  setTidyRunnerOverride(runner: TidyModelRunner | undefined): void {
    this.tidyRunnerOverride = runner
  }

  /** FR-06.1 & FR-07.2: Cold-restart forces all in-flight distilling/analyzing tasks straight to `failed` (zero silent rerun). */
  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const row of this.store.extensionRows(BOT_DISTILL_RUN_KIND)) {
      const r = asDistillRun(row)
      if (r && r.status === 'distilling') {
        this.store.saveExtension(BOT_DISTILL_RUN_KIND, r.id, {
          ...r,
          status: 'failed',
          failureReason: '服务冷重启已终止在途记忆蒸馏任务（绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
    for (const row of this.store.extensionRows(BOT_TIDY_PLAN_KIND)) {
      const p = asTidyPlan(row)
      if (p && p.status === 'analyzing') {
        this.store.saveExtension(BOT_TIDY_PLAN_KIND, p.id, {
          ...p,
          status: 'failed',
          failureReason: '服务冷重启已终止在途记忆体检任务（绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
  }

  /** Cleanup pending proposals/plans/runs when an assistant, channel, conversation, or project is deleted/archived/revoked. */
  cleanupByTarget(filter: {
    assistantId?: string
    projectId?: string
    conversationIds?: readonly string[]
  }): void {
    const convSet = filter.conversationIds ? new Set(filter.conversationIds) : null
    for (const row of this.store.extensionRows(BOT_DISTILL_RUN_KIND)) {
      const r = asDistillRun(row)
      if (!r) continue
      if (
        (filter.assistantId && r.assistantId === filter.assistantId)
        || (filter.projectId && r.projectId === filter.projectId)
        || (convSet && r.targetKind === 'conversation' && convSet.has(r.targetId))
      ) {
        this.activeControllers.get(r.id)?.abort()
        this.activeControllers.delete(r.id)
        this.store.deleteExtension(BOT_DISTILL_RUN_KIND, r.id)
      }
    }
    for (const row of this.store.extensionRows(BOT_TIDY_PLAN_KIND)) {
      const p = asTidyPlan(row)
      if (!p) continue
      if (
        (filter.assistantId && p.scope === 'personal' && p.ownerId === filter.assistantId)
        || (filter.projectId && p.scope === 'project_fact' && p.ownerId === filter.projectId)
      ) {
        this.activeControllers.get(p.id)?.abort()
        this.activeControllers.delete(p.id)
        this.store.deleteExtension(BOT_TIDY_PLAN_KIND, p.id)
      }
    }
    // Also clear pending candidate memories from assistant options if conversation deleted
    if (convSet && convSet.size > 0) {
      for (const row of this.store.extensionRows('botAssistantOptions')) {
        const memories = Array.isArray(row.memories) ? (row.memories as Array<Record<string, unknown>>) : null
        if (!memories) continue
        const filtered = memories.filter(m => !(m.state === 'candidate' && typeof m.conversationId === 'string' && convSet.has(m.conversationId)))
        if (filtered.length !== memories.length) {
          // Find assistantId from catalog
          const catalog = this.store.extensionById('botCatalog', 'main')
          const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
          for (const a of assistants) {
            const aid = String(a.id)
            const stored = this.store.extensionById('botAssistantOptions', aid)
            if (stored === row || (stored && JSON.stringify(stored.memories) === JSON.stringify(memories))) {
              this.store.saveExtension('botAssistantOptions', aid, { ...stored, memories: filtered, revision: Number(stored.revision ?? 0) + 1 })
              break
            }
          }
        }
      }
    }
  }

  private async runZeroToolPrompt(
    prompt: string,
    signal: AbortSignal,
    dirPrefix: string,
    preferredRuntime?: PreferredZeroToolRuntime | null,
  ): Promise<string> {
    const { text } = await runIsolatedZeroToolPrompt({
      dataDir: this.store.directory,
      dirPrefix,
      prompt,
      signal,
      preferredRuntime,
    })
    return text
  }

  // ==================== FR-06: /learn Smart Distillation ====================

  listDistillRuns(targetKind?: DistillTargetKind, targetId?: string): StoredDistillRun[] {
    return this.store.extensionRows(BOT_DISTILL_RUN_KIND)
      .map(asDistillRun)
      .filter((r): r is StoredDistillRun =>
        r !== null
        && (!targetKind || r.targetKind === targetKind)
        && (!targetId || r.targetId === targetId),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 20)
  }

  private collectDistillSource(targetKind: DistillTargetKind, targetId: string, actor?: {
    delegatedBy?: string | null
    hasProjectReportPermission?: boolean
    allowedProjectIds?: ReadonlySet<string> | null
  }): {
    allowPersonal: boolean
    allowProjectFact: boolean
    degradedPersonalOnly: boolean
    assistantId: string | null
    projectId: string | null
    sourceLabel: string
    sourceText: string
  } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止代人类发起记忆或项目事实智能蒸馏。', 403)
    }

    if (targetKind === 'conversation') {
      const cid = opaqueId.parse(targetId)
      const conv = this.store.extensionById('botConversation', cid)
      if (!conv) throw new WorkbenchError('NOT_FOUND', '目标会话不存在。', 404)
      if (conv.archived === true) throw new WorkbenchError('CONFLICT', '已归档会话不可发起 /learn 蒸馏。', 409)
      if (this.contextSync.isConversationInvalidated(cid)) {
        throw new WorkbenchError('CONFLICT', '当前会话已触发类别 B 敏感失效，禁止基于失效上下文蒸馏。', 409)
      }
      if (this.callbacks.isConversationBusy?.(cid)) {
        throw new WorkbenchError('CONFLICT', '会话正在运行或等待答复，请等待本轮结束后再执行 /learn。', 409)
      }
      const rounds = this.store.extensionRows('job', '$.bot.conversationId', cid)
        .filter(historicalJob)
        .map(recordedJob)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
        throw new WorkbenchError('CONFLICT', '会话仍有未结束轮次，请等待结束后再发起 /learn。', 409)
      }

      const catalog = this.store.extensionById('botCatalog', 'main')
      const channels = Array.isArray(catalog?.channels) ? (catalog.channels as ModelRow[]) : []
      const isChannel = channels.some(c => c.id === conv.ownerId)
      const checkout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
        ? (conv.checkout as ModelRow)
        : null
      const boundProjectId = typeof checkout?.projectId === 'string' ? checkout.projectId : null
      const projectActive = Boolean(boundProjectId && this.store.find('projects', boundProjectId)?.active === true)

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
            const page = this.store.jobEvents(String(r.id), cursor)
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
      const task = asDeliveryTask(this.store.extensionById(DELIVERY_TASK_KIND, did))
      if (!task) throw new WorkbenchError('NOT_FOUND', '找不到目标 Spec 交付任务。', 404)
      const latestScope = task.scopes.at(-1)
      const projectId = latestScope?.implement.projectId ?? null
      if (!projectId || this.store.find('projects', projectId)?.active !== true) {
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
      const review = this.store.extensionById('botCognitiveReview', rid)
      if (!review) throw new WorkbenchError('NOT_FOUND', '找不到目标只读协同复核记录。', 404)
      const projectId = typeof review.projectId === 'string' ? review.projectId : null
      if (!projectId || this.store.find('projects', projectId)?.active !== true) {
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
    const mandate = this.store.extensionById('botDeliveryMandate', mid)
    if (!mandate) throw new WorkbenchError('NOT_FOUND', '找不到目标 Mandate。', 404)
    const implement = (mandate.implement && typeof mandate.implement === 'object' ? mandate.implement : {}) as ModelRow
    const projectId = typeof implement.projectId === 'string' ? implement.projectId : null
    if (!projectId || this.store.find('projects', projectId)?.active !== true) {
      throw new WorkbenchError('CONFLICT', 'Mandate 所属工程不存在或已归档。', 409)
    }
    if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId)) {
      throw new WorkbenchError('FORBIDDEN', '无权访问该 Mandate 所属工程。', 403)
    }
    if (actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '仅具只读 view 权（缺少 report 权），禁止从 Mandate 提炼项目共享事实。', 403)
    }
    const cycle = this.store.extensionById('botDeliveryCycle', mid)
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
    actor?: {
      delegatedBy?: string | null
      hasProjectReportPermission?: boolean
      allowedProjectIds?: ReadonlySet<string> | null
    },
  ): Promise<StoredDistillRun> {
    if (this.callbacks.isStalled?.()) {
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
    this.store.saveExtension(BOT_DISTILL_RUN_KIND, runId, run as unknown as ModelRow)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_EVOLUTION_TIMEOUT_MS)
    timer.unref()
    this.inFlightDistill.set(flightKey, { runId, controller })
    this.activeControllers.set(runId, controller)
    this.callbacks.onChanged?.()

    try {
      let rawCandidates: DistillRawCandidate[]
      if (this.distillRunnerOverride) {
        rawCandidates = await this.distillRunnerOverride({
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
        const preferredRuntime = resolvePreferredZeroToolRuntime(this.store, {
          conversationId: targetKind === 'conversation' ? targetId : null,
          deliveryId: targetKind === 'delivery' ? targetId : null,
          mandateId: targetKind === 'mandate' ? targetId : null,
          assistantId: src.assistantId,
          projectId: src.projectId,
        })
        const raw = await this.runZeroToolPrompt(prompt, controller.signal, 'distill', preferredRuntime)
        const parsed = distillModelOutputSchema.safeParse(extractJsonObject(raw))
        rawCandidates = parsed.success ? parsed.data.candidates : []
      }

      // Build dedupe sets for triple deduplication (confirmed + pending + 30-day suppression fingerprints)
      const existingPersonalFps = new Set<string>()
      const existingFactFps = new Set<string>()
      if (src.allowPersonal && src.assistantId) {
        const opts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', src.assistantId))
        for (const m of opts.memories) {
          if ((m.state === 'saved' || m.state === 'candidate') && m.archived !== true && typeof m.text === 'string') {
            existingPersonalFps.add(computeSuppressionFingerprint(m.text))
          }
        }
      }
      if (src.allowProjectFact && src.projectId) {
        const bundle = this.memoryFacts.getProjectFacts(src.projectId)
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
          if (existingPersonalFps.has(fp) || this.memoryFacts.isSuppressed('personal', src.assistantId, text)) {
            skippedDuplicateCount += 1
            continue
          }
          const opts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', src.assistantId))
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
          this.store.saveExtension('botAssistantOptions', src.assistantId, opts)
          existingPersonalFps.add(fp)
          seenBatchFps.add(batchKey)
          createdCandidateIds.push(candId)
          generatedCount += 1
        } else if (cand.layer === 'project_fact' && src.projectId) {
          if (existingFactFps.has(fp) || this.memoryFacts.isSuppressed('project_fact', src.projectId, text)) {
            skippedDuplicateCount += 1
            continue
          }
          const created = this.memoryFacts.proposeCandidateFact(src.projectId, {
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
      this.store.saveExtension(BOT_DISTILL_RUN_KIND, runId, finalRun as unknown as ModelRow)
      this.callbacks.onChanged?.()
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
      this.store.saveExtension(BOT_DISTILL_RUN_KIND, runId, failedRun as unknown as ModelRow)
      this.callbacks.onChanged?.()
      throw error
    } finally {
      clearTimeout(timer)
      this.inFlightDistill.delete(flightKey)
      this.activeControllers.delete(runId)
    }
  }

  stopDistill(runId: string, stalled = false, actor?: { delegatedBy?: string | null }): { run: StoredDistillRun, stalledNotice: string | null } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止停止人类蒸馏任务。', 403)
    }
    const id = opaqueId.parse(runId)
    const existing = asDistillRun(this.store.extensionById(BOT_DISTILL_RUN_KIND, id))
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
      this.store.saveExtension(BOT_DISTILL_RUN_KIND, id, stopped as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return { run: stopped, stalledNotice: stalled ? '止损已下发并落账；蒸馏任务已停止。' : null }
    } catch (error) {
      if (stalled) return { run: existing, stalledNotice: '止损已下发、终态待重启核对。' }
      throw error
    }
  }

  /** Abort all in-flight distillation and tidy-up controllers during graceful server shutdown. */
  close(): void {
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.inFlightDistill.clear()
    this.inFlightTidy.clear()
  }

  // ==================== FR-07: Guided Tidy-up ====================

  listTidyPlans(scope?: TidyScope, ownerId?: string): StoredTidyPlan[] {
    return this.store.extensionRows(BOT_TIDY_PLAN_KIND)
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
    const plan = asTidyPlan(this.store.extensionById(BOT_TIDY_PLAN_KIND, opaqueId.parse(planId)))
    if (!plan) throw new WorkbenchError('NOT_FOUND', '未找到指定的记忆体检提案。', 404)
    return plan
  }

  private assertTidyPermission(scope: TidyScope, ownerId: string, actor?: {
    delegatedBy?: string | null
    hasProjectReportPermission?: boolean
    allowedProjectIds?: ReadonlySet<string> | null
  }): void {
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
      const catalog = this.store.extensionById('botCatalog', 'main')
      const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
      const bot = assistants.find(a => a.id === ownerId)
      if (!bot || bot.archived === true) {
        throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档，无法执行记忆体检。', 409)
      }
      const opts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', ownerId))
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
    const proj = this.store.find('projects', ownerId)
    if (!proj || proj.active !== true) {
      throw new WorkbenchError('CONFLICT', '目标工程不存在或已归档，无法执行项目事实体检。', 409)
    }
    const bundle = this.memoryFacts.getProjectFacts(ownerId)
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
    actor?: {
      delegatedBy?: string | null
      hasProjectReportPermission?: boolean
      allowedProjectIds?: ReadonlySet<string> | null
    },
  ): Promise<StoredTidyPlan> {
    if (this.callbacks.isStalled?.()) {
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
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, planId, noOpPlan as unknown as ModelRow)
      this.callbacks.onChanged?.()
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
    this.store.saveExtension(BOT_TIDY_PLAN_KIND, planId, plan as unknown as ModelRow)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_EVOLUTION_TIMEOUT_MS)
    timer.unref()
    this.inFlightTidy.set(flightKey, { planId, controller })
    this.activeControllers.set(planId, controller)
    this.callbacks.onChanged?.()

    try {
      let rawOps: Array<{
        kind: 'merge' | 'demote' | 'retire'
        sourceIds: string[]
        mergedText?: string
        mergedTopic?: string
        mergedPinned?: boolean
        reason: string
      }>

      if (this.tidyRunnerOverride) {
        rawOps = await this.tidyRunnerOverride({ scope, entries, maxReduction, signal: controller.signal })
      } else {
        const prompt = [
          '你是严格只读、零工具、零写盘的 YSS 记忆体检整理分析器。',
          '仅允许输出 merge（合并 2～8 条语义重复项）、demote（将低频长条目从常驻降为按专题按需召回）或 retire（淘汰明显过时/临时工作态条目），严禁凭空新增事实。',
          `硬红线：标为 locked=true 的强约束条目绝对不可触碰；单次归档淘汰净减少总数不得超过 ${maxReduction} 条；各操作涉及的 ID 必须互不相交。`,
          '仅输出一个 JSON 对象：{"operations":[{"kind":"merge"|"demote"|"retire","sourceIds":["id1"],"mergedText":"仅merge必填","mergedTopic":"可选","mergedPinned":true,"reason":"理由"}]}',
          '## 当前活跃条目快照',
          JSON.stringify(entries, null, 2).slice(0, 32_000),
        ].join('\n\n')
        const preferredRuntime = resolvePreferredZeroToolRuntime(this.store, {
          assistantId: scope === 'personal' ? ownerId : null,
          projectId: scope === 'project_fact' ? ownerId : null,
        })
        const raw = await this.runZeroToolPrompt(prompt, controller.signal, 'tidy-up', preferredRuntime)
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
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, planId, finalPlan as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return finalPlan
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const failedPlan: StoredTidyPlan = {
        ...plan,
        status: 'failed',
        failureReason: msg,
        updatedAt: new Date().toISOString(),
      }
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, planId, failedPlan as unknown as ModelRow)
      this.callbacks.onChanged?.()
      throw error
    } finally {
      clearTimeout(timer)
      this.inFlightTidy.delete(flightKey)
      this.activeControllers.delete(planId)
    }
  }

  stopTidy(planId: string, stalled = false, actor?: { delegatedBy?: string | null }): { plan: StoredTidyPlan, stalledNotice: string | null } {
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
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, id, stopped as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return { plan: stopped, stalledNotice: stalled ? '止损已下发并落账；体检任务已停止。' : null }
    } catch (error) {
      if (stalled) return { plan, stalledNotice: '止损已下发、终态待重启核对。' }
      throw error
    }
  }

  dismissTidyPlan(planId: string, actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean, allowedProjectIds?: ReadonlySet<string> | null }): StoredTidyPlan {
    const plan = this.getTidyPlan(planId)
    this.assertTidyPermission(plan.scope, plan.ownerId, actor)
    const updated: StoredTidyPlan = {
      ...plan,
      status: 'dismissed',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_TIDY_PLAN_KIND, plan.id, updated as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return updated
  }

  /**
   * FR-07.3: Atomically apply user-selected subset of a Guided Tidy-up plan with revision optimistic lock (409),
   * single composite LIFO Undo journal, 30-day suppression fingerprints, and Category B invalidation on retire/merge.
   */
  applyTidyPlan(
    planId: string,
    selectedOpIds: readonly string[],
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean, allowedProjectIds?: ReadonlySet<string> | null },
  ): { plan: StoredTidyPlan, journalId: string } {
    if (this.callbacks.isStalled?.()) {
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
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, plan.id, {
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
      const opts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', plan.ownerId))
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

      const applied = this.botsAdmin.applyTidyMemories(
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
      this.store.saveExtension(BOT_TIDY_PLAN_KIND, plan.id, donePlan as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return { plan: donePlan, journalId: applied.journalId }
    }

    // project_fact scope
    const bundle = this.memoryFacts.getProjectFacts(plan.ownerId)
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

    const applied = this.memoryFacts.applyTidyFacts(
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
    this.store.saveExtension(BOT_TIDY_PLAN_KIND, plan.id, donePlan as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return { plan: donePlan, journalId: applied.journalId }
  }
}
