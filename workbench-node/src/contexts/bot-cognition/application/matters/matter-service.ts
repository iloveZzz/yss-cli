import { channelWork } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { channelActivity } from '../../../../protocol/contracts/bot-channel-activity.js'
import { currentTask, inputSnapshots, permitsStep, pendingRules } from '../../../../protocol/contracts/bot-channel-plan.js'
import { askRule } from './matter-rules.js'
import { reviseProposal } from './matter-materials.js'
import { asksForAnswer, asksForStatus } from '../../../../protocol/contracts/bot-channel-routing.js'
import { fillVacantReviewer, makePlan, planAfterHome, seedReadChecks, type reassignRead } from './matter-plan.js'
import { isDeepStrictEqual } from 'node:util'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import {
  BOT_CHANNEL_MATTER_KIND as kind, channelMatterSchema, matterCommandSchema, isolationApproval, matterProposal,
  type ChannelMatter, type MatterCommand, type MatterDelivery, type MatterInvitation,
} from '../../../../protocol/contracts/bot-matter.js'
import {
  BOT_DELEGATION_BATCH_KIND, BOT_DELEGATION_TASK_KIND, type DelegationBatchRecord, type DelegationTaskRecord,
} from '../../../../protocol/contracts/bot-delegation.js'
import type { ModelRow } from '../../../../store.js'
import { parseSecurityConstraintObject } from '../../../../protocol/wire.js'
import { matterRecordSchema, type BotDirectoryRepository, type MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { applyCommand, changeVersion, clearBlock, updateDeliveries } from './matter-actions.js'
import { markChangedInputs, bindCombination, bindBaseline } from './matter-validation.js'
import { accrue, begin, finishVerification, reconcileLocation, reconcileReviewBlock, recoveryBoundary, recordFiles, syncAttempt, syncReceipt, update, type MatterRoundUpdate, type StartMatterRound } from './matter-activity.js'
import type { Observation, ProofResult } from './matter-proof.js'
import { held, pause, review, targets } from './matter-write-control.js'
import { instructionText, writeRestriction } from '../../../../protocol/contracts/bot-matter-control.js'
import { evolve } from './matter-objective.js'
import { routeSelection, type MatterContext, type MatterRoute, type MatterSelection } from './matter-selection.js'
import {
  assertOpen, assess, budgetStop, checkStart, closed, conflict, denied, expireInvitations, log, newMatter,
  reconcileMembers, running, scopeCovers,
} from './matter-state.js'

export type { MatterContext, MatterRoute, MatterSelection } from './matter-selection.js'
export type { StartMatterRound, MatterRoundUpdate } from './matter-activity.js'
type StagedRecords = Array<{ kind: string, id: string, payload: ModelRow }>

export function parseMatterCommand(input: unknown): MatterCommand {
  const action = input && typeof input === 'object' && 'action' in input ? input.action : undefined
  const variant = matterCommandSchema.options.find(schema => schema.shape.action.safeParse(action).success)
  if (!variant) return matterCommandSchema.parse(input)
  if (action === 'approveScope' && input && typeof input === 'object' && 'isolation' in input && input.isolation !== undefined)
    parseSecurityConstraintObject(isolationApproval.shape,input.isolation,'本次隔离授权')
  if (action === 'proposeSpec' && input && typeof input === 'object' && 'document' in input) {
    const shape = matterProposal.shape
    const doc = parseSecurityConstraintObject(shape, input.document, '待采用材料')
    const raw = input.document as typeof doc
    for (const row of raw.acceptance) parseSecurityConstraintObject(shape.acceptance.element.shape, row, '验收条款')
    for (const row of raw.questions) parseSecurityConstraintObject(shape.questions.element.shape, row, '待定问题')
    const screen = shape.prototype.unwrap().element.shape
    for (const row of raw.prototype ?? []) {
      parseSecurityConstraintObject(screen, row, '交互状态')
      for (const action of row.actions) parseSecurityConstraintObject(screen.actions.element.shape, action, '交互动作')
    }
  }
  return parseSecurityConstraintObject(variant.shape, input, '事项命令') as MatterCommand
}

interface MatterPorts {
  delivery?: (id: string) => MatterDelivery | null
  recoveryStatus?: (jobId: string) => 'completed' | 'failed' | 'canceled' | 'interrupted' | undefined
  isJobActive?: (jobId: string) => boolean
  verificationPending?: (trialDigest: string) => boolean
  recoverIsolation?: (id: string, grantId: string) => void
  verifyBeforeClose?: (id: string) => void
  clock?: () => string
}

function digest(input: unknown) {
  return sha256(JSON.stringify(input, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  }))
}

function view(record: MatterRecord, at: string) {
  accrue(record, at)
  expireInvitations(record, at)
  const card = channelMatterSchema.parse(record)
  const reason = budgetStop(card)
  if (reason && !card.checkingSources && !(card.takenOver && !card.blockers.length) && !closed(card) && card.status !== 'signoff' && !card.blockers.includes(reason)) card.blockers.push(reason)
  return card
}

/** One state writer. No awaits between the concurrency check and the guarded commit. */
export class ChannelMatterService {
  constructor(
    private readonly directory: BotDirectoryRepository,
    private readonly onChanged?: () => void,
    private readonly ports: MatterPorts = {},
  ) {}

  private clock() { return this.ports.clock?.() ?? new Date().toISOString() }

  private all(conversationId?: string): MatterRecord[] {
    return (this.directory.list(kind) as MatterRecord[])
      .filter(item => conversationId === undefined || item.conversationId === conversationId)
  }

  private record(id: string, records?: StagedRecords): MatterRecord {
    const staged = records?.find(item => item.kind === kind && item.id === id)
    if (staged) return matterRecordSchema.parse(staged.payload)
    const record = this.directory.findForWrite(kind, id) as MatterRecord | null
    if (!record) throw new WorkbenchError('NOT_FOUND', '未找到频道事项。', 404)
    return record
  }

  private save(record: MatterRecord, at: string, records?: StagedRecords, creating = false, verified = false) {
    const staged = records?.find(item => item.kind === kind && item.id === record.id)
    const previousVersion = creating ? null : record.version
    if (!creating && !staged) record.version++
    record.updatedAt = at
    if (!closed(record) && record.deliveries.length && this.ports.delivery) {
      updateDeliveries(record, this.ports.delivery)
    }
    markChangedInputs(record)
    reconcileLocation(record,at)
    reconcileReviewBlock(record,at)
    assess(record, at, !records && (verified || !this.ports.verifyBeforeClose))
    if (records) {
      // A message and its first round share one guard/version and one commit with the job.
      const payload = matterRecordSchema.parse(record)
      if (staged) staged.payload = payload
      else records.push({ kind, id: record.id, payload })
    } else {
      this.directory.saveMatter(record, previousVersion)
      this.onChanged?.()
      if (!verified && record.checkingSources) this.ports.verifyBeforeClose?.(record.id)
    }
    return view(record, at)
  }

  subscribe(conversationId: string, id: string, version: number, enabled: boolean) {
    const record = this.record(id)
    if (record.conversationId !== conversationId || !record.specSource) denied('无法访问这份规格。')
    if (!!record.subscribed === enabled) return
    if (record.version !== version) conflict('事项已更新，请重新核对。')
    // A subscription is a reading preference. Do not assess, restart or reset the work.
    record.subscribed = enabled
    record.version++
    this.directory.saveMatter(record, version)
    this.onChanged?.()
  }

  get(matterId: string): ChannelMatter | null {
    const matter = this.directory.find(kind, matterId) as MatterRecord | null
    return matter && view(matter, this.clock())
  }

  require(matterId: string): ChannelMatter {
    return view(this.record(matterId), this.clock())
  }

  list(conversationId?: string): ChannelMatter[] {
    const at = this.clock()
    return this.all(conversationId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(row => view(row, at))
  }

  // Skip full evidence/receipt projection for sidebar-only reads.
  activity(canManage: boolean) {
    return channelActivity(this.all(), canManage)
  }

  hasOpen(conversationId: string) {
    return this.all(conversationId).some(row => !closed(row))
  }

  /** Called only by the local Home preview/commit. Never transfer work or privileges from an old checkout. */
  pendingHomeTransfer(sourceId: string, targetId?: string, targetProjectId?: string) {
    const open = this.all(sourceId).filter(row => !closed(row))
    const m = open[0]
    if (open.length !== 1 || !m || !channelWork(m.goal).home || m.plan || m.home || m.related ||
        !['pending', 'blocked'].includes(m.status) || m.deferred || m.takenOver || m.hostUnavailable ||
        m.writeHolds?.length || m.proposedGoal || m.sourceChange || m.checkingSources || m.deliveryAmbiguous ||
        m.invitations.length || m.scopes.length || m.tasks.length || m.receipts.length || m.evidence.length ||
        m.deliveries.length || m.candidates?.length || m.changedFiles.length || m.repairFiles?.length ||
        Object.keys(m.pins ?? {}).length || Object.keys(m.versions).length || m.verifiedLabels?.length ||
        m.checks.some(c => c.status !== 'pending' || c.evidenceId || c.requiredSources) ||
        m.rounds.some(r => !r.endedAt || r.assistantId !== m.hostId || r.delegationId ||
          r.changedFiles.length || r.pendingPaths?.length || !['completed', 'canceled', 'failed'].includes(r.status))) return null
    const records: StagedRecords = []
    const token = digest(m)
    if (targetId && targetProjectId) {
      if (targetId === sourceId || this.hasOpen(targetId)) return null
      const next = matterRecordSchema.parse(m)
      const at = this.clock()
      next.projectId = targetProjectId
      next.conversationId = targetId
      next.homeRequired = true
      next.audience = { revision: (m.audience?.revision ?? 0) + 1, members: [] }
      log(next, at, 'adoptHome', '用户确认新 Home 工程和话题。沿用目标与原主持，需重新确认本事项的 Home 成员及接收范围。')
      this.save(next, at, records)
    }
    return { digest: token, records }
  }

  private accepted(conversationId: string, requestId: string, fingerprint?: string) {
    for (const record of this.all(conversationId)) {
      const receipt = record.requests.find(item => item.requestId === requestId)
      if (!receipt) continue
      if (fingerprint && receipt.digest !== fingerprint) {
        conflict('此请求标识已用于不同的目标、内容或收件人，请核对后作为新请求发送。')
      }
      return { record, receipt }
    }
    return null
  }

  findRequest(conversationId: string, requestId: string): ChannelMatter | null {
    const prior = this.accepted(conversationId, requestId)
    return prior ? view(prior.record, this.clock()) : null
  }

  private saveGroup(rows: MatterRecord[], at: string, records?: StagedRecords) {
    if (rows.length === 1 || records) {
      for (const row of rows) this.save(row, at, records)
    } else {
      for (const row of rows) {
        row.version++
        row.updatedAt = at
        assess(row, at, false)
      }
      this.directory.saveMatterGroup(rows)
      this.onChanged?.()
      for (const row of rows) if (row.checkingSources) this.ports.verifyBeforeClose?.(row.id)
    }
    return view(rows[0]!, at)
  }

  private pauseWrites(context: MatterContext, prompt: string, requestId: string, targetId: string | undefined,
    fingerprint: string, preview = false, records?: StagedRecords) {
    const at = this.clock()
    const rows = this.list(context.conversationId).filter(m => m.channelId === context.channelId &&
      !closed(m) && m.status !== 'stopping' && m.projectId === context.projectId &&
      (!targetId || m.id === targetId) && targets(m, context, prompt)).map(m => this.record(m.id))
    if (!rows.length) conflict('未找到有权停写的修改，请核对事项、成员和工程。')
    const group = rows.map(m => m.id)
    const previous = rows[0]!.writeHolds?.find(h => h.group.length === rows.length &&
      rows.every(row => h.group.includes(row.id) && row.writeHolds?.some(other =>
        other.id === h.id && other.role === writeRestriction(prompt) && other.group.length === rows.length)))?.id
    for (const row of rows) {
      // Repeating the same stop refreshes one decision for the entire group.
      const existing = row.writeHolds?.find(h => h.id === previous)
      if (existing) existing.id = requestId
      pause(row, context, prompt, requestId, group, at)
      row.requests.push({ requestId, digest: fingerprint, assistantId: context.hostId, recipientIds: [] })
    }
    if (!preview) return this.saveGroup(rows, at, records)
    assess(rows[0]!, at, false)
    return view(rows[0]!, at)
  }

  select(context: MatterContext, input: MatterSelection, preview = false, records?: StagedRecords): MatterRoute {
    const at = this.clock()
    const fingerprint = digest({ type: 'message', channelId: context.channelId, ...input,
      recipientIds: [...new Set(input.recipientIds)] })
    const previous = this.accepted(context.conversationId, input.requestId, fingerprint)
    if (previous) {
      return {
        matter: view(previous.record, at), assistantId: previous.receipt.assistantId!,
        recipientIds: previous.receipt.recipientIds, replayed: true,
      }
    }
    const open = this.list(context.conversationId).filter(item => item.channelId === context.channelId &&
      !closed(item) && item.status !== 'stopping')
    if (!input.newMatter && writeRestriction(input.prompt) && open.length) {
      const matter = this.pauseWrites(context, input.prompt, input.requestId, input.matterId ?? input.replyMatterId,
        fingerprint, preview, records)
      return { matter, assistantId: input.recipientIds?.[0] ?? context.hostId, recipientIds: [], replayed: false }
    }
    const { selectedId, recipientIds, assistantId, create, directAction } = routeSelection(context, input, open)
    const route = { recipientIds, assistantId, replayed: false }
    if (!selectedId && !create) return { ...route, matter: null, directAction }
    const record = selectedId ? this.record(selectedId, records) : newMatter(context, input.requestId, input.prompt, 'message', at)
    assertOpen(record)
    const query = recipientIds.length < 2 && (asksForStatus(input.prompt) || asksForAnswer(input.prompt))
    if (selectedId) {
      if (!query) log(record, at, 'message', '用户续办，接手成员：' + (recipientIds.join('、') || assistantId))
      if (!query && (input.matterId || input.replyMatterId) && !recipientIds.length && reviseProposal(record,input.requestId,input.prompt,at)) {
        log(record,at,'reply','按本次补充修订待采用材料，其他授权保持不变。')
      } else if (!query && record.specSource && /补充(?:说明|要求|规则|材料)|与确认版(?:冲突|矛盾|不一致)/.test(input.prompt))
        askRule(record,at,instructionText(input.prompt))
      else if (!query) evolve(record, input.prompt, at)
      if (!query && !record.plan && record.home && !record.tasks.length) record.plan = planAfterHome(record, context)
    }
    if (!query && (!selectedId || recipientIds.length > 1)) record.recipientIds = recipientIds
    if (recipientIds.length !== 1 && (create || (!record.plan && !record.tasks.length && recipientIds.length > 1))) {
      record.plan = makePlan(record, context, input.prompt, recipientIds)
      if (create) seedReadChecks(record)
    }
    const instruction = instructionText(input.prompt)
    if (!query && !record.preparation && !record.ruleQuestion && selectedId && record.plan && /(?:变更|更改|修改|更新|重新确认).{0,8}(?:规则|方案|需求)|(?:规则|方案|需求).{0,6}(?:变化|变更|调整)/.test(instruction)
        && !/^(?:请问|解释|请解释|是否|有没有)|(?:有无|是否|有没有)(?:变化|变更|调整)|(?:不要|无需|禁止|不用).{0,6}(?:变更|修改|调整|更新)/.test(instruction)) {
      if (!record.goal.endsWith(input.prompt.trim())) {
        const revised = record.goal + '；' + input.prompt.trim()
        if (revised.length > 32_768) throw new WorkbenchError('INVALID_INPUT', '更新后的事项目标过长，请精简规则变更说明。', 400)
        record.originalGoal ??= record.goal
        record.goal = revised
      }
      record.plan.revision++
      record.plan.confirmation = 'required'
      for (const step of record.plan.steps) {
        step.priorTasks = record.tasks.map(t => t.id)
        step.excludedEvidence = record.evidence.filter(e => e.assistantId === step.assistantId).map(e => e.id)
        step.gated = step.role !== 'spec'
        if (!step.gated) {
          step.write = false
          step.readOnly = true
        }
      }
      for (const scope of record.scopes) {
        if (scope.status !== 'pending' && scope.status !== 'approved') continue
        scope.status = 'revoked'
        scope.decidedAt = at
      }
      log(record, at, 'rulesChanged', '规则变化，等待重新确认，旧范围不再用于新工作。')
    }
    reconcileMembers(record, context, at)
    record.requests.push({ requestId: input.requestId, digest: fingerprint, assistantId, recipientIds })
    if (preview) {
      assess(record, at, false)
      return { ...route, matter: view(record, at) }
    }
    return { ...route, matter: this.save(record, at, records, create) }
  }

  command(context: MatterContext, body: unknown): { matter: ChannelMatter, replayed: boolean } {
    const command = parseMatterCommand(body)
    const at = this.clock()
    // The guard is re-read on tool retries. It is not part of the requested business action.
    const fingerprint = digest({ type: 'command', channelId: context.channelId, actorId: context.actorId,
      actorJobId: context.actorJobId, command: { ...command, version: undefined } })
    const previous = this.accepted(context.conversationId, command.requestId, fingerprint)
    if (previous) return { matter: view(previous.record, at), replayed: true }
    if (command.action === 'pauseWrites') {
      return { matter: this.pauseWrites(context, command.prompt, command.requestId, command.targetId, fingerprint), replayed: false }
    }
    let record: MatterRecord
    if (command.action === 'create' || command.action === 'createRelatedMatter') {
      if (context.actorId) denied('助手不能代替用户手动建项。')
      record = newMatter(context, command.requestId, command.goal, 'manual', at)
      if (command.action === 'createRelatedMatter') {
        const parent = this.record(command.matterId)
        if (parent.conversationId !== context.conversationId || parent.channelId !== context.channelId ||
            parent.version !== command.version || !parent.deliveries.some(d => d.id === command.deliveryId))
          conflict('原事项或关联交付已经变化，请重新核对。')
        const normalize = (s: string) => instructionText(s).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, '')
        const goal = normalize(command.goal)
        if (!goal || [parent.goal, ...parent.deliveries.map(d => d.title)].map(normalize).some(s => s && (goal.includes(s) || s.includes(goal))) ||
            record.deliveries.length || record.deliveryAmbiguous) conflict('请只填写正式交付未覆盖的独立目标。')
        record.related = { matterId: parent.id, deliveryId: command.deliveryId }
        log(record, at, command.action, '单独办理未覆盖工作。请重新确认工程、成员与权限。')
      }
      if (command.action === 'create' && command.displayTitle) record.displayTitle = command.displayTitle
      record.plan = makePlan(record, context, command.goal, [])
    } else {
      record = this.record(command.matterId)
      if (record.conversationId !== context.conversationId || record.channelId !== context.channelId) denied('事项不属于当前频道对话。')
      if (record.version !== command.version) {
        throw new WorkbenchError('CONCURRENT_CHANGE', '事项已有更新，请核对最新状态后重试。', 409, { version: String(record.version) })
      }
      if (!record.projectId && command.action !== 'adoptProject') {
        if (['requestScope','approveScope','linkDelivery','replaceSource','proposeSource','confirmSource'].includes(command.action) ||
            (command.action === 'evidence' && command.files?.length)) denied('本事项仅限所提供的材料，请先明确采用主工程。')
        context = { ...context, projectId: '', projectIds: [], projectsByMember: {}, canWrite: () => false,
          matchingDeliveries: () => [], delivery: () => null }
      }
      if (record.projectId && record.projectId !== context.projectId && !['takeover', 'terminate', 'reconcileStop', 'revokeInvite', 'revokeScope', 'rejectScope'].includes(command.action)) {
        conflict('原事项绑定工程已改变，不能沿用旧授权。')
      }
      if (!context.actorId && ['version', 'evidence', 'confirmSource', 'requireSources', 'verifySources'].includes(command.action))
        denied('版本与实测证据仅由事项执行轮自动登记和核验。')
      if (context.actorId) {
        const actor = record.rounds.find(round => round.jobId === context.actorJobId)
        if (!actor || actor.assistantId !== context.actorId || !context.memberIds.includes(context.actorId) ||
            !['running', 'waiting'].includes(actor.status) || actor.projectId !== (context.actorProjectId ?? null)) {
          denied('仅可由本事项仍有权的执行成员回报。')
        }
        if (!['proposeSpec', 'requestScope', 'version', 'evidence', 'confirmSource', 'block', 'checks', 'requireSources'].includes(command.action) ||
            (['checks', 'requireSources'].includes(command.action) && context.actorId !== record.hostId) ||
            (command.action === 'requestScope' && (command.assistantId !== context.actorId || command.projectId !== actor.projectId))) {
          denied('助手不能代表用户作决定或替其他成员申请授权。')
        }
      }
      // A display edit must not re-assess evidence, resume work or change the goal.
      if (command.action === 'renameMatter') {
        if (closed(record) || record.status === 'stopping') conflict('当前事项已关闭或正在停止。')
        record.displayTitle = command.displayTitle
        record.requests.push({ requestId: command.requestId, digest: fingerprint, assistantId: null, recipientIds: [] })
        const previousVersion = record.version++
        record.updatedAt = at
        this.directory.saveMatter(record, previousVersion)
        this.onChanged?.()
        return { matter: view(record, at), replayed: false }
      }
      accrue(record, at)
      const linked = record.deliveries.length
      reconcileMembers(record, context, at)
      const lookup = context.delivery ?? this.ports.delivery
      if (((lookup && updateDeliveries(record, lookup)) || linked !== record.deliveries.length) && command.action === 'sign') {
        conflict('正式交付状态已变化，请重新核对当前验收依据。')
      }
    }
    if (command.action === 'reviewWrites') {
      const hold = record.writeHolds?.find(h => h.id === command.holdId)
      if (!hold) conflict('停写已处理，请刷新事项。')
      const rows = [record, ...hold.group.filter(id => id !== record.id).map(id => this.record(id))]
      for (const row of rows) {
        if (row !== record && (closed(row) || row.status === 'stopping')) {
          if (command.choices.some(c => c.matterId === row.id && c.resume)) conflict('已终止事项不能恢复。')
          continue
        }
        accrue(row, at)
        reconcileMembers(row, context, at)
        review(row, context, command, at)
      }
      record.requests.push({ requestId: command.requestId, digest: fingerprint, assistantId: null, recipientIds: [] })
      return { matter: this.saveGroup(rows.filter(row => !closed(row) && row.status !== 'stopping'), at), replayed: false }
    }
    if (command.action === 'reconcileStop') {
      const round = record.rounds.find(item => item.jobId === command.jobId)
      if ((record.status !== 'stopping' && !record.writeHolds?.some(h => h.jobIds.includes(command.jobId))) || !round || round.delegationId || round.status !== 'unverifiable' ||
          this.ports.isJobActive?.(command.jobId) !== false) {
        conflict('仅可核销已在本机核对退出、且不再活跃的直接轮次。委派任务请从原分工核对。')
      }
      update(record, command.jobId, { status: 'canceled', reason: '用户在本机确认原执行已退出，未验收。' }, at)
      log(record, at, command.action, '用户核销待确认的直接轮次 ' + command.jobId)
    } else {
      applyCommand(record, context, command.action === 'createRelatedMatter'
        ? { action: 'create', requestId: command.requestId, goal: command.goal } : command, at)
    }
    record.requests.push({ requestId: command.requestId, digest: fingerprint, assistantId: null, recipientIds: [] })
    return { matter: this.save(record, at, undefined, command.action === 'create' || command.action === 'createRelatedMatter'), replayed: false }
  }

  reconcile(context: MatterContext) {
    const at = this.clock()
    for (const row of this.all(context.conversationId)) {
      if (closed(row) || row.channelId !== context.channelId) continue
      const record = structuredClone(row)
      reconcileMembers(record, context, at)
      if (fillVacantReviewer(record, context)) log(record, at, 'reviewer', '已补齐独立验收分工。向新成员分享材料前仍需核对接收范围。')
      if (isDeepStrictEqual(record, row)) continue
      accrue(record, at)
      this.save(record, at)
    }
  }

  inspectionFailed(id: string) {
    const record = this.record(id)
    if (!record.checkingSources || closed(record)) return
    for (const e of record.evidence) {
      if (!e.stale && record.checks.some(c => c.evidenceId === e.id)) e.unavailable = ['来源读取失败，请重新核对']
    }
    this.save(record, this.clock(), undefined, false, true)
  }

  invalidateScopes(id: string, version: number, scopeIds: string[]) {
    const record = this.record(id)
    if (record.version !== version || closed(record)) return
    const at = this.clock()
    for (const scope of record.scopes) {
      if (scope.status !== 'approved' || !scopeIds.includes(scope.id)) continue
      scope.status = 'revoked'
      scope.decidedAt = at
      log(record, at, 'revokeScope', scope.projectId + ' 检出已变化，请重新核对修改许可。')
    }
    this.save(record, at)
  }

  proofPins(id: string) { return this.record(id).pins ?? {} }

  observeHeads(matterId: string, observed: Map<string, Observation>, version?: number,
    results?: Map<string, ProofResult>, invalid = new Set<string>(), finalize = false, written = new Map<string, string | null>()) {
    const record = this.record(matterId)
    if (closed(record) || record.status === 'stopping' || (version !== undefined && record.version !== version)) return
    const at = this.clock()
    let changed = false
    for (const task of record.tasks) {
      const head = written.get(task.id + '/' + task.attempt)
      if (head === undefined || !task.validation || task.validation.checkedHead === head) continue
      task.validation.checkedHead = head
      task.reason = head ? '已核对写回文件和验证凭据，未提交' : '写回文件、权限或验证凭据已变化，请复验。'
      log(record, at, 'writebackInspection', task.title + ' · ' + task.reason)
      changed = true
    }
    for (const [id, { previous, head }] of observed) {
      if (!head || record.versions[id] !== previous || previous === head) continue
      if (!record.evidence.some(e => !e.stale && e.dependsOn.includes(id) && e.versions[id] === previous)) continue
      changeVersion(record, id, head)
      log(record, at, 'version', id + ' ' + previous + ' → ' + head + '，请复验受影响项。')
      changed = true
    }
    if (invalid.size) {
      record.verifiedLabels = record.verifiedLabels?.filter(v => !invalid.has('label:' + v.at + ':' + v.name))
      log(record, at, 'source', '原件内容已变化，请重新核实版本和适用范围。')
      changed = true
    }
    for (const check of record.checks) {
      const e = record.evidence.find(item => item.id === check.evidenceId)
      if (!e || e.stale) continue
      const proof = results?.get(e.id)
      const missing = proof?.unavailable ?? [...new Set([...(e.unavailable ?? []).filter(k => !observed.has(k)),
        ...e.dependsOn.filter(id => observed.has(id) && !observed.get(id)?.head)])]
      if (!isDeepStrictEqual(e.unavailable ?? [], missing)) {
        e.unavailable = missing
        changed = true
      }
      // Restoring a verifier cannot re-establish an earlier independent observation.
      const lostWriteback = e.passed && record.plan?.steps.some(step => {
        if (!step.write || !e.dependsOn.includes(step.projectId)) return false
        const task = currentTask(record, step)
        return task?.candidate === 'written' && task.validation?.checkedHead === null &&
          task.changedFiles.some(path => e.files?.some(f => f.projectId === step.projectId && f.path === path))
      })
      if (proof?.changed || lostWriteback) {
        e.stale = true
        if (check.status !== 'returned') {
          check.status = 'stale'
          check.reason = proof?.changed ? proof.changed + ' 内容已变化，原证据失效。' : '写回文件或验证凭据已失效，自动核验未通过。'
        }
        log(record, at, 'file', check.reason ?? '原取证已失效，请复验。')
        changed = true
      }
    }
    if (changed || (finalize && record.checkingSources)) {
      accrue(record, at)
      this.save(record, at, undefined, false, finalize)
    }
  }

  refreshDeliveries(matterId: string, lookup: (id: string) => MatterDelivery | null) {
    const record = this.record(matterId)
    const at = this.clock()
    if (closed(record) || !updateDeliveries(record, lookup)) return view(record, at)
    accrue(record, at)
    log(record, at, 'delivery', '已核对关联交付的当前验收状态。')
    return this.save(record, at)
  }

  canWrite(matterId: string, assistantId: string, projectId: string, checkout: string, relPath?: string): boolean {
    const m = this.get(matterId)
    const step = m?.plan?.steps.find(s => s.assistantId === assistantId && s.projectId === projectId && s.write)
    if (!m || pendingRules(m).some(q => q.affected.includes(projectId)) ||
        (m.isolation && (m.isolation.suspended || m.isolation.revokedAt || Date.parse(m.isolation.expiresAt) <= Date.now() ||
          !step || !permitsStep(m,step))) || m.isolation?.reuseProjectIds?.includes(projectId) ||
        held(m, assistantId) || closed(m) || m.status === 'stopping' || m.readOnly || m.proposedGoal || m.deliveries.length || m.deliveryAmbiguous ||
        m.unavailableMemberIds.includes(assistantId) || m.invitations.some(i => i.assistantId === assistantId && i.status === 'active')) return false
    const grants = m.scopes.filter(s => !s.withdrawnAt && s.assistantId === assistantId && s.projectId === projectId &&
      s.checkout === checkout && (s.status !== 'approved' || !m.isolation || m.isolation.scopeIds.includes(s.id)))
    if (relPath === undefined) return grants.some(s => s.status === 'approved' && !s.completedPaths?.includes(s.scope))
    const grant = grants.findLast(s => s.status !== 'pending' && scopeCovers(s.scope, relPath))
    return grant?.status === 'approved' && !grant.completedPaths?.includes(relPath)
  }

  invitation(matterId: string, assistantId: string): MatterInvitation | null {
    const m = this.get(matterId)
    if (!m || closed(m) || m.status === 'stopping') return null
    return m.invitations.find(i => i.status === 'active' && i.assistantId === assistantId) ?? null
  }

  assertCanStart(matterId: string, automatic: boolean) {
    checkStart(this.require(matterId), automatic)
  }

  startRound(matterId: string, input: StartMatterRound, records?: StagedRecords) {
    const record = this.record(matterId, records)
    const at = this.clock()
    accrue(record, at)
    if (!begin(record, input, at)) return view(record, at)
    return this.save(record, at, records)
  }

  updateRound(matterId: string, jobId: string, patch: MatterRoundUpdate) {
    const record = this.record(matterId)
    const at = this.clock()
    accrue(record, at)
    if (!update(record, jobId, patch, at)) return view(record, at)
    return this.save(record, at)
  }

  recordCandidateRead(id: string, jobId: string, taskId: string, attempt: number, version: number) {
    const row = this.record(id)
    const grant = row.isolation
    const step = row.plan?.steps.find(s => s.independent && s.assistantId === grant?.reviewerId)
    const task = step && currentTask(row,step)
    const round = row.rounds.find(r => r.jobId === jobId && r.delegationId === taskId)
    const at = this.clock()
    if (row.version !== version || !grant?.independent || grant.suspended || grant.revokedAt || row.takenOver ||
        !step || !permitsStep(row,step) || !round || round.endedAt || round.automation?.grantId !== grant.id ||
        !task?.readOnly || task.id !== taskId || task.jobId !== jobId || task.attempt !== attempt ||
        task.status !== 'running' || !task.upstreamSnapshotIds?.length ||
        !isDeepStrictEqual(task.upstreamSnapshotIds,inputSnapshots(row,step).map(s => s.id)) ||
        Date.parse(grant.expiresAt) <= Date.parse(at)) conflict('原独立核对任务、上游输入或授权已变化。')
    if (isDeepStrictEqual(task.reviewedSnapshots,task.upstreamSnapshotIds)) return
    task.reviewedSnapshots = [...task.upstreamSnapshotIds]
    if (row.blockEvent && !row.budget.blockReason && row.tasks.some(t => t.id === taskId &&
        t.attempt === attempt - 1 && t.jobId === row.blockEvent)) clearBlock(row)
    log(row,at,'candidateRead','独立核对 ' + task.id + ' 第 ' + attempt + ' 次，已读取候选 ' + task.reviewedSnapshots.join('、'))
    this.save(row,at)
  }

  /** The verifier holds a durable in-flight marker. A stop cannot finish
   * until the isolated process has exited, even between two Bot rounds. */
  beginVerification(id: string, grantId: string, key: string, trialDigest: string, configDigest?: string) {
    const row = this.record(id)
    const at = this.clock()
    accrue(row,at)
    checkStart(row,true)
    if (!row.isolation || row.isolation.id !== grantId || row.isolation.verifying || row.isolation.suspended ||
        row.isolation.revokedAt || Date.parse(row.isolation.expiresAt) <= Date.parse(at)) conflict('验证许可已失效或仍有核对在途。')
    row.isolation.verifying = { key, startedAt:at, trialDigest, configDigest }
    log(row,at,'verifyStart',key.startsWith('joint/') ? '开始独立组合实测。' : '开始验证隔离候选。')
    return this.save(row,at)
  }

  finishVerification(id: string, grantId: string, key: string, recoveredAt?: string | null) {
    const row = this.record(id)
    const grant = row.isolation
    if (!grant || grant.id !== grantId || grant.verifying?.key !== key) return
    const at = this.clock()
    finishVerification(row,at,!!this.ports.verificationPending?.(grant.verifying.trialDigest),recoveredAt)
    return this.save(row,at)
  }

  suspendIsolation(id: string, grantId: string, reason: string) {
    const row = this.record(id)
    if (closed(row) || row.status === 'stopping' || !row.isolation || row.isolation.id !== grantId ||
        row.isolation.revokedAt || row.isolation.suspended) return
    const at = this.clock()
    row.isolation.suspended = reason
    log(row,at,'isolationPaused',reason)
    this.save(row,at)
  }

  recordBaseline(id: string, version: number, validation: NonNullable<ChannelMatter['tasks'][number]['validation']>) {
    const row = this.record(id)
    const at = this.clock()
    bindBaseline(row,at,version,validation)
    return this.save(row,at)
  }

  recordCombination(id: string, version: number, evidence: ChannelMatter['evidence']) {
    const row = this.record(id)
    const at = this.clock()
    const active = row.isolation?.verifying
    const binding = evidence[0]?.combination
    if (!active || !binding || active.key !== 'joint/' + binding.digest || active.awaitingExit ||
        active.configDigest && active.configDigest !== binding.configDigest ||
        evidence.some(e => e.combination?.credentialId !== binding.credentialId || e.combination.digest !== binding.digest ||
          e.combination.configDigest !== binding.configDigest || e.at !== evidence[0].at ||
          !(Date.parse(e.at) >= Date.parse(active.startedAt) && Date.parse(e.at) <= Date.parse(at))) ||
        this.ports.verificationPending?.(active.trialDigest) ||
        row.budget.usedActiveMs + Date.parse(evidence[0].at) - Date.parse(active.startedAt) >= row.budget.maxActiveMs)
      conflict('实测凭据与原执行不符、退出待核对或活跃时间已用完。')
    if (active.credentialId || row.evidence.some(e => e.combination?.credentialId === binding.credentialId))
      conflict('该凭据已入账，未重复登记。')
    active.credentialId = binding.credentialId
    bindCombination(row,at,version,evidence)
    return this.save(row,at)
  }

  noteValidation(task: DelegationTaskRecord, result: NonNullable<ChannelMatter['tasks'][number]['validation']>) {
    if (!task.matterId) return
    const record = this.record(task.matterId)
    const item = record.tasks.find(t => t.id === task.id && t.attempt === task.attemptCount)
    if (!item || item.candidate === 'written' || closed(record) ||
        record.isolation && (record.status === 'stopping' || record.isolation.revokedAt || item.validation?.snapshot?.stale)) return
    item.validation = result
    const at = this.clock()
    const state = result.verified ? '候选验证通过' : result.failed ? '候选验证未通过' : '未验证'
    log(record, at, 'candidateValidation', task.title + ' · ' + state + ' · ' + result.digest.slice(0, 12))
    this.save(record, at)
  }

  stageWriteback(task: DelegationTaskRecord, paths: string[], records: StagedRecords, validation: ChannelMatter['tasks'][number]['validation']) {
    if (!task.matterId || !paths.length) return
    const record = this.record(task.matterId, records)
    const at = this.clock()
    recordFiles(record, paths, task.targetProjectId, task.calleeAssistantId)
    const item = record.tasks.find(t => t.id === task.id && t.attempt === task.attemptCount)
    if (item) {
      if (item.validation?.digest !== validation?.digest || !item.validation?.verified) item.validation = validation
      item.candidate = 'written'
      item.reason = validation?.verified ? '候选已验证，原工程已写回 · 待复验' : '原工程已写回 · 未验证'
    }
    log(record, at, 'worktreeWriteback', task.title + ' 已核实写回 ' + paths.length + ' 个文件，未提交。')
    this.save(record, at, records)
  }

  noteBlockedPlan(id: string, reason: string) {
    const record = this.record(id)
    if (closed(record) || record.history.at(-1)?.message === reason) return
    const at = this.clock()
    log(record, at, 'planBlocked', reason)
    this.save(record, at)
  }

  replaceRead(id: string, version: number, change: NonNullable<ReturnType<typeof reassignRead>>) {
    const record = this.record(id)
    const step = record.plan?.steps.find(s => s.key === change.key)
    if (!step || record.version !== version || step.pinned || step.assistantId !== change.from) conflict('分工已变化，不能沿用改派。')
    checkStart(record, true)
    step.replaced.push(change.from)
    step.assistantId = change.to
    step.remaining = change.reason
    record.acknowledgedFailures.push('task:' + change.taskId + '/' + change.attempt)
    const at = this.clock()
    log(record, at, 'reassignRead', change.from + ' → ' + change.to + '，只读补办剩余工作。' + change.reason)
    return this.save(record, at)
  }

  syncTask(task: DelegationTaskRecord) {
    if (!task.matterId) return
    const record = this.record(task.matterId)
    const at = this.clock()
    accrue(record, at)
    if (syncAttempt(record, task, at)) this.save(record, at)
  }

  syncBatch(batch: DelegationBatchRecord) {
    if (!batch.matterId) return
    const record = this.record(batch.matterId)
    const at = this.clock()
    accrue(record, at)
    if (syncReceipt(record, batch)) this.save(record, at)
  }

  checkpoint() {
    const at = this.clock()
    // Do not load archived matters and their evidence on every clock tick.
    for (const status of ['running', 'authorization', 'takenOver', 'blocked', 'stopping']) {
      for (const record of this.directory.listByIndex(kind, '$.status', status) as MatterRecord[]) {
        const active = record.isolation?.verifying
        if (active?.awaitingExit && this.ports.verificationPending?.(active.trialDigest) === false) {
          delete record.isolation!.verifying
          record.isolation!.suspended = '原验证已退出，请先核对原件，未自动重放。'
          this.save(record,at)
          continue
        }
        if (!record.rounds.some(round => round.activeSince && round.automatic)) continue
        const last = record.budget.usedActiveMs
        accrue(record, at)
        // Clock samples must not invalidate a human's confirmation dialog.
        if (last !== record.budget.usedActiveMs) this.directory.saveMatter(record, record.version)
      }
    }
  }

  recover() {
    const at = this.clock()
    const open = this.all().filter(record => !closed(record))
    if (!open.length) return
    const byId = new Map(open.map(record => [record.id, record]))
    const dirty = new Set<MatterRecord>()
    // The process may have stopped after persisting a delegation but before updating its card.
    for (const raw of this.directory.list(BOT_DELEGATION_TASK_KIND)) {
      const task = raw as unknown as DelegationTaskRecord
      const record = task.matterId && byId.get(task.matterId)
      if (record && syncAttempt(record, task, at)) dirty.add(record)
    }
    for (const raw of this.directory.list(BOT_DELEGATION_BATCH_KIND)) {
      const batch = raw as unknown as DelegationBatchRecord
      const record = batch.matterId && byId.get(batch.matterId)
      if (record && syncReceipt(record, batch)) dirty.add(record)
    }
    for (const record of open) {
      for (const round of record.rounds) {
        if (!running(round) || round.status === 'unverifiable') continue
        // Never accrue across a restart. Preserve the last persisted sample.
        const task = record.tasks.find(item => item.jobId === round.jobId && item.id === round.delegationId)
        const observed = this.ports.recoveryStatus?.(round.jobId) ?? 'interrupted'
        const status = (record.status === 'stopping' || round.writable || round.pendingPaths?.length ||
          record.writeHolds?.some(h => h.jobIds.includes(round.jobId))) && observed === 'interrupted'
          ? task?.status === 'completed' || task?.status === 'canceled' || task?.status === 'failed' ? task.status : 'unverifiable'
          : observed
        const reason = status === 'unverifiable' ? '服务中断，原执行是否退出未证实。' : '工作台重启，请核对原执行结果。'
        if (update(record, round.jobId, { status, reason }, at)) dirty.add(record)
      }
      if (reconcileLocation(record,at) || reconcileReviewBlock(record,at)) dirty.add(record)
      let resume = false
      const grant = record.isolation
      if (grant && (!grant.suspended || grant.verifying)) {
        const pending = !!grant.verifying && this.ports.verificationPending?.(grant.verifying.trialDigest) !== false
        resume = recoveryBoundary(record,at,pending,!!this.ports.recoverIsolation)
        dirty.add(record)
      }
      if (dirty.has(record)) this.save(record, at)
      else if (record.checkingSources) this.ports.verifyBeforeClose?.(record.id)
      if (resume && grant) this.ports.recoverIsolation?.(record.id,grant.id)
    }
  }
}
