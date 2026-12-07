import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { pinProjectCheckout } from './bot-delivery-worktree.js'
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
  discoverBotSkills,
  parseBotAssistantOptions,
  type BotFolderScope,
  type LocalBotsAdmin,
} from './local-bots-admin.js'
import { findLatestPiSessionFile, probePi, runPiRpcPrompt } from './pi-runtime.js'
import { identifier, opaqueId, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'
import { getRoot, type Workbench } from './workbench.js'

const BOT_CATALOG_KIND = 'botCatalog'
const BOT_CONVERSATION_KIND = 'botConversation'
const BOT_OPTIONS_KIND = 'botAssistantOptions'
const BOT_EVIDENCE_KIND = 'botEvidence'
const BOT_SESSION_KIND = 'botConversationSession'
const PREVIEW_BYTES = 16 * 1024

const PROFILE_INSTRUCTIONS: Record<string, string> = {
  spec: '负责需求澄清、业务规格编制、验收边界设计与原型核对；只依据真实代码、文档和接口，不虚构未确认细节。',
  frontend: '负责前端页面结构、交互逻辑、状态流与可访问性实现及核对；优先复用现有组件与设计规范。',
  backend: '负责后端接口、领域建模、持久化映射、并发保护与验证核对；遵循既有工程约定。',
  custom: '',
}

const sendSchema = z.object({
  requestId: identifier,
  prompt: z.string().max(32 * 1024),
  assistantId: identifier,
  version: z.int().nonnegative(),
  draftVersion: z.int().nonnegative(),
  grantId: identifier.nullable(),
}).strict()

const inputSchema = z.object({
  requestId: z.string().min(1).max(256),
  value: z.unknown(),
}).strict()

interface FileDiffRecord {
  path: string
  before: string | null
  after: string | null
  beforeDigest: string | null
  afterDigest: string | null
  beforeTruncated: boolean
  afterTruncated: boolean
}

interface ActiveRun {
  jobId: string
  conversationId: string
  controller: AbortController
  promise: Promise<void>
  diffs: Map<string, FileDiffRecord>
  waiters: Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void }>
}

interface TraceStep {
  id: string
  kind: 'model' | 'tool' | 'wait' | 'request'
  title: string
  start: number
  end: number | null
  outcome: 'completed' | 'failed' | 'stopped' | 'unknown' | null
  error: string | null
  questionId: string | null
}

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

function asArray(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value.filter((v): v is ModelRow => Boolean(v && typeof v === 'object' && !Array.isArray(v))) : []
}

function epochMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function failureLabel(code: unknown): string {
  switch (typeof code === 'string' ? code : '') {
    case 'permission_denied':
    case 'read_only':
    case 'project_read_only':
      return '本轮工程权限不允许此操作。'
    case 'path_outside_scope':
      return '请求超出本轮工程范围。'
    case 'protected_path':
      return '受保护对象无法访问。'
    case 'path_not_reviewable':
      return '该文件不支持受控编辑。'
    case 'missing_path':
    case 'not_found':
      return '目标路径不存在。'
    case 'concurrent_change':
    case 'workspace_changed':
    case 'baseline_changed':
    case 'changed_after_read':
      return '工程或文件在本轮运行中发生变化。'
    case 'file_not_observed':
    case 'read_before_write':
      return '编辑前需读取当前文件。'
    case 'edit_match':
    case 'edit_conflict':
      return '编辑目标无法唯一匹配。'
    case 'invalid_input':
    case 'invalid_path':
      return '工具参数无效。'
    default:
      return '宿主报告该调用未成功。'
  }
}

function toolTitle(operation: unknown): string {
  switch (typeof operation === 'string' ? operation : '') {
    case 'read':
      return '读取工程文件'
    case 'write':
      return '写入工程文件'
    case 'edit':
      return '编辑工程文件'
    case 'ls':
      return '列出工程文件'
    case 'grep':
      return '搜索工程文件'
    case 'update_plan':
      return '更新执行计划'
    case 'ask_bot_question':
      return '发布待答问题'
    default:
      return '工具调用'
  }
}

function decodePreview(bytes?: Buffer | null): { text: string | null, truncated: boolean } {
  if (!bytes) return { text: null, truncated: false }
  if (bytes.includes(0)) return { text: null, truncated: bytes.length > PREVIEW_BYTES }
  const truncated = bytes.length > PREVIEW_BYTES
  const slice = truncated ? bytes.subarray(0, PREVIEW_BYTES) : bytes
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: !truncated }).decode(slice),
      truncated,
    }
  } catch {
    return { text: null, truncated }
  }
}

function composeBotPrompt(params: {
  prompt: string
  assistantName: string
  profileInstruction: string
  assistantInstruction: string
  channelInstruction: string | null
  channelPurpose?: string
  memberDuty?: string
  memories: string[]
  skillNames: string[]
  checkout: ModelRow | null
  edit: boolean
  folderScope: BotFolderScope | null
  referenceText: string | null
  expectedDelivery: string[]
  priorTurns: Array<{ assistantName: string, prompt: string, reply: string }>
}): string {
  const sections: string[] = []
  sections.push(`你是 YSS 工作台助手「${params.assistantName}」。请直接围绕本轮需求准确作答。`)
  if (params.profileInstruction) sections.push(`# Profile 默认规则\n${params.profileInstruction}`)
  if (params.assistantInstruction.trim()) sections.push(`# 角色指令\n${params.assistantInstruction.trim()}`)
  if (params.channelInstruction !== null) {
    const channelLines: string[] = []
    if (params.channelInstruction.trim()) channelLines.push(`频道指令：${params.channelInstruction.trim()}`)
    if (params.channelPurpose?.trim()) channelLines.push(`频道用途：${params.channelPurpose.trim()}`)
    if (params.memberDuty?.trim()) channelLines.push(`你的分工：${params.memberDuty.trim()}`)
    if (channelLines.length) sections.push(`# 频道协作说明\n${channelLines.join('\n')}`)
  }
  if (params.memories.length) {
    sections.push(`# 已保存记忆\n${params.memories.map((m, idx) => `${idx + 1}. ${m}`).join('\n')}`)
  }
  if (params.skillNames.length) {
    sections.push(`# 启用技能\n${params.skillNames.join('、')}`)
  }
  if (params.checkout) {
    const dirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
    const scopeLine = dirs.length ? `允许目录：${dirs.join('、')}` : '允许范围：工程内非保护路径'
    const modeLine = params.edit
      ? '本轮已获得受控编辑授权，仅可使用 yss 工具的 read / edit / write 在允许范围内修改工程文件。'
      : '本轮处于只读模式，仅可通过 yss read 工具查看允许范围内的工程文件，禁止修改工程文件。'
    sections.push(
      `# 关联工程与权限\n工程：${String(params.checkout.name ?? params.checkout.projectId)}\n分支：${String(params.checkout.branch ?? '分离 HEAD')} (${String(params.checkout.head ?? '')})\n${scopeLine}\n${modeLine}`,
    )
  } else {
    sections.push('# 工作范围\n当前会话未关联登记工程（独立只读讨论模式）。')
  }
  sections.push(
    '# 可用交互工具\n当任务必须由用户做出关键决策、确认取舍或从多个可选方案中选择时，请调用 `ask_bot_question` 工具（或 `mcp__yss__ask_bot_question`）向用户提问并等待答复；复杂多步骤任务可调用 `update_plan`（或 `mcp__yss__update_plan`）汇报并更新执行步骤。',
  )
  if (params.referenceText) {
    sections.push(`# 引用上下文\n${params.referenceText}`)
  }
  if (params.expectedDelivery.length) {
    sections.push(`# 本轮预期交付物\n${params.expectedDelivery.map(d => `- ${d}`).join('\n')}`)
  }
  if (params.priorTurns.length) {
    const historyLines = params.priorTurns.map(
      (t, i) => `### 第 ${i + 1} 轮\n用户：${t.prompt}\n助手「${t.assistantName}」：${t.reply || '（无文本结论）'}`,
    )
    sections.push(`# 同会话前序上下文\n${historyLines.join('\n\n')}`)
  }
  sections.push(`# 用户本轮任务\n${params.prompt}`)
  return sections.join('\n\n')
}

/**
 * Normal (non-delivery) Bot conversation turn orchestration, trace replay, and workspace evidence service.
 */
export class BotRoundsService {
  private readonly pendingAccepts = new Map<string, string>()
  private readonly activeJobs = new Map<string, ActiveRun>()
  private closing = false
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

        const savedMemories = options.memoryEnabled
          ? options.memories.filter(m => m.state === 'saved' && typeof m.text === 'string').map(m => String(m.text))
          : []
        const discoveredSkills = discoverBotSkills(homedir(), 'user')
        if (checkoutRoot) discoveredSkills.push(...discoverBotSkills(checkoutRoot, 'project'))
        const enabledSkills = discoveredSkills.filter((skill) => {
          const choice = options.skills[skill.id]
          return skill.available && (choice ? choice.enabled : true)
        })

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
            && Number(sessionRec.roundCount ?? -1) === rounds.length,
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
            skillNames: enabledSkills.map(s => s.name),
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
    const convId = opaqueId.parse(conversationId)
    const id = opaqueId.parse(jobId)
    const job = readJob(this.store, id, true)
    const bot = asObject(job.bot)
    if (job.kind !== 'botRound' || bot.conversationId !== convId) {
      throw new WorkbenchError('NOT_FOUND', '该执行记录不属于当前 Bot 会话。', 404)
    }

    const origin = epochMs(job.createdAt) ?? Date.now()
    const cutoff = this.store.lastEventId(id)
    let duration = 0
    let partial = false
    const steps = new Map<string, TraceStep>()
    let plan: unknown[] = []
    const questions = new Map<string, ModelRow>()
    let usage: ModelRow | null = null
    let model: { provider: string, id: string } | null = null

    const updateStep = (
      at: number,
      activity: {
        id: string
        kind: 'model' | 'tool' | 'wait' | 'request'
        title: string
        eventStatus: string
        code?: unknown
        questionId: string | null
      },
    ) => {
      const finished: TraceStep['outcome'] =
        activity.eventStatus === 'completed'
          ? 'completed'
          : activity.eventStatus === 'failed'
            ? 'failed'
            : activity.eventStatus === 'stopped' || activity.eventStatus === 'canceled'
              ? 'stopped'
              : null
      const existing = steps.get(activity.id)
      if (!existing) {
        steps.set(activity.id, {
          id: activity.id,
          kind: activity.kind,
          title: activity.title,
          start: at,
          end: finished ? at : null,
          outcome: finished,
          error: finished === 'failed' ? failureLabel(activity.code) : null,
          questionId: activity.questionId,
        })
        return
      }
      if (existing.end !== null) return
      if (finished) {
        existing.end = Math.max(at, existing.start)
        existing.outcome = finished
        if (finished === 'failed') {
          existing.error = failureLabel(activity.code)
        }
      }
    }

    let cursor = 0
    while (cursor < cutoff) {
      const page = this.store.eventsThrough(id, cursor, cutoff)
      if (!page.length) break
      for (const evt of page) {
        const createdMs = epochMs(evt.createdAt)
        const at = createdMs !== null ? Math.max(0, createdMs - origin) : duration
        const p = evt.payload

        if (evt.kind === 'finished' && p.status === 'interrupted' && asObject(p.error).code === 'INTERRUPTED') {
          partial = true
          continue
        }
        duration = Math.max(duration, at)

        switch (evt.kind) {
          case 'agentDispatching':
            updateStep(at, { id: 'acp-request', kind: 'request', title: 'ACP 请求', eventStatus: 'running', questionId: null })
            break
          case 'finished':
            if (steps.has('acp-request')) {
              const s = p.status === 'completed' ? 'completed' : p.status === 'canceled' ? 'stopped' : p.status === 'failed' ? 'failed' : 'running'
              updateStep(at, { id: 'acp-request', kind: 'request', title: 'ACP 请求', eventStatus: s, questionId: null })
            }
            break
          case 'botModelCall':
            if (typeof p.index === 'number') {
              updateStep(at, {
                id: `model-${p.index}`,
                kind: 'model',
                title: '模型调用',
                eventStatus: typeof p.status === 'string' ? p.status : '',
                questionId: null,
              })
            }
            break
          case 'botToolStarted':
          case 'botToolCompleted':
          case 'botToolFinished':
          case 'piTool':
            if (typeof p.id === 'string' && p.id) {
              const s = evt.kind === 'botToolStarted'
                ? 'running'
                : evt.kind === 'botToolCompleted'
                  ? 'completed'
                  : (typeof p.status === 'string' ? p.status : '')
              updateStep(at, {
                id: `tool-${p.id}`,
                kind: 'tool',
                title: toolTitle(p.operation),
                eventStatus: s,
                code: p.errorCode,
                questionId: null,
              })
            }
            break
          case 'piPlan':
            if (Array.isArray(p.steps)) plan = p.steps
            break
          case 'inputRequested': {
            const req = asObject(p.request)
            if (req.protocolMethod === 'bot/askQuestion' && typeof p.requestId === 'string') {
              const reqParams = asObject(req.params)
              const question = asArray(reqParams.questions)[0]
              const promptText = question && typeof question.question === 'string' ? question.question : null
              if (promptText) {
                const options = asArray(question?.options)
                  .filter(opt => typeof opt.label === 'string')
                  .map(opt => ({ label: String(opt.label) }))
                questions.set(p.requestId, {
                  id: p.requestId,
                  eventId: evt.id,
                  prompt: promptText,
                  options,
                  reason: typeof reqParams.reason === 'string' ? reqParams.reason : '',
                  answer: null,
                  state: 'open',
                  start: at,
                })
              } else {
                partial = true
              }
              updateStep(at, {
                id: `wait-${p.requestId}`,
                kind: 'wait',
                title: '等待用户答复',
                eventStatus: 'running',
                questionId: promptText ? p.requestId : null,
              })
            }
            break
          }
          case 'botQuestionResult':
            if (typeof p.requestId === 'string' && questions.has(p.requestId)) {
              const q = questions.get(p.requestId)!
              q.answer = p.answer ?? null
              q.state = 'answered'
              updateStep(at, {
                id: `wait-${p.requestId}`,
                kind: 'wait',
                title: '等待用户答复',
                eventStatus: 'completed',
                questionId: p.requestId,
              })
            }
            break
          case 'piUsage': {
            const turn = asObject(p.turn)
            if (Object.keys(turn).length > 0) {
              usage = {
                reportedAt: at,
                tokens: turn.total,
                cacheRead: turn.cacheRead,
                costUsd: turn.cost,
              }
            }
            break
          }
          case 'acpConfiguration':
            if (typeof p.provider === 'string' && typeof p.model === 'string' && p.provider && p.model) {
              model = { provider: p.provider, id: p.model }
            }
            break
          case 'piStatus': {
            const m = asObject(p.model)
            if (typeof m.provider === 'string' && typeof m.id === 'string' && m.provider && m.id) {
              model = { provider: m.provider, id: m.id }
            }
            break
          }
        }
      }
      cursor = page[page.length - 1].id
    }

    const terminal = terminalJobStatus(String(job.status ?? ''))
    if (terminal) {
      if (job.status !== 'interrupted') {
        const updatedMs = epochMs(job.updatedAt)
        if (updatedMs !== null) {
          duration = Math.max(duration, updatedMs - origin)
        }
      }
      for (const step of steps.values()) {
        if (step.end !== null) continue
        if (job.status === 'canceled' && step.kind === 'wait') {
          step.end = duration
          step.outcome = 'stopped'
        } else {
          step.outcome = 'unknown'
          partial = true
        }
      }
      for (const q of questions.values()) {
        if (q.state === 'open') q.state = 'closed'
      }
    } else {
      duration = Math.max(duration, Date.now() - origin)
    }

    if (![...steps.values()].some(s => s.kind === 'model')) {
      partial = true
    }

    const sortedSteps = [...steps.values()].sort((a, b) => a.start - b.start)
    const sortedQuestions = [...questions.values()].sort((a, b) => Number(a.eventId ?? 0) - Number(b.eventId ?? 0))
    return {
      job,
      terminal,
      duration,
      partial,
      steps: sortedSteps,
      plan,
      questions: sortedQuestions,
      model,
      usage,
    }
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
