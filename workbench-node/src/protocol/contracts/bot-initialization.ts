import { instructionText, writeRestriction } from './bot-matter-control.js'
import { describesScaffold, requestedSides } from './bot-scaffold.js'

export const projectRoles = ['spec', 'frontend', 'backend'] as const
export type ProjectRole = typeof projectRoles[number]
export const projectLabel = { spec: 'Spec', frontend: '前端', backend: '后端' }
export interface ProjectSelection {
  roles: ProjectRole[]
  candidates: ProjectRole[]
  ambiguous?: boolean
}
export interface InitializationChoice {
  role: ProjectRole
  directory: string
}
export interface InitializationInput {
  targets: InitializationChoice[]
  backend: 'ddd7' | 'ddd' | 'mvc'
  basePackage: string
  groupId: string
}
export interface InitializationRow extends InitializationChoice {
  operation: 'init' | 'attach' | 'scaffoldFrontend' | 'scaffoldDdd7' | 'scaffoldDdd' | 'scaffoldMvc' | 'reuse' | 'directories'
  count: number
  directories: string[]
  existing?: number
  retained?: string[]
  additions?: string[]
  detail?: string
  issue?: string
  waiting?: boolean
  receiptUnknown?: boolean
  jobId?: string
  done?: boolean
}
export interface InitializationView {
  id: string
  root: string
  status: 'preview' | 'running' | 'completed' | 'blocked'
  input: InitializationInput
  rows: InitializationRow[]
}

const roleOf = (name: string): ProjectRole => /spec|规格/i.test(name) ? 'spec' : name === '前端' ? 'frontend' : 'backend'
function selection(source: string) {
  const limits = source.replace(/(?:禁止|不要|不用|不必|无需|不需要|不允许|不得|别|不)(?:再|自动|手动)?\s*(?:(?:git\s+init|提交|推送|联网|安装依赖|建仓|分仓|拆仓|新建仓库)[、和或\s]*)+/gi, '')
  const { text, excluded } = requestedSides(limits)
  const restricted = text.replace(/(?:先不|暂不|不要|别|无需|不用|不必|禁止|不得|不需要|不)(?:再)?(?:动|改|改动|修改|创建|初始化|建|碰)?(?:现有|已有|原有)?(?:的)?\s*(?:前后端|两端|前端[和与、]后端)(?:工程|项目)?/g,
    () => { excluded.add('frontend'); excluded.add('backend'); return '' })
  const positive = restricted.replace(/(?:不要|不用|不必|无需|不需要|先不|暂不|别|不做)(?:再)?(?:做|建|搭|改|修改|创建|初始化)?\s*(spec|规格|前端|后端|服务端)(?:子?工程|项目|脚手架)?|(spec|规格|前端|后端|服务端)(?:子?工程|项目)?(?:暂时|这次)?(?:不用|不要|不必|无需|不需要|先不|暂不|不做)/gi,
    (_, a, b) => { excluded.add(roleOf(a || b)); return '' })
  const candidates = projectRoles.filter(role => !excluded.has(role))
  const roles = candidates.filter(role => role === 'spec' ? /(?:\bspec\b|规格)/i.test(positive)
    : role === 'frontend' ? /前端|前后端|两端|全栈|frontend|\bvue\b|vite/i.test(positive)
      : /后端|两端|全栈|服务端|backend|\bjava\b|spring\s*boot/i.test(positive))
  return { positive, candidates, roles }
}

// Only an exact, self-contained request has a known write scope before the
// message is sent. Suggestions, short answers and quoted text cannot match.
export function explicitSpecDirectory(prompt: string) {
  const text = prompt.trim()
  const command = text.match(/^yss init --root ([a-zA-Z0-9_-][\w-]{0,79}) --profile spec --installation project$/)
  const request = text.match(/^(?:请)?(?:由)?工作台在(?:当前工程下的?)?\s*([a-zA-Z0-9_-][\w-]{0,79})\s*(?:目录)?(?:新建|初始化)\s*Spec\s*(?:子?工程|项目)[。!！]?$/i)
  return command?.[1] ?? request?.[1]
}

// Recognition never grants permission. Only a local workbench action may start a job.
export function standardInitialization(prompt: string): ProjectSelection | undefined {
  if (explicitSpecDirectory(prompt)) return { roles: ['spec'], candidates: [...projectRoles] }
  const [original, ...answers] = prompt.split(/\n补充[：:]/)
  const raw = instructionText(original!)
  const { positive, candidates, roles } = selection(raw)
  const text = positive.replace(/(?:等|待)(?:我|用户|本人)(?:先|的)?(?:确认|批准|同意|授权)再(?:做|执行|建)?/g, '')
  if (!candidates.length || writeRestriction(positive) || describesScaffold(text) ||
      /有没有|有无|能不能|可不可以|几个|哪些|为什么|哪种|只列|是否|建议|报错|只许|只能由|取消|不准|暂缓|不动手|禁止|仅允许|不建|不做|不执行|日志|引文|示例|模拟|演示|已有.{0,6}(?:项目|工程)需要/.test(text) ||
      /工程师|数据库|数据表|依赖包|迁出|搬迁|新事项|仅由|只让|只请|亲自|联调|组织|分工|安排|协调员|开发|启动|跑起来|构建验证|打包|验收|测试|运行|部署|发布|安装依赖|三仓|独立仓|仓库|建仓|换绑|迁移|提交|推送|home\b|react|angular|python|node\.?js|golang|静态网页|html|接口|页面|业务功能|需求文档|规格文档|原型/i.test(text)) return
  if (/(?:初始化|搭建|生成|创建)(?:一个)?(?:工作区|数据|配置|目录结构|模块|组件|表单|环境)/.test(text)) return
  const target = /脚手架|工程|项目|应用/.test(text)
  if (!/初始化|搭建|脚手架|项目骨架|工程骨架|(?:建|生成|补|加|需要)[^,。;\n]{0,38}(?:工程|项目|应用)|(?:工程|项目|应用).{0,10}(?:建好|都建)|都建好|补齐/.test(text)) return
  const verb = /初始化|新建|创建|生成|构建|搭建|搭好|建好|建立|建(?:个|一|两|三|前|后|全)|补(?:齐|充|建|个|一)|(?:还)?需要|再加|加个|一起建|都建/.test(text)
  if (!verb || !target && !(roles.length && /初始化|都建好|补齐/.test(text))) return
  if (/编写|写一|撰写|整理|起草|分析|研究|计划|方案|命令|修复|优化|重构/.test(text)) return
  let result: ProjectSelection = { roles, candidates }
  for (const answer of answers) {
    const next = initializationReply(answer, result.candidates)
    if (!next) return
    result = next
  }
  return result
}

export function initializationReply(value: string, choices: ProjectRole[]): ProjectSelection | undefined {
  const text = value.normalize('NFKC').trim().replace(/[。!\s]+$/g, '')
  if (/^(?:(?:两个|两项|三个|三项)?都(?:要|做|需要|建好)|一起)$/.test(text)) {
    const ambiguous = /^两/.test(text) && choices.length !== 2 || /^三/.test(text) && choices.length !== 3
    return { candidates: choices, roles: ambiguous ? [] : choices, ambiguous }
  }
  const { positive, candidates, roles } = selection(text)
  if (!roles.length || roles.some(role => !choices.includes(role)) ||
      positive.replace(/只要|仅要|只做|先做|我要|选择|就要|一起|都要|就好|就行|spec|规格|前后端|前端|后端|服务端|两端|项目|子?工程|应用|脚手架|frontend|backend|[和与加及、+,，\s]/gi, '')) return
  return { roles, candidates: choices.filter(role => candidates.includes(role)) }
}
