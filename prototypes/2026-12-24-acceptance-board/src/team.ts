import { status, type Task } from './model'
import type { Pilot } from './pilot'
export const members = { engineer: '林舟', product: '苏晴', tester: '顾言' }
export const groups = {
  goal: '按交付任务',
  fr: '按规格 / 需求',
  project: '按工程',
  owner: '按负责人',
  state: '按状态',
}
export const phases = ['待开始', '进行中', '等待中', '待确认', '已结束']
export function sharedTask(t: Task) {
  return !!t.bot && t.bot.kind !== '单聊' && !t.local
}
export function lead(t: Task) {
  if (!t.bot) return '我'
  return t.lead || ([53, 36, 32, 27].includes(t.id) ? '顾言' : '林舟')
}
export function phase(t: Task) {
  if (t.blocked) return 2
  if (!t.bot) return [0, 1, 3, 4][t.stage]
  const s = status(t)
  if (['待配置 Bot', '待派发', '待开始'].includes(s)) return 0
  if (
    ['待复核', '回执待核', '中断待核对', '待验收', '已退回', '待人工确认', '待接管', '执行失败'].includes(s)
  )
    return 3
  if (t.stage === 3) return 4
  if (t.stage === 2 || s.startsWith('等待') || s === '待复测') return 2
  return 1
}
export function progress(t: Task) {
  const s = status(t)
  if (t.blocked) return t.blocked
  if (t.work) return t.bot!.result
  if (!t.bot) return t.next
  if (t.id === 50) return s === '等待配置' ? '等待 #52 关联与派发' : t.bot.result
  if (t.id === 51 && t.bot.result.includes('M1')) return '已生成 M1，等待审查结论'
  if (t.id === 36) return t.bot.result.includes('已收到') ? '等待 #32 复测结果' : '等待 #32 反馈'
  if (t.id === 27) return '仅核对了取消刷新分支'
  if (t.id === 18) return '仅作旧版参考'

  if (t.id === 32) return t.bot.result
  if (t.id === 52 && s === '待配置 Bot') return '缺少只读审查助手'
  if (t.id === 53 && s === '首测失败') return '次日查不到新计划，等待 #51 修复'
  if (t.id === 28 && !t.bot.result.includes('已审阅')) return '候选未写回，等待林舟审阅'
  return t.bot.result
}
export function groupKey(t: Task, by: string) {
  if (by === 'project') return t.bot?.project || '我的计划'
  if (by === 'owner') return lead(t)
  if (by === 'state') return phases[phase(t)]
  if (by === 'fr') return t.primary || '工程维护'
  if (t.local) return '本机交办 · 未共享'
  if (t.kind === '本人处理') return '本人处理'
  if (!sharedTask(t)) return t.bot ? '私人会话' : '个人计划'
  return t.primary ? '移动端 MVP' : '工程维护'
}
export const presets = [
  '汇总四个 SCRM 仓库的未提交改动，只读核对后给我清单。',
  '复验 AC-MUI-33 的重复补建拦截，保留验证结果。',
  '继续推进提醒取消后的补建流程，核对已有交付。',
  '现在有哪些工作在等我处理？',
  '请核对旧版 AC-MUI-33 和 AC-MUI-19',
]
export function simpleTask(
  id: number,
  title: string,
  project: string,
  bot: string,
  ids: string[] = [],
  primary = '',
  local = false,
): Task {
  return {
    id,
    title,
    owner: bot,
    lead: '林舟',
    next: title,
    kind: '工程',
    ids,
    primary,
    when: '刚刚',
    stage: 0,
    local,
    bot: {
      kind: '频道话题',
      project,
      scope: ids.length ? '本版明确' : '无规格',
      state: '待开始',
      result: '待核对本次只读范围',
    },
    work: { prompt: title, rounds: [], log: ['频道交办 · 林舟 → ' + bot], mode: 'ready', attempt: 0 },
  }
}
export const maintenance = simpleTask(54, '排查前端发布任务的 ACR 网络超时', 'scrm-frontend', '前端 Bot')
maintenance.work!.mode = 'failed'
maintenance.work!.attempt = 1
maintenance.work!.rounds.push({ who: '前端 Bot', action: '读取构建记录', result: '连接超时，未发布' })
maintenance.work!.log.push('第 1 次 · 前端 Bot · 读取构建记录时连接超时，未发布')
Object.assign(maintenance.bot!, { state: '待人工确认', result: '读取日志超时，换人接手或重试' })
maintenance.stage = 2

export function moveWork(t: Task, event: 'start' | 'end' | 'fail' | 'switch' | 'stop', executor: string) {
  const w = t.work!,
    b = t.bot!
  if (w.mode === 'done') return
  if (event === 'switch' && w.mode !== 'running' && executor !== t.owner) {
    w.log.push('交接 · ' + t.owner + ' → ' + executor + '，保留原目标')
    t.owner = executor
    w.mode = 'ready'
    t.stage = 0
    b.state = '待开始'
    b.result = executor === '林舟' ? '林舟已接管，等待人工处理' : '已改派，等待核对并启动'
  } else if (event === 'start' && ['ready', 'failed'].includes(w.mode)) {
    w.mode = 'running'
    t.stage = 1
    b.state = '进行中'
    b.result = t.owner === '林舟' ? '林舟正在人工处理' : '正在只读核对，等待执行回报'
    w.rounds.push({ who: t.owner, action: t.owner === '林舟' ? '人工接管' : '只读核对', result: b.result })
    w.log.push(
      '第 ' +
        ++w.attempt +
        ' 次 · ' +
        t.owner +
        ' · ' +
        (t.owner === '林舟' ? '人工接管' : '只读核对 · ' + b.project),
    )
  } else if (w.mode === 'running') {
    if (event === 'end') {
      w.mode = 'done'
      t.stage = 3
      b.state = '已完成'
      b.result =
        t.id === 54
          ? '已定位镜像仓库连接超时，未执行发布'
          : w.order ? '模拟核验通过 · 已核对本轮目标、版本和约定成果' : t.work?.result || '已返回核对摘要，待业务方按需查证'
      if (w.order?.endpoint === '业务确认') {
        t.stage = 2
        b.state = '待人工确认'
        b.result += ' · 工程已交付，待业务确认「' + w.order.branch + '」'
      }
    } else if (event === 'fail' || event === 'stop') {
      w.mode = 'failed'
      t.stage = 2
      b.state = '待人工确认'
      b.result = event === 'fail' ? '本次读取超时，等待重试或改派' : '已确认原执行停止，可交给其他成员'
    } else return
    w.rounds[w.attempt - 1].result = b.result
    w.log.push('第 ' + w.attempt + ' 次 · ' + b.result)
  }
  t.when = '刚刚'
}
export interface Action {
  task: Task
  label: string
  who: string
  done: boolean
  kind: string
}
export function requests(tasks: Task[], p: Pilot) {
  const rows: Action[] = []
  function push(task: Task, label: string, who: string, done: boolean, kind: string) {
    rows.push({ task, label, who, done, kind })
  }
  for (const t of tasks) {
    if (t.todo && !t.bot) push(t, t.todo, '我', !!t.handled || t.stage === 3, '个人提醒')
    if (!t.bot && t.stage === 3) push(t, t.title, '我', true, '成功')
    if (t.id === 21) {
      push(t, '核实两次执行异常与环境状态', lead(t), p.incident !== 'review', '异常核实')
      if (p.incident === 'ready' || p.incident === 'repair')
        push(t, '环境已恢复，确认开始修复', lead(t), p.incident === 'repair', '修复确认')
    }
    if (t.id === 28) push(t, '审阅阶段校验候选与写回范围', '林舟', p.reviewed, '候选审阅')
    if (t.work && t.work.mode === 'failed') push(t, '核对执行异常并决定接手人', lead(t), false, '执行异常')
    if (t.work?.order && t.owner === '未配置') push(t, '关联执行助手或安排人工接管', lead(t), false, '配置')
    if (t.work?.mode === 'done' && t.work.order?.endpoint === '业务确认' && t.stage === 2)
      push(t, '核对送验材料 · ' + t.work.order.branch, lead(t), false, '送验准备')
    if (t.id === 52) {
      push(t, '配置独立审查 Bot', '林舟', !!p.reviewer, '配置')
      if (p.reviewer) push(t, '核对 M1 只读授权并派发', '林舟', p.step !== 'ready', '授权')
      if (p.step === 'fixed' || p.step === 'reviewed' || p.step === 'done')
        push(t, '核对 M2 版本并发起复审', '林舟', p.step !== 'fixed', '复审')
    }
    if (t.id === 50 && p.sign !== 'none') {
      push(t, '确认取消后补建分支 · M2 × B7', '苏晴', p.sign !== 'pending', '业务验收')
      if (p.sign === 'returned') push(t, '补充验收材料并重新送审', '林舟', false, '验收退回')
    }
    if (t.id === 32 && p.request.open && p.request.permitted) {
      push(t, '确定失权场景的复测顺序', members[p.request.assignee], !!p.request.receipt, '业务澄清')
      if (p.applied && !p.request.acknowledged) push(t, '核对原接续记录并补回执', '林舟', false, '回执核对')
      if (
        p.request.receipt &&
        !p.applied &&
        p.online &&
        (!p.enabled || p.recovery || ['affected', 'missing'].includes(p.request.change))
      )
        push(t, '核对原执行与适用版本', '林舟', false, '接续核对')
    }
  }
  return rows
}
