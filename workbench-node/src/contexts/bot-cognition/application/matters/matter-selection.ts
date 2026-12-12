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
  actorId?: string
  actorJobId?: string
  actorProjectId?: string
}

export interface MatterSelection {
  requestId: string
  prompt: string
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

// Only user instructions participate in routing. Keep the original text on the message.
export function instructionText(text: string): string {
  return text.normalize('NFKC')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/^\s*(?:>|日志(?:内容)?\s*[:：]|\[(?:INFO|WARN|ERROR|DEBUG)\]).*$/gim, ' ')
    .replace(/`[^`\n]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^'\n]*'|@[\p{L}\p{N}_.-]+/gu, ' ')
    .trim()
}

export function explicitReadOnly(text: string): boolean {
  return /只读|只(?:查看|查询|分析|定位|核对|排查|调查|研究)|(?:禁止|不要|不得|先不|不允许|严禁)(?:直接)?(?:写入|动手|修改|改动|改代码|改文件)|\bread[- ]only\b/i.test(instructionText(text))
}

export function requiresRepair(text: string): boolean {
  return /修复|修好|改好|修正|实现|开发并|落地|\b(?:fix|implement)\b/i.test(instructionText(text)) && !explicitReadOnly(text)
}

function needsCoordination(text: string): boolean {
  if (/是什么意思|指的是什么|什么含义|怎么理解|含义是什么|^什么是|^(?:请)?(?:介绍|解释|说明)(?:一下)?|^如何(?:理解|使用)/.test(text)) return false
  const roles = new Set(text.match(/前端|后端|测试|运维|研发|产品|设计/g))
  if (roles.size > 1 && /一起|同时|分别|联合|排查|核对|复验|定位|修复|协助|配合/.test(text)) return true
  return /前后端|前端.{0,15}后端|后端.{0,15}前端|多(?:人|方|位|个助手|工程|仓库)|跨(?:仓|工程|项目|团队)|协作|协同|分工|联调|委派|接力|一起(?:核对|处理|检查|排查|解决)|让.{0,8}(?:复验|验证|确认|检查)|持续(?:追踪|跟踪|关注|办理|处理|跟进)|(?:跟踪|追踪|跟进)到|新建事项|\b(?:cross[- ]repo|multi[- ]agent)\b/i.test(text)
}

const continuation = /继续|接着|上次|之前|刚才|上面|还是|再(?:次|验|看|试|查|跑|测|来|做|检查|核对|复验)|补充|复验|重试|跟进|重跑|按新版本|这个事项|那件事/
const general = /(?:前后端|前端|后端|测试|助手|一起|处理|继续|再验|核对|检查|验证|复验|修改|修好|修复|确认|分析|解决|排查|定位|跟踪|跟进|申请|协调|事项|问题|需求|一次|结果|进展|版本|症状|失败|异常|工作|上次|完成|需要|一下|这个|那个|当前|关于|请|帮|让|再|对|的|把|按|和|并|与|跟|到|在|也|了)/g
function subjects(text: string): string[] {
  return text.toLowerCase().replace(general, ' ').split(/[^\p{L}\p{N}_.-]+/u).filter(token => token.length >= 2)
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
  if (explicit.size) {
    selected = open.find(item => explicit.has(item.id))
    if (!selected) throw new WorkbenchError('CONFLICT', '指定事项未找到或已结束，请另建事项。', 409)
  } else if (!newGoal && open.length && text) {
    const tokens = subjects(text)
    const matches = open.filter(item => {
      const goal = instructionText(item.goal)
      return text === goal || subjects(goal).some(subject => tokens.some(token => subject.includes(token) || token.includes(subject)))
    })
    if (matches.length > 1) choose(matches)
    if (matches.length === 1) selected = matches[0]
    else if (continuation.test(text) && !needsCoordination(text)) choose(open)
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
