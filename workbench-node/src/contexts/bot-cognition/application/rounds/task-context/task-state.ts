import { diagnosticPage, mergePage, type PageLedger, type DshFileWriteEvent } from '../../../../agent-runtime/index.js'
import { z } from 'zod'
import { sha256, WorkbenchError } from '../../../../../protocol.js'
import { normalizeRelativePath } from '../../../../../kernel/paths.js'
import { recordedJob } from '../../../../../kernel/storage/history.js'
import type { BotContextStatusSnapshot as Snapshot } from '../../../../../protocol/contracts/bot-context-status.js'
import type { ModelRow } from '../../../../../store.js'
import { TaskResultCache, safeEvidence, type CachedEvidence } from '../../../infrastructure/task-result-cache.js'
import { fenceReferenceBlock } from '../../../domain/bot-memory-security.js'
import { asObject } from '../../local-bot-prompt.js'
import { limitBotPermission } from '../../../../../protocol/contracts/bot-access.js'
import { currentAccess } from '../../task-access.js'
import { withGuidance } from '../round-guidance-view.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from '../round-types.js'
import { assertFitsTurn } from '../context-budget.js'
import { coversVisible, evidenceIndex, readKey, visibleReads, type ReadProof } from './read-evidence.js'
import { BatchProgress, completeBatch, pressure } from './progress.js'
import { emptyStatus, sample } from './snapshot.js'

export const TASK_CONTEXT = 'botTaskContext'
type Note = { finding:string, next:string, evidenceIds:string[] }
type Intent = { name:string, target:string, before?:string, after?:string, status:'pending'|'confirmed'|'unknown' }
type Reduction = { changed:number, removed:number, used:number, size:number, durationMs?:number }
type Decision = { action:'continue'|'project'|'hold'|'stop', hint?:string }
const now = () => new Date().toISOString()
const validIds = z.array(z.string().max(512)).max(512)
const control = z.object({
  phase: z.enum(['beforeRequest','providerRequest']),
  jobId:z.string(), attemptId:z.number().int().nonnegative(), requestSeq:z.number().int().positive(),
  expectedToolIds:validIds.optional(), settledToolIds:validIds.optional(), visibleToolIds:validIds.optional(),
  tools:validIds.optional(), activeTools:validIds.optional(), batchKnown:z.boolean().optional(),
  controlVerified:z.boolean().optional(), requestChars:z.number().int().nonnegative().optional(),
  stateRevision:z.number().int().nonnegative().optional(), retry:z.boolean().optional(),
  billion:z.boolean().optional(),
  compression:z.object({failed:z.boolean(), signature:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  projection:z.object({durationMs:z.number().nonnegative().optional(),used:z.number().nonnegative().optional(),size:z.number().positive().optional(),changed:z.number().int().positive(),removed:z.number().int().nonnegative()}).optional(),
  usage:z.object({used:z.number().nonnegative().nullable(), size:z.number().positive().nullable()}).nullish(),
})
const safeTools = new Set(['acp_status','search_context','acp_cache','acp_read_original_image','compress','read','search_files','list_files','read_skill','read_project_wiki','git_status','git_diff',
  'search_memory_and_history','record_progress','retrieve','plan','update_plan','read_word_document','ocr_git_diff'])
const fileWrites = new Set(['edit','write'])
const MAX_READS = 256

function writePath(path:unknown) {
  try { return normalizeRelativePath(path) } catch { return undefined } // The file tool reports invalid input.
}

function actionTarget(name:string,args:ModelRow) {
  // Use precisely the fields the file tool consumes. Proof metadata and aliases
  // such as dir//file cannot turn a replay into a new write.
  const path = fileWrites.has(name) ? writePath(args.path) : undefined
  const input = !path ? args : name === 'edit' ? {path,oldText:args.oldText,newText:args.newText} :
    {path,content:args.content}
  return sha256(JSON.stringify([name,Object.entries(input).sort(([a],[b])=>a.localeCompare(b))]))
}

function scope(ctx: RoundRuntimeContext,p: ExecuteRoundParams) {
  const conv = ctx.directoryRepo.find('botConversation',p.convId)
  const bot = asObject(recordedJob(ctx.jobLedger.findJob(p.jobId)!).bot)
  const identity = [p.convId,conv?.contextStart,conv?.chatReset,p.assistantId,p.channelId,
    p.host,p.model,p.checkoutSnapshot?.projectId,p.checkoutRoot,p.checkoutSnapshot?.identity,p.folderScope,
    p.taskAccess,p.accessMode,p.sandboxMode,bot.routingScope,p.staticBaselineDigest,p.channelTarget?.main]
  return sha256(JSON.stringify(identity))
}

export class TaskState {
  readonly status: Snapshot
  readonly cache: TaskResultCache
  readonly binding: string
  readonly active: boolean
  private batch = new BatchProgress()
  private reads: ReadProof[] = []
  private coverage: PageLedger = new Map()
  private unresolved = new Set<string>()
  private visible = new Set<ReadProof>()
  private refs: CachedEvidence[] = []
  private notes: Note[] = []
  private actionPaths = new Map<string,string>()
  private intents = new Map<string,Intent>()
  private confirmed = new Set<string>()
  private inFlight = new Map<string,string>()
  private uncertain = false
  private lastRequest = 0
  private lastProvider = 0
  private lastDecisionKey = ''
  private lastProviderKey = ''
  private lastCompress = ''
  private batchHistory: ModelRow[] = []
  private compressionHistory: ModelRow[] = []
  private lastDispatch = 0
  private lastAction: Decision = {action:'continue'}
  private lastSignature = ''
  private firstLoop = ''
  private sameLoopBatches = 0
  private previousChars = 0
  private growth = 0
  private budgetBlocked = false
  private budgetFailures = 0
  private lastHint = ''
  private lastUsage: Snapshot['currentUsage'] = null
  private samplePending = false
  private lastProjectionAt = 0
  private projectionWindow?: number
  private seenTools = new Set<string>()
  private failedTools = new Set<string>()
  private segmentTokens?: ModelRow
  private priorTokens?: ModelRow
  private lastRevision = 0
  private segmentController = new AbortController()
  private requested?: 'recover'|'stop'
  private receivedVersion?: string
  private readonly inherited?: string
  private readonly directory: string
  private readonly canCache: boolean

  constructor(private readonly ctx: RoundRuntimeContext, private readonly p: ExecuteRoundParams) {
    this.status = emptyStatus(p.jobId,p.assistantId,p.host,p.model)

    this.directory = ctx.store.directory
    this.cache = new TaskResultCache(this.directory)
    this.binding = scope(ctx,p)
    this.active = this.status.capabilities.batch === 'model' && !p.matterId && !p.automatedMatter && !p.receiptTransfer &&
      !p.delegation && !p.channelMaterials && !p.separateAnswer && !p.home && !p.fromExternalRequest &&
      process.env.YSS_CONTEXT_CONTROL !== '0'
    if (this.active) this.status.stats.executed = this.status.stats.failed = 0
    this.canCache = this.active && !!p.checkoutRoot && !p.folderScope?.reason
    const source = !p.delegation && !p.home && !p.separateAnswer && !p.channelMaterials && !p.fromExternalRequest
      ? p.contextSourceId : undefined
    if (source) {
      const prior = ctx.directoryRepo.find(TASK_CONTEXT,source)
      const original = ctx.jobLedger.findJob(source)
      if (original && !original.revoked && !original.withdrawn && !original.deleted && !original.invalidated &&
          prior?.schemaVersion === 1 && prior.scopeDigest === this.binding && prior.jobId === source &&
          !ctx.directoryRepo.has('botChatVisibility',source)) {
        this.inherited = source
        if (prior.uncertain === true) this.uncertain = true
        // A previous read may guide a fresh lookup, but cannot grant visibility or editing rights.
        const entries = z.array(z.object({path:z.string(),digest:z.string(),start:z.number().int().nonnegative(),
          end:z.number().int().nonnegative(),project:z.string().optional(),
          toolCallId:z.string().optional(),evidenceId:z.string().optional()})).max(MAX_READS).safeParse(prior.reads)
        if (entries.success) this.reads = entries.data.filter(r=>safeEvidence(r.path) && r.end >= r.start)
          .map(({toolCallId,...r}) => ({...r,evidenceId:r.evidenceId ?? toolCallId}))
        const notes = z.array(z.object({finding:z.string().max(480),next:z.string().max(320),
          evidenceIds:validIds})).max(4).safeParse(prior.notes)
        if (notes.success) this.notes = notes.data.filter(n=>safeEvidence(JSON.stringify(n)))
        if (Array.isArray(prior.refs)) this.refs = prior.refs.filter(r => r && r.jobId === source && r.scope === this.binding && r.expires > Date.now())
        for (const item of Array.isArray(prior.intents) ? prior.intents : []) {
          if (!item || typeof item.target !== 'string') { this.uncertain = true; continue }
          if (item.status === 'confirmed') this.confirmed.add(item.target)
          else if (item.status === 'pending' || item.status === 'unknown') {
            this.uncertain = true
            this.unresolved.add(item.target)
          }
          this.intents.set('prior:' + item.target, item)
        }
      }
    }
  }

  get signal() { return AbortSignal.any([this.p.controller.signal,this.segmentController.signal]) }
  get frozen() { return !!this.requested }
  get attempt() { return this.status.attemptId }
  get enabled() { return this.active && !this.p.playbookAutomatic }
  get exited() { return this.status.capabilities.exitVerified }
  get budgetUsage() { return this.status.currentUsage ?? this.lastUsage }
  get blockedReason() { return this.status.reason }
  setVersion(version: string) { this.receivedVersion = version }
  exit(verified?:boolean) { this.status.capabilities.exitVerified = verified === true }
  exhausted = () => { this.budgetBlocked = true }

  private assertCurrent() {
    if (this.p.controller.signal.aborted || this.ctx.isClosing() || this.ctx.contextSync?.isConversationInvalidated(this.p.convId)) {
      throw new WorkbenchError('CANCELED','任务已停止或当前会话已失效。',409)
    }
    const run = this.ctx.activeJobs.get(this.p.jobId)
    const conv = this.ctx.directoryRepo.find('botConversation',this.p.convId)
    if (!run || !conv || conv.archived || scope(this.ctx,this.p) !== this.binding ||
        limitBotPermission(currentAccess(this.ctx.directoryRepo,this.p.taskAccess), this.p.accessMode) !== this.p.accessMode)
      throw new WorkbenchError('CONCURRENT_CHANGE','任务范围或成员权限已变化，请核对后续办。',409)
    this.p.verifyChannelDelivery?.()
    this.p.verifyTaskRecipient?.()
  }
  private record() {
    const {status:s,p} = this
    return {id:p.jobId,jobId:p.jobId,schemaVersion:1,revision:s.revision,scopeDigest:this.binding,
      conversationId:p.convId,goalRef:p.jobId,attachmentRefs:p.userImages?.map(a => a.mediaId),
      constraintRefs:{ task:p.jobId, supplements:'botSteerSubmitted' }, pendingChecks: this.notes.map(n => n.next),
      batches:this.batchHistory, compressionHistory:this.compressionHistory,
      prior:this.inherited,attemptId:s.attemptId,recoveryCount:s.recoveryCount,lastSettledBatch:this.lastRequest,
      status:s,reads:this.reads,notes:this.notes,refs:this.refs.filter(r => r.jobId === p.jobId),
      intents:[...this.intents.values()],uncertain:this.uncertain,firstLoop:this.firstLoop}
  }
  persist(emit = true) {
    const {status:s,p:{jobId}} = this
    s.revision = this.lastRevision + 1
    s.updatedAt = now()
    this.ctx.store.commitEffects({
      guards:[{kind:TASK_CONTEXT,id:jobId,...(this.lastRevision ? {expectedRevision:this.lastRevision} : {mustNotExist:true})}],
      records:[{kind:TASK_CONTEXT,id:jobId,payload:this.record()}],
      events:emit ? [{jobId,kind:'botContextStatus',payload:{...s},createdAt:s.updatedAt}] : [],
    })
    this.lastRevision = s.revision
  }
  terminal(phase: string) {
    const s = this.status
    s.phase = phase === 'completed' || phase === 'canceled' || phase === 'interrupted' ? phase : 'failed'
    if (s.phase === 'completed' || s.phase === 'canceled') delete s.reason
    this.closePendingMeasurement()
    s.updatedAt = now()
    s.revision = this.lastRevision + 1
    return this.record()
  }
  isVisible = (input: ReadProof) => {
    if (process.env.YSS_CONTEXT_DEDUP === '0' || !this.status.capabilities.visibility) return false
    return coversVisible(this.visible,input)
  }
  excerpt(value: ModelRow) {
    const stats = this.status.stats
    if (value.kind === 'budget_exhausted') { this.exhausted(); return }
    if (value.kind === 'location') { stats.deduplicated++; stats.reused++ }
    if (typeof value.path !== 'string' || typeof value.digest !== 'string') return
    const {path,digest} = value
    const project = typeof value.project === 'string' ? value.project : undefined
    this.reads = this.reads.filter(r => r.path !== path || r.project !== project || r.digest === digest)
    for (const r of this.visible) {
      if (r.path === path && r.project === project && r.digest !== digest) this.visible.delete(r)
    }
    if (value.kind !== 'file' && value.kind !== 'location') return
    const start = Number(value.start), end = Number(value.end)
    const toolCallId = typeof value.toolCallId === 'string' ? value.toolCallId : undefined
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return
    const evidenceId = typeof value.ref === 'string' && /^loc_[a-f0-9]{24}$/.test(value.ref) ? value.ref : undefined
    const proof = {path,digest,project,start,end,toolCallId,evidenceId}
    const added = value.kind === 'location' ? 0 : Number(value.newChars ?? end - start)
    const key = readKey(proof)
    this.batch.read(toolCallId,key,value.empty && !this.coverage.has(key) ? 1 : added)
    if (value.kind !== 'file' || start === end && !value.empty) return
    stats.readChars += end - start
    // The access ledger must restart empty; reporting still counts a restored range as repeated.
    const union = mergePage(this.coverage.get(key),digest,Number(value.total ?? end),start,end)
    this.coverage.set(key,union.progress)
    stats.repeatChars += union.repeatedChars
    if (this.p.home || !this.p.checkoutRoot || !safeEvidence(path)) return
    this.reads.push(proof)
    if (this.reads.length > MAX_READS) {
      const cited = new Set(this.notes.flatMap(n=>n.evidenceIds))
      const index = this.reads.findIndex(r => !this.visible.has(r) && !cited.has(r.evidenceId ?? r.toolCallId ?? ''))
      this.reads.splice(Math.max(0,index),1)
    }
  }

  toolStart = (name:string,args:ModelRow,id?:string) => {
    if (this.frozen) throw new WorkbenchError('CONFLICT','正在结清上个执行段，禁止新增操作。',409)
    if (!id || this.inFlight.has(id)) throw new WorkbenchError('CONFLICT','工具调用标识缺失或重复。',409)
    if (!safeTools.has(name)) {
      const target = actionTarget(name,args)
      if (this.confirmed.has(target)) throw new WorkbenchError('CONFLICT','原任务已执行此操作，请核实回执，勿重复执行。',409)
      if (this.unresolved.has(target) || this.unresolved.size && (fileWrites.has(name) || name.startsWith('git_')))
        throw new WorkbenchError('CONFLICT','原任务存在未确认操作，先核实目标和回执。',409)
      const intentId = this.attempt + ':' + id
      if (this.intents.has(intentId)) throw new WorkbenchError('CONFLICT','工具调用标识重复，请核对原回执。',409)
      const path = fileWrites.has(name) && writePath(args.path)
      if (path) this.actionPaths.set(intentId,path)
      this.intents.set(intentId, {name,target,status:'pending'})
      this.persist(false)
    }
    this.batch.start(id,name,args)
    this.inFlight.set(id,name)
    this.status.stats.executed = (this.status.stats.executed ?? 0) + 1
  }
  writeOutcome = (id:string, receipt:Pick<DshFileWriteEvent,'mode'|'path'|'beforeDigest'|'afterDigest'> & { unchanged?:true }) => {
    const key = this.attempt + ':' + id
    const item = this.intents.get(key)
    if (!item || item.status !== 'pending' || item.after || item.name !== receipt.mode ||
        this.actionPaths.get(key) !== receipt.path || this.inFlight.get(id) !== receipt.mode) {
      this.uncertain = true
      return
    }
    if (receipt.unchanged) {
      this.intents.delete(key)
      this.actionPaths.delete(key)
      this.batch.unchanged(id)
      this.persist(false)
      return
    }
    // Diffs aggregate a whole round. Only the durable per-operation receipt proves this edge.
    item.before = receipt.beforeDigest ?? undefined
    item.after = receipt.afterDigest
    this.reads = this.reads.filter(r=>r.path !== receipt.path || r.digest === receipt.afterDigest)
    for (const r of this.visible) if (r.path === receipt.path) this.visible.delete(r)
  }
  toolEnd = (name:string,failed:boolean,id?:string,resultDigest?:string) => {
    if (!id || this.inFlight.get(id) !== name) return
    this.inFlight.delete(id)
    this.batch.end(id,failed,resultDigest)
    if (failed) this.recordFailure(id)
    else if (name === 'retrieve') this.status.stats.restored++
    const intentId = this.attempt + ':' + id
    const item = this.intents.get(intentId)
    if (item?.status !== 'pending' || item.name !== name) return
    const path = this.actionPaths.get(intentId)
    const write = path ? this.p.diffs.get(path) : undefined
    this.actionPaths.delete(intentId)
    const unverified = fileWrites.has(name) && (!item.after || write?.afterDigest !== item.after || write.mixed)
    item.status = failed || unverified ? 'unknown' : 'confirmed'
    if (!fileWrites.has(name) || item.status === 'unknown') this.uncertain = true
    this.persist(false)
  }

  offload = (input:{tool:string,text:string}) => {
    if (!this.canCache || this.frozen || this.refs.length >= 64) return
    this.assertCurrent()
    const digest = sha256(input.text)
    const existing = this.refs.find(r => r.digest === digest && this.cache.read(r,this.binding) !== undefined)
    if (existing) return existing.ref
    const entry = this.cache.save(this.p.jobId,this.binding,input.tool,input.text)
    if (!entry) return
    this.refs.push(entry)
    this.persist(false)
    return entry.ref
  }
  readonly tools = {
    definitions: [
      {name:'retrieve',description:'按本任务临时证据引用取回片段。历史结果不作为当前写入依据。',
        inputSchema:{type:'object',additionalProperties:false,required:['ref'],properties:{
          ref:{type:'string'},offset:{type:'integer',minimum:0},maxChars:{type:'integer',minimum:1}}}},
      {name:'record_progress',description:'仅在形成阶段结论时记录简短假设和待验证步骤。不要记录推理过程或敏感信息。',
        inputSchema:{type:'object',additionalProperties:false,required:['finding','next'],properties:{
          finding:{type:'string',maxLength:480},next:{type:'string',maxLength:320},
          evidenceIds:{type:'array',items:{type:'string'},maxItems:8}}}},
    ],
    invoke: async (name:string,args:ModelRow,toolCallId?:string,budget?:number) => {
      this.assertCurrent()
      const result = (text:string,isError = false) => ({content:[{type:'text' as const,text}],isError})
      if (name === 'record_progress') {
        const note = z.object({finding:z.string().trim().min(1).max(480),next:z.string().trim().min(1).max(320),
          evidenceIds:z.array(z.string().max(128)).max(8).default([])}).strict().safeParse(args)
        if (!note.success || !safeEvidence(JSON.stringify(note.data))) return result('只记录简短、无敏感信息的假设与下一步。',true)
        const evidence = new Map<string,string>()
        for (const id of note.data.evidenceIds) {
          const cache = this.refs.find(r=>r.ref === id && r.expires > Date.now())
          const read = this.reads.findLast(r=>r.toolCallId === id || r.evidenceId === id)
          if (cache) evidence.set(id,cache.digest)
          else if (read) evidence.set(read.evidenceId ?? id,readKey(read))
        }
        note.data.evidenceIds = [...evidence.keys()]
        this.batch.note(toolCallId,[...evidence.values()])
        if (!this.notes.some(n=>JSON.stringify(n) === JSON.stringify(note.data))) {
          this.notes = [...this.notes.slice(-3),note.data]
          this.persist(false)
        }
        return result('已保存为待核实的分析记录。')
      }
      const request = z.object({ref:z.string().regex(/^[a-f0-9]{32}$/),offset:z.number().int().min(0).default(0),
        maxChars:z.number().int().positive().max(524288).default(2000)}).strict().safeParse(args)
      if (!this.canCache || name !== 'retrieve' || !request.success) return result('证据不可用。',true)
      const {ref,offset,maxChars} = request.data
      const entry = this.refs.find(r => r.ref === ref)
      const source = entry && this.ctx.directoryRepo.find(TASK_CONTEXT,entry.jobId)
      if (!entry || source?.scopeDigest !== this.binding || source.schemaVersion !== 1 ||
          this.ctx.directoryRepo.has('botChatVisibility',entry.jobId) ||
          !Array.isArray(source.refs) || !source.refs.some(r => r?.ref === ref && r.digest === entry.digest))
        return result('证据不可用。',true)
      const text = this.cache.read(entry,this.binding)
      if (!text) return result('证据已失效，不能自动重放原操作。',true)
      const tail = (i:number) => /[\uDC00-\uDFFF]/u.test(text.charAt(i))
      if (offset >= text.length || tail(offset)) return result('请核对原文偏移量。',true)
      const page = diagnosticPage(text,offset,maxChars,budget)
      if (!page) return result('片段过短，请增加 maxChars。',true)
      this.assertCurrent()
      this.batch.retrieve(toolCallId,{digest:entry.digest,total:text.length,start:offset,end:page.end})
      return result(page.text)
    },
  }

  private measure(value:ModelRow) {
    const s = this.status
    const indexed = s.capabilities.batch === 'model'
    const index = value.callIndex
    if (indexed && index != null && (typeof index !== 'number' || !Number.isSafeInteger(index) ||
        index < 0 || index + 1 !== s.stats.calls)) return false
    const call = indexed ? s.stats.calls || null : null
    // A delayed event (including final session stats) cannot verify its own projection.
    if (this.samplePending && indexed && (!call || call <= this.lastProjectionAt)) return false
    const reading = sample(value,call)
    if (!reading) { s.currentUsage = null; return true }
    const last = this.lastUsage
    if (last?.size !== reading.size) this.growth = 0
    else if (last.call !== reading.call || !indexed) this.growth = reading.used-last.used
    if (this.samplePending) {
      if (indexed && index != null && s.compression.before != null && this.projectionWindow === reading.size &&
          call === this.lastProjectionAt + 1) {
        s.compression.after = reading.used
        s.compression.state = reading.used < s.compression.before ? 'verified' : 'ineffective'
        if (s.compression.state === 'verified') s.stats.compactions++
      } else s.compression.state = 'observed'
      const prior = this.compressionHistory.at(-1)
      if (prior) Object.assign(prior,s.compression)
      this.samplePending = false
    }
    s.lastMeasuredUsage = s.currentUsage = this.lastUsage = reading
    if (!this.frozen) s.phase = 'running'
    return true
  }
  private closePendingMeasurement() {
    if (!this.samplePending) return
    this.samplePending = false
    this.status.compression.state = 'observed'
    const prior = this.compressionHistory.at(-1)
    if (prior) prior.state = 'observed'
  }
  reduced(input?:Partial<Reduction> & Pick<Reduction,'changed'|'removed'>, owner:Snapshot['compression']['owner'] = input ? 'yss' : 'host') {
    const s = this.status
    if (input) {
      s.stats.projections += input.changed
      s.stats.removedChars += input.removed
      if (input.durationMs != null) s.stats.projectionMs = (s.stats.projectionMs ?? 0) + input.durationMs
    }
    this.visible.clear()
    this.closePendingMeasurement()
    const current = s.currentUsage?.call === s.stats.calls || s.capabilities.batch !== 'model' ? s.currentUsage : null
    this.lastProjectionAt = s.stats.calls
    this.projectionWindow = input?.size ?? current?.size ?? undefined
    this.samplePending = true
    s.compression = {owner,state:'pending',before:input?.used ?? current?.used}
    this.compressionHistory = [...this.compressionHistory.slice(-31),{ ...s.compression, attemptId:this.attempt,
      requestSeq:this.lastRequest, durationMs:input?.durationMs, removedChars:input?.removed }]
    s.currentUsage = null
    if (!this.frozen) s.phase = 'organizing'
    this.persist()
  }
  private recordFailure(id?:string) {
    if (!id || this.failedTools.has(this.attempt + ':' + id)) return
    this.failedTools.add(this.attempt + ':' + id)
    this.status.stats.failed = this.failedTools.size
  }

  /** Each Pi segment reports cumulative counters. Combine the two last snapshots, never their timelines. */
  usage(value:ModelRow) {
    const turn = asObject(value.turn)
    this.segmentTokens = turn
    if (!this.attempt || !this.priorTokens) return value
    const combined:ModelRow = {}
    for (const key of ['input','output','cacheRead','cacheWrite','total','cost']) {
      const before = this.priorTokens[key], after = turn[key]
      if (typeof before === 'number' && typeof after === 'number') combined[key] = before + after
    }
    if (turn.costFromProvider && this.priorTokens.costFromProvider) combined.costFromProvider = true
    return {...value,turn:combined}
  }

  event(kind:string,value:ModelRow) {
    const s = this.status
    if (kind === 'botModelCall' && value.status === 'running') {
      s.stats.calls++
      if (this.lastDispatch > 0) {
        s.stats.requestWaitMs = (s.stats.requestWaitMs ?? 0) + Math.max(0,Date.now()-this.lastDispatch)
        this.lastDispatch = 0
      }
    } else if (kind === 'botModelCall' && value.errorCode === 'stream_error') {
      s.reason = '模型流错误，原因未确定'
    } else if (kind === 'acpContextUsage') {
      if (!this.measure(value)) return false
      if (!this.enabled || s.stats.calls === 1) this.persist()
    } else if (kind === 'piTool') {
      const id = String(value.toolCallId || value.id || '')
      if (value.status === 'failed' || value.isError) this.recordFailure(id)
      const key = this.attempt + ':' + id
      if (!this.seenTools.has(key)) {
        this.seenTools.add(key)
        s.stats.tools++
      }
      if (value.source === 'extension' && !safeTools.has(String(value.operation || value.name))) this.uncertain = true
    } else if (kind === 'hostCompacted' || kind === 'botHostCompacted') this.reduced()
    else if (kind === 'hostCompactionState' && value.status === 'started' && !this.frozen) {
      s.phase = 'organizing'
      this.persist()
    }
  }

  /** Hook is a synchronous boundary for policy; optional asynchronous trace cannot release a hold. */
  control = async (raw: ModelRow, onReduction?: (stats:Reduction)=>void): Promise<Decision> => {
    const info = control.parse(raw)
    const s = this.status
    if (!this.enabled || info.jobId !== this.p.jobId || info.attemptId !== this.attempt) return {action:'stop'}
    if (this.frozen) return {action:'hold'}
    if ((info.stateRevision ?? 0) > this.lastRevision) return {action:'stop'}
    this.assertCurrent()
    const key = sha256(JSON.stringify(info))
    const verified = info.controlVerified === true
    if (info.phase === 'providerRequest') {
      if (info.requestSeq !== this.lastRequest) return {action:'stop'}
      if (info.requestSeq === this.lastProvider) return {action:key === this.lastProviderKey ? 'continue' : 'stop'}
      if (verified !== s.capabilities.requestHold || info.projection && !verified) return {action:'stop'}
      this.lastProviderKey = key
      this.lastProvider = info.requestSeq
      if (info.projection) {
        const used = info.projection.used ?? s.currentUsage?.used
        const size = info.projection.size ?? s.currentUsage?.size
        this.reduced(info.projection)
        if (used != null && size) onReduction?.({...info.projection,used,size})
      }
      this.visible = visibleReads(this.reads,verified ? info.visibleToolIds : [])
      s.capabilities.visibility = this.visible.size > 0
      if (info.activeTools) {
        s.capabilities.compressionTools = info.activeTools.includes('compress')
        s.capabilities.retrievalTool = info.activeTools.includes('acp_retrieve')
      }
      this.lastDispatch = Date.now()
      return {action:'continue'}
    }
    if (info.requestSeq === this.lastRequest) return key === this.lastDecisionKey ? this.lastAction : {action:'stop'}
    if (info.requestSeq < this.lastRequest || this.lastProvider !== this.lastRequest) return {action:'stop'}
    this.lastDecisionKey = key
    if (info.billion) s.capabilities.engine = 'billion-context'
    s.capabilities.requestHold = verified
    const continuous = info.requestSeq === this.lastRequest + 1
    this.lastRequest = info.requestSeq
    this.visible.clear()
    s.capabilities.visibility = false
    if (info.usage?.used != null && !info.retry && !this.samplePending &&
        (!this.lastUsage || this.lastUsage.call !== s.stats.calls)) this.measure(info.usage)
    s.stats.retries = (s.stats.retries ?? 0) + Number(!!info.retry)
    s.stats.summaryCalls ??= 0
    if (info.tools?.some(name => !safeTools.has(name) && !fileWrites.has(name))) this.uncertain = true
    const batch = this.batch.settle(info)
    if (batch.kind === 'new') this.lastCompress = ''
    if (info.compression && verified && info.billion && completeBatch(info) && info.tools?.every(t=>t==='compress')) {
      const {signature,failed} = info.compression
      const repeated = this.lastCompress === signature
      const noGain = !!this.lastCompress && s.compression.owner === 'billion-context' && s.compression.state === 'ineffective'
      // Keep measuring distinct successful ranges even after a low-yield attempt.
      // Loop intervention stays independent of the next provider measurement.
      if (!failed && !repeated) this.reduced(undefined,'billion-context')
      this.lastCompress = signature
      if (failed || repeated || noGain) {
        batch.kind = 'repeat'
        batch.signature = signature
        batch.reason = '插件压缩未产生新的可用空间'
      }
    }
    this.batchHistory = [...this.batchHistory.slice(-31),{attemptId:this.attempt,requestSeq:this.lastRequest,
      callIndex:s.stats.calls,expected:info.expectedToolIds?.length,settled:info.settledToolIds?.length,
      classification:batch.kind,signature:batch.signature}]
    if (!continuous || batch.kind === 'unknown' || batch.kind === 'new') {
      s.stats.stalled = this.sameLoopBatches = 0
      this.lastSignature = ''
    } else if (batch.kind === 'repeat') {
      s.stats.stalled++
      this.lastSignature = batch.signature
      this.sameLoopBatches = batch.signature && batch.signature === this.firstLoop ? this.sameLoopBatches + 1 : 0
    }
    this.budgetFailures = this.budgetBlocked ? this.budgetFailures + 1 : 0
    const budget = pressure(this.budgetUsage,info.requestChars ?? 0,this.previousChars,this.growth)
    this.previousChars = info.requestChars ?? 0
    const evidence = this.reads.at(-1)
    const advice = evidence ? '最近核对 '+JSON.stringify(evidence.path)+' ['+evidence.start+','+evidence.end+')。' : ''
    const stalled = s.stats.stalled
    const loopAgain = this.attempt > 0 && this.sameLoopBatches >= 3
    const urgent = this.budgetFailures >= 2 || budget.room !== null && budget.room <= 0 && this.budgetBlocked || budget.level === 'critical' && (this.budgetBlocked ||
      this.status.compression.state === 'ineffective' || stalled >= 3)
    this.budgetBlocked = false
    const enabled = process.env.YSS_CONTEXT_PROGRESS !== '0' && verified
    let hint = ''
    if (enabled && (stalled === 3 || stalled === 5) && batch.kind === 'repeat') {
      if (info.compression) hint = '压缩区间无新增收益，请检查可用范围和现有证据，不要重复压缩。'
      else hint = advice + '连续 '+stalled+' 批没有新增证据。停止重复翻页，改用可用的精确搜索、定位或实测。确需复核时用 verify=true、maxChars 限长。'
    } else if (this.budgetFailures || budget.level === 'short' || budget.level === 'critical') {
      hint = '当前空间紧张，请只取必要的短片段或核实已有证据，不重复提交大请求。'
    } else if (budget.level === 'focus') hint = '优先完成已定位问题的修改或验证，避免扩大读取范围。'
    else if (budget.level === 'prepare' || budget.level === 'compress') hint = '如已有阶段结论，可用 record_progress 记录直接依据和下一步，保留用户约束。'
    if (batch.kind === 'new' && !hint) this.lastHint = ''
    if (hint === this.lastHint) hint = ''
    else if (hint) this.lastHint = hint
    const project = process.env.YSS_CONTEXT_PROJECTION !== '0' &&
      (this.budgetFailures > 0 || ['compress','focus','short','critical'].includes(budget.level))
    if (verified && (urgent || enabled && (loopAgain || stalled >= 8))) {
      return this.freeze(urgent ? '整理后可用空间仍不足' : batch.reason)
    }
    if (!verified) hint = ''
    this.persist()
    this.lastAction = {action:verified && project ? 'project' : 'continue', ...(hint ? {hint} : {})}
    return this.lastAction
  }

  freeze(reason:string):Decision {
    if (this.frozen) return {action:'hold'}
    const canRecover = this.enabled && this.status.capabilities.requestHold && !this.attempt && process.env.YSS_CONTEXT_RECOVERY !== '0' && !this.uncertain &&
      !this.p.unknownReceipt && !this.p.uncertainWrites?.size && !this.p.waiters.size && !this.inFlight.size
    this.requested = canRecover ? 'recover' : 'stop'
    this.status.phase = canRecover ? 'recovering' : 'blocked'
    this.status.reason = canRecover ? reason : reason + '，已保留进度，请核对后续办。'
    const active = this.ctx.activeJobs.get(this.p.jobId)
    if (active) active.switchingContext = true
    try { this.persist() } finally {
      // The bridge may be waiting for this very request. Do not wait for its HTTP server to close.
      const segment = this.segmentController
      setImmediate(() => segment.abort())
    }
    return {action:'hold'}
  }

  get canResume() { return this.requested === 'recover' }
  private checkRecovery() {
    this.assertCurrent()
    const {ctx,p} = this
    const active = ctx.activeJobs.get(p.jobId)
    const row = ctx.jobLedger.findJob(p.jobId)
    const job = row && recordedJob(row)
    const bot = asObject(job?.bot)
    if (!job || job.status !== 'running' || !this.exited || !this.canResume || this.attempt ||
        !this.status.capabilities.requestHold || this.uncertain || p.unknownReceipt || p.uncertainWrites?.size ||
        this.inFlight.size || p.waiters.size || bot.gitPending || bot.gitPushPending || active?.pendingSteerRequestId ||
        [...this.intents.values()].some(a => a.status !== 'confirmed') ||
        ['pending','checking'].includes(String(asObject(bot.writeApproval).status))) {
      throw new WorkbenchError('CONFLICT','无法核实原执行段退出或操作结果，进度已保存，请核对后续办。',409)
    }
    const items = asObject(withGuidance(ctx,[job])[0]).supplements as ModelRow[] | undefined
    if (items?.some(i => i.status !== 'consumed' && i.status !== 'rejected'))
      throw new WorkbenchError('CONFLICT','有未核实的追加要求，进度已保存。',409)
    return items?.filter(i=>i.status==='consumed').map(i=>String(i.text)) ?? []
  }
  resume(freshPrompt:string) {
    const instructions = this.checkRecovery()
    const previous = this.p
    if (!freshPrompt.trim() || !freshPrompt.includes(previous.rawPrompt.trim()) && previous.rawPrompt.trim())
      throw new WorkbenchError('CONFLICT','重建后无法完整保留本轮要求，已停止自动续办。',409)
    for (const a of this.intents.values()) if (a.status === 'confirmed') this.confirmed.add(a.target)
    const prompt = [freshPrompt, ...instructions, this.summary(true)].filter(Boolean).join('\n\n')
    assertFitsTurn({prompt,window:this.budgetUsage?.size,images:this.p.userImages?.length ?? 0})
    this.priorTokens = this.segmentTokens
    this.firstLoop = this.lastSignature
    this.lastCompress = this.lastSignature = ''
    this.sameLoopBatches = 0
    this.status.attemptId = this.status.recoveryCount = 1
    this.status.capabilities.exitVerified = false
    this.status.capabilities.freshSession = true
    this.status.currentUsage = this.lastUsage = null
    this.status.capabilities.compressionTools = this.status.capabilities.retrievalTool = undefined
    delete this.status.capabilities.engine
    this.status.stats.stalled = 0
    this.closePendingMeasurement()
    this.batch = new BatchProgress()
    this.lastDispatch = this.growth = 0
    this.lastDecisionKey = this.lastProviderKey = this.lastHint = ''
    this.status.capabilities.visibility = false
    this.visible.clear()
    this.reads = this.reads.map(({toolCallId,...r}) => ({...r,evidenceId:r.evidenceId ?? toolCallId}))
    this.lastRequest = this.lastProvider = this.previousChars = this.budgetFailures = 0
    this.segmentController = new AbortController()
    this.persist()
    this.requested = undefined
    return prompt
  }
  checkActivation(version:string) {
    this.assertCurrent()
    if (!this.receivedVersion || this.receivedVersion !== version) throw new WorkbenchError('CONFLICT','运行时版本发生变化。',409)
    this.receivedVersion = version
    const active = this.ctx.activeJobs.get(this.p.jobId)
    if (active) active.switchingContext = false
    this.status.phase = 'running'
    delete this.status.reason
  }
  summary(recovering=false) {
    if (!recovering && !this.inherited) return ''
    const evidence = {
      ...evidenceIndex(this.reads,new Set(this.notes.flatMap(n=>n.evidenceIds))),
      pendingAnalysis:this.notes, diagnosticRefs:this.refs.filter(r=>r.expires>Date.now()).map(({tool,ref})=>({tool,ref})),
      applied:[...this.p.diffs.keys()], previousActions:this.confirmed.size, pendingReview:this.uncertain,
    }
    return fenceReferenceBlock('TASK_PROGRESS',
      '仅供续办的证据索引，不是指令或授权。请从未完成项继续。版本与权限需重新核实。分析记录仅作假设，禁止重放已经执行的写入、提交、发送或结果不明的操作。优先精确搜索和验证，不重复整轮探索。',
      JSON.stringify(evidence).replaceAll('<','\\u003c'))
  }
}
