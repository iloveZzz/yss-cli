import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { pinProjectCheckout } from './bot-delivery-worktree.js'
import type { BotMemoryFactsService } from './bot-memory-facts.js'
import type { BotQueuedNotesService } from './bot-queued-notes.js'
import {
  dshSessionAvailable,
  probeDsh,
  runDshAcpPrompt,
  startEditServer,
  type DshFileWriteEvent,
  type EditServerHandle,
} from './dsh-acp.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from './history.js'
import { readJob } from './local-activities.js'
import type { LocalBots } from './local-bots.js'
import {
  computeBotFolderScope,
  discoverAssistantSkillsWithContent,
  parseBotAssistantOptions,
  proposeMemoryCandidate,
  type BotFolderScope,
  type LocalBotsAdmin,
} from './local-bots-admin.js'
import { findLatestPiSessionFile, probePi, runPiRpcPrompt } from './pi-runtime.js'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, type Workbench } from './workbench.js'

const BOT_CATALOG_KIND = 'botCatalog'
const BOT_CONVERSATION_KIND = 'botConversation'
const BOT_OPTIONS_KIND = 'botAssistantOptions'
const BOT_EVIDENCE_KIND = 'botEvidence'
const BOT_SESSION_KIND = 'botConversationSession'
import {
  asArray,
  asObject,
  composeBotPrompt,
  decodePreview,
  inputSchema,
  PREVIEW_BYTES,
  PROFILE_INSTRUCTIONS,
  sendSchema,
  type FileDiffRecord,
} from './local-bot-prompt.js'
import { buildBotRoundTrace } from './local-bot-trace.js'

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
  ) {}

  setMemoryFacts(service: BotMemoryFactsService): void {
    this.memoryFacts = service
  }

  setQueuedNotes(service: BotQueuedNotesService): void {
    this.queuedNotes = service
  }

  /** FR-02.3: True whenever conversation has an active, pending-accept, waiting-input, or unverified round. */
  isConversationBusy(conversationId: string): boolean {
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
      const nextJob: ModelRow = {
        ...rec,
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
    }
    const tmpCwdRoot = join(this.store.directory, 'tmp', 'bot-cwd')
    if (existsSync(tmpCwdRoot)) {
      rmSync(tmpCwdRoot, { recursive: true, force: true })
    }
  }

  /** Abort active Bot rounds and wait briefly for temp workspaces and edit servers to close cleanly. */
  async close(): Promise<void> {
    this.closing = true
    const runs = [...this.activeJobs.values()]
    for (const run of runs) {
      for (const [, waiter] of run.waiters) {
        waiter.reject(new WorkbenchError('CANCELED', '工作台正在关闭。', 409))
      }
      run.waiters.clear()
      run.controller.abort()
    }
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
    for (;;) {
      const page = this.store.jobEvents(jobId, cursor)
      for (const evt of page.items) {
        if (evt.kind === 'item/completed') {
          const payload = asObject(evt.payload)
          const item = asObject(payload.item)
          if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
            latest = item.text.trim()
          }
        }
      }
      if (!page.hasMore || page.items.length === 0) break
      cursor = page.nextAfter
    }
    return latest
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
    return lastAgentText ? lastAgentText.slice(0, 4000) : null
  }

  private resolvePriorTurns(conversationId: string): Array<{ assistantName: string, prompt: string, reply: string }> {
    const { rounds } = this.bots.conversation(conversationId)
    return rounds.slice(-6).map((round) => {
      const bot = asObject(round.bot)
      return {
        assistantName: String(bot.assistantName ?? bot.assistantId ?? '助手'),
        prompt: String(bot.prompt ?? ''),
        reply: this.readLatestAgentText(String(round.id)).slice(0, 2000),
      }
    })
  }

  /** Accept and dispatch a normal Bot conversation turn (`POST /api/bots/:id/rounds`). */
  async start(conversationId: string, body: unknown): Promise<ModelRow> {
    if (this.closing) {
      throw new WorkbenchError('CONFLICT', '工作台正在关闭，暂不受理新任务。', 409)
    }
    const convId = opaqueId.parse(conversationId)
    const parsed = sendSchema.parse(body)
    const trimmedPrompt = parsed.prompt.trim()
    if (!trimmedPrompt) {
      throw new WorkbenchError('INVALID_INPUT', '请输入任务描述。')
    }

    const existing = this.store.jobByRequest(parsed.requestId)
    if (existing) {
      const rec = recordedJob(existing)
      const bot = asObject(rec.bot)
      if (
        rec.kind === 'botRound'
        && bot.conversationId === convId
        && bot.assistantId === parsed.assistantId
        && bot.prompt === trimmedPrompt
        && (bot.grantId ?? null) === parsed.grantId
      ) {
        return rec
      }
      throw new WorkbenchError('CONFLICT', '请求标识已用于不同的 Bot 任务。', 409)
    }

    this.pendingAccepts.set(parsed.requestId, convId)
    try {
      return await this.admin.runWithConversationLock(convId, async () => {
        const raced = this.store.jobByRequest(parsed.requestId)
        if (raced) {
          return recordedJob(raced)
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

        const convVersion = typeof conv.version === 'number' ? conv.version : 0
        if (convVersion !== parsed.version) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409)
        }

        const view = this.bots.conversation(convId)
        const rounds = view.rounds
        if (rounds.some(r => !terminalJobStatus(String(r.status ?? '')))) {
          throw new WorkbenchError('CONFLICT', '当前仍有未结束的执行轮次。', 409)
        }

        const rawDraft = asObject(conv.draft)
        if (Number(rawDraft.version ?? 0) !== parsed.draftVersion) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
        }
        if (String(rawDraft.text ?? '').trim() !== trimmedPrompt) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '任务草稿已变化，请重新保存草稿。', 409)
        }
        if (rawDraft.needsRecipient === true) {
          throw new WorkbenchError('CONFLICT', '点名助手已移出过，请重新选择接手助手。', 409)
        }

        const channel = channels.find(c => c.id === conv.ownerId)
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
        const host = runtime.host === 'dsh' || runtime.host === 'pi' ? runtime.host : null
        if (!host) {
          throw new WorkbenchError('NOT_IMPLEMENTED', `暂不支持宿主：${String(runtime.host ?? 'unknown')}`, 501)
        }
        const rawModel = runtime.model && typeof runtime.model === 'object' && !Array.isArray(runtime.model)
          ? (runtime.model as { provider?: unknown, id?: unknown })
          : null
        const requestedModel = rawModel && typeof rawModel.provider === 'string' && typeof rawModel.id === 'string'
          ? { provider: rawModel.provider, id: rawModel.id }
          : null
        const thinkingLevel = typeof runtime.thinkingLevel === 'string' ? runtime.thinkingLevel : null

        const options = parseBotAssistantOptions(this.store.extensionById(BOT_OPTIONS_KIND, parsed.assistantId))

        let edit = false
        let grantObj: ModelRow | null = null
        let checkoutSnapshot: ModelRow | null = null
        let checkoutRoot: string | null = null
        let folderScope: BotFolderScope | null = null

        const storedCheckout = conv.checkout && typeof conv.checkout === 'object' && !Array.isArray(conv.checkout)
          ? (conv.checkout as ModelRow)
          : null
        if (storedCheckout && typeof storedCheckout.projectId === 'string') {
          const project = this.workbench.project(storedCheckout.projectId)
          if (project.active !== true) {
            throw new WorkbenchError('CONFLICT', '所关联工程已停用，请重新核对工程。', 409)
          }
          checkoutRoot = getRoot(project)
          const pinned = await pinProjectCheckout(storedCheckout.projectId, checkoutRoot)
          checkoutSnapshot = {
            projectId: pinned.projectId,
            name: String(project.name ?? pinned.projectId),
            path: pinned.rootPath,
            branch: pinned.expectedBranch,
            head: pinned.expectedHead,
            digest: pinned.gitBaseline.indexDigest,
          }
          folderScope = computeBotFolderScope(options, pinned.projectId, pinned.rootPath)
        }

        if (parsed.grantId) {
          const activeGrant = asObject((view.conversation as ModelRow).grant)
          if (
            !activeGrant.id
            || activeGrant.id !== parsed.grantId
            || activeGrant.assistantId !== parsed.assistantId
            || rounds.some(r => asObject(r.bot).grantId === parsed.grantId)
          ) {
            throw new WorkbenchError('CONFLICT', '本轮编辑授权已失效，请重新授权或撤回后发送。', 409)
          }
          if (!checkoutSnapshot || !folderScope) {
            throw new WorkbenchError('CONFLICT', '关联工程已移除，请重新核对授权。', 409)
          }
          if (activeGrant.checkout !== checkoutSnapshot.digest) {
            throw new WorkbenchError('CONFLICT', '工程检出已变化，本轮编辑授权已失效。', 409)
          }
          const grantScope = asObject(activeGrant.folderScope)
          const grantDirs = Object.keys(asObject(grantScope.directories)).sort()
          const currentDirs = Object.keys(folderScope.directories).sort()
          if (
            grantScope.mode !== folderScope.mode
            || grantDirs.length !== currentDirs.length
            || grantDirs.some((d, idx) => d !== currentDirs[idx])
          ) {
            throw new WorkbenchError('CONFLICT', '助手目录范围已变化，请重新授权编辑。', 409)
          }
          if (options.permission === 'readOnly' || folderScope.reason) {
            throw new WorkbenchError('CONFLICT', folderScope.reason ?? '助手工程权限上限为仅只读。', 409)
          }
          edit = true
          grantObj = activeGrant
        }

        let probeIdentity: string | null = null
        let actualModel: { provider: string, id: string } | null = null
        if (host === 'dsh') {
          const probe = await probeDsh(this.store.directory, { selectedModel: requestedModel })
          if (!probe.status.available) {
            throw new WorkbenchError('NOT_READY', probe.status.message || 'DSH 宿主当前不可用。', 503)
          }
          probeIdentity = probe.runtimeIdentity
          actualModel = probe.status.model
        } else {
          const probe = await probePi(this.store.directory, { selectedModel: requestedModel })
          if (!probe.status.available) {
            throw new WorkbenchError('NOT_READY', probe.status.message || 'Pi 宿主当前不可用。', 503)
          }
          probeIdentity = probe.runtimeIdentity
          actualModel = probe.status.model
        }

        if (edit && grantObj) {
          if (typeof grantObj.runtimeIdentity === 'string' && grantObj.runtimeIdentity !== probeIdentity) {
            throw new WorkbenchError('CONFLICT', '宿主状态已变化，请重新授权编辑。', 409)
          }
          const expectedGrantModel = grantObj.expectedModel && typeof grantObj.expectedModel === 'object'
            ? (grantObj.expectedModel as { provider?: unknown, id?: unknown })
            : null
          if (
            expectedGrantModel
            && typeof expectedGrantModel.provider === 'string'
            && typeof expectedGrantModel.id === 'string'
            && (expectedGrantModel.provider !== actualModel?.provider || expectedGrantModel.id !== actualModel?.id)
          ) {
            throw new WorkbenchError('CONFLICT', '实际模型已变化，请重新授权编辑。', 409)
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

        // FR-19 & FR-06.1: assistant private memories are strictly isolated to solo chats (never injected into channels),
        // excluding archived entries and recalling topic-tagged entries on demand.
        const savedMemories = !channel && options.memoryEnabled
          ? options.memories
              .filter(m => m.state === 'saved' && m.archived !== true && typeof m.text === 'string')
              .filter(m => {
                if (m.pinned !== false) return true
                const topic = typeof m.topic === 'string' ? m.topic.toLowerCase() : ''
                return Boolean(topic && trimmedPrompt.toLowerCase().includes(topic))
              })
              .map(m => String(m.text))
          : []
        // FR-06.2: Project Shared Facts strictly isolated by bound projectId (injected into both solo & channel chats bound to this project).
        const boundProjectId = checkoutSnapshot?.projectId ? String(checkoutSnapshot.projectId) : null
        const projectFactBundle = boundProjectId && this.memoryFacts
          ? this.memoryFacts.getInjectableFactsForProject(boundProjectId, trimmedPrompt)
          : { resident: [], topicRecalled: [] }
        const projectFacts = [...projectFactBundle.resident, ...projectFactBundle.topicRecalled]
          .map(f => ({ topic: f.topic, text: f.text }))
        const discoveredSkills = discoverAssistantSkillsWithContent(
          this.workbench,
          options,
          checkoutSnapshot?.projectId ? String(checkoutSnapshot.projectId) : null,
          folderScope?.mode === 'blocked' ? null : checkoutRoot,
          profile,
          folderScope,
        )
        const enabledSkills = discoveredSkills.filter(skill => skill.available && skill.enabled)
        const settingsDigest = sha256(JSON.stringify({
          assistantInstruction,
          channelInstruction,
          savedMemories,
          skills: enabledSkills.map(s => [s.id, s.fingerprint]),
          folderScope: folderScope ? { mode: folderScope.mode, dirs: Object.keys(folderScope.directories).sort() } : null,
        }))

        const expectedDelivery = Array.isArray(rawDraft.expectedDelivery)
          ? rawDraft.expectedDelivery.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
          : []
        const referenceObj = rawDraft.reference && typeof rawDraft.reference === 'object' && !Array.isArray(rawDraft.reference)
          ? (rawDraft.reference as ModelRow)
          : null

        const now = new Date().toISOString()
        const jobId = newId()
        const assistantName = String(assistantSettings.name ?? parsed.assistantId)
        const effectiveSettings: ModelRow = {
          profileInstruction,
          assistantInstruction,
          channelInstruction,
          memoryCount: savedMemories.length,
          skills: enabledSkills.map(s => s.name),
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
            draftVersion: parsed.draftVersion,
            grantId: edit ? parsed.grantId : null,
            runtime: {
              host,
              model: actualModel,
              ...(thinkingLevel ? { thinkingLevel } : {}),
            },
            checkout: checkoutSnapshot,
            edit,
            effectiveSettings,
            ...(referenceObj ? { reference: referenceObj } : {}),
            ...(expectedDelivery.length ? { expectedDelivery } : {}),
          },
          error: null,
        }

        const writeClaim =
          edit && checkoutRoot && this.projectWriteClaimAcquirer
            ? await this.projectWriteClaimAcquirer(checkoutRoot, `Bot 对话授权编辑 · ${assistantName}`)
            : null

        try {
          const latestConv = this.store.extensionById(BOT_CONVERSATION_KIND, convId)
          if (!latestConv || Number(latestConv.version ?? 0) !== convVersion) {
            throw new WorkbenchError('CONCURRENT_CHANGE', '会话已变化，请刷新后重试。', 409)
          }

          const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow }> = [
            { kind: 'job', id: jobId, payload: encodeDshRecord('job', jobRecord) },
          ]
          if (edit && parsed.grantId) {
            recordsToSave.push({
              kind: BOT_CONVERSATION_KIND,
              id: convId,
              payload: { ...latestConv, grant: null, version: convVersion + 1 },
            })
          }

          this.store.commitEffects({
            records: recordsToSave,
            events: [
              { jobId, kind: 'run', payload: { prompt: trimmedPrompt }, createdAt: now },
              { jobId, kind: 'userMessage', payload: { text: trimmedPrompt }, createdAt: now },
              { jobId, kind: 'agentDispatching', payload: { host }, createdAt: now },
            ],
          })
          this.onChanged?.()

          const sessionRec = this.store.extensionById(BOT_SESSION_KIND, convId)
          const dshSessionsDir = join(this.store.directory, 'bot-dsh-sessions', convId)
          const piSessionsDir = join(this.store.directory, 'bot-pi-sessions', convId)
          mkdirSync(dshSessionsDir, { recursive: true })
          mkdirSync(piSessionsDir, { recursive: true })

          const canResumeConsecutiveTurn = Boolean(
            sessionRec
            && sessionRec.host === host
            && sessionRec.assistantId === parsed.assistantId
            && Number(sessionRec.roundCount ?? -1) === rounds.length
            && (sessionRec.settingsDigest === undefined || sessionRec.settingsDigest === settingsDigest),
          )
          let priorDshSessionId: string | null = null
          let priorPiSessionFile: string | null = null
          if (canResumeConsecutiveTurn && host === 'dsh' && typeof sessionRec?.dshSessionId === 'string') {
            if (dshSessionAvailable(dshSessionsDir, sessionRec.dshSessionId)) {
              priorDshSessionId = sessionRec.dshSessionId
            }
          }
          if (canResumeConsecutiveTurn && host === 'pi' && typeof sessionRec?.piSessionFile === 'string') {
            if (existsSync(sessionRec.piSessionFile)) {
              priorPiSessionFile = sessionRec.piSessionFile
            }
          }

          const sessionResumed = Boolean(priorDshSessionId || priorPiSessionFile)
          const fullPrompt = composeBotPrompt({
            prompt: trimmedPrompt,
            assistantName,
            profileInstruction,
            assistantInstruction,
            channelInstruction,
            channelPurpose,
            memberDuty,
            memories: savedMemories,
            projectFacts,
            skills: enabledSkills.map(s => ({ name: s.name, content: s.content })),
            checkout: checkoutSnapshot,
            edit,
            folderScope,
            referenceText: this.resolveReferenceExcerpt(convId, rawDraft),
            expectedDelivery,
            priorTurns: sessionResumed ? [] : this.resolvePriorTurns(convId),
          })

          const controller = new AbortController()
          const diffs = new Map<string, FileDiffRecord>()
          const waiters = new Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void }>()
          const nextRoundCount = rounds.length + 1
          const runPromise = this.executeRound({
            jobId,
            convId,
            assistantId: parsed.assistantId,
            isChannel: Boolean(channel),
            rawPrompt: trimmedPrompt,
            settingsDigest,
            nextRoundCount,
            host,
            prompt: fullPrompt,
            checkoutSnapshot,
            checkoutRoot,
            folderScope,
            edit,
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
    isChannel: boolean
    rawPrompt: string
    settingsDigest: string
    nextRoundCount: number
    host: 'dsh' | 'pi'
    prompt: string
    checkoutSnapshot: ModelRow | null
    checkoutRoot: string | null
    folderScope: BotFolderScope | null
    edit: boolean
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
  }): Promise<void> {
    const { jobId, convId, assistantId, nextRoundCount, host, controller, diffs, waiters } = params
    const privateCwd = join(this.store.directory, 'tmp', 'bot-cwd', convId)
    let editServer: EditServerHandle | undefined
    let finalStatus: string = 'completed'
    let finalError: { code: string, message: string } | null = null
    let resultPayload: ModelRow | null = null

    try {
      rmSync(privateCwd, { recursive: true, force: true })
      mkdirSync(privateCwd, { recursive: true })

      const hasCheckout = Boolean(params.checkoutRoot && params.checkoutSnapshot)
      const projectId = String(params.checkoutSnapshot?.projectId ?? '')
      const allowedDirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
      const scopeBlocked = params.folderScope?.mode === 'blocked'
      editServer = await startEditServer({
        root: params.checkoutRoot ?? privateCwd,
        allowFileTools: hasCheckout,
        readOnly: !params.edit,
        allowedPath: (relPath) => {
          if (scopeBlocked) return false
          if (!allowedDirs.length) return true
          return allowedDirs.some(dir => relPath === dir || relPath.startsWith(`${dir}/`))
        },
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
        onAskQuestion: async ({ prompt, reason, options }) => {
          if (controller.signal.aborted || this.closing) {
            throw new WorkbenchError('CANCELED', '本轮已停止。', 409)
          }
          const memoryCandidate =
      !params.isChannel && finalStatus === 'completed'
        ? proposeMemoryCandidate(this.store, assistantId, convId, jobId, params.rawPrompt)
        : false
    if (resultPayload) {
      resultPayload = { ...resultPayload, memoryCandidate }
    } else if (memoryCandidate) {
      resultPayload = { memoryCandidate }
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
              waiters.delete(requestId)
            }
            const onAbort = () => {
              cleanup()
              rejectWait(new WorkbenchError('CANCELED', '本轮已被取消。', 409))
            }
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
            this.onChanged?.()
          })
          return typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')
        },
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

      if (host === 'dsh') {
        const res = await runDshAcpPrompt({
          dataDir: this.store.directory,
          runId: jobId,
          privateCwd,
          sessionsDir: params.dshSessionsDir,
          prompt: params.prompt,
          sessionId: params.priorDshSessionId,
          model: params.model,
          thinkingLevel: params.thinkingLevel,
          readOnly: !params.edit,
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
                  },
                  createdAt: new Date().toISOString(),
                },
              ],
            })
            this.onChanged?.()
          },
          onEvent: (kind, payload) => {
            this.store.commitEffects({
              events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
            })
            this.onChanged?.()
          },
        })
        this.store.saveExtension(BOT_SESSION_KIND, convId, {
          host: 'dsh',
          assistantId,
          roundCount: nextRoundCount,
          settingsDigest: params.settingsDigest,
          dshSessionId: res.sessionId,
          updatedAt: new Date().toISOString(),
        })
        resultPayload = {
          sessionId: res.sessionId,
          stopReason: res.stopReason,
          model: res.model,
        }
      } else {
        const res = await runPiRpcPrompt({
          dataDir: this.store.directory,
          runId: jobId,
          privateCwd,
          sessionsDir: params.piSessionsDir,
          sessionFile: params.priorPiSessionFile,
          prompt: params.prompt,
          model: params.model,
          thinkingLevel: params.thinkingLevel,
          readOnly: !params.edit,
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
                  },
                  createdAt: new Date().toISOString(),
                },
              ],
            })
            this.onChanged?.()
          },
          onEvent: (kind, payload) => {
            this.store.commitEffects({
              events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
            })
            this.onChanged?.()
          },
        })
        const nextSessionFile = res.sessionFile ?? findLatestPiSessionFile(params.piSessionsDir)
        if (nextSessionFile) {
          this.store.saveExtension(BOT_SESSION_KIND, convId, {
            host: 'pi',
            assistantId,
            roundCount: nextRoundCount,
            settingsDigest: params.settingsDigest,
            piSessionFile: nextSessionFile,
            updatedAt: new Date().toISOString(),
          })
        }
        resultPayload = {
          sessionId: res.sessionId,
          ...(nextSessionFile ? { sessionFile: nextSessionFile } : {}),
          stopReason: res.stopReason,
          model: res.model,
        }
      }
    } catch (error) {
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
      await editServer?.close()
      rmSync(privateCwd, { recursive: true, force: true })
      params.writeClaim?.release()
    }

    if (this.closing) {
      this.activeJobs.delete(jobId)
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
    const capturedEvidence: ModelRow = {
      captured: true,
      changeCount: files.length,
      files,
    }

    const memoryCandidate =
      !params.isChannel && finalStatus === 'completed'
        ? proposeMemoryCandidate(this.store, assistantId, convId, jobId, params.rawPrompt)
        : false
    if (resultPayload) {
      resultPayload = { ...resultPayload, memoryCandidate }
    } else if (memoryCandidate) {
      resultPayload = { memoryCandidate }
    }

    const latestRow = this.store.extensionById('job', jobId)
    if (latestRow) {
      const latest = recordedJob(latestRow)
      const settledJob: ModelRow = {
        ...latest,
        status: finalStatus,
        updatedAt: endAt,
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
    }

    this.activeJobs.delete(jobId)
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
        if (liveConv && liveConv.archived !== true) {
          const liveDraft = asObject(liveConv.draft)
          void this.start(convId, {
            requestId: `qauto_${newId().slice(0, 16)}`,
            prompt: settled.combinedPrompt,
            assistantId,
            version: Number(liveConv.version ?? 0),
            draftVersion: Number(liveDraft.version ?? 0),
            grantId: null, // Strictly read-only: NEVER inherits edit authorization!
          }).catch(() => {})
        }
      }
    }
    this.onChanged?.()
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
  answerInput(jobId: string, body: unknown): ModelRow {
    const id = opaqueId.parse(jobId)
    const parsed = inputSchema.parse(body)
    const job = readJob(this.store, id, true)
    if (terminalJobStatus(String(job.status ?? ''))) {
      throw new WorkbenchError('CONFLICT', '当前任务已结束。', 409)
    }
    const active = this.activeJobs.get(id)
    const waiter = active?.waiters.get(parsed.requestId)
    if (!active || !waiter) {
      throw new WorkbenchError('NOT_FOUND', '没有等待答复的请求。', 404)
    }
    active.waiters.delete(parsed.requestId)
    const now = new Date().toISOString()
    const nextJob: ModelRow = { ...job, status: 'running', updatedAt: now }
    const answerText = typeof parsed.value === 'string' ? parsed.value : JSON.stringify(parsed.value ?? null)
    this.store.commitEffects({
      records: [{ kind: 'job', id, payload: encodeDshRecord('job', nextJob) }],
      events: [
        { jobId: id, kind: 'inputResolved', payload: { requestId: parsed.requestId, value: parsed.value }, createdAt: now },
        { jobId: id, kind: 'botQuestionResult', payload: { requestId: parsed.requestId, answer: answerText }, createdAt: now },
      ],
    })
    waiter.resolve(parsed.value)
    this.onChanged?.()
    return nextJob
  }

  /** Build step/timeline trace for a normal Bot round (`GET /api/bots/:id/rounds/:job/trace`). */
  trace(conversationId: string, jobId: string): ModelRow {
    return buildBotRoundTrace(this.store, conversationId, jobId)
  }

  /** Build workspace read/write/failure/delivery evidence for a Bot round (`GET /api/bots/:id/rounds/:job/evidence`). */
  evidence(conversationId: string, jobId: string): ModelRow {
    const convId = opaqueId.parse(conversationId)
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    const bot = asObject(job.bot)
    if (job.kind !== 'botRound' || bot.conversationId !== convId) {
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
