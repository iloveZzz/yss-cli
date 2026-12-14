import type { z } from 'zod'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { BOT_CHANNEL_MATTER_KIND, type ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { ModelRow } from '../../../../store.js'
import { asArray, asObject, type sendSchema } from '../local-bot-prompt.js'
import type { RoundInternalOptions, RoundRuntimeContext } from '../rounds/round-types.js'
import { writeRestriction } from '../../../../protocol/contracts/bot-matter-control.js'
import { held } from './matter-write-control.js'
import type { MatterSelection } from './matter-selection.js'

type Request = z.infer<typeof sendSchema>
type RecordWrite = { kind: string; id: string; payload: ModelRow }

export function matterRequest(req: Request): string {
  if (!req.matterId && !req.newMatter && !req.replyMatterId && !req.recipientIds?.length && !req.draftMatterId && !req.expectedHostId && !req.confirmedMatterVersion) return ''
  return sha256(JSON.stringify([req.matterId, req.replyMatterId, req.newMatter === true, [...new Set(req.recipientIds)],
    req.draftMatterId, ...(req.channelProject ? [req.channelProject] : []), req.expectedHostId, req.expectedDefaultId, req.draftVersion, ...(req.confirmedMatterVersion ? [req.confirmedMatterVersion] : [])]))
}

export function draftFor(conv: ModelRow, matterId?: string) {
  return asObject(matterId ? asObject(conv.matterDrafts)[matterId] : conv.draft)
}

function conflict(message: string): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', message, 409)
}

/** A preview has no side effects. After the runtime probe, re-read selection and permissions without yielding
 * and stage the versioned matter alongside the job in the same WorkbenchStore commit. */
export function planMatter(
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
  let matter: ChannelMatter | null = null
  let selection: MatterSelection | undefined
  let assignedIds: string[] | undefined
  let expert = false
  const read = (records?: RecordWrite[]) => {
    if (!selection) return
    const context = runtime.context(convId)
    const route = runtime.service.select(context, selection, !records, records)
    const host = route.matter?.hostId ?? context.hostId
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
        if (!runtime.isEligible(target, route.matter?.projectId ?? context.projectId, convId) || !runtime.options(target).delegation.allowBeingDelegated ||
          (hostPolicy.allowedTargetMode === 'selected' && !hostPolicy.allowedTargetIds.includes(target))) {
          conflict('所选成员的宿主或委派权限已变化，没有派出任何分工。')
        }
      }
      assignedIds = route.recipientIds.filter(id => id !== host)
    }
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
    const ids = req.recipientIds ?? (req.assistantId !== defaultId && !req.matterId ? [req.assistantId] : [])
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
    const selected = new Set([req.assistantId, ...(assignedIds ?? []), ...(matter ? [matter.hostId] : [])])
    const live = asArray(catalog?.channels).find(c => c.id === conv.ownerId)
    // A direct, ordinary answer does not depend on the default coordinator.
    const channelRevision = !matter && selection?.recipientIds?.length === 1
      ? [live?.archived, asObject(live?.settings).memberIds, asObject(live?.settings).memberProjects, asObject(live?.settings).channelReadOnly] : live?.version
    return JSON.stringify([channelRevision, asArray(catalog?.assistants).filter(a => selected.has(String(a.id)))
      .map(a => [a.id, a.archived, a.version, runtime.options(String(a.id)).revision])])
  }
  const before = signature()
  return {
    id, expert, assignedIds, materialsOnly: !!matter && !matter.projectId, readOnly: (matter && held(matter, req.assistantId)) || matter?.readOnly || !!matter?.proposedGoal || matter?.deliveryAmbiguous ||
      (matter?.objective === 'repair' && !matter.scopes.some(s => s.status === 'approved' && s.assistantId === req.assistantId)),
    preflight: assignedIds?.length && matter
      ? () => runtime.verifyRecipients(assignedIds!, matter!.projectId, ctx.store.directory, convId) : undefined,
    manualSummary: !!(internal?.delegationWakeup?.manualSummary || internal?.matterContinuation?.manual),
    fields: {
      ...(fingerprint ? { matterRequest: fingerprint } : {}),
      ...(id ? { matterId: id } : {}),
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
        if (read(records)?.id !== id) conflict('事项归属已变化，请核对后继续。')
      }
      if (!id) return []
      if (!selection) {
        runtime.assertStart(id, automatic)
        runtime.assertAccess(id, req.assistantId, projectId, expert, internal?.delegation?.matterInvitationId)
      }
      if (writing && (matter?.proposedGoal || matter?.readOnly || !projectId || !identity || !runtime.canWrite(id, req.assistantId, projectId, identity))) {
        conflict('事项授权已变化，未启动写入。')
      }
      runtime.service.startRound(id, {
        writable: writing, jobId, assistantId: req.assistantId, automatic, projectId,
        delegationId: internal?.delegation?.delegationId, batchId: internal?.delegationWakeup?.batchId,
        requestId: req.requestId,
      }, records)
      return records.filter(r => r.kind === BOT_CHANNEL_MATTER_KIND).map(r => ({
        kind: r.kind, id: r.id, ...(r.payload.version === 1 ? { mustNotExist: true } : { expectedVersion: Number(r.payload.version) - 1 }),
      }))
    },
  }
}
