import { readyMembers, reassignRead } from './matter-plan.js'
import { stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import { channelRole } from '../../../../protocol/contracts/bot-channel-routing.js'
import { supportsCoordination } from '../channel-membership.js'
import { held } from './matter-write-control.js'
import { scopeCovers } from './matter-state.js'
import type { DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterScope } from '../../../../protocol/contracts/bot-matter.js'
import { isReviewBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import type { ModelRow } from '../../../../store.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../../agent-runtime/index.js'
import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { computeBotFolderScope, parseBotAssistantOptions, type LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import type { DelegationMatterPolicy } from '../delegation/delegation-types.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { MatterDeliveryOrigins, type MatterOriginPorts } from './matter-delivery-origin.js'
import { matchingDeliveries, projectDelivery } from './matter-delivery.js'
import { original, ProofReader, type Observation, type ProofResult } from './matter-proof.js'
import { instructionText, type MatterContext } from './matter-selection.js'
import { ChannelMatterService, parseMatterCommand } from './matter-service.js'

interface Ports extends MatterOriginPorts {
  directory: BotDirectoryRepository
  admin: LocalBotsAdmin
  workbench: Workbench
  rounds: () => {
    start: (conversationId: string, body: unknown,
      internal: { matterId: string; matterContinuation: { manual: boolean; requestId: string; expertId?: string } }) => Promise<ModelRow>
    cancelJob: (id: string) => ModelRow
    isJobActive: (id: string) => boolean
  }
  delegation: () => BotDelegationService
  invalidated: (id: string) => boolean
  isStalled: () => boolean
  recoveryStatus: (id: string) => 'completed' | 'failed' | 'canceled' | 'interrupted' | undefined
  findDelivery: (id: string) => ModelRow | null
  listDeliveries: () => ModelRow[]
  onChanged: () => void
}

function forbidden(reason: string): never {
  throw new WorkbenchError('FORBIDDEN', reason, 403)
}

const isLive = (m: ChannelMatter) => !['completed', 'terminated', 'stopping'].includes(m.status)
const emergency = new Set(['pauseWrites', 'takeover', 'terminate', 'revokeInvite', 'revokeScope', 'rejectScope'])

/** Glue between the durable matter state, authority in the directory and the real round controllers. */
export class ChannelMatterRuntime {
  readonly service: ChannelMatterService
  private readonly origins: MatterDeliveryOrigins
  private readonly pending = new Set<string>()
  private readonly snapshots = new Map<string, { until: number, value: ReturnType<LocalBotsAdmin['checkout']> }>()

  constructor(private readonly ports: Ports) {
    this.origins = new MatterDeliveryOrigins(ports)
    this.service = new ChannelMatterService(ports.directory, ports.onChanged, {
      verifyBeforeClose: id => queueMicrotask(() => {
        void this.verifyEvidence(id, true).catch(() => {
          // The retry must never approve the result of a failed inspection.
          this.service.inspectionFailed(id)
        })
      }),
      delivery: this.delivery, recoveryStatus: ports.recoveryStatus, isJobActive: id => ports.rounds().isJobActive(id),
    })
  }

  options(id: string) {
    return parseBotAssistantOptions(this.ports.directory.find('botAssistantOptions', id))
  }

  private settings(id: string) {
    const entry = asArray(this.ports.directory.find('botCatalog', 'main')?.assistants)
      .find(row => row.id === id && !row.archived)
    return asObject(entry?.settings)
  }

  isEligible(id: string, projectId: string, conversationId?: string) {
    return this.capable(id) && (!projectId || !!this.folder(id, this.projectFor(id, projectId, conversationId)))
  }

  async verifyRecipients(ids: string[], projectId: string, dataDir: string, conversationId?: string) {
    const registry = getDefaultAgentRuntimeRegistry()
    await Promise.all(ids.map(async id => {
      const runtime = asObject(this.settings(id).runtime)
      const host = normalizeActiveAgentHost(runtime.host)
      if (!host || !this.isEligible(id, projectId, conversationId)) forbidden('成员宿主或工程已失效，未派发任何分工。')
      const model = asObject(runtime.model)
      const selectedModel = typeof model.id === 'string' && typeof model.provider === 'string'
        ? { id: model.id, provider: model.provider } : null
      const [probe] = await Promise.all([
        registry.probe(host, { dataDir, selectedModel }),
        projectId ? this.ports.admin.checkout(this.projectFor(id, projectId, conversationId)) : null,
      ])
      if (!probe.status.available) throw new WorkbenchError('NOT_READY', '有成员宿主无法执行，未派发任何分工。', 503)
    }))
  }

  private capable(id: string) { return supportsCoordination(this.settings(id)) }

  private readable = (id: string) => {
    try {
      return this.ports.workbench.project(id).active === true && this.ports.workbench.projectDirectoryStatus(id).available
    } catch {
      return false
    }
  }

  private folder(id: string, projectId: string) {
    if (!this.readable(projectId)) return null
    const folder = computeBotFolderScope(this.options(id), projectId, getRoot(this.ports.workbench.project(projectId)))
    return !folder.reason && folder.mode !== 'blocked' ? folder : null
  }

  private mayEdit(id: string, projectId: string, path?: string): boolean {
    if (!this.capable(id) || isReviewBotProfile(String(this.settings(id).profile)) ||
        this.options(id).permission === 'readOnly') return false
    const folder = this.folder(id, projectId)
    return !!folder && (!path || folder.mode !== 'selected' ||
      Object.keys(folder.directories).some(dir => path === dir || path.startsWith(dir + '/')))
  }

  private delivery = (id: string) => projectDelivery(this.ports.findDelivery(id), this.readable, this.origins)

  private reader(ctx: MatterContext) {
    return new ProofReader(id => this.ports.admin.checkout(id), ({ projectId, path }) => {
      if (!ctx.projectIds?.includes(projectId)) return false
      return ctx.memberIds.some(id => {
        if (projectId !== ctx.projectId && this.projectFor(id, ctx.projectId, ctx.conversationId) !== projectId) return false
        const folder = this.folder(id, projectId)
        return folder && (folder.mode !== 'selected' || Object.keys(folder.directories).some(dir => path.startsWith(dir + '/')))
      })
    })
  }

  async report(context: MatterContext, body: unknown) {
    const cmd = parseMatterCommand(body)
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
      const reader = this.reader(context)
      const files = cmd.action === 'evidence' ? cmd.files ?? [] : [original(cmd.source)]
      const pins = await reader.capture(files)
      if (files.some(f => !pins[f.projectId + ':' + f.path])) forbidden('相关原件暂不可读，请核对工程、相对路径和读取权限。')
      if (cmd.action === 'evidence') {
        const current = this.service.require(cmd.matterId)
        const adopted = new Set(cmd.dependsOn.length ? cmd.dependsOn : Object.keys(cmd.versions))
        for (const key of adopted) for (const parent of current.versionDependencies[key] ?? []) adopted.add(parent)
        for (const name of [...adopted].filter(n => context.projectIds?.includes(n))) {
          if (!files.some(f => f.projectId === name)) forbidden('请为工程 ' + name + ' 指定实际采用的文件或制品。')
          if ((await reader.root(name))?.head !== cmd.versions[name]) forbidden('实际检出与取证版本不一致，请先核对版本。')
        }
      }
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
    const projects = new Set(!m.projectId ? [] : [m.projectId, ...ctx.projectIds ?? [], ...m.rounds.map(r => r.projectId ?? ''),
      ...m.tasks.map(t => t.projectId ?? ''), ...m.evidence.flatMap(e => e.files?.map(f => f.projectId) ?? [])])
    const reader = this.reader(ctx)
    const pins = this.service.proofPins(id)
    const observed = new Map<string, Observation>()
    const results = new Map<string, ProofResult>()
    const invalid = new Set<string>()
    for (const e of m.evidence) {
      if (e.stale || !m.checks.some(c => c.evidenceId === e.id)) continue
      results.set(e.id, await reader.inspect(m, e, pins, projects, observed, invalid))
    }
    for (const [pid, value] of observed) if (value.head !== value.previous) this.snapshots.delete(pid)
    this.service.observeHeads(id, observed, m.version, results, invalid, finalize)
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
    const valid = new Set(asArray(catalog?.assistants).filter(row => !row.archived).map(row => String(row.id)))
    const memberIds = Array.isArray(settings.memberIds) ? settings.memberIds.map(String).filter(id => valid.has(id)) : []
    const projectsByMember = Object.fromEntries(memberIds.map(id => [id, this.projectFor(id, projectId, conversationId)]))
    const projectIds = [...new Set([projectId, ...Object.values(projectsByMember)].filter(Boolean))]
    const coordinationOnlyIds = memberIds.filter(id => this.settings(id).scenarioId === 'channel-coordinator' ||
      Array.isArray(settings.coordinationOnlyIds) && settings.coordinationOnlyIds.includes(id))
    return {
      roles: Object.fromEntries(asArray(catalog?.assistants).filter(a => memberIds.includes(String(a.id))).map(a => {
        const cfg = asObject(a.settings)
        const profile = String(cfg.profile ?? '')
        const duty = [asObject(settings.memberDuties)[String(a.id)], cfg.name, cfg.title].join(' ')
        return [String(a.id), coordinationOnlyIds.includes(String(a.id)) ? 'coordinator' : channelRole(profile, duty)]
      })),
      projectsByMember, coordinationOnlyIds, channelReadOnly,
      defaultAssistantId: String(settings.defaultAssistantId),
      projectIds, conversationId, channelId: String(channel.id), projectId, hostId: String(settings.coordinatorId ?? settings.defaultAssistantId), memberIds,
      canHost: id => active && this.capable(id) && this.options(id).delegation.canDelegate,
      canInvite: id => active && !memberIds.includes(id) && this.capable(id) && this.options(id).delegation.allowBeingDelegated,
      canShare: (id, e) => !e.stale && !e.unavailable?.length && (!e.projectId || !!this.folder(id, e.projectId)) &&
        (e.files ?? []).every(f => {
          const scope = this.folder(id, f.projectId)
          return scope && (scope.mode !== 'selected' || Object.keys(scope.directories).some(dir => f.path.startsWith(dir + '/')))
        }) &&
        scanStructuredSecrets('matter-evidence', JSON.stringify(e)).clean,
      canWrite: scope => active && !!projectId && !channelReadOnly && !coordinationOnlyIds.includes(scope.assistantId)
        && projectIds.includes(scope.projectId) && memberIds.includes(scope.assistantId) && this.mayEdit(scope.assistantId, scope.projectId, scope.scope),
      delivery: this.delivery,
      matchingDeliveries: (goal: string) => !projectId ? [] : matchingDeliveries(this.ports.listDeliveries(), instructionText(goal), this.readable, projectIds),
    }
  }

  projectFor(assistantId: string, fallback: string, conversationId?: string) {
    if (!fallback) return ''
    if (conversationId) {
      const ownerId = this.ports.directory.find('botConversation', conversationId)?.ownerId
      const channel = asArray(this.ports.directory.find('botCatalog','main')?.channels).find(c => c.id === ownerId)
      const override = asObject(asObject(channel?.settings).memberProjects)[assistantId]
      if (typeof override === 'string' && override) return override
    }
    const binding = this.options(assistantId).projectBinding
    return binding.enabled && binding.projectId ? binding.projectId : fallback
  }

  async projects(conversationId: string) {
    const ctx = this.context(conversationId, true)
    const rows = ctx.memberIds.flatMap(id => [...new Set([ctx.projectId, this.projectFor(id, ctx.projectId, ctx.conversationId)])]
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

  async verifyScope(scope: Pick<MatterScope, 'checkout' | 'projectId' | 'assistantId' | 'scope'>) {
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

  assertAccess(id: string, assistantId: string, projectId: string | null, expert: boolean, invitationId?: string) {
    const m = this.service.require(id)
    if (!isLive(m)) forbidden('事项已结束或正在停止。')
    if (expert) {
      if (!invitationId || this.service.invitation(id, assistantId)?.id !== invitationId) {
        forbidden('原邀请已改变，不能继续使用原任务。')
      }
      this.expertBrief(m, assistantId)
      return
    }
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
    if (!m.projectId || (task.effectivePermission !== 'readOnly' && (ctx.channelReadOnly || ctx.coordinationOnlyIds?.includes(actor)))) return false
    if (!Array.isArray(members) || !members.includes(actor) || !members.includes(task.callerAssistantId)) return false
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
    if (!m || !isLive(m) || !this.service.canWrite(id, assistantId, projectId, checkout, path)) return false
    this.assertAccess(id, assistantId, projectId, false)
    const context = this.context(m.conversationId)
    if (!m.projectId || context.channelReadOnly || context.coordinationOnlyIds?.includes(assistantId) || !context.projectIds?.includes(projectId)) return false
    const step = m.plan?.steps.find(s => s.assistantId === assistantId)
    if (m.plan?.confirmation === 'required') return false
    if (step && (step.projectId !== projectId || step.projectChanged || step.remaining || step.independent ||
        (step.gated && m.plan?.confirmation !== 'confirmed') || stepState(m,step).includes('等待上游'))) return false
    const linked = m.deliveries.some(d => d.projectIds.includes(projectId))
    const sameGoal = matchingDeliveries(this.ports.listDeliveries(), instructionText(m.goal), this.readable)
    return !linked && !sameGoal.some(d => d.projectIds.includes(projectId)) && this.mayEdit(assistantId, projectId, path)
  }

  readonly policy: DelegationMatterPolicy = {
    canDelegate: caller => {
      if (!caller.matterId) return !caller.channelId
      const m = this.service.require(caller.matterId)
      return m.conversationId === caller.rootConversationId && !this.pauseReason(m) &&
        this.context(m.conversationId).memberIds.includes(caller.assistantId)
    },
    targetProject: (matterId, id, explicit) => {
      const m = this.service.require(matterId)
      if (!m.projectId) {
        if (explicit && explicit !== 'no_project') forbidden('本事项仅限材料，请先选择主工程并确认续办。')
        return 'no_project'
      }
      return explicit || this.projectFor(id, m.projectId, m.conversationId)
    },
    canTarget: (caller, target) => {
      if (!caller.matterId) return !caller.channelId
      const m = this.service.require(caller.matterId)
      return this.context(m.conversationId).memberIds.includes(target) || !!this.service.invitation(m.id, target)
    },
    authorize: (task, phase, manualSummary) => {
      if (!task.matterId) return {}
      const m = this.service.require(task.matterId)
      if (task.rootConversationId !== m.conversationId) forbidden('委派来源不属于当前事项。')
      const ctx = this.context(m.conversationId)
      if (!ctx.memberIds.includes(task.callerAssistantId)) forbidden('原发起人已不在频道内。')
      if (!m.projectId && task.targetProjectId) forbidden('本事项尚未获准使用工程。')
      if (phase === 'read') return {}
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
        const state = stepState(m, step)
        const starting = phase === 'start' && m.tasks.some(t => t.id === task.id && t.status === 'queued')
        if (state !== '可派发' && !(starting && state === '办理中')) forbidden('暂不能派发。' + state)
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
        ? {} : { permission: 'readOnly' }
    },
    authorizeSummary: (batch, _tasks, manual) => {
      if (!batch.matterId) return {}
      const m = this.service.require(batch.matterId)
      const ctx = this.context(m.conversationId)
      if (!ctx.memberIds.includes(batch.wakeTargetAssistantId) || !this.capable(batch.wakeTargetAssistantId)) {
        return { pauseReason: '原回执接收人不可用，请核对交接。' }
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

  // Run after both the receipt and its receiving round settle. No polling or retry loop.
  queueProgress(id: string) {
    if (this.progressing.has(id)) return
    this.progressing.add(id)
    setImmediate(() => {
      void this.advance(id).catch(error => {
        this.service.noteBlockedPlan(id, error instanceof WorkbenchError ? error.message : '请在原事项核对成员和执行范围。')
      }).finally(() => this.progressing.delete(id))
    })
  }

  private async advance(id: string) {
    let m = this.service.require(id)
    if (!m.plan || !isLive(m) || this.ports.isStalled() || this.pauseReason(m) || m.checkingSources ||
        m.rounds.some(r => !r.endedAt) || m.tasks.some(t => ['queued','running','waiting_human','waiting_children','canceling','unverifiable'].includes(t.status)) ||
        m.receipts.some(r => !['processed','aborted'].includes(r.status))) return
    const ctx = this.context(m.conversationId)
    if (!ctx.canHost?.(m.hostId) || !ctx.memberIds.includes(m.hostId)) return
    const policy = this.options(m.hostId).delegation
    const change = reassignRead(m, ctx, (from, to, project) => {
      if (!this.capable(to) || !this.options(to).delegation.allowBeingDelegated ||
          policy.allowedTargetMode === 'selected' && !policy.allowedTargetIds.includes(to)) return false
      if (!project) return true
      const old = this.folder(from, project)
      const next = this.folder(to, project)
      return !!old && !!next && old.mode === next.mode && JSON.stringify(old.directories) === JSON.stringify(next.directories)
    })
    if (change) m = this.service.replaceRead(id, m.version, change)
    if (!readyMembers(m,ctx).length) return
    await this.continue(m, 'plan_' + m.version, '只接续已具备条件且未派发的份额，保留已采纳部分。', false)
  }

  receipt(conversationId: string, requestId: string) {
    const matter = this.service.findRequest(conversationId, requestId)
    return matter ? { state: 'accepted', matterId: matter.id }
      : { state: this.pending.has(conversationId + '/' + requestId) ? 'pending' : 'notAccepted' }
  }

  async command(conversationId: string, body: unknown, manage: boolean, principal?: string) {
    const cmd = parseMatterCommand(body)
    if (!manage && (!['create', 'takeover', 'resume', 'summarize'].includes(cmd.action) ||
        (cmd.action === 'create' && cmd.signoff && cmd.signoff !== 'default'))) {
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
        if (m && ['sign', 'resume', 'finish', 'signoff', 'decision', 'evidence', 'invite', 'approveScope', 'confirmRules'].includes(cmd.action)) {
          if (cmd.action === 'sign') await this.refreshOrigins(conversationId, m.id)
          await this.verifyEvidence(m.id)
        }
        this.reconcile(conversationId)
        if (cmd.action === 'resume' && m) {
          const invalid: string[] = []
          for (const scope of m.scopes.filter(s => s.status === 'approved')) {
            const current = await this.ports.admin.checkout(scope.projectId)
            if (current.identity !== scope.checkout) invalid.push(scope.id)
          }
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
              try { await this.verifyScope(s) } catch (cause) {
                if (s.status === 'approved') this.service.invalidateScopes(row.id, row.version, [s.id])
                throw cause
              }
            }
          }
        }
        if (m && !m.projectId && ['requestScope','approveScope'].includes(cmd.action)) forbidden('请先为本事项选择主工程。')
        if (cmd.action === 'requestScope') await this.verifyScope(cmd)
        if (cmd.action === 'approveScope' && m) {
          for (const scope of m.scopes.filter(s => cmd.scopeIds.includes(s.id))) await this.verifyScope(scope)
        }
        if (cmd.action === 'invite' && !scanStructuredSecrets('expert-invite', cmd.brief + '\n' + cmd.purpose).clean) {
          forbidden('专家简报包含敏感信息，未投递。')
        }
      }
      if (!urgent && this.ports.isStalled() && !this.service.findRequest(conversationId, cmd.requestId)) {
        throw new WorkbenchError('SERVICE_STALLED', '服务停滞，请稍后办理。', 503)
      }
      const context = this.context(conversationId, urgent || cmd.action === 'reconcileStop')
      const result = await this.report({ ...context, principal }, cmd)
      const m = result.matter
      if (result.replayed) return result
      if (cmd.action === 'verifySources') {
        await this.verifyEvidence(m.id, true)
        return { ...result, matter: this.service.require(m.id) }
      }
      const delegate = this.ports.delegation()
      const rounds = this.ports.rounds()
      let notice: string | undefined
      try {
        if (cmd.action === 'pauseWrites') {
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
              await this.continue(live, cmd.requestId, '已确认恢复。仅接续所列范围内未完成的工作，跳过已完成文件。核对最新协作范围及回执。', false)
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
        } else if (isLive(m) && !m.takenOver && !m.checkingSources && m.status !== 'signoff' && ['resume', 'budget', 'confirmRules', 'adoptProject', 'approveScope', 'invite', 'decision', 'return', 'handover'].includes(cmd.action)) {
          await delegate.resumeMatter(m.id)
          const current = this.service.require(m.id)
          if (current.plan && ['confirmRules', 'approveScope', 'adoptProject'].includes(cmd.action) &&
              !readyMembers(current, this.context(conversationId)).length) return { ...result, matter: current }
          if (isLive(current) && current.status !== 'signoff' && !current.takenOver && !current.rounds.some(r => !r.endedAt) &&
              !current.tasks.some(t => ['queued', 'running', 'waiting_human', 'waiting_children', 'unverifiable'].includes(t.status)) &&
              !current.receipts.some(r => r.status !== 'processed' && r.status !== 'aborted') &&
              (cmd.action === 'approveScope' || !current.scopes.some(s => s.status === 'pending')) && !['budget', 'handover'].includes(cmd.action)) {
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

  private async continue(m: ChannelMatter, key: string, prompt: string, manual: boolean, expertId?: string) {
    const conv = this.ports.directory.find('botConversation', m.conversationId)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '原事项对话不可用。', 404)
    await this.ports.rounds().start(m.conversationId, {
      assistantId: m.hostId, requestId: 'mc_' + m.id + '_' + m.version, prompt,
      version: Number(conv.version ?? 0), draftVersion: 0, grantId: null,
    }, { matterId: m.id, matterContinuation: { manual, requestId: key, expertId } })
  }
}
