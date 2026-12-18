import { channelWork, capabilityIssue, requiresProjectWrite, type CapabilityQuery } from './bot-channel-capabilities.js'
import { asksForStatus, asksToContinue, channelRole, needsCoordination, routeChannel, type ChannelIntent } from './bot-channel-routing.js'
import { instructionText, writeRestriction } from './bot-matter-control.js'

export const routingTemplates = ['channel-rnd-delivery', 'channel-release-ops', 'channel-review-qa'] as const
export const routingRevision = 1
export interface RouteExamples { include: string[]; exclude: string[] }
export interface ChannelRouting {
  enabled: boolean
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
  follow?: { ids: string[]; quoted?: boolean; sources?: Record<string, string> }
  images?: boolean
}
export interface ProfessionalIntent extends ChannelIntent {
  independent?: string[]
  candidates?: string[]
  // Only single-recipient ambiguities can be resolved from an inline choice.
  choices?: string[]
  pending?: boolean
  idle?: boolean
  followRound?: string
  readOnly?: boolean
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
  if (!routingTemplates.some(id => id === template)) return
  const examples = Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, routingExamples(role)]))
  return { enabled: true, template, revision: routingRevision, examples,
    baseline: Object.fromEntries(Object.entries(examples).map(([id, rule]) => [id, { ...rule, duty: duties[id] ?? '' }])) }
}

type Round = { id?: unknown; status?: unknown; bot?: unknown }
type ResponseSource = { assistantId?: string; contextStart?: unknown; checkout?: { projectId?: string }
  matterId?: string; delegation?: unknown; consultation?: Consultation; routingScope?: string }

export function replyTarget(rounds: Round[], contextStart?: unknown, reference?: { roundId?: unknown; kind?: unknown },
  lookup?: CapabilityQuery): RoutingContext['follow'] {
  const quoted = !!reference?.roundId
  const last = quoted ? rounds.find(r => r.id === reference?.roundId) : rounds.at(-1)
  const bot = last?.bot as ResponseSource | undefined
  const invalid = quoted ? { ids: [], quoted: true } : undefined
  if (!bot?.assistantId || bot.matterId || bot.delegation || (bot.contextStart ?? '') !== (contextStart ?? '')) return invalid
  function available(row: Round, source: ResponseSource) {
    if (!source.assistantId || !['succeeded', 'completed'].includes(String(row.status)) ||
        (source.contextStart ?? '') !== (contextStart ?? '')) return false
    const member = lookup?.(source.assistantId)
    return !lookup || !!member && !member.blocked && (member.projectId ?? '') === (source.checkout?.projectId ?? '') &&
      (!source.routingScope || source.routingScope === routingScope(member))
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
  return JSON.stringify([member?.projectId, member?.primaryProjectId, member?.permission,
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

export function requestsAction(prompt: string) {
  const text = instructionText(prompt).replace(/(?:日志|引文|示例)(?:中|里)(?:的)?[^,。\n]*/g, '')
    .replace(/(?:别|不要|无需|不用|禁止|不必|先不|不得|暂不)(?:再|直接)?(?:修改|修复|改动?|部署|回滚|提交|写入|发布|执行|推送|实现)/g, '')
  return instructions(text).some(part => {
    if (/怎么|如何|为什么|是否|能否|什么是|只读|请问|如果|假如|假设|解释|介绍|讨论|评估|建议|风险|影响|含义/.test(part)) return false
    const task = part.replace(/(?:修改|修复|部署|回滚|发布|提交|执行|实现|改动)(?:的)?(?:方法|步骤|条件|方案|意见|计划|思路|操作说明|记录|历史|日志|助手|环境|流程|原理)/g, '')
    return /(?:直接|马上|立刻|帮我|请|各自|分别)(?:在.{1,22}?)?(?:改(?!进建议)|修复|提交|部署|回滚|发布|实现|执行|写入)/.test(task) ||
      /修改|修复|改吧|改成|改好|写入|实现|开发并|提交|推送|执行|上线|部署到|回滚到|立即发布|^回滚|^部署|^发布|生成.{0,10}原型|\b(?:fix|implement|deploy)\b/i.test(task)
  })
}

function requiresJointDelivery(text: string) {
  return instructions(text).some(part => {
    const active = part.replace(/(?:不用|不要|无需|不需|不必|别|禁止)(?:再)?(?:汇总|综合|整合|联调|协调|统一|分工|跟踪|联动)/g, '')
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

function specialty(text: string, review: boolean) {
  const work = channelWork(text)
  if (work.testPlanning || /实测|冒烟|复验|测试覆盖|覆盖缺口|动态验收|验收结果|验收证据|核实.{0,6}终态|测试用例|AC.{0,4}覆盖/i.test(text)) return 'test'
  if (/业务含义|业务规则|字段.{0,8}(?:含义|意思)|验收条款|规格|需求|原型|规则偏移|交互偏移|\bspec\b/i.test(text)) return 'spec'
  if (/回滚|回退|候选制品|发布步骤|部署|发布条件|发布通道/.test(text)) return 'deploy'
  if (/线上|在线|告警|运维|运行版本|502|宕机|运行影响/.test(text)) return 'maintain'
  if (review && /代码|空指针|并发|安全漏洞|后端|前端|\b(?:pr|mr)\b/i.test(text) || /代码审查|审查代码/.test(text)) return 'review'
  if (/序列化|后端日志|SQL|数据库|接口.{0,16}(?:500|超时|异常|报错)|空指针|并发缺陷/i.test(text)) return 'backend'
  if (/页面|按钮|组件|样式|弹窗|渲染|Vue|CSS|点击|表单|交互|布局/i.test(text)) return 'frontend'
  if (/后端|接口|服务端|backend|API|Java/i.test(text)) return 'backend'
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
  const legacy = () => routeChannel(prompt, ids, roles, matter, lookup)
  if (!context.routing?.enabled) return legacy()
  const text = routingText(prompt)
  const action = requestsAction(text)
  const clarify = (reason: string, candidates?: string[]): ProfessionalIntent => ({ mode: 'clarify', reason, candidates })
  const coordinate = (reason: string): ProfessionalIntent => ({ ...routeChannel(text, ids, roles, true, lookup), reason })
  const issue = (id: string) => {
    const member = lookup?.(id)
    if (!Object.hasOwn(roles, id)) return '成员已不可用'
    if (lookup && !member) return '成员能力待核对'
    if (member && /(?:实测|实际验证|实机验收).{0,12}(?:页面|网页|浏览器)/.test(text) && !/如何|怎么|方法|步骤|无需|不必|不用/.test(text)
      && !member.tools.browser) return '请先核对受控浏览器的使用权限'
    if (context.images && member?.vision !== 'supported') return '请核对全部成员的图片接收和视觉能力'
    return capabilityIssue(text, roles[id]!, member)
  }
  const direct = (id: string, reason: string): ProfessionalIntent => {
    const member = lookup?.(id)
    const cross = member?.projectId && member.primaryProjectId && member.projectId !== member.primaryProjectId
    if (cross && (action || requiresProjectWrite(text, roles[id] ?? ''))) {
      if (ids.length) return clarify('点名成员在非主工程只读。请改为新事项核对写入范围。', ids)
      return coordinate('非主工程修改，需核对写入范围')
    }
    const blocked = issue(id)
    if (blocked) return clarify(blocked, [id])
    return { mode: 'direct', id, reason, readOnly: !action && !requiresProjectWrite(text, roles[id]!) }
  }
  if (matter || writeRestriction(prompt) || /另建事项|新建事项|新事项|另一个(?:问题|目标)|独立(?:目标|事项)/.test(text)) return legacy()
  if (channelWork(text).home && !ids.length) return coordinate('多工程接入')
  const follow = context.follow
  if (follow?.quoted && !follow.ids.length) return clarify('引用的答复已失效，请取消引用或重新选择。')
  const general = /^(?:大家好|你好|您好|谢谢|多谢|早上好|好[的啊]?|hi|hello|在吗|收到)[!。?~ ]*$|(?:本|这个|介绍.*|你们|咱们)?频道(?:能做什么|可以做什么|用途|介绍|有什么|怎么用|有哪些)|你是谁|你能做什么/i.test(text)
  const question = !!follow && !action && !general && (follow.quoted || asksAboutReply(text))
  const rules = context.routing.examples
  const match = exampleMatcher(text)
  const matches = (examples: string[] = []) => examples.some(match)
  if (ids.length === 1) {
    const id = ids[0]!
    const result = direct(id, '点名直达')
    const source = question && !matches(rules[id]?.exclude) && follow?.sources?.[id]
    return source && result.mode === 'direct' ? { ...result, followRound: source } : result
  }
  const members = Object.keys(roles).filter(id => roles[id] !== 'coordinator' && !matches(rules[id]?.exclude))
  const pick = (candidates: string[], label: string, reason = label): ProfessionalIntent => {
    const eligible = candidates.filter(id => !issue(id))
    const idle = eligible.filter(id => !lookup?.(id)?.busy)
    const ready = idle.length ? idle : eligible
    if (!ready.length) return clarify(candidates.length ? label + ' · ' + issue(candidates[0]!) : '缺少可接手的' + label + '成员', candidates)
    if (ready.length > 1) return { ...clarify(label + '有多位符合条件的成员，请点名一位。', ready),
      choices: separate ? undefined : ready }
    return direct(ready[0]!, reason)
  }
  const separate = /各自|各给|各说|各答|分别|独立(?:意见|评价|答复|回答)|两个(?:独立)?视角/.test(text) &&
    /意见|看法|观点|说说|讲讲|评[价估]|解释|答复|回答|分析|建议|点评|视角|给出|审阅|讨论/.test(text)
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
      { mode: 'direct', id: distinct[0], independent: distinct, reason: '分别答复 · 只读', readOnly: true }
  }
  const addressed = /^(?:请|让|希望|麻烦)(?:前后端|前端(?:和|与|、)后端|后端(?:和|与|、)前端)(?:一起|共同|说说|讲讲|给出|提供|分析|评[价估]|解释|修改|修复|协助)/.test(text)
  if (ids.length > 1 || shared || addressed || separate && execution || needsCoordination(text) && !/如何|怎么|为什么|解释/.test(text))
    return coordinate('主持协调 · 统一交付')
  const explicit = members.filter(id => matches(rules[id]?.include))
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
  if (general) {
    if (context.defaultId && issue(context.defaultId)) return clarify(issue(context.defaultId)!, [context.defaultId])
    return { mode: 'answer', reason: '一般答复', readOnly: true }
  }
  if (!prompt.trim() && !context.images) return { ...clarify('按专业分配'), idle: true }
  if (!text || asksToContinue(text)) return clarify('请说明问题或点名接手成员。')
  return { ...clarify('待判断 · 发送时分析'), pending: true }
}
