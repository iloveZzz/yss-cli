import { shortReply } from './bot-turn-outcome.js'
import { operationIntent } from './bot-operation-intent.js'
import { channelStatusQuestion } from './bot-channel-info.js'
import { standardInitialization } from './bot-initialization.js'
import { scaffoldRequest } from './bot-scaffold.js'
import { assignedChannelProject, channelWork, capabilityIssue, requiresProjectWrite, type CapabilityQuery } from './bot-channel-capabilities.js'
import { asksForAnswer, continuationQuestion, deliveryRequest, glossaryUpdate, asksForStatus, asksToContinue, channelRole, needsCoordination, phasedRepair, routeChannel, waitsForConfirmation, type ChannelIntent } from './bot-channel-routing.js'
import { topicPreviewOnly, instructionText, writeRestriction } from './bot-matter-control.js'

export const routingTemplates = ['channel-rnd-delivery', 'channel-release-ops', 'channel-review-qa'] as const
export const routingRevision = 1
export interface RouteExamples { include: string[]; exclude: string[] }
export interface ChannelRouting {
  enabled: boolean
  preferred?: Record<string, string>
  legacy?: boolean
  selectorGrant?: string
  textGrants?: Record<string, string>
  template?: string
  revision?: number
  examples: Record<string, RouteExamples>
  baseline?: Record<string, RouteExamples & { duty: string }>
}
export interface Consultation {
  root: string
  members: string[]
  attempt: number
  scopes: Record<string, string>
  holds?: Record<string, string>
}
export interface RoutingContext {
  routing?: ChannelRouting
  defaultId?: string
  hostId?: string
  follow?: { ids: string[]; quoted?: boolean; sources?: Record<string, string>; retry?: { id: string; readOnly: boolean; interrupted?: boolean } }
  images?: boolean
}
export interface ProfessionalIntent extends ChannelIntent {
  independent?: string[]
  candidates?: string[]
  // Only single-recipient ambiguities can be resolved from an inline choice.
  choices?: string[]
  pending?: boolean
  ask?: 'scaffold' | 'expand' | 'project'
  idle?: boolean
  omitReference?: boolean
  followRound?: string
  retryRound?: string
  readOnly?: boolean
  membersReadOnly?: boolean
  candidatesOnly?: boolean
}
const defaults: Record<string, [string[], string[]]> = {
  spec: [['字段业务含义', '验收条款', '规格偏移', '交互偏移'], ['序列化丢字段', '测试覆盖']],
  backend: [['接口 500', '序列化丢字段', '后端日志'], ['字段业务含义', '页面不显示']],
  frontend: [['按钮无反应', '接口有值而页面不显示', 'Vue 组件'], ['浏览器实测', '序列化丢字段']],
  test: [['浏览器实测', '冒烟复验', '动态验收证据', '测试覆盖'], ['字段业务含义']],
  deploy: [['候选制品', '发布步骤', '回退条件', '如何回滚'], ['冒烟复验', '运行告警']],
  maintain: [['线上 502', '运行告警', '运行版本影响'], ['回退条件', '发布步骤']],
  review: [['空指针', '并发缺陷', '代码审查'], ['规格偏移', '测试覆盖']],
}
export function routingExamples(role: string): RouteExamples {
  const [include = [], exclude = []] = defaults[role] ?? []
  return { include: [...include], exclude: [...exclude] }
}
export function templateRouting(template: string | undefined, roles: Record<string,string>, duties: Record<string,string>): ChannelRouting | undefined {
  if (!routingTemplates.some(id => id === template)) return { enabled: true, examples: {} }
  const examples = Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, routingExamples(role)]))
  return { enabled: true, template, revision: routingRevision, examples,
    baseline: Object.fromEntries(Object.entries(examples).map(([id, rule]) => [id, { ...rule, duty: duties[id] ?? '' }])) }
}

type Round = { id?: unknown; status?: unknown; bot?: unknown }
type ResponseSource = { assistantId?: string; contextStart?: unknown; checkout?: { projectId?: string }
  matterId?: string; delegation?: unknown; consultation?: Consultation; routingScope?: string
  gitPending?: unknown; gitPushPending?: unknown; delivery?: unknown; fromQueuedNote?: unknown; delegationWakeup?: unknown
  retryOf?: string; accessMode?: string; prompt?: string; verificationSource?: string }

export function stoppedTurn(status: unknown) {
  return ['canceled', 'cancelled', 'interrupted', 'stopped'].includes(String(status))
}

export function replyTarget(rounds: Round[], contextStart?: unknown, reference?: { roundId?: unknown; kind?: unknown },
  lookup?: CapabilityQuery): RoutingContext['follow'] {
  const quoted = !!reference?.roundId
  const last = quoted ? rounds.find(r => r.id === reference?.roundId) : rounds.at(-1)
  const bot = last?.bot as ResponseSource | undefined
  const invalid = quoted ? { ids: [], quoted: true } : undefined
  if (!bot?.assistantId || bot.matterId || bot.delegation || (bot.contextStart ?? '') !== (contextStart ?? '')) return invalid
  function inScope(source: ResponseSource) {
    if (!source.assistantId || (source.contextStart ?? '') !== (contextStart ?? '')) return false
    const member = lookup?.(source.assistantId)
    return !lookup || !!member && !member.blocked && (member.projectId ?? '') === (source.checkout?.projectId ?? '') &&
      (!source.routingScope || source.routingScope === routingScope(member))
  }
  function available(row: Round, source: ResponseSource) {
    return ['succeeded', 'completed'].includes(String(row.status)) && inScope(source)
  }
  // A stopped turn has a user request, but no final answer to quote.
  // Only resume the latest turn within its original delivery boundary.
  if (last?.id && last === rounds.at(-1) && stoppedTurn(last.status) && bot.prompt?.trim() &&
      !bot.consultation && !bot.verificationSource && !bot.delivery && !bot.fromQueuedNote && !bot.delegationWakeup &&
      !bot.gitPending && !bot.gitPushPending && bot.routingScope && inScope(bot)) {
    return { ids: [bot.assistantId], quoted, retry: { id: String(last.id), interrupted: true,
      readOnly: bot.accessMode === 'readOnly' } }
  }
  // A failed attempt has an original request, never a completed answer.
  // Repeated retries point at that request rather than a chain of “继续处理”.
  if (last?.status === 'failed' && !bot.consultation && !bot.verificationSource && reference?.kind !== 'message') {
    const original = bot.retryOf ? rounds.find(row => row.id === bot.retryOf) : last
    const source = original?.bot as ResponseSource | undefined
    if (original?.status !== 'failed' || !original.id || !source?.prompt?.trim() || source.assistantId !== bot.assistantId ||
        source.matterId || source.delegation || source.consultation || source.verificationSource || !source.routingScope ||
        !inScope(source)) return invalid
    return { ids: [bot.assistantId], quoted, retry: { id: String(original.id), readOnly: source.accessMode === 'readOnly' } }
  }
  const group = bot.consultation
  if (group && (!quoted || reference?.kind === 'user')) {
    // Keep the whole roster for disambiguation even when only one answer is ready.
    // History can only be drawn from a completed attempt by the chosen speaker.
    const sources: Record<string, string> = {}
    for (const row of rounds) {
      const source = row.bot as ResponseSource | undefined
      if (source?.consultation?.root !== group.root || !source.assistantId || !row.id) continue
      if (available(row, source)) sources[source.assistantId] = String(row.id)
    }
    return { ids: group.members, quoted, sources }
  }
  if (!last || !available(last, bot)) return invalid
  return { ids: [bot.assistantId], quoted, sources: { [bot.assistantId]: String(last.id) } }
}

export function routingScope(member: ReturnType<CapabilityQuery>) {
  return JSON.stringify([member?.projectId, member?.primaryProjectId,
    member?.deliveryTag, member?.folderScope, member?.host, member?.model, member?.projectSource])
}
const names: Record<string,string> = { frontend: '前端', backend: '后端', spec: '规格', review: '代码审查',
  test: '测试验收', maintain: '运行维护', deploy: '部署' }
const rolesMentioned: Record<string,RegExp> = { frontend: /前端|前后端|frontend/i, backend: /后端|backend/i,
  spec: /需求|规格|spec/i, test: /测试|验收|QA/i, review: /审查员|代码审查/, deploy: /部署/, maintain: /运维|运行维护/ }
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const routingText = (prompt: string) => instructionText(prompt).replace(/(?:日志|引文|示例)(?:中|里)(?:的)?[^,。\n]*/g, '日志').trim()

function exampleMatcher(text: string) {
  const normalized = normalize(text)
  return (value: string) => {
    const example = normalize(value)
    return !!example && normalized.includes(example)
  }
}

/** Settings show matching examples verbatim, using the same exclusions as dispatch. */
export function matchingExamples(prompt: string, examples?: RouteExamples): RouteExamples {
  const matches = exampleMatcher(routingText(prompt))
  return { include: examples?.include.filter(matches) ?? [], exclude: examples?.exclude.filter(matches) ?? [] }
}

// Existing channels keep their historical inference. A display name alone never assigns a new seat.
export function memberRole(enabled: boolean | undefined, profile: string, duty?: string, name?: string, title?: string) {
  if (!enabled) return channelRole(profile, [duty, name, title].join(' '))
  if (profile && profile !== 'custom') return profile
  const matched = Object.entries(rolesMentioned).filter(([, pattern]) => pattern.test(duty ?? ''))
  return matched.length === 1 ? matched[0]![0] : 'custom'
}

export function refersToMatter(prompt: string, enabled?: boolean) {
  if (asksToContinue(prompt)) return true
  if (!enabled) return false
  const text = instructionText(prompt)
  return !!writeRestriction(prompt) || asksForStatus(text) &&
    /事项|任务|进度|进展|做到哪|做完了?吗|完成了?吗|怎么样了|还差什么|还剩多少|^(?:当前)?状态|^status/i.test(text)
}

// Consider the requested deliverables separately. A question about a method in
// one clause must not erase an instruction to modify or consolidate in another.
function instructions(text: string) {
  return text.split(/[,。;!?\n]|并且|然后|随后|顺便|接下来|(?<!不必|不要|不用|无需|不需|禁止|别)(?:并|再)(?=请|直接|给|由|把|改|修|提|部|回|发|实|执|写|汇|合|联|统|推)/)
    .map(part => part.trim()).filter(Boolean)
}

// A single specialist can prepare a proposal without creating an implementation
// matter. Preserve an explicit hand-off or phased repair and its approval step.
function proposalOnly(text: string) {
  return waitsForConfirmation(text) && !phasedRepair(text) &&
    !/前后端|两端|前端.*后端|后端.*前端|安排|协调|交给|分工|联调|再由|验收|先梳理|先确认/.test(text) &&
    /脚手架|工程骨架|项目骨架|分析|建议|方案|计划/.test(text)
}

export function requestsAction(prompt: string) {
  if (proposalOnly(instructionText(prompt))) return false
  if (scaffoldRequest(prompt) || glossaryUpdate(prompt)) return true
  const text = instructionText(prompt).replace(/(?:日志|引文|示例)(?:中|里)(?:的)?[^,。\n]*/g, '')
    .replace(/(?:别|不要|无需|不用|禁止|不必|先不|不得|暂不|暂时不|不允许|不需要|不)(?:再|直接)?(?:修改|修复|改动?|部署|回滚|提交|写入|发布|执行|推送|实现)/g, '')
  return instructions(text).some(part => {
    if (/怎么|如何|为什么|是否|能否|什么是|只读|请问|如果|假如|假设|解释|介绍|讨论|评估|建议|风险|影响|含义/.test(part)) return false
    const task = part.replace(/(?:修改|修复|部署|回滚|发布|提交|执行|实现|改动)(?:的)?(?:方法|步骤|条件|方案|意见|计划|思路|操作说明|记录|历史|日志|助手|环境|流程|原理)/g, '')
    return /(?:直接|马上|立刻|帮我|请|各自|分别)(?:在.{1,22}?)?(?:改(?!进建议)|修复|提交|部署|回滚|发布|实现|执行|写入)/.test(task) ||
      /修改|修复|改吧|改成|改好|写入|实现|开发并|提交|推送|执行|上线|部署到|回滚到|立即发布|^回滚|^部署|^发布|生成.{0,10}原型|\b(?:fix|implement|deploy)\b/i.test(task)
  })
}

function requiresJointDelivery(text: string) {
  return instructions(text).some(part => {
    const active = part.replace(/(?:不用|不要|无需|不需|不必|(?<!分|特|类|级|识)别|禁止)(?:再)?(?:统一汇总|汇总|综合|整合|联调|协调|统一|分工|跟踪|联动)/g, '')
    const joint = /统一(?:的|给出|提供|整理|形成|输出)?(?:一份|一个)?(?:方案|结论|答复|意见|排期|交付|汇报)|汇总|(?:综合|整合)(?:两边|两份|双方|各方|前后端).{0,12}(?:方案|结论|答复|意见)|合成.{0,6}方案|合并.{0,6}结论|协调大家|持续跟踪|联调|分工|接力|联动|止损与回退|回退复验/.exec(active)
    return !!joint && !/如何|怎么|什么是|解释|介绍|为什么|是否/.test(active.slice(0, joint.index)) &&
      !/^(?:什么意思|是什么意思|怎么做|如何做|的方法|的步骤)/.test(active.slice(joint.index + joint[0].length))
  }) || /再由|然后由/.test(text)
}

// Only the requested speakers identify recipients. For example, “测试方案”
// following “请前后端分别评价” is the subject, not another recipient.
function requestedRoles(text: string) {
  const request = text.split(/(?:请|让|希望|要求)(?=前|后|测试|需求|规格|部署|运维|分别|各自)/).at(-1)!
  const subject = request.split(/说说|讲讲|评[价估]|解释|答复|回答|分析|建议|点评|给出|审阅|讨论|看法|观点|意见/)[0]!
  const names = subject.split(/各自|各给|各说|各答|分别|独立(?:意见|评价|答复|回答)|两个(?:独立)?视角/)[0]!
  const roles = (s: string) => Object.entries(rolesMentioned).filter(([, pattern]) => pattern.test(s)).map(([role]) => role)
  const leading = roles(names)
  return leading.length ? leading : roles(subject)
}

function displayFailure(text: string) {
  // A successful response with missing content, or an HTTP error with no
  // feedback, concerns rendering. An HTTP error by itself concerns the API.
  return /(?:接口.{0,8}(?:有值|有数据|非空|数据正常|返回正常|正常返回)|前端.{0,8}(?:拿到|收到|获取到).{0,8}数据).{0,16}(?:列表|表格|页面).{0,6}(?:空|不显示)/.test(text) ||
    /(?:页面|前端).{0,24}(?:500|异常|失败).{0,6}(?:未|没有|没|不)(?:提示|弹窗|展示)/.test(text) ||
    /(?:接口|请求).{0,12}(?:500|异常|失败).{0,8}(?:页面|前端).{0,6}(?:未|没有|没|不)(?:提示|弹窗|展示)/.test(text)
}

function specialty(text: string, review: boolean) {
  if (glossaryUpdate(text) || /(?:业务术语|术语表|词汇表)写入(?:工程|项目|仓库)[。!\s]*$/.test(text)) return 'spec'
  const work = channelWork(text)
  if (work.testPlanning || /实测|冒烟|复验|测试覆盖|覆盖缺口|动态验收|验收结果|验收证据|核实.{0,6}终态|测试用例|AC.{0,4}覆盖/i.test(text)) return 'test'
  if (/业务含义|业务规则|字段.{0,8}(?:含义|意思)|验收条款|规格|需求|原型|规则偏移|交互偏移|\bspec\b/i.test(text)) return 'spec'
  if (/回滚|回退|候选制品|发布步骤|部署|发布条件|发布通道/.test(text)) return 'deploy'
  if (/线上|在线|告警|运维|运行版本|502|宕机|运行影响/.test(text)) return 'maintain'
  if (review && /代码|空指针|并发|安全漏洞|后端|前端|\b(?:pr|mr)\b/i.test(text) || /代码审查|审查代码/.test(text)) return 'review'
  if (/点(?:击)?保存.{0,6}(?:没反应|无反应)/.test(text) || displayFailure(text)) return 'frontend'
  if (/序列化|后端日志|SQL|数据库|接口.{0,16}(?:500|超时|异常|报错|返回(?:了)?空列表)|空指针|并发缺陷/i.test(text)) return 'backend'
  if (/页面|按钮|组件|样式|弹窗|渲染|Vue|React|JavaScript|TypeScript|CSS|点击|表单|交互|布局/i.test(text)) return 'frontend'
  if (/后端|接口|服务端|backend|API|Java(?!Script)/i.test(text)) return 'backend'
  if (/前端|frontend/i.test(text)) return 'frontend'
  if (work.verificationOnly || work.browser) return 'test'
  return ''
}

const reasons: Record<string, string> = {
  frontend: '页面交互', backend: '接口诊断', spec: '业务规则', test: '测试验收',
  deploy: '发布与回退', maintain: '运行维护', review: '代码审查',
}

// A question word alone is not evidence that the new message refers to a
// previous answer. Match complete elliptical questions, never a topic prefix.
function asksAboutReply(text: string) {
  const phrase = normalize(text).replace(/[?!。~]+$/, '').replace(/^(?:请问|请|那么|那)[,、]?/, '')
  return /^(?:为什么|为何)(?:会)?(?:这样|这样说|这么说|这么做|这么判断|如此)?[呢呀啊]?$/.test(phrase) ||
    /^(?:这|这个|这点|这个问题)?(?:应?该|要)?(?:怎么|如何)(?:办|改|修改|解决|处理|避免|判断|理解|验证|做|说|重试)[呢呀啊]?$/.test(phrase) ||
    /^(?:如果)?重试(?:也?失败|几次|次数)?(?:呢|怎么办|可以吗|行吗)?$/.test(phrase) ||
    /^(?:前端|后端|frontend|backend)(?:呢|怎么看|怎么说|怎么处理)$/.test(phrase) ||
    /^(?:(?:刚才|上面|你说|前面|刚刚)(?:说的|的)?)?(?:这点|这一点|第[一二三四五六七八九十\d]+[点条步项]|这个方案|这个结论|原因|依据|风险)(?:呢|是什么|怎么理解|怎么说)?$/.test(phrase) ||
    /^(?:这是什么意思|还有呢|还有吗|然后呢|接着呢|接着说|继续说|再说一次|(?:能不能|可以|请)?再(?:解释|说|展开)(?:一下|一点|一遍)?吗?)$/.test(phrase)
}

/** Pure preview shared by channel settings, the composer and authoritative dispatch. */
export function channelDestination(prompt: string, selected: string[], roles: Record<string,string>,
  matter = false, lookup?: CapabilityQuery, context: RoutingContext = {}): ProfessionalIntent {
  const ids = [...new Set(selected)]
  const legacy = (): ProfessionalIntent => {
    const route = routeChannel(prompt, ids, roles, matter, lookup)
    if (route.mode !== 'direct' || !route.id) return route
    const readOnly = !!route.needsCapability || topicPreviewOnly(prompt) ||
      !requestsAction(prompt) && !requiresProjectWrite(prompt, roles[route.id] ?? '')
    return { ...route, readOnly }
  }
  if (!context.routing?.enabled) return legacy()
  const text = routingText(prompt)
  if (!ids.length && (continuationQuestion(prompt) || (asksForStatus(prompt) || asksForAnswer(prompt) && /^(?:请问)?为什么/.test(text)) && !writeRestriction(prompt)))
    return { mode: 'answer', reason: '仅核对现状', readOnly: true }
  const preview = topicPreviewOnly(text)
  const action = !preview && requestsAction(text)
  const proposal = preview || !action && proposalOnly(text)
  const clarify = (reason: string, candidates?: string[]): ProfessionalIntent => ({ mode: 'clarify', reason, candidates })
  const coordinate = (reason: string): ProfessionalIntent => ({ ...routeChannel(text, ids.length === 1 ? [] : ids, roles, true, lookup), reason })
  const issue = (id: string) => {
    const member = lookup?.(id)
    if (!Object.hasOwn(roles, id)) return '成员已不可用'
    if (lookup && !member) return '成员能力待核对'
    if (!preview && member && /(?:实测|实际验证|实机验收).{0,12}(?:页面|网页|浏览器)/.test(text) && !/如何|怎么|方法|步骤|无需|不必|不用/.test(text)
      && !member.tools.browser) return '请先核对受控浏览器的使用权限'
    if (context.images && member?.vision !== 'supported') return '请核对全部成员的图片接收和视觉能力'
    return capabilityIssue(text, roles[id]!, member)
  }
  const direct = (id: string, reason: string): ProfessionalIntent => {
    const member = lookup?.(id)
    const cross = member?.projectId && !assignedChannelProject(member)
    if (cross && !proposal && (action || requiresProjectWrite(text, roles[id] ?? ''))) {
      return { ...clarify('本次工程不在该助手负责范围内，请切回负责工程。', [id]), ask: 'project' }
    }
    const blocked = issue(id)
    if (blocked) return clarify(blocked, [id])
    return { mode: 'direct', id, reason, readOnly: proposal || !action && !requiresProjectWrite(text, roles[id]!) }
  }
  if (!matter && !ids.length && /^(?:请|帮我)?(?:只|仅)(?:复测|重测|复验)/.test(text) &&
      !/并修复|然后|再改|顺便/.test(text)) {
    const tests = Object.keys(roles).filter(id => roles[id] === 'test')
    if (tests.length !== 1) return clarify('请选择一位助手只读复测。', tests)
    const result = direct(tests[0]!, '只读复测，不修改代码')
    return { ...result, readOnly: true }
  }
  const separate = /各自|各给|各说|各答|分别|独立(?:意见|评价|答复|回答)|两个(?:独立)?视角/.test(text) &&
    /意见|看法|观点|说说|讲讲|评[价估]|解释|答复|回答|分析|建议|点评|视角|给出|审阅|讨论/.test(text)
  if (!matter && ids.length <= 1 && !context.images && !context.follow?.quoted && standardInitialization(prompt)) {
    const member = ids[0] && lookup?.(ids[0])
    if (ids[0] && (!Object.hasOwn(roles, ids[0]) || lookup && (!member || member.blocked)))
      return clarify('点名成员不可用，请重新选择。')
    if (member && member.projectId && member.primaryProjectId && member.projectId !== member.primaryProjectId)
      return { ...clarify('点名成员在另一个工程，请核对范围。', ids), ask: 'project' }
    return { ...clarify('由工作台核对当前工程并初始化'), ask: 'scaffold' }
  }
  const scaffold = scaffoldRequest(text)
  const stop = writeRestriction(scaffold ? prompt.replace(/(?:禁止|不要|别|暂不|先不|不许|不得)(?:再|直接)?提交/g, '') : prompt)
  // An existing matter retains control priority. In a new request “不要改后端”
  // can bound a frontend scaffold, and “不要动手” can qualify separate advice.
  const scoped = scaffold && stop && stop !== 'all' && !scaffold[stop]
  if (matter || stop && !scoped && !(separate && !action) && !/怎么|如何|只讲|只问/.test(text) || /另建事项|新建事项|新事项|另一个(?:问题|目标)|独立(?:目标|事项)/.test(text)) return legacy()
  if (channelWork(text).home && (!ids.length || ids.length === 1 && ids[0] === context.hostId)) return coordinate('多工程接入')
  if (!prompt.trim() && context.images && !ids.length) return clarify('希望对这张图片做什么？')
  const candidate = context.follow
  const resume = /^(?:请|麻烦|帮我|请帮我)?(?:继续(?:处理|办理|执行)?|接着处理|重试|再次尝试)(?:原任务)?[。！! ]*$/.test(prompt.trim())
  const retry = candidate?.retry
  const receiver = candidate?.ids[0]
  if (retry && !retry.interrupted && candidate.quoted && ids.length && (ids.length !== 1 || ids[0] !== receiver))
    return clarify('请取消原任务引用后再改派其他成员。')
  if (retry && receiver && (resume || candidate.quoted && !retry.interrupted) &&
      (!ids.length || ids.length === 1 && ids[0] === receiver)) {
    const result = direct(receiver, '续办原任务')
    if (result.mode !== 'direct') return result
    const member = lookup?.(receiver)
    const readOnly = retry.interrupted
      ? retry.readOnly || !member || !assignedChannelProject(member) || member.permission === 'readOnly'
      : retry.readOnly || !candidate.quoted || result.readOnly
    return { ...result, retryRound: retry.id, readOnly }
  }
  // An unusable quote must not veto the new text or forward old material.
  if (candidate?.quoted && (!candidate.ids.length || retry)) {
    const route = channelDestination(prompt, ids, roles, matter, lookup, { ...context, follow: undefined })
    if (route.pending && !ids.length && context.defaultId)
      return { ...direct(context.defaultId, '仅发送本次消息'), readOnly: true, omitReference: true }
    return { ...route, omitReference: true }
  }
  const follow = retry ? undefined : candidate
  if (!ids.length && !context.images && !follow?.quoted && channelStatusQuestion(prompt)) {
    if (context.defaultId && issue(context.defaultId)) return clarify(issue(context.defaultId)!, [context.defaultId])
    return { mode: 'answer', reason: '频道工程概况', readOnly: true }
  }
  const general = /^(?:大家好|你好|您好|谢谢|多谢|早上好|好[的啊]?|hi|hello|在吗|收到)[!。?~ ]*$|(?:本|这个|介绍.*|你们|咱们)?频道(?:能做什么|可以做什么|用途|介绍|有什么|怎么用|有哪些)|你是谁|你能做什么/i.test(text)
  const question = !!follow && !action && !general && (follow.quoted || asksAboutReply(text))
  const rules = context.routing.examples
  const match = exampleMatcher(text)
  const matches = (examples: string[] = []) => examples.some(match)
  const host = ids.length === 1 && (context.hostId ? ids[0] === context.hostId : roles[ids[0]!] === 'coordinator')
  const personal = /只(?:请|让)?你|本人(?:直接|亲自)|不要(?:转|分|派)|不许转|禁止转|别转|不转交/.test(text)
  const organize = host && !personal && !/怎么|如何|只问|解释|请问|是否/.test(text) && (scaffold || requiresJointDelivery(text) ||
    /(?:请|帮我|麻烦)?(?:组织|安排|分派|交给|协调|派给)/.test(text) && action)
  if (scaffold && !scaffold.frontend && !scaffold.backend && (!ids.length || organize))
    return { ...clarify('要初始化哪种工程？'), ask: 'scaffold' }
  if (ids.length === 1 && !host && (scaffold?.frontend && scaffold.backend ||
      action && channelWork(text).frontend && channelWork(text).backend))
    return { ...clarify('需要两端协作。保留已选成员，再确认其他参与者。', ids), ask: 'expand' }
  if (!ids.length && !personal && !proposal && deliveryRequest(prompt)) return coordinate('按交付目标实施与验收')
  if (organize || scaffold && (scaffold.frontend && scaffold.backend || channelWork(text).verificationHandoff) && !ids.length)
    return coordinate('协调员组织分工')
  if (ids.length === 1) {
    const id = ids[0]!
    const result = direct(id, '点名直达')
    const source = question && !matches(rules[id]?.exclude) && follow?.sources?.[id]
    return source && result.mode === 'direct' ? { ...result, followRound: source } : result
  }
  const members = Object.keys(roles).filter(id => roles[id] !== 'coordinator' && !matches(rules[id]?.exclude))
  const pick = (candidates: string[], label: string, reason = label): ProfessionalIntent => {
    if (context.images && candidates.length > 1 && candidates.some(id => issue(id)))
      return { ...clarify('成员的图片接收范围不同，请核对接收人。', candidates), choices: candidates.filter(id => !issue(id)) }
    const eligible = candidates.filter(id => !issue(id))
    const idle = eligible.filter(id => !lookup?.(id)?.busy)
    const ready = idle.length ? idle : eligible
    if (!ready.length) return clarify(candidates.length ? label + ' · ' + issue(candidates[0]!) : '缺少可接手的' + label + '成员', candidates)
    if (eligible.length > 1 && (action || eligible.some(id => requiresProjectWrite(text, roles[id]!))))
      return { ...clarify(label + '有多位符合条件的成员，请点名确认修改人。', eligible), choices: eligible }
    const role = roles[ready[0]!]!
    const preferred = context.routing?.preferred?.[role]
    if (preferred && ready.includes(preferred) && ready.every(id => roles[id] === role)) return direct(preferred, reason)
    if (ready.length > 1) return { ...clarify(label + '有多位符合条件的成员，请选择一位。', ready),
      choices: separate ? undefined : ready }
    return direct(ready[0]!, reason)
  }
  if (scaffold && !ids.length) {
    const role = scaffold.frontend ? 'frontend' : 'backend'
    return pick(members.filter(id => roles[id] === role), names[role]!, '初始化工程')
  }
  if (preview && !ids.length && !separate && !/分工|协调|跨仓|联调|独立验收|前后端/.test(text) && /规格|原型|需求|规则试验/.test(text))
    return pick(members.filter(id => roles[id] === 'spec'), names.spec!, '话题预览')
  const shared = requiresJointDelivery(text)
  const execution = action || /查证|排查|执行|实测|验证|核实|抓包|测试一下/.test(text)
  if (separate && !shared && !execution) {
    const recipients = [...ids]
    if (!ids.length) {
      for (const role of requestedRoles(text)) {
        const result = pick(members.filter(id => roles[id] === role), names[role]!)
        if (!result.id) return result
        recipients.push(result.id)
      }
    }
    const distinct = [...new Set(recipients)]
    if (distinct.length < 2) return clarify('分别答复至少需要两位不同成员，请补齐名单。', distinct)
    const blocked = distinct.find(id => issue(id))
    return blocked ? clarify(issue(blocked)!, [blocked]) :
      { mode: 'direct', id: distinct[0], independent: distinct, reason: '分别答复', readOnly: true }
  }
  const addressed = /^(?:请|让|希望|麻烦)(?:前后端|前端(?:和|与|、)后端|后端(?:和|与|、)前端)(?:一起|共同|说说|讲讲|给出|提供|分析|评[价估]|解释|修改|修复|协助)/.test(text)
  if (ids.length > 1 || shared || addressed || separate && execution || !proposal && needsCoordination(text) && !/如何|怎么|为什么|解释/.test(text))
    return coordinate('主持协调 · 统一交付')
  const baseline = context.routing.baseline
  const display = displayFailure(text)
  const explicit = members.filter(id => rules[id]?.include.some(example => {
    if (!match(example)) return false
    // The built-in API example is incidental when the actual defect is the
    // missing error state. Keep explicit channel-specific matches authoritative.
    return !(display && roles[id] === 'backend' && normalize(example) === '接口500' && baseline?.[id]?.include.includes(example))
  }))
  if (new Set(explicit.map(id => roles[id])).size > 1)
    return { ...clarify('多个岗位的适用示例冲突，请选人或调整分配规则。', explicit),
      choices: explicit.filter(id => !issue(id)) }
  const role = explicit.length ? roles[explicit[0]!]! : specialty(text,
    Object.values(roles).includes('review') && !Object.values(roles).includes('backend'))
  if (question && follow) {
    const targets = role ? follow.ids.filter(id => roles[id] === role && (!explicit.length || explicit.includes(id))) : follow.ids
    if (targets.length > 1) return { ...clarify('要追问哪位成员？请点名或引用一条答复。', targets),
      choices: targets.filter(id => (!follow.sources || follow.sources[id]) && !matches(rules[id]?.exclude) && !issue(id)) }
    const id = targets[0]
    if (id) {
      if (matches(rules[id]?.exclude)) return clarify('原答复人的职责已排除此问题，请点名或调整分配规则。')
      if (follow.sources && !follow.sources[id]) return clarify('该成员尚无可接续的答复，请核对原记录或点名另问。', targets)
      const result = direct(id, '接续原答复')
      return result.mode === 'direct' ? { ...result, followRound: follow.sources?.[id] } : result
    }
  }
  if (role) {
    const label = names[role] ?? '自定义职责'
    const reason = explicit.length && !matches(defaults[role]?.[0]) ? '频道示例 · ' + label
      : action && (role === 'frontend' || role === 'backend') ? label + '实现'
      : role === 'backend' && /数据库|SQL/i.test(text) ? '数据访问'
      : role === 'spec' && /规格|原型|验收条款/.test(text) ? '需求规格'
      : reasons[role] ?? label
    return pick(explicit.length ? explicit : members.filter(id => roles[id] === role), label, reason)
  }
  if (action && follow?.ids.length === 1 && /^(?:那)?(?:直接|就按(?:这个|刚才的)?(?:方案)?)?(?:改|修改|修复|实现)(?:一下|吧|了)?[!。 ]*$/.test(text) &&
      !matches(rules[follow.ids[0]!]?.exclude)) return direct(follow.ids[0]!, '重新核对执行范围')
  if (!action && /脚手架|初始化.{0,16}(?:工程|项目)/.test(text) &&
      /如何|怎么|怎样|方法|步骤|只讲|只问|介绍|说明/.test(text)) return clarify('想了解前端还是后端的搭建方法？')
  if (general) {
    if (context.defaultId && issue(context.defaultId)) return clarify(issue(context.defaultId)!, [context.defaultId])
    return { mode: 'answer', reason: '一般答复', readOnly: true }
  }
  if (!prompt.trim() && !context.images) return { ...clarify(''), idle: true }
  const last = follow?.ids.length === 1 ? follow.ids[0] : undefined
  const continuing = asksToContinue(text) || shortReply(text) || /^(?:第?\d+[项条]?|选\d+)[。!]*$/.test(text) || action
  if (last && follow?.sources?.[last] && continuing && !matches(rules[last]?.exclude)) {
    const result = direct(last, '接续当前话题')
    return result.mode === 'direct' ? { ...result, followRound: follow.sources[last] } : result
  }
  if (asksToContinue(text) && context.defaultId) {
    const id = last && follow?.sources?.[last] ? last : context.defaultId
    return { ...direct(id, '接续当前话题'), readOnly: true, followRound: follow?.sources?.[id] }
  }
  if (!text || asksToContinue(text)) return clarify('请说明希望处理的目标。')
  if (/^(?:登录|登陆)(?:失败了?|不了|出错了?)[!。?]*$/.test(text)) return clarify('点击后无反应，还是请求返回了错误？')
  return { ...clarify('待判断 · 发送时分析'), pending: true }
}

// An explicit write for the coordinator can coexist with read-only calls.
// Ambiguous restrictions still apply to everyone. Never infer a grant from a quote.
function separateMemberLimit(text: string, hostRole?: string) {
  if (!/只读/.test(text) || topicPreviewOnly(text) || /仅咨询|不要修改|只分析|只看|不(?:要|得|可|能)?写入|禁止写|不允许写|无需写|暂不写|[?？]/.test(text))
    return false
  const clauses = instructions(text)
  const limits = clauses.filter(part => part.includes('只读'))
  const rolesOnly = hostRole === 'spec' || hostRole === 'coordinator'
  if (!limits.length || !limits.every(part =>
    rolesOnly && /^(?:请|让|由)?(?:前后端|前端|后端|测试)(?:助手|成员)?(?:均|都|仅|保持)?只读/.test(part) ||
    /^(?:请|让|要求|由)?(?:其余|其他|被调用的?|受邀的?|被委派的?)(?:各位|各|所有|[一二三四五六七八九十\d]+位?)?(?:成员|助手|bot)(?:均|都|一律|仅|保持|以)?只读/i.test(part) ||
    /^(?:请|让)?每位(?:成员|助手)?只读/.test(part) && /(?:调用|委派|交给)(?:[^\n。]{1,80})/.test(text)
  ) || (text.match(/只读/g)?.length ?? 0) !== limits.length) return false
  return clauses.some(part => {
    const write = /^(?:请|由|让)?\s*(协调员|协调成员|你|spec(?:助手)?|前端(?:助手)?|后端(?:助手)?)\s*(.*)$/i.exec(part)
    if (!write || /不|别|禁止|无须|无需|是否|能否|如果|假设|举例|考虑|解释|建议|调用|委派|安排|通知/.test(write[2]!)) return false
    const who = write[1]!.toLowerCase()
    const role = who.startsWith('spec') ? 'spec' : who.startsWith('前端') ? 'frontend' : who.startsWith('后端') ? 'backend' : undefined
    return (!role || hostRole === role) && /新建|写入|落盘|修改|更新|创建|写(?:一份|规格|文件|代码)/.test(write[2]!)
  })
}

// A prohibition on updating the original checkout still applies to the speaker.
// Only an explicit request for a candidate in an isolated tree can coexist with it.
export function isolatedCandidateIntent(prompt: string) {
  const text = instructionText(prompt)
  if (topicPreviewOnly(prompt) || /[?？]|只读|(?:仅|只)(?:做|需)?(?:咨询|分析|查|看|讨论|测|验证|复测|预览|核对|验收|给出建议)|先确认|确认后|等我|如何|怎么|是否|能否|假设|举例|如果|read[- ]?only/i.test(text)) return
  if (!/(?:受管|隔离)(?:的)?(?:工作树|worktree)/i.test(text)) return
  const parts = text.split(/[,。;!\n]/).map(part => part.trim())
  const other = parts.filter(part => !/^(?:请|但|并且|且)?(?:禁止|不要|不允许|不得|不可|不|勿|不能)(?:直接)?(?:写回|写入|修改|改动|覆盖|合入|更新)(?:到)?原(?:始)?(?:工程|项目|仓库|仓|工作区|工作树)$/.test(part))
  if (other.length === parts.length) return
  const intent = operationIntent(other.join('。'))
  if (intent.readOnly ||
      other.some(part => /(?:禁止|不许|不允许|不用|无需|暂缓|停止|先停|等我|不|勿|(?<!分)别).*(?:候选|生成|实现|创建|新建|写|改|编辑|开发|执行|动手)/.test(part))) return
  if (other.some(part => /(?:受管|隔离)(?:的)?(?:工作树|worktree).{0,24}(?:生成|创建|新建|写入|实现|制作|输出).{0,20}候选/i.test(part))) return intent
}

// The UI and the dispatcher derive the same finite set from the current delivery.
// This never promotes a read-only member or extends an existing fullAccess grant.
export function channelWriteTargets(route: ProfessionalIntent, prompt: string, speaker: string, peers: string[], lookup: CapabilityQuery) {
  if (route.independent || route.retryRound || route.mode === 'answer' || route.readOnly && !route.candidatesOnly) return []
  const spec = !route.readOnly && /docs\/spec\/|规格|需求文档/i.test(prompt)
  const ids = [
    ...(spec ? [speaker] : []),
    ...(route.mode === 'coordinate' && !route.membersReadOnly ? peers : []),
  ]
  return ids.filter(id => {
    const m = lookup(id)
    return m && m.deliveryTag && !m.blocked && assignedChannelProject(m) &&
      m.permission === 'requestEdit' && m.tools.canRequestWrite && (id === speaker || m.tools.receive)
  })
}

// The channel selects a speaker. Skills own clarification, dependencies and completion.
export function channelMessage(prompt: string, selected: string[], roles: Record<string,string>,
  lookup: CapabilityQuery | undefined, context: RoutingContext): ProfessionalIntent {
  const route = selectChannelSpeaker(prompt, selected, roles, lookup, context)
  // Speaker selection is independent of the member's workspace permission.
  // Keep explicit limits and special-purpose runs separate from interactive turns.
  if (route.candidatesOnly || route.independent || route.retryRound || route.needsCapability) return route
  if (!route.membersReadOnly && operationIntent(prompt).readOnly)
    return { ...route, readOnly: true, membersReadOnly: false }
  const id = route.mode === 'coordinate' ? context.hostId : route.id ?? context.defaultId
  const member = id && lookup?.(id)
  if (!id || !member || member.blocked || !member.tools.files || !assignedChannelProject(member))
    return route
  const readOnly = member.permission === 'readOnly'
  if (route.mode === 'answer')
    return { ...route, id, mode: 'direct', reason: '默认成员接手', readOnly }
  return { ...route, readOnly }
}

function selectChannelSpeaker(prompt: string, selected: string[], roles: Record<string,string>,
  lookup: CapabilityQuery | undefined, context: RoutingContext): ProfessionalIntent {
  const ids = [...new Set(selected)]
  const route = channelDestination(prompt, ids, roles, false, lookup, context)
  const text = instructionText(prompt)
  const personal = /只(?:请|让)?你|本人(?:直接|亲自)|不(?:再)?(?:委派|转派|转交|调用|协作|协调|串联|联调)|(?:不要|禁止|无需|不许|不用|不得|请勿|不必|(?<!分|特|类|级|识)别)(?:再|分别)?(?:转|分|派|交给|调用|协作|串联|联调|协调|委派)/.test(text)
  // Refusing onward calls also overrides the independent-opinions shortcut.
  if (personal && ids.length !== 1 && (route.independent || route.mode === 'coordinate' || ids.length > 1))
    return { mode: 'answer', reason: '仅由默认成员答复', readOnly: true }
  if (route.independent || route.retryRound) return route
  const readOnly = topicPreviewOnly(text) || /只读|仅咨询|不要修改|只分析|只看/.test(text)
  const mixed = !personal && readOnly && separateMemberLimit(text, roles[context.hostId ?? ''])
  const callsMember = /调用(?:本?频道(?:中|内|的)*)?(?:其他|其余|全部|所有|各位|四个|三个)?(?:成员|助手|bot|spec|前后端|前端|后端|测试)(?!接口|服务|方法|函数|模块|系统|工具|api)/i.test(text)
  const joint = !personal && (mixed || callsMember || /串联|协作|接力|分工|协调|委派|联调|协同|交接|安排.{0,12}(?:前端|后端|助手|bot)/i.test(text))
    && !/只问|如何|怎么|为什么/.test(text)
  if (ids.length === 1 && !(ids[0] === context.hostId && !personal && (joint || route.mode === 'coordinate'))) {
    if (route.mode === 'direct') return route
    return { mode: 'direct', id: ids[0], reason: '点名直达', readOnly }
  }
  if (ids.length > 1 || joint || route.mode === 'coordinate') {
    if (isolatedCandidateIntent(prompt))
      return { mode: 'coordinate', reason: '隔离候选', readOnly: true, candidatesOnly: true }
    return { mode: 'coordinate', reason: '频道协调', readOnly: readOnly && !mixed,
      ...(mixed && { membersReadOnly: true }), homeSetup: route.homeSetup }
  }
  if (route.mode === 'clarify') return { mode: 'answer', reason: '由默认成员澄清', readOnly: true,
    ...(!route.pending ? { needsCapability: true } : {}) }
  return route
}
