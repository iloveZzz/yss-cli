// Only a whole, unaddressed configuration question can bypass dispatch. If any
// clause needs judgment, the Bot receives the complete original message.
export type ChannelInfoTopic = 'counts' | 'projects' | 'products' | 'members' | 'purpose' | 'roles' | 'home' | 'registerHome'
  | 'default' | 'coordinator' | 'main' | 'backend' | 'frontend' | 'spec' | 'test' | 'deploy' | 'maintain' | 'review'
export interface ChannelAnswer {
  id: string
  createdAt: string
  prompt: string
  topics: ChannelInfoTopic[]
  countSubjects?: ChannelInfoTopic[]
  answer: string
  channelVersion: number
  partial: boolean
  productSource: boolean
  homeDraft?: ChannelHomeDraft
}
export interface ChannelHomeDraft {
  name?: string
  projects: Partial<Record<'spec' | 'backend' | 'frontend', string>>
}
export interface ChannelQuestion {
  requestId: string
  version: number
  channelVersion: number
  draftVersion: number
  prompt: string
  followId?: string
}

const roleNames: Record<string, ChannelInfoTopic> = {
  后端: 'backend', java后端: 'backend', backend: 'backend', 前端: 'frontend', frontend: 'frontend',
  测试: 'test', 验收: 'test', 测试验收: 'test', qa: 'test', 需求: 'spec', 规格: 'spec', spec: 'spec',
  部署: 'deploy', 发布: 'deploy', 运维: 'maintain', 代码审查: 'review', 审查: 'review',
}

// Only a complete Home question or a request to review registration can stay
// local. A mixed task, a negation or an instruction to edit files goes to routing.
function homeTopic(text: string): ChannelInfoTopic | undefined {
  const value = text.replace(/^(?:请问|麻烦|请)?(?:帮我)?(?:查一下|看看|核对一下)?/, '')
    .replace(/^(?:本频道|这个频道|我们)?的?(?:目前|现在|当前)?在?(?:spec(?:仓库|工程|仓)?(?:中|里|的)?)?(?:目前|现在|当前)?/, '')
    .replace(/home[-_]?repo(?:sitory)?|产品home|仓库地图/g, 'home')
    .replace(/(?:所有|全部)?(?:工程|项目|仓库)?\(?前(?:端)?[、,和与]?后端\)?(?:工程|项目|仓库)?/g, '三仓')
  if (/^(?:需要|那就)?(?:把|将)?(?:(?:所有|全部)?(?:三仓|工程|项目|仓库))?(?:登记|接入|绑定|补登|补齐)(?:到|进)?(?:spec的?)?(?:所有|全部)?(?:三仓|工程|项目|仓库)?home(?:里|中)?$/.test(value) ||
      /^(?:需要)?home(?:里|中)?(?:登记|接入|绑定)(?:所有|全部)?(?:工程|仓库|项目|三仓)$/.test(value)) return 'registerHome'
  if (/^(?:(?:有无|有没有|是否|是不是|有|已|已经)?(?:已|已经)?(?:登记|注册|接入|配置|绑定)了?过?home|home(?:目前|现在|当前)?(?:有无|有没有|是否|已|已经|有)?(?:登记|注册|接入|配置|绑定)了?过?|(?:有没有|有无|是否有|有)home|home(?:登记|绑定)?(?:状态|情况))(?:了|好)?(?:吗|嘛|么|没|没有|呢)?$/.test(value)) return 'home'
}

function topic(clause: string): ChannelInfoTopic | undefined {
  // Do not turn an imperative task or an unrelated follow-up into a lookup.
  if (/^(?:请|请帮我|帮我|麻烦)(?:分工|协调|主持|负责)/.test(clause)) return
  const scoped = /频道|群聊|本群|这个群|你们/.test(clause)
  const text = clause.replace(/^(?:请问|麻烦|请|能否|可以)?(?:帮我|给我)?(?:查一下|查询|看看|看一下|告诉我|列出|列一下|统计一下|统计|介绍一下|介绍|说一下|说说)?/, '')
    .replace(/^(?:那么|那)?(?:目前|当前|现在|这里|我们|咱们)?的?(?:我们这个|咱们这个|这个|当前|本|该|咱们的|我们的)?(?:频道|群聊|群)(?:里|内|中)?的?/, '')
    .replace(/^(?:(?:现在|当前|目前|这里)的?)?(?:一共|共计|总共|总计|共|都)?(?:绑定(?!关系)|关联|分配|接入|配置|登记|加入|包括|包含|还有|已绑定)?(?:了|着)?/, '')
    .replace(/(?:吗|呢|呀|啊|吧)?$/, '')
    .replace(/^(?:你们|我们|咱们)的?/, '')
    .replace(/^(?:所有|全部)(?=项目|工程|仓库|成员|助手|机器人|bots?)/, '')
    .replace(/^(?:有|是)?哪几(?:个|位|名)/, '有哪些')
    .replace(/^(工程|项目|仓库|产品|助手|成员|机器人|bots?)数(?=$|是多少)/, '$1数量')
  if (/^(?:(?:有|是)?(?:哪些|什么)产品|产品(?:都有|有|是)?(?:哪些|什么|清单|列表|名称|名字)|产品叫什么)$/.test(text) ||
      text === '产品' && /列|查|看看|介绍/.test(clause)) return 'products'
  if (/^(?:项目|工程|仓库)$/.test(text) && /列|查|看看|介绍/.test(clause)) return 'projects'
  if (/^(?:成员|助手|机器人|bots?)$/.test(text) && /列|查|看看|介绍/.test(clause)) return 'members'
  if (/^(?:(?:这些|每个|各个)?(?:项目|工程|仓库))?(?:分别|各自|各|都)?(?:是由?|由)?谁(?:在)?负责(?:的)?$/.test(text) ||
      /^(?:每个|各个|各|这些)?(?:项目|工程|仓库)的?(?:负责人|负责成员)(?:分别|各)?(?:是谁|有哪些)$/.test(text)) return 'roles'
  if (/^(?:分别|各自|都)(?:绑定|分配)了?(?:哪些|哪个|什么)(?:项目|工程|仓库)$/.test(clause)) return 'roles'
  if (/^(?:有|是)?(?:多少|几)(?:个|位|名|人)?(?:产品|项目|工程|仓库|成员|助手|机器人|bots?|人)$/.test(text) ||
    /^(?:产品|项目|工程|仓库|成员|助手|机器人|bots?)(?:各|分别|一共|总共|都)?(?:的)?(?:数目|总数|数量|人数)?(?:有|是)?(?:多少|几)(?:个|位|名|人)?$/.test(text) ||
    /^(?:产品|项目|工程|仓库|成员|助手|机器人|bots?)(?:的)?(?:数目|总数|数量|人数)$/.test(text) ||
    /^(?:有)?(?:多少人|几人)$/.test(text)) return 'counts'
  if (/^(?:(?:有|是)?(?:哪些|什么)(?:项目|工程|仓库)|(?:项目|工程|仓库)(?:都有|有|是)?(?:哪些|什么|清单|列表|名称|有哪些)|(?:主工程和)?成员(?:的)?(?:工程|项目))$/.test(text)) return 'projects'
  if (/^(?:(?:有|是)?(?:哪些|什么)(?:成员|助手|机器人|bots?)|(?:成员|助手|机器人|bots?)(?:都有|有|是)?(?:哪些|谁|哪几位|名单|列表|清单|名字)|(?:都有|有)?谁|名单|成员|成员都有谁)$/.test(text)) return 'members'
  if (scoped && (/^(?:用途|目标|介绍|简介|说明|名称|名字|功能|定位|概况|信息|职责)(?:(?:有|是)什么|有哪些)?$|^(?:是)?(?:用来|主要|可以|能)?(?:做|干|负责)什么(?:用)?(?:的)?$|^(?:叫什么|叫什么名字|怎么用)$/.test(text) ||
    (!text && /介绍|说说|看看/.test(clause)))) return 'purpose'
  if (/^(?:默认(?:答复|回复|回答)(?:助手|人|者)?(?:是谁|是哪位|是哪个bot)?|谁(?:是|来)?默认(?:答复|回复|回答)(?:助手|人|者)?)$/.test(text)) return 'default'
  if (/^(?:(?:新事项|频道)?(?:协调员|主持人)(?:是谁|是哪位)?|谁(?:是|负责|来)(?:协调员|主持人|协调|主持))$/.test(text)) return 'coordinator'
  if (/^(?:主工程|主项目|主仓库)(?:是哪个|是什么|叫什么|是哪个工程)?$/.test(text)) return 'main'
  if (/^(?:(?:成员|助手|bots?|大家|他们|(?:每个|各)(?:成员|助手|bot|机器人))(?:的)?){0,1}(?:(?:分别|各自)?(?:由谁负责|谁负责)|分工|职责分工|(?:项目|工程)?绑定关系|工程分配|岗位分工|如何分工|怎么分工|是怎么分工的|(?:分别|各自|都|各)?(?:负责|绑定|对应|分配)(?:了)?(?:什么|哪些|哪个|哪几个)(?:项目|工程|仓库|工作)?|谁负责什么)(?:是什么|有哪些)?$/.test(text)) return 'roles'
  const role = /^(?:谁(?:来|是)?负责|谁是|哪个(?:bot|助手)负责)(.+?)(?:开发|研发|工程|项目|助手)?$/.exec(text)
    ?? /^(.+?)(?:开发|研发|工程|项目|助手)?(?:是?由?谁负责的?|的?负责人是谁|是谁|归谁|绑定了?哪个工程)$/.exec(text)
  const key = role?.[1]
  return key && Object.hasOwn(roleNames, key) ? roleNames[key] : undefined
}

// Carry the subject of a count, never its old values. A short follow-up must
// refer to the latest visible receipt checked by both composer and service.
function subjects(text: string): ChannelInfoTopic[] {
  const result: ChannelInfoTopic[] = []
  if (/产品/.test(text)) result.push('products')
  if (/项目|工程|仓库/.test(text)) result.push('projects')
  if (/助手|成员|bots?|机器人|人/.test(text)) result.push('members')
  return result
}

const askNames = /^(?:那|请问|请)?(?:帮我)?(?:分别|各自|都)?(?:叫什么(?:名字)?|有哪些|是哪(?:些|几个|几位)|是谁|列出(?:来|名称|名字|名单)|列一下|都有谁)(?:呢)?$/

export function channelInfoQuery(prompt: string, prior?: Pick<ChannelAnswer, 'id' | 'topics' | 'prompt' | 'countSubjects'>):
  Pick<ChannelAnswer, 'topics' | 'countSubjects'> & { followId?: string } | undefined {
  if (!prompt || prompt.length > 256 || /[\p{Cc}]/u.test(prompt.replace(/[\t\n\r]/g, ''))) return
  const text = prompt.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[?!.。~]+$/, '')
  const home = homeTopic(text)
  if (home) return { topics: [home], followId: undefined }
  if (prior?.topics.includes('home') && /^(?:需要|请|帮我|那就|请帮我|现在)?(?:登记|接入|绑定|补登)(?:一下|吧|上|起来)?$/.test(text))
    return { topics: ['registerHome'] as ChannelInfoTopic[], followId: prior.id }
  if (prior && /^(?:(?:那|那么)?(?:现在|目前|当前|最新)(?:呢|的呢)|再查一次|重新统计一下)$/.test(text))
    return { topics: prior.topics, followId: prior.id, countSubjects: prior.countSubjects }
  if (prior && askNames.test(text)) {
    const lists = prior.topics.filter(t => t === 'members' || t === 'projects' || t === 'products')
    const names = lists.length ? lists : prior.topics.includes('counts')
      ? prior.countSubjects ?? subjects(prior.prompt.normalize('NFKC').toLowerCase()) : []
    if (names.length) return { topics: names, followId: prior.id }
  }
  const topics = new Set<ChannelInfoTopic>()
  // Expand shared predicates (“项目和助手各有几个”) before classifying each clause.
  const clauses = text.replace(/^(?:请问|麻烦问一下|你好)[,、]/, '')
    .replace(/(产品|项目|工程|仓库|助手|成员|bots?|机器人)(?:和|与|、)(产品|助手|成员|bots?|机器人|项目|工程|仓库)(?:各|分别)?有(多少|几)(?:个|位|名)?/g, '$1有$3个,$2有$3个')
    .replace(/(项目|工程|仓库|助手|成员|bots?|机器人)(?:和|与|、)(助手|成员|bots?|机器人|项目|工程|仓库)(?:都|分别)?有哪些/g, '有哪些$1,有哪些$2')
    .replace(/(?:有哪些|列出|列一下|介绍一下|介绍)(?:本频道的?|当前频道的?)?(产品|项目|工程|仓库|助手|成员|bots?|机器人)(?:和|与|、)(产品|助手|成员|bots?|机器人|项目|工程|仓库)/g, '有哪些$1,有哪些$2')
    .replace(/(前端|后端|测试|验收|规格|需求)(?:和|与|、)(前端|后端|测试|验收|规格|需求)(?:分别|各)?(?:是?由?谁负责的?|负责人是谁)/g, '$1谁负责,$2谁负责')
    .replace(/((?:有)?(?:几|多少)(?:个|名|位)?)(项目|工程|仓库|助手|成员|bots?|机器人)(?:和|与|、)(助手|成员|bots?|机器人|项目|工程|仓库)/g, '$1$2,$1$3')
    .replace(/(产品|项目|工程|仓库|助手|成员|bots?|机器人)(?=(?:有)?(?:哪些|哪几[个位名])(?:产品|项目|工程|仓库|助手|成员|bots?|机器人))/g, '$1,')
    .replace(/(项目|工程|仓库|助手|成员|bots?|机器人)(?=(?:有)?(?:几|多少)(?:个|名|位)?(?:项目|工程|仓库|助手|成员|bots?|机器人))/g, '$1,')
    .split(/[,?。;!、]|以及|还有|和|与/)
  for (const part of clauses) {
    if (!part) continue
    if (topics.has('counts') && askNames.test(part)) {
      for (const subject of subjects(text)) topics.add(subject)
      continue
    }
    const item = topic(part)
    if (!item) return
    topics.add(item)
  }
  if (topics.size) return { topics: [...topics], followId: undefined, countSubjects: topics.has('counts') ? subjects(text) : undefined }
}

// A risk assessment is a question even when it mentions “联调”. Every other
// clause must also be a plain question, never an instruction to coordinate.
/** Whole-clause match. A following execution instruction must still be routed as work. */
export function workListQuestion(prompt: string) {
  const text = prompt.normalize('NFKC').replace(/\s+/g, '').replace(/[?。!]+$/, '')
  return /^(?:请问|请|帮我|麻烦)?(?:查一下|查查|列出|列一下|看看|看一下|告诉我|汇报一下)?(?:我们|咱们|我|本频道|这个频道)?(?:现在|目前|当前|今天|还有|接下来)?(?:我们)?(?:还|都)?(?:有哪些|有什么|有哪些未完的|剩下哪些|还剩哪些|哪些|所有|全部)?(?:事情|事|待办事项|待办|任务|工作|事项|需求)(?:还|需要|要|没有|没|未|可以|待|正在|的)*(?:做|处理|办|完成|推进|跟进|进行中|列表|清单|有哪些|有什么|进展|进度|状态)?(?:呢|了|吗)?$/.test(text)
}

export function evidenceQuestion(prompt: string) {
  return /哪(?:一|个)?版(?:本)?(?:上)?(?:测|验)|测过(?:吗|了|的|没有|什么)|(?:上次|此前|历史).{0,12}(?:实测|测试|验证|验收)|(?:查看|查一下|查|看看|列出)(?:已有|原始|现有)?(?:实测|证据|验收记录|验证记录)|(?:实测|验证|测试|验收)(?:结果|记录|依据|过吗)/.test(prompt) &&
    !/(?:再测|重测|重新验证|重新运行|复测|复验|修好|修复|实现并|开发并|并验收)/.test(prompt)
}

export function channelStatusQuestion(prompt: string) {
  if (workListQuestion(prompt) || evidenceQuestion(prompt)) return true
  if (!prompt || prompt.length > 256) return false
  let status = false
  for (const clause of prompt.normalize('NFKC').toLowerCase().replace(/\s+/g, '').split(/[,?。;!、]/)) {
    if (!clause) continue
    if (/^(?:请问|请|帮我|请帮我)?(?:分析一下|分析|看看|评估一下|评估|查一下)?(?:目前|当前|现在)?(?:(?:这个|本|该)?频道(?:里|内|的)?)?(?:各个|各|所有|全部|这几个)?(?:项目工程|工程|项目|仓库|前后端|后端|前端|三仓|规格|需求|spec)(?:工程|项目|联调|集成)?(?:的|目前|现在|都|分别|是|有|什么|哪些|怎样|怎么样|如何){0,5}(?:状态|情况|进展|进度|风险|隐患|阻塞点|就绪)(?:如何|怎么样|是什么|有哪些|大吗|吗|了吗|了|呢)?$/.test(clause)) {
      status = true
    } else if (!channelInfoQuery(clause)) return false
  }
  return status
}

export function plainChannelDraft(draft: {
  assistantId?: unknown; needsRecipient?: unknown; reference?: unknown; replyMatterId?: unknown
  newMatter?: unknown; continuation?: unknown; intakeId?: unknown; recipientIds?: unknown
  composerReferences?: unknown; images?: unknown; expectedDelivery?: unknown
}) {
  return !draft.assistantId && !draft.needsRecipient && !draft.reference && !draft.replyMatterId &&
    !draft.newMatter && !draft.continuation && !draft.intakeId &&
    [draft.recipientIds, draft.composerReferences, draft.images, draft.expectedDelivery]
      .every(value => value == null || Array.isArray(value) && !value.length)
}
