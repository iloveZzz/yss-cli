import { confirmedMatterSpec, specRevision } from './matter-spec.js'
import type { MatterRuntimePorts } from './matter-runtime-ports.js'
import { MatterInputs } from './matter-inputs.js'
import { MatterAutomation, continuationKey } from './matter-automation.js'
import type { AutomationPermit } from '../../../../protocol/contracts/automation.js'
import { MatterReceiptTransfers } from './matter-receipt-transfer.js'
import { changedScopeIds, checkHome, chooseHome, eligibleHomes, verifyHome } from './matter-home.js'
import { MatterAudience, ReceiptScopeError } from './matter-audience.js'
import { readyMembers, reassignRead, returnedWithoutChanges } from './matter-plan.js'
import { isolationPlan, locating, stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import { MatterIsolation } from './matter-isolation.js'
import { MatterExperience } from './matter-experience.js'
import { supportsCoordination } from '../channel-membership.js'
import { held } from './matter-write-control.js'
import { scopeCovers } from './matter-state.js'
import type { DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterScope } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { MemberCapabilities } from './member-capabilities.js'
import { capabilityIssue, channelWork } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import { type LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { DelegationMatterPolicy } from '../delegation/delegation-types.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { MatterDeliveryOrigins } from './matter-delivery-origin.js'
import { matchingDeliveries, projectDelivery } from './matter-delivery.js'
import { evidenceRequest, original, ProofReader, inspectMatterProof } from './matter-proof.js'
import { instructionText, type MatterContext } from './matter-selection.js'
import { ChannelMatterService, parseMatterCommand } from './matter-service.js'

function forbidden(reason: string): never { throw new WorkbenchError('FORBIDDEN', reason, 403) }

const isLive = (m: ChannelMatter) => !['completed', 'terminated', 'stopping'].includes(m.status)
const emergency = new Set(['pauseWrites', 'takeover', 'terminate', 'revokeInvite', 'revokeScope', 'rejectScope'])

/** Glue between the durable matter state, authority in the directory and the real round controllers. */
export class ChannelMatterRuntime extends MatterAudience {
  readonly service: ChannelMatterService
  readonly inputs = new MatterInputs(this, () => this.ports.delegation())
  readonly automation: MatterAutomation
  readonly isolation: MatterIsolation
  readonly experience: MatterExperience
  inspectAutomation(id: string, checks?: string[], inFlight?: boolean) { return this.automation.inspect(id, checks, inFlight) }
  inspectContinuation(id: string, requestId: string) { return this.automation.status(id, requestId) }
  revokeAutomation(id: string, grantId: string) { return this.automation.revoke(id, grantId) }
  evaluateContinuation(id: string, permit: AutomationPermit) { return this.automation.evaluate(id, permit) }
  readonly transfers = new MatterReceiptTransfers(this, id => this.ports.directory.find('botEvidence', id))
  private readonly origins: MatterDeliveryOrigins
  private readonly pending = new Set<string>()
  private readonly snapshots = new Map<string, { until: number, value: ReturnType<LocalBotsAdmin['checkout']> }>()
  readonly capabilities: MemberCapabilities
  constructor(protected readonly ports: MatterRuntimePorts) {
    super()
    this.capabilities = new MemberCapabilities(ports)
    this.automation = new MatterAutomation(this, ports)
    this.isolation = new MatterIsolation(this, ports)
    this.experience = new MatterExperience(this, ports)
    this.origins = new MatterDeliveryOrigins(ports)
    this.service = new ChannelMatterService(ports.directory, ports.onChanged, {
      recoverIsolation: (id,grantId) => this.isolation.recover(id,grantId),
      verifyBeforeClose: id => queueMicrotask(() => {
        void this.verifyEvidence(id, true).then(() => {
          // A file may have changed between the final tool call and closure.
          const m = this.service.require(id)
          if (m.status === 'recheck' && m.rounds.at(-1)?.intent !== 'collectEvidence') this.queueProgress(id)
        }).catch(() => {
          // The retry must never approve the result of a failed inspection.
          this.service.inspectionFailed(id)
        })
      }),
      verificationPending: digest => ports.directory.list('botDelegationTrial').some(trial => {
        const root = asObject(trial.binding).root
        return trial.digest === digest && (typeof root !== 'string' || ports.verifiers.hasActiveWorktreeLease(root))
      }),
      delivery: this.delivery, recoveryStatus: ports.recoveryStatus, isJobActive: id => ports.rounds().isJobActive(id),
    })
  }

  specRevision(conversationId: string, id: string, update?: { enabled: boolean; version: number }) {
    return specRevision(conversationId, this.context(conversationId), this.service.require(id), this.ports.isStalled(),
      (version, enabled) => this.service.subscribe(conversationId, id, version, enabled), update)
  }

  homes(conversationId: string) {
    const ctx = this.context(conversationId)
    return eligibleHomes(this.ports, ctx.projectId, ctx.projectIds ?? [])
  }

  verifyHome(id: string | ChannelMatter, projectId?: string | null) {
    return verifyHome(this.ports, typeof id === 'string' ? this.service.require(id) : id, projectId)
  }

  isEligible(id: string, projectId: string, conversationId?: string) {
    if (conversationId && this.unassigned(id, conversationId)) return false
    return supportsCoordination(this.settings(id), 'receiveDelegation') && (!projectId || !!this.folder(id, this.projectFor(id, projectId, conversationId)))
  }

  async verifyRecipients(ids: string[], m: ChannelMatter) {
    const ctx = this.context(m.conversationId)
    await Promise.all(ids.map(id => {
      if (!this.isEligible(id, m.projectId, m.conversationId)) forbidden('成员宿主或工程已失效，未派发任何分工。')
      return this.capabilities.verify(ctx, id, m)
    }))
  }

  capabilitySummary(conversationId: string, allowed?: readonly string[] | Set<string>) {
    return this.capabilities.summary(this.context(conversationId), () => this.homes(conversationId), allowed)
  }

  private capable(id: string) { return supportsCoordination(this.settings(id)) }

  private delivery = (id: string) => projectDelivery(this.ports.findDelivery(id), this.readable, this.origins)

  mayShareFiles(id: string, projectId: string, paths: string[]) {
    const scope = this.folder(id, projectId)
    return !!scope && paths.length > 0 && (scope.mode !== 'selected' ||
      paths.every(path => Object.keys(scope.directories).some(dir => path.startsWith(dir + '/'))))
  }

  private reader(ctx: MatterContext) {
    return new ProofReader(id => this.ports.admin.checkout(id), ({ projectId, path }) =>
      !!ctx.projectIds?.includes(projectId) && ctx.memberIds.some(id => !ctx.unassignedMemberIds?.includes(id) &&
        (projectId === ctx.projectId || this.projectFor(id, ctx.projectId, ctx.conversationId) === projectId) &&
        this.mayShareFiles(id, projectId, [path])))
  }

  async report(context: MatterContext, body: unknown) {
    const cmd = parseMatterCommand(body)
    if ('matterId' in cmd && !this.service.findRequest(context.conversationId, cmd.requestId)) {
      const source = this.service.require(cmd.matterId)
      if (cmd.action === 'selectHome') {
        context = { ...context, selectedHome: chooseHome(await this.homes(context.conversationId),
          cmd.homeId, cmd.mapDigest, cmd.projectIds, source.projectId) }
      } else if ((source.home || source.homeRequired) && !emergency.has(cmd.action)) {
        await this.verifyHome(source.id)
        const allowed = context.canWrite
        context = { ...context, canWrite: s => checkHome(source, s.projectId, true, s.checkout) && !!allowed?.(s) }
        if (cmd.action === 'confirmSource' && !checkHome(source, original(cmd.source).projectId)) forbidden('原件超出事项范围。')
        if (cmd.action === 'evidence' && cmd.files?.some(f => !checkHome(source, f.projectId))) forbidden('证据超出事项范围。')
      }
    }
    if ('matterId' in cmd && cmd.action !== 'adoptProject' && !this.service.require(cmd.matterId).projectId) {
      context = { ...context, projectIds: [], projectsByMember: {}, matchingDeliveries: () => [] }
      if (cmd.action === 'confirmSource' || ['proposeSource','replaceSource','requestScope','approveScope'].includes(cmd.action) ||
      (cmd.action === 'evidence' && cmd.files?.length)) forbidden('本事项仅限所提供的材料。')
    }
    if ((cmd.action === 'proposeSource' || cmd.action === 'replaceSource') &&
        !this.service.findRequest(context.conversationId, cmd.requestId)) {
      const proposal = cmd.action === 'proposeSource' ? cmd : this.service.require(cmd.matterId).sourceChange
      if (proposal) {
        const pins = await this.reader(context).capture([original(proposal.proof), ...proposal.files])
        if (proposal.files.some(f => !pins[f.projectId + ':' + f.path])) forbidden('接手工程的对应文件不可读。')
        context = { ...context, evidencePins: pins }
      }
    }
    if ((cmd.action === 'evidence' || cmd.action === 'confirmSource') && !this.service.findRequest(context.conversationId, cmd.requestId)) {
      if (context.actorId && cmd.action === 'evidence' && cmd.independent && cmd.passed) await this.verifyEvidence(cmd.matterId)
      const reader = this.reader(context)
      const files = cmd.action === 'evidence' ? cmd.files ?? [] : [original(cmd.source)]
      if (cmd.action === 'confirmSource' && original(cmd.source).projectId !== context.actorProjectId)
        forbidden('只能核验本轮实际工程内的原件。')
      if (context.actorId && files.some(f => !this.mayShareFiles(context.actorId!, f.projectId, [f.path])))
        forbidden('成员不能使用无权读取的工程或文件作为依据。')
      const pins = await reader.captureEvidence(this.service.require(cmd.matterId), cmd, context, files)
      context = { ...context, evidencePins: pins }
    }
    return this.service.command({ ...context, projectsByMember: context.projectsByMember ??
      Object.fromEntries(context.memberIds.map(id => [id, this.projectFor(id, context.projectId, context.conversationId)])) }, cmd)
  }

  async verifyEvidence(id: string, finalize = false) {
    const m = this.service.require(id)
    if (!isLive(m)) return
    if (finalize) {
      await this.refreshOrigins(m.conversationId, m.id)
      this.reconcile(m.conversationId)
    }
    const ctx = this.context(m.conversationId, true)
    const { observed, results, invalid, written } = await inspectMatterProof(m, ctx.projectIds ?? [], this.reader(ctx),
      this.service.proofPins(id), () => this.isolation.inspectProof(m),
      (...args) => this.ports.delegation().trees.writtenHead(...args))
    for (const [pid, value] of observed) if (value.head !== value.previous) this.snapshots.delete(pid)
    this.service.observeHeads(id, observed, m.version, results, invalid, finalize, written)
  }

  async refreshOrigins(conversationId: string, signId?: string) {
    const ids = this.service.list(conversationId)
      .filter(m => isLive(m) && (!signId || signId === m.id)).flatMap(m => m.deliveries.map(d => d.id))
    await Promise.all([...new Set(ids)].map(id => this.origins.refresh(this.ports.findDelivery(id), !!signId)))
  }

  context(conversationId: string, allowInactive = false): MatterContext {
    const conv = this.ports.directory.find('botConversation', conversationId)
    const catalog = this.ports.directory.find('botCatalog', 'main')
    const channel = asArray(catalog?.channels).find(item => item.id === conv?.ownerId)
    if (!conv || !channel) throw new WorkbenchError('NOT_FOUND', '未找到频道对话。', 404)
    const projectId = String(asObject(conv.checkout).projectId ?? '')
    const active = !channel.archived && !conv.archived && !this.ports.invalidated(conversationId) && !conv.unavailableProject && (!projectId || this.readable(projectId))
    if (!active && !allowInactive) {
      throw new WorkbenchError('CONFLICT', '频道或绑定工程已失效，请先核对原对话和检出。', 409)
    }
    const settings = asObject(channel.settings)
    const channelReadOnly = !!settings.channelReadOnly || conv.permission === 'readOnly'
    const assignments = this.channelAssignments(channel, catalog, projectId)
    const { memberIds, unassignedMemberIds, coordinationOnlyIds, projectIds } = assignments
    const result: MatterContext = {
      specSource: goal => confirmedMatterSpec(this.ports.workbench, projectId, goal,
        path => active && !!projectId && this.mayShareFiles(result.hostId, projectId, [path])),
      capability: id => this.capabilities.describe(result, id),
      chooseAudience: (m, choice) => this.confirmAudience(m, choice, [m.hostId]),
      ...assignments, channelReadOnly,
      routing: settings.routing as MatterContext['routing'],
      defaultAssistantId: String(settings.defaultAssistantId),
      conversationId, channelId: String(channel.id), projectId, hostId: String(settings.coordinatorId ?? settings.defaultAssistantId),
      canHost: id => active && !unassignedMemberIds.includes(id) && this.capable(id) && this.options(id).delegation.canDelegate,
      canInvite: id => active && !memberIds.includes(id) && this.capable(id) && this.options(id).delegation.allowBeingDelegated,
      canShare: (id, e) => !unassignedMemberIds.includes(id) && !e.stale && !e.unavailable?.length && (!e.projectId || !!this.folder(id, e.projectId)) &&
        (e.files ?? []).every(f => {
          const scope = this.folder(id, f.projectId)
          return scope && (scope.mode !== 'selected' || Object.keys(scope.directories).some(dir => f.path.startsWith(dir + '/')))
        }) &&
        scanStructuredSecrets('matter-evidence', JSON.stringify(e)).clean,
      canWrite: scope => active && !!projectId && !unassignedMemberIds.includes(scope.assistantId) && !channelReadOnly && !coordinationOnlyIds.includes(scope.assistantId)
        && projectIds.includes(scope.projectId) && memberIds.includes(scope.assistantId) && this.mayEdit(scope.assistantId, scope.projectId, scope.scope),
      delivery: this.delivery,
      matchingDeliveries: (goal: string) => !projectId ? [] : matchingDeliveries(this.ports.listDeliveries(), instructionText(goal), this.readable, projectIds),
    }
    return result
  }

  async projects(conversationId: string) {
    const ctx = this.context(conversationId, true)
    const rows = ctx.memberIds.filter(id => !ctx.unassignedMemberIds?.includes(id))
      .flatMap(id => [...new Set([ctx.projectId, ctx.projectsByMember?.[id] ?? ''])]
        .filter(pid => pid && this.folder(id, pid)).map(pid => ({ id, pid })))
    const result = await Promise.all(rows.map(async ({ id, pid }) => {
      // Display snapshots only. Authorization and each write do a new checkout inspection.
      let cached = this.snapshots.get(pid)
      if (!cached || cached.until < Date.now()) {
        cached = { until: Date.now() + 15000, value: this.ports.admin.checkout(pid) }
        this.snapshots.set(pid, cached)
      }
      const checkout = await cached.value.catch(() => null)
      return checkout && { assistantId: id, projectId: pid, projectName: checkout.name, effective: ctx.projectsByMember?.[id] === pid, checkout: checkout.identity,
        canWrite: !ctx.channelReadOnly && !ctx.coordinationOnlyIds?.includes(id) && this.mayEdit(id, pid) }
    }))
    return result.filter(row => row !== null)
  }

  async verifyScope(scope: Pick<MatterScope, 'checkout' | 'projectId' | 'assistantId' | 'scope'>, conversationId: string) {
    if (this.unassigned(scope.assistantId, conversationId)) forbidden('成员未分配工程，无法申请写入。')
    const checkout = await this.ports.admin.checkout(scope.projectId)
    if (checkout.identity !== scope.checkout || !this.mayEdit(scope.assistantId, scope.projectId, scope.scope)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '检出、目录或助手权限已变化，请重新核对写入范围。', 409)
    }
  }

  reconcile(conversationId: string) {
    if (!this.service.hasOpen(conversationId)) return
    this.service.reconcile(this.context(conversationId, true))
    for (const item of this.service.list(conversationId)) {
      if (isLive(item) && item.deliveries.length) this.service.refreshDeliveries(item.id, this.delivery)
    }
  }

  isWorking(conversationId: string, assistantId: string) {
    return this.service.list(conversationId).some(m => m.rounds.some(r => r.assistantId === assistantId &&
      ['running', 'waiting', 'unverifiable'].includes(r.status)))
  }

  assertStart(id: string, automatic: boolean) {
    if (this.ports.isStalled()) throw new WorkbenchError('SERVICE_STALLED', '服务停滞，暂不启动新的事项工作。', 503)
    try {
      this.service.assertCanStart(id, automatic)
    } catch (error) {
      if (automatic && error instanceof WorkbenchError && error.status === 409) {
        throw new WorkbenchError('MATTER_PAUSED', error.message, 409)
      }
      throw error
    }
  }

  private pauseReason(matter: ChannelMatter, manual = false) {
    try {
      this.assertStart(matter.id, !manual)
    } catch (cause) {
      return cause instanceof Error ? cause.message : '当前事项已暂停。'
    }
    return undefined
  }

  expertBrief(m: ChannelMatter, id: string) {
    const invitation = this.service.invitation(m.id, id)
    const ctx = this.context(m.conversationId)
    if (!invitation || !ctx.canInvite?.(id) || !isLive(m)) forbidden('临时邀请已失效，请回到原事项复核。')
    const approved = invitation.evidenceIds.map(key => {
      const evidence = m.evidence.find(e => e.id === key)
      if (!evidence || !ctx.canShare?.(id, evidence)) forbidden('所选证据已失效或不能共享。')
      return evidence
    })
    const text = JSON.stringify({ purpose: invitation.purpose, brief: invitation.brief, evidence: approved })
    if (text.length > 32768 || !scanStructuredSecrets('matter-brief', text).clean) {
      forbidden('共享简报过长或包含敏感信息，请重新选择材料。')
    }
    return text
  }

  assertAccess(id: string, assistantId: string, projectId: string | null, expert: boolean, invitationId?: string, receipt = false) {
    const m = this.service.require(id)
    if (!isLive(m)) forbidden('事项已结束或正在停止。')
    if (expert) {
      if (!invitationId || this.service.invitation(id, assistantId)?.id !== invitationId) {
        forbidden('原邀请已改变，不能继续使用原任务。')
      }
      this.expertBrief(m, assistantId)
      return
    }
    this.assertRecipient(m, assistantId, projectId, undefined, receipt)
    if (projectId && !checkHome(m, projectId)) forbidden('该工程不属于本次选定的 Home 成员。')
    if (!m.projectId && projectId) forbidden('本事项尚未采用工程，不能访问工程资料。')
    if (!this.context(m.conversationId).memberIds.includes(assistantId) || (projectId && !this.folder(assistantId, projectId))) {
      forbidden('频道成员或工程范围已变化，不能继续访问。')
    }
  }

  /** Archiving ends execution, but the owner can still inspect and dispose of a retained result. */
  canReviewTree(task: DelegationTaskRecord, paths: string[], cleanup: boolean) {
    const m = task.matterId && this.service.get(task.matterId)
    const actor = task.calleeAssistantId
    const project = task.targetProjectId
    if (!m || !project || m.conversationId !== task.rootConversationId || m.channelId !== task.parentChannelId && !task.parentDelegationId ||
        this.ports.invalidated(m.conversationId) || !this.folder(actor,project)) return false
    const catalog = this.ports.directory.find('botCatalog', 'main')
    const channel = asArray(catalog?.channels).find(item => item.id === m.channelId && !item.archived)
    const members = asObject(channel?.settings).memberIds
    const ctx = this.context(m.conversationId, true)
    if (!m.projectId || ctx.unassignedMemberIds?.includes(actor) || !checkHome(m,project) || (task.effectivePermission !== 'readOnly' && (ctx.channelReadOnly || ctx.coordinationOnlyIds?.includes(actor)))) return false
    if (!Array.isArray(members) || !members.includes(actor) || !members.includes(task.callerAssistantId)) return false
    if (!cleanup && isLive(m)) {
      try { this.assertRecipient(m, actor, project, task.recipientDigest) } catch { return false }
    }
    if (!cleanup && task.effectivePermission === 'readOnly') return true
    const grants = m.scopes.filter(s => s.assistantId === actor && s.projectId === project &&
      s.checkout === task.attempts.at(-1)?.checkoutIdentity && s.status !== 'pending')
    if (cleanup && (held(m,actor) || m.status === 'stopping' || !this.mayEdit(actor, project))) return false
    return grants.some(s => s.status === 'approved' && !s.withdrawnAt) && paths.every(path => {
      const grant = grants.findLast(s => scopeCovers(s.scope, path))
      return grant?.status === 'approved' && !grant.withdrawnAt
    })
  }

  matchingDelivery(goal: string, projectId: string) {
    return matchingDeliveries(this.ports.listDeliveries(), instructionText(goal), this.readable, [projectId])
      .find(delivery => delivery.projectIds.includes(projectId))?.id
  }

  canWrite(id: string, assistantId: string, projectId: string, checkout: string, path?: string) {
    const m = this.service.get(id)
    if (!m || !isLive(m) || !checkHome(m, projectId, true, checkout) || !this.service.canWrite(id, assistantId, projectId, checkout, path)) return false
    if ((m.isolation || isolationPlan(m)) && !this.isolation.active(m)) return false
    this.assertAccess(id, assistantId, projectId, false)
    const context = this.context(m.conversationId)
    if (!m.projectId || context.channelReadOnly || context.coordinationOnlyIds?.includes(assistantId) || !context.projectIds?.includes(projectId)) return false
    const step = m.plan?.steps.find(s => s.assistantId === assistantId)
    if (m.plan?.confirmation === 'required') return false
    if (step && (step.projectId !== projectId || step.projectChanged || step.remaining || step.readOnly || step.independent ||
        (step.gated && m.plan?.confirmation !== 'confirmed') || stepState(m,step).includes('等待上游'))) return false
    const linked = !!m.deliveries.length || m.deliveryAmbiguous
    const sameGoal = matchingDeliveries(this.ports.listDeliveries(), instructionText(m.goal), this.readable)
    return !linked && !sameGoal.some(d => d.projectIds.some(id => context.projectIds?.includes(id))) && this.mayEdit(assistantId, projectId, path)
  }

  readonly policy: DelegationMatterPolicy = {
    capability: (matterId, id) => {
      const m = this.service.require(matterId)
      return this.capabilities.describe(this.context(m.conversationId), id, m)
    },
    canRetryReturned: task => {
      if (!task.matterId || task.status !== 'completed' || task.changeFilePaths.length || task.worktreeResult) return false
      const m = this.service.get(task.matterId)
      return !!m && isLive(m) && !m.takenOver && returnedWithoutChanges(m, task.id, task.attemptCount)
    },
    preflight: async (matterId, target) => {
      await this.verifyHome(matterId)
      if (this.service.require(matterId).plan?.steps.some(s => s.assistantId === target && s.needs.length)) await this.verifyEvidence(matterId)
      const m = this.service.require(matterId)
      if (this.service.invitation(matterId, target)) return
      this.assertRecipient(m, target)
      this.inputs.material(m,target)
      await this.verifyRecipients([target], m)
    },
    canDelegate: caller => {
      if (!caller.matterId) return !caller.channelId
      const m = this.service.require(caller.matterId)
      const intent = m.rounds.find(row => row.jobId === caller.jobId)?.intent
      const binding = this.automation.forJob(m, caller.jobId)
      if ((m.deferred && !binding) || (!m.home && channelWork(m.goal).home)) return false
      if (binding && intent !== 'scheduledContinue') return false
      if (m.deliveries.length || m.deliveryAmbiguous || (intent && ['status', 'answer', 'direct', 'manualStep', 'receipt', 'collectEvidence'].includes(intent))) return false
      return m.conversationId === caller.rootConversationId && !this.pauseReason(m) &&
        this.context(m.conversationId).memberIds.includes(caller.assistantId)
    },
    targetProject: (matterId, id, explicit) => {
      const m = this.service.require(matterId)
      if (!m.projectId) {
        if (explicit && explicit !== 'no_project') forbidden('本事项仅限材料，请先选择主工程并确认续办。')
        return 'no_project'
      }
      const project = this.projectFor(id, m.projectId, m.conversationId)
      if (!project) forbidden('成员未分配工程，请先为该岗位指定工程。')
      return explicit || project
    },
    canTarget: (caller, target) => {
      if (!caller.matterId) return !caller.channelId
      const m = this.service.require(caller.matterId)
      if (this.service.invitation(m.id, target)) return true
      try { this.assertRecipient(m, target); return true } catch { return false }
    },
    authorize: (task, phase, manualSummary) => {
      if (!task.matterId) return {}
      const m = this.service.require(task.matterId)
      if (task.rootConversationId !== m.conversationId) forbidden('委派来源不属于当前事项。')
      const ctx = this.context(m.conversationId)
      if (!ctx.memberIds.includes(task.callerAssistantId)) forbidden('原发起人已不在频道内。')
      if (!m.projectId && task.targetProjectId) forbidden('本事项尚未获准使用工程。')
      const caller = this.assertRecipient(m, task.callerAssistantId, undefined, task.callerDigest, phase === 'read')
      if (phase === 'read') return {}
      if (task.targetProjectId && !checkHome(m,task.targetProjectId)) forbidden('目标不属于事项工程。')
      if (m.deliveries.length || m.deliveryAmbiguous || ctx.matchingDeliveries?.(m.goal).length) forbidden('请跟踪原正式交付，未覆盖的独立工作请另建关联事项。')
      if (ctx.coordinationOnlyIds?.includes(task.calleeAssistantId)) forbidden('专职协调员不接收专业分工。')
      if (ctx.memberIds.includes(task.calleeAssistantId)) {
        const recipient = this.assertRecipient(m, task.calleeAssistantId, task.targetProjectId, task.recipientDigest)
        const actual = this.capabilities.describe(ctx, task.calleeAssistantId, m, task.targetProjectId)
        const issue = capabilityIssue(m.goal, actual.role, actual, true)
        if (issue) forbidden(issue + '。请核对接手成员的技能、工程和工具。')
        if (phase === 'dispatch') {
          task.recipientDigest = recipient.digest
          task.recipientService = recipient.service
        }
      }
      if (phase === 'dispatch') {
        task.callerDigest = caller.digest
        task.callerIdentityDigest = caller.recipientIdentityDigest
        task.callerScopeDigest = caller.materialScopeDigest
        task.roleRevision = m.roleRevision ?? 0
        task.audienceRevision = m.audience?.revision
      }
      this.inputs.material(m, task.calleeAssistantId, phase === 'start' ? task.id : undefined)
      const grant = this.automation.forJob(m, task.parentJobId)
      if (m.deferred && !grant && phase === 'dispatch') forbidden('等待定时授权或用户明确恢复。')
      if ((m.isolation || isolationPlan(m)) && !grant &&
          (task.effectivePermission !== 'readOnly' || m.plan?.steps.some(s => s.assistantId === task.calleeAssistantId && s.independent)))
        forbidden('本次只允许通过已核对的隔离分工和独立验证执行。')
      if (grant) this.automation.checkDispatch(m, task, grant, phase)
      const pauseReason = this.pauseReason(m, manualSummary)
      if (pauseReason) return { pauseReason }
      const id = task.calleeAssistantId
      const pid = task.targetProjectId
      if (id === task.callerAssistantId) forbidden('兼任者只能直接办理本人专业工作，不能自派。')
      if (m.plan && ctx.memberIds.includes(id)) {
        const step = m.plan.steps.find(s => s.assistantId === id)
        if (!step || (step.projectId || null) !== pid || (m.projectId && ctx.projectsByMember?.[id] !== step.projectId)) {
          forbidden('接手人或实际工程与已核对的计划不符，请先复核分工。')
        }
        if (phase === 'dispatch' && (m.receipts.some(r => !['processed', 'aborted'].includes(r.status)) ||
            m.rounds.some(r => !r.endedAt && r.batchId))) {
          forbidden('请先完成回执汇总。已就绪的计划由工作台接续。')
        }
        const previous = m.tasks.find(t => t.id === task.id && t.attempt === task.attemptCount - 1)
        const retryNotStarted = phase === 'dispatch' && task.attempts.at(-1)?.kind === 'retry' &&
          previous?.status === 'failed' && !previous.jobId && !previous.changedFiles.length
        const retryReturned = phase === 'dispatch' && ['retry', 'follow_up'].includes(task.attempts.at(-1)?.kind ?? '') &&
          returnedWithoutChanges(m, task.id, task.attemptCount - 1)
        const correction = grant && task.attempts.at(-1)?.kind === 'follow_up' &&
          (previous?.validation?.failed || (m.isolation && grant.correction?.id === previous?.id && previous?.validation?.verified)) &&
          previous.candidate === 'candidate' && previous.managed
        const state = retryNotStarted || retryReturned || correction
          ? stepState({ ...m, tasks: m.tasks.filter(t => t.id !== task.id) }, step)
          : stepState(m, step)
        const starting = phase === 'start' && m.tasks.some(t => t.id === task.id && t.status === 'queued')
        if (state !== '可派发' && !(starting && state === '办理中')) forbidden('暂不能派发。' + state)
        const diagnosis = locating(m, step) || (starting && task.effectivePermission === 'readOnly' &&
          (!step.gated || m.plan?.confirmation === 'confirmed') && !m.scopes.some(s => s.status === 'approved' && s.assistantId === id && s.projectId === pid))
        if (step.readOnly || step.independent || diagnosis) return { permission: 'readOnly' }
        if (step.write && (task.effectivePermission === 'readOnly' || !pid || !task.attempts.at(-1)?.checkoutIdentity ||
            !this.canWrite(m.id, id, pid, task.attempts.at(-1)!.checkoutIdentity!))) forbidden('该份开发尚未获得当前检出的有效写入许可。')
        if (step.remaining && task.effectivePermission !== 'readOnly' && phase === 'start') forbidden('改派仅限只读核对。')
      }
      if (task.effectivePermission !== 'readOnly' && held(m, id) && pid && m.scopes.some(s => s.assistantId === id && s.projectId === pid && s.status === 'approved')) {
        return { pauseReason: '该成员已停写，请先核对剩余修改。' }
      }
      if (!ctx.memberIds.includes(id)) {
        if (pid) forbidden('临时专家仅可接收已批准的简报，不能绑定工程。')
        const approvedBrief = this.expertBrief(m, id)
        if (phase === 'start' && approvedBrief !== task.taskBrief) forbidden('邀请资料已改变，请重新核对。')
        return { permission: 'readOnly', approvedBrief, matterInvitationId: this.service.invitation(m.id, id)!.id }
      }
      if (pid && !this.folder(id, pid)) forbidden('目标助手当前无权访问该工程。')
      const attempt = task.attempts.at(-1)
      if (phase === 'dispatch' && m.tasks.some(t => t.id !== task.id && t.calleeAssistantId === id &&
        (t.parentJobId === task.parentJobId || (t.projectId === pid && t.title === task.title)) &&
        ['queued','running','waiting_children','waiting_human','canceling','unverifiable'].includes(t.status))) {
        throw new WorkbenchError('CONFLICT', '已有相同分工在途，请继续原任务。', 409)
      }
      if (m.plan?.steps.some(s => s.assistantId === id && s.remaining)) return { permission: 'readOnly' }
      return pid && attempt?.checkoutIdentity && this.canWrite(m.id, id, pid, attempt.checkoutIdentity)
        ? { requiredVerifierIds: grant?.checks[pid] } : { permission: 'readOnly' }
    },
    authorizeSummary: (batch, tasks, manual) => {
      if (!batch.matterId) return {}
      const m = this.service.require(batch.matterId)
      try {
        if (batch.transfer) {
          const { brief } = this.transfers.preview(m, batch.transfer, batch.transfer)
          return { brief, pauseReason: this.pauseReason(m, true) }
        }
        const pins = new Set([batch.recipientDigest, batch.callerDigest, ...tasks.map(t => t.callerDigest)])
        if ((batch.originalRecipientId && batch.originalRecipientId !== batch.wakeTargetAssistantId) ||
            ![...pins].some(Boolean)) forbidden('原批次缺少接收身份凭据，请人工核对。')
        for (const pin of pins) {
          if (pin || pins.size === 1) this.assertRecipient(m, batch.wakeTargetAssistantId, undefined, pin, true)
        }
      } catch (cause) {
        const reason = cause instanceof ReceiptScopeError ? cause.message : '无法核对原批次的接收授权'
        return { recipientBlocked: true, pauseReason: reason + '。已暂停自动投递，请核对接收范围或转交原回执。' }
      }
      return { pauseReason: this.pauseReason(m, manual) }
    },
    onTask: task => { if (task.matterId) this.service.syncTask(task) },
    onBatch: batch => {
      if (!batch.matterId) return
      this.service.syncBatch(batch)
      if (batch.receiptStatus === 'processed') this.queueProgress(batch.matterId)
    },
  }

  private readonly progressing = new Set<string>()
  private readonly progressAgain = new Set<string>()

  // Run after both the receipt and its receiving round settle. No polling or retry loop.
  queueProgress(id: string) {
    if (this.progressing.has(id)) {
      this.progressAgain.add(id)
      return
    }
    this.progressing.add(id)
    setImmediate(() => {
      void this.advance(id).catch(error => {
        this.service.noteBlockedPlan(id, error instanceof WorkbenchError ? error.message : '请在原事项核对成员和执行范围。')
      }).finally(() => {
        this.progressing.delete(id)
        if (this.progressAgain.delete(id)) this.queueProgress(id)
      })
    })
  }

  private async advance(id: string) {
    if (this.automation.continueAfterReceipt(id)) return
    if (['answer','status','direct'].includes(this.service.require(id).rounds.at(-1)?.intent ?? '')) return
    if (isolationPlan(this.service.require(id))) return
    if (this.service.require(id).tasks.some(t => t.candidate === 'written')) await this.verifyEvidence(id)
    let m = this.service.require(id)
    if (m.deferred || !isLive(m) || this.ports.isStalled() || this.pauseReason(m) || m.checkingSources ||
        m.rounds.some(r => !r.endedAt) || m.tasks.some(t => ['queued','running','waiting_human','waiting_children','canceling','unverifiable'].includes(t.status)) ||
        m.receipts.some(r => !['processed','aborted'].includes(r.status))) return
    const ctx = this.context(m.conversationId)
    if (!ctx.canHost?.(m.hostId) || !ctx.memberIds.includes(m.hostId)) return
    try { this.assertRecipient(m, m.hostId) } catch { return }
    if (!m.plan) return this.collectEvidence(m)
    const policy = this.options(m.hostId).delegation
    const change = reassignRead(m, ctx, (from, to, project) => {
      try { this.assertRecipient(m, to) } catch { return false }
      if (!this.capable(to) || !this.options(to).delegation.allowBeingDelegated ||
          policy.allowedTargetMode === 'selected' && !policy.allowedTargetIds.includes(to)) return false
      if (!project) return true
      const old = this.folder(from, project)
      const next = this.folder(to, project)
      return !!old && !!next && old.mode === next.mode && JSON.stringify(old.directories) === JSON.stringify(next.directories)
    })
    if (change) m = this.service.replaceRead(id, m.version, change)
    const ready = readyMembers(m, ctx)
    if (!ready.length) return this.collectEvidence(m)
    try { for (const actor of ready) this.assertRecipient(m, actor) } catch { return }
    await this.continue(m, 'plan_' + m.version, '只接续已具备条件且未派发的份额，保留已采纳部分。', false)
  }

  private async collectEvidence(m: ChannelMatter) {
    const request = evidenceRequest(m)
    if (!request) {
      const last = m.rounds.at(-1)
      if (last?.status === 'completed' && (last.intent === 'collectEvidence' ||
          m.checks.some(c => c.status === 'failed' && m.evidence.some(e => e.id === c.evidenceId && e.measured && !e.stale))) && !m.checkingSources &&
          !m.takenOver && !m.writeHolds?.length && !m.budget.blockReason && isLive(m))
        this.service.noteBlockedPlan(m.id, m.checks.some(c => c.status === 'failed')
          ? '实测未通过，缺少有效修复范围或复验无进展，已停止自动重试。'
          : '自动核验结束，未能取得完整实测依据。')
      return
    }
    const conv = this.ports.directory.find('botConversation', m.conversationId)
    if (!conv) return
    await this.ports.rounds().start(m.conversationId, {
      ...request, version: Number(conv.version ?? 0), draftVersion: 0, grantId: null,
    }, { matterId: m.id, matterContinuation: { manual: false, requestId: request.requestId, ...(request.requestId.startsWith('repair_')
      ? { repairVersion: m.version } : { evidenceVersion: m.version }) } })
  }

  receipt(conversationId: string, requestId: string) {
    const matter = this.service.findRequest(conversationId, requestId)
    return matter ? { state: 'accepted', matterId: matter.id }
      : { state: this.pending.has(conversationId + '/' + requestId) ? 'pending' : 'notAccepted' }
  }

  async command(conversationId: string, body: unknown, manage: boolean, principal?: string) {
    const cmd = parseMatterCommand(body)
    if (['version', 'evidence', 'confirmSource', 'requireSources', 'verifySources'].includes(cmd.action))
      forbidden('请在事项中推进，助手会自动收集并核验实测证据。')
    if (!manage && (!['create', 'takeover', 'resume', 'summarize'].includes(cmd.action) ||
        (cmd.action === 'create' && (cmd.displayTitle || (cmd.signoff && cmd.signoff !== 'default'))))) {
      forbidden('请回到本机桌面或本机浏览器办理此事项决定。')
    }
    const key = conversationId + '/' + cmd.requestId
    if (this.pending.has(key)) throw new WorkbenchError('CONFLICT', '原操作正在核对，请稍后查询受理结果。', 409)
    const urgent = emergency.has(cmd.action)
    this.pending.add(key)
    try {
      if (!this.service.findRequest(conversationId, cmd.requestId)) {
        if (this.ports.isStalled() && !urgent) throw new WorkbenchError('SERVICE_STALLED', '服务停滞，请稍后办理。', 503)
        const m = 'matterId' in cmd ? this.service.require(cmd.matterId) : null
        if (m && m.conversationId !== conversationId) forbidden('此事项不属于当前对话。')
        if (!manage && m && cmd.action === 'resume' && !m.deferred && !m.takenOver && !m.hostUnavailable) forbidden('请由本机管理者在原回执接续独立核对。')
        if (m && cmd.action === 'observe' && !(await this.isolation.inspectProof(m)).verified)
          throw new WorkbenchError('CONFLICT', '当前受测版本未通过完整验证，请刷新原回执。', 409)
        if (m && ['sign', 'resume', 'finish', 'signoff', 'decision', 'evidence', 'invite', 'approveScope', 'confirmRules'].includes(cmd.action)) {
          if (cmd.action === 'sign') await this.refreshOrigins(conversationId, m.id)
          await this.verifyEvidence(m.id)
        }
        this.reconcile(conversationId)
        if (cmd.action === 'reassignStep' && m) this.assertRecipient(m, cmd.to, undefined, cmd.digest)
        const located = cmd.action === 'decision' ? cmd.continueLocated : undefined
        if (m && (cmd.action === 'resume' || located)) {
          for (const task of m.tasks.filter(t => located?.includes(t.id)))
            this.assertRecipient(m, task.calleeAssistantId, task.projectId)
          const invalid = await changedScopeIds(this.ports.admin, m)
          if (invalid.length) this.service.invalidateScopes(m.id, m.version, invalid)
        }
        if (cmd.action === 'reviewWrites' && m) {
          const group = m.writeHolds?.find(h => h.id === cmd.holdId)?.group ?? []
          for (const choice of cmd.choices.filter(c => c.resume)) {
            if (!group.includes(choice.matterId)) forbidden('请选择本次停写涉及的事项。')
            const row = this.service.require(choice.matterId)
            const hold = row.writeHolds?.find(h => h.id === cmd.holdId)
            if (row.conversationId !== conversationId || !hold || row.version !== choice.version) {
              throw new WorkbenchError('CONCURRENT_CHANGE', '停写范围已变化，请重新核对。', 409)
            }
            for (const s of row.scopes.filter(s => hold.actors.includes(s.assistantId) &&
              (s.status === 'approved' || s.status === 'pending'))) {
              try { await this.verifyScope(s, conversationId) } catch (cause) {
                if (s.status === 'approved') this.service.invalidateScopes(row.id, row.version, [s.id])
                throw cause
              }
            }
          }
        }
        if (m && !m.projectId && ['requestScope','approveScope'].includes(cmd.action)) forbidden('请先为本事项选择主工程。')
        if (cmd.action === 'requestScope') await this.verifyScope(cmd, conversationId)
        if (cmd.action === 'approveScope' && m) {
          for (const scope of m.scopes.filter(s => cmd.scopeIds.includes(s.id))) await this.verifyScope(scope, conversationId)
        }
        if (cmd.action === 'invite' && !scanStructuredSecrets('expert-invite', cmd.brief + '\n' + cmd.purpose).clean) {
          forbidden('专家简报包含敏感信息，未投递。')
        }
      }
      if (!urgent && this.ports.isStalled() && !this.service.findRequest(conversationId, cmd.requestId)) {
        throw new WorkbenchError('SERVICE_STALLED', '服务停滞，请稍后办理。', 503)
      }
      const context = this.context(conversationId, urgent || cmd.action === 'reconcileStop')
      if (cmd.action === 'transferReceipt' && !this.service.findRequest(conversationId, cmd.requestId)) {
        await this.ports.delegation().checkTransfer(cmd.matterId, cmd.batchId)
        context.transfer = this.transfers.approve(this.service.require(cmd.matterId), cmd, principal)
      }
      if (cmd.action === 'approveScope' && !this.service.findRequest(conversationId,cmd.requestId)) {
        const source = this.service.require(cmd.matterId)
        if (cmd.isolation) context.isolation = await this.isolation.approval(source,cmd,principal ?? '本机管理者')
        else if (isolationPlan(source)) forbidden('请在原回执中核对并确认本次隔离执行范围。')
      }
      const result = await this.report({ ...context, principal }, cmd)
      const m = result.matter
      if (cmd.action === 'transferReceipt') {
        const approval = m.receipts.find(r => r.batchId === cmd.batchId)?.transfers?.at(-1)
        if (approval?.requestId !== cmd.requestId) return result
        let notice: string | undefined
        try { notice = await this.ports.delegation().transferReceipt(m.id, approval) }
        catch (error) { notice = error instanceof Error ? error.message : '转交已登记，请核对接收状态。' }
        return { ...result, matter: this.service.require(m.id), notice }
      }
      if (result.replayed || cmd.action === 'renameMatter') return result
      if (cmd.action === 'reassignStep') return { ...result, notice: '接手人已更换，未派工。核对后可恢复主持，写入需重新申请。' }
      if (cmd.action === 'confirmRecipients') {
        // A change to the list is not permission to replay an accepted delivery or a write.
        return { ...result, notice: '接收范围已更新。可在原事项继续办理。' }
      }
      const delegate = this.ports.delegation()
      const rounds = this.ports.rounds()
      let notice: string | undefined
      try {
        if (m.isolation && ['takeover','terminate','revokeScope','pauseWrites'].includes(cmd.action)) {
          await this.isolation.cancel(m.id).catch(() => { notice = '仍在核对隔离执行是否退出。' })
        }
        if (m.isolation && (['approveScope','resume','decision','return','budget'].includes(cmd.action) ||
            (cmd.action === 'observe' && cmd.outcome === 'issue')) &&
            !m.takenOver && !m.writeHolds?.length && !m.checkingSources && isLive(m)) {
          await this.isolation.resume(m)
        } else if (cmd.action === 'revokeScope') {
          await this.inputs.stopInvalidated(m)
        } else if (cmd.action === 'pauseWrites') {
          for (const item of this.service.list(conversationId)) {
            const hold = item.writeHolds?.find(h => h.id === cmd.requestId)
            for (const job of hold?.jobIds ?? []) {
              try {
                if (rounds.isJobActive(job)) rounds.cancelJob(job)
              } catch {
                notice = '已拦住新写入。部分执行端未确认停止，请核对回报。'
              }
            }
          }
        } else if (cmd.action === 'reviewWrites') {
          const notices: string[] = []
          for (const choice of cmd.choices.filter(c => c.resume)) {
            try {
              const row = this.service.require(choice.matterId)
              if (!isLive(row) || row.takenOver || row.writeHolds?.length || row.scopes.some(s => s.status === 'pending')) {
                notices.push('仍有停写、接管或审批限制，未启动修改。')
                continue
              }
              await delegate.resumeMatter(row.id)
              const live = this.service.require(row.id)
              if (!isLive(live) || live.checkingSources || live.status === 'signoff' || live.takenOver ||
                  live.rounds.some(r => !r.endedAt) || live.tasks.some(t => t.status === 'queued') ||
                  live.receipts.some(r => !['processed','aborted'].includes(r.status))) continue
              if (live.isolation) await this.isolation.start(live)
              else await this.continue(live, cmd.requestId, '已确认恢复。仅接续所列范围内未完成的工作，跳过已完成文件。核对最新协作范围及回执。', false)
            } catch (cause) {
              notices.push(cause instanceof Error ? cause.message : '接续失败，请在原卡核对。')
            }
          }
          notice = notices.join('。') || undefined
        } else if (cmd.action === 'terminate') {
          for (const run of m.rounds.filter(r => !r.delegationId && !r.endedAt)) {
            if (rounds.isJobActive(run.jobId)) rounds.cancelJob(run.jobId)
          }
          await delegate.cancelMatter(m.id)
        } else if (isLive(m) && cmd.action === 'summarize') {
          const receipt = m.receipts.find(r => ['pending', 'unknown', 'generated', 'accepted'].includes(r.status))
          if (receipt) {
            const retry = await delegate.recoverSummaries(conversationId, m.id, receipt.batchId, cmd.manual === true)
            if (!retry.resumedIds.length) notice = retry.skipped[0]?.reason ?? '原发起人暂时不能接收，请保留回执稍后核对。'
          } else if (cmd.manual) {
            await this.continue(m, cmd.requestId, '请仅核对本事项的结果和证据，给出结论或待补项，不重复派发。', true)
          }
        } else if (cmd.action === 'resume' && m.writeHolds?.length) {
          notice = '已恢复主持。停写范围和待批申请仍保留，请单独核对。'
        } else if (isLive(m) && !m.deferred && !m.takenOver && !m.checkingSources && m.status !== 'signoff' && ['resume', 'budget', 'confirmRules', 'adoptProject', 'approveScope', 'invite', 'decision', 'return'].includes(cmd.action)) {
          await delegate.resumeMatter(m.id)
          const current = this.service.require(m.id)
          if (current.plan && ['confirmRules', 'approveScope', 'adoptProject'].includes(cmd.action) &&
              !readyMembers(current, this.context(conversationId)).length) return { ...result, matter: current }
          if (isLive(current) && current.status !== 'signoff' && !current.takenOver && !current.rounds.some(r => !r.endedAt) &&
              !current.tasks.some(t => ['queued', 'running', 'waiting_human', 'waiting_children', 'unverifiable'].includes(t.status)) &&
              !current.receipts.some(r => r.status !== 'processed' && r.status !== 'aborted') &&
              (cmd.action === 'approveScope' || !current.scopes.some(s => s.status === 'pending')) && cmd.action !== 'budget') {
            await this.continue(current, cmd.requestId, '根据本事项最新决定，只接续尚未完成且有权的工作。不得重放已完成的写入。', false,
              cmd.action === 'invite' ? cmd.assistantId : undefined)
          }
        }
      } catch (error) {
        // The decision itself is already committed. Never tell a retrying client that it was rejected.
        notice = error instanceof Error ? error.message : '事项决定已保存，后续执行需核对。'
      }
      return { ...result, matter: this.service.require(m.id), ...(notice ? { notice } : {}) }
    } finally {
      this.pending.delete(key)
    }
  }

  async continue(m: ChannelMatter, key: string, prompt: string, manual: boolean, expertId?: string, scheduled = false) {
    if (m.plan && !manual && !expertId) {
      const current = this.service.require(m.id)
      if (current.version !== m.version || current.rounds.some(r => !r.endedAt)) return
      key = continuationKey(current)
      if (current.rounds.some(r => r.requestId === key)) return
    } else key = 'mc_' + m.id + '_' + m.version
    const conv = this.ports.directory.find('botConversation', m.conversationId)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '原事项对话不可用。', 404)
    await this.ports.rounds().start(m.conversationId, {
      assistantId: m.hostId, requestId: key, prompt,
      version: Number(conv.version ?? 0), draftVersion: 0, grantId: null,
    }, { matterId: m.id, matterContinuation: { manual, requestId: key, expertId, scheduled } })
  }
}
