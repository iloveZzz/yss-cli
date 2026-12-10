import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import {
  buildCategoryADeltaBlock,
  computeContextUsageSnapshot,
  computeStaticBaselineDigest,
  type BotContextSyncService,
  type SeenBaselineItem,
  type SeenSkillItem,
  type StoredConversationSession,
} from './bot-context-sync.js'
import type { BotConversationalSetupService } from './contexts/bot-cognition/index.js'
import type { BotEpisodicLogService } from './contexts/bot-cognition/index.js'
import { formatConfirmedHandoffForPrompt, type BotHandoffService } from './bot-handoff.js'
import type { BotMemoryFactsService } from './contexts/bot-cognition/index.js'
import { matchTopicRecall } from './contexts/bot-cognition/index.js'
import type { BotQueuedNotesService } from './contexts/bot-cognition/index.js'
import { createScopedReadOnlyTools, fenceReferenceBlock } from './contexts/bot-cognition/index.js'
import { formatRepoFactsForPrompt, loadRepoProjectFacts, type RepoFactsBundle } from './contexts/bot-cognition/index.js'
import type { BotSearchService } from './bot-search.js'
import type { BotStructuredInputService } from './contexts/bot-cognition/index.js'
import type { StoredBotWatcher } from './contexts/bot-cognition/index.js'
import {
  getDefaultAgentRuntimeRegistry,
  normalizeActiveAgentHost,
  startEditServer,
  type AgentExtensionPolicy,
  type AgentHostKind,
  type AgentSandboxMode,
  type DshFileWriteEvent,
  type EditServerHandle,
} from './contexts/agent-runtime/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from './kernel/storage/history.js'
import { readJob } from './kernel/storage/local-activities.js'
import {
  BOT_HOME_SELECTION_KIND,
  BotCanvasSnapshotRepository,
  ChatMediaStore,
  prepareModelImagePayload,
  type BotHomeService,
} from './contexts/bot-cognition/index.js'
import {
  userImageAttachmentsSchema,
  type UserImageAttachmentDto,
} from './protocol/contracts/bot-media.js'
import type { LocalBots } from './local-bots.js'
import {
  computeBotFolderScope,
  discoverAssistantSkillsWithContent,
  MAX_SKILL_FILE_BYTES,
  parseBotAssistantOptions,
  proposeMemoryCandidate,
  type BotFolderScope,
  type DiscoveredBotSkill,
  type LocalBotsAdmin,
} from './contexts/bot-cognition/index.js'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { composerReferences } from './protocol/contracts/bot-composer.js'
import { limitBotPermission, type BotPermission } from './protocol/contracts/bot-access.js'
import {
  conversationGuiControlConfigSchema,
  type EffectiveGuiControlPolicy,
} from './protocol/contracts/gui-control.js'
import {
  buildBuiltinGuiGuidance,
  deriveDefaultConversationGuiControlConfig,
  inspectWordDocument,
  isPathInsideSensitiveHomeDir,
  isSuppressedExternalCuaSkill,
  resolveEffectiveGuiControlPolicy,
  sanitizeWordOutputName,
  writeWordDocument,
  type GuiApprovalDecision,
  type GuiApprovalRequestPayload,
  type GuiControlService,
  type GuiRoundBroker,
} from './contexts/execution-sandbox/index.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, type BotHomeMap, type Workbench } from './contexts/spec-governance/index.js'

const BOT_CATALOG_KIND = 'botCatalog'
const BOT_CONVERSATION_KIND = 'botConversation'
const BOT_OPTIONS_KIND = 'botAssistantOptions'
const BOT_EVIDENCE_KIND = 'botEvidence'
const BOT_SESSION_KIND = 'botConversationSession'
const BOT_FIRST_RUN_SHAPING_KIND = 'botFirstRunShaping'
import {
  asArray,
  asObject,
  BotAutoTitleService,
  composeBotPrompt,
  decodePreview,
  inputSchema,
  PREVIEW_BYTES,
  PROFILE_INSTRUCTIONS,
  sendSchema,
  type FileDiffRecord,
} from './contexts/bot-cognition/index.js'
import { buildBotRoundTrace } from './contexts/bot-cognition/index.js'

function selectionKey(items: readonly ModelRow[]): string {
  return JSON.stringify(items.map(item => [item.kind, item.id, item.kind === 'skill' ? item.fingerprint : null]))
}

function resolveSelectedSkill(
  reference: { id: string, name: string, fingerprint: string },
  skills: readonly DiscoveredBotSkill[],
): DiscoveredBotSkill {
  if (isSuppressedExternalCuaSkill(reference.name) || isSuppressedExternalCuaSkill(reference.id.split('/').pop() ?? reference.id)) {
    throw new WorkbenchError(
      'CONFLICT',
      `外部技能「${reference.name}」已由工作台内置受控桌面控制纪律接管，请从草稿移除该技能引用后再发送。`,
      409,
    )
  }
  const skill = skills.find(row => row.id === reference.id && row.fingerprint === reference.fingerprint && row.selectable)
  if (!skill) {
    throw new WorkbenchError('CONFLICT', `技能「${reference.name}」的版本或可用范围已变化，请从草稿移除并重新选择。`, 409)
  }
  return skill
}

function inferModelSupportsVision(model: { provider: string, id: string } | null): boolean {
  if (!model) return true
  const id = model.id.toLowerCase()
  // Known text-only reasoning/chat models
  if (
    id.includes('deepseek-reasoner') ||
    id.includes('deepseek-chat') ||
    id.includes('deepseek-r1') ||
    id === 'o1-mini' ||
    id === 'o3-mini' ||
    id.includes('text-only')
  ) {
    return false
  }
  return true
}

interface ActiveRun {
  jobId: string
  conversationId: string
  controller: AbortController
  promise: Promise<void>
  diffs: Map<string, FileDiffRecord>
  waiters: Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void }>
}

export class BotRoundsService {
  private readonly pendingAccepts = new Map<string, string>()
  private readonly activeJobs = new Map<string, ActiveRun>()
  private closing = false
  private memoryFacts?: BotMemoryFactsService
  private queuedNotes?: BotQueuedNotesService
  private conversationalSetup?: BotConversationalSetupService
  private structuredInputs?: BotStructuredInputService
  private contextSync?: BotContextSyncService
  private episodicLog?: BotEpisodicLogService
  private handoff?: BotHandoffService
  private botSearch?: BotSearchService
  private home?: BotHomeService
  private guiControl?: GuiControlService
  private chatMedia?: ChatMediaStore
  private readonly autoTitle: BotAutoTitleService

  setHomeWorkspace(service: BotHomeService): void {
    this.home = service
  }

  setGuiControl(service: GuiControlService): void {
    this.guiControl = service
  }

  setChatMedia(service: ChatMediaStore): void {
    this.chatMedia = service
  }

  /** Full concurrency lock check across all running/waiting/pending/queued Bot rounds (FR-06.2). */
  hasAnyInFlightBotActivity(): { busy: boolean, reason?: string } {
    if (this.pendingAccepts.size > 0) {
      return { busy: true, reason: '存在受理核对中的 Bot 任务请求，请稍后再清理。' }
    }
    if (this.activeJobs.size > 0) {
      return { busy: true, reason: '存在正在运行的 Bot 对话轮次，请待结束后再清理。' }
    }
    if (this.chatMedia && this.chatMedia.activeUploadCount > 0) {
      return { busy: true, reason: '存在正在上传的对话图片，请待上传完成后再清理。' }
    }
    const jobs = this.store.extensionRows('job')
    for (const row of jobs) {
      const rec = recordedJob(row)
      if (rec.kind !== 'botRound') continue
      const st = String(rec.status ?? '')
      if (!terminalJobStatus(st)) {
        return { busy: true, reason: `存在未结束的 Bot 轮次（状态：${st}），请待结束后再清理。` }
      }
    }
    return { busy: false }
  }

  async homeWorkspace(conversationId: string, preferredHome?: string) {
    const id = identifier.parse(conversationId)
    const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
    const catalog = this.store.extensionById(BOT_CATALOG_KIND, 'main')
    if (!conv || !this.home || !asArray(catalog?.assistants).some(a => a.id === conv.ownerId && !a.archived)) return null
    const assistant = asArray(catalog?.assistants).find(a => a.id === conv.ownerId)
    const host = normalizeActiveAgentHost(asObject(conv.runtime ?? asObject(assistant?.settings).runtime).host)
    if (!host || !getDefaultAgentRuntimeRegistry().get(host)?.supportsHomeWorkspace) return null
    const maps = await this.home.discover(conv, preferredHome)
    return maps.length ? this.home.preview(conv, maps) : null
  }

  /** Resolves deterministic Home root & mounted member worktrees for controlled workspace image reading (FR-03.1.1). */
  async homeWorkspaceImageRoots(conversationId: string): Promise<{
    root: string | null
    members: Array<{ key: string, path: string | null, allowedDirs: string[], status: 'available' | 'readonly' | 'blocked' | 'ambiguous' }>
  } | null> {
    const id = identifier.parse(conversationId)
    const conv = this.store.extensionById(BOT_CONVERSATION_KIND, id)
    const catalog = this.store.extensionById(BOT_CATALOG_KIND, 'main')
    if (!conv || !this.home || !asArray(catalog?.assistants).some(a => a.id === conv.ownerId && !a.archived)) return null
    const assistant = asArray(catalog?.assistants).find(a => a.id === conv.ownerId)
    const host = normalizeActiveAgentHost(asObject(conv.runtime ?? asObject(assistant?.settings).runtime).host)
    if (!host || !getDefaultAgentRuntimeRegistry().get(host)?.supportsHomeWorkspace) return null
    const maps = await this.home.discover(conv)
    if (!maps.length) return null
    const map = maps[0]!
    const options = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, String(conv.ownerId)))
    const snapshot = asObject(this.store.extensionById(BOT_HOME_SELECTION_KIND, id))
    const selectedWorktrees = asObject(snapshot.worktrees)
    const members = map.members.map(member => {
      if (member.reason) {
        return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
      }
      const selectedRoot = typeof selectedWorktrees[member.key] === 'string' ? String(selectedWorktrees[member.key]) : null
      const chosen = selectedRoot
        ? member.choices.find(c => c.root === selectedRoot)
        : member.choices.length === 1
          ? member.choices[0]
          : undefined
      if (!chosen) {
        return { key: member.key, path: null, allowedDirs: [], status: member.choices.length > 1 ? 'ambiguous' as const : 'blocked' as const }
      }
      if (chosen.active === false) {
        return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
      }
      const folder = computeBotFolderScope(options, chosen.projectId ?? '', chosen.root)
      if (folder.mode === 'blocked' || folder.reason) {
        return { key: member.key, path: null, allowedDirs: [], status: 'blocked' as const }
      }
      const allowedDirs = folder.mode === 'selected' ? Object.keys(folder.directories) : []
      return {
        key: member.key,
        path: chosen.root,
        allowedDirs,
        status: member.readOnly ? 'readonly' as const : 'available' as const,
      }
    })
    return { root: map.root, members }
  }
  private projectWriteClaimAcquirer?: (
    rootPath: string,
    title: string,
  ) => Promise<{ release: () => void }> | { release: () => void }

  constructor(
    private readonly workbench: Workbench,
    private readonly bots: LocalBots,
    private readonly admin: LocalBotsAdmin,
    private readonly onChanged?: () => void,
    private readonly onCancelDelivery?: (jobId: string) => ModelRow | null,
  ) {
    this.autoTitle = new BotAutoTitleService(this.workbench.store, this.onChanged)
  }

  setMemoryFacts(service: BotMemoryFactsService): void {
    this.memoryFacts = service
  }

  setQueuedNotes(service: BotQueuedNotesService): void {
    this.queuedNotes = service
  }

  setConversationalSetup(service: BotConversationalSetupService): void {
    this.conversationalSetup = service
  }

  setStructuredInputs(service: BotStructuredInputService): void {
    this.structuredInputs = service
  }

  setContextSync(service: BotContextSyncService): void {
    this.contextSync = service
  }

  setEpisodicLog(service: BotEpisodicLogService): void {
    this.episodicLog = service
  }

  setHandoff(service: BotHandoffService): void {
    this.handoff = service
  }

  setBotSearch(service: BotSearchService): void {
    this.botSearch = service
  }

  /** FR-04.2: Compute explicit first-run shaping state for an assistant's solo chats (`eligible` | `shaping` | `completed`). */
  getFirstRunShapingState(assistantId: string): 'eligible' | 'shaping' | 'completed' {
    const stored = this.store.extensionById(BOT_FIRST_RUN_SHAPING_KIND, assistantId)
    if (stored?.state === 'completed') return 'completed'
    const catalogRaw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
    const assistant = asArray(catalogRaw?.assistants).find(a => String(a.id) === assistantId)
    if (!assistant) return 'completed'
    const instruction = String(asObject(assistant.settings).instruction ?? '').trim()
    if (instruction.length > 0) return 'completed'
    if (stored?.state === 'shaping') return 'shaping'
    // Check if assistant already has any completed solo chat round
    const soloConvIds = new Set(
      this.store.extensionRows(BOT_CONVERSATION_KIND)
        .filter(c => String(c.ownerId) === assistantId)
        .map(c => String(c.id)),
    )
    for (const row of this.store.extensionRows('job')) {
      const rec = recordedJob(row)
      if (rec.kind !== 'botRound') continue
      const bot = asObject(rec.bot)
      if (bot.delivery || typeof bot.conversationId !== 'string') continue
      if (soloConvIds.has(bot.conversationId) && rec.status === 'completed') return 'completed'
    }
    return 'eligible'
  }

  /** FR-03.3 / FR-06.1: True if assistant has ANY non-terminal in-flight round across solo chats, channels, or engineering deliveries/Mandates. */
  hasAssistantInFlight(assistantId: string): boolean {
    for (const [, convId] of this.pendingAccepts) {
      const conv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
      if (conv && (String(conv.ownerId) === assistantId || String(asObject(conv.draft).assistantId ?? '') === assistantId)) {
        return true
      }
    }
    for (const run of this.activeJobs.values()) {
      const jobRow = this.store.extensionById('job', run.jobId)
      if (jobRow && String(asObject(recordedJob(jobRow).bot).assistantId ?? '') === assistantId) return true
    }
    for (const row of this.store.extensionRows('job')) {
      const rec = recordedJob(row)
      if (terminalJobStatus(String(rec.status ?? ''))) continue
      const bot = asObject(rec.bot)
      if (String(bot.assistantId ?? '') === assistantId) return true
      // Also check delivery/mandate rounds referencing this assistant
      if (bot.delivery && String(asObject(bot.delivery).assistantId ?? '') === assistantId) return true
    }
    return false
  }

  /** FR-03.3 / FR-06.1: True ONLY if this channel's own conversations have a non-terminal in-flight round. */
  hasChannelInFlight(channelId: string): boolean {
    const channelConvIds = new Set(
      this.store.extensionRows(BOT_CONVERSATION_KIND)
        .filter(c => String(c.ownerId) === channelId)
        .map(c => String(c.id)),
    )
    for (const cid of channelConvIds) {
      if (this.isConversationBusy(cid)) return true
    }
    return false
  }

  /** FR-02.3 / FR-03.2: True whenever conversation has an active, pending-accept, waiting-input, or handoff-drafting round. */
  isConversationBusy(conversationId: string): boolean {
    if (this.handoff?.isDraftingForConversation(conversationId)) return true
    for (const cid of this.pendingAccepts.values()) {
      if (cid === conversationId) return true
    }
    for (const run of this.activeJobs.values()) {
      if (run.conversationId === conversationId) return true
    }
    for (const row of this.store.extensionRows('job')) {
      const rec = recordedJob(row)
      if (rec.kind !== 'botRound') continue
      const bot = asObject(rec.bot)
      if (bot.delivery || bot.conversationId !== conversationId) continue
      if (!terminalJobStatus(String(rec.status ?? ''))) return true
    }
    return false
  }

  setProjectWriteClaimAcquirer(
    acquirer: (rootPath: string, title: string) => Promise<{ release: () => void }> | { release: () => void },
  ): void {
    this.projectWriteClaimAcquirer = acquirer
  }

  private get store(): WorkbenchStore {
    return this.workbench.store
  }

  /** Whether a round submission for `conversationId` + `requestId` is currently accepting before persistence. */
  isPendingRequest(conversationId: string, requestId: string): boolean {
    return this.pendingAccepts.get(requestId) === conversationId
  }

  isAcceptingRequest(requestId: string): boolean {
    return this.pendingAccepts.has(requestId)
  }

  pendingInputIds(jobId: string): string[] {
    return [...(this.activeJobs.get(jobId)?.waiters.keys() ?? [])]
  }

  /** Reconcile stale running normal Bot rounds after process restart and clear leftover temp CWDs. */
  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const row of this.store.extensionRows('job')) {
      const rec = recordedJob(row)
      if (rec.kind !== 'botRound') continue
      const bot = asObject(rec.bot)
      if (bot.delivery) continue
      if (terminalJobStatus(String(rec.status ?? ''))) continue
      const jobId = String(rec.id)
      this.structuredInputs?.expireForJob(jobId, 'service_cold_restart')
      const approval = asObject(bot.writeApproval)
      const pendingApproval = approval.status === 'pending' || approval.status === 'checking'
      const nextJob: ModelRow = {
        ...rec,
        ...(pendingApproval ? { bot: { ...bot, writeApproval: { ...approval, status: 'invalidated', message: '工作台已重启，原写入请求失效。' } } } : {}),
        status: 'interrupted',
        updatedAt: now,
        error: { code: 'INTERRUPTED', message: '工作台重启，本轮执行已中断。' },
      }
      const hasEvidence = Boolean(this.store.extensionById(BOT_EVIDENCE_KIND, jobId))
      this.store.commitEffects({
        records: [
          { kind: 'job', id: jobId, payload: encodeDshRecord('job', nextJob) },
          ...(!hasEvidence
            ? [{ kind: BOT_EVIDENCE_KIND, id: jobId, payload: { captured: false, files: [] } }]
            : []),
        ],
        events: [
          {
            jobId,
            kind: 'finished',
            payload: { status: 'interrupted', error: { code: 'INTERRUPTED' } },
            createdAt: now,
          },
        ],
      })
      const convId = typeof bot.conversationId === 'string' ? bot.conversationId : ''
      if (convId) {
        const partialReply = this.readFullRoundAgentText(jobId)
        if (partialReply) {
          new BotCanvasSnapshotRepository(this.store).recordRoundCanvases({
            conversationId: convId,
            roundId: jobId,
            roundIndex: typeof bot.roundIndex === 'number' ? bot.roundIndex : 0,
            rawPrompt: String(bot.prompt ?? ''),
            replyText: partialReply,
            assistantId: String(bot.assistantId ?? ''),
            assistantName: String(bot.assistantName ?? '助手'),
            createdAt: now,
          })
        }
      }
    }
    const tmpCwdRoot = join(this.store.directory, 'tmp', 'bot-cwd')
    if (existsSync(tmpCwdRoot)) {
      rmSync(tmpCwdRoot, { recursive: true, force: true })
    }
    const tmpTitleRoot = join(this.store.directory, 'tmp', 'bot-auto-title')
    if (existsSync(tmpTitleRoot)) {
      rmSync(tmpTitleRoot, { recursive: true, force: true })
    }
  }

  /** Abort active Bot rounds and wait briefly for temp workspaces and edit servers to close cleanly. */
  async close(): Promise<void> {
    this.closing = true
    this.autoTitle.close()
    const runs = [...this.activeJobs.values()]
    for (const run of runs) {
      for (const [, waiter] of run.waiters) {
        waiter.reject(new WorkbenchError('CANCELED', '工作台正在关闭。', 409))
      }
      run.waiters.clear()
      run.controller.abort()
    }
    await this.home?.close()
    if (runs.length) {
      await Promise.race([
        Promise.allSettled(runs.map(r => r.promise)),
        new Promise<void>(resolve => setTimeout(resolve, 2500)),
      ])
    }
  }

  private readLatestAgentText(jobId: string): string {
    let cursor = 0
    let latest = ''
    let streamingId: unknown
    let streaming = ''
    for (;;) {
      const page = this.store.jobEvents(jobId, cursor)
      for (const evt of page.items) {
        if (evt.kind === 'item/agentMessage/delta') {
          const payload = asObject(evt.payload)
          if (typeof payload.delta !== 'string') continue
          if (streamingId !== payload.itemId) streaming = ''
          streamingId = payload.itemId
          streaming = (streaming + payload.delta).slice(0, 4000)
        } else if (evt.kind === 'item/completed') {
          const payload = asObject(evt.payload)
          const item = asObject(payload.item)
          if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
            latest = item.text.trim().slice(0, 4000)
            streaming = ''
          }
        }
      }
      if (!page.hasMore || page.items.length === 0) break
      cursor = page.nextAfter
    }
    return streaming.trim() || latest
  }

  /** Read full agent reply text for a round (up to 2 MB, never truncated at 4000 chars) for canvas snapshot extraction. */
  private readFullRoundAgentText(jobId: string): string {
    const MAX_ROUND_TEXT_CHARS = 2 * 1024 * 1024
    let cursor = 0
    const completedParts: string[] = []
    let streamingId: unknown
    let streaming = ''
    let totalChars = 0

    for (;;) {
      const page = this.store.jobEvents(jobId, cursor)
      for (const evt of page.items) {
        if (evt.kind === 'item/agentMessage/delta') {
          const payload = asObject(evt.payload)
          if (typeof payload.delta !== 'string') continue
          if (streamingId !== payload.itemId) streaming = ''
          streamingId = payload.itemId
          if (totalChars + streaming.length < MAX_ROUND_TEXT_CHARS) {
            streaming += payload.delta.slice(0, Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars - streaming.length))
          }
        } else if (evt.kind === 'item/completed') {
          const payload = asObject(evt.payload)
          const item = asObject(payload.item)
          if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
            const remaining = Math.max(0, MAX_ROUND_TEXT_CHARS - totalChars)
            if (remaining > 0) {
              const chunk = item.text.slice(0, remaining)
              completedParts.push(chunk)
              totalChars += chunk.length
            }
            streaming = ''
            streamingId = undefined
          }
        }
      }
      if (!page.hasMore || page.items.length === 0) break
      cursor = page.nextAfter
    }

    if (streaming.trim()) completedParts.push(streaming)
    return completedParts.join('\n\n')
  }

  private resolveReferenceExcerpt(conversationId: string, draft: ModelRow): string | null {
    const ref = draft.reference && typeof draft.reference === 'object' && !Array.isArray(draft.reference)
      ? (draft.reference as ModelRow)
      : null
    if (!ref || typeof ref.roundId !== 'string') return null
    const { rounds } = this.bots.conversation(conversationId)
    const targetRound = rounds.find(r => r.id === ref.roundId)
    if (!targetRound) return null
    const lastAgentText = this.readLatestAgentText(String(targetRound.id))
    if (ref.kind !== 'conclusion') return lastAgentText || null

    const bot = asObject(targetRound.bot)
    const evidence = this.store.extensionById(BOT_EVIDENCE_KIND, String(targetRound.id))
    const changeCount = evidence?.changeCount
    const writes = bot.edit === false
      ? '原轮为只读。'
      : evidence?.captured === true && typeof changeCount === 'number'
        ? `记录到 ${changeCount} 项受控文件变更。核对当前检出后再决定后续动作。`
        : '原轮写入证据不完整，需在现有权限内核对。'
    const status = String(targetRound.status ?? '')
    const errorCode = asObject(targetRound.error).code
    const reason = typeof errorCode === 'string' && /^[A-Z_]{1,48}$/.test(errorCode) ? ` · 原因 ${errorCode}` : ''
    const botImages = Array.isArray(bot.images) ? bot.images : []
    const origPromptText = String(bot.prompt ?? '').trim()
    const promptSummary = origPromptText
      ? (botImages.length > 0 ? `${origPromptText.slice(0, 1750)}\n[原轮附带 ${botImages.length} 张图片]` : origPromptText.slice(0, 1800))
      : (botImages.length > 0 ? `[原轮附带 ${botImages.length} 张图片]` : '')
    return [
      `原轮 ${ref.roundId} · 状态 ${status}${reason}`,
      `文件依据：${writes}`,
      `原任务：${promptSummary}`,
      lastAgentText ? `已保留的回复（节选）：\n${lastAgentText.slice(0, 2200)}` : '原轮没有已保存的助手回复。',
    ].join('\n')
  }

  private resolvePriorTurns(conversationId: string): Array<{ assistantName: string, prompt: string, reply: string }> {
    const { rounds } = this.bots.conversation(conversationId)
    return rounds.slice(-6).map((round) => {
      const bot = asObject(round.bot)
      const rawPrompt = String(bot.prompt ?? '').trim()
      const imgCount = Array.isArray(bot.images) ? bot.images.length : 0
      const promptWithMediaNote = imgCount > 0
        ? (rawPrompt ? `${rawPrompt}\n[用户在该轮附带 ${imgCount} 张图片]` : `[用户在该轮附带 ${imgCount} 张图片]`)
        : rawPrompt
      return {
        assistantName: String(bot.assistantName ?? bot.assistantId ?? '助手'),
        prompt: promptWithMediaNote,
        reply: this.readLatestAgentText(String(round.id)).slice(0, 2000),
      }
    })
  }

  /** Accept and dispatch a normal Bot conversation turn (`POST /api/bots/:id/rounds`). */
  async start(conversationId: string, body: unknown, internal?: { fromQueuedNote?: boolean, homeOwner?: boolean, externalRequest?: boolean }): Promise<ModelRow> {
    if (this.closing) {
      throw new WorkbenchError('CONFLICT', '工作台正在关闭，暂不受理新任务。', 409)
    }
    const convId = opaqueId.parse(conversationId)
    const parsed = sendSchema.parse(body)
    const fromQueuedNote = internal?.fromQueuedNote === true
    const externalRequest = internal?.externalRequest === true
    const usesDesktopDraft = !externalRequest && !fromQueuedNote
    if (!externalRequest && this.store.extensionById('botExternalRequest', parsed.requestId)) {
      throw new WorkbenchError('CONFLICT', '请求标识已用于外部 Bot 交办。', 409, { reason: 'requestMismatch' })
    }
    if (fromQueuedNote && parsed.grantId !== null) {
      throw new WorkbenchError('FORBIDDEN', '队列补充轮次必须严格只读，严禁继承或携带编辑授权。', 403)
    }
    const trimmedPrompt = parsed.prompt.trim()
    const requestedReferences = parsed.composerReferences ?? []
    const requestedSelection = selectionKey(requestedReferences)
    const requestedImages = usesDesktopDraft ? (parsed.images ?? []) : []
    const requestedImageKey = requestedImages.map(i => i.mediaId).join(',')
    const replay = (stored: ModelRow) => {
      const rec = recordedJob(stored)
      const bot = asObject(rec.bot)
      const storedImgKey = Array.isArray(bot.images)
        ? bot.images.map(i => (i && typeof i === 'object' ? String((i as Record<string, unknown>).mediaId ?? '') : '')).filter(Boolean).join(',')
        : ''
      if (
        rec.kind === 'botRound'
        && (bot.submissionSource === 'cli') === externalRequest
        && bot.conversationId === convId
        && bot.assistantId === parsed.assistantId
        && bot.prompt === trimmedPrompt
        && storedImgKey === requestedImageKey
        && (bot.grantId ?? null) === parsed.grantId
        && bot.preferredHomeId === parsed.homeId
        && selectionKey(asArray(bot.composerReferences)) === requestedSelection
        && ((!requestedReferences.length && !requestedImages.length) || bot.draftVersion === parsed.draftVersion)
      ) {
        return rec
      }
      throw new WorkbenchError('CONFLICT', '请求标识已用于不同的 Bot 任务。', 409)
    }
    const existing = this.store.jobByRequest(parsed.requestId)
    if (existing) return replay(existing)
    const pendingConversation = this.pendingAccepts.get(parsed.requestId)
    if (pendingConversation === convId) {
      throw new WorkbenchError('CONFLICT', '原请求仍在核对受理结果。', 409, { botRequestPending: 'true' })
    }
    if (pendingConversation) {
      throw new WorkbenchError('CONFLICT', '请求标识已用于其他 Bot 会话。', 409)
    }

    this.pendingAccepts.set(parsed.requestId, convId)
    try {
      return await this.admin.runWithConversationLock(convId, parsed.assistantId, async () => {
        const raced = this.store.jobByRequest(parsed.requestId)
        if (raced) {
          return replay(raced)
        }

        const conv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
        if (!conv) throw new WorkbenchError('NOT_FOUND', 'Bot 会话不存在。', 404)
        const catalogRaw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
        const assistants = asArray(catalogRaw?.assistants)
        const channels = asArray(catalogRaw?.channels)
        const owner = [...assistants, ...channels].find(row => row.id === conv.ownerId)
        if (owner?.archived === true) {
          throw new WorkbenchError('CONFLICT', '对象已归档，只能回看历史。', 409)
        }
        if (conv.archived === true) {
          throw new WorkbenchError('CONFLICT', '历史对话只读。', 409)
        }
        if (this.contextSync?.isConversationInvalidated(convId)) {
          throw new WorkbenchError('FORBIDDEN', '原会话因安全撤回或敏感配置变更已失效，请新建干净会话继续。', 403)
        }
        if (this.handoff?.isDraftingForConversation(convId)) {
          throw new WorkbenchError('CONFLICT', '当前正在生成结构化交接摘要，请等待完成或停止后再继续。', 409)
        }

        const convVersion = typeof conv.version === 'number' ? conv.version : 0
        if (convVersion !== parsed.version) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409)
        }

        const view = this.bots.conversation(convId)
        const rounds = view.rounds
        if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
          throw new WorkbenchError('CONFLICT', '当前仍有未结束的执行轮次。', 409, { reason: 'conversationBusy' })
        }

        const rawDraft = usesDesktopDraft ? asObject(conv.draft) : {}
        const pickedReferences = fromQueuedNote ? [] : composerReferences.parse(rawDraft.composerReferences ?? [])
        const draftImagesParsed = usesDesktopDraft
          ? userImageAttachmentsSchema.safeParse(rawDraft.images ?? [])
          : { success: true as const, data: [] as UserImageAttachmentDto[] }
        const pickedImages: UserImageAttachmentDto[] = draftImagesParsed.success ? draftImagesParsed.data : []
        if (!trimmedPrompt && !pickedReferences.some(item => item.kind === 'skill') && pickedImages.length === 0) {
          throw new WorkbenchError('INVALID_INPUT', '请输入任务描述、附带图片或选择本轮技能。')
        }
        if (usesDesktopDraft) {
          if (Number(rawDraft.version ?? 0) !== parsed.draftVersion) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
          }
          if (rounds.some(round => asObject(round.bot).draftVersion === parsed.draftVersion)) {
            throw new WorkbenchError('CONFLICT', '这份草稿已发送，请查看原轮或保存新草稿。', 409)
          }
          if (String(rawDraft.text ?? '').trim() !== trimmedPrompt) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
          }
          if (selectionKey(pickedReferences) !== requestedSelection) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿中的技能或助手引用已变化，请重新核对后发送。', 409)
          }
          if (pickedImages.map(i => i.mediaId).join(',') !== requestedImageKey) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿中的图片附件已变化，请重新核对后发送。', 409)
          }
          if (rawDraft.needsRecipient === true) {
            throw new WorkbenchError('CONFLICT', '点名助手已移出过，请重新选择接手助手。', 409)
          }
        }

        const channel = channels.find(c => c.id === conv.ownerId)
        if (channel && pickedReferences.some(item => item.kind === 'assistant')) {
          throw new WorkbenchError('CONFLICT', '频道请通过成员选择器指定接手助手。', 409)
        }
        let assistant: ModelRow | undefined
        if (channel) {
          const chSettings = asObject(channel.settings)
          const members = Array.isArray(chSettings.memberIds) ? chSettings.memberIds.map(String) : []
          if (!members.includes(parsed.assistantId)) {
            throw new WorkbenchError('CONFLICT', '所选助手不在当前频道成员中。', 409)
          }
          assistant = assistants.find(a => a.id === parsed.assistantId && a.archived !== true)
        } else {
          if (parsed.assistantId !== conv.ownerId) {
            throw new WorkbenchError('INVALID_INPUT', '助手与当前会话所属对象不一致。')
          }
          assistant = assistants.find(a => a.id === conv.ownerId && a.archived !== true)
        }
        if (!assistant) {
          throw new WorkbenchError('CONFLICT', '接手助手不存在或已归档。', 409)
        }

        const assistantSettings = asObject(assistant.settings)
        const runtime = asObject(conv.runtime ?? assistantSettings.runtime)
        const host = normalizeActiveAgentHost(runtime.host)
        if (!host) {
          throw new WorkbenchError('NOT_IMPLEMENTED', `暂不支持宿主：${String(runtime.host ?? 'unknown')}`, 501)
        }
        const rawModel = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
          ? (runtime.model as { provider?: unknown, id?: unknown })
          : null
        const requestedModel = rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
          ? { provider: rawModel.provider, id: rawModel.id }
          : null
        const runtimeRegistry = getDefaultAgentRuntimeRegistry()
        if (runtimeRegistry.requiresExplicitModel(host) && !requestedModel) {
          const hostName = runtimeRegistry.get(host)?.displayName ?? host
          throw new WorkbenchError('INVALID_INPUT', `请先为 ${hostName} 助手手动选择模型后再发送。`, 400)
        }
        const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null

        const options = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, parsed.assistantId))

        if (parsed.grantId) {
          throw new WorkbenchError('CONFLICT', '旧编辑授权已失效。请重新核对运行设置后发送。', 409)
        }
        let checkoutSnapshot: Awaited<ReturnType<LocalBotsAdmin['checkout']>> | null = null
        let folderScope: BotFolderScope | null = null
        const storedCheckout = asObject(conv.checkout)
        const homeMaps = !channel && !fromQueuedNote && getDefaultAgentRuntimeRegistry().get(host)?.supportsHomeWorkspace && internal?.homeOwner && this.home
          ? await this.home.discover(conv, parsed.homeId) : []
        const useHome = homeMaps.length > 0
        if (conv.unavailableProject && !useHome) {
          throw new WorkbenchError('CONFLICT', '默认绑定项目已失效，请在运行设置中重新选择项目。', 409)
        }

        if (channel && typeof storedCheckout.projectId !== 'string') {
          throw new WorkbenchError('CONFLICT', rounds.length
            ? '本会话没有绑定项目。请新建会话并绑定项目后发送，原历史和草稿已保留。'
            : '请在运行设置绑定项目后发送，原草稿已保留。', 409)
        }
        if (typeof storedCheckout.projectId === 'string') {
          try {
            checkoutSnapshot = await this.admin.checkout(storedCheckout.projectId)
            folderScope = computeBotFolderScope(options, checkoutSnapshot.projectId, checkoutSnapshot.path)
          } catch (error) {
            if (!useHome) throw error
          }
        }

        const accessMode = useHome || (!fromQueuedNote && checkoutSnapshot && !folderScope?.reason)
          ? limitBotPermission(conv.permission, options.permission) : 'readOnly'
        const edit = accessMode === 'fullAccess'
        const needsUpfrontWriteClaim = !useHome && edit
        const checkoutRoot = checkoutSnapshot?.path ?? null
        if (!useHome && accessMode !== 'readOnly' && checkoutSnapshot && !(
          storedCheckout.identity
            ? storedCheckout.identity === checkoutSnapshot.identity
            : storedCheckout.path === checkoutSnapshot.path && storedCheckout.branch === checkoutSnapshot.branch &&
              storedCheckout.head === checkoutSnapshot.head && storedCheckout.digest === checkoutSnapshot.digest
        )) {
          throw new WorkbenchError('CONFLICT', '项目检出已变化，请在运行设置中核对并采用当前检出。', 409)
        }

        // FR-01.2 & Q10: Solo inherits conversation sandboxMode; Channel takes stricter of channel vs taking-over assistant.
        // Never force OS sandbox unless explicitly designated by user/assistant (including Home workspaces).
        const convSandboxMode: AgentSandboxMode = conv.sandboxMode === 'required' ? 'required' : 'off'
        const sandboxMode: AgentSandboxMode = convSandboxMode === 'required' || (channel && options.defaultSandbox)
          ? 'required' : 'off'
        const sandboxTriggerSource: 'none' | 'session' | 'channel' | 'assistant' = sandboxMode === 'off'
          ? 'none'
          : channel
            ? (convSandboxMode === 'required' ? 'channel' : 'assistant')
            : 'session'

        // FR-01.3, FR-02, Q6 & Q9: Compute extension policy & workingDir from final dynamically resolved effective permission.
        const homeRoot = useHome ? (homeMaps[0]?.root ?? null) : null
        const effectiveRoot = checkoutRoot ?? homeRoot
        const hasValidCheckout = Boolean((checkoutSnapshot && checkoutRoot && !folderScope?.reason && folderScope?.mode !== 'blocked') || homeRoot)
        let extensionPolicy: AgentExtensionPolicy = 'readonly_only'
        let extensionSkipReason: string | null = null
        let workingDir: string | null = null
        if (sandboxMode === 'required') {
          extensionPolicy = 'none'
          extensionSkipReason = 'sandbox_mode'
          workingDir = null
        } else if (!checkoutSnapshot && !useHome) {
          extensionPolicy = 'readonly_only'
          extensionSkipReason = 'standalone'
          workingDir = null
        } else if (!useHome && (folderScope?.mode === 'blocked' || folderScope?.reason)) {
          extensionPolicy = 'readonly_only'
          extensionSkipReason = 'folder_blocked'
          workingDir = null
        } else if (fromQueuedNote) {
          extensionPolicy = 'readonly_only'
          extensionSkipReason = 'queued_note_readonly'
          workingDir = effectiveRoot
        } else if (accessMode === 'readOnly') {
          extensionPolicy = 'readonly_only'
          extensionSkipReason = conv.permission === 'fullAccess' && options.permission !== 'fullAccess'
            ? 'assistant_ceiling'
            : 'read_only'
          workingDir = effectiveRoot
        } else if (accessMode === 'requestEdit') {
          extensionPolicy = 'readonly_only'
          extensionSkipReason = conv.permission === 'fullAccess' && options.permission !== 'fullAccess'
            ? 'assistant_ceiling'
            : 'request_edit'
          workingDir = effectiveRoot
        } else if (folderScope?.mode === 'selected') {
          // Q9: Explicit restricted directory rules skip potential write extensions even under fullAccess.
          extensionPolicy = 'readonly_only'
          extensionSkipReason = 'restricted_directory'
          workingDir = effectiveRoot
        } else {
          extensionPolicy = 'full'
          extensionSkipReason = null
          workingDir = effectiveRoot
        }

        const registry = getDefaultAgentRuntimeRegistry()
        const probe = await registry.probe(host, {
          dataDir: this.store.directory,
          selectedModel: requestedModel,
        })
        if (!probe.status.available) {
          throw new WorkbenchError('NOT_READY', probe.status.message || `${registry.displayName(host)} 宿主当前不可用。`, 503)
        }
        if (sandboxMode === 'required' && !registry.isIsolatedReady(host, probe, { sandboxMode: 'required' })) {
          throw new WorkbenchError(
            'NOT_READY',
            probe.status.sandboxMessage || '当前宿主平台不支持特别指定的 OS 安全沙箱隔离。',
            503,
          )
        }
        const actualModel = probe.status.model
        const matchedModelSpec = actualModel
          ? probe.models.find(m => m.provider === actualModel.provider && m.id === actualModel.id) ?? null
          : null
        const resolvedModelVision: 'supported' | 'text_only' | 'unknown' =
          matchedModelSpec?.vision
          ?? (actualModel && !inferModelSupportsVision(actualModel) ? 'text_only' : 'unknown')

        // FR-01.2: Pre-dispatch hard block when user actively attaches images on unsupported host or non-vision model (preserves draft & images!).
        if (pickedImages.length > 0) {
          const hostAdapter = registry.get(host)
          if (!hostAdapter?.supportsUserImages || probe.status.supportsUserImages === false) {
            const hostLabel = hostAdapter?.displayName ?? host
            throw new WorkbenchError(
              'MULTIMODAL_HOST_UNSUPPORTED',
              probe.status.userImagesBlockedReason
                || `当前运行宿主（${hostLabel}）暂不支持用户图片输入，已保留草稿与图片。请切换至支持视觉的 Pi 助手或移除图片后发送。`,
              400,
            )
          }
          if (resolvedModelVision !== 'supported') {
            const modelLabel = matchedModelSpec?.displayName || (actualModel ? `${actualModel.provider}/${actualModel.id}` : '当前模型')
            const guidance = channel
              ? '请改 @ 具备视觉能力的频道成员、核对成员模型配置或移除全部图片后重发。'
              : rounds.length > 0
                ? '本单聊首轮后已锁定模型，请移除全部图片继续本会话，或新建/交接至视觉模型会话。'
                : '请先切换至支持视觉输入的模型，或移除全部图片后重发。'
            throw new WorkbenchError(
              'MULTIMODAL_MODEL_UNSUPPORTED',
              `当前模型（${modelLabel}）不支持图片输入，已保留草稿与图片。${guidance}`,
              400,
            )
          }
          const modelMaxImages = matchedModelSpec?.inputLimits?.images?.maxPerMessage
          if (typeof modelMaxImages === 'number' && modelMaxImages > 0 && pickedImages.length > modelMaxImages) {
            throw new WorkbenchError(
              'INVALID_INPUT',
              `当前模型单条消息最多支持 ${modelMaxImages} 张图片，请移除多余图片后再发送。`,
              400,
            )
          }
          if (this.chatMedia) {
            this.chatMedia.validateDraftAttachments(convId, pickedImages.map(i => i.mediaId))
          }
        }



        const profile = typeof assistantSettings.profile === 'string' ? assistantSettings.profile : 'custom'
        const profileInstruction = PROFILE_INSTRUCTIONS[profile] ?? ''
        const assistantInstruction = String(assistantSettings.instruction ?? '')
        const channelSettings = channel ? asObject(channel.settings) : null
        const channelInstruction = channelSettings ? String(channelSettings.instruction ?? '') : null
        const channelPurpose = channelSettings ? String(channelSettings.purpose ?? '') : undefined
        const memberDuties = channelSettings ? asObject(channelSettings.memberDuties) : {}
        const memberDuty = channelSettings ? String(memberDuties[parsed.assistantId] ?? '') : undefined

        // FR-19 & GAP-05: assistant private memories are strictly isolated to solo chats (never injected into channels),
        // excluding archived entries and recalling topic-tagged entries with exact token/alias/pathPrefix matching.
        const boundProjectId = checkoutSnapshot?.projectId ? String(checkoutSnapshot.projectId) : null
        const topicHitReasons: string[] = []
        const activeSavedMemoryRows = !channel && options.memoryEnabled
          ? options.memories.filter(m => m.state === 'saved' && m.archived !== true && typeof m.text === 'string')
          : []
        const residentMemories: string[] = []
        const dynamicMemories: Array<{ topic: string, text: string }> = []
        const currentSeenMemories: SeenBaselineItem[] = []
        for (const m of activeSavedMemoryRows) {
          const text = String(m.text)
          const topic = typeof m.topic === 'string' && m.topic.trim() ? m.topic.trim() : '默认'
          const pinned = m.pinned !== false
          currentSeenMemories.push({ id: String(m.id ?? sha256(text).slice(0, 12)), topic, text, pinned })
          if (pinned) {
            residentMemories.push(text)
          } else {
            const aliases = Array.isArray(m.aliases) ? m.aliases.filter((a): a is string => typeof a === 'string') : []
            const pathPrefixes = Array.isArray(m.pathPrefixes) ? m.pathPrefixes.filter((p): p is string => typeof p === 'string') : []
            const matches = matchTopicRecall(
              [{ id: String(m.id ?? ''), topic, aliases, pathPrefixes, text, pinned: false }],
              trimmedPrompt,
              1,
            )
            if (matches.length > 0) {
              dynamicMemories.push({ topic, text })
              if (matches[0]?.hitReason) topicHitReasons.push(`个人记忆[${topic}]: ${matches[0].hitReason}`)
            }
          }
        }

        // FR-06.2 & GAP-05: Project Shared Facts strictly isolated by bound projectId.
        const projectFactBundle = boundProjectId && this.memoryFacts
          ? this.memoryFacts.getInjectableFactsForProject(boundProjectId, trimmedPrompt)
          : { resident: [], topicRecalled: [], topicHitReasons: [] }
        for (const reason of projectFactBundle.topicHitReasons) {
          topicHitReasons.push(`项目事实[${reason.topic}]: ${reason.hitReason}`)
        }
        const residentProjectFacts = projectFactBundle.resident.map(f => ({ topic: f.topic, text: f.text }))
        const dynamicProjectFacts = projectFactBundle.topicRecalled.map(f => ({ topic: f.topic, text: f.text }))
        const currentSeenProjectFacts: SeenBaselineItem[] = boundProjectId && this.memoryFacts
          ? this.memoryFacts.getProjectFacts(boundProjectId).doc.facts
              .filter(f => f.state === 'saved' && !f.archived)
              .map(f => ({ id: f.id, topic: f.topic, text: f.text, pinned: f.pinned }))
          : []

        // FR-08: Load dual-source Git repo project facts (`CONTEXT.md` + `docs/project-facts.md`, read-only).
        const repoFactsBundle: RepoFactsBundle | null =
          boundProjectId && checkoutRoot && folderScope?.mode !== 'blocked'
            ? loadRepoProjectFacts(checkoutRoot)
            : null
        const allowReadRepoOriginal = (relPath: string): boolean => {
          if (!folderScope || folderScope.mode === 'default') return true
          if (folderScope.mode === 'blocked') return false
          const dirs = Object.keys(folderScope.directories)
          return dirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
        }
        const repoFactsBlock = formatRepoFactsForPrompt(repoFactsBundle, allowReadRepoOriginal)

        const skillReferences = pickedReferences.filter(item => item.kind === 'skill')
        const loadRoundSkills = () => discoverAssistantSkillsWithContent(
          this.workbench,
          options,
          boundProjectId,
          folderScope?.mode === 'blocked' ? null : checkoutRoot,
          profile,
          folderScope,
          skillReferences.length > 0,
        )
        const discoveredSkills = loadRoundSkills()
        const enabledSkills = discoveredSkills.filter(skill => skill.available && skill.enabled)
        const selectedSkills = skillReferences.map(ref => resolveSelectedSkill(ref, discoveredSkills))
        const recordedSkills = new Map(selectedSkills.map(skill => [skill.id, skill]))
        if (selectedSkills.reduce((bytes, skill) => bytes + Buffer.byteLength(skill.content, 'utf8'), 0) > MAX_SKILL_FILE_BYTES) {
          throw new WorkbenchError('INVALID_INPUT', '本轮所选技能正文合计超过 64 KiB，请减少选择后重试。')
        }
        const usedManualSkill = selectedSkills.some(skill => skill.manualOnly)
        const currentSeenSkills: SeenSkillItem[] = enabledSkills.map(s => ({
          id: s.id,
          name: s.name,
          description: s.description,
          fingerprint: s.fingerprint,
        }))

        // FR-03 & FR-02.3: Dynamic GUI control policy resolution & pre-dispatch empty-intersection / readiness check (preserves draft on block!).
        const convGuiParsed = conversationGuiControlConfigSchema.safeParse(conv.guiControl)
        const convGuiConfig = convGuiParsed.success
          ? convGuiParsed.data
          : channel
            ? undefined
            : deriveDefaultConversationGuiControlConfig(options.guiControl)
        const modelSupportsVision =
          resolvedModelVision === 'supported'
          || (resolvedModelVision === 'unknown' && inferModelSupportsVision(actualModel))
        const resolvedGui = resolveEffectiveGuiControlPolicy({
          assistantConfig: options.guiControl,
          conversationConfig: convGuiConfig,
          hasBoundValidProject: Boolean(checkoutSnapshot && folderScope?.mode !== 'blocked'),
          modelSupportsVision,
          forceG0: fromQueuedNote,
        })
        if (!resolvedGui.ok) {
          throw new WorkbenchError(resolvedGui.code, resolvedGui.message, 409)
        }
        const effectiveGuiPolicy = resolvedGui.policy
        if (effectiveGuiPolicy.level !== 'G0' && this.guiControl) {
          const cuaStatus = await this.guiControl.getStatus({ refresh: true })
          if (!cuaStatus.ready) {
            const firstIssue = cuaStatus.issues.find(i => i.severity === 'error')?.message ?? 'cua-driver 尚未就绪'
            throw new WorkbenchError(
              'GUI_RUNTIME_NOT_READY',
              `当前会话生效 GUI 档位为 ${effectiveGuiPolicy.level}，但桌面控制尚未就绪：${firstIssue}（可暂降为 G0 继续纯文本/代码对话，或在「设置 → 桌面控制」完成修复后重发）。`,
              409,
            )
          }
        }
        const builtinGuiGuidance = buildBuiltinGuiGuidance(effectiveGuiPolicy)

        // FR-02.1 & FR-02.3: Static/resident baseline digest EXCLUDES dynamic topic-recalled items, visual metadata (avatar), and GUI recording toggles.
        const staticBaselineDigest = computeStaticBaselineDigest({
          profileInstruction,
          assistantInstruction,
          channelInstruction,
          channelPurpose,
          memberDuty,
          folderScope,
          boundProjectId,
          accessMode,
          homeWorkspace: useHome,
          guiControlDigest: effectiveGuiPolicy.allowlistDigest,
        })

        // FR-02.3: If repo facts transitioned from clean -> blocked_or_removed since last turn, trigger Category B!
        const priorSession = this.contextSync?.getSession(convId) ?? (this.store.extensionById(BOT_SESSION_KIND, convId) as unknown as StoredConversationSession | null)
        if (
          priorSession
          && priorSession.seenRepoFactsSecurityState === 'clean'
          && repoFactsBundle
          && repoFactsBundle.securityState === 'blocked_or_removed'
        ) {
          this.contextSync?.invalidateConversation(
            convId,
            '随仓工程事实触发密钥拒载或安全拦截，原会话上下文已失效，请新建干净会话继续。',
          )
          throw new WorkbenchError('FORBIDDEN', '随仓工程事实触发密钥拒载或安全拦截，原会话已失效，请新建干净会话继续。', 403)
        }

        const expectedDelivery = !fromQueuedNote && Array.isArray(rawDraft.expectedDelivery)
          ? rawDraft.expectedDelivery.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          : []
        const referenceObj = !fromQueuedNote && rawDraft.reference && typeof rawDraft.reference === 'object' && !Array.isArray(rawDraft.reference)
          ? (rawDraft.reference as ModelRow)
          : null

        const now = new Date().toISOString()
        const jobId = newId()
        const assistantName = String(assistantSettings.name ?? parsed.assistantId)
        const effectiveSettings: ModelRow = {
          profileInstruction,
          assistantInstruction,
          channelInstruction,
          memoryCount: residentMemories.length + dynamicMemories.length,
          projectFactCount: residentProjectFacts.length + dynamicProjectFacts.length,
          repoFactFiles: repoFactsBundle?.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').map(f => f.path) ?? [],
          skills: [...new Set([...enabledSkills, ...selectedSkills].map(s => s.name))],
          guiControl: {
            level: effectiveGuiPolicy.level,
            effectiveVisionMode: effectiveGuiPolicy.effectiveVisionMode,
            recordTrace: effectiveGuiPolicy.recordTrace,
            recordVideo: effectiveGuiPolicy.recordVideo,
          },
          ...(folderScope ? { scope: folderScope } : {}),
          ...(channelPurpose ? { channelPurpose } : {}),
          ...(memberDuty ? { memberDuty } : {}),
        }

        const jobRecord: ModelRow = {
          id: jobId,
          kind: 'botRound',
          title: `Bot · ${assistantName}`,
          status: 'running',
          roots: checkoutSnapshot && folderScope?.mode !== 'blocked' ? [String(checkoutSnapshot.path)] : [],
          createdAt: now,
          updatedAt: now,
          requestId: parsed.requestId,
          agentHost: host,
          projectId: checkoutSnapshot?.projectId ?? null,
          bot: {
            conversationId: convId,
            assistantId: parsed.assistantId,
            assistantName,
            assistantProfile: profile,
            prompt: trimmedPrompt,
            // Only a desktop submission consumes its matching draft revision.
            draftVersion: usesDesktopDraft ? parsed.draftVersion : -1,
            ...(externalRequest ? { submissionSource: 'cli' } : {}),
            fromQueuedNote,
            grantId: null,
            accessMode,
            runtime: {
              host,
              model: actualModel,
              ...(thinkingLevel ? { thinkingLevel } : {}),
            },
            checkout: checkoutSnapshot,
            ...(useHome ? { homeWorkspace: true } : {}),
            ...(parsed.homeId ? { preferredHomeId: parsed.homeId } : {}),
            edit,
            effectiveSettings,
            ...(referenceObj ? { reference: referenceObj } : {}),
            ...(expectedDelivery.length ? { expectedDelivery } : {}),
          },
          error: null,
        }

        if (needsUpfrontWriteClaim && !this.projectWriteClaimAcquirer) {
          throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
        }
        const writeClaim =
          needsUpfrontWriteClaim && checkoutRoot && this.projectWriteClaimAcquirer
            ? await this.projectWriteClaimAcquirer(checkoutRoot, `Bot 对话授权编辑 · ${assistantName}`)
            : null

        try {
          const latestConv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
          if (!latestConv || Number(latestConv.version ?? 0) !== convVersion) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409)
          }
          if (checkoutSnapshot && !useHome) {
            const project = this.workbench.project(checkoutSnapshot.projectId)
            if (project.active !== true || getRoot(project) !== checkoutSnapshot.path) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '所绑定项目已停用或目录已变化，请重新核对后发送。', 409)
            }
          }
          if (pickedReferences.length && this.contextSync?.isConversationInvalidated(convId)) {
            throw new WorkbenchError('FORBIDDEN', '原会话因范围或敏感配置变更已失效，请新建干净会话继续。', 403)
          }
          if (selectedSkills.length || accessMode !== 'readOnly') {
            const latestOptions = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, parsed.assistantId))
            if (latestOptions.revision !== options.revision) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '助手设置已变化，请重新核对权限和技能后发送。', 409)
            }
            if (writeClaim) {
              const liveSkills = loadRoundSkills()
              for (const ref of skillReferences) resolveSelectedSkill(ref, liveSkills)
            }
          }
          const liveAssistants = pickedReferences.some(ref => ref.kind === 'assistant')
            ? asArray(this.store.extensionById(BOT_CATALOG_KIND, 'main')?.assistants)
            : []
          const recordedReferences = pickedReferences.map(ref => {
            if (ref.kind === 'skill') {
              const skill = recordedSkills.get(ref.id)!
              return { ...ref, name: skill.name, source: skill.source, manualOnly: skill.manualOnly }
            }
            const linked = liveAssistants.find(row => row.id === ref.id && row.archived !== true)
            if (!linked) {
              throw new WorkbenchError('CONFLICT', `关联助手「${ref.name}」已失效，请从草稿移除后重试。`, 409)
            }
            return { ...ref, name: String(asObject(linked.settings).name ?? ref.name) }
          })
          if (recordedReferences.length) asObject(jobRecord.bot).composerReferences = recordedReferences

          const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow }> = [
            { kind: 'job', id: jobId, payload: encodeDshRecord('job', jobRecord) },
          ]
          if (homeMaps.length === 1 && !this.store.extensionById(BOT_HOME_SELECTION_KIND, convId)) {
            const map = homeMaps[0]
            recordsToSave.push({ kind: BOT_HOME_SELECTION_KIND, id: convId, payload: { homeId: map.id, root: map.root } })
          }
          if (latestConv.grant && !externalRequest) {
            recordsToSave.push({
              kind: BOT_CONVERSATION_KIND,
              id: convId,
              payload: { ...latestConv, grant: null, version: convVersion + 1 },
            })
          }

          const boundImages: UserImageAttachmentDto[] = pickedImages.length > 0 && this.chatMedia
            ? this.chatMedia.bindDraftImagesToRound(convId, jobId, pickedImages.map(i => i.mediaId))
            : pickedImages
          if (boundImages.length > 0) {
            asObject(jobRecord.bot).images = boundImages
          }
          const promptReadableSummary = trimmedPrompt
            || (boundImages.length === 1 ? '[图片]' : boundImages.length > 1 ? `[${boundImages.length} 张图片]` : '')

          this.store.commitEffects({
            records: recordsToSave,
            events: [
              { jobId, kind: 'run', payload: { prompt: promptReadableSummary }, createdAt: now },
              {
                jobId,
                kind: 'userMessage',
                payload: {
                  text: trimmedPrompt,
                  ...(boundImages.length > 0 ? { images: boundImages } : {}),
                },
                createdAt: now,
              },
              { jobId, kind: 'agentDispatching', payload: { host }, createdAt: now },
            ],
          })
          this.onChanged?.()
          if (!fromQueuedNote) {
            this.autoTitle.schedule({
              conversationId: convId,
              host,
              model: actualModel,
              prompt: promptReadableSummary,
              selectedSkillNames: selectedSkills.map(skill => skill.name),
              isChannel: Boolean(channel),
            })
          }

          const sessionRec = priorSession
          const dshSessionsDir = join(this.store.directory, 'bot-dsh-sessions', convId)
          const piSessionsDir = join(this.store.directory, 'bot-pi-sessions', convId)
          mkdirSync(dshSessionsDir, { recursive: true })
          mkdirSync(piSessionsDir, { recursive: true })

          const wasHostCompacted = sessionRec?.hostCompacted === true
          const canResumeConsecutiveTurn = Boolean(
            sessionRec
            && sessionRec.invalidatedNeedsFresh !== true
            && !wasHostCompacted
            && sessionRec.usedManualSkill !== true
            && sessionRec.host === host
            && sessionRec.assistantId === parsed.assistantId
            && Number(sessionRec.roundCount ?? -1) === rounds.length
            && sessionRec.staticBaselineDigest === staticBaselineDigest,
          )
          const preparedPrior = canResumeConsecutiveTurn
            ? registry.prepareSession(host, {
                sessionsDir: join(this.store.directory, `bot-${host}-sessions`, convId),
                sessionId: typeof sessionRec?.dshSessionId === 'string' ? sessionRec.dshSessionId : null,
                sessionFile: typeof sessionRec?.piSessionFile === 'string' ? sessionRec.piSessionFile : null,
              })
            : null
          const priorDshSessionId = preparedPrior?.sessionId ?? null
          const priorPiSessionFile = preparedPrior?.sessionFile ?? null

          const sessionResumed = Boolean(preparedPrior?.available)
          const coldRebuildReason = sessionResumed
            ? null
            : sessionRec?.usedManualSkill === true
              ? '上轮使用了仅本轮生效的手动技能，已重新加载正常会话上下文'
              : wasHostCompacted
                ? '宿主发生压缩·已冷重建重注基线'
                : sessionRec && rounds.length > 0
                  ? '静态基线变化或原宿主会话不可续接·已冷重建'
                  : null

          // FR-02.3: Category A minimal Delta hot-sync on native resumed turns.
          const deltaResult = sessionResumed && sessionRec
            ? buildCategoryADeltaBlock({
                prevMemories: Array.isArray(sessionRec.seenMemories) ? sessionRec.seenMemories : [],
                nextMemories: currentSeenMemories,
                prevProjectFacts: Array.isArray(sessionRec.seenProjectFacts) ? sessionRec.seenProjectFacts : [],
                nextProjectFacts: currentSeenProjectFacts,
                prevSkills: Array.isArray(sessionRec.seenSkills) ? sessionRec.seenSkills : [],
                nextSkills: currentSeenSkills,
                prevRepoFactsDigest: typeof sessionRec.seenRepoFactsDigest === 'string' ? sessionRec.seenRepoFactsDigest : null,
                nextRepoFactsDigest: repoFactsBundle?.digest ?? null,
                nextRepoFactsFormatted: repoFactsBlock,
              })
            : { text: null, summary: [] as string[] }

          // FR-05.2: 48h Recent Work Brief on cold start ONLY (strict 3-layer isolation, excludes handoff/branch source).
          const handoffSourceObj = conv.handoffSource && typeof conv.handoffSource === 'object' && !Array.isArray(conv.handoffSource)
            ? (conv.handoffSource as ModelRow)
            : null
          const branchSourceObj = conv.branchSource && typeof conv.branchSource === 'object' && !Array.isArray(conv.branchSource)
            ? (conv.branchSource as ModelRow)
            : null
          const excludeSourceConvIds = [
            ...(typeof handoffSourceObj?.conversationId === 'string' ? [handoffSourceObj.conversationId] : []),
            ...(typeof branchSourceObj?.conversationId === 'string' ? [branchSourceObj.conversationId] : []),
          ]
          const recentWorkEnabled = channel
            ? channelSettings?.recentWorkEnabled !== false
            : options.recentWorkEnabled !== false
          const recentWorkResult = !sessionResumed && this.episodicLog
            ? this.episodicLog.buildRecentWorkBrief({
                layer: channel ? 'channel' : 'solo',
                assistantId: parsed.assistantId,
                channelId: channel ? String(channel.id) : null,
                currentConversationId: convId,
                excludeConversationIds: excludeSourceConvIds,
                projectId: boundProjectId,
                enabled: recentWorkEnabled,
              })
            : { text: null, count: 0, ids: [] }

          // FR-03.2/3.3: Confirmed handoff summary OR inherited branch context on clean child topic cold start.
          let handoffSummaryBlock: string | null = null
          if (!sessionResumed) {
            if (typeof conv.handoffSummary === 'string' && conv.handoffSummary.trim()) {
              handoffSummaryBlock = formatConfirmedHandoffForPrompt(
                conv.handoffSummary,
                String(handoffSourceObj?.title ?? '原话题'),
              )
            } else if (Array.isArray(conv.branchHistory) && conv.branchHistory.length > 0) {
              const rawTurns = (conv.branchHistory as ModelRow[]).filter(item => item && typeof item === 'object')
              const MAX_BRANCH_PROMPT_CHARS = 24_000
              const formattedTurns: string[] = []
              let budget = 0
              for (let i = rawTurns.length - 1; i >= 0; i--) {
                const t = rawTurns[i]!
                const turnNo = i + 1
                const rawUserText = String(t.prompt ?? '').trim()
                const turnImgCount = typeof t.imageCount === 'number'
                  ? t.imageCount
                  : Array.isArray(t.images)
                    ? t.images.length
                    : 0
                const userText = turnImgCount > 0
                  ? (rawUserText ? `${rawUserText}\n[用户在该轮附带 ${turnImgCount} 张图片]` : `[用户在该轮附带 ${turnImgCount} 张图片]`)
                  : rawUserText
                const replyText = String(t.reply ?? '').trim()
                const block = [
                  `[承接轮次 ${turnNo}]`,
                  userText ? `用户：${userText}` : '',
                  replyText ? `${String(t.assistantName ?? '助手')}：${replyText}` : '（该轮无文本答复）',
                ].filter(Boolean).join('\n')
                if (budget + block.length > MAX_BRANCH_PROMPT_CHARS && formattedTurns.length > 0) break
                formattedTurns.unshift(block)
                budget += block.length
              }
              if (formattedTurns.length > 0) {
                const sourceTitle = String(branchSourceObj?.title ?? '原话题')
                const omitted = rawTurns.length - formattedTurns.length
                handoffSummaryBlock = fenceReferenceBlock(
                  'BOT_BRANCH_CONTEXT',
                  `以下为从原话题「${sourceTitle}」分支时复制过来的历史对话脉络${omitted > 0 ? `（保留最近 ${formattedTurns.length} 轮，略去更早 ${omitted} 轮）` : ''}。本话题此后独立演进，与原话题后续消息隔离；记忆、技能、设置与工作区文件共享。`,
                  formattedTurns.join('\n\n'),
                )
              }
            } else if (rounds.length > 0 && this.handoff) {
              const latestConfirmed = this.handoff.getLatestConfirmedForConversation(convId)
              if (latestConfirmed?.renderedMarkdown) {
                handoffSummaryBlock = formatConfirmedHandoffForPrompt(
                  latestConfirmed.renderedMarkdown,
                  latestConfirmed.sourceTitle,
                )
              }
            }
          }

          // Emit Trace context injection event for full transparency (FR-01.4, FR-02.1, FR-02.3, FR-05.2).
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'botContextInjection',
                payload: {
                  sessionResumed,
                  coldRebuildReason,
                  deltaSummary: deltaResult.summary,
                  residentMemoryCount: sessionResumed ? 0 : residentMemories.length,
                  dynamicMemoryCount: dynamicMemories.length,
                  residentFactCount: sessionResumed ? 0 : residentProjectFacts.length,
                  dynamicFactCount: dynamicProjectFacts.length,
                  repoFactCount: sessionResumed
                    ? 0
                    : (repoFactsBundle?.files.filter(f => f.status === 'loaded' || f.status === 'truncated_budget').length ?? 0),
                  recentWorkCount: recentWorkResult.count,
                  skillIndexCount: sessionResumed ? 0 : enabledSkills.length,
                  topicHitReasons,
                  hasHandoffSummary: Boolean(handoffSummaryBlock),
                },
                createdAt: now,
              },
            ],
          })

          // FR-04.2: Explicit first-run shaping ONLY in personal solo chat, when instruction is empty,
          // NOT from queued note, and NOT manually edit-granted (edit grant respects user choice & exits eligible -> completed).
          let isFirstRunShaping = false
          if (!channel && !fromQueuedNote) {
            const shapingState = this.getFirstRunShapingState(parsed.assistantId)
            if (shapingState === 'eligible') {
              if (accessMode !== 'readOnly') {
                this.store.saveExtension(BOT_FIRST_RUN_SHAPING_KIND, parsed.assistantId, {
                  state: 'completed',
                  reason: 'explicit_edit_grant_first_round',
                  updatedAt: now,
                })
              } else {
                isFirstRunShaping = true
                this.store.saveExtension(BOT_FIRST_RUN_SHAPING_KIND, parsed.assistantId, {
                  state: 'shaping',
                  jobId,
                  updatedAt: now,
                })
              }
            }
          }

          const dismissReceipts = this.conversationalSetup
            ? this.conversationalSetup.listReceiptsForConversation(convId).slice(-5)
            : []
          const shapingGuidance = isFirstRunShaping
            ? [
                '# 一次性首轮任务塑形指导（仅本轮生效）',
                '当前助手尚无角色指令，这是用户在个人单聊显式发送的第 1 条只读真实任务：',
                '1. 若缺少最关键的背景，可先发起至多 1 张紧凑的结构化收集卡（ask_structured_input）补齐；',
                '2. 请优先以严格只读模式完成一小块真实可核查的工作并交付可见结果；',
                `3. 交付结果后，顺带调用 propose_bot_setup 提交 1 张固化提案卡：严格限定为 1 项针对当前助手自身（assistantId: "${parsed.assistantId}"）的 update_assistant 操作，且仅允许填写角色指令（instruction）、称号（title）与推荐已发现技能（enableSkills），严禁放宽权限上限或预设工程目录。`,
              ].join('\n')
            : ''

          // On cold rebuild with existing turns, prefer confirmed handoff summary if present; for branched topics retain own rounds alongside branch context.
          const hasBranchHistory = Array.isArray(conv.branchHistory) && conv.branchHistory.length > 0
          const priorTurns = sessionResumed
            ? []
            : (handoffSummaryBlock && !hasBranchHistory)
              ? []
              : this.resolvePriorTurns(convId)

          const composedBase = composeBotPrompt({
            prompt: trimmedPrompt || '请使用本轮选中的技能处理当前会话中的任务。',
            assistantName,
            profileInstruction,
            assistantInstruction,
            channelInstruction,
            channelPurpose,
            memberDuty,
            memories: residentMemories,
            dynamicMemories,
            projectFacts: residentProjectFacts,
            dynamicProjectFacts,
            repoFactsBlock,
            recentWorkBrief: recentWorkResult.text,
            handoffSummaryBlock,
            deltaBlock: deltaResult.text,
            skillIndex: enabledSkills.map(s => ({
              id: s.id,
              name: s.name,
              description: s.description,
              source: s.source,
            })),
            resumedTurn: sessionResumed,
            checkout: checkoutSnapshot,
            edit,
            homeWorkspace: useHome,
            accessMode,
            folderScope,
            referenceText: fromQueuedNote ? null : this.resolveReferenceExcerpt(convId, rawDraft),
            expectedDelivery,
            priorTurns,
            guiGuidance: builtinGuiGuidance || null,
          })
          const receiptSection = dismissReceipts.length
            ? `# 配置提案历史只读回执\n${dismissReceipts.map(r => `- ${r.text}`).join('\n')}`
            : ''
          const assistantReferences = recordedReferences.filter(ref => ref.kind === 'assistant')
          const referenceSection = assistantReferences.length
            ? fenceReferenceBlock('BOT_ASSISTANT_REFERENCES',
                '用户关联了以下助手作为本轮任务的引用对象。由当前助手处理并回复，关联本身不派发任务，也不授权读取对方的会话或记忆。',
                assistantReferences.map(ref => `- ${ref.name}（${ref.id}）`).join('\n'))
            : ''
          const skillSections = selectedSkills.map(skill => fenceReferenceBlock('BOT_SELECTED_SKILL',
            `用户明确选用了技能「${skill.name}」（${skill.source}）。请在本轮按任务和已有权限使用以下正文。`, skill.content))
          const homePrompt = useHome
            ? [
                '本轮使用个人 Home 工作区。通过 home_workspace 按任务选择成员（除 spec_list / spec_request 外，均须传 project 参数为当前 Home 地图中的成员标识，例如 home）。先 select 并阅读目标仓 AGENTS.md 和适用技能，再编辑或运行命令。',
                '用户询问未关闭 Spec 时调用 spec_list，分页覆盖所需清单，按需用 spec_request 读取当前答复。需要时附上工具返回的工作台规格链接。不要用 Markdown 状态代替工作台数据。',
                '遇到多个工作树或已移除成员，home_workspace 会在当前轮次获取用户选择。用户取消时继续独立部分。',
                '运行测试时使用目标仓脚本，返回实际命令和退出码。授权以每个工具返回的有效能力为准。',
                ...homeMaps.map(map => map.name + ' · ' + map.members.map(member => member.key + '（' + member.description + '）').join('、')),
              ].join('\n')
            : ''
          const fullPrompt = [shapingGuidance, receiptSection, composedBase, homePrompt, referenceSection, ...skillSections]
            .filter(Boolean).join('\n\n')

          const controller = new AbortController()
          const diffs = new Map<string, FileDiffRecord>()
          const waiters = new Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void }>()
          const nextRoundCount = rounds.length + 1
          const runPromise = this.executeRound({
            jobId,
            convId,
            assistantId: parsed.assistantId,
            channelId: channel ? String(channel.id) : null,
            convTitle: String(conv.title ?? assistantName),
            boundProjectId,
            isChannel: Boolean(channel),
            isFirstRunShaping,
            rawPrompt: trimmedPrompt,
            staticBaselineDigest,
            seenMemories: currentSeenMemories,
            seenProjectFacts: currentSeenProjectFacts,
            seenSkills: currentSeenSkills,
            seenRepoFactsDigest: repoFactsBundle?.digest ?? null,
            seenRepoFactsSecurityState: repoFactsBundle?.securityState ?? 'clean',
            priorReadSkillIds: sessionResumed && Array.isArray(sessionRec?.readSkillIds)
              ? sessionRec.readSkillIds.filter((s): s is string => typeof s === 'string')
              : [],
            enabledSkills,
            selectedSkills,
            usedManualSkill,
            nextRoundCount,
            host,
            prompt: fullPrompt || (boundImages.length > 0 ? '请结合附带的图片回答。' : ''),
            userImages: boundImages,
            modelImageResize: matchedModelSpec?.inputLimits?.images?.resize,
            checkoutSnapshot,
            checkoutRoot,
            ...(useHome ? { home: { conversation: conv, maps: homeMaps } } : {}),
            folderScope,
            accessMode,
            sandboxMode,
            sandboxTriggerSource,
            extensionPolicy,
            extensionSkipReason,
            workingDir,
            hasValidCheckout,
            model: actualModel,
            thinkingLevel,
            dshSessionsDir,
            piSessionsDir,
            priorDshSessionId,
            priorPiSessionFile,
            controller,
            diffs,
            waiters,
            writeClaim,
            guiPolicy: effectiveGuiPolicy,
            assistantName,
          }).catch(() => {
            // executeRound handles error settlement internally; defensive catch prevents unhandled rejection.
          })
          this.activeJobs.set(jobId, {
            jobId,
            conversationId: convId,
            controller,
            promise: runPromise,
            diffs,
            waiters,
          })

          return recordedJob(jobRecord)
        } catch (error) {
          writeClaim?.release()
          throw error
        }
      })
    } finally {
      this.pendingAccepts.delete(parsed.requestId)
    }
  }

  private async executeRound(params: {
    jobId: string
    convId: string
    assistantId: string
    channelId: string | null
    convTitle: string
    boundProjectId: string | null
    isChannel: boolean
    isFirstRunShaping?: boolean
    rawPrompt: string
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
    host: 'dsh' | 'pi'
    prompt: string
    userImages?: UserImageAttachmentDto[]
    modelImageResize?: { readonly maxDimension?: number, readonly maxBytes?: number }
    checkoutSnapshot: ModelRow | null
    checkoutRoot: string | null
    home?: { conversation: ModelRow, maps: BotHomeMap[] }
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
    dshSessionsDir: string
    piSessionsDir: string
    priorDshSessionId: string | null
    priorPiSessionFile: string | null
    controller: AbortController
    diffs: Map<string, FileDiffRecord>
    waiters: Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void }>
    writeClaim?: { release: () => void } | null
    guiPolicy?: EffectiveGuiControlPolicy
    assistantName?: string
  }): Promise<void> {
    const { jobId, convId, assistantId, nextRoundCount, host, controller, diffs, waiters } = params
    const privateCwd = join(this.store.directory, 'tmp', 'bot-cwd', convId)
    let editServer: EditServerHandle | undefined
    let guiBroker: GuiRoundBroker | undefined
    let finalStatus: string = 'completed'
    let finalError: { code: string, message: string } | null = null
    let resultPayload: ModelRow | null = null
    let questionDisconnected = false
    let writeApproval: Promise<void> | undefined
    let approvalClaim: { release: () => void } | undefined

    const verifyWriteScope = async () => {
      const checkout = params.checkoutSnapshot
      if (!checkout || typeof checkout.projectId !== 'string' || controller.signal.aborted || this.closing) {
        throw new WorkbenchError('CANCELED', '本轮写入已失效。', 409)
      }
      const current = await this.admin.checkout(checkout.projectId)
      const catalog = this.store.extensionById(BOT_CATALOG_KIND, 'main')
      const assistant = asArray(catalog?.assistants).find(bot => bot.id === assistantId && bot.archived !== true)
      const channel = asArray(catalog?.channels).find(row => row.id === params.channelId && row.archived !== true)
      const memberIds = asObject(channel?.settings).memberIds
      const conversation = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
      const options = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, assistantId))
      const scope = computeBotFolderScope(options, current.projectId, current.path)
      if (!assistant || !conversation || conversation.archived === true ||
          (params.channelId && (!channel || !Array.isArray(memberIds) || !memberIds.includes(assistantId))) ||
          current.identity !== checkout.identity || asObject(conversation.checkout).projectId !== current.projectId ||
          limitBotPermission(conversation.permission, options.permission) !== params.accessMode || scope.reason ||
          scope.mode !== params.folderScope?.mode ||
          JSON.stringify(Object.keys(scope.directories).sort()) !== JSON.stringify(Object.keys(params.folderScope.directories).sort()) ||
          this.contextSync?.isConversationInvalidated(convId)) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '检出、权限或目录范围已变化，本轮写入已失效。', 409)
      }
      if (controller.signal.aborted || this.closing) {
        throw new WorkbenchError('CANCELED', '本轮写入已失效。', 409)
      }
    }

    const requestWriteApproval = async (target: { path: string; action: 'write' | 'edit' }, signal: AbortSignal) => {
      await verifyWriteScope()
      signal.throwIfAborted()
      const checkout = params.checkoutSnapshot!
      const scope = params.folderScope!
      const requestId = newId()
      const approval = {
        id: requestId,
        assistantId,
        project: checkout.name,
        branch: checkout.branch,
        head: checkout.head,
        checkoutPath: checkout.path,
        path: target.path,
        action: target.action,
        directories: scope.mode === 'selected' ? Object.keys(scope.directories) : ['.'],
      }
      const record = (status: string, message?: string) => {
        const row = readJob(this.store, jobId, true)
        const now = new Date().toISOString()
        this.store.commitEffects({
          records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', {
            ...row,
            ...(status === 'pending' ? { status: 'waitingInput' } : {}),
            updatedAt: now,
            bot: { ...asObject(row.bot), ...(status === 'approved' ? { edit: true } : {}), writeApproval: {
              ...asObject(asObject(row.bot).writeApproval), ...approval, status, ...(message ? { message } : {}),
            } },
          }) }],
          events: [{ jobId, kind: status === 'pending' ? 'inputRequested' : 'botWriteApproval', createdAt: now,
            payload: status === 'pending'
              ? { requestId, request: { protocolMethod: 'bot/requestWrite', params: approval } }
              : { requestId, status, message },
          }],
        })
        this.onChanged?.()
      }
      try {
        const answer = await new Promise<unknown>((resolve, reject) => {
          const cleanup = () => {
            controller.signal.removeEventListener('abort', abort)
            signal.removeEventListener('abort', disconnect)
            waiters.delete(requestId)
          }
          const abort = () => {
            cleanup()
            reject(new WorkbenchError('CANCELED', '写入确认已取消。', 409))
          }
          const disconnect = () => {
            questionDisconnected = true
            controller.abort()
          }
          waiters.set(requestId, {
            resolve: value => { cleanup(); resolve(value) },
            reject: cause => { cleanup(); reject(cause) },
          })
          controller.signal.addEventListener('abort', abort, { once: true })
          signal.addEventListener('abort', disconnect, { once: true })
          try { record('pending') } catch (cause) { cleanup(); reject(cause) }
        })
        if (answer !== 'allow') {
          record('denied')
          throw new WorkbenchError('FORBIDDEN', '用户选择继续只读。', 403)
        }
        await verifyWriteScope()
        if (!this.projectWriteClaimAcquirer) throw new WorkbenchError('NOT_READY', '工程写入占用服务不可用。', 503)
        approvalClaim = await this.projectWriteClaimAcquirer(String(checkout.path), 'Bot · 本轮写入')
        await verifyWriteScope()
        signal.throwIfAborted()
        record('approved')
      } catch (cause) {
        if (asObject(asObject(readJob(this.store, jobId, true).bot).writeApproval).status !== 'denied') {
          approvalClaim?.release()
          approvalClaim = undefined
          record('invalidated', cause instanceof Error ? cause.message : '写入确认已失效。')
        }
        throw cause
      }
    }
    let observedHostCompacted = false
    const readSkillsInTurn = new Set([
      ...params.priorReadSkillIds,
      ...params.selectedSkills.filter(skill => !skill.manualOnly).map(skill => skill.id),
    ])
    for (const skill of params.selectedSkills) {
      if (!skill.manualOnly) this.contextSync?.recordSkillRead(convId, skill.id)
    }

    try {
      rmSync(privateCwd, { recursive: true, force: true })
      mkdirSync(privateCwd, { recursive: true })

      const hasCheckout = Boolean(params.checkoutRoot && params.checkoutSnapshot)
      const projectId = String(params.checkoutSnapshot?.projectId ?? '')
      const allowedDirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
      const scopeBlocked = params.folderScope?.mode === 'blocked'
      const scopedReadOnlyTools = this.botSearch
        ? createScopedReadOnlyTools({
            sessionKey: `${convId}:${jobId}`,
            workbench: this.workbench,
            store: this.store,
            searchService: this.botSearch,
            scope: params.isChannel && params.channelId
              ? { kind: 'channel', channelId: params.channelId, projectId: params.boundProjectId }
              : { kind: 'solo', assistantId, projectId: params.boundProjectId },
            folderScope: params.folderScope,
            enabledSkills: params.enabledSkills,
            onSkillRead: (skillId) => {
              readSkillsInTurn.add(skillId)
              this.contextSync?.recordSkillRead(convId, skillId)
            },
            onTrace: (evt) => {
              this.store.commitEffects({
                events: [
                  {
                    jobId,
                    kind: 'botReadOnlyToolCall',
                    payload: evt as unknown as ModelRow,
                    createdAt: new Date().toISOString(),
                  },
                ],
              })
              this.onChanged?.()
            },
          })
        : null
      const askQuestion = async ({ prompt, reason, options }:
        { prompt: string, reason: string, options: string[] }, questionSignal: AbortSignal) => {
        if (controller.signal.aborted || this.closing || questionSignal.aborted) {
          throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
        }
        const latestRow = this.store.extensionById('job', jobId)
        if (!latestRow) {
          throw new WorkbenchError('NOT_FOUND', '任务记录不存在。', 404)
        }
        const current = recordedJob(latestRow)
        if (terminalJobStatus(String(current.status ?? ''))) {
          throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
        }
        const requestId = newId()
        const answer = await new Promise<unknown>((resolveWait, rejectWait) => {
          const cleanup = () => {
            controller.signal.removeEventListener('abort', onAbort)
            questionSignal.removeEventListener('abort', onDisconnect)
            waiters.delete(requestId)
          }
          const onAbort = () => {
            cleanup()
            rejectWait(new WorkbenchError('CANCELED', '本轮已被取消。', 409))
          }
          const onDisconnect = () => {
            if (controller.signal.aborted) return
            questionDisconnected = true
            editServer?.disarm()
            controller.abort()
          }

          const askAt = new Date().toISOString()
          const waitingJob: ModelRow = { ...current, status: 'waitingInput', updatedAt: askAt }
          this.store.commitEffects({
            records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', waitingJob) }],
            events: [
              {
                jobId,
                kind: 'inputRequested',
                payload: {
                  requestId,
                  request: {
                    protocolMethod: 'bot/askQuestion',
                    params: {
                      reason,
                      questions: [
                        {
                          question: prompt,
                          options: options.map(label => ({ label })),
                        },
                      ],
                    },
                  },
                },
                createdAt: askAt,
              },
            ],
          })
          waiters.set(requestId, {
            resolve: (val) => {
              cleanup()
              resolveWait(val)
            },
            reject: (err) => {
              cleanup()
              rejectWait(err)
            },
          })
          controller.signal.addEventListener('abort', onAbort, { once: true })
          questionSignal.addEventListener('abort', onDisconnect, { once: true })
          this.onChanged?.()
        })
        return typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')
      }
      const emitHomeEvent = (kind: string, payload: ModelRow) => {
        this.store.commitEffects({ events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }] })
        this.onChanged?.()
      }

      if (params.guiPolicy && params.guiPolicy.level !== 'G0' && this.guiControl) {
        const effectiveWorkspaceRoots: string[] = []
        if (params.checkoutRoot && params.folderScope?.mode !== 'blocked') {
          if (params.folderScope?.mode === 'selected') {
            for (const dir of Object.keys(params.folderScope.directories)) {
              effectiveWorkspaceRoots.push(join(params.checkoutRoot, dir))
            }
          } else {
            effectiveWorkspaceRoots.push(params.checkoutRoot)
          }
        }
        if (params.home?.maps?.length) {
          for (const map of params.home.maps) {
            for (const member of map.members) {
              if (member.reason) continue
              for (const choice of member.choices) {
                if (
                  choice.active === true &&
                  choice.disposition !== 'archived' &&
                  choice.disposition !== 'excluded' &&
                  choice.root &&
                  existsSync(choice.root)
                ) {
                  effectiveWorkspaceRoots.push(choice.root)
                }
              }
            }
          }
        }

        const requestGuiApproval = async (req: GuiApprovalRequestPayload): Promise<GuiApprovalDecision> => {
          if (controller.signal.aborted || this.closing) {
            return { decision: 'invalidated', reason: '轮次已停止或服务正在退出。' }
          }
          const requestId = newId()
          const now = new Date().toISOString()
          const approvalRecord = {
            id: requestId,
            kind: req.kind,
            toolName: req.toolName,
            reason: req.reason,
            summary: req.summary,
            assistantId,
            assistantName: req.assistantName ?? params.assistantName,
            targetAppName: req.targetAppName,
            targetAppId: req.targetAppId,
            targetWindowTitle: req.targetWindowTitle,
            targetWindowId: req.targetWindowId,
            targetUrl: req.targetUrl,
            files: req.files,
            status: 'pending',
          }
          const row = readJob(this.store, jobId, true)
          this.store.commitEffects({
            records: [
              {
                kind: 'job',
                id: jobId,
                payload: encodeDshRecord('job', {
                  ...row,
                  status: 'waitingInput',
                  updatedAt: now,
                  bot: { ...asObject(row.bot), guiApproval: approvalRecord },
                }),
              },
            ],
            events: [
              {
                jobId,
                kind: 'inputRequested',
                createdAt: now,
                payload: {
                  requestId,
                  request: { protocolMethod: 'bot/requestGuiApproval', params: approvalRecord },
                },
              },
              {
                jobId,
                kind: 'botGuiApproval',
                createdAt: now,
                payload: {
                  requestId,
                  kind: req.kind,
                  status: 'waiting',
                  title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
                  detail: req.summary,
                },
              },
            ],
          })
          this.onChanged?.()

          try {
            const answer = await new Promise<unknown>((resolveWait, rejectWait) => {
              const cleanupWait = () => {
                controller.signal.removeEventListener('abort', onAbort)
                waiters.delete(requestId)
              }
              const onAbort = () => {
                cleanupWait()
                rejectWait(new WorkbenchError('CANCELED', '审批等待已取消。', 409))
              }
              waiters.set(requestId, {
                resolve: val => { cleanupWait(); resolveWait(val) },
                reject: err => { cleanupWait(); rejectWait(err) },
              })
              controller.signal.addEventListener('abort', onAbort, { once: true })
            })
            const approved = answer === 'allow'
            const settledNow = new Date().toISOString()
            const curRow = readJob(this.store, jobId, true)
            this.store.commitEffects({
              records: [
                {
                  kind: 'job',
                  id: jobId,
                  payload: encodeDshRecord('job', {
                    ...curRow,
                    updatedAt: settledNow,
                    bot: {
                      ...asObject(curRow.bot),
                      guiApproval: {
                        ...approvalRecord,
                        status: approved ? 'approved' : 'denied',
                        answer,
                      },
                    },
                  }),
                },
              ],
              events: [
                {
                  jobId,
                  kind: 'botGuiApproval',
                  createdAt: settledNow,
                  payload: {
                    requestId,
                    kind: req.kind,
                    status: approved ? 'approved' : 'denied',
                    title: req.kind === 'cross_boundary_upload' ? '等待确认跨边界文件上传' : '等待单次切前台审批',
                    detail: approved ? '已批准单次执行' : req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）',
                  },
                },
              ],
            })
            this.onChanged?.()
            return approved
              ? { decision: 'approved' }
              : { decision: 'denied', reason: req.kind === 'cross_boundary_upload' ? '已拒绝上传' : '已拒绝（保持后台）' }
          } catch {
            return { decision: 'invalidated', reason: '轮次已停止、断开或服务退出，原审批已失效。' }
          }
        }

        guiBroker = await this.guiControl.createRoundBroker({
          jobId,
          conversationId: convId,
          conversationTitle: params.convTitle,
          channelId: params.channelId ?? undefined,
          assistantId,
          assistantName: params.assistantName,
          scopeId: params.boundProjectId ?? 'solo',
          policy: params.guiPolicy,
          hasBoundValidProject: Boolean(params.hasValidCheckout),
          effectiveWorkspaceRoots,
          isWorkspaceStillValid: () => {
            if (controller.signal.aborted || this.closing) return false
            if (this.contextSync?.isConversationInvalidated(convId)) return false
            const liveConv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
            if (!liveConv || liveConv.archived === true) return false
            return true
          },
          reverifyBeforeExecute: () => {
            if (controller.signal.aborted || this.closing) {
              return { ok: false, reason: '轮次已停止或工作台服务正在退出。' }
            }
            if (this.contextSync?.isConversationInvalidated(convId)) {
              return { ok: false, reason: '原会话已触发 Category B 敏感撤回失效。' }
            }
            const catalogLive = this.store.extensionById(BOT_CATALOG_KIND, 'main')
            const botLive = asArray(catalogLive?.assistants).find(a => a.id === assistantId && a.archived !== true)
            const convLive = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
            if (!botLive || !convLive || convLive.archived === true) {
              return { ok: false, reason: '助手或会话已归档或不存在。' }
            }
            if (params.channelId) {
              const chLive = asArray(catalogLive?.channels).find(c => c.id === params.channelId && c.archived !== true)
              const members = asObject(chLive?.settings).memberIds
              if (!chLive || !Array.isArray(members) || !members.includes(assistantId)) {
                return { ok: false, reason: '频道已归档或助手已移出频道成员。' }
              }
            }
            return { ok: true }
          },
          requestApproval: requestGuiApproval,
          traceHooks: {
            onPolicyDenied: (ev) => {
              this.store.commitEffects({
                events: [
                  {
                    jobId,
                    kind: 'botGuiPolicyDenied',
                    payload: ev,
                    createdAt: new Date().toISOString(),
                  },
                ],
              })
              this.onChanged?.()
            },
            onEvidence: (item) => {
              this.store.commitEffects({
                events: [
                  {
                    jobId,
                    kind: 'botGuiEvidence',
                    payload: item as unknown as ModelRow,
                    createdAt: item.createdAt,
                  },
                ],
              })
              this.onChanged?.()
            },
          },
        })
      }

      let liveContextUsage = this.contextSync?.getSession(convId)?.contextUsage ?? null
      let lastPersistedUsageRatio: number | null = liveContextUsage?.ratio ?? null
      let lastPersistedWarningLevel = liveContextUsage?.warningLevel ?? 'unknown'

      const wordStagingDir = guiBroker?.stagingDir ?? join(privateCwd, 'word-staging')
      const wordStagedFiles = new Set<string>()
      const realOrResolve = (p: string): string => {
        const abs = resolve(p)
        try {
          if (existsSync(abs)) return realpathSync(abs)
        } catch {
          // fallback to lexical resolve
        }
        return abs
      }
      const isInsideDir = (targetPath: string, dirPath: string): boolean => {
        const normTarget = realOrResolve(targetPath)
        const normDir = realOrResolve(dirPath)
        return normTarget === normDir || normTarget.startsWith(`${normDir}${sep}`)
      }
      const wordWorkspaceRoots = hasCheckout && params.checkoutRoot && !scopeBlocked
        ? (allowedDirs.length > 0
            ? allowedDirs.map(dir => resolve(params.checkoutRoot!, dir))
            : [resolve(params.checkoutRoot)])
        : []
      const resolveSafeWordReadPath = (rawPath: string): { ok: true; resolvedPath: string } | { ok: false; reason: string } => {
        const trimmed = String(rawPath ?? '').trim()
        if (!trimmed) return { ok: false, reason: 'Word 文档路径不能为空。' }
        const candidatePath = isAbsolute(trimmed)
          ? trimmed
          : params.checkoutRoot && hasCheckout
            ? resolve(params.checkoutRoot, trimmed)
            : resolve(wordStagingDir, trimmed)
        if (!existsSync(candidatePath)) {
          return { ok: false, reason: `Word 文件不存在：${trimmed}` }
        }
        const lst = lstatSync(candidatePath)
        if (lst.isSymbolicLink() || !lst.isFile()) {
          return { ok: false, reason: `禁止读取符号链接或非常规文件：${basename(candidatePath)}` }
        }
        const real = realOrResolve(candidatePath)
        if (isPathInsideSensitiveHomeDir(real, homedir())) {
          return { ok: false, reason: `禁止读取宿主机敏感目录下的文件：${basename(real)}` }
        }
        const inDownloads = Boolean(guiBroker && isInsideDir(real, guiBroker.downloadsDir))
        const inStaging = wordStagedFiles.has(real) && isInsideDir(real, wordStagingDir)
        const inWorkspace = wordWorkspaceRoots.some(root => isInsideDir(real, root))
        if (!inDownloads && !inStaging && !inWorkspace) {
          return {
            ok: false,
            reason: `仅允许读取有效工作区、本轮下载目录或本轮暂存目录内的 Word 文档，已拒绝越界路径：${basename(real)}`,
          }
        }
        return { ok: true, resolvedPath: real }
      }

      editServer = await startEditServer({
        root: params.checkoutRoot ?? privateCwd,
        allowFileTools: hasCheckout && !params.home,
        getContextWatermark: () => liveContextUsage,
        onReadWordDocument: async (input) => {
          const safe = resolveSafeWordReadPath(input.path)
          if (!safe.ok) return { text: safe.reason, isError: true, errorCode: 'unsafe_path' }
          try {
            const inspected = inspectWordDocument(safe.resolvedPath, {
              maxChars: input.maxChars,
              includeHeadersFooters: input.includeHeadersFooters,
              includeComments: input.includeComments,
            })
            return { text: inspected.summaryText }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return { text: `读取 Word 文档失败：${msg}`, isError: true, errorCode: 'word_read_failed' }
          }
        },
        onWriteWordDocument: async (input, signal) => {
          let resolvedTemplatePath: string | undefined
          if (input.templatePath) {
            const safeTpl = resolveSafeWordReadPath(input.templatePath)
            if (!safeTpl.ok) return { text: safeTpl.reason, isError: true, errorCode: 'unsafe_path' }
            resolvedTemplatePath = safeTpl.resolvedPath
          }
          let replacements: Record<string, string> | undefined
          if (input.replacementsJson) {
            try {
              const parsed = JSON.parse(input.replacementsJson)
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { text: 'replacements_json 必须是 JSON 对象（键值对字符串映射）。', isError: true, errorCode: 'invalid_input' }
              }
              replacements = {}
              for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
                if (k.length > 0) replacements[k] = String(v ?? '')
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              return { text: `replacements_json 不是合法 JSON：${msg}`, isError: true, errorCode: 'invalid_input' }
            }
          }

          const targetMode: 'staging' | 'workspace' =
            input.outputTarget ?? (hasCheckout && params.accessMode !== 'readOnly' && !guiBroker ? 'workspace' : 'staging')

          if (targetMode === 'workspace') {
            if (!hasCheckout || !params.checkoutRoot || scopeBlocked) {
              return { text: '当前会话未绑定有效工程工作区，无法写入工作区；请改用 output_target: "staging" 写入本轮暂存目录。', isError: true, errorCode: 'no_checkout' }
            }
            if (params.accessMode === 'readOnly') {
              return { text: '当前会话处于只读权限，禁止向工程工作区写入 Word 文档；若仅用于浏览器上传测试，请使用 output_target: "staging"。', isError: true, errorCode: 'read_only' }
            }
            const rawRel = input.outputPath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
            const normalizedRel = rawRel.toLowerCase().endsWith('.docx') ? rawRel : `${rawRel}.docx`
            if (!normalizedRel || normalizedRel.includes('..') || normalizedRel.startsWith('.git/') || normalizedRel === '.git') {
              return { text: `工作区输出路径不安全：${input.outputPath}`, isError: true, errorCode: 'unsafe_path' }
            }
            if (allowedDirs.length > 0 && !allowedDirs.some(dir => normalizedRel === dir || normalizedRel.startsWith(`${dir}/`))) {
              return { text: `输出路径不在本轮允许写入的目录范围内：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
            }
            const absOut = resolve(params.checkoutRoot, normalizedRel)
            const relCheck = relative(resolve(params.checkoutRoot), absOut)
            if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
              return { text: `输出路径越界工作区：${input.outputPath}`, isError: true, errorCode: 'unsafe_path' }
            }
            if (existsSync(absOut) && lstatSync(absOut).isSymbolicLink()) {
              return { text: `禁止覆盖符号链接目标：${normalizedRel}`, isError: true, errorCode: 'unsafe_path' }
            }
            if (params.accessMode === 'requestEdit') {
              const effSignal = signal ?? controller.signal
              writeApproval ??= requestWriteApproval({ path: normalizedRel, action: 'write' }, effSignal)
              await writeApproval
              effSignal.throwIfAborted()
            }
            await verifyWriteScope()
            try {
              const result = writeWordDocument({
                outputPath: absOut,
                templatePath: resolvedTemplatePath,
                replacements,
                contentMarkdown: input.contentMarkdown,
                appendMarkdown: input.appendMarkdown,
                title: input.title,
              })
              return {
                text: `已写入工作区 Word 文档：${normalizedRel}（${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
            }
          }

          // Staging output: isolated temporary directory, auto-cleaned on round exit, zero git pollution
          const safeFileName = sanitizeWordOutputName(input.outputPath)
          const stagedOut = join(wordStagingDir, safeFileName)
          try {
            const result = writeWordDocument({
              outputPath: stagedOut,
              templatePath: resolvedTemplatePath,
              replacements,
              contentMarkdown: input.contentMarkdown,
              appendMarkdown: input.appendMarkdown,
              title: input.title,
            })
            const realOut = realOrResolve(result.outputPath)
            wordStagedFiles.add(realOut)
            guiBroker?.registerStagedFile(realOut)
            const lines = [
              `已生成本轮受控暂存 Word 文档（docx，${result.bytes} bytes，占位符替换 ${result.replacedCount} 处，新增 ${result.appendedParagraphs} 段 / ${result.appendedTables} 表）。`,
              `文件路径：${realOut}`,
              guiBroker
                ? `下一步可直接调用 cua_browser_set_input_files({ ref: "<file-input-ref>", files: [${JSON.stringify(realOut)}] }) 执行上传（轮次结束后暂存文件自动清理，不污染工程工作区）。`
                : '该文件位于本轮隔离暂存目录，轮次结束后自动清理；如需保存到工程目录，请指定 output_target: "workspace" 与相对路径。',
            ]
            return { text: lines.join('\n') }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return { text: `生成 Word 文档失败：${msg}`, isError: true, errorCode: 'word_write_failed' }
          }
        },
        ...(guiBroker
          ? {
              cuaTools: {
                definitions: guiBroker.toolDefinitions,
                invoke: async (name, args, _signal, toolCallId) => {
                  const res = await guiBroker!.invokeTool(name, args, toolCallId)
                  return {
                    content: res.content,
                    isError: res.isError,
                    errorCode: res.errorCode,
                  }
                },
              },
            }
          : {}),
        ...(params.home && this.home ? {
          onHomeWorkspace: this.home.round({
            ...params.home, assistantId, sandboxMode: params.sandboxMode, ask: askQuestion, claim: this.projectWriteClaimAcquirer,
            signal: controller.signal, emit: emitHomeEvent,
          }),
        } : {}),
        readOnly: params.accessMode === 'readOnly',
        ...(params.accessMode !== 'readOnly' ? {
          beforeWrite: async (target, signal) => {
            if (params.accessMode === 'requestEdit') {
              writeApproval ??= requestWriteApproval(target, signal)
              await writeApproval
            }
            signal.throwIfAborted()
            await verifyWriteScope()
          },
        } : {}),
        // FR-08.2 / CM-Q10: Regular solo/channel chats NEVER write CONTEXT.md or docs/project-facts.md directly.
        allowRepoFactWrite: () => false,
        allowedPath: (relPath) => {
          if (scopeBlocked) return false
          if (!allowedDirs.length) return true
          return allowedDirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
        },
        ...(scopedReadOnlyTools
          ? {
              onSearchMemoryAndHistory: scopedReadOnlyTools.onSearchMemoryAndHistory,
              onReadProjectWiki: scopedReadOnlyTools.onReadProjectWiki,
              onReadSkill: scopedReadOnlyTools.onReadSkill,
            }
          : {}),
        onFileRead: (evt) => {
          if (!hasCheckout) return
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileRead',
                payload: { projectId, path: evt.path, digest: evt.digest, bytes: evt.bytes },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          this.onChanged?.()
        },
        onFileWritten: (evt: DshFileWriteEvent) => {
          if (!hasCheckout) return
          // Persist first; EditServer catches synchronous/rejected errors and atomically rolls back workspace.
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWritten',
                payload: {
                  projectId,
                  path: evt.path,
                  beforeDigest: evt.beforeDigest,
                  afterDigest: evt.afterDigest,
                  bytesWritten: evt.bytesWritten,
                  mode: evt.mode,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          this.onChanged?.()
          const prev = diffs.get(evt.path)
          const afterDec = decodePreview(evt.afterBytes)
          if (!prev) {
            const beforeDec = decodePreview(evt.beforeBytes)
            diffs.set(evt.path, {
              path: evt.path,
              before: beforeDec.text,
              beforeDigest: evt.beforeDigest,
              beforeTruncated: beforeDec.truncated,
              after: afterDec.text,
              afterDigest: evt.afterDigest,
              afterTruncated: afterDec.truncated,
            })
          } else {
            prev.after = afterDec.text
            prev.afterDigest = evt.afterDigest
            prev.afterTruncated = afterDec.truncated
          }
        },
        onFileWriteFailed: (evt) => {
          if (!hasCheckout) return
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'agentFileWriteFailed',
                payload: { projectId, path: evt.path, reason: evt.reason },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          this.onChanged?.()
        },
        onUpdatePlan: (steps) => {
          this.store.commitEffects({
            events: [{ jobId, kind: 'piPlan', payload: { steps }, createdAt: new Date().toISOString() }],
          })
          this.onChanged?.()
        },
        onAskQuestion: askQuestion,
        onAskStructuredInput: this.structuredInputs
          ? async (req, questionSignal) => {
              if (controller.signal.aborted || this.closing || questionSignal.aborted) {
                throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
              }
              const latestRow = this.store.extensionById('job', jobId)
              if (!latestRow) throw new WorkbenchError('NOT_FOUND', '任务记录不存在。', 404)
              const current = recordedJob(latestRow)
              if (terminalJobStatus(String(current.status ?? ''))) {
                throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
              }
              const mergedCtrl = new AbortController()
              const onAbort = () => mergedCtrl.abort()
              const onDisconnect = () => {
                if (controller.signal.aborted) return
                questionDisconnected = true
                editServer?.disarm()
                controller.abort()
                mergedCtrl.abort()
              }
              controller.signal.addEventListener('abort', onAbort, { once: true })
              questionSignal.addEventListener('abort', onDisconnect, { once: true })
              try {
                const { wireText } = await this.structuredInputs!.createAndWait(
                  {
                    jobId,
                    conversationId: convId,
                    sessionKind: 'conversation',
                    isChannel: params.isChannel,
                    isEditRound: params.accessMode !== 'readOnly',
                    request: req,
                  },
                  mergedCtrl.signal,
                  (card) => {
                    const askAt = new Date().toISOString()
                    const waitingJob: ModelRow = { ...current, status: 'waitingInput', updatedAt: askAt }
                    this.store.commitEffects({
                      records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', waitingJob) }],
                      events: [
                        {
                          jobId,
                          kind: 'inputRequested',
                          payload: {
                            requestId: card.id,
                            structuredCardId: card.id,
                            structuredCardType: card.cardType,
                            request: {
                              protocolMethod: 'bot/askStructuredInput',
                              params: {
                                cardType: card.cardType,
                                reason: card.reason,
                                questions: [{ question: card.title, options: card.options.map(o => ({ label: o.label })) }],
                              },
                            },
                          },
                          createdAt: askAt,
                        },
                      ],
                    })
                    this.onChanged?.()
                  },
                )
                const afterRow = this.store.extensionById('job', jobId)
                if (afterRow) {
                  const after = recordedJob(afterRow)
                  if (!terminalJobStatus(String(after.status ?? ''))) {
                    const resumedAt = new Date().toISOString()
                    this.store.commitEffects({
                      records: [{ kind: 'job', id: jobId, payload: encodeDshRecord('job', { ...after, status: 'running', updatedAt: resumedAt }) }],
                      events: [{ jobId, kind: 'inputResolved', payload: { structured: true }, createdAt: resumedAt }],
                    })
                    this.onChanged?.()
                  }
                }
                return wireText
              } finally {
                controller.signal.removeEventListener('abort', onAbort)
                questionSignal.removeEventListener('abort', onDisconnect)
              }
            }
          : undefined,
        onInspectBotSetup: this.conversationalSetup
          ? async (input) => {
              try {
                const res = await this.conversationalSetup!.inspectBotSetup(input)
                return { text: JSON.stringify(res, null, 2) }
              } catch (e) {
                return { text: e instanceof Error ? e.message : String(e), isError: true }
              }
            }
          : undefined,
        onProposeBotSetup: this.conversationalSetup
          ? async (args) => {
              try {
                const proposal = await this.conversationalSetup!.createProposal({
                  conversationId: convId,
                  jobId,
                  sessionKind: 'conversation',
                  rawInput: args,
                  shapingOnlyAssistantId: params.isFirstRunShaping ? assistantId : null,
                })
                return {
                  text: JSON.stringify({
                    ok: true,
                    proposalId: proposal.id,
                    status: proposal.status,
                    summary: proposal.summary,
                    operationsCount: proposal.operations.length,
                    requiresRiskAck: proposal.requiresRiskAck,
                    riskWarnings: proposal.riskWarnings,
                    advisoryNotes: proposal.advisoryNotes,
                    inFlightNotice: proposal.inFlightNotice,
                    note: '配置提案卡已生成并呈现给用户，未确认前不会落盘。',
                  }, null, 2),
                }
              } catch (e) {
                return { text: e instanceof Error ? e.message : String(e), isError: true }
              }
            }
          : undefined,
      })

      const startAt = new Date().toISOString()
      const currentRow = this.store.extensionById('job', jobId)
      if (currentRow) {
        const current = recordedJob(currentRow)
        this.store.commitEffects({
          records: [
            {
              kind: 'job',
              id: jobId,
              payload: encodeDshRecord('job', { ...current, agentStartedAt: startAt, updatedAt: startAt }),
            },
          ],
          events: [{ jobId, kind: 'agentDispatched', payload: { startedAt: startAt }, createdAt: startAt }],
        })
      }

      // Prepare EXIF-stripped, auto-oriented, model-budget-adapted image blocks for multimodal prompt
      const preparedModelImages: Array<{ type: 'image', data: string, mimeType: string }> = []
      if (params.userImages && params.userImages.length > 0 && this.chatMedia) {
        for (const att of params.userImages) {
          const loaded = this.chatMedia.readImage(att.mediaId, { conversationId: convId, roundId: jobId })
          if (!loaded.ok) {
            throw new WorkbenchError('NOT_FOUND', `本轮附带的图片「${att.name}」不可读取（${loaded.reason}）。`, 404)
          }
          const prepped = prepareModelImagePayload(loaded.buffer, {
            maxEdge: params.modelImageResize?.maxDimension,
            maxBytes: params.modelImageResize?.maxBytes,
          })
          preparedModelImages.push({
            type: 'image',
            data: prepped.data,
            mimeType: prepped.mimeType,
          })
        }
      }

      const registry = getDefaultAgentRuntimeRegistry()
      const sessionsDir = join(this.store.directory, `bot-${host}-sessions`, convId)
      const res = await registry.runTurn(host, {
        dataDir: this.store.directory,
        runId: jobId,
        privateCwd,
        workingDir: params.workingDir,
        sessionsDir,
        sessionId: params.priorDshSessionId,
        sessionFile: params.priorPiSessionFile,
        prompt: params.prompt,
        ...(preparedModelImages.length > 0 ? { images: preparedModelImages } : {}),
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        readOnly: params.accessMode === 'readOnly',
        sandboxMode: params.sandboxMode,
        extensionPolicy: params.extensionPolicy,
        extensionSkipReason: params.extensionSkipReason,
        hasProjectCheckout: params.hasValidCheckout,
        editServer,
        signal: controller.signal,
        onConfiguration: (cfg) => {
          this.store.commitEffects({
            events: [
              {
                jobId,
                kind: 'acpConfiguration',
                payload: {
                  host: cfg.host,
                  provider: cfg.provider,
                  model: cfg.model,
                  version: cfg.version,
                  thinkingLevel: cfg.thinkingLevel,
                  readOnly: cfg.readOnly,
                  sandboxMode: params.sandboxMode,
                  sandboxTriggerSource: params.sandboxTriggerSource,
                  extensionPolicy: params.extensionPolicy,
                },
                createdAt: new Date().toISOString(),
              },
            ],
          })
          this.onChanged?.()
        },
        onEvent: (kind, payload) => {
          if (kind === 'hostCompacted' || kind === 'botHostCompacted') {
            observedHostCompacted = true
          }
          if (kind === 'acpContextUsage' && payload && typeof payload === 'object') {
            const p = payload as { used?: unknown; size?: unknown }
            const usedVal = typeof p.used === 'number' && Number.isFinite(p.used) ? p.used : null
            const sizeVal = typeof p.size === 'number' && Number.isFinite(p.size) ? p.size : null
            if (usedVal !== null) {
              const nextUsage = computeContextUsageSnapshot({
                used: usedVal,
                size: sizeVal ?? liveContextUsage?.size ?? null,
                model: params.model,
              })
              liveContextUsage = nextUsage
              const levelChanged = nextUsage.warningLevel !== lastPersistedWarningLevel
              const ratioDelta =
                nextUsage.ratio !== null && lastPersistedUsageRatio !== null
                  ? Math.abs(nextUsage.ratio - lastPersistedUsageRatio)
                  : nextUsage.ratio !== null
                    ? 1
                    : 0
              if (levelChanged || ratioDelta >= 0.02) {
                lastPersistedUsageRatio = nextUsage.ratio
                lastPersistedWarningLevel = nextUsage.warningLevel
                const existingSess = this.store.extensionById(BOT_SESSION_KIND, convId)
                if (existingSess) {
                  this.store.saveExtension(BOT_SESSION_KIND, convId, {
                    ...existingSess,
                    contextUsage: nextUsage,
                    updatedAt: new Date().toISOString(),
                  } as ModelRow)
                }
              }
            }
          }
          this.store.commitEffects({
            events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
          })
          this.onChanged?.()
        },
      })
      const nextSessionFile = res.sessionFile ?? registry.prepareSession(host, { sessionsDir }).sessionFile
      const liveSession = this.contextSync?.getSession(convId)
      const usageSnapshot = computeContextUsageSnapshot({
        used: res.latestContextUsed,
        size: res.latestContextSize,
        model: res.model ?? params.model,
      })
      const turnCompacted = observedHostCompacted || Boolean(res.hostCompacted)
      if (turnCompacted && !observedHostCompacted) {
        this.store.commitEffects({
          events: [
            {
              jobId,
              kind: 'hostCompacted',
              payload: { host, notice: '检测到宿主发生压缩，下轮将自动冷重建并重注静态基线。' },
              createdAt: new Date().toISOString(),
            },
          ],
        })
      }
      const nextSession: StoredConversationSession = {
        host,
        assistantId,
        roundCount: nextRoundCount,
        staticBaselineDigest: params.staticBaselineDigest,
        ...(res.sessionId ? { dshSessionId: res.sessionId } : {}),
        ...(nextSessionFile ? { piSessionFile: nextSessionFile } : {}),
        seenMemories: params.seenMemories,
        seenProjectFacts: params.seenProjectFacts,
        seenSkills: params.seenSkills,
        seenRepoFactsDigest: params.seenRepoFactsDigest,
        seenRepoFactsSecurityState: params.seenRepoFactsSecurityState,
        readSkillIds: [...readSkillsInTurn],
        hostCompacted: turnCompacted,
        ...(params.usedManualSkill ? { usedManualSkill: true } : {}),
        invalidatedNeedsFresh: liveSession?.invalidatedNeedsFresh === true,
        invalidatedReason: liveSession?.invalidatedReason ?? null,
        invalidatedAt: liveSession?.invalidatedAt ?? null,
        contextUsage: usageSnapshot,
        updatedAt: new Date().toISOString(),
      }
      this.store.saveExtension(BOT_SESSION_KIND, convId, nextSession as unknown as ModelRow)
      resultPayload = {
        sessionId: res.sessionId,
        ...(nextSessionFile ? { sessionFile: nextSessionFile } : {}),
        stopReason: res.stopReason,
        model: res.model,
        contextUsage: usageSnapshot,
        ...(turnCompacted ? { hostCompacted: true } : {}),
      }
    } catch (error) {
      if (observedHostCompacted) {
        const prevSess = this.store.extensionById(BOT_SESSION_KIND, convId)
        this.store.saveExtension(BOT_SESSION_KIND, convId, {
          ...(prevSess ?? {}),
          host,
          assistantId,
          hostCompacted: true,
          updatedAt: new Date().toISOString(),
        } as ModelRow)
      }
      const msg = error instanceof Error ? error.message : String(error)
      const isCancel = controller.signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      finalStatus = isCancel ? 'canceled' : 'failed'
      finalError = isCancel
        ? null
        : {
            code: error instanceof WorkbenchError ? error.code : 'IO',
            message: msg,
          }
    } finally {
      if (questionDisconnected || (waiters.size > 0 && !controller.signal.aborted)) {
        finalStatus = 'interrupted'
        finalError = { code: 'INTERRUPTED', message: '等待答复时宿主连接中断。原问题可用于准备续办。' }
        editServer?.disarm()
        controller.abort()
      }
      this.structuredInputs?.expireForJob(jobId, finalStatus)
      await editServer?.close()
      await guiBroker?.cleanup({ crashed: finalStatus === 'failed' || finalStatus === 'interrupted' })
      rmSync(privateCwd, { recursive: true, force: true })
      approvalClaim?.release()
      params.writeClaim?.release()
    }

    if (this.closing) {
      this.activeJobs.delete(jobId)
    // FR-04.2: Converge first-run shaping state (completed on success/explicit stop/output/manual instruction; eligible only on clean failure with zero output and empty instruction)
    if (params.isFirstRunShaping) {
      const catRaw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
      const curBot = asArray(catRaw?.assistants).find(a => String(a.id) === assistantId)
      const curInstruction = String(asObject(curBot?.settings).instruction ?? '').trim()
      const producedOutput = this.readLatestAgentText(jobId).trim().length > 0
      const shouldComplete = finalStatus === 'completed' || finalStatus === 'canceled' || producedOutput || curInstruction.length > 0
      this.store.saveExtension(BOT_FIRST_RUN_SHAPING_KIND, assistantId, {
        state: shouldComplete ? 'completed' : 'eligible',
        reason: shouldComplete ? finalStatus : 'transient_failure_no_output',
        updatedAt: new Date().toISOString(),
      })
    }
      return
    }

    const endAt = new Date().toISOString()
    const files = [...diffs.values()].map(diff => ({
      path: diff.path,
      before: diff.before,
      after: diff.after,
      beforeDigest: diff.beforeDigest,
      afterDigest: diff.afterDigest,
      truncated: diff.beforeTruncated || diff.afterTruncated,
    }))
    const guiEvidenceIndex = guiBroker && this.guiControl
      ? this.guiControl.mediaStore.listEvidenceItems(jobId)
      : []
    const capturedEvidence: ModelRow = {
      captured: true,
      changeCount: files.length,
      files,
      ...(guiEvidenceIndex.length > 0 ? { guiEvidence: guiEvidenceIndex } : {}),
    }

    const memoryCandidate =
      !params.isChannel && finalStatus === 'completed'
        ? proposeMemoryCandidate(this.store, assistantId, convId, jobId, params.rawPrompt, this.memoryFacts)
        : false
    if (resultPayload) {
      resultPayload = { ...resultPayload, memoryCandidate }
    } else if (memoryCandidate) {
      resultPayload = { memoryCandidate }
    }

    const finalReplyText = this.readLatestAgentText(jobId)
    const fullRoundReplyText = this.readFullRoundAgentText(jobId)
    const latestRow = this.store.extensionById('job', jobId)
    if (latestRow) {
      const latest = recordedJob(latestRow)
      const latestBot = asObject(latest.bot)
      const settledJob: ModelRow = {
        ...latest,
        status: finalStatus,
        updatedAt: endAt,
        // GAP-08: Persist reply excerpt on settled job for fast FTS5 full-text search.
        replyExcerpt: finalReplyText.slice(0, 4000),
        result: resultPayload,
        error: finalError,
      }
      this.store.commitEffects({
        records: [
          { kind: 'job', id: jobId, payload: encodeDshRecord('job', settledJob) },
          { kind: BOT_EVIDENCE_KIND, id: jobId, payload: capturedEvidence },
        ],
        events: [
          {
            jobId,
            kind: 'finished',
            payload: {
              status: finalStatus,
              ...(finalError ? { error: finalError } : {}),
            },
            createdAt: endAt,
          },
        ],
      })
      if (fullRoundReplyText) {
        new BotCanvasSnapshotRepository(this.store).recordRoundCanvases({
          conversationId: convId,
          roundId: jobId,
          roundIndex: nextRoundCount,
          rawPrompt: params.rawPrompt,
          replyText: fullRoundReplyText,
          assistantId,
          assistantName: String(latestBot.assistantName ?? '助手'),
          createdAt: endAt,
        })
      }
    }

    // FR-05.1: Deterministic zero-LLM episodic work log write (Fail-Closed secret scan inside service).
    this.episodicLog?.record({
      scopeKind: params.isChannel ? 'channel' : 'solo',
      assistantId,
      channelId: params.channelId,
      conversationId: convId,
      projectId: params.boundProjectId,
      roundId: jobId,
      title: params.convTitle || params.rawPrompt.slice(0, 60),
      summary: finalStatus === 'completed'
        ? (finalReplyText || params.rawPrompt).slice(0, 240)
        : '',
      filesChangedCount: files.length,
      outcome: (finalStatus === 'completed' || finalStatus === 'canceled' || finalStatus === 'interrupted')
        ? finalStatus
        : 'failed',
    })
    // FR-03.2: Mark any active handoffReady draft for this conversation as regular stale (`handoffStaleRegular`).
    this.handoff?.onConversationRoundAdded(convId)

    this.activeJobs.delete(jobId)
    // FR-04.2: Converge first-run shaping state (completed on success/explicit stop/output/manual instruction; eligible only on clean failure with zero output and empty instruction)
    if (params.isFirstRunShaping) {
      const catRaw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
      const curBot = asArray(catRaw?.assistants).find(a => String(a.id) === assistantId)
      const curInstruction = String(asObject(curBot?.settings).instruction ?? '').trim()
      const producedOutput = this.readLatestAgentText(jobId).trim().length > 0
      const shouldComplete = finalStatus === 'completed' || finalStatus === 'canceled' || producedOutput || curInstruction.length > 0
      this.store.saveExtension(BOT_FIRST_RUN_SHAPING_KIND, assistantId, {
        state: shouldComplete ? 'completed' : 'eligible',
        reason: shouldComplete ? finalStatus : 'transient_failure_no_output',
        updatedAt: new Date().toISOString(),
      })
    }
    // FR-04.2: Settle queued notes for solo conversations (readyToSend by default, at most 1 strictly read-only auto-continue,
    // or retain as unconsumed_retained on failure/stop/cancel).
    if (!params.isChannel && this.queuedNotes) {
      const settled = this.queuedNotes.onConversationRoundFinished(convId, {
        succeeded: finalStatus === 'completed',
        isHeartbeatRound: false,
        reason: finalStatus,
      })
      if (settled.action === 'auto_continue_readonly' && settled.combinedPrompt) {
        const liveConv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
        if (liveConv && liveConv.archived !== true && !this.contextSync?.isConversationInvalidated(convId)) {
          const liveDraft = asObject(liveConv.draft)
          void this.start(
            convId,
            {
              requestId: `qauto_${newId().slice(0, 16)}`,
              prompt: settled.combinedPrompt,
              assistantId,
              version: Number(liveConv.version ?? 0),
              draftVersion: Number(liveDraft.version ?? 0),
              grantId: null, // Strictly read-only: NEVER inherits edit authorization!
            },
            { fromQueuedNote: true },
          ).catch((err) => {
            const msg = err instanceof Error ? err.message : String(err)
            this.queuedNotes?.revertConsumedToRetained(settled.notes.map(n => n.id), `自动只读续跑未能启动：${msg}`)
          })
        } else {
          this.queuedNotes.revertConsumedToRetained(settled.notes.map(n => n.id), '原会话已归档或已失效，已保留未消费条目。')
        }
      }
    }
    this.onChanged?.()
  }

  /**
   * FR-01.2 / Wave 3.5 FR-02.3: Execute one strictly read-only Heartbeat follow-up using the
   * real assistant & solo-chat context (zero file writes, zero edit grant, zero draft mutation,
   * zero setup/question tools).
   */
  async runReadOnlyHeartbeat(watcher: StoredBotWatcher): Promise<string> {
    const convId = watcher.conversationId
    if (!convId) {
      throw new WorkbenchError('INVALID_INPUT', 'Heartbeat 缺少目标单聊会话 ID。')
    }
    if (this.contextSync?.isConversationInvalidated(convId)) {
      throw new WorkbenchError('CONFLICT', '原会话上下文已失效，请新建干净会话后按需重设。', 409)
    }
    if (this.isConversationBusy(convId)) {
      throw new WorkbenchError('CONFLICT', '单聊会话当前忙碌，禁止抢占。', 409)
    }
    const conv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
    if (!conv || conv.archived === true) {
      throw new WorkbenchError('CONFLICT', '目标单聊会话不存在或已归档。', 409)
    }
    const catalogRaw = this.store.extensionById(BOT_CATALOG_KIND, 'main')
    const assistants = asArray(catalogRaw?.assistants)
    const assistant = assistants.find(a => a.id === conv.ownerId && a.archived !== true)
    if (!assistant) {
      throw new WorkbenchError('CONFLICT', '所属助手不存在或已归档。', 409)
    }
    const assistantId = String(assistant.id)
    const assistantSettings = asObject(assistant.settings)
    const assistantName = String(assistantSettings.name ?? assistantId)
    const profile = typeof assistantSettings.profile === 'string' ? assistantSettings.profile : 'custom'
    const profileInstruction = PROFILE_INSTRUCTIONS[profile] ?? ''
    const assistantInstruction = String(assistantSettings.instruction ?? '')
    const options = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, assistantId))
    const savedMemories = options.memoryEnabled
      ? options.memories
          .filter(m => m.state === 'saved' && m.archived !== true && m.pinned !== false && typeof m.text === 'string')
          .map(m => String(m.text))
      : []
    const priorTurns = this.resolvePriorTurns(convId).slice(-4)
    const runtime = asObject(conv.runtime ?? assistantSettings.runtime)
    const registry = getDefaultAgentRuntimeRegistry()
    const preferredHost = registry.resolveDefaultHost(runtime.host)
    const rawModel = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
      ? (runtime.model as { provider?: unknown, id?: unknown })
      : null
    const requestedModel = rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
      ? { provider: rawModel.provider, id: rawModel.id }
      : null
    if (registry.requiresExplicitModel(preferredHost) && !requestedModel) {
      const hostName = registry.get(preferredHost)?.displayName ?? preferredHost
      throw new WorkbenchError('INVALID_INPUT', `该 ${hostName} 助手尚未选择模型，无法执行自动跟进。`, 400)
    }

    const resolved = await registry.resolveAvailableHost(this.store.directory, {
      preferredHost,
      selectedModel: requestedModel,
      requireIsolated: false,
    })
    const host: AgentHostKind | null = resolved?.host ?? null
    const actualModel = resolved?.model ?? null

    const heartbeatPrompt = [
      `你是 YSS 工作台助手「${assistantName}」，正在执行一次严格只读的定时单聊跟进（Heartbeat）。`,
      '绝对禁令：不得修改任何文件、不得申请编辑授权、不得发起工具调用或配置提案，仅输出一段简明扼要的中文跟进观察摘要（不超过 300 字）。',
      profileInstruction ? `# Profile 默认规则\n${profileInstruction}` : '',
      assistantInstruction.trim() ? `# 角色指令\n${assistantInstruction.trim()}` : '',
      savedMemories.length ? `# 已保存长期偏好\n${savedMemories.map((m, i) => `${i + 1}. ${m}`).join('\n')}` : '',
      priorTurns.length
        ? `# 最近单聊上下文\n${priorTurns.map((t, i) => `第 ${i + 1} 轮 用户：${t.prompt.slice(0, 400)}\n助手：${t.reply.slice(0, 600)}`).join('\n\n')}`
        : '# 最近单聊上下文\n（尚无历史对话）',
      `# 本次跟进检查目标\n${watcher.prompt || watcher.title}`,
    ].filter(Boolean).join('\n\n')

    if (!host) {
      // Host temporarily unavailable: surface as transient_error in BotWatcherService so checksUsed is NOT decremented.
      throw new WorkbenchError('NOT_READY', '本机 Pi/DSH 宿主当前未就绪，本次 Heartbeat 记为临时异常（不扣减检查次数）。', 503)
    }

    const runId = newId()
    const privateCwd = join(this.store.directory, 'tmp', 'bot-heartbeat-cwd', runId)
    mkdirSync(privateCwd, { recursive: true })
    try {
      const res = await registry.runTurn(host, {
        dataDir: this.store.directory,
        runId,
        privateCwd,
        prompt: heartbeatPrompt,
        model: actualModel,
        readOnly: true,
      })
      const text = (res.text || '').trim().slice(0, 1200)
      return text || `只读跟进完成（${assistantName}）：当前会话暂无新增待办变化。`
    } finally {
      try { rmSync(privateCwd, { recursive: true, force: true }) } catch {}
    }
  }

  /** Cancel an active job (`POST /api/jobs/:id/cancel`). */
  cancelJob(jobId: string): ModelRow {
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    if (terminalJobStatus(String(job.status ?? ''))) {
      return job
    }
    const active = this.activeJobs.get(id)
    if (active) {
      const now = new Date().toISOString()
      const nextJob: ModelRow = { ...job, status: 'stopping', updatedAt: now }
      this.store.commitEffects({
        records: [{ kind: 'job', id, payload: encodeDshRecord('job', nextJob) }],
      })
      for (const [, waiter] of active.waiters) {
        waiter.reject(new WorkbenchError('CANCELED', '本轮已被取消。', 409))
      }
      active.waiters.clear()
      this.structuredInputs?.expireForJob(id, 'stopped_by_user')
      active.controller.abort()
      this.onChanged?.()
      return nextJob
    }
    const deliveryCanceled = this.onCancelDelivery?.(id)
    if (deliveryCanceled) {
      this.onChanged?.()
      return deliveryCanceled
    }
    return job
  }

  /** Submit an answer for a waiting question input (`POST /api/jobs/:id/input`). */
  answerInput(jobId: string, body: unknown, homeOwner = false, canApproveGui = homeOwner): ModelRow {
    const id = opaqueId.parse(jobId)
    const parsed = inputSchema.parse(body)
    const job = readJob(this.store, id, true)
    const bot = asObject(job.bot)
    if (bot.homeWorkspace === true && !homeOwner) {
      throw new WorkbenchError('FORBIDDEN', 'Home 会话的答复请从本机工作台办理。', 403)
    }
    const approval = asObject(bot.writeApproval)
    const isWriteApproval = approval.id === parsed.requestId
    const guiApproval = asObject(bot.guiApproval)
    const isGuiApproval = guiApproval.id === parsed.requestId
    if (isGuiApproval && !canApproveGui) {
      throw new WorkbenchError(
        'FORBIDDEN',
        '桌面与浏览器控制单次审批（切前台或跨边界文件上传）仅允许本机桌面（owner）或本机浏览器（local）答复，DSH 入口不可代批。',
        403,
      )
    }
    if (isGuiApproval && guiApproval.answer != null) {
      if (guiApproval.answer === parsed.value) return job
      throw new WorkbenchError('CONFLICT', '已记录此桌面控制审批的答复。', 409)
    }
    if (isGuiApproval && parsed.value !== 'allow' && parsed.value !== 'deny') {
      throw new WorkbenchError('INVALID_INPUT', '请选择批准单次执行或拒绝。')
    }
    if (isWriteApproval && approval.answer != null) {
      if (approval.answer === parsed.value) return job
      throw new WorkbenchError('CONFLICT', '已记录此写入确认的答复。', 409)
    }
    if (isWriteApproval && parsed.value !== 'allow' && parsed.value !== 'deny') {
      throw new WorkbenchError('INVALID_INPUT', '请选择允许本轮写入或继续只读。')
    }
    if (terminalJobStatus(String(job.status ?? ''))) {
      throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
    }
    const active = this.activeJobs.get(id)
    const waiter = active?.waiters.get(parsed.requestId)
    if (!active || !waiter) {
      throw new WorkbenchError('NOT_FOUND', '没有等待答复的请求。', 404)
    }
    const convSession = this.contextSync?.getSession(active.conversationId)
    if (convSession?.invalidatedNeedsFresh || convSession?.waitingRoundInvalidated) {
      throw new WorkbenchError('CONFLICT', '原会话已因敏感撤回或配置变更失效，不可继续作答，请新建干净会话。', 409)
    }
    const now = new Date().toISOString()
    const nextJob: ModelRow = {
      ...job, status: active.waiters.size > 1 ? 'waitingInput' : 'running', updatedAt: now,
      ...(isWriteApproval ? { bot: { ...bot, writeApproval: { ...approval, status: 'checking', answer: parsed.value } } } : {}),
      ...(isGuiApproval ? { bot: { ...bot, guiApproval: { ...guiApproval, status: 'checking', answer: parsed.value } } } : {}),
    }
    const answerText = typeof parsed.value === 'string' ? parsed.value : JSON.stringify(parsed.value ?? null)
    this.store.commitEffects({
      records: [{ kind: 'job', id, payload: encodeDshRecord('job', nextJob) }],
      events: [
        { jobId: id, kind: 'inputResolved', payload: { requestId: parsed.requestId, value: parsed.value }, createdAt: now },
        ...(isWriteApproval || isGuiApproval ? [] : [{ jobId: id, kind: 'botQuestionResult', payload: { requestId: parsed.requestId, answer: answerText }, createdAt: now }]),
      ],
    })
    waiter.resolve(parsed.value)
    this.onChanged?.()
    return nextJob
  }

  /** Build step/timeline trace for a normal Bot round (`GET /api/bots/:id/rounds/:job/trace`). */
  trace(conversationId: string, jobId: string, viewer?: { restricted?: boolean, reason?: string | null }): ModelRow {
    return buildBotRoundTrace(this.store, conversationId, jobId, viewer)
  }

  /** Build workspace read/write/failure/delivery evidence for a Bot round (`GET /api/bots/:id/rounds/:job/evidence`). */
  evidence(conversationId: string, jobId: string): ModelRow {
    const convId = opaqueId.parse(conversationId)
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    const bot = asObject(job.bot)
    if ((job.kind !== 'botRound' && job.kind !== 'bot') || bot.conversationId !== convId) {
      throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
    }

    const events = this.store.fileActivityEvents(id)
    const reads: string[] = []
    const writes: string[] = []
    const writeFailures: Array<{ path?: string, reason: string }> = []
    const readSet = new Set<string>()
    const writeSet = new Set<string>()

    for (const evt of events) {
      const p = evt.payload
      if (evt.kind === 'agentFileRead' && typeof p.path === 'string' && !readSet.has(p.path)) {
        readSet.add(p.path)
        reads.push(p.path)
      } else if (evt.kind === 'agentFileWritten' && typeof p.path === 'string' && !writeSet.has(p.path)) {
        writeSet.add(p.path)
        writes.push(p.path)
      } else if (evt.kind === 'agentFileWriteFailed') {
        writeFailures.push({
          ...(typeof p.path === 'string' ? { path: p.path } : {}),
          reason: typeof p.reason === 'string' ? p.reason : '写入未成功。',
        })
      }
    }

    const stored = this.store.extensionById(BOT_EVIDENCE_KIND, id)
    const activeRun = this.activeJobs.get(id)
    const rawFiles: ModelRow[] = stored
      ? asArray(stored.files)
      : activeRun
        ? [...activeRun.diffs.values()].map(d => ({
            path: d.path,
            before: d.before,
            after: d.after,
            beforeDigest: d.beforeDigest,
            afterDigest: d.afterDigest,
            truncated: d.beforeTruncated || d.afterTruncated,
          }))
        : []

    const files = rawFiles.map(file => ({
      path: String(file.path ?? ''),
      before: typeof file.before === 'string' ? file.before : null,
      after: typeof file.after === 'string' ? file.after : null,
      beforeDigest: typeof file.beforeDigest === 'string' ? file.beforeDigest : null,
      afterDigest: typeof file.afterDigest === 'string' ? file.afterDigest : null,
      confirmed: writeSet.has(String(file.path ?? '')),
      truncated: file.truncated === true,
    }))

    const captured = stored ? stored.captured === true : false
    const changeCount = stored && typeof stored.changeCount === 'number' ? stored.changeCount : files.length
    const expectedDelivery = Array.isArray(bot.expectedDelivery)
      ? bot.expectedDelivery.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
      : []

    const report: ModelRow = {
      captured,
      changeCount,
      reads,
      writes,
      writeFailures,
      files,
    }
    if (expectedDelivery.length > 0) {
      report.delivery = expectedDelivery.map(label => ({
        label,
        state: 'unverified',
        detail: '当前对话轮次未自动校验预期交付物。',
      }))
    }
    return report
  }
}
