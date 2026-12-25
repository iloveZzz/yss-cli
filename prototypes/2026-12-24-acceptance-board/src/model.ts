import catalog from './catalog.json'
import blue from './images/blue.webp'
import mint from './images/mint.webp'
import grape from './images/grape.webp'
import honey from './images/honey.webp'

export const owners: Record<string, string> = {
  我: honey,
  林舟: honey,
  '前端 Bot': blue,
  '运维 Bot': mint,
  '工程 Bot': grape,
  未配置: grape,
  '审查 Bot': mint,
  '协调 Bot': honey,
  '权限 Bot': mint,
  '原型 Bot': blue,
  '资料 Bot': grape,
  '移动端 Bot': blue,
  '后端 Bot': mint,
  '测试 Bot': grape,
}
export const stages = ['待开始', '进行中', '待核对', '已完成']
export const fr: Record<string, string> = catalog.fr
export const acs = catalog.acs
export type AC = (typeof acs)[number]
export const active = acs.filter((a) => !a.excluded)
export const byId = (id: string) => acs.find((a) => a.id === id)!
export const lanes = ['待开始', '进行中', '待处理', '已结束']
export const digest = 'bb3de3586c87'
export type Execution = {
  kind: '频道话题' | '成员委派' | '单聊' | '待派发工作'
  state: string
  result: string
  project: string
  scope: '本版明确' | '仅提及' | '旧版' | '无规格'
  archivedIds?: string[]
  reference?: string
  attempts?: string[]
}
export type Task = {
  assignedBy?: string
  projects?: string[]
  local?: boolean
  lead?: string
  work?: {
    prompt: string
    order?: {
      purpose: string
      output: string
      version: string
      source: string
      duty: string
      endpoint: string
      branch: string
      executor: string
    }
    log: string[]
    rounds: { who: string; action: string; result: string }[]
    mode: 'ready' | 'running' | 'failed' | 'done'
    attempt: number
    result?: string
  }
  bot?: Execution
  id: number
  primary: string
  parent?: number
  title: string
  owner: string
  stage: number
  ids: string[]
  next: string
  when: string
  todo?: string
  handled?: boolean
  blocked?: string
  kind: string
}
// Explicit sample placement. Never infer ownership from the first FR of an AC.
const placement: Record<number, [string, number?]> = {
  40: ['07'],
  36: ['07', 40],
  27: ['07', 36],
  32: ['07', 36],
  18: ['07', 36],
  28: ['07', 40],
  21: ['07', 40],
  41: ['09'],
  30: ['09', 41],
  24: ['09', 41],
  42: ['02'],
  25: ['02', 42],
  29: ['02', 42],
  31: ['06'],
  23: ['01'],
  16: ['08'],
}
export function lineage(t: Task, tasks: Task[]) {
  const result: Task[] = []
  let next = tasks.find((x) => x.id === t.parent)
  while (next && !result.includes(next) && next !== t) {
    result.unshift(next)
    const id = next.parent
    next = tasks.find((x) => x.id === id)
  }
  return result
}
// Task ids below are display numbers for one isolated scenario. No production bindings.
const sources: Record<number, Execution> = {
  40: {
    kind: '频道话题',
    state: '协调中',
    result: '等待成员回执。只读核对与候选修改分开处理，未要求写回。',
    project: 'pd-spec',
    scope: '本版明确',
  },
  36: {
    kind: '成员委派',
    state: '等待下级',
    result: '等待失权样本答复。简报只提及分步恢复，不能由下级反推本级覆盖。',
    project: 'scrm-frontend-mobile',
    scope: '仅提及',
    reference: 'AC-MUI-63',
  },
  32: {
    kind: '成员委派',
    state: '待人工确认',
    result: '原轮正在等待选择测试样本。尚未执行权限变化复测。',
    project: 'scrm-frontend-mobile',
    scope: '本版明确',
  },
  27: {
    kind: '成员委派',
    state: '已完成',
    result: '核对了交互说明第 418 行。只有取消刷新后的原型观察，未执行真实环境复测。',
    project: 'pd-spec',
    scope: '本版明确',
  },
  18: {
    kind: '成员委派',
    state: '已完成',
    result: '回执引用较早的工作稿。保留原委派路径，不计入当前版本的关联任务。',
    project: 'pd-spec',
    scope: '旧版',
    reference: 'AC-MUI-60',
  },
  28: {
    kind: '成员委派',
    state: '已完成',
    result: '已生成隔离候选，尚未接收或写回。阶段校验仍需独立复验。',
    project: 'scrm-frontend-mobile',
    scope: '本版明确',
  },
  21: {
    kind: '成员委派',
    state: '执行失败',
    result: '重试未取得有效回执。保留两次尝试，不复制为两项任务。',
    project: 'scrm-backend',
    scope: '本版明确',
    attempts: ['首次委派 · 已超时，未取得检查结果', '手工重试 · 执行失败，测试环境不可用'],
  },
  16: {
    kind: '单聊',
    state: '已答复',
    result: '仅核对了保存异常的三种预期，没有业务写入或真实实测。',
    project: 'pd-spec',
    scope: '本版明确',
  },
}
export function status(t: Task) {
  return t.bot?.state ?? (t.blocked ? '等待中' : stages[t.stage])
}
export function source(t: Task) {
  return t.bot?.kind ?? '个人计划'
}
export function resultHint(t: Task) {
  if (!t.bot || t.work) return ''
  if (t.bot.scope !== '本版明确') return t.bot.scope
  return ({ 27: '仅核对原文', 28: '候选未写回', 21: '第 2 次' } as Record<number, string>)[t.id] ?? ''
}
export function finish(t: Task) {
  return t.bot ? t.bot.state === '已完成' || t.bot.state === '已答复' : t.stage === 3
}
export function tone(t: Task) {
  return t.blocked || ['执行失败', '首测失败', '已取消'].includes(t.bot?.state || '')
    ? 'treeblocked'
    : 's' + t.stage
}
export const examples: Task[] = [
  {
    id: 40,
    title: '打通就诊登记与异常恢复',
    owner: '协调 Bot',
    stage: 1,
    ids: ['56', '61', '62', '63'],
    next: '串联患者行登记、判重与失败恢复，整理联调结果',
    when: '5 分钟前',
    kind: '联调',
  },
  {
    id: 36,
    title: '验证分步建档与登记恢复',
    owner: '测试 Bot',
    stage: 1,
    ids: ['60', '63'],
    next: '汇总取消、刷新和失权三个分支的复验记录',
    when: '7 分钟前',
    kind: '复验',
  },
  {
    id: 41,
    title: '核对提醒变更与回执',
    owner: '我',
    stage: 1,
    ids: ['19', '33', '34'],
    next: '比对补建计划和多笔提醒的回执，汇总差异',
    when: '15 分钟前',
    kind: '复验',
  },
  {
    id: 42,
    title: '联调联系人检索和沟通入口',
    owner: '我',
    stage: 1,
    ids: ['02', '14'],
    next: '整理联系人检索权限和企微可用性结果',
    when: '36 分钟前',
    kind: '联调',
  },
  {
    id: 32,
    stage: 0,
    title: '补测建档失权后的恢复路径',
    owner: '权限 Bot',
    ids: ['63'],
    next: '提交中撤销读权，检查受限内容是否清除',
    todo: '确认先模拟失去读权还是登记资格',
    when: '8 分钟前',
    kind: '复验',
  },
  {
    id: 31,
    stage: 0,
    title: '补齐患者编号与电话检索',
    owner: '我',
    ids: ['50'],
    next: '核对完整本人电话与部分号码的命中范围',
    when: '32 分钟前',
    kind: '开发',
  },
  {
    id: 29,
    stage: 0,
    title: '核实企微加好友回执能力',
    owner: '我',
    ids: ['14'],
    next: '查明是否支持回传「待通过」状态',
    todo: '确认企微回执支持范围',
    when: '1 小时前',
    kind: '澄清',
  },
  {
    id: 30,
    stage: 1,
    title: '复验取消提醒后的补建流程',
    owner: '我',
    ids: ['19', '33'],
    next: '保留已取消的 A9，核对新计划能否独立触发',
    when: '12 分钟前',
    kind: '复验',
  },
  {
    id: 28,
    stage: 1,
    title: '按就诊阶段校验实际时间',
    owner: '移动端 Bot',
    ids: ['56', '61'],
    next: '核对待接诊留空与入院必填两种情况',
    todo: '审阅阶段校验候选与写回范围',
    when: '46 分钟前',
    kind: '开发',
  },
  {
    id: 25,
    stage: 1,
    title: '联调联系人手机号精确查询',
    owner: '我',
    ids: ['02'],
    next: '对比完整号码与同名联系人筛选结果',
    blocked: '等待号码读权测试账号',
    todo: '提供具备号码读权的联调账号',
    when: '2 小时前',
    kind: '联调',
  },
  {
    id: 27,
    stage: 2,
    title: '核对待确认操作的刷新恢复',
    owner: '原型 Bot',
    ids: ['63'],
    next: '核对取消离页后，原操作是否仍能恢复',
    when: '24 分钟前',
    kind: '复验',
  },
  {
    id: 24,
    stage: 2,
    title: '核对多笔提醒的独立回执',
    owner: '我',
    ids: ['34'],
    next: '核对 A4 后检查 A2 是否仍待处理',
    when: '3 小时前',
    kind: '复验',
  },
  {
    id: 21,
    stage: 2,
    title: '检查就诊判重的时间边界',
    owner: '后端 Bot',
    ids: ['62'],
    next: '检查同分钟阻断与时间待定时的提示',
    when: '4 小时前',
    kind: '开发',
  },
  {
    id: 23,
    stage: 3,
    title: '对照首页人数与就诊入口',
    owner: '我',
    ids: ['01'],
    next: '已整理首页三组人数与在办就诊入口对照表',
    todo: '整理首页样例',
    handled: true,
    when: '5 小时前',
    kind: '核对',
  },
  {
    id: 18,
    stage: 3,
    title: '补充取消登记后的档案样例',
    owner: '资料 Bot',
    ids: ['60'],
    next: '已补充建档成功、取消第二步的演示样例',
    when: '昨天',
    kind: '原型',
  },
  {
    id: 16,
    stage: 3,
    title: '整理跟进保存异常场景',
    owner: '测试 Bot',
    ids: ['18'],
    next: '已拆分明确失败、结果未知和保存成功三种情况',
    when: '昨天',
    kind: '核对',
  },
].map((t) => ({
  ...t,
  bot: sources[t.id],
  stage: ({ 32: 2, 27: 3, 28: 3, 21: 2 } as Record<number, number>)[t.id] ?? t.stage,
  primary: 'FR-MUI-' + placement[t.id][0],
  parent: placement[t.id][1],
  ids: sources[t.id] && sources[t.id].scope !== '本版明确' ? [] : t.ids.map((n) => 'AC-MUI-' + n),
}))
export const notes: Record<string, string> = {
  'AC-MUI-63':
    '建档和登记分别核对明确失败、结果未知、提交中失权和放弃。未知时锁住本步，核对后每步各一条。取消刷新仍可核对，失读权清理受限内容，放弃不回滚已建档患者。',
  'AC-MUI-19':
    '仅接收者不能改期或完成。冲突时提示未执行，回执丢失先核对。已取消不可完成，超过展示上限时仍能读到总数。',
  'AC-MUI-33': '从 N9 补建明天的提醒。保留原跟进和已取消的 A9，新计划只计一次，不允许重复补建。',
  'AC-MUI-56':
    '患者行锁定档案，待接诊可暂空实际时间，入院缺时间阻断。保存只新增一次，标签编辑权不能代替登记权。',
  'AC-MUI-61': '登记时核对模板、阶段、当前必填项、主管和日期顺序。隐藏值不写入，保存后能按编号回查。',
  'AC-MUI-01':
    '首页按本人负责范围显示待跟进 3 人、跟进中 4 人、我的关注 2 人。从搜索进入本人在办的两次就诊。',
  'AC-MUI-23': '三看板切换已移出本期，待成单机会过程卡并入 AC-MUI-01。',
}
const shared = {
  line: 419,
  summary: '取消后补建提醒',
  before: '新增计划后，旧 A9 从取消列表消失。',
  after: '旧 A9 保持已取消和只读，新计划独立待触发，重复补建被拒绝。',
  limit: '与 AC-MUI-19、AC-MUI-33 共用同一次原型观察。未说明权限冲突和全部查询分支。',
}
export const observations: Record<string, typeof shared> = {
  'AC-MUI-19': shared,
  'AC-MUI-33': shared,
  'AC-MUI-63': {
    line: 418,
    summary: '待核对时取消刷新',
    before: '刷新直接清空正在核对的操作。',
    after: 'Chrome 提示离页，取消刷新后仍可核对，恢复得到 J1049。',
    limit: '本地模拟回执。确认强制离页后不跨页保存。此记录未覆盖提交期失权等其他分支。',
  },
}
