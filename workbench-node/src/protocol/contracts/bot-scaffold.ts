import { instructionText } from './bot-matter-control.js'

// A constraint on packaging, the network or repository creation is not a
// refusal to initialise the application. Never remove it from the actual task.
export function excludesRepositorySetup(text: string) {
  return /(?:不要|不必|禁止|不得|暂不|不用|无需|不允许|不需要|先不|别|不)(?:再|擅自|自动)?(?:(?:创建|构建|新建|初始化|建|接入|绑定|配置|拆成)?(?:三仓|多仓|仓库|新仓|分仓|仓\b|home\b)|建仓|分仓)/i.test(text)
}

const front = /前端|前后端|两端|全栈|frontend|vue|vite|react|angular|静态网页|静态网站|html/i
const back = /后端|两端|全栈|服务端|backend|java(?!script)|spring\s*boot/i
const secondaryLimit = /(?:不要|禁止|无需|不用|不必|不得|不需要|不允许|先不|暂不|别|不)(?:再|擅自|自动)?(?:联网|访问网络|上网|安装(?:任何|新)?依赖|安装包|下载依赖|(?:运行|执行)?(?:测试|验证|验收)|(?:删除|覆盖)(?:已有|现有|原有)?文件|提交|推送|发布|部署|建仓|分仓|(?:创建|构建|新建|初始化|建|接入|绑定|配置|拆成)?(?:三仓|多仓|仓库|新仓|home\b))/gi
const restrictSide = /(?:(?:不要|不用|不必|无需|不需要|先不|暂不|别|不做)(?:再)?(?:做|建|搭|改|修改|创建|初始化)?\s*(前端|后端|服务端)|(前端|后端|服务端)(?:暂时|这次)?(?:不用|不要|不必|无需|不需要|先不|暂不|不做)(?:做|建|搭|改|修改|创建|初始化)?)(?:工程|应用|项目|脚手架)?(?:了|代码)?(?=\s*[,。;!\n]|$)/g

export function requestedSides(raw: string) {
  const excluded = new Set<string>()
  const text = raw.replace(restrictSide, (_, before, after) => {
    excluded.add((before || after) === '前端' ? 'frontend' : 'backend')
    return ''
  }).replace(secondaryLimit, '')
  return { excluded, text }
}

// A request to explain, estimate or wait for permission never initiates generation.
export function describesScaffold(text: string) {
  const deferred = /(?:等|待|经|由|征求)(?:我|用户|本人)(?:先|的)?(?:确认|批准|同意|授权)|(?:确认|批准|同意|授权)(?:通过|完毕)?(?:后|再)|暂缓|暂停|停写|停止|只读|先不|暂时?不|不要|不用|禁止|无需|不必|不需要|不得|不允许|不许|不能|(?<!分)别(?:动手|搭|建|生成|写|创建|初始化)|不(?:生成|写入|创建|执行|初始化|落盘)/
  const inquiry = /如何|怎么|怎样|什么|请问|想问|是否|可以吗|能否|如果|假如|举例|解释|讨论|了解|只(?:问|讲|说|看)|讲一下|方法|步骤|可行性|注意事项|报错|失败|问题|日志|需要(?:多少|多久|哪些)|\?/
  const guidance = /(?:只|仅|先)(?:演示|分析|展示|评估|模拟|列出)|(?:流程|风险|成本|说明|命令|示例|例子)(?:是|为|$|[。!,;\n])/
  const proposal = /(?:提供|给出|给我|来个|列出|设计|评估|讨论|规划|只要|只给|先给|先出|只需|仅需|仅做|先做|只做)[^,。;\n]{0,36}(?:方案|计划|清单|建议|示例|例子|命令)|(?:脚手架|工程|项目)(?:搭建|初始化|创建)?的?(?:方案|计划|示例|例子|命令)(?=[,。;!]|$)|(?:请|给|提|什么|有何|看看|你的|只要|提供)(?:点|出|一些)?建议|建议[?。!]?$/
  return deferred.test(text) || inquiry.test(text) || guidance.test(text) || proposal.test(text)
}

/** Identify the requested deliverable, never a grant or a repository operation. */
export function scaffoldRequest(prompt: string) {
  const raw = instructionText(prompt)
  if (!/脚手架|项目骨架|工程骨架|(?:初始化|新建|搭建|构建|创建|[搭建]一(?:个|套)).{0,24}(?:工程|项目|应用|前端|后端|Vue|Vite|Spring)|生成(?:一个|一套)?(?:可运行的?)?(?:前后端|全栈|.{0,24}(?:应用|工程|项目))(?=[,。;\s]|$)/i.test(raw)) return
  const { excluded, text } = requestedSides(raw)
  if (!/初始化|新建|创建|生成|构建|搭(?:好|建|起)?|建立|建一(?:个|套)|起一个|做一套/.test(text) ||
      describesScaffold(text)) return
  const frontend = !excluded.has('frontend') && front.test(text)
  const backend = !excluded.has('backend') && back.test(text)
  // A prohibition alone never implicitly selects the other engineer.
  if (excluded.size && !frontend && !backend) return
  return { frontend, backend }
}

/** The client preview and the persisted request must use the same wording. */
export function supplementText(original: string, answer: string, scaffold: boolean) {
  if (!answer) return original
  const side = scaffold && scaffoldAnswer(answer)
  const description = side === 'both' ? '前后端一起' : side === 'frontend' ? '前端应用' : side === 'backend' ? '后端应用' : ''
  const suffix = description && !/前端|后端|两端/.test(answer) ? '（' + description + '）' : ''
  return original + '\n补充：' + answer + suffix
}

// Only self-contained choices may attach a new composer message to a pending
// question. Preserve the user's full constraints in supplementText. Bare role
// names cannot take a numeric suffix: “前端500” is a new diagnostic question.
export function scaffoldAnswer(input: string) {
  const text = input.normalize('NFKC').trim().replace(/[。! ]+$/, '')
    .replace(secondaryLimit, '').replace(/[,;\s]+$/, '')
  if (/^(?:(?:两个|两边|两端|前后端)?都(?:要|做|需要)|(?:全栈|两边|两端|前后端|前端[和与、]后端|后端[和与、]前端)(?:一起|,?\s*(?:两边)?都(?:要|做|需要))?|一起)$/.test(text))
    return 'both'

  const { excluded, text: included } = requestedSides(text)
  const choice = included.replace(/^[,;\s]+|[,;\s]+$/g, '').replace(/^(?:只做|只要|仅做|仅|就做|先做|我要|选|做|用|就)\s*/, '')
    .replace(/(?:就行|就好)$/, '')
  const parts = choice.replace(/spring\s*boot/ig, 'springboot').replace(/(?:,\s*|\s+)用/g, ',')
    .replace(/(vue|vite|react|java|springboot|node\.js)\s+(?=\d)/ig, '$1')
    .replace(/(java|springboot|vue|vite|react)(?=前端|后端)/ig, '$1 ')
    .split(/[,\s+]+/).filter(Boolean)
  let role: 'frontend' | 'backend' | undefined
  for (const part of parts) {
    const side = /^(?:前端(?:应用|工程|页面)?|(?:vue|vite|react)(?:\d{1,2}(?:\.\d+)*)?|html|js)$/i.test(part) ? 'frontend'
      : /^(?:后端(?:应用|服务|工程)?|(?:java|springboot|node\.js)(?:\d{1,2}(?:\.\d+)*)?)$/i.test(part) ? 'backend' : undefined
    if (!side || excluded.has(side) || role && role !== side) return
    role = side
  }
  return role
}
