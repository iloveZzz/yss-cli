import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
export { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterDelivery, MatterEvidence, MatterScope } from '../../../../protocol/contracts/bot-matter.js'

export interface MatterContext {
  conversationId: string
  channelId: string
  projectId: string
  hostId: string
  memberIds: string[]
  canHost?: (assistantId: string) => boolean
  canInvite?: (assistantId: string) => boolean
  canShare?: (assistantId: string, evidence: MatterEvidence) => boolean
  canWrite?: (scope: MatterScope) => boolean
  matchingDeliveries?: (goal: string) => MatterDelivery[]
  delivery?: (id: string) => MatterDelivery | null
  principal?: string
  projectIds?: string[]
  evidencePins?: Record<string, string>
  roles?: Record<string, string>
  projectsByMember?: Record<string, string>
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
  fingerprint?: string
}

export interface MatterRoute {
  matter: ChannelMatter | null
  recipientIds: string[]
  assistantId: string
  replayed: boolean
}

export function availableHost(context: MatterContext, hostId: string): boolean {
  return context.memberIds.includes(hostId) && (context.canHost?.(hostId) ?? true)
}

export function explicitReadOnly(text: string): boolean {
  return /只读|只查原因|别修复|不要修复|别改|不用改|不要改|不许改|只(?:查看|查询|分析|定位|核对|排查|调查|研究)|(?:禁止|不要|不得|先不|不允许|严禁)(?:直接)?(?:写入|动手|修改|改动|改代码|改文件)|\bread[- ]only\b/i.test(instructionText(text))
}

export function phasedRepair(text: string) {
  return /先.{0,10}(?:只读|定位|排查|找原因|不要改).{0,20}(?:(?:确认|同意|批准|授权)(?:方案)?(?:后|再).{0,8}(?:修复|修好|改好|修改)|修复前等.{0,4}确认)/.test(instructionText(text)) &&
    !/全程|始终|严禁/.test(instructionText(text))
}

export function requiresRepair(text: string): boolean {
  return phasedRepair(text) || /修复|修好|改好|修正|解决掉|处理好|修掉|修妥|解决.{0,16}(?:回归|复验)|实现|开发并|落地|\b(?:fix|implement)\b/i.test(instructionText(text)) && !explicitReadOnly(text)
}

export function possibleUpgrade(text: string) {
  return /(?:能不能|可以|可否|要不要|能否|顺手|顺便).{0,14}(?:处理|改一?下|修复|修好|解决)/.test(text) &&
    !/怎么|如何|原因|只问/.test(text)
}

export function assignedWork(text: string) {
  const roles = text.match(/(?:前端|后端|测试|运维|研发|产品|设计|QA)(?:助手)?(?:请|负责|先|来)?(?:抓包|查日志|核对|排查|验证|复验|评估|编写|写|修复|回归|检查|提交|整理|分析)/gi) ?? []
  return roles.length >= 2
}

function explanation(text: string) {
  if (assignedWork(text) || possibleUpgrade(text)) return false
  if (/不要建事项|只告诉我|是怎么|分别用什么|(?:用|传|是|有|需要)哪些参数|原因是什么|有什么区别|有何区别|如何实现|(?:怎么|如何)(?:修复|解决|分页)|^(?:请问|请解释)|怎么区分/.test(text) &&
      !/请.{0,10}(?:修复|排查|核对|抓包)/.test(text)) return true
  if (/分头|联合|分别|一起|请.{0,16}(?:修复|修正|复验|排查|核实|核对)|持续跟踪/.test(text)) return false
  return /进展如何|进度如何|进展怎么样|什么进度|为什么|有什么区别|有何不同|差异是什么|怎么区分|有什么不同|是什么意思|如何理解|是什么含义|有何区别|^(?:请)?(?:解释|介绍|说明)/.test(text) &&
    !/分头|分别.{0,10}(?:核查|查一下|排查|办理)|请.{0,12}(?:修复|修正|复验)/.test(text)
}

function needsCoordination(text: string): boolean {
  if (phasedRepair(text) || assignedWork(text)) return true
  if (/是什么意思|指的是什么|什么含义|怎么理解|含义是什么|^什么是|^(?:请)?(?:介绍|解释|说明)(?:一下)?|^如何(?:理解|使用)/.test(text)) return false
  if (!/排查|查一下|检查|查明|调查|查证|梳理|给出|汇总|核对|定位|修复|修正|修好|复验|验证|处理|联调|跟进|跟踪|追踪|关注|协助|协同|分头|分工|委派|接力|一起|分别|解决|反馈|实现|开发|完成|执行|测试|确认|对齐|改动|对比|新建事项|交付|联查|协作|配合|fix|implement|verify/i.test(text)) return false
  const roles = new Set(text.match(/前端|后端|测试|运维|研发|产品|设计|QA/gi))
  if (roles.size > 1 && /分头|一起|同时|分别|联合|排查|核对|复验|定位|修复|协助|配合/.test(text)) return true
  return /前后端|前端.{0,15}后端|后端.{0,15}前端|多(?:人|方|位|个助手|工程|仓库)|跨(?:仓|工程|项目|团队)|协作|协同|分工|联调|委派|接力|一起(?:核对|处理|检查|排查|解决)|让.{0,8}(?:复验|验证|确认|检查)|持续(?:追踪|跟踪|关注|办理|处理|跟进)|(?:跟踪|追踪|跟进)到|新建事项|\b(?:cross[- ]repo|multi[- ]agent)\b/i.test(text)
}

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
  const newGoal = input.newMatter || /另建事项|新建事项|新事项|另一个(?:问题|目标)|独立(?:目标|事项)/.test(text)
  if (explicit.size > 1 || (newGoal && explicit.size)) choose(open)
  let selected: ChannelMatter | undefined
  const asking = !possibleUpgrade(text) && !explicit.size && !needsCoordination(text) && !continuation.test(text) && !requiresRepair(text) && /[?？]$/.test(text)
  if (!newGoal && (explanation(text) || (recipientIds.length < 2 && asking))) {
    return { selectedId: undefined, recipientIds: recipientIds.length === 1 ? recipientIds : [], assistantId: recipientIds.length === 1 ? recipientIds[0]! : context.hostId, create: false }
  }
  if (explicit.size) {
    selected = open.find(item => explicit.has(item.id))
    if (!selected) throw new WorkbenchError('CONFLICT', '指定事项未找到或已结束，请另建事项。', 409)
    const match = affinity(selected.goal, text)
    const differentTask = match === 'none' && subjects(text).length && (requiresRepair(text) || needsCoordination(text))
    if (input.confirmedMatterVersion !== selected.version &&
        (input.confirmedMatterVersion !== undefined || match === 'possible' || differentTask)) choose([selected])
  } else if (!newGoal && open.length && text) {
    const matches = open.filter(item => affinity(item.goal, text) !== 'none')
    if (matches.length > 1 || matches.some(item => affinity(item.goal, text) !== 'same')) choose(matches)
    if (matches.length === 1) selected = matches[0]
    else if ((continuation.test(text) || /只要原因|不修了/.test(text)) && !needsCoordination(text)) {
      if (open.length > 1 || (subjects(text).length && !possibleUpgrade(text) && !/只要原因|不修了/.test(text))) choose(open)
      selected = open[0]
    }
  }
  const create = !selected && (newGoal || recipientIds.length > 1 || needsCoordination(text))
  const hostId = selected?.hostId ?? context.hostId
  const assistantId = recipientIds.length === 1 ? recipientIds[0]! : hostId
  if ((create || selected) && recipientIds.length !== 1 && !availableHost(context, hostId)) {
    throw new WorkbenchError('CONFLICT', '主持助手当前无法协调，请更换默认助手或明确移交此事项。', 409)
  }
  if (selected?.takenOver && recipientIds.length > 1) {
    throw new WorkbenchError('CONFLICT', '接管期间请明确指定一位成员办理一步，或先恢复主持。', 409)
  }
  if (selected && selected.projectId !== context.projectId) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '事项工程已变化，请先核对原工程和当前检出。', 409)
  }
  return { selectedId: selected?.id, recipientIds, assistantId, create }
}
