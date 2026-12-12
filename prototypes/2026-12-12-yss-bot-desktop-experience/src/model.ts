export const agents = [
  {
    name: '后端研发',
    engine: 'Pi',
    role: '服务开发、接口与回归测试',
  },
  {
    name: '前端验收',
    engine: 'DSH',
    role: '页面验收与浏览器检查',
  },
  {
    name: '运行分析',
    engine: 'Pi',
    role: '运行追踪与异常定位',
  },
  {
    name: '订单协作频道',
    engine: 'Pi',
    role: '后端研发、运行分析',
  },
]
export type Phase = 'review' | 'running' | 'finished' | 'draft' | 'handoff' | 'unknown'
export type Type = 'write' | 'window' | 'question' | 'chat' | 'delivery'
export type Entry = { who: '我' | '助手' | '系统'; text: string }
export type Receipt = {
  decision: string
  actor: string
  time: string
  detail: string
  clash?: string
  tone: 'success' | 'neutral' | 'conflict'
}
export type PriorRound = {
  conversation: Entry[]
  author: number
  type: Type
  bound?: string
  time: string
  summary: string
  answer?: string
  receipt?: Receipt
  stopped?: boolean
  writeGranted: boolean
}
export type Task = {
  id: string
  title: string
  project: string
  agent: number
  type: Type
  phase: Phase
  time: string
  summary: string
  conversation: Entry[]
  draft: string
  queue: {
    id: string
    content: string
    autoContinueReadOnly: boolean
    revision: number
    status: string
    retainedReason?: string
  }[]
  receipt?: Receipt
  history: PriorRound[]
  author: number
  recipient?: number
  writeGranted: boolean
  requirements: string
  stopped?: boolean
  device?: string
  delivery?: string
  bound?: string
  answer?: string
  request?: { allow: boolean }
}
export const scenes = [
  ['normal', '日常工作', '查看写入确认与批准范围'],
  ['race', '手机先处理', '确认决定时，手机先返回批准回执'],
  ['delay', '回执延迟', '确认后留在原卡，核对原请求'],
  ['failed', '提交失败', '首次提交未送达，保留原卡并手动重试'],
  ['offline', '连接中断', '只读缓存，恢复连接后手动办理'],
  ['manual', '人工接管', '在本机完成后交还助手'],
  ['queue', '多条补充', '打开打印预览审批，查看八条排队内容'],
  ['history', '长会话', '回看历史消息、切换话题并返回原位置'],
] as const

export function group(t: Task) {
  if (['review', 'unknown', 'handoff'].includes(t.phase)) return 0
  return t.phase === 'running' ? 1 : 2
}
export function stateText(t: Task) {
  if (t.phase === 'review')
    return t.type === 'write' ? '写入确认' : t.type === 'window' ? '切至前台' : '等你答复'
  return {
    unknown: '待核对回执',
    draft: '未发送',
    running: t.delivery ? '已派发' : '运行中',
    finished: t.stopped ? '已停止' : '已结束',
    handoff: '人工接管',
  }[t.phase]
}
export function clock() {
  return new Date().toTimeString().slice(0, 5)
}
export function newTask(id: string, agent: number, project: string): Task {
  return {
    id,
    agent,
    project,
    phase: 'draft',
    title: '新话题',
    type: 'chat',
    time: clock(),
    summary: '',
    queue: [],
    history: [],
    author: agent === 3 ? 0 : agent,
    writeGranted: false,
    requirements: '',
    draft: '',
    conversation: [],
  }
}
export function seed(scene: string) {
  const manual = scene === 'manual'
  const list: Task[] = []
  function add(
    id: string,
    agent: number,
    project: string,
    type: Type,
    phase: Phase,
    title: string,
    summary: string,
    time: string,
    question: string,
    progress: string,
  ) {
    const task: Task = {
      ...newTask(id, agent, project),
      type,
      phase,
      title,
      summary,
      time,
      conversation: [
        { who: '我', text: question },
        { who: '助手', text: progress },
      ],
    }
    list.push(task)
    return task
  }
  const order = add(
    'order',
    0,
    '订单服务',
    'write',
    'review',
    '防止库存重复扣减',
    '拦截重复请求，补充并发测试。',
    '09:42',
    '同一个订单重试后，库存少了两次。请定位原因，给出最小修改。',
    '两次重试都进入了扣减逻辑。我会先检查这笔订单的扣减记录，再用并发请求验证结果。',
  )
  order.device = 'A71C'
  order.bound = 'fix/stock-retry'
  add(
    'print',
    1,
    '结算前端',
    'window',
    manual ? 'handoff' : 'review',
    '允许切换到打印预览？',
    '将结算单的打印预览窗口置前一次，核对末页布局。',
    '09:36',
    '帮我确认结算单打印时，末页的合计行有没有被截断。',
    '后台已完成页面检查，还需要在打印预览中确认分页位置。',
  )
  add(
    'bill',
    3,
    '账单服务',
    'question',
    'review',
    '确认账单空值的展示方式',
    '账单导出时，没有折扣的订单应当显示什么？',
    '09:21',
    '请检查本月对账文件里的折扣列。',
    '有 12 笔订单没有折扣记录，需要你确认空值的展示方式。',
  )
  const sync = add(
    'sync',
    2,
    '订单服务',
    'chat',
    'running',
    '核对订单同步异常',
    '已核对 4 组记录，正在比对消息重试顺序。',
    '09:19',
    '排查今天上午同步延迟的原因。',
    '集中在 09:00 到 09:10，正按请求标识还原时间线。',
  )
  sync.device = 'A71C'
  const ship = add(
    'delivery',
    0,
    '订单服务',
    'delivery',
    'running',
    '订单状态流转核对',
    '正在逐项核对取消与退款的状态变化。',
    '09:12',
    '按已采用的订单流转规格检查取消和退款场景。',
    '已定位两个状态分支，正在整理证据。',
  )
  ship.delivery = '订单状态流转 · v3'
  ship.bound = 'main · ac0132b'
  add(
    'report',
    2,
    '订单服务',
    'chat',
    'finished',
    '汇总昨夜构建结果',
    '8 次构建全部通过。平均耗时 3 分 12 秒。',
    '08:54',
    '整理昨晚的构建记录。',
    '最慢的一次耗时 4 分钟，主要花在依赖下载。',
  )
  add(
    'acceptance',
    1,
    '结算前端',
    'chat',
    'finished',
    '结算页布局复核',
    '已核对宽屏和紧凑窗口下的结算明细。',
    '昨天',
    '核对结算明细在小窗口的布局。',
    '两种宽度均可查看末列，合计和筛选位置正常。',
  )
  if (scene === 'queue') {
    const task = list.find((item) => item.id === 'print')!
    task.queue = [
      '核对打印凭证编号',
      '复查末页合计行',
      '标明差异所在行',
      '对照上月格式',
      '检查抬头名称',
      '复核税务代码',
      '确认页脚没有签章遗漏',
      '提供文件位置',
    ].map((content, i) => ({
      id: 'sample-' + i,
      content,
      status: 'queued',
      revision: 1,
      autoContinueReadOnly: false,
    }))
  }
  if (scene === 'history') {
    sync.history = [
      ['08:13', '帮我整理昨晚的同步情况。', '已完成 12 批同步。最后一批在 23:48 结束，未发现未消费的记录。'],
      [
        '08:21',
        '把最新一批的起止时间列出来。',
        '最后一批从 23:42 开始，持续约 6 分钟，最后一条记录在 23:48 到达。',
      ],
      ['08:25', '再看今天早上第一批。', '第一批在 08:00 启动，08:05 完成。两次执行的记录数一致。'],
      ['08:34', '有没有重复的请求？', '按业务单号比对后，发现四组重复尝试。再次尝试的间隔介于 8 到 15 秒。'],
      ['08:50', '这四组请求都成功了吗？', '四组最终都收到了成功回执。其中一组的两条回执顺序相反。'],
      [
        '09:04',
        '能区分消息发出和回执到达的时间吗？',
        '可以。队列日志记录发送时间，订单服务保留完成时间。接下来可以用请求标识关联这两组记录。',
      ],
      ['09:12', '先说明这一轮要核对的范围。', '仅核对今天上午的消息和回执时间，不修改订单状态。'],
    ].map(([time, text, reply]) => ({
      type: 'chat',
      time,
      author: 2,
      conversation: [
        { who: '我', text },
        { who: '助手', text: reply },
      ],
      summary: reply,
      writeGranted: false,
    }))
  }
  return list
}
// 直接发送和队列发送共用轮次边界。旧回执只描述产生它的那一轮。
export function beginRound(t: Task, text: string, author: number, fromQueue = false) {
  if (!text.trim() || t.request || !['draft', 'finished'].includes(t.phase)) return false
  if (t.phase === 'draft') t.title = text.slice(0, 26)
  if (t.conversation.length) {
    const { conversation, author, type, time, summary, answer, receipt, bound, stopped, writeGranted } = t
    t.history.push({ conversation, author, type, time, summary, answer, receipt, bound, stopped, writeGranted })
  }
  t.type = 'chat'
  t.conversation = [{ who: '我', text }]
  t.author = author
  t.receipt = undefined
  t.answer = undefined
  t.writeGranted = false
  t.stopped = false
  t.phase = 'running'
  t.time = clock()
  t.summary = fromQueue ? '已只读发送下轮补充。' : '已发送，正在等待助手回复。'
  if (!fromQueue) {
    t.draft = ''
    t.requirements = ''
    t.recipient = undefined
  }
  return true
}

export function stopTask(t: Task) {
  if (t.phase === 'finished' || t.phase === 'draft' || t.stopped) return
  t.stopped = true
  if (!t.request) t.phase = 'finished'
  t.summary = '本轮已停止。' + (t.queue.length ? '排队内容已留存。' : '')
  if (!t.receipt && !t.request)
    t.receipt = { decision: '已停止', actor: '桌面端', time: clock(), detail: t.summary, tone: 'neutral' }
  for (const note of t.queue) {
    note.status = 'unconsumed_retained'
    note.retainedReason = '原轮已停止'
  }
  t.conversation.push({ who: '系统', text: t.summary })
}
export type DeviceInfo = { id: string; name: string; trusted: boolean; active: boolean }
export const initialDevices: DeviceInfo[] = [
  { id: 'A71C', name: '我的 iPhone', trusted: true, active: true },
  { id: 'D602', name: '办公室 Pixel', trusted: false, active: false },
]
