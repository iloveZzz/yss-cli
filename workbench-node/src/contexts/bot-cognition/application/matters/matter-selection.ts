import { namedContinuation } from '../../../../protocol/contracts/bot-matter-target.js'
import { channelDestination, refersToMatter, type RoutingContext } from '../../../../protocol/contracts/bot-professional-routing.js'
import { workListQuestion } from '../../../../protocol/contracts/bot-channel-info.js'
import { asksForStatus, businessDelivery, implementationIntent, needsCoordination, possibleUpgrade, requiresRepair } from '../../../../protocol/contracts/bot-channel-routing.js'
import { stepState } from '../../../../protocol/contracts/bot-channel-plan.js'
import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
export { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterDelivery, MatterEvidence, MatterScope } from '../../../../protocol/contracts/bot-matter.js'

export interface MatterContext {
  conversationId: string
  channelId: string
  projectId: string
  specSource?: (goal: string) => ChannelMatter['specSource']
  hostId: string
  defaultAssistantId?: string
  channelReadOnly?: boolean
  coordinationOnlyIds?: string[]
  unassignedMemberIds?: string[]
  memberIds: string[]
  canHost?: (assistantId: string) => boolean
  canInvite?: (assistantId: string) => boolean
  canShare?: (assistantId: string, evidence: MatterEvidence) => boolean
  canWrite?: (scope: MatterScope) => boolean
  matchingDeliveries?: (goal: string) => MatterDelivery[]
  delivery?: (id: string) => MatterDelivery | null
  transfer?: import('../../../../protocol/contracts/bot-matter.js').ReceiptTransfer
  principal?: string
  projectIds?: string[]
  toolEventIds?: number[]
  measured?: boolean
  readDigests?: Map<string, string>
  evidencePins?: Record<string, string>
  routing?: RoutingContext['routing']
  roles?: Record<string, string>
  capability?: import('../../../../protocol/contracts/bot-channel-capabilities.js').CapabilityQuery
  projectsByMember?: Record<string, string>
  selectedHome?: ChannelMatter['home']
  chooseAudience?: (matter: ChannelMatter, choice: import('../../../../protocol/contracts/bot-matter.js').AudienceChoice) => NonNullable<ChannelMatter['audience']>
  isolation?: ChannelMatter['isolation']
  actorId?: string
  actorJobId?: string
  actorProjectId?: string
}

export interface MatterSelection {
  requestId: string
  prompt: string
  confirmedMatterVersion?: number
  matterId?: string
  newMatter?: boolean
  replyMatterId?: string
  recipientIds?: string[]
  follow?: RoutingContext['follow']
  images?: boolean
  advisedId?: string
  fingerprint?: string
}

export interface MatterRoute {
  directAction?: boolean
  matter: ChannelMatter | null
  recipientIds: string[]
  assistantId: string
  replayed: boolean
}

export function availableHost(context: MatterContext, hostId: string): boolean {
  return context.memberIds.includes(hostId) && (context.canHost?.(hostId) ?? true)
}

export { explicitReadOnly, phasedRepair, requiresRepair, possibleUpgrade, assignedWork } from '../../../../protocol/contracts/bot-channel-routing.js'

const continuation = /顺手处理|继续|接着|上次|之前|刚才|上面|还是|再(?:次|验|看|试|查|跑|测|来|做|检查|核对|复验)|补充|复验|重试|跟进|重跑|按新版本|这个事项|那件事/
const general = /(?:解决掉|回归|顺手处理|能不能|前后端|前端|后端|测试|助手|一起|处理|继续|再验|核对|检查|验证|复验|修改|修好|修复|确认|分析|解决|排查|定位|跟踪|跟进|申请|协调|事项|问题|需求|一次|结果|进展|版本|症状|查明|原因|接着|接续|工作|上次|完成|需要|一下|这个|那个|当前|关于|请|帮|让|再|对|的|把|按|和|并|与|跟|到|在|也|了)/g
function subjects(text: string): string[] {
  return text.toLowerCase().replace(general, ' ').split(/[^\p{L}\p{N}_.-]+/u).filter(token => token.length >= 2)
}

function affinity(goal: string, text: string) {
  const before = subjects(instructionText(goal))
  const after = subjects(text)
  if (before.some(a => after.includes(a) && !/^(原因|错误|失败|异常|需求|故障)$/.test(a)) &&
      after.every(b => before.includes(b) || /^(原因|查明|核实|故障|根因|查因)$/.test(b))) return 'same'
  if (before.some(a => after.some(b => a.length >= 2 && (b.includes(a.slice(0, 2)) || a.includes(b.slice(0, 2)))))) return 'possible'
  return 'none'
}

function choose(candidates: ChannelMatter[]): never {
  throw new WorkbenchError('MATTER_SELECTION_REQUIRED', '请先选择要继续的事项，或另建事项。原消息尚未发送。', 409,
    { candidateIds: candidates.map(item => item.id).join(',') })
}

/** Deliberately conservative. No last-active or verb-only match. */
export function routeSelection(context: MatterContext, input: MatterSelection, open: ChannelMatter[]) {
  const recipientIds = [...new Set(input.recipientIds ?? [])]
  if (recipientIds.some(id => !context.memberIds.includes(id))) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '所选成员已不可用，请核对全部收件人后重发。', 409)
  }
  const explicit = new Set([input.matterId, input.replyMatterId].filter(Boolean))
  const text = instructionText(input.prompt)
  if (!input.replyMatterId && !input.newMatter && !recipientIds.length) {
    const named = namedContinuation(input.prompt, open)
    if (named && (named.length !== 1 || input.matterId && input.matterId !== named[0]!.id)) choose(named.length ? named : open)
    if (named?.length === 1) explicit.add(named[0]!.id)
  }
  if (workListQuestion(text) || asksForStatus(input.prompt)) {
    const selected = !workListQuestion(text) && explicit.size === 1 ? open.find(m => explicit.has(m.id)) : undefined
    const readers = recipientIds.length === 1 ? recipientIds : []
    return { selectedId: selected?.id, recipientIds: readers,
      assistantId: readers[0] ?? selected?.hostId ?? context.defaultAssistantId ?? context.hostId, create: false }
  }
  const newGoal = input.newMatter || /另建事项|新建事项|新事项|另一个(?:问题|目标)|独立(?:目标|事项)/.test(text)
  if (explicit.size > 1 || (newGoal && explicit.size)) choose(open)
  let selected: ChannelMatter | undefined
  const continuing = !newGoal && !recipientIds.length && open.length > 0 && refersToMatter(input.prompt, context.routing?.enabled)
  const intent = channelDestination(input.prompt, recipientIds, context.roles ?? {}, !!newGoal || !!explicit.size || continuing, context.capability,
    { routing: context.routing, hostId: context.hostId, defaultId: context.defaultAssistantId, follow: input.follow, images: input.images })
  // A sole host mention selects the organizer, never the entire implementation roster.
  if (intent.mode === 'coordinate' && recipientIds.length === 1 && recipientIds[0] === context.hostId) recipientIds.length = 0
  if (intent.pending && input.advisedId && !recipientIds.length && !newGoal && !explicit.size && !continuing)
    return { selectedId: undefined, recipientIds, assistantId: input.advisedId, create: false }
  if (intent.mode === 'clarify') throw new WorkbenchError('CONFLICT', intent.reason, 409)
  if (!newGoal && !explicit.size && (intent.mode === 'direct' || intent.mode === 'answer' && !continuation.test(text) && !possibleUpgrade(text) && !requiresRepair(text))) {
    return { selectedId: undefined, directAction: intent.mode === 'direct' && !intent.readOnly &&
      !intent.independent && !intent.needsCapability && !input.advisedId, recipientIds: intent.independent ? [] : recipientIds, assistantId: intent.id ?? context.defaultAssistantId ?? context.hostId, create: false }
  }
  // The normal subject matcher deliberately omits role names. It cannot
  // distinguish two implementation requests for different sides of one Spec.
  const specDelivery = intent.mode === 'coordinate' && (/规格|spec/i.test(text) || businessDelivery(text)) && requiresRepair(text) &&
    open.some(row => row.specSource) && !/^(?:继续|接着|补充)/.test(text)
  const requested = specDelivery ? context.specSource?.(text) : undefined
  const differentScope = (row: ChannelMatter) => {
    if (!specDelivery || !row.specSource) return false
    if (!requested && !row.preparation && businessDelivery(text)) return true
    if (requested && (requested.specId !== row.specSource.specId || requested.version !== row.specSource.version ||
        requested.projectId !== row.specSource.projectId)) return true
    const roles = ['frontend', 'backend'] as const
    const plan = row.plan?.steps.filter(step => step.write).map(step => step.role) ?? []
    const target = implementationIntent(text)
    const writers = roles.filter(role => target.writes(role))
    return writers.length > 0 && (writers.length !== plan.length || writers.some(role => !plan.includes(role)))
  }
  if (!explicit.size && intent.mode === 'coordinate' && requiresRepair(text)) {
    const matches = open.filter(m => m.projectId === context.projectId && m.goal === input.prompt.trim() &&
      !differentScope(m) && (m.preparation || m.specSource))
    if (matches.length) throw new WorkbenchError('MATTER_SELECTION_REQUIRED', '同一交办已在办理。请查看原事项，未重复派工。', 409,
      { candidateIds: matches.map(m => m.id).join(',') })
  }
  if (explicit.size) {
    selected = open.find(item => explicit.has(item.id))
    if (!selected) throw new WorkbenchError('CONFLICT', '指定事项未找到或已结束，请另建事项。', 409)
    if (differentScope(selected)) throw new WorkbenchError('CONFLICT', '本次目标、确认版或修改范围与指定事项不同，请另开事项。', 409)
    const match = affinity(selected.goal, text)
    const differentTask = match === 'none' && subjects(text).length && (requiresRepair(text) || needsCoordination(text))
    if (input.confirmedMatterVersion !== selected.version &&
        (input.confirmedMatterVersion !== undefined || match === 'possible' || differentTask)) choose([selected])
  } else if (!newGoal && open.length && text) {
    const matches = open.filter(item => !differentScope(item) && affinity(item.goal, text) !== 'none')
    if (matches.length > 1 || matches.some(item => affinity(item.goal, text) !== 'same')) choose(matches)
    if (matches.length === 1) selected = matches[0]
    else if (!specDelivery && (continuing || ((continuation.test(text) || /只要原因|不修了/.test(text)) && !needsCoordination(text)))) {
      if (open.length > 1 || (!(continuing && context.routing?.enabled) && subjects(text).length && !possibleUpgrade(text) && !/只要原因|不修了/.test(text))) choose(open)
      selected = open[0]
    }
  }
  const create = !selected && intent.mode === 'coordinate'
  const hostId = selected?.hostId ?? context.hostId
  const assistantId = recipientIds.length === 1 ? recipientIds[0]! : selected || create ? hostId : context.defaultAssistantId ?? hostId
  if ((create || selected) && recipientIds.length !== 1 && !availableHost(context, hostId)) {
    throw new WorkbenchError('CONFLICT', '主持助手当前无法协调，请更换协调员或明确移交此事项。', 409)
  }
  if (selected?.takenOver && recipientIds.length > 1) {
    throw new WorkbenchError('CONFLICT', '接管期间请明确指定一位成员办理一步，或先恢复主持。', 409)
  }
  if (recipientIds.length === 1 && selected?.plan && !asksForStatus(input.prompt)) {
    const step = selected.plan.steps.find(s => s.assistantId === assistantId)
    if (step) {
      const state = stepState(selected, step)
      if (!['可派发', '已核实', '待补本次有效证据', '主持兼任，待专业回报', '自动分工已暂停',
            '待核对剩余工作与授权', '请核对点名成员的未完成工作'].includes(state)) {
        throw new WorkbenchError('CONFLICT', '指定工作尚不能启动。' + state, 409)
      }
    }
  }
  if (selected?.projectId && selected.projectId !== context.projectId) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '事项工程已变化，请先核对原工程和当前检出。', 409)
  }
  return { selectedId: selected?.id, recipientIds, assistantId, create }
}
