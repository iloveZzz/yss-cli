import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  BOT_SETUP_GUIDE_KIND,
  type BotConversationalSetupService,
  type SetupActorContext,
} from './conversational-setup-service.js'
import { runtimeInputSchema, type SetupRuntime } from '../domain/setup-schema.js'
import { resolveSetupRuntime, sameSetupRuntime } from './setup-runtime.js'
import type { BotStructuredInputService } from '../infrastructure/bot-structured-input.js'
import type { BotDirectoryRepository } from '../infrastructure/bot-cognition-repositories.js'
import {
  getDefaultAgentRuntimeRegistry,
  startEditServer,
  type EditServerHandle,
} from '../../agent-runtime/index.js'
import { encodeDshRecord, recordedJob, terminalJobStatus } from '../../../kernel/storage/history.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import { WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

export type SetupGuideStatus = 'idle' | 'running' | 'waitingInput' | 'cleared'

export interface StoredSetupGuideSession {
  id: string
  status: SetupGuideStatus
  runtime: SetupRuntime
  // Templates can use a different model without changing the recipient of a saved conversation.
  templateRuntime?: SetupRuntime
  draft: string
  activeJobId: string | null
  roundIds: string[]
  createdAt: string
  updatedAt: string
}

const GUIDE_POINTER_ID = 'current'

function asGuide(row: ModelRow | null): StoredSetupGuideSession | null {
  if (!row || typeof row.id !== 'string' || !Array.isArray(row.roundIds)) return null
  return row as unknown as StoredSetupGuideSession
}

function asObject(val: unknown): ModelRow {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as ModelRow) : {}
}

/**
 * FR-04.1: System-level "用对话搭建" cold-start setup guide session.
 * Strictly isolated from personal assistants, full-text search, personal memory, project facts,
 * project checkouts, file write tools, Heartbeat, and Queued Notes.
 * Available ONLY to Electron (owner), local browser (local), and writable DSH (`readOnly: false`).
 * Strictly 403 for DSH read-only & `delegatedBy`.
 */
export class BotSetupGuideService {
  private activeRun: {
    sessionId: string
    jobId: string
    controller: AbortController
    promise: Promise<void>
  } | null = null
  private closing = false

  constructor(
    private readonly store: WorkbenchStore,
    private readonly directoryRepo: BotDirectoryRepository,
    private readonly jobLedger: Pick<JobLedgerPort, 'findJob'>,
    private readonly setup: BotConversationalSetupService,
    private readonly structuredInputs: BotStructuredInputService,
    private readonly onChanged?: () => void,
  ) {}

  private assertAllowed(actor: SetupActorContext): void {
    if (actor.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止访问系统级「用对话搭建」引导会话。', 403)
    }
    if (actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', 'DSH 只读会话禁止访问系统级「用对话搭建」引导会话。', 403)
    }
  }

  activeSelection(actor: SetupActorContext) {
    this.assertAllowed(actor)
    const { id, runtime, templateRuntime } = this.getOrCreateActiveSession(true)
    return { id, runtime: templateRuntime ?? runtime }
  }

  currentSessionId() {
    const id = this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, GUIDE_POINTER_ID)?.activeSessionId
    const session = typeof id === 'string' && asGuide(this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, id))
    return session && session.status !== 'cleared' ? session.id : undefined
  }

  private getOrCreateActiveSession(forWrite = false): StoredSetupGuideSession {
    const pointer = forWrite
      ? this.directoryRepo.findForWrite(BOT_SETUP_GUIDE_KIND, GUIDE_POINTER_ID)
      : this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, GUIDE_POINTER_ID)
    const activeId = typeof pointer?.activeSessionId === 'string' ? pointer.activeSessionId : null
    if (activeId) {
      const existing = asGuide(
        forWrite
          ? this.directoryRepo.findForWrite(BOT_SETUP_GUIDE_KIND, activeId)
          : this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, activeId),
      )
      if (existing && existing.status !== 'cleared') return existing
    }
    const now = new Date().toISOString()
    const created: StoredSetupGuideSession = {
      id: newId(),
      status: 'idle',
      runtime: { host: 'pi', model: null },
      draft: '',
      activeJobId: null,
      roundIds: [],
      createdAt: now,
      updatedAt: now,
    }
    this.store.commitEffects({
      records: [
        { kind: BOT_SETUP_GUIDE_KIND, id: created.id, payload: created as unknown as ModelRow },
        { kind: BOT_SETUP_GUIDE_KIND, id: GUIDE_POINTER_ID, payload: { activeSessionId: created.id, updatedAt: now } },
      ],
    })
    return created
  }

  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const row of this.directoryRepo.list(BOT_SETUP_GUIDE_KIND)) {
      if (row.id === GUIDE_POINTER_ID) continue
      const guide = asGuide(row)
      if (!guide) continue
      if (guide.status === 'running' || guide.status === 'waitingInput') {
        if (guide.activeJobId) {
          this.structuredInputs.expireForJob(guide.activeJobId, 'service_cold_restart')
          const jobRow = this.jobLedger.findJob(guide.activeJobId)
          if (jobRow) {
            const job = recordedJob(jobRow)
            if (!terminalJobStatus(String(job.status ?? ''))) {
              this.store.commitEffects({
                records: [{
                  kind: 'job',
                  id: guide.activeJobId,
                  payload: encodeDshRecord('job', {
                    ...job,
                    status: 'interrupted',
                    updatedAt: now,
                    error: { code: 'INTERRUPTED', message: '工作台冷重启，系统搭建引导轮次已中断（历史轮次与草稿已保留，未自动续跑）。' },
                  }),
                }],
                events: [{
                  jobId: guide.activeJobId,
                  kind: 'finished',
                  payload: { status: 'interrupted', error: { code: 'INTERRUPTED' } },
                  createdAt: now,
                }],
              })
            }
          }
        }
        const reconciled: StoredSetupGuideSession = {
          ...guide,
          status: 'idle',
          activeJobId: null,
          updatedAt: now,
        }
        this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, guide.id, reconciled as unknown as ModelRow)
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true
    if (this.activeRun) {
      this.activeRun.controller.abort()
      await Promise.race([
        this.activeRun.promise.catch(() => {}),
        new Promise<void>(r => setTimeout(r, 1500)),
      ])
    }
  }

  private readRoundSummary(jobId: string): ModelRow | null {
    const row = this.jobLedger.findJob(jobId)
    if (!row) return null
    const job = recordedJob(row)
    let cursor = 0
    let text = ''
    let streaming = ''
    for (;;) {
      const page = this.store.jobEvents(jobId, cursor)
      for (const evt of page.items) {
        if (evt.kind === 'item/agentMessage/delta') {
          const d = asObject(evt.payload).delta
          if (typeof d === 'string') streaming += d
        } else if (evt.kind === 'item/completed') {
          const item = asObject(asObject(evt.payload).item)
          if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
            text = item.text.trim()
            streaming = ''
          }
        }
      }
      if (!page.hasMore || page.items.length === 0) break
      cursor = page.nextAfter
    }
    const bot = asObject(job.bot)
    return {
      id: jobId,
      status: String(job.status ?? 'completed'),
      prompt: String(bot.prompt ?? ''),
      reply: (streaming.trim() || text).slice(0, 12_000),
      host: String(job.agentHost ?? asObject(bot.runtime).host ?? getDefaultAgentRuntimeRegistry().resolveDefaultHost()),
      error: job.error ?? null,
      createdAt: String(job.createdAt ?? ''),
      updatedAt: String(job.updatedAt ?? ''),
    }
  }

  async getView(actor: SetupActorContext = {}, view: 'guide' | 'templates' = 'guide'): Promise<Record<string, unknown>> {
    this.assertAllowed(actor)
    const session = this.getOrCreateActiveSession()
    const runtime = view === 'templates' ? session.templateRuntime ?? session.runtime : session.runtime
    const registry = getDefaultAgentRuntimeRegistry()
    const entries = await Promise.all(registry.listSupportedHosts().filter(host => registry.requirePort(host).setupProbePolicy !== 'unsupported').map(async host => {
      const selectedModel = runtime.host === host ? runtime.model : null
      const policy = registry.requirePort(host).setupProbePolicy
      if (policy === 'idleSelectedModel' && (!selectedModel || session.status !== 'idle')) {
        return [host, { available: null, message: null, model: null }] as const
      }
      const probe = await registry.probe(host, { dataDir: this.store.directory, selectedModel }).catch(() => null)
      return [host, {
        available: Boolean(probe?.status.available),
        message: probe?.status.message ?? null,
        model: !selectedModel && probe?.status.defaultModelConfirmed === false ? null : probe?.status.model ?? null,
      }] as const
    }))
    const hostAvailability = Object.fromEntries(entries)
    if (view === 'templates') {
      // Only request identities and outcomes are needed to recover an interrupted creation.
      const proposals = this.setup.listProposalsForConversation(session.id)
        .filter(p => p.scenarioRequest?.key || p.appliedIdempotencyKey)
        .map(({ scenarioRequest, appliedIdempotencyKey, status, appliedEntities }) => ({
          scenarioRequest: scenarioRequest && { key: scenarioRequest.key }, appliedIdempotencyKey, status, appliedEntities,
        }))
      return { session: { id: session.id, status: session.status, runtime }, hostAvailability, proposals }
    }
    const anyHostReady = entries.some(([, status]) => status.available === true)

    const rounds = session.roundIds
      .map(jid => this.readRoundSummary(jid))
      .filter((r): r is ModelRow => r !== null)
    const proposals = this.setup.listProposalsForConversation(session.id)
    const receipts = this.setup.listReceiptsForConversation(session.id)
    const structuredInputs = this.structuredInputs.listForConversation(session.id)

    return {
      session,
      rounds,
      proposals,
      receipts,
      structuredInputs,
      hostAvailability,
      anyHostReady,
    }
  }

  saveDraft(body: unknown, actor: SetupActorContext = {}): StoredSetupGuideSession {
    this.assertAllowed(actor)
    const input = z.object({
      draft: z.string().max(16 * 1024),
    }).parse(body ?? {})
    const session = this.getOrCreateActiveSession(true)
    const updated: StoredSetupGuideSession = {
      ...session,
      draft: input.draft,
      updatedAt: new Date().toISOString(),
    }
    this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, session.id, updated as unknown as ModelRow)
    return updated
  }

  setRuntime(body: unknown, actor: SetupActorContext = {}, view: 'guide' | 'templates' = 'guide') {
    this.assertAllowed(actor)
    const input = runtimeInputSchema.parse(body ?? {})
    const port = getDefaultAgentRuntimeRegistry().requirePort(input.host)
    const session = this.getOrCreateActiveSession(true)
    if (session.status === 'running' || session.status === 'waitingInput') {
      throw new WorkbenchError('CONFLICT', '系统搭建引导正在运行或等待输入，请停止后再切换宿主模型。', 409)
    }
    const explicit = getDefaultAgentRuntimeRegistry().get(session.runtime.host)?.setupProbePolicy === 'idleSelectedModel'
    if (view === 'guide' && (explicit || port.setupProbePolicy === 'idleSelectedModel') && !sameSetupRuntime(session.runtime, input)) {
      if (session.roundIds.length) {
        throw new WorkbenchError('CONFLICT', '该搭建会话已有对话记录，请先开启新搭建，再选择其他接收方。', 409)
      }
      if (session.draft.trim() && (!explicit || session.runtime.model)) {
        throw new WorkbenchError('CONFLICT', '请先清空或复制当前草稿，再选择其他接收方。', 409)
      }
    }
    const updated: StoredSetupGuideSession = {
      ...session,
      ...(view === 'templates' ? { templateRuntime: input } : { runtime: input }),
      updatedAt: new Date().toISOString(),
    }
    this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, session.id, updated as unknown as ModelRow)
    this.onChanged?.()
    return view === 'templates' ? { id: updated.id, status: updated.status, runtime: input } : updated
  }

  /**
   * FR-04.1: Clear or start a new setup guide session.
   * Forbidden (409) while `running` or `waitingInput`.
   * Converges unapplied `pending`/`stale` proposals to `dismissed` while keeping all applied objects untouched!
   */
  clearOrReset(mode: 'clear' | 'new', actor: SetupActorContext = {}): {
    previousSessionId: string
    dismissedProposalCount: number
    session: StoredSetupGuideSession
  } {
    this.assertAllowed(actor)
    const current = this.getOrCreateActiveSession()
    if (current.status === 'running' || current.status === 'waitingInput' || this.activeRun?.sessionId === current.id) {
      throw new WorkbenchError('CONFLICT', '当前搭建引导正在运行或等待答复，请先停止当前轮次后再清空或开启新搭建。', 409)
    }
    const dismissedCount = this.setup.dismissAllPendingInConversation(current.id)
    const now = new Date().toISOString()
    const clearedOld: StoredSetupGuideSession = {
      ...current,
      status: 'cleared',
      draft: '',
      activeJobId: null,
      updatedAt: now,
    }
    const fresh: StoredSetupGuideSession = {
      id: newId(),
      status: 'idle',
      runtime: current.runtime,
      draft: '',
      activeJobId: null,
      roundIds: [],
      createdAt: now,
      updatedAt: now,
    }
    this.store.commitEffects({
      records: [
        { kind: BOT_SETUP_GUIDE_KIND, id: current.id, payload: clearedOld as unknown as ModelRow },
        { kind: BOT_SETUP_GUIDE_KIND, id: fresh.id, payload: fresh as unknown as ModelRow },
        { kind: BOT_SETUP_GUIDE_KIND, id: GUIDE_POINTER_ID, payload: { activeSessionId: fresh.id, updatedAt: now } },
      ],
    })
    this.onChanged?.()
    return {
      previousSessionId: current.id,
      dismissedProposalCount: dismissedCount,
      session: fresh,
    }
  }

  /**
   * FR-04.1 & FR-07.2: Stop running setup guide round (allowed for owner/local/DSH-writable even in `stalled`; 403 for DSH read-only & `delegatedBy`).
   */
  stop(stalled: boolean, actor: SetupActorContext = {}): {
    stopped: boolean
    session: StoredSetupGuideSession
    stalledNotice: string | null
  } {
    this.assertAllowed(actor)
    const session = this.getOrCreateActiveSession()
    const run = this.activeRun
    if (run && run.sessionId === session.id) {
      this.structuredInputs.expireForJob(run.jobId, 'stopped_by_user')
      run.controller.abort()
    } else if (session.activeJobId) {
      this.structuredInputs.expireForJob(session.activeJobId, 'stopped_by_user')
    }
    if (stalled) {
      // During stalled I/O, stop signal has been issued in memory; best-effort persist or surface notice
      try {
        const next: StoredSetupGuideSession = { ...session, status: 'idle', activeJobId: null, updatedAt: new Date().toISOString() }
        this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, session.id, next as unknown as ModelRow)
        this.onChanged?.()
        return { stopped: true, session: next, stalledNotice: null }
      } catch {
        return { stopped: true, session, stalledNotice: '止损已下发、终态待重启核对' }
      }
    }
    const next: StoredSetupGuideSession = { ...session, status: 'idle', activeJobId: null, updatedAt: new Date().toISOString() }
    this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, session.id, next as unknown as ModelRow)
    this.onChanged?.()
    return { stopped: true, session: next, stalledNotice: null }
  }

  /**
   * FR-04.1: Explicitly send a user setup message to the system setup guide session.
   * ZERO implicit execution; fails with 503 if no host is ready (offline viewing/applying existing pending cards still works!).
   */
  async send(body: unknown, actor: SetupActorContext = {}): Promise<{ session: StoredSetupGuideSession, jobId: string }> {
    this.assertAllowed(actor)
    if (this.closing) throw new WorkbenchError('CONFLICT', '工作台正在关闭，暂不受理新请求。', 409)
    const input = z.object({
      prompt: z.string().trim().min(1, '请输入搭建需求描述').max(16 * 1024),
      expectedRuntime: runtimeInputSchema.optional(),
    }).parse(body ?? {})

    const session = this.getOrCreateActiveSession()
    if (session.status === 'running' || session.status === 'waitingInput' || this.activeRun) {
      throw new WorkbenchError('CONFLICT', '系统搭建引导已有正在执行或等待答复的轮次，请等待完成或先停止。', 409)
    }

    const runtime = await resolveSetupRuntime(this.store.directory, session.runtime, input.expectedRuntime)
    const current = this.getOrCreateActiveSession(true)
    if (this.closing || this.activeRun || current.id !== session.id || current.status !== 'idle' ||
        !sameSetupRuntime(current.runtime, session.runtime)) {
      throw new WorkbenchError('CONFLICT', '搭建会话或宿主配置已变化，请核对后再发送。', 409)
    }

    const now = new Date().toISOString()
    const jobId = newId()
    const jobRecord: ModelRow = {
      id: jobId,
      kind: 'botSetupGuideRound',
      title: '系统搭建引导',
      status: 'running',
      roots: [],
      createdAt: now,
      updatedAt: now,
      agentHost: runtime.host,
      projectId: null,
      bot: {
        conversationId: session.id,
        sessionKind: 'setup_guide',
        prompt: input.prompt,
        runtime,
        edit: false,
      },
      error: null,
    }
    const nextSession: StoredSetupGuideSession = {
      ...current,
      status: 'running',
      draft: '',
      activeJobId: jobId,
      roundIds: [...current.roundIds, jobId],
      updatedAt: now,
    }
    this.store.commitEffects({
      records: [
        { kind: 'job', id: jobId, payload: encodeDshRecord('job', jobRecord) },
        { kind: BOT_SETUP_GUIDE_KIND, id: session.id, payload: nextSession as unknown as ModelRow },
      ],
      events: [
        { jobId, kind: 'run', payload: { prompt: input.prompt }, createdAt: now },
        { jobId, kind: 'userMessage', payload: { text: input.prompt }, createdAt: now },
      ],
    })
    this.onChanged?.()

    const priorRounds = current.roundIds
      .slice(-6)
      .map(id => this.readRoundSummary(id))
      .filter((r): r is ModelRow => r !== null)
    const receipts = this.setup.listReceiptsForConversation(session.id).slice(-5)

    const composedPrompt = [
      '你是 YSS 工作台系统级「用对话搭建」引导助手。你的职责是帮助用户通过自然语言规划并搭建 YSS 助手、协作频道与左栏文件夹。',
      '工作原则：',
      '1. 先调用 `inspect_bot_setup` 只读盘点当前工作台 Profile（spec / frontend / backend / test / deploy / maintain / review / custom 与 `cliProfiles` 随包技能摘要）、就绪宿主模型、在用助手与频道（含稳定 ID）、文件夹及可见工程与已发现技能。',
      '2. 若用户诉求缺少关键信息（如目标工程、输出风格、成员分工），调用 `ask_structured_input` 发起紧凑的结构化收集卡（choice/form/draft/confirm，严禁索取密码或密钥）。',
      '频道的默认答复助手与新事项协调员须分别确认。create_channel、update_channel 支持 coordinatorId 或 coordinatorName、memberProjects（成员 ID 对应工程 ID）。新建频道默认加入专职只读协调员（先 create_assistant，scenarioId 为 channel-coordinator，profile 为 custom），dedicatedCoordinator=true；专业成员兼任时不重复添加。mainProjectId 只设置频道主工程。用户明确要求新助手单聊跟随负责工程时，在 create_assistant 同时填写 projectBindingId 与 skillProjectId。复用助手保持原设置和位置。普通对话提案不能授予完全访问，需要该权限或不同运行工具时请引导用户用频道模板核对并创建。审查频道 channelReadOnly=true。用实际成员 ID 或本批前序唯一名称交接。改配置不移交旧事项。',
      '3. 信息充分后调用 `propose_bot_setup` 提交声明式批量配置提案卡（支持单批最多 10 项：create_assistant / update_assistant / create_channel / update_channel / create_folder；已有对象用稳定 ID，同批新建按批内唯一名称向前引用；新建助手默认权限 readOnly 且不预绑工程目录；新建有 Profile 的助手默认省略 skills，工作台按目标工程为其绑定全部 CLI 默认技能（含仅手动）。仅在用户明确自选时填写完整 skills，空数组明确表示不要任何技能，并可附最多 3 条 `suggestedPrompts` 与 `suggestedCases` 起步案例；严禁归档或删除）。若干跑校验返回错误，请按提示当轮修正后重新提交。',
      '4. 本引导会话严禁读写任何工程文件、严禁签发 Mandate 或授编辑权，配置提案必须经用户人工确认才会落盘。',
      '新建助手统一使用搭建页顶部的 Agent 和模型。请省略 create_assistant 的 runtime，由工作台自动填入。复用成员保留原设置。',
      priorRounds.length
        ? `# 前序引导记录\n${priorRounds.map((r, i) => `第 ${i + 1} 轮 用户：${String(r.prompt)}\n引导回复：${String(r.reply || '（无文本）').slice(0, 1200)}`).join('\n\n')}`
        : '',
      receipts.length
        ? `# 用户已暂不采用的提案回执（仅作上下文参考）\n${receipts.map(r => `- ${r.text}`).join('\n')}`
        : '',
      `# 用户本轮搭建需求\n${input.prompt}`,
    ].filter(Boolean).join('\n\n')

    const controller = new AbortController()
    const runPromise = this.executeGuideRound({
      sessionId: session.id,
      jobId,
      runtime,
      prompt: composedPrompt,
      actor,
      controller,
    })
    this.activeRun = { sessionId: session.id, jobId, controller, promise: runPromise }
    return { session: nextSession, jobId }
  }

  private async executeGuideRound(params: {
    sessionId: string
    jobId: string
    runtime: SetupRuntime
    prompt: string
    actor: SetupActorContext
    controller: AbortController
  }): Promise<void> {
    const { sessionId, jobId, controller } = params
    const privateCwd = join(this.store.directory, 'tmp', 'bot-guide-cwd', jobId)
    mkdirSync(privateCwd, { recursive: true })
    let editServer: EditServerHandle | undefined
    let finalStatus: 'completed' | 'failed' | 'canceled' = 'completed'
    let finalError: { code: string, message: string } | null = null

    try {
      editServer = await startEditServer({
        root: privateCwd,
        readOnly: true,
        allowFileTools: false, // FR-04.1: ZERO file read/write tools in setup guide!
        onFileWritten: () => {},
        onAskStructuredInput: async (req, qSignal) => {
          const mergedCtrl = new AbortController()
          const onAbort = () => mergedCtrl.abort()
          controller.signal.addEventListener('abort', onAbort, { once: true })
          qSignal.addEventListener('abort', onAbort, { once: true })
          try {
            const curSession = asGuide(this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, sessionId))
            if (curSession && curSession.status === 'running') {
              this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, sessionId, {
                ...curSession,
                status: 'waitingInput',
                updatedAt: new Date().toISOString(),
              } as unknown as ModelRow)
              this.onChanged?.()
            }
            const { wireText } = await this.structuredInputs.createAndWait(
              {
                jobId,
                conversationId: sessionId,
                sessionKind: 'setup_guide',
                isChannel: false,
                isEditRound: false,
                request: req,
              },
              mergedCtrl.signal,
            )
            const resumed = asGuide(this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, sessionId))
            if (resumed && resumed.status === 'waitingInput') {
              this.directoryRepo.save(BOT_SETUP_GUIDE_KIND, sessionId, {
                ...resumed,
                status: 'running',
                updatedAt: new Date().toISOString(),
              } as unknown as ModelRow)
              this.onChanged?.()
            }
            return wireText
          } finally {
            controller.signal.removeEventListener('abort', onAbort)
            qSignal.removeEventListener('abort', onAbort)
          }
        },
        onInspectBotSetup: async (input) => {
          try {
            const result = await this.setup.inspectBotSetup(input, params.actor)
            return { text: JSON.stringify({ ...result, defaultRuntime: params.runtime }, null, 2) }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        },
        onProposeBotSetup: async (args) => {
          try {
            const proposal = await this.setup.createProposal({
              conversationId: sessionId,
              jobId,
              sessionKind: 'setup_guide',
              guideRuntime: params.runtime,
              rawInput: args,
              actor: params.actor,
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
                note: '配置提案卡已生成并展示给用户，请简洁说明方案要点并等待用户人工确认或微调（未确认前尚未落盘）。',
              }, null, 2),
            }
          } catch (e) {
            return { text: e instanceof Error ? e.message : String(e), isError: true }
          }
        },
      })
      editServer.arm()

      const onEvent = (kind: string, payload: Record<string, unknown>) => {
        this.store.commitEffects({
          events: [{ jobId, kind, payload, createdAt: new Date().toISOString() }],
        })
        this.onChanged?.()
      }

      await getDefaultAgentRuntimeRegistry().runTurn(params.runtime.host, {
        purpose: 'bot-setup-guide',
        dataDir: this.store.directory,
        runId: jobId,
        privateCwd,
        prompt: params.prompt,
        model: params.runtime.model,
        thinkingLevel: params.runtime.thinkingLevel ?? null,
        readOnly: true,
        sandboxMode: 'off',
        extensionPolicy: 'readonly_only',
        extensionSkipReason: 'setup_guide',
        hasProjectCheckout: false,
        editServer,
        signal: controller.signal,
        onEvent,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const isCancel = controller.signal.aborted || (error instanceof WorkbenchError && error.code === 'CANCELED')
      finalStatus = isCancel ? 'canceled' : 'failed'
      finalError = isCancel ? null : { code: error instanceof WorkbenchError ? error.code : 'IO', message: msg }
    } finally {
      this.structuredInputs.expireForJob(jobId, finalStatus)
      await editServer?.close()
      try { rmSync(privateCwd, { recursive: true, force: true }) } catch {}
      const endAt = new Date().toISOString()
      const jobRow = this.jobLedger.findJob(jobId)
      const curSession = asGuide(this.directoryRepo.find(BOT_SETUP_GUIDE_KIND, sessionId))
      const records: Array<{ kind: string, id: string, payload: ModelRow }> = []
      if (jobRow) {
        const job = recordedJob(jobRow)
        records.push({
          kind: 'job',
          id: jobId,
          payload: encodeDshRecord('job', { ...job, status: finalStatus, updatedAt: endAt, error: finalError }),
        })
      }
      if (curSession && curSession.status !== 'cleared') {
        records.push({
          kind: BOT_SETUP_GUIDE_KIND,
          id: sessionId,
          payload: { ...curSession, status: 'idle', activeJobId: null, updatedAt: endAt } as unknown as ModelRow,
        })
      }
      if (!this.closing) {
        this.store.commitEffects({
          records,
          events: [{ jobId, kind: 'finished', payload: { status: finalStatus, ...(finalError ? { error: finalError } : {}) }, createdAt: endAt }],
        })
      }
      if (this.activeRun?.jobId === jobId) this.activeRun = null
      this.onChanged?.()
    }
  }
}
