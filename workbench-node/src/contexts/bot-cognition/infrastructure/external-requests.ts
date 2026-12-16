import { z } from 'zod'
import { asArray, asObject } from '../application/local-bot-prompt.js'
import { freshAssistantConversation, parseBotAssistantOptions, type LocalBotsAdmin } from '../application/admin/local-bots-admin.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'
import { publicJobReply } from '../../../kernel/storage/local-activities.js'
import { recordedJob, terminalJobStatus } from '../../../kernel/storage/history.js'
import { identifier, opaqueId, sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'

const requestKind = 'botExternalRequest'
const selector = z.string().trim().min(1).max(4096)
const task = z.string().trim().min(1).max(32_768).refine(value => !value.includes('\0') && Buffer.byteLength(value) <= 32_768)
const inputSchema = z.union([
  z.object({ requestId: identifier, task, assistant: selector, project: selector }).strict(),
  z.object({ requestId: identifier, task, conversation: opaqueId }).strict(),
])
type Input = z.infer<typeof inputSchema>
type Binding = ModelRow & { conversationId: string, assistantId: string, projectId: string, fingerprint: string }
type ReceiptState = 'pending' | 'prepared' | 'accepted' | 'notAccepted' | 'unknown'
interface Receipt {
  requestId: string
  receiptState: ReceiptState
  conversationId: string | null
  jobId: string | null
  jobStatus: string | null
  terminal: boolean
  pendingInputIds: string[]
  waitingKind?: string
  waitingHint?: string
}

interface ExternalRoundPort {
  isAcceptingRequest(id: string): boolean
  isConversationBusy(conversationId: string): boolean
  pendingInputIds(jobId: string): string[]
  start(conversationId: string, body: unknown, source: { externalRequest: true, homeOwner: true }): Promise<ModelRow>
  cancelJob(jobId: string): ModelRow
  evidence(conversationId: string, jobId: string): ModelRow
}

function select(rows: ModelRow[], value: string, label: string, matches: (row: ModelRow) => boolean): ModelRow {
  const exact = rows.find(row => row.id === value)
  if (exact) return exact
  const candidates = rows.filter(matches)
  if (candidates.length === 1) return candidates[0]!
  if (!candidates.length) throw new WorkbenchError('NOT_FOUND', `没有找到对应的${label}。`, 404)
  throw new WorkbenchError('CONFLICT', `${label}名称不唯一，请用候选 ID 指定。`, 409,
    { reason: 'ambiguousTarget', candidates: candidates.map(row => String(row.id)).join(',') })
}

function mismatch(requestId: string): never {
  throw new WorkbenchError('CONFLICT', '此请求号已用于其他操作或不同内容。', 409, { reason: 'requestMismatch', requestId })
}

/** One service per verified workbench instance. Durable ownership lives in the same database as botRound. */
export class BotExternalRequests {
  private readonly accepting = new Map<string, { fingerprint: string, promise: Promise<Receipt> }>()

  constructor(private readonly workbench: Workbench, private readonly admin: LocalBotsAdmin,
    private readonly rounds: ExternalRoundPort, private readonly receiptsForJob: (id: string) => ModelRow[]) {}

  private get store() { return this.workbench.store }

  private binding(id: string): Binding | null {
    return this.store.extensionById(requestKind, id) as Binding | null
  }

  private job(id: string, binding: Binding | null) {
    if (!binding) return null
    const row = this.store.jobByRequest(id)
    if (!row) return null
    const job = recordedJob(row)
    const bot = asObject(job.bot)
    if (job.kind !== 'botRound' || bot.submissionSource !== 'cli' || bot.conversationId !== binding.conversationId) mismatch(id)
    return job
  }

  status(rawId: string): Receipt {
    const id = identifier.parse(rawId)
    const binding = this.binding(id)
    const job = this.job(id, binding)
    const jobStatus = job ? String(job.status) : null
    let receiptState: ReceiptState = 'unknown'
    if (job) receiptState = 'accepted'
    else if (this.accepting.has(id)) receiptState = 'pending'
    else if (binding) receiptState = binding.rejected ? 'notAccepted' : 'prepared'
    const guiApproval = job ? asObject(asObject(job.bot).guiApproval) : {}
    let waitingKind: string | undefined
    let waitingHint: string | undefined
    if (jobStatus === 'waitingInput') {
      if (guiApproval.kind === 'human_browser_handoff' && guiApproval.status === 'pending') {
        waitingKind = 'human_browser_handoff'
        waitingHint = '等待本机工作台人工完成浏览器登录接管'
      } else if (guiApproval.kind === 'cross_boundary_upload' && guiApproval.status === 'pending') {
        waitingKind = 'cross_boundary_upload'
        waitingHint = '等待本机工作台确认跨边界本地文件上传'
      } else if (guiApproval.kind === 'single_foreground' && guiApproval.status === 'pending') {
        waitingKind = 'single_foreground'
        waitingHint = '等待本机工作台确认单次切前台操作'
      }
    }
    return { requestId: id, receiptState, conversationId: binding?.conversationId ?? null, jobId: job ? String(job.id) : null,
      jobStatus, terminal: jobStatus !== null && terminalJobStatus(jobStatus),
      pendingInputIds: jobStatus === 'waitingInput' ? this.rounds.pendingInputIds(String(job!.id)) : [],
      ...(waitingKind ? { waitingKind, waitingHint } : {}) }
  }

  async run(raw: unknown): Promise<Receipt> {
    const input = inputSchema.parse(raw)
    const fields = 'conversation' in input ? ['continue', input.conversation] : ['new', input.assistant, input.project]
    const fingerprint = sha256(JSON.stringify([...fields, input.task]))
    const active = this.accepting.get(input.requestId)
    if (active) {
      if (active.fingerprint !== fingerprint) mismatch(input.requestId)
      return active.promise
    }
    const promise = this.submit(input, fingerprint)
    this.accepting.set(input.requestId, { fingerprint, promise })
    try { return await promise } finally { this.accepting.delete(input.requestId) }
  }

  private targets(input: Extract<Input, { assistant: string }>) {
    const catalog = this.store.extensionById('botCatalog', 'main')
    const assistants = asArray(catalog?.assistants).filter(row => row.archived !== true)
    const assistant = select(assistants, input.assistant, '助手', row => asObject(row.settings).name === input.assistant)
    const projects = this.workbench.catalog().projects.filter(row => row.active === true)
    const project = select(projects, input.project, '工程', row => row.name === input.project || getRoot(row) === input.project)
    return { assistant, project, catalog: catalog! }
  }

  private async prepare(input: Input, fingerprint: string): Promise<Binding> {
    const existing = this.binding(input.requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) mismatch(input.requestId)
      return existing
    }
    const target = 'assistant' in input ? this.targets(input) : null
    const checkout = target ? await this.admin.checkout(String(target.project.id)) : null
    return this.store.mutateExtension(() => {
      const other = this.binding(input.requestId)
      if (other) {
        if (other.fingerprint !== fingerprint) mismatch(input.requestId)
        return { changed: false, result: other }
      }
      if (this.store.requestReceipt(input.requestId).found || this.store.hasExtension('jobRequest', input.requestId)
        || this.rounds.isAcceptingRequest(input.requestId)) mismatch(input.requestId)
      let conversation: ModelRow
      const records: Array<{kind: string, id: string, payload: ModelRow}> = []
      if ('conversation' in input) {
        const saved = this.store.extensionById('botConversation', input.conversation)
        if (!saved) throw new WorkbenchError('NOT_FOUND', '原会话不存在。', 404)
        const catalog = this.store.extensionById('botCatalog', 'main')
        if (!asArray(catalog?.assistants).some(row => row.id === saved.ownerId && row.archived !== true) || saved.archived) {
          throw new WorkbenchError('CONFLICT', '请选择可继续交办的普通助手会话。', 409)
        }
        conversation = saved
      } else {
        const live = this.targets(input)
        if (!checkout || live.assistant.id !== target?.assistant.id || live.project.id !== checkout.projectId || getRoot(live.project) !== checkout.path) {
          throw new WorkbenchError('CONCURRENT_CHANGE', '助手或工程已变化，请核对后重新交办。', 409)
        }
        const options = parseBotAssistantOptions(this.store.extensionById('botAssistantOptions', String(live.assistant.id)))
        conversation = freshAssistantConversation(live.assistant, options)
        conversation.checkout = checkout
        conversation.runOverrides = ['project']
        records.push({ kind: 'botConversation', id: String(conversation.id), payload: conversation },
          { kind: 'botCatalog', id: 'main', payload: { ...live.catalog, version: Number(live.catalog.version) + 1 } })
      }
      const projectId = asObject(conversation.checkout).projectId
      if (typeof projectId !== 'string') throw new WorkbenchError('CONFLICT', '普通 Bot CLI 交办需要在原会话绑定一个工程。', 409)
      const binding = { conversationId: String(conversation.id), assistantId: String(conversation.ownerId), projectId,
        runtime: conversation.runtime, fingerprint, task: input.task, rejected: false }
      records.push({ kind: requestKind, id: input.requestId, payload: binding })
      this.store.commitEffectsInTx({ records })
      return { changed: true, result: binding }
    })
  }

  private async submit(input: Input, fingerprint: string): Promise<Receipt> {
    let binding: Binding
    try {
      binding = await this.prepare(input, fingerprint)
    } catch (error) {
      if (error instanceof WorkbenchError && error.context?.reason !== 'requestMismatch') {
        throw new WorkbenchError(error.code, error.message, error.status,
          { ...error.context, requestId: input.requestId, receiptState: 'notAccepted' })
      }
      throw error
    }
    if (this.job(input.requestId, binding)) return this.status(input.requestId)
    try {
      const conversation = this.store.extensionById('botConversation', binding.conversationId)
      if (!conversation || conversation.ownerId !== binding.assistantId || asObject(conversation.checkout).projectId !== binding.projectId) {
        throw new WorkbenchError('CONFLICT', '原请求绑定的助手、会话或工程已变化。', 409, { reason: 'targetChanged' })
      }
      if (this.rounds.isConversationBusy(binding.conversationId)) {
        throw new WorkbenchError('CONFLICT', '本会话已有未结束的轮次，本次指令尚未受理。', 409, { reason: 'conversationBusy' })
      }
      await this.rounds.start(binding.conversationId, { requestId: input.requestId, assistantId: binding.assistantId,
        expectedRuntime: binding.runtime ?? undefined,
        version: conversation.version, draftVersion: 0, grantId: null, prompt: input.task }, { externalRequest: true, homeOwner: true })
      return this.status(input.requestId)
    } catch (error) {
      if (this.job(input.requestId, binding)) return this.status(input.requestId)
      if (error instanceof WorkbenchError) {
        this.store.saveExtension(requestKind, input.requestId, { ...binding, rejected: true })
        throw new WorkbenchError(error.code, error.message, error.status,
          { ...error.context, requestId: input.requestId, conversationId: binding.conversationId, receiptState: 'notAccepted' })
      }
      throw error
    }
  }

  stop(id: string) {
    const receipt = this.status(id)
    if (!receipt.jobId) return { ...receipt, stopRequested: false }
    if (!receipt.terminal) this.rounds.cancelJob(receipt.jobId)
    return { ...this.status(id), stopRequested: !receipt.terminal }
  }

  async result(id: string, signal: AbortSignal) {
    const receipt = this.status(id)
    if (!receipt.jobId || !receipt.conversationId) return { ...receipt, publicReply: null, replyComplete: false,
      replyTruncated: false, replyIncompleteReason: 'noAcceptedJob', evidence: null, acceptanceReceipts: [] }
    const reply = await publicJobReply(this.store, receipt.jobId, signal)
    const evidence = this.rounds.evidence(receipt.conversationId, receipt.jobId)
    const finishedReply = receipt.jobStatus === 'completed' || receipt.jobStatus === 'succeeded'
    const replyIncompleteReason = reply.truncated ? 'activityTextTruncated' : !finishedReply ? 'jobNotCompleted' : !reply.text ? 'noPublicReply' : null
    return { ...receipt, publicReply: reply.text || null, replyComplete: replyIncompleteReason === null,
      replyTruncated: reply.truncated, replyIncompleteReason, evidence: { ...evidence, changeCount: evidence.captured ? evidence.changeCount : null },
      acceptanceReceipts: this.receiptsForJob(receipt.jobId) }
  }
}
