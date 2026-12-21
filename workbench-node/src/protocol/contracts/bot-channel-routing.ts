import { channelStatusQuestion, evidenceQuestion, workListQuestion } from './bot-channel-info.js'
import { assignedChannelProject, capableMembers, capabilityIssue, channelWork, implementationIntent, wholeSpecDelivery, requiresProjectWrite, type CapabilityQuery } from './bot-channel-capabilities.js'
import { topicPreviewOnly, instructionText, writeRestriction } from './bot-matter-control.js'

export { implementationIntent } from './bot-channel-capabilities.js'

export function explicitReadOnly(text: string): boolean {
  return implementationIntent(text).allReadOnly
}

export function phasedRepair(text: string) {
  return /先.{0,10}(?:只读|定位|排查|找原因|不要改).{0,20}(?:(?:确认|同意|批准|授权)(?:方案)?(?:后|再).{0,8}(?:修复|修好|改好|修改)|修复前等.{0,4}确认)/.test(instructionText(text)) &&
    !/全程|始终|严禁/.test(instructionText(text))
}

export function requiresRepair(text: string): boolean {
  if (phasedRepair(text)) return true
  const intent = implementationIntent(text)
  if (intent.allReadOnly) return false
  if (businessDelivery(text) || wholeSpecDelivery(instructionText(text)) || intent.writes('frontend') || intent.writes('backend')) return true
  // A request for analysis or a repair proposal does not require a code change.
  const work = instructionText(text)
    .replace(/(?:实现|修复)(?:的)?(?:影响|边界|方案|建议|成本|难度|风险|思路|原理|细节|路径|计划|可行性|工作量)/g, '')
    .replace(/(?:如何|怎么|是否需要|需不需要|可否|能否|评估|分析|说明|解释)(?:去|进行)?(?:实现|修复)/g, '')
  return /修复|修好|改好|修正|解决掉|处理好|修掉|修妥|解决.{0,16}(?:回归|复验)|实现|开发并|落地|\b(?:fix|implement)\b/i.test(work)
}

export function possibleUpgrade(text: string) {
  return /(?:能不能|可以|可否|要不要|能否|顺手|顺便).{0,14}(?:处理|改一?下|修复|修好|解决)/.test(text) &&
    !/怎么|如何|原因|只问/.test(text)
}

export function assignedWork(text: string) {
  const roles = text.match(/(?:前端|后端|测试|运维|研发|产品|设计|QA)(?:助手)?(?:请|负责|先|来)?(?:抓包|查日志|核对|排查|验证|复验|评估|编写|写|开发|实现|修复|回归|检查|提交|整理|分析)/gi) ?? []
  return roles.length >= 2
}

export function asksForAnswer(prompt: string) {
  const text = instructionText(prompt)
  return continuationQuestion(text) || !asksToContinue(text) && !needsCoordination(text) && (explanation(text) || asksForExplanation(text) ||
    /^(?:请问|为什么|什么是|如何理解)|(?:是什么意思|有什么区别|是否完成|能解释一下)[？?]?$/.test(text))
}

function explanation(text: string) {
  if (assignedWork(text) || possibleUpgrade(text)) return false
  if (/不要建事项|只告诉我|是怎么|分别用什么|(?:用|传|是|有|需要)哪些参数|原因是什么|有什么区别|有何区别|如何实现|(?:怎么|如何)(?:修复|解决|分页)|^(?:请问|请解释)|怎么区分/.test(text) &&
      !/请.{0,10}(?:修复|排查|核对|抓包)/.test(text)) return true
  if (/分头|联合|分别|一起|请.{0,16}(?:修复|修正|复验|排查|核实|核对)|持续跟踪/.test(text)) return false
  return /进展如何|进度如何|进展怎么样|什么进度|为什么|有什么区别|有何不同|差异是什么|怎么区分|有什么不同|是什么意思|如何理解|是什么含义|有何区别|^(?:请)?(?:解释|介绍|说明)/.test(text) &&
    !/分头|分别.{0,10}(?:核查|查一下|排查|办理)|请.{0,12}(?:修复|修正|复验)/.test(text)
}

export function waitsForConfirmation(text: string) {
  if (/(?:先(?:梳理|明确|核对)?(?:业务)?(?:规则|需求|方案).{0,8}确认|先确认(?:业务)?(?:规则|需求|方案)|(?:规则|需求|方案)[, ]*(?:确认|明确)后)[，,\s]*(?:再|然后|之后|才|开始|安排|由|交给|前后端)/.test(text) &&
      !/(?:无需|不用|不要|不必|不需要)(?:等|先)?确认/.test(text)) return true
  return /(?:等|待|经|由)(?:我|用户|本人)(?:先)?确认|(?:规则|需求|方案).{0,6}(?:我|用户)确认|(?:我|用户|本人)确认(?:通过|完毕)?(?:后|之后|再)/.test(text)
}

export function waitsForVerification(text: string) {
  return channelWork(text).verificationHandoff
}

// Route a standalone glossary edit as documentation work. File access still
// comes from the selected member's live project and conversation permissions.
export function glossaryUpdate(prompt: string) {
  const text = instructionText(prompt)
  return /^(?:(?:请|帮我|直接|继续|麻烦)\s*)*(?:同步|维护|完善|更新|补充|补齐|补上|修改|修订|写入)\s*(?:(?:最新|已确认|刚确认|刚才确认|项目|工程|业务|根)(?:的)?)*(?:术语表?|词汇表?|CONTEXT\.md)[。!\s]*$/i.test(text)
}

// An explicit change to a product is a delivery request even when it names
// neither the repositories nor an existing specification. This only selects
// the intake route. No text grants a write or selects another user's project.
export function businessDelivery(prompt: string) {
  if (glossaryUpdate(prompt)) return false
  const text = deliveryInstruction(prompt)
  if (!text || topicPreviewOnly(prompt) || /[?？]|[吗呢][。!\s]*$|如何|怎么|为什么|是否|能否|可否|能不能|请问|假如|假设|如果|建议|可行性|评估|分析|解释|讨论|只问|仅咨询|只读|只查|先看|方案|等我|由我确认|只(?:做|需|要)?(?:复测|验证|验收|排查)|进展|进度|做到哪|做完了|已经|已完成/.test(text)) return false
  if (/(?:不要|先不|暂不|禁止|不许|不能|不必|不需要|无需|别|不)(?:再|继续|直接)?(?:增加|新增|添加|加上|改|动|做|写|实现|开发|执行|协调|转交|委派)|只(?:请|让)?你|仅限本人/.test(text) ||
      /(?:编写|生成|创建|补充|修订|新增|修改|完善|增加|添加|加上|调整|实现).{0,10}(?:原型|规格|文档|用例|脚手架|助手|成员|频道|权限配置|计划|提醒|订阅|[Ss]pec\b)|初始化|建仓|接入工程/.test(text)) return false
  return /^[^,;。\n]{0,48}?(?:新增|增加|添加|加上|补上|改成|改为|改造|支持|实现|开发|完善|优化|修复|调整|移除|取消掉|去掉)\s*[^,;。\n]{2,}/.test(text) &&
    !/^(?:例如|示例|说明|看看|查询|查看|解释|确认|保留)|(?:新增|增加|添加|实现|支持|开发|调整|修复)(?:的|了|情况|人员|助手|进展|方式|思路|难度|成本|风险|说明|记录|哪些|什么)|(?:前端|后端)(?:助手)?(?:自己|单独)/.test(text)
}

/** A request for progress must not wake workers or change the objective. */
export function deliveryRequest(prompt: string) {
  if (businessDelivery(prompt)) return true
  // A publication veto only limits release. The original instruction is retained for the worker.
  const text = deliveryInstruction(prompt)
  return !/怎么|如何|为什么|是否|能否|可否|先不|不要|只问|仅咨询|只读|方案|等我|[?？]/.test(text) &&
    (wholeSpecDelivery(text) || /(?:做完|实现|完成|开发|修好|修复|交付).{0,32}(?:并|后|再|和|及|然后|自动)(?:完成|进行|自动)?(?:验收|复验|验证|实测|测试)/.test(text))
}

export function deliveryInstruction(prompt: string) {
  return instructionText(prompt)
    .replace(/(?:先|暂时)?(?:不要|别|不许|不得|禁止|先不|暂不|无需)(?:自动|直接)?(?:发布|上线|部署|推送)(?=$|[,。;!\s])/g, '')
    .replace(/(?:请|要)?(?:及时|持续|定期|随时)?(?:反馈|同步|汇报|报告|更新)(?:一下)?(?:工作|开发|执行)?(?:进展|进度)|(?:进展|进度)(?:请|要)?(?:及时|持续|定期|随时)?(?:反馈|同步|汇报|报告|更新)/g, '')
    .replace(/[,;。\s]+$/g, '')
}

export function asksForStatus(prompt: string) {
  if (continuationQuestion(prompt)) return true
  if (workListQuestion(instructionText(prompt)) || evidenceQuestion(instructionText(prompt))) return true
  const original = instructionText(prompt)
  const instructions = deliveryInstruction(original)
  if (businessDelivery(instructions)) return false
  const text = /做完|完成|执行|交付|开发|实现|修复|验收|推进|联调|复测|继续/.test(instructions) &&
    !/^[请]*(?:只|仅)(?:看|问|查)|[?？]|怎么|为什么|是否|能否/.test(instructions) ? instructions : original
  return /进度|进展|状态|做到哪|做完了?吗|完成了?吗|怎么样了|还差什么|还剩多少|\bstatus\b/i.test(text) &&
    !/(?:然后|同时|并且|顺便|并|再|继续|接着|恢复|立即)(?:请|帮我)?(?:执行|修复|处理|派|做|协调|分工|跟进|开发|实现|修改|推进)|(?:请|要求|安排|让).{0,10}(?:开发|实现|修复|排查|核对|回归|派工|修改)/.test(text)
}

export function asksToContinue(text: string) {
  if (continuationQuestion(text)) return false
  return /^(?:请|麻烦|帮我|请帮我)?(?:继续|接着|接续|跟进上次|回到上次|还是刚才)/.test(instructionText(text))
}

export function continuationQuestion(prompt: string) {
  const text = instructionText(prompt)
  return /^(?:请问|请|麻烦|帮我|请帮我)?(?:继续|接着|接续|恢复|跟进上次|回到上次|还是刚才)/.test(text) &&
    /[?？]|[吗么呢][。! ]*$|为什么|是否|怎么办|有何影响|如果|假如|先别|先不|不再|暂不/.test(text)
}

function asksForExplanation(text: string) {
  if (/(?:请|帮我|需要|然后|再)(?:直接|一起|分别)?(?:修复|排查|定位|改好|抓包|实现|联调|组织|协调|安排|核对)/.test(text)) return false
  return /^(?:请问|解释|介绍|说明|请解释|请介绍|请说明)|(?:是怎么|是如何|有什么区别|有何区别|分别是什么|分别是如何|如何理解)/.test(text) ||
    /(?:不要|无需|不用|不必|别)(?:再)?(?:协调|组织|安排|委派).{0,30}(?:只需|只要|仅需|解释|介绍|说明|告诉我)/.test(text)
}

export function needsCoordination(text: string): boolean {
  const work = channelWork(text)
  if (asksForExplanation(text) || (work.explain && !assignedWork(text)) || work.verificationOnly && !assignedWork(text)) return false
  if (/^(?:请)?(?:解释|说明|介绍)|^(?:请问)?(?:怎么理解|如何理解)|(?:什么含义|什么意思|是什么意思|含义是什么)/.test(text) ||
      /(?:不用|无需|不要|不必|别|禁止)(?:再)?(?:协调|组织|分工|派发|协作|安排|委派)/.test(text)) return false
  if (deliveryRequest(text)) return true
  if (work.home || work.prototypeBySpec && (work.frontend || work.backend) || (work.frontend && work.backend && /排查|解决|实现|验证|开发|协调|分工|联调|办理|修复|创建|对接/.test(text))) return true
  if (work.specBrief && (work.testPlanning || (work.frontend || work.backend) && /分析|评估|开发|实现|分工|联调/.test(text)) ||
      work.testPlanning && (work.frontend || work.backend) && /影响|开发|实现|分工|联调/.test(text)) return true
  if (waitsForConfirmation(text) || work.verificationHandoff || phasedRepair(text) || assignedWork(text) || /(?:请|帮我|让你|^)(?:协调|组织|安排)(?:大家|各方|成员|团队|前后端|多人|多个|排查|解决|核对)|等我确认.{0,24}再/.test(text)) return true
  if (/是什么意思|指的是什么|什么含义|怎么理解|含义是什么|^什么是|^(?:请)?(?:介绍|解释|说明)(?:一下)?|^如何(?:理解|使用)/.test(text)) return false
  if (!/排查|查一下|检查|查明|调查|查证|梳理|给出|汇总|核对|定位|修复|修正|修好|复验|验证|处理|联调|跟进|跟踪|追踪|关注|协助|协同|分头|分工|委派|接力|一起|分别|解决|反馈|实现|开发|完成|执行|测试|确认|对齐|改动|对比|新建事项|交付|联查|协作|配合|fix|implement|verify/i.test(text)) return false
  const roles = new Set(text.match(/前端|后端|测试|运维|研发|产品|设计|QA/gi))
  if (work.omitTest) roles.delete('测试')
  if (roles.size > 1 && /分头|一起|同时|分别|联合|排查|核对|复验|定位|修复|协助|配合/.test(text)) return true
  return /前后端|前端.{0,15}后端|后端.{0,15}前端|多(?:人|方|位|个助手|工程|仓库)|跨(?:仓|工程|项目|团队)|协作|协同|分工|联调|委派|接力|一起(?:核对|处理|检查|排查|解决)|让.{0,8}(?:复验|验证|确认|检查)|持续(?:追踪|跟踪|关注|办理|处理|跟进)|(?:跟踪|追踪|跟进)到|新建事项|\b(?:cross[- ]repo|multi[- ]agent)\b/i.test(text)
}


export interface ChannelIntent {
  mode: 'coordinate' | 'direct' | 'answer' | 'clarify'
  reason: string
  chooseMatter?: boolean
  needsCapability?: boolean
  homeSetup?: boolean
  warning?: string
  id?: string
}

export function channelRole(profile: string, duty: string) {
  const inferred = /前端/.test(duty) !== /后端/.test(duty) ? (/前端/.test(duty) ? 'frontend' : 'backend') : ''
  return profile && profile !== 'custom' ? profile : inferred || profile
}

export function routeChannel(prompt: string, recipients: string[], roles: Record<string,string>, explicitMatter = false, capability?: CapabilityQuery): ChannelIntent {
  const text = instructionText(prompt)
  const task = channelWork(text)
  if (recipients.length === 1) {
    const id = recipients[0]!
    const issue = capabilityIssue(text, roles[id] ?? 'custom', capability?.(id))
    return { mode: 'direct', id, reason: '点名直达', ...(task.home && { homeSetup: true }), ...(issue && { needsCapability: true, warning: issue }) }
  }
  if (!recipients.length && continuationQuestion(prompt)) return { mode: 'answer', reason: '仅回答，不恢复执行' }
  if (!explicitMatter && !recipients.length && channelStatusQuestion(prompt)) return { mode: 'answer', reason: '频道工程概况' }
  if (explicitMatter || recipients.length > 1 || needsCoordination(text) || writeRestriction(prompt) ||
      /另建事项|新建事项|新事项|另一个(?:问题|目标)|独立(?:目标|事项)/.test(text)) {
    if (task.home) return { mode: 'coordinate', reason: '多工程接入', homeSetup: true }
    const intent: ChannelIntent = { mode: 'coordinate', reason: explicitMatter ? '事项主持' : '协调分工' }
    if (task.prototype || task.browser) {
      const required = [...(task.prototypeBySpec ? ['spec'] : []), ...(task.verify ? ['test'] : [])]
      for (const role of required) {
        const candidates = Object.keys(roles).filter(id => roles[id] === role)
        const { ready, reason } = capableMembers(candidates, role, text, capability, true)
        if (!ready.length && reason) return { ...intent, needsCapability: true, warning: reason }
      }
    }
    return intent
  }
  if (asksForExplanation(text) || task.explain) return { mode: 'answer', reason: '问题解答' }
  const direct = (role: string, reason: string): ChannelIntent => {
    const members = Object.keys(roles).filter(id => roles[id] === role)
    const { ready, eligibleCount, reason: issue } = capableMembers(members, role, text, capability)
    if (eligibleCount > 1 && requiresProjectWrite(text, role))
      return { mode: 'clarify', reason: '有多位符合条件的成员，请点名确认修改人。' }
    if (ready.length === 1) {
      const member = capability?.(ready[0]!)
      if (member?.projectId && !assignedChannelProject(member) && requiresProjectWrite(text, role)) {
        const issue = capabilityIssue(text, role, member, true)
        return { mode: 'coordinate', reason: '跨工程修改，需核对范围', ...(issue && { warning: issue, needsCapability: true }) }
      }
      return { mode: 'direct', id: ready[0], reason }
    }
    if (ready.length > 1) return { mode: 'clarify', reason: '有多位符合条件的成员，请点名选择一位。' }
    return issue ? { mode: 'clarify', reason: issue + '。请检查成员能力或点名其他成员。', needsCapability: true }
      : { mode: 'clarify', reason: '缺少匹配的专业成员，请指定接手人。' }
  }
  if (topicPreviewOnly(text) && /规格|原型|规则试验/.test(text)) return direct('spec', '话题预览')
  if (task.diagnosis && !(task.frontend || task.backend)) return direct('test', '故障诊断')
  if (task.testPlanning && !task.verify) return direct('test', '测试预案')
  if (task.specBrief && !task.verify && !task.prototype) return direct('spec', '梳理规则')
  if (task.prototypeReview && task.frontend && !task.backend) return direct('frontend', '前端原型复核')
  if (task.verificationOnly || task.browser && task.verify && !(task.frontend || task.backend))
    return direct('test', task.browser ? '浏览器验证' : '独立测试')
  if (task.prototype && !task.frontend && !task.backend) return direct('spec', '原型交付')
  if (task.browser && /打开|演示|预览/.test(text) && /原型/.test(text) && !task.frontend) return direct('spec', '原型演示')
  const work = /(?:只查|帮我查|请查|查一下|核对|排查|验证|复验|检查|定位|修复|编写|实现|改好|整理|分析|评估|创建|构建|开发|生成|验收|预览|实测|梳理)/.test(text)
  if (work && !/(?:不要|无需|禁止|不必|不用|别)(?:再)?(?:查|排查|核对|验证|修复|修改|检查|分析)/.test(text) && !/^(?:请问|请解释|解释|怎么|如何)|是什么意思|含义是什么/.test(text)) {
    const specialists = Object.entries({ frontend: /前端|\bfrontend\b/i, backend: /后端|\bbackend\b/i, spec: /规格|需求|\bspec\b/i, test: /测试用例|测试助手|独立验收|跨仓验收|\bQA\b/i,
      review: /代码审查/, deploy: /部署助手/, maintain: /运维/ }).filter(([role,pattern]) => (role !== 'test' || !task.omitTest) && pattern.test(text))
    if (specialists.length > 1 || /跨(?:工程|项目|仓)|持续|跟进到底/.test(text)) return { mode: 'coordinate', reason: '跨专业或持续跟进' }
    if (specialists.length === 1) return direct(specialists[0]![0], '单专业直达')
  }
  return { mode: 'answer', reason: explanation(text) ? '问题解答' : '默认答复' }
}

// Used by both the channel send preview and the runtime before enabling write tools.
export function playbookIntent(raw: string) {
  const s = deliveryInstruction(raw)
  if (!s || asksForStatus(s) || /只问|如何|怎么|什么|为什么|是否|能否|可否|方案|建议|计划|先不|等我|不要执行|仅查询|解释|分析|评估|[?？]$/.test(s)) return
  if (!explicitReadOnly(s) && !/只读|仅验证|只测|(?:不|别|禁止|无需)(?:要|用|必)?(?:改|写|实现|修|开发|交付)/.test(s) &&
      (deliveryRequest(s) || /^(?:请|请帮我|帮我|直接|开始|继续|立即|自动|确认|按原计划|[，、 ])*(?:实现|修复|做完|修好|完成开发|实施|交付)|把.{1,50}(?:做完|修好|实现|交付)/.test(s))) return 'deliver'
  if (!/(?:别|禁止|不要|无需)(?:再|重新)?(?:测|验|复|实)/.test(s) &&
      /再测|复测|复验|重测|实测|执行测试|运行测试|验收一下|验证一下|^(?:请|帮我|重新|只|仅)*(?:验收|验证|测试)/.test(s)) return 'verify'
}
