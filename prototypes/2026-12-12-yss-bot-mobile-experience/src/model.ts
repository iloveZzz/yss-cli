export type Phase = 'write' | 'gui' | 'running' | 'idle' | 'handoff' | 'done' | 'unknown'
export interface Host {
  id: string
  name: string
  online: boolean
  stalled: boolean
  trusted: boolean
  paired: boolean
  until: number
}
export interface Task {
  id: string
  host: string
  title: string
  bot: string
  project: string
  phase: Phase
  desc: string
  time: string
  decision?: string
  decisionTime?: string
  reviewedAtDecision?: boolean
  retry?: string
  savedDraft?: string
  fullAccess?: boolean
  handler?: string
  receipt: string
  draft: string
  queue: { text: string; held: boolean }[]
  log: string[]
  changes?: { name: string; diff: string }[]
  read: boolean
  dsh: boolean
  recovery: boolean
}
export function seed(scene: string) {
  const hosts: Host[] = ['9A4F', '3C8E', '7B12'].map((id, i) => ({
    id,
    name: i === 2 ? '内网构建机' : 'MacBook Pro',
    online: i !== 2,
    stalled: i === 0 && scene === 'stalled',
    trusted: i === 0,
    paired: true,
    until: 0,
  }))
  const tasks: Task[] = []
  function add(
    id: string,
    host: number,
    title: string,
    project: string,
    bot: string,
    phase: Phase,
    desc: string,
    time: string,
    changes?: Task['changes'],
  ) {
    tasks.push({
      id,
      host: hosts[host].id,
      title,
      project,
      bot,
      phase,
      desc,
      time,
      changes,
      receipt: '',
      draft: '',
      queue: [],
      log: [],
      read: false,
      dsh: bot === '前端验收',
      recovery: false,
    })
  }
  add(
    'order',
    0,
    '防止库存重复扣减',
    '订单服务',
    '后端研发',
    'write',
    '拦截重复请求，补充并发测试。',
    '09:42',
    [
      { name: 'Inventory.java', diff: '+ if (alreadyHandled) return;' },
      { name: 'InventoryTest.java', diff: '+ assertEquals(1, deductions);' },
    ],
  )
  add(
    'print',
    0,
    '允许切换到打印预览？',
    '结算前端',
    '前端验收',
    'gui',
    '临时置前，核对结算单布局。',
    '09:36',
  )
  add(
    'bill',
    1,
    '修正账单导出空列',
    '账单服务',
    '后端研发',
    'write',
    '空值导出为空字符串，补充回归测试。',
    '09:21',
    [
      { name: 'Export.java', diff: '+ if (value == null) value = "";' },
      { name: 'ExportTest.java', diff: '+ assertEquals("", cell);' },
    ],
  )
  add(
    'sync',
    0,
    '核对订单同步异常',
    '订单服务',
    '运行分析',
    'running',
    '已检查 4 组记录，正在比对重试时序。',
    '09:19',
  )
  add(
    'linux',
    2,
    '检查构建缓存',
    '持续集成',
    '构建助手',
    'idle',
    '已缓存上次会话。',
    '08:54',
  )
  add(
    'report',
    1,
    '本周对账摘要',
    '账单服务',
    '报表助手',
    'done',
    '已汇总 6 个批次，未发现未结清记录。',
    '08:40',
  )
  tasks.find((t) => t.id === 'report')!.fullAccess = true
  if (scene === 'unknown') {
    tasks[3].phase = 'unknown'
    tasks[3].desc = '查询昨晚失败的订单，并汇总失败原因。'
  }
  if (scene === 'handoff') {
    tasks[3].phase = 'handoff'
    tasks[3].desc = '等待电脑端完成身份验证。'
  }
  return { hosts, tasks }
}
