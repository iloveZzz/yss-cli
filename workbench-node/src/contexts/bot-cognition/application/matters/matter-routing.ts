import { channelDestination, refersToMatter, replyTarget, type ProfessionalIntent } from '../../../../protocol/contracts/bot-professional-routing.js'
import { verifySuggestion } from '../rounds/channel-selector.js'
import type { z } from 'zod'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { isolationPlan } from '../../../../protocol/contracts/bot-channel-plan.js'
import { BOT_CHANNEL_MATTER_KIND, type ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { asArray, asObject, type sendSchema } from '../local-bot-prompt.js'
import type { RoundInternalOptions, RoundRuntimeContext } from '../rounds/round-types.js'
import { writeRestriction } from '../../../../protocol/contracts/bot-matter-control.js'
import { asksForAnswer, asksForStatus, asksToContinue } from '../../../../protocol/contracts/bot-channel-routing.js'
import type { MatterTurnIntent } from '../../../../protocol/contracts/bot-matter.js'
import { chooseHome } from './matter-home.js'
import { locationTargets } from './matter-automation.js'
import { held } from './matter-write-control.js'
import type { MatterSelection } from './matter-selection.js'

type Request = z.infer<typeof sendSchema>
type RecordWrite = { kind: string; id: string; payload: ModelRow }

export function assertMatterRole(port: import('../../../agent-runtime/index.js').AgentExecutionPort | undefined,
  parsed: Request, matterId: string | undefined, internal?: RoundInternalOptions, coordinating = false) {
  const ability = port?.channelCollaboration
  if (port?.ordinaryOnly && ((parsed.homeId && (!port.supportsWorkspaceFiles || !internal?.workspaceAccess || matterId)) || (!matterId && (internal?.delegation || internal?.delegationWakeup || internal?.matterContinuation)))) {
    throw new WorkbenchError('FORBIDDEN', '该宿主不能在频道事项之外委派或执行 Home 任务。', 403)
  }
  if (matterId && (!ability?.reportMatter || (internal?.delegation && !ability.receiveDelegation) ||
      (internal?.delegationWakeup && !ability.receiveSummary) ||
      (!internal?.delegation && !internal?.delegationWakeup && (coordinating || parsed.recipientIds?.length !== 1) && !ability.coordinate))) {
    throw new WorkbenchError('FORBIDDEN', '当前运行时不能承担本次事项职责。', 403)
  }
}

export function requiredRecipients(m: ChannelMatter, assistantId: string, explicit: string[], prompt = '') {
  if (m.deferred || explicit.length === 1 || (explicit.length < 2 && (asksForStatus(prompt) || asksForAnswer(prompt))) || m.deliveries.length || m.deliveryAmbiguous) return [assistantId]
  const planned = m.plan?.steps.filter(s => !m.tasks.some(t => t.calleeAssistantId === s.assistantId &&
    !s.priorTasks.includes(t.id) && t.status === 'completed')).map(s => s.assistantId) ?? []
  return [...new Set([m.hostId, assistantId, ...explicit, ...planned])]
}

export function matterRequest(req: Request): string {
  if (!req.approvedOpinions && !req.routeDecision && !req.deliveryTags && !req.audience && !req.matterId && !req.newMatter && !req.replyMatterId && !req.recipientIds?.length && !req.draftMatterId && !req.expectedHostId && !req.confirmedMatterVersion) return ''
  return sha256(JSON.stringify([...(req.approvedOpinions ? [req.approvedOpinions] : []), ...(req.deliveryTags || req.routeDecision ? [req.routeDecision, req.deliveryTags] : []), req.matterId, req.replyMatterId, req.newMatter === true, [...new Set(req.recipientIds)],
    req.draftMatterId, ...(req.audience ? [req.audience] : []), ...(req.channelProject ? [req.channelProject] : []), req.expectedHostId, req.expectedDefaultId, req.draftVersion, ...(req.confirmedMatterVersion ? [req.confirmedMatterVersion] : [])]))
}

export function draftFor(conv: ModelRow, matterId?: string) {
  return asObject(matterId ? asObject(conv.matterDrafts)[matterId] : conv.draft)
}

function conflict(message: string): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
}

/** A preview has no side effects. After the runtime probe, re-read selection and permissions without yielding
 * and stage the versioned matter alongside the job in the same WorkbenchStore commit. */
export async function planMatter(
  ctx: RoundRuntimeContext, conv: ModelRow, channel: ModelRow | undefined, req: Request, draft: ModelRow,
  rounds: ModelRow[], internal?: RoundInternalOptions,
) {
  const convId = String(conv.id)
  const runtime = ctx.matters
  const fingerprint = matterRequest(req)
  const restricted = internal?.restrictMatters || internal?.clientScope === 'mobile' || internal?.externalRequest || internal?.fromQueuedNote
  const background = internal?.delegation || internal?.delegationWakeup || internal?.matterContinuation
  if (conv.delegationIsolated && !internal?.delegation && !internal?.delegationWakeup) {
    throw new WorkbenchError('FORBIDDEN', '隔离执行仅可由原发起人通过对应委派续办。', 403)
  }
  // Mobile can only resume an explicitly selected, versioned matter. A phone cannot
  // create, reassign or expand one via the ordinary composer.
  const mobileTarget = internal?.clientScope==='mobile' && !internal.restrictMatters && !background &&
    channel && req.matterId && req.confirmedMatterVersion && !req.replyMatterId && !req.newMatter &&
    !req.recipientIds?.length && !req.draftMatterId && !req.expectedHostId ? req.matterId : undefined
  if (fingerprint && !mobileTarget && (!channel || restricted)) throw new WorkbenchError('FORBIDDEN', '该入口不能发起频道事项。', 403)
  if (!runtime) {
    if (fingerprint || internal?.matterId) throw new WorkbenchError('NOT_READY', '事项服务不可用。', 503)
    return
  }
  const automatic = !!background && !internal?.delegationWakeup?.manualSummary && !internal?.matterContinuation?.manual
  const home = req.audience?.home
  // Desktop and browser both use local views. Match the channel manager check used by the audience preview.
  if (home && (!internal?.manageAudience || restricted || !channel || background))
    conflict('仅本机管理者可在首次发送时确认跨仓范围。')
  if (channel && !background && !restricted) await runtime.capabilities.prepare()
  const homes = home ? await runtime.homes(convId) : []
  let matter: ChannelMatter | null = null
  let selection: MatterSelection | undefined
  let professional: ProfessionalIntent | undefined
  let directAction = false
  let assignedIds: string[] | undefined
  let expert = false
  let preflightIds: string[] = []
  const read = (records?: RecordWrite[]) => {
    if (!selection) return
    const context = runtime.context(convId)
    if (context.routing?.enabled && !selection.matterId && !selection.newMatter && !selection.replyMatterId &&
        !(refersToMatter(selection.prompt, true) && !selection.recipientIds?.length && runtime.service.hasOpen(convId))) {
      selection.follow = replyTarget(rounds, conv.contextStart, asObject(draft.reference), context.capability)
      selection.images = !!req.images?.length
      professional = channelDestination(selection.prompt, selection.recipientIds ?? [], context.roles ?? {}, false, context.capability,
        { routing: context.routing, hostId: context.hostId, defaultId: context.defaultAssistantId, follow: selection.follow, images: selection.images })
      if (req.routeDecision) {
        if (!professional.pending) conflict('分配条件已改变，请重新核对。')
        verifySuggestion(ctx, convId, req.draftVersion, req.routeDecision, req.assistantId)
        selection.advisedId = req.assistantId
        professional = { mode: 'direct', id: req.assistantId, reason: '辅助判断', readOnly: true }
      }
    } else if (req.routeDecision) conflict('判断不适用于当前话题或事项。')
    const route = runtime.service.select(context, selection, !records, records)
    if (records && directAction !== !!route.directAction) conflict('单人接手范围已变化，请重新核对。')
    directAction = !!route.directAction
    const host = route.matter?.hostId ?? context.hostId
    if (req.approvedOpinions && (!internal?.manageAudience || !route.matter || host !== req.assistantId ||
        req.expectedHostId !== host || req.recipientIds?.length || !context.routing?.enabled))
      conflict('只有在核对主持和目标事项后才能分享独立意见。')
    if (req.assistantId !== route.assistantId || (req.expectedHostId && req.expectedHostId !== host)) {
      if (route.matter && !req.matterId && !req.replyMatterId && route.matter.sourceRequestId !== selection.requestId) {
        throw new WorkbenchError('MATTER_SELECTION_REQUIRED', '续办事项保留原主持，请先核对后发送。', 409, { candidateIds: route.matter.id })
      }
      conflict('主持或接手成员已改变，请核对后重发。')
    }
    if (route.recipientIds.length > 1) {
      const hostPolicy = runtime.options(host).delegation
      for (const target of route.recipientIds) {
        if (target === host) continue
        if (context.unassignedMemberIds?.includes(target)) conflict('所选成员未分配工程，请先指定工程。')
        if (!runtime.isEligible(target, route.matter?.projectId ?? context.projectId, convId) || !runtime.options(target).delegation.allowBeingDelegated ||
          (hostPolicy.allowedTargetMode === 'selected' && !hostPolicy.allowedTargetIds.includes(target))) {
          conflict('所选成员的宿主或委派权限已变化，没有派出任何分工。')
        }
      }
      assignedIds = route.recipientIds.filter(id => id !== host)
    }
    if (route.matter) {
      const m = route.matter
      const required = requiredRecipients(m, req.assistantId, route.recipientIds, req.prompt)
      if (req.audience) {
        if (!internal?.manageAudience || restricted) conflict('仅本机管理者可确认接收范围。')
        if (home) {
          const projects = new Set([m.projectId, ...context.memberIds.map(id => runtime.projectFor(id, m.projectId, convId))])
          if (m.sourceRequestId !== req.requestId || m.home || m.tasks.length || m.rounds.length || m.scopes.length ||
              m.deliveries.length || m.deliveryAmbiguous || home.projectIds.some(id => !projects.has(id)) ||
              m.plan?.steps.some(s => s.projectId && !home.projectIds.includes(s.projectId)))
            conflict('仅可在首次发送时选择匹配分工的频道工程，请重新核对。')
          m.home = chooseHome(homes, home.id, home.mapDigest, home.projectIds, m.projectId)
        }
        m.audience = runtime.confirmAudience(m, req.audience, required)
        const pending = records?.find(r => r.kind === BOT_CHANNEL_MATTER_KIND && r.id === m.id)
        if (pending && home) pending.payload.home = m.home
        if (pending) pending.payload.audience = m.audience
      }
      for (const id of required) runtime.assertRecipient(m, id)
      preflightIds = required.filter(id => id !== req.assistantId)
    } else if (req.audience) conflict('事项归属已变化，请重新发送。')
    return route.matter
  }
  const fixed = mobileTarget ?? internal?.matterId
  const verifyTarget = () => {
    if(!mobileTarget)return
    const live=runtime.service.require(mobileTarget)
    if(live.conversationId!==convId || live.version!==req.confirmedMatterVersion ||
       ['completed','terminated','stopping'].includes(live.status))
      conflict('事项状态或版本已变化，请刷新原事项后重新核对。')
  }
  if (fixed) {
    verifyTarget()
    matter = runtime.service.require(fixed)
    runtime.reconcile(matter.conversationId)
    matter = runtime.service.require(matter.id)
    verifyTarget()
    if (internal?.delegationWakeup?.transfer && (convId !== matter.conversationId || !channel || internal.delegation ||
        !internal.delegationWakeup.manualSummary || internal.delegationWakeup.transfer.recipientId !== req.assistantId ||
        !ctx.getDelegation())) conflict('转交必须由原频道发起，且接收人须与授权一致。')
    const origin = runtime.context(matter.conversationId)
    expert = !!internal?.delegation?.matterInvitationId
    if (expert === origin.memberIds.includes(req.assistantId)) conflict('成员或受邀身份已变化，请重新确认。')
    if (internal?.matterContinuation && (convId !== matter.conversationId || matter.hostId !== req.assistantId)) {
      conflict('事项主持或会话已变化。')
    }
    if (expert && !internal?.delegation) conflict('临时邀请不能发起协调。')
    if (expert) runtime.assertAccess(matter.id, req.assistantId, null, true, internal?.delegation?.matterInvitationId)
    runtime.assertStart(matter.id, automatic)
  } else if (channel && !restricted && !background) {
    if (!req.newMatter && writeRestriction(req.prompt) && internal?.homeOwner === false && runtime.service.hasOpen(convId)) {
      throw new WorkbenchError('FORBIDDEN', '请在本机有权频道中发送停写决定。', 403)
    }
    runtime.reconcile(convId)
    const defaultId = asObject(channel.settings).defaultAssistantId
    const ids = req.recipientIds ?? (asObject(asObject(channel.settings).routing).enabled ? [] : req.assistantId !== defaultId && !req.matterId ? [req.assistantId] : [])
    if (Array.isArray(draft.recipientIds) && JSON.stringify([...new Set(ids)]) !== JSON.stringify(draft.recipientIds)) {
      conflict('草稿中的点名成员已变化，请核对全部收件人。')
    }
    if (req.draftMatterId && runtime.service.require(req.draftMatterId).conversationId !== convId) conflict('来源草稿不属于此对话。')
    const referenceId = asObject(draft.reference).roundId
    const replied = asObject(rounds.find(r => r.id === referenceId)?.bot).matterId
    if (!req.newMatter && req.replyMatterId && replied && req.replyMatterId !== replied) conflict('回复来源已变化，请重新选择。')
    selection = {
      requestId: req.requestId, prompt: req.prompt.trim(), recipientIds: ids, matterId: req.matterId,
      replyMatterId: req.replyMatterId ?? (!req.newMatter && typeof replied === 'string' ? replied : undefined),
      newMatter: req.newMatter, confirmedMatterVersion: req.confirmedMatterVersion, fingerprint,
    }
    matter = read() ?? null
  }
  if (!matter && !selection) return
  const id = matter?.id
  const signature = () => {
    const catalog = ctx.directoryRepo.find('botCatalog', 'main')
    const selected = new Set([req.assistantId, ...(professional?.independent ?? []), ...(assignedIds ?? []), ...(matter ? [matter.hostId] : [])])
    const live = asArray(catalog?.channels).find(c => c.id === conv.ownerId)
    // A direct, ordinary answer does not depend on the default coordinator.
    const channelRevision = !matter && selection?.recipientIds?.length === 1
      ? [live?.archived, asObject(live?.settings).memberIds, asObject(live?.settings).memberProjects, asObject(live?.settings).unassignedMemberIds, asObject(live?.settings).memberProjectDefault, asObject(live?.settings).channelReadOnly] : live?.version
    return JSON.stringify([channelRevision, asArray(catalog?.assistants).filter(a => selected.has(String(a.id)))
      .map(a => [a.id, a.archived, a.version, runtime.options(String(a.id)).revision])])
  }
  const before = signature()
  const intent: MatterTurnIntent = !id ? 'answer'
    : internal?.delegationWakeup ? 'receipt'
    : internal?.matterContinuation?.manual || mobileTarget ? 'manualStep'
    : internal?.matterContinuation?.evidenceVersion !== undefined ? 'collectEvidence'
    : internal?.matterContinuation?.scheduled ? 'scheduledContinue'
    : internal?.delegation || internal?.matterContinuation ? 'continue'
    : matter?.deliveries.length || matter?.deliveryAmbiguous || ((selection?.recipientIds?.length ?? 0) < 2 && asksForStatus(req.prompt)) ? 'status'
    : selection?.recipientIds?.length === 1 && professional?.mode !== 'coordinate' ? 'direct'
    : !selection?.recipientIds?.length && asksForAnswer(req.prompt) ? 'answer'
    : !selection?.recipientIds?.length && asksToContinue(req.prompt) ? 'continue' : 'coordinate'
  const automation = matter && background && !internal?.delegationWakeup?.transfer && !internal?.delegationWakeup?.manualSummary
    ? runtime.automation.resolve(matter, !!internal?.matterContinuation?.scheduled,
      internal?.delegation?.delegationId, internal?.delegationWakeup?.batchId) : undefined
  const locations = matter && automatic && intent === 'continue' && !automation && !internal?.delegation &&
    internal?.matterContinuation && !internal.matterContinuation.expertId && !internal.matterContinuation.repairVersion &&
    internal.matterContinuation.requestId === req.requestId ? locationTargets(matter,req.requestId) : undefined
  return {
    directAction, coordinating: intent === 'coordinate', locationDispatch: !!locations,
    professional: !id ? professional : undefined,
    id, intent, automation, expert, assignedIds, materialsOnly: !!internal?.delegationWakeup?.transfer || !!matter && !matter.projectId,
    readOnly: !!(matter && isolationPlan(matter) && (!automation || !internal?.delegation?.treeRoot)) ||
      intent === 'collectEvidence' || (!!automation && !internal?.delegation?.treeRoot) || intent === 'status' || intent === 'answer' || (matter && held(matter, req.assistantId)) || matter?.readOnly || !!matter?.proposedGoal || matter?.deliveryAmbiguous ||
      (matter?.objective === 'repair' && !matter.scopes.some(s => s.status === 'approved' && s.assistantId === req.assistantId)),
    preflight: matter && (preflightIds.length || matter.home) ? async () => {
      if (matter!.home) await runtime.verifyHome(home ? matter! : matter!.id)
      if (preflightIds.length) await runtime.verifyRecipients(preflightIds, matter!)
    } : undefined,
    manualSummary: !!(internal?.delegationWakeup?.manualSummary || internal?.matterContinuation?.manual),
    fields: {
      ...(fingerprint ? { matterRequest: fingerprint } : {}),
      ...(id ? { matterId: id, matterIntent: intent } : {}),
      ...(req.draftMatterId ? { draftMatterId: req.draftMatterId } : {}),
      ...(selection?.recipientIds?.length ? { recipientIds: [...new Set(selection.recipientIds)] } : {}),
      ...(internal?.matterContinuation ? { matterContinuation: internal.matterContinuation } : {}),
    },
    stage(records: RecordWrite[], live: ModelRow, jobId: string, projectId: string | null, identity?: string, writing = false) {
      verifyTarget()
      if (before !== signature()) conflict('频道、接手成员或权限已变化，请核对后发送。')
      if (selection) {
        if (!internal?.fromGuidance && JSON.stringify(draftFor(live, req.draftMatterId)) !== JSON.stringify(draft)) {
          conflict('草稿已更新，原内容未投递。')
        }
        const originalRoster = professional?.independent
        if (read(records)?.id !== id) conflict('事项归属已变化，请核对后继续。')
        if (JSON.stringify(originalRoster) !== JSON.stringify(professional?.independent))
          conflict('分别答复的名单已变化，请重新核对。')
      }
      if (!id) return []
      if (internal?.matterContinuation?.repairVersion !== undefined && (!writing ||
          runtime.service.require(id).version !== internal.matterContinuation.repairVersion))
        conflict('修复许可或事项已变化，自动修复已停止。')
      if (intent === 'collectEvidence' && (writing || runtime.service.require(id).version !== internal?.matterContinuation?.evidenceVersion))
        conflict('事项已变化，未按旧版本启动自动核验。')
      if (!selection) {
        runtime.assertStart(id, automatic)
        if (!internal?.delegationWakeup?.transfer) runtime.assertAccess(id, req.assistantId, projectId, expert, internal?.delegation?.matterInvitationId, !!internal?.delegationWakeup)
      }
      if (selection && matter) runtime.assertRecipient(matter, req.assistantId, projectId)
      if (writing && (matter?.proposedGoal || matter?.readOnly || !projectId || !identity || !runtime.canWrite(id, req.assistantId, projectId, identity))) {
        conflict('事项授权已变化，未启动写入。')
      }
      if (writing && matter && (matter.isolation || isolationPlan(matter)) && (!automation || !internal?.delegation?.treeRoot))
        conflict('本次授权只覆盖分工中的隔离候选。')
      if (automation) {
        if (writing && !internal?.delegation?.treeRoot) conflict('仅可在原委派隔离工作树写入候选。')
        runtime.automation.stage(id, automation, jobId, records)
      }
      if (locations && JSON.stringify(locationTargets(runtime.service.require(id),req.requestId)) !== JSON.stringify(locations))
        conflict('本次定位对象或已确认分工发生变化。')
      runtime.service.startRound(id, {
        automation, intent, locations, writable: writing, jobId, assistantId: req.assistantId, automatic, projectId,
        delegationId: internal?.delegation?.delegationId, batchId: internal?.delegationWakeup?.batchId,
        requestId: req.requestId,
      }, records)
      return records.filter(r => r.kind === BOT_CHANNEL_MATTER_KIND).map(r => ({
        kind: r.kind, id: r.id, ...(r.payload.version === 1 ? { mustNotExist: true } : { expectedVersion: Number(r.payload.version) - 1 }),
      }))
    },
  }
}
