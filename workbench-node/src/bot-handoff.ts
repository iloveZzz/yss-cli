import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { BotContextSyncService } from './bot-context-sync.js'
import { assertNoStructuredSecrets, fenceReferenceBlock } from './contexts/bot-cognition/index.js'
import {
  getDefaultAgentRuntimeRegistry,
  normalizeActiveAgentHost,
  type AgentHostKind,
} from './contexts/agent-runtime/index.js'
import { historicalJob, recordedJob, terminalJobStatus } from './kernel/storage/history.js'
import { opaqueId, WorkbenchError } from './protocol.js'
import {
  computeHandoffGuiControlConfig,
} from './contexts/execution-sandbox/index.js'
import {
  conversationGuiControlConfigSchema,
} from './protocol/contracts/gui-control.js'
import { parseBotAssistantOptions } from './contexts/bot-cognition/index.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'

export const BOT_HANDOFF_DRAFT_KIND = 'botHandoffDraft'
export const MAX_HANDOFF_SUMMARY_CHARS = 8_000
export const DEFAULT_HANDOFF_TIMEOUT_MS = 90_000

export type HandoffDraftStatus =
  | 'handoffDrafting'
  | 'handoffReady'
  | 'handoffStaleRegular'
  | 'handoffStaleBlocked'
  | 'confirmed'
  | 'discarded'
  | 'failed'

export interface HandoffSixSections {
  goalAndStage: string
  confirmedDecisions: string
  filesAndState: string
  excludedAttempts: string
  pendingConstraints: string
  nextSteps: string
}

export interface StoredHandoffDraft {
  id: string
  revision: number
  targetKind: 'conversation' | 'mandate'
  sourceConversationId: string | null
  sourceMandateId: string | null
  sourceDeliveryId: string | null
  projectId: string | null
  ownerId: string | null
  sourceTitle: string
  sourceRoundCount: number
  status: HandoffDraftStatus
  sections: HandoffSixSections
  renderedMarkdown: string
  hostUsed: string | null
  staleReason: string | null
  failureReason: string | null
  confirmedConversationId: string | null
  delegatedBy: string | null
  createdAt: string
  updatedAt: string
}

export const handoffSectionsSchema = z.object({
  goalAndStage: z.string().trim().max(2500).default(''),
  confirmedDecisions: z.string().trim().max(2500).default(''),
  filesAndState: z.string().trim().max(2500).default(''),
  excludedAttempts: z.string().trim().max(2500).default(''),
  pendingConstraints: z.string().trim().max(2500).default(''),
  nextSteps: z.string().trim().max(2500).default(''),
})

export interface PreferredZeroToolRuntime {
  host: AgentHostKind
  model: { provider: string, id: string } | null
}

function parseStoredZeroToolRuntime(raw: unknown): PreferredZeroToolRuntime | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as ModelRow
  const host = normalizeActiveAgentHost(r.host ?? r.runtimeHost)
  if (!host) return null
  const m = r.model && typeof r.model === 'object' && !Array.isArray(r.model)
    ? (r.model as ModelRow)
    : null
  const model = m && typeof m.provider === 'string' && m.provider.trim() && typeof m.id === 'string' && m.id.trim()
    ? { provider: m.provider.trim(), id: m.id.trim() }
    : null
  return { host, model }
}

/** Resolve the preferred isolated host & model configured on the target conversation, assistant, delivery, or mandate. */
export function resolvePreferredZeroToolRuntime(
  store: WorkbenchStore,
  target: {
    conversationId?: string | null
    assistantId?: string | null
    deliveryId?: string | null
    mandateId?: string | null
    projectId?: string | null
  },
): PreferredZeroToolRuntime | null {
  const catalog = store.extensionById('botCatalog', 'main')
  const assistants = Array.isArray(catalog?.assistants) ? (catalog.assistants as ModelRow[]) : []
  const channels = Array.isArray(catalog?.channels) ? (catalog.channels as ModelRow[]) : []
  const lookupAssistantRuntime = (id: unknown): PreferredZeroToolRuntime | null => {
    if (typeof id !== 'string' || !id) return null
    const bot = assistants.find(a => a.id === id)
    if (!bot) return null
    const settings = (bot.settings && typeof bot.settings === 'object' ? bot.settings : null) as ModelRow | null
    return parseStoredZeroToolRuntime(settings?.runtime)
  }

  if (target.conversationId) {
    const conv = store.extensionById('botConversation', target.conversationId)
    const direct = parseStoredZeroToolRuntime(conv?.runtime)
    if (direct) return direct
    if (conv?.ownerId) {
      const asstRt = lookupAssistantRuntime(conv.ownerId)
      if (asstRt) return asstRt
      const ch = channels.find(c => c.id === conv.ownerId)
      const chSettings = (ch?.settings && typeof ch.settings === 'object' ? ch.settings : null) as ModelRow | null
      const defRt = lookupAssistantRuntime(chSettings?.defaultAssistantId)
      if (defRt) return defRt
    }
  }
  if (target.mandateId) {
    const mandate = store.extensionById('botDeliveryMandate', target.mandateId)
    const implement = (mandate?.implement && typeof mandate.implement === 'object' ? mandate.implement : null) as ModelRow | null
    const direct = parseStoredZeroToolRuntime(implement)
    if (direct) return direct
    const asstRt = lookupAssistantRuntime(implement?.assistantId)
    if (asstRt) return asstRt
  }
  if (target.deliveryId) {
    const task = store.extensionById('botDelivery', target.deliveryId)
    const scopes = Array.isArray(task?.scopes) ? (task.scopes as ModelRow[]) : []
    const latest = scopes.at(-1)
    const implement = (latest?.implement && typeof latest.implement === 'object' ? latest.implement : null) as ModelRow | null
    const asstRt = lookupAssistantRuntime(implement?.assistantId)
    if (asstRt) return asstRt
  }
  if (target.assistantId) {
    const asstRt = lookupAssistantRuntime(target.assistantId)
    if (asstRt) return asstRt
  }
  if (target.projectId) {
    for (const conv of store.extensionRows('botConversation')) {
      if (conv.archived === true) continue
      const checkout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
        ? (conv.checkout as ModelRow)
        : null
      if (checkout?.projectId !== target.projectId) continue
      const convRt = parseStoredZeroToolRuntime(conv.runtime) ?? lookupAssistantRuntime(conv.ownerId)
      if (convRt) return convRt
    }
  }
  return null
}

/** Run an isolated zero-tool read-only model turn honoring preferred runtime/model configuration. */
export async function runIsolatedZeroToolPrompt(params: {
  dataDir: string
  dirPrefix: string
  prompt: string
  signal: AbortSignal
  preferredRuntime?: PreferredZeroToolRuntime | null
  unavailableMessage?: string
}): Promise<{ text: string, host: AgentHostKind }> {
  const registry = getDefaultAgentRuntimeRegistry()
  const pref = params.preferredRuntime ?? null
  const resolved = await registry.resolveAvailableHost(params.dataDir, {
    ...(pref ? { preferredHost: pref.host, selectedModel: pref.model } : {}),
    preferredOrder: ['pi', 'dsh'],
    requireIsolated: true,
    signal: params.signal,
  })
  if (!resolved) {
    throw new WorkbenchError(
      'NOT_READY',
      params.unavailableMessage ?? '当前本机无可用的 Pi 或 DeepSeek Harness 隔离只读运行时。',
      503,
    )
  }

  const runId = newId()
  const privateCwd = join(params.dataDir, 'tmp', params.dirPrefix, runId)
  mkdirSync(privateCwd, { recursive: true, mode: 0o700 })
  try {
    const model = resolved.host === pref?.host && pref.model
      ? (resolved.model ?? pref.model)
      : undefined
    const res = await registry.runTurn(resolved.host, {
      dataDir: params.dataDir,
      runId,
      privateCwd,
      prompt: params.prompt,
      ...(model ? { model } : {}),
      readOnly: true,
      signal: params.signal,
    })
    return { text: (res.text || '').trim(), host: resolved.host }
  } finally {
    try { rmSync(privateCwd, { recursive: true, force: true }) } catch {}
  }
}

export type HandoffModelRunner = (params: {
  sourceTitle: string
  transcript: string
  preferredRuntime?: PreferredZeroToolRuntime | null
  signal: AbortSignal
}) => Promise<{ sections: HandoffSixSections, host: string | null }>

export interface HandoffServiceCallbacks {
  isStalled?: () => boolean
  isConversationBusy?: (conversationId: string) => boolean
  onChanged?: () => void
}

function asHandoff(row: ModelRow | null): StoredHandoffDraft | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as StoredHandoffDraft
}

function extractJsonObject(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1]!.trim() : raw.trim()
  const first = candidate.indexOf('{')
  const last = candidate.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  return JSON.parse(candidate.slice(first, last + 1))
}

export function renderHandoffMarkdown(sections: HandoffSixSections): string {
  return [
    `### 1. 任务目标与当前阶段\n${sections.goalAndStage || '（待补充）'}`,
    `### 2. 已确认的业务决策与口径\n${sections.confirmedDecisions || '（无）'}`,
    `### 3. 涉及文件路径与当前状态\n${sections.filesAndState || '（无）'}`,
    `### 4. 已尝试并排除的方案及原因\n${sections.excludedAttempts || '（无）'}`,
    `### 5. 必须保留的未决约束与红线\n${sections.pendingConstraints || '（无）'}`,
    `### 6. 推荐的下一步动作\n${sections.nextSteps || '（待确认）'}`,
  ].join('\n\n')
}

export function formatConfirmedHandoffForPrompt(markdown: string, sourceTitle: string): string {
  return fenceReferenceBlock(
    'STRUCTURED_HANDOFF_SUMMARY',
    `以下为经人工审阅确认的结构化交接摘要（来自原会话「${sourceTitle}」），作为本干净会话的初始背景参考：`,
    markdown,
  )
}

/**
 * Structured 6-section Handoff Summary service (FR-03.2 & FR-03.3 / AC-03).
 * - Zero-write, zero-tool isolated read-only LLM analysis
 * - Single-flight per conversation; Heartbeat yields `skipped_busy` while drafting
 * - Strict separation of `handoffStaleRegular` (can regenerate) vs `handoffStaleBlocked` (Category B: no submit, no regenerate)
 * - High-precision structured secret scan on confirm (allows architecture words like "密码/凭据", blocks real keys/tokens)
 * - Source conversation remains freely deletable; child conversation degrades provenance to safe tombstone
 */
export class BotHandoffService {
  private readonly activeDraftingByConv = new Map<string, { draftId: string, controller: AbortController }>()
  private readonly activeControllers = new Map<string, AbortController>()
  private callbacks: HandoffServiceCallbacks
  private runnerOverride?: HandoffModelRunner

  constructor(
    private readonly store: WorkbenchStore,
    private readonly contextSync: BotContextSyncService,
    callbacks: HandoffServiceCallbacks = {},
  ) {
    this.callbacks = callbacks
  }

  setCallbacks(callbacks: Partial<HandoffServiceCallbacks>): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  setRunnerOverride(runner: HandoffModelRunner | undefined): void {
    this.runnerOverride = runner
  }

  private allDrafts(): StoredHandoffDraft[] {
    return this.store.extensionRows(BOT_HANDOFF_DRAFT_KIND)
      .map(asHandoff)
      .filter((d): d is StoredHandoffDraft => d !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  isDraftingForConversation(conversationId: string): boolean {
    return this.activeDraftingByConv.has(conversationId)
  }

  get(id: string): StoredHandoffDraft {
    const rec = asHandoff(this.store.extensionById(BOT_HANDOFF_DRAFT_KIND, opaqueId.parse(id)))
    if (!rec) throw new WorkbenchError('NOT_FOUND', '未找到指定的结构化交接摘要草稿。', 404)
    return rec
  }

  getLatestForConversation(conversationId: string): StoredHandoffDraft | null {
    const cid = opaqueId.parse(conversationId)
    return this.allDrafts().find(
      d => d.targetKind === 'conversation' && d.sourceConversationId === cid && d.status !== 'discarded' && d.status !== 'failed',
    ) ?? null
  }

  /** Latest confirmed (non-blocked) handoff summary for cold recovery fallback (FR-03.3). */
  getLatestConfirmedForConversation(conversationId: string): StoredHandoffDraft | null {
    if (this.contextSync.isConversationInvalidated(conversationId)) return null
    return this.allDrafts().find(
      d => d.targetKind === 'conversation' && d.sourceConversationId === conversationId && d.status === 'confirmed',
    ) ?? null
  }

  /**
   * FR-03.2: Cold-restart reconciliation:
   * - In-flight `handoffDrafting` -> converged/canceled back to idle (zero silent re-run, preserves pending Delta)
   * - Persisted `handoffReady` -> re-checked against Category B & target validity; invalid -> `handoffStaleBlocked`.
   */
  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const draft of this.allDrafts()) {
      if (draft.status === 'handoffDrafting') {
        this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'failed',
          failureReason: '服务冷重启已中止未完成的交接摘要生成（已无损退回原会话空闲态，绝不静默重跑）。',
          updatedAt: now,
        } as unknown as ModelRow)
      } else if (draft.status === 'handoffReady' && draft.sourceConversationId) {
        const conv = this.store.extensionById('botConversation', draft.sourceConversationId)
        const invalidated = !conv || conv.archived === true || this.contextSync.isConversationInvalidated(draft.sourceConversationId)
        if (invalidated) {
          this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draft.id, {
            ...draft,
            revision: draft.revision + 1,
            status: 'handoffStaleBlocked',
            staleReason: '服务重启核验发现原会话已触发类别 B 敏感失效、归档或失权，严禁提交或重新生成，请新建干净会话。',
            updatedAt: now,
          } as unknown as ModelRow)
        }
      }
    }
  }

  /** FR-03.2: New regular Q&A round on source conversation transitions `handoffReady` -> `handoffStaleRegular`. */
  onConversationRoundAdded(conversationId: string): void {
    const now = new Date().toISOString()
    for (const draft of this.allDrafts()) {
      if (draft.targetKind === 'conversation' && draft.sourceConversationId === conversationId && draft.status === 'handoffReady') {
        this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'handoffStaleRegular',
          staleReason: '待确认期间源会话新增了常规问答轮次，请重新生成最新交接摘要。',
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
  }

  /**
   * FR-03.2: Category B invalidation on source conversation:
   * - If `handoffDrafting` -> immediately abort & discard all partial output!
   * - If `handoffReady` or `handoffStaleRegular` -> transition to `handoffStaleBlocked` (forbids submit & regenerate!).
   */
  onCategoryBInvalidated(conversationId: string, reason: string): void {
    const now = new Date().toISOString()
    const inFlight = this.activeDraftingByConv.get(conversationId)
    if (inFlight) {
      inFlight.controller.abort()
      this.activeDraftingByConv.delete(conversationId)
      this.activeControllers.delete(inFlight.draftId)
    }
    for (const draft of this.allDrafts()) {
      if (draft.targetKind !== 'conversation' || draft.sourceConversationId !== conversationId) continue
      if (draft.status === 'handoffDrafting') {
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draft.id)
      } else if (draft.status === 'handoffReady' || draft.status === 'handoffStaleRegular') {
        this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draft.id, {
          ...draft,
          revision: draft.revision + 1,
          status: 'handoffStaleBlocked',
          staleReason: `原会话已触发类别 B 敏感撤回/失权（${reason}），严禁提交或重新生成，请新建干净会话。`,
          updatedAt: now,
        } as unknown as ModelRow)
      }
    }
    this.callbacks.onChanged?.()
  }

  /** Delete pending handoff drafts when an archived conversation/channel/assistant is permanently deleted (FR-01.5). */
  cleanupForConversations(conversationIds: readonly string[]): void {
    const set = new Set(conversationIds)
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId && set.has(draft.sourceConversationId)) {
        const ctrl = this.activeControllers.get(draft.id)
        if (ctrl) ctrl.abort()
        this.activeControllers.delete(draft.id)
        this.activeDraftingByConv.delete(draft.sourceConversationId)
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draft.id)
      }
    }
  }

  private collectConversationTranscript(conversationId: string): { title: string, roundCount: number, transcript: string, projectId: string | null, ownerId: string } {
    const conv = this.store.extensionById('botConversation', conversationId)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '目标 Bot 会话不存在。', 404)
    const checkout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
      ? (conv.checkout as ModelRow)
      : null
    const projectId = typeof checkout?.projectId === 'string' ? checkout.projectId : null
    const rounds = this.store.extensionRows('job', '$.bot.conversationId', conversationId)
      .filter(historicalJob)
      .map(recordedJob)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))

    const chunks: string[] = []
    for (let i = 0; i < rounds.length; i += 1) {
      const r = rounds[i]!
      const bot = (r.bot && typeof r.bot === 'object' ? r.bot : {}) as ModelRow
      const prompt = String(bot.prompt ?? '').trim().slice(0, 1500)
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
      chunks.push(`### 第 ${i + 1} 轮（${String(bot.assistantName ?? '助手')}）\n用户：${prompt}\n助手：${reply.slice(0, 2000) || '（无正文输出）'}`)
    }
    return {
      title: String(conv.title ?? '未命名会话'),
      roundCount: rounds.length,
      transcript: chunks.slice(-24).join('\n\n').slice(0, 36_000),
      projectId,
      ownerId: String(conv.ownerId ?? ''),
    }
  }

  private async defaultModelRunner(params: {
    sourceTitle: string
    transcript: string
    preferredRuntime?: PreferredZeroToolRuntime | null
    signal: AbortSignal
  }): Promise<{ sections: HandoffSixSections, host: string | null }> {
    const prompt = [
      '你是严格只读、零工具、零写盘的 YSS 上下文结构化交接摘要生成器。',
      '请把下方对话内容提炼为 6 栏结构化交接摘要，总字数严格控制在 8000 字以内，严禁抄录任何真实密钥/Token/私钥。',
      '仅输出一个 JSON 对象：{"goalAndStage":"任务目标与当前阶段","confirmedDecisions":"已确认的业务决策与口径","filesAndState":"涉及文件路径与当前状态","excludedAttempts":"已尝试并排除的方案及原因","pendingConstraints":"必须保留的未决约束与红线","nextSteps":"推荐的下一步动作"}',
      `## 会话标题\n${params.sourceTitle}`,
      '## 历史对话内容',
      '<<<HANDOFF_SOURCE_TRANSCRIPT_BEGIN>>>',
      params.transcript || '（当前会话暂无历史轮次）',
      '<<<HANDOFF_SOURCE_TRANSCRIPT_END>>>',
    ].join('\n\n')

    const { text: raw, host } = await runIsolatedZeroToolPrompt({
      dataDir: this.store.directory,
      dirPrefix: 'handoff-summary',
      prompt,
      signal: params.signal,
      preferredRuntime: params.preferredRuntime,
      unavailableMessage: '当前本机无可用的 Pi 或 DeepSeek Harness 隔离只读运行时，无法生成结构化交接摘要。',
    })
    const parsed = handoffSectionsSchema.safeParse(extractJsonObject(raw))
    if (!parsed.success) {
      return {
        sections: {
          goalAndStage: raw.slice(0, 2000) || `承接原会话「${params.sourceTitle}」的任务目标`,
          confirmedDecisions: '',
          filesAndState: '',
          excludedAttempts: '',
          pendingConstraints: '',
          nextSteps: '请审阅并补充交接细节后开启新干净会话。',
        },
        host,
      }
    }
    return { sections: parsed.data, host }
  }

  /** FR-03.2: Trigger zero-tool read-only structured 6-section handoff summary generation for an idle conversation. */
  async generateForConversation(
    conversationId: string,
    actor?: { delegatedBy?: string | null },
  ): Promise<StoredHandoffDraft> {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止操作他人个人单聊或频道的交接摘要。', 403)
    }
    if (this.callbacks.isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断生成交接摘要。', 503)
    }
    const cid = opaqueId.parse(conversationId)
    const conv = this.store.extensionById('botConversation', cid)
    if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
    if (conv.archived === true) {
      throw new WorkbenchError('CONFLICT', '已归档会话仅可回看，无法发起交接摘要。', 409)
    }
    if (this.contextSync.isConversationInvalidated(cid)) {
      throw new WorkbenchError('FORBIDDEN', '当前会话已触发类别 B 敏感失效，严禁生成或重新生成交接摘要，请直接新建干净会话。', 403)
    }
    // Check existing handoffStaleBlocked
    const existing = this.getLatestForConversation(cid)
    if (existing?.status === 'handoffStaleBlocked') {
      throw new WorkbenchError('FORBIDDEN', '原交接草稿已因类别 B 敏感失效被阻断，严禁在原会话重新生成，请直接新建干净会话。', 403)
    }
    if (this.activeDraftingByConv.has(cid)) {
      throw new WorkbenchError('CONFLICT', '当前会话正在生成结构化交接摘要，请勿重复发起。', 409)
    }
    if (this.callbacks.isConversationBusy?.(cid)) {
      throw new WorkbenchError('CONFLICT', '仅空闲态会话允许生成结构化交接摘要（当前有运行中或待答复轮次）。', 409)
    }

    const rounds = this.store.extensionRows('job', '$.bot.conversationId', cid).map(recordedJob)
    if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
      throw new WorkbenchError('CONFLICT', '会话存在未结束或待答复轮次，禁止发起结构化交接摘要。', 409)
    }

    const { title, roundCount, transcript, projectId, ownerId } = this.collectConversationTranscript(cid)
    const now = new Date().toISOString()
    const draftId = newId()
    const draft: StoredHandoffDraft = {
      id: draftId,
      revision: 1,
      targetKind: 'conversation',
      sourceConversationId: cid,
      sourceMandateId: null,
      sourceDeliveryId: null,
      projectId,
      ownerId,
      sourceTitle: title,
      sourceRoundCount: roundCount,
      status: 'handoffDrafting',
      sections: {
        goalAndStage: '',
        confirmedDecisions: '',
        filesAndState: '',
        excludedAttempts: '',
        pendingConstraints: '',
        nextSteps: '',
      },
      renderedMarkdown: '',
      hostUsed: null,
      staleReason: null,
      failureReason: null,
      confirmedConversationId: null,
      delegatedBy: null,
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, draft as unknown as ModelRow)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_HANDOFF_TIMEOUT_MS)
    timer.unref()
    this.activeDraftingByConv.set(cid, { draftId, controller })
    this.activeControllers.set(draftId, controller)
    this.callbacks.onChanged?.()

    try {
      const preferredRuntime = resolvePreferredZeroToolRuntime(this.store, { conversationId: cid, projectId })
      const runner = this.runnerOverride ?? (p => this.defaultModelRunner(p))
      const result = await runner({ sourceTitle: title, transcript, preferredRuntime, signal: controller.signal })

      // Re-check Category B invalidation that may have occurred while drafting!
      if (this.contextSync.isConversationInvalidated(cid) || !this.store.extensionById(BOT_HANDOFF_DRAFT_KIND, draftId)) {
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draftId)
        throw new WorkbenchError('CONFLICT', '生成交接摘要期间触发类别 B 敏感失效，已立即中止并丢弃产出。', 409)
      }

      const rendered = renderHandoffMarkdown(result.sections).slice(0, MAX_HANDOFF_SUMMARY_CHARS)
      const finished: StoredHandoffDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'handoffReady',
        sections: result.sections,
        renderedMarkdown: rendered,
        hostUsed: result.host,
        updatedAt: new Date().toISOString(),
      }
      this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, finished as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return finished
    } catch (error) {
      // Lossless rollback to idle (preserving pending Delta); discard if Category B invalidated!
      if (this.contextSync.isConversationInvalidated(cid)) {
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draftId)
      } else {
        const msg = error instanceof Error ? error.message : String(error)
        const existingRow = asHandoff(this.store.extensionById(BOT_HANDOFF_DRAFT_KIND, draftId))
        if (existingRow && existingRow.status === 'handoffDrafting') {
          this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, {
            ...existingRow,
            revision: existingRow.revision + 1,
            status: 'failed',
            failureReason: msg,
            updatedAt: new Date().toISOString(),
          } as unknown as ModelRow)
        }
      }
      this.callbacks.onChanged?.()
      throw error
    } finally {
      clearTimeout(timer)
      this.activeDraftingByConv.delete(cid)
      this.activeControllers.delete(draftId)
    }
  }

  /** FR-03.2: Emergency stop an in-flight handoff drafting task (allowed during `stalled` for operable entries). */
  stop(
    handoffId: string,
    stalled = false,
    actor?: { delegatedBy?: string | null },
  ): { draft: StoredHandoffDraft, stalledNotice: string | null } {
    const id = opaqueId.parse(handoffId)
    const draft = this.get(id)
    if (actor?.delegatedBy && (draft.targetKind !== 'mandate' || draft.delegatedBy !== actor.delegatedBy)) {
      throw new WorkbenchError('FORBIDDEN', '受托账号仅可急停本人受托发起的 Mandate 交接摘要生成任务。', 403)
    }
    const ctrl = this.activeControllers.get(id)
    if (ctrl) ctrl.abort()
    this.activeControllers.delete(id)
    if (draft.sourceConversationId) this.activeDraftingByConv.delete(draft.sourceConversationId)
    if (draft.status !== 'handoffDrafting') {
      return { draft, stalledNotice: null }
    }
    try {
      const stopped: StoredHandoffDraft = {
        ...draft,
        revision: draft.revision + 1,
        status: 'failed',
        failureReason: '操作者已手动停止交接摘要生成，已无损退回原会话空闲态。',
        updatedAt: new Date().toISOString(),
      }
      this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, id, stopped as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return {
        draft: stopped,
        stalledNotice: stalled ? '止损已下发并落账；交接摘要任务已停止。' : null,
      }
    } catch (error) {
      if (stalled) {
        return { draft, stalledNotice: '止损已下发、终态待重启核对。' }
      }
      throw error
    }
  }

  /** FR-03.2: Discard a ready handoff draft and return losslessly to original conversation (preserving pending Delta). */
  discard(handoffId: string, actor?: { delegatedBy?: string | null }): StoredHandoffDraft {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止放弃他人单聊交接草稿。', 403)
    }
    const draft = this.get(handoffId)
    const updated: StoredHandoffDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'discarded',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
    this.callbacks.onChanged?.()
    return updated
  }

  /**
   * FR-03.2: Confirm edited 6-section handoff summary, run high-precision secret scan Fail-Closed,
   * and open a brand-new clean conversation `S2` linked to `S1` (source `S1` remains freely deletable with tombstone!).
   */
  confirmAndOpenNewConversation(
    handoffId: string,
    body: {
      expectedRevision?: number
      sections?: Partial<HandoffSixSections>
      title?: string
    },
    actor?: { delegatedBy?: string | null },
  ): { draft: StoredHandoffDraft, conversation: ModelRow } {
    if (actor?.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号禁止确认开启他人个人单聊或频道新会话。', 403)
    }
    const draft = this.get(handoffId)
    if (draft.targetKind !== 'conversation' || !draft.sourceConversationId) {
      throw new WorkbenchError('INVALID_INPUT', '该交接草稿不是对话交接类型。', 400)
    }
    if (draft.status === 'handoffStaleBlocked' || this.contextSync.isConversationInvalidated(draft.sourceConversationId)) {
      throw new WorkbenchError('FORBIDDEN', '原会话已触发类别 B 敏感失效，严禁沿用该交接摘要，请直接新建干净会话。', 403)
    }
    if (draft.status === 'handoffStaleRegular') {
      throw new WorkbenchError('CONFLICT', '源会话新增了问答轮次，交接摘要已过期，请先重新生成。', 409)
    }
    if (draft.status !== 'handoffReady') {
      throw new WorkbenchError('CONFLICT', `当前交接草稿状态（${draft.status}）不可确认开启新会话。`, 409)
    }
    if (body.expectedRevision !== undefined && body.expectedRevision !== draft.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '交接草稿已被更新，请刷新后重试。', 409)
    }

    const mergedSections = handoffSectionsSchema.parse({
      ...draft.sections,
      ...(body.sections ?? {}),
    })
    const rendered = renderHandoffMarkdown(mergedSections)
    if ([...rendered].length > MAX_HANDOFF_SUMMARY_CHARS) {
      throw new WorkbenchError('INVALID_INPUT', `交接摘要总字数超过 ${MAX_HANDOFF_SUMMARY_CHARS} 字上限，请精简后再确认。`, 400)
    }

    // High-precision structured secret scan Fail-Closed (allows normal architecture terms like "密码/凭据", blocks real keys/tokens).
    assertNoStructuredSecrets(
      `handoff:${draft.id}`,
      rendered,
      '交接摘要命中高置信度敏感凭据或私钥，按 Fail-Closed 红线已阻断确认，请移除敏感内容后重试。',
    )

    const sourceConv = this.store.extensionById('botConversation', draft.sourceConversationId)
    if (!sourceConv) {
      throw new WorkbenchError('NOT_FOUND', '源会话已不存在，无法创建关联交接会话。', 404)
    }

    const now = new Date().toISOString()
    const newConvId = newId()
    const newTitle = body.title?.trim() || `${String(sourceConv.title ?? '会话')}（交接续办）`
    const sourceGuiParsed = conversationGuiControlConfigSchema.safeParse(sourceConv.guiControl)
    const targetOwnerOpts = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', String(sourceConv.ownerId)))
    const inheritedGuiControl = computeHandoffGuiControlConfig(
      sourceGuiParsed.success ? sourceGuiParsed.data : undefined,
      targetOwnerOpts.guiControl,
    )
    const newConv: ModelRow = {
      id: newConvId,
      ownerId: sourceConv.ownerId,
      title: newTitle.slice(0, 256),
      archived: false,
      createdAt: now,
      version: 0,
      runtime: sourceConv.runtime ?? null,
      checkout: sourceConv.checkout ?? null,
      guiControl: inheritedGuiControl,
      draft: {
        version: 0,
        text: '',
        assistantId: null,
        needsRecipient: false,
        reference: null,
        expectedDelivery: [],
      },
      grant: null,
      // Provenance metadata — does NOT lock source S1 from deletion; degrades to safe tombstone if S1 is deleted!
      handoffSource: {
        handoffId: draft.id,
        conversationId: draft.sourceConversationId,
        sourceTitle: draft.sourceTitle,
        sourceRoundCount: draft.sourceRoundCount,
        confirmedAt: now,
      },
      handoffSummary: rendered,
    }

    const catalogRaw = this.store.extensionById('botCatalog', 'main')
    const records: Array<{ kind: string, id: string, payload: ModelRow }> = [
      { kind: 'botConversation', id: newConvId, payload: newConv },
    ]
    // If owner is a channel, update channel.currentId and archive old active channel conversation cleanly
    if (catalogRaw && Array.isArray(catalogRaw.channels)) {
      const channels = catalogRaw.channels as ModelRow[]
      const chIdx = channels.findIndex(c => c.id === sourceConv.ownerId)
      if (chIdx >= 0) {
        const nextChannels = [...channels]
        nextChannels[chIdx] = { ...nextChannels[chIdx]!, currentId: newConvId }
        records.push({
          kind: 'botCatalog',
          id: 'main',
          payload: { ...catalogRaw, version: Number(catalogRaw.version ?? 0) + 1, channels: nextChannels },
        })
      }
    }

    const confirmedDraft: StoredHandoffDraft = {
      ...draft,
      revision: draft.revision + 1,
      status: 'confirmed',
      sections: mergedSections,
      renderedMarkdown: rendered,
      confirmedConversationId: newConvId,
      updatedAt: now,
    }
    records.push({ kind: BOT_HANDOFF_DRAFT_KIND, id: draft.id, payload: confirmedDraft as unknown as ModelRow })
    this.store.commitEffects({ records })
    this.callbacks.onChanged?.()
    return { draft: confirmedDraft, conversation: newConv }
  }

  /**
   * FR-03.3: Generate or validate structured handoff summary for Mandate `clean` revision.
   * Permits human with project `report`, OR `delegatedBy` for their own delegated Mandate with `report` & `assignee`.
   * Strictly excludes controlled `.patch` and raw verifier log artifacts (Wave 2 `origin` isolation).
   */
  async generateForMandateCleanRevision(params: {
    mandateId: string
    deliveryId: string
    projectId: string
    title: string
    safeContextText: string
    manualSections?: Partial<HandoffSixSections>
    actor?: { delegatedBy?: string | null, hasProjectReportPermission?: boolean, isDelegatedAssignee?: boolean }
  }): Promise<StoredHandoffDraft> {
    if (this.callbacks.isStalled?.()) {
      throw new WorkbenchError('SERVICE_STALLED', '工作台异步 I/O 停滞，已阻断 Mandate 交接摘要生成。', 503)
    }
    if (params.actor?.hasProjectReportPermission === false) {
      throw new WorkbenchError('FORBIDDEN', '当前成员缺少该项目 report 权，禁止发起 Mandate 交接摘要。', 403)
    }
    if (params.actor?.delegatedBy && params.actor.isDelegatedAssignee !== true) {
      throw new WorkbenchError('FORBIDDEN', '受托账号仅可对本人受托且具 assignee 资格的 Mandate 发起 clean 交接。', 403)
    }

    const now = new Date().toISOString()
    const draftId = newId()
    if (params.manualSections) {
      const sections = handoffSectionsSchema.parse(params.manualSections)
      const rendered = renderHandoffMarkdown(sections)
      if ([...rendered].length > MAX_HANDOFF_SUMMARY_CHARS) {
        throw new WorkbenchError('INVALID_INPUT', `交接摘要超过 ${MAX_HANDOFF_SUMMARY_CHARS} 字上限。`, 400)
      }
      assertNoStructuredSecrets(`mandate-handoff:${params.mandateId}`, rendered)
      const ready: StoredHandoffDraft = {
        id: draftId,
        revision: 1,
        targetKind: 'mandate',
        sourceConversationId: null,
        sourceMandateId: params.mandateId,
        sourceDeliveryId: params.deliveryId,
        projectId: params.projectId,
        ownerId: null,
        sourceTitle: params.title,
        sourceRoundCount: 0,
        status: 'handoffReady',
        sections,
        renderedMarkdown: rendered,
        hostUsed: 'manual',
        staleReason: null,
        failureReason: null,
        confirmedConversationId: null,
        delegatedBy: params.actor?.delegatedBy ?? null,
        createdAt: now,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, ready as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return ready
    }

    const draft: StoredHandoffDraft = {
      id: draftId,
      revision: 1,
      targetKind: 'mandate',
      sourceConversationId: null,
      sourceMandateId: params.mandateId,
      sourceDeliveryId: params.deliveryId,
      projectId: params.projectId,
      ownerId: null,
      sourceTitle: params.title,
      sourceRoundCount: 0,
      status: 'handoffDrafting',
      sections: {
        goalAndStage: '',
        confirmedDecisions: '',
        filesAndState: '',
        excludedAttempts: '',
        pendingConstraints: '',
        nextSteps: '',
      },
      renderedMarkdown: '',
      hostUsed: null,
      staleReason: null,
      failureReason: null,
      confirmedConversationId: null,
      delegatedBy: params.actor?.delegatedBy ?? null,
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, draft as unknown as ModelRow)
    const controller = new AbortController()
    this.activeControllers.set(draftId, controller)
    try {
      const preferredRuntime = resolvePreferredZeroToolRuntime(this.store, {
        mandateId: params.mandateId,
        deliveryId: params.deliveryId,
        projectId: params.projectId,
      })
      const runner = this.runnerOverride ?? (p => this.defaultModelRunner(p))
      const res = await runner({ sourceTitle: params.title, transcript: params.safeContextText, preferredRuntime, signal: controller.signal })
      const rendered = renderHandoffMarkdown(res.sections).slice(0, MAX_HANDOFF_SUMMARY_CHARS)
      assertNoStructuredSecrets(`mandate-handoff:${params.mandateId}`, rendered)
      const finished: StoredHandoffDraft = {
        ...draft,
        revision: 2,
        status: 'handoffReady',
        sections: res.sections,
        renderedMarkdown: rendered,
        hostUsed: res.host,
        updatedAt: new Date().toISOString(),
      }
      this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, finished as unknown as ModelRow)
      this.callbacks.onChanged?.()
      return finished
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.store.saveExtension(BOT_HANDOFF_DRAFT_KIND, draftId, {
        ...draft,
        revision: 2,
        status: 'failed',
        failureReason: msg,
        updatedAt: new Date().toISOString(),
      } as unknown as ModelRow)
      this.callbacks.onChanged?.()
      throw error
    } finally {
      this.activeControllers.delete(draftId)
    }
  }

  /** Abort all in-flight handoff analysis controllers during graceful server shutdown. */
  close(): void {
    for (const ctrl of this.activeControllers.values()) ctrl.abort()
    this.activeControllers.clear()
    this.activeDraftingByConv.clear()
  }

  /** GAP-06c: Clean up handoff drafts owned by a permanently deleted assistant or channel. */
  deleteByOwner(ownerId: string): number {
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.ownerId === ownerId) {
        this.activeControllers.get(draft.id)?.abort()
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }

  /** GAP-06c: Clean up handoff drafts tied to a permanently deleted source conversation (keeps child S2 safe tombstone!). */
  deleteByConversation(conversationId: string): number {
    let removed = 0
    for (const draft of this.allDrafts()) {
      if (draft.sourceConversationId === conversationId) {
        this.activeControllers.get(draft.id)?.abort()
        this.store.deleteExtension(BOT_HANDOFF_DRAFT_KIND, draft.id)
        removed += 1
      }
    }
    return removed
  }
}
