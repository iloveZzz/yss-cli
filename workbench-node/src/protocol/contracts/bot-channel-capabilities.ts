import type { BotPermission } from './bot-access.js'
import { excludesRepositorySetup, scaffoldRequest } from './bot-scaffold.js'
import { instructionText, topicPreviewOnly } from './bot-matter-control.js'

/** A channel-scoped projection. Only local managers may request relative directory names. */
export interface ChannelCapability {
  assistantId: string
  role: string
  duty: string
  dedicated: boolean
  profile: string
  projectId: string | null
  primaryProjectId: string | null
  projectName: string | null
  projectSource: 'unassigned' | 'materials' | 'member' | 'channel' | 'assistant' | 'temporary'
  permission: BotPermission
  permissionReason?: string
  folderScope: 'default' | 'selected' | 'blocked'
  restrictedDirectories?: string[]
  skills: string[]
  manual: string[]
  disabled: string[]
  unavailable: { name: string; status: string }[]
  deliveryTag?: string
  selectorTag?: string
  service?: string
  host: string
  model: string | null
  vision: 'supported' | 'text_only' | 'unknown'
  guiLevel: string
  tools: { files: boolean; canRequestWrite: boolean; command: boolean; browser: boolean; preview: boolean; delegate: boolean; receive: boolean; engineering: 'owner' | 'none' }
  hostCanAssign: boolean
  busy: boolean
  blocked?: string
}

export type CapabilityQuery = (id: string) => ChannelCapability | undefined

// Decide who owns verification per clause. A later user sign-off does not cancel
// an explicit request to prepare test cases, and a role label is not an action.
function verificationRequest(text: string) {
  const declined = /(?:不要|不必|禁止|暂不|不用|无需|别|不需要|不安排|不允许|先不|不执行|不做|不跑|不进行)(?:再|让|交给|安排|进行|执行|做|独立|由|请|跑)*(?:测试|验证|复验|复测|重测|验收|实测|回归|复核)/
  const personal = /(?<!帮|替|为|代)(?:我|用户|本人)(?:自己|自行|来|负责|亲自|完成|进行|做)*(?:测试|验证|复验|复测|重测|验收|实测|回归)|(?:测试|验证|复验|复测|重测|验收|实测|回归)(?:交给|由)?(?:我|用户|本人)(?:自己|来|负责|亲自|完成|进行|做|$)/
  const clauses = text.split(/[,。;\n]/)
  const active = clauses.filter(line => !declined.test(line) && !personal.test(line))
  const testPlanning = active.some(line => /(?:测试|QA).{0,16}(?:预案|用例|必验场景|测试场景|验证计划|测试计划|测试方案|验收方案)|(?:编写|设计|整理|输出|列出|提供|给出).{0,10}测试(?:计划|方案|用例|预案|场景)/i.test(line))
  const actions = active.map(line => line
    .replace(/(?:隔离|本地|专用|临时)(?:测试|验收)(?:工程|项目|环境)/g, '')
    .replace(/(?:自己|自行|各自)(?:在本地|本地)?(?:测试|验证|验收|回归)/g, '')
    .replace(/(?:测试验收|测试|验收)助手(?=.{0,8}(?:给出|提供|列出|整理|编写|设计|输出|提前|拟定))/g, '')
    .replace(/(?:测试|验收|验证|回归)(?:方法|问题|环境|范围|方案|预案|计划|条款|边界|条件|标准|清单|用例|场景|策略|要求|规则)/g, '')
  ).join(',')
  const requested = /实测|复验|复测|重测|回归|验收|验证|(?:^|请|帮我|进行|执行|完成|安排|交给|由|并|再|和|与|及|后|[,、;])\s*测试(?!人员|给出|提供|列出|整理|编写|设计|输出|提前)|测试.{0,12}原型|原型测试/.test(actions)
  return { actions, requested, testPlanning, omitted: active.length < clauses.length }
}

/** Recognise work products rather than treating a conjunction itself as a hand-off. */
export function channelWork(prompt: string) {
  const text = instructionText(prompt)
  const explain = /^(?:请问|请解释|请介绍|解释|如何|怎么|怎样|能否|是否|为什么|什么是)|怎么用|如何用|什么区别|是什么意思|(?:怎么|如何|怎样)(?:接入|配置|构建|创建|初始化|建仓|生成)|(?:只需?|仅)(?:讲解|解释|介绍|说明|告诉我)/i.test(text)
  const multiple = /(?:多|三|3)(?:个)?(?:相互)?(?:独立(?:的)?)?仓|前后端分仓|(?:多|三)(?:个)?(?:工程|项目).{0,12}(?:独立建仓|分仓|拆仓)|(?:接入|关联|绑定)(?:多|三)(?:个)?(?:工程|项目)/i.test(text)
  const home = !explain && !excludesRepositorySetup(text) && !/(?:不要|禁止|暂不|不必|不用|无需|不允许|别)(?:再)?(?:创建|构建|新建|初始化|建仓|接入)/.test(text) &&
    /(?:创建|构建|新建|搭建|初始化|组建|组装|关联|接入|配置|建仓|绑定|引入)/.test(text) &&
    (/\bhome[- ]?(?:repo)?\b|产品\s*home/i.test(text) || multiple && /仓|工程|项目/.test(text))
  const diagnosis = !explain && /排查|核查|诊断|定位|复现|重现|分析|调查|追查/.test(text) &&
    /问题|异常|失败|错误|报错|故障|无法|缺陷|不生效|未触发/.test(text)
  const review = verificationRequest(text)
  const prototypeReview = !explain && /复核.{0,14}原型|原型复核/.test(review.actions)
  const browser = !explain && (prototypeReview || /浏览器|实测原型|原型实测|真实验证|原型验收|(?:预览|演示|打开).{0,9}原型|原型预览/.test(text)) &&
    !/(?:不要|不必|禁止|暂不|不用|无需|别)(?:再)?(?:使用|打开|用|执行)?(?:浏览器|实测|验证|验收)/.test(text)
  const prototype = !explain && /原型/.test(text) &&
    /(?:补齐|补上|补充|补|提供|创建|生成|制作|实现|编写|做|完善|修改|设计|修复|输出|交付|画).{0,15}原型|原型.{0,6}(?:设计|制作|创建|编写|修改|生成|补齐|补充|修复|完善)/.test(text) &&
    !/(?:不要|不必|禁止|暂不|不用|无需|别)(?:再)?(?:重做|修复|修改|创建|改|生成|补|做).{0,8}原型/.test(text)
  const existing = /已(?:完成|生成|交付)|当前版本|上一版|原型.{0,12}(?:版本|\.html)|\.html\b|版本\s*[\w.-]+|\bv\d+(?:\.\d+)*\b|\b[0-9a-f]{7,40}\b/i.test(text)
  const specBrief = !explain && /(?:梳理|厘清|整理|明确|澄清).{0,16}(?:需求|业务规则|验收边界|规格)/.test(text)
  const { actions } = review
  const testPlanning = !explain && review.testPlanning
  const previewOnly = topicPreviewOnly(text)
  const verify = !previewOnly && !explain && (prototypeReview || review.requested)
  const omitTest = review.omitted && !verify && !testPlanning
  const localPreview = !previewOnly && (browser || verify && /原型/.test(text)) && !/https?:\/\//i.test(text) && /原型|\.html\b|本地静态|演示.{0,12}真实验证/i.test(text)
  const scaffold = scaffoldRequest(text)
  const whole = wholeSpecDelivery(text)
  const scope = specWorkScope(text)
  const frontend = scaffold?.frontend ?? (!scope.excluded.has('frontend') && /前后端|前端|\bfrontend\b/i.test(scope.text))
  const backend = scaffold?.backend ?? (!scope.excluded.has('backend') && /后端|\bbackend\b/i.test(scope.text))
  const prototypeBySpec = prototype && (!frontend ||
    /(?:\bspec\b|产品|设计师|需求助手|规格助手).{0,16}原型|原型.{0,8}(?:后|交给|再|随后).{0,6}前端/i.test(text))
  // An already delivered frontend may be the object being tested, not a second assignee.
  const intent = implementationIntent(text)
  const verificationHandoff = verify && (whole || prototype || intent.writes('frontend') || intent.writes('backend') ||
    /(?:先|开发|完成|实现|修改|修复|交给).{0,32}(?:最后|之后|然后|完成后|随后|再).{0,12}(?:测试|验收|复验)/.test(actions) ||
    (frontend || backend) && /联调.{0,4}验收|测试验收|完成验收|交(?:付|给)测试/.test(actions))
  const verificationOnly = verify && !whole && !prototype && !home && !intent.writes('frontend') && !intent.writes('backend') &&
    !/跨(?:仓|工程|项目)|联调|协调|分别|分工|等我确认/.test(text) && !(frontend && backend) &&
    (localPreview || browser || /已有|现有|测试助手|独立验收|(?:只|仅)(?:复测|重测|复验)|(?:^|请|帮我)测试/.test(text))
  return { explain, home, scaffold, diagnosis, prototypeReview, verificationOnly, browser: !previewOnly && (browser || localPreview), localPreview,
    prototype, prototypeBySpec, existing, verify, verificationHandoff, testPlanning, specBrief, omitTest, frontend, backend }
}

export function requiredSkills(prompt: string, role: string) {
  const work = channelWork(prompt)
  if ((role === 'test' || role === 'frontend') && work.prototypeReview) return ['prototype-review']
  if (role === 'test' && work.diagnosis) return ['diagnosing-bugs']
  if (role === 'spec' && work.prototype) return ['yss-design-ui']
  if ((role === 'frontend' || role === 'backend') && requiresProjectWrite(prompt, role)) return ['implement']
  if (role === 'test' && work.verify && (work.browser || work.prototype)) return ['yss-integration-testing']
  if (role === 'spec' && /(?:写|编制|编写|创建|补齐).{0,12}(?:规格|spec\b)/i.test(instructionText(prompt))) return ['yss-build-spec']
  return []
}

function restricted(text: string) {
  return /只读|只查原因|(?:只|仅)(?:做|要求|执行)?(?:复测|重测|复验)|不(?:再)?(?:改|修改|改动|动|写入)(?:任何|业务|项目|原工程)?(?:代码|文件|工程)|别修复|不要修复|别改|不用改|不要改|不许改|只(?:查看|查询|分析|定位|核对|排查|调查|研究)|(?:禁止|不要|不得|先不|不允许|严禁)(?:直接)?(?:写入|动手|修改|改动|改代码|改文件)|\bread[- ]only\b/i.test(instructionText(text))
}

// "No backend change" is a constraint, never a request to add a backend assistant.
export function specWorkScope(prompt: string) {
  const excluded = new Set<Side>()
  // 研发 can name a department. Treat it as development only where it
  // explicitly describes delivery, leaving 研发人员、研发助手 etc. untouched.
  const text = instructionText(prompt).replace(/(前后端|前端|后端|完成|开展|进行|开始|规格|spec|不要|禁止|无需|暂不|不做|不)\s*研发(?=$|[并和及后再,;。!\s]|验收|交付|工作)/gi, '$1开发')
  const positive = text.replace(/(?:不涉及|不用|无需|不需要|不允许|不要|禁止|不|别)(?:再|继续)?(?:改动|修改|调整|开发|实现|改|动)?(?:前端|后端)(?:变更|修改|改动|开发|实现|修复)?|(?:前端|后端)(?:保持不变|无需变更|不用改|只读|不动|不改)/g, clause => {
    excluded.add(clause.includes('前端') ? 'frontend' : 'backend')
    return ''
  })
  return { text: positive, excluded }
}

// A request for a complete delivery does not identify the repositories to modify.
// Explicit ownership, a proposal or a verification-only request must remain narrower.
export function wholeSpecDelivery(prompt: string) {
  const { text } = specWorkScope(prompt)
  if (restricted(text) || !/spec|规格/i.test(text) || /前端|后端|frontend|backend|只读|只做|仅做|单仓|仅限|方案|原型设计|分析|如何|怎么|是否|为什么|请问|能否|别改|不要改|不(?:要|用)?(?:实现|开发|执行)|先不做|等我|[?？]/i.test(text)) return false
  if (/(?:调整|修改|只改|仅改|优化)(?:页面|样式|配色|布局|字号|CSS|UI\b).{0,24}(?:并|后|再|和|及)(?:完成)?(?:验收|复验|验证|实测|测试)/i.test(text)) return true
  return /(?:spec|规格)\s*(?:全部|整体|完整)?(?:做完|完成开发|实现|落地|开发).{0,30}(?:并|后|再|和|及|然后|自动)(?:完成|进行|自动)?(?:验收|复验|验证|实测|测试)/i.test(text) ||
    /(?:执行|实现|完成|交付)\s*(?:这份|此|当前|上述)?\s*(?:spec|规格).{0,24}(?:并|及|然后)(?:完成|进行)?验收/i.test(text)
}

type Side = 'frontend' | 'backend'

// Carry subjects into a shared positive instruction. A standalone prohibition
// always applies to the entire matter, even after a named clause.
export function implementationIntent(prompt: string, selectedRoles?: readonly string[]) {
  const requested = new Set<Side>()
  const scaffold = scaffoldRequest(prompt)
  if (scaffold?.frontend) requested.add('frontend')
  if (scaffold?.backend) requested.add('backend')
  if (scaffold && !scaffold.frontend && !scaffold.backend)
    for (const role of selectedRoles ?? []) if (role === 'frontend' || role === 'backend') requested.add(role)
  const { text, excluded: blocked } = specWorkScope(prompt)
  let allReadOnly = false
  // Only professional routing supplies a roster. It carries the subjects of
  // “分别修改并联调” when both engineers were selected in the composer.
  let subjects = selectedRoles?.filter((role): role is Side => role === 'frontend' || role === 'backend') ?? []
  for (const clause of text.split(/[,。;\n]|(?:同时|并且|而|以及)(?=由?(?:前端|后端))/)) {
    const named: Side[] = []
    if (/前后端|前端|\bfrontend\b/i.test(clause)) named.push('frontend')
    if (/后端|\bbackend\b/i.test(clause)) named.push('backend')
    if (named.length) subjects = named
    // The scaffold parser has already separated a side-specific exclusion from a global stop.
    if (scaffold && named.length === 1 && !scaffold[named[0]!] && restricted(clause)) {
      blocked.add(named[0]!)
      continue
    }
    if (named.length && /(?:不要|禁止|无需|不用|不必|不得|暂不|不需要|别)(?:再|让|安排|对|由)?(?:前后端|前端|后端|frontend|backend)(?:工程|代码|助手)?(?:再|进行|继续)?(?:开发|实现|修复|修改|改动)/i.test(clause)) {
      for (const id of named) blocked.add(id)
      continue
    }
    if (restricted(clause) || /(?:不|(?<!分)别|暂不|不要|禁止|无需|不用|不得)(?:再|进行|开始)?(?:开发|实现|修复)/.test(clause)) {
      if (named.length === 1 && /^(?:请|再|由|让|安排|协调|交给|仅|其中|只|\s)*(前端|后端)/.test(clause) &&
          !/所有|全程|全员|整个|一律|大家|始终/.test(clause)) blocked.add(named[0]!)
      else allReadOnly = true
      continue
    }
    const implement = /(?:开发|实现|修复|做完前后端|前后端做完|(?:做完|完成|修改|只改|仅改|只做|仅做)(?:前端|后端)|(?:前端|后端)(?:做完|修改))(?!(?:的)?(?:助手|方案|建议|意见|成本|难度|风险|影响|边界|思路|原理|细节|路径|计划|可行性|工作量))/.test(clause) &&
      !/如何|怎么|是否|能否|可否|评估|分析.{0,8}(?:开发|实现|修复)|解释|讨论|请问/.test(clause)
    // This flags the need for a personal write grant. It never supplies one.
    const edit = selectedRoles && /修改(?!后(?!端)|过|了|的|记录|历史|日志|方案|意见|建议|方法|风险|影响|步骤|条件|计划|思路)|改吧|改成|改好/.test(clause) &&
      !/如何|怎么|为什么|是否|能否|可否|如果|假设|评估|解释|讨论|请问|不要|不必|不需|无需|不用|暂不|禁止|不得|(?<!分)别改/.test(clause)
    if (implement || edit) for (const id of subjects) requested.add(id)
  }
  if (blocked.size && (!wholeSpecDelivery(text) || blocked.size > 1) && ![...requested].some(id => !blocked.has(id))) allReadOnly = true
  return { allReadOnly, writes: (side: Side) => !allReadOnly && requested.has(side) && !blocked.has(side) }
}

export function assignedChannelProject(member: ChannelCapability) {
  return !!member.primaryProjectId && !!member.projectId &&
    ['channel', 'member', 'assistant'].includes(member.projectSource)
}

export function requiresProjectWrite(prompt: string, role: string) {
  if (topicPreviewOnly(prompt)) return false
  const intent = implementationIntent(prompt)
  if (role === 'spec') {
    const text = instructionText(prompt)
    if (intent.allReadOnly || /如何|怎么|是否|能否|只读|不写入/.test(text)) return false
    return channelWork(text).prototypeBySpec || /^申请应用话题草稿/.test(text) ||
      /(?:规格|文档|草稿).{0,6}(?:写入|落盘)|写入.{0,6}(?:规格|文档|草稿)/.test(text)
  }
  if (role !== 'backend' && role !== 'frontend') return false
  const scaffold = scaffoldRequest(prompt)
  return intent.writes(role) || !!scaffold && !scaffold.frontend && !scaffold.backend && !intent.allReadOnly
}

export function requiresBrowser(work: ReturnType<typeof channelWork>, role: string) {
  return work.browser && (role === 'test' || role === 'frontend' && work.prototypeReview ||
    !work.verify && ['spec', 'frontend'].includes(role))
}

export function capabilityIssue(prompt: string, role: string, member?: ChannelCapability, delegated = false) {
  if (!member) return
  if (member.blocked) return member.blocked
  if (member.projectSource === 'unassigned' && (delegated || requiresProjectWrite(prompt, role))) return '成员未分配工程，请先为该岗位指定工程'
  if (delegated && !member.tools.receive) return '当前成员无法接收委派'
  const work = channelWork(prompt)
  const browser = requiresBrowser(work, role)
  if (!member.projectId && (work.prototype || work.localPreview) && ['spec','frontend','test'].includes(role)) return '请先绑定可用工程'
  if (requiresProjectWrite(prompt, role) && !member.projectId) return '请先绑定可用工程'
  if (member.projectId) {
    const missing = requiredSkills(prompt, role).filter(name => !member.skills.includes(name))
    if (missing.length) {
      const reason = (name: string) => member.disabled.includes(name) ? '已停用' : member.manual.includes(name) ? '仅手选'
        : member.unavailable.some(item => item.name === name) ? '来源待核对' : '未启用'
      return '本轮缺少自动技能 ' + missing.map(name => name + '（' + reason(name) + '）').join('、')
    }
    if (requiresProjectWrite(prompt, role) && member.permission === 'readOnly' && !member.tools.canRequestWrite)
      return member.permissionReason || '本轮仅允许读取，无法申请修改'
  }
  if (browser && !member.tools.browser) return '当前无法使用受控浏览器'
  if (browser && work.localPreview && !member.tools.preview) return '尚未允许本工程的本地原型预览'
}

export function capableMembers(ids: string[], role: string, prompt: string, lookup?: CapabilityQuery, delegated = false) {
  const options = ids.map(id => {
    const entry = lookup?.(id)
    const issue = delegated && entry?.hostCanAssign === false ? '主持人无权向此成员派工'
      : capabilityIssue(prompt, role, entry, delegated)
    return { id, busy: entry?.busy, issue }
  })
  const eligible = options.filter(o => !o.issue)
  const idle = eligible.filter(o => !o.busy)
  const ready = (idle.length ? idle : eligible).map(o => o.id)
  const issues = [...new Set(options.flatMap(o => o.issue ? [o.issue] : []))]
  return { ready, eligibleCount: eligible.length, reason: issues.join('；') }
}
