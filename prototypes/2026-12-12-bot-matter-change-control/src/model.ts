import mint from './assets/mint.webp'
import orange from './assets/orange.webp'
import grape from './assets/grape.webp'
import honey from './assets/honey.webp'

export const people = [
  { name: '协作助手', avatar: mint, label: '主持' },
  { name: '前端助手', avatar: orange, label: '前端 A' },
  { name: '后端助手', avatar: grape, label: '后端 B' },
  { name: '测试助手', avatar: honey, label: '联合复验' },
]
export const scenarios = [
  ['pause', '局部停写与恢复', '前端正在改第 4 个文件，后端独立继续。'],
  ['scope', '两张卡同时停写', '未选卡，只要求前端停写。核对范围并恢复其中一项。'],
  ['goal', '查因后追加修复', '旧卡正待签收。处理含糊的续问或明确追加修复。'],
  ['proof', '联合复验与签收', '后端 B1 → B2，尝试漏报、换来源或用无关文件。'],
  ['auto', '只读自动报结', '相同的四项核查，测试来源失联、恢复与自动收尾。'],
  ['route', '消息与交付归属', '对照问答、多人委托、旧缺陷和仅供参考的交付编号。'],
] as const
export type Scene = (typeof scenarios)[number][0]
export const entry = (k: string): Scene => scenarios.find((r) => r[0] === k)?.[0] ?? 'pause'
export const names = ['筛选后第二页丢条件', '导出失败']
export const ids = ['P-204', 'E-087']
export const checks = [
  ['第二页请求保留筛选条件', 'A1 · 分页契约', '比对两页请求的筛选参数，均为 region=华东。'],
  ['返回行逐条符合筛选条件', 'A1 · 后端筛选逻辑', '比对第二页请求与响应，20 条记录的 region 均为华东。'],
  ['清空筛选后回到第一页', 'A1 · 分页契约', '清空后 page=1，请求中已移除 region。'],
  ['固定空样本的页面展示', 'A1 · 固定空样本', '本地注入空列表，不请求接口。页面显示“暂无结果”。'],
] as const
export const samples: Record<Scene, string[]> = {
  pause: ['前端先别改代码，后端按原计划继续修复。', '继续', '日志里写着“先不要改代码”，这是什么意思？'],
  scope: ['前端先别改，等我确认。', '继续'],
  goal: [
    '这个能不能顺手处理一下？',
    '接着把导出失败解决掉，请测试回归',
    '请接着修复导出失败并复验',
    '导出失败的原因是什么？',
  ],
  proof: ['现在还缺哪一项证据？'],
  auto: ['现在还缺哪一项证据？'],
  route: [
    '前后端分别用什么参数实现分页？',
    '请前端抓包，后端查日志，各自把结果发给我',
    '请核查 CRM 客户列表分页慢的问题，参考 CRM-82，但不要关联原交付',
    '修复导出格式错误',
    '请产品写验收标准，研发评估工作量，两份结果汇给我',
  ],
}
export const reasons = {
  returned: '签收人已要求复验 E2。',
  missing: '只提交了前端 A1，缺少后端 B2 的响应与筛选逻辑。',
  wrong: '工程 C 仅提供测试样本。未经确认，它不能代替后端 B。',
  file: 'B2 的 unrelated.txt 与本项无关，仍缺 filter.js 和对应响应。',
  offline: 'B2 暂不可读，无法确认来源。保留历史，不推断版本已变化。',
}
export type Defect = keyof typeof reasons
export type State = ReturnType<typeof fresh>
export function fresh(scene: Scene) {
  const proof = scene === 'auto' || scene === 'proof'
  const both = scene === 'scope'
  const goal = scene === 'goal'
  const route = scene === 'route'
  return {
    scene,
    index: goal ? 1 : 0,
    text: '',
    note: '',
    taken: false,
    closed: false,
    request: route
      ? samples.route[0]
      : goal
        ? samples.goal[0]
        : proof
          ? scene === 'auto'
            ? '只读核对分页是否已修好，证据齐全后告诉我。'
            : '请前后端修好翻页丢条件的问题，让测试复验后交给我签收。'
          : samples[scene][0],
    holds: [scene === 'pause' || both, both],
    uncertain: scene === 'pause',
    ambiguous: both,
    revoked: false,
    changed: false,
    done: 3,
    otherTaken: false,
    receiptPending: false,
    returnReason: '',
    goalState: 'question' as 'question' | 'diagnosis' | 'repair' | 'approved' | 'verified',
    routeState: 'answer' as 'answer' | 'split' | 'reference' | 'pick' | 'chosen' | 'new' | 'same' | 'people',
    selected: '',
    pendingDraft: '',
    handled: false,
    proof,
    basis: 'B2',
    previous: 'B1',
    verified: [false, false, false, true],
    failure: '' as Defect | '',
    offline: false,
    pendingMigration: false,
    oldClick: false,
    migrationDone: false,
    events: [
      proof
        ? '后端从 B1 切换至 B2。旧签收失效，E1 至 E3 待复验，E4 保留。'
        : goal
          ? '收到续问，原查因签收暂时停用。'
          : route
            ? '解释分页参数，未建项、未派发。'
            : both
              ? '你要求前端暂停。已拦住两项后续修改，范围待核对。'
              : '前端已收到停写请求，等待执行端确认。后端继续。',
    ],
  }
}
export const dialogs = {
  cards: '切换协作事项',
  scenes: '切换演练场景',
  reset: '重置当前演练',
  history: '变更与回报记录',
  details: '事项详情',
  extent: '核对停写范围',
  stop: '核对在途结果',
  resume: '核对恢复范围',
  revoke: '撤销前端修改许可',
  approve: '确认方案与修改范围',
  goal: '确认本次目标',
  takeover: '接管当前事项',
  returnHost: '恢复主持',
  proof: '核对验收证据',
  supplement: '补交联合证据',
  migration: '核对验收来源迁移',
  sign: '核对并签收',
  pick: '选择消息归属',
  presets: '选择示例消息',
  overview: '协作事项总览',
  start: '核对剩余工作',
  receipt: '核对回执',
  returnCheck: '退回复验',
  change: '申请新的修改范围',
  restrict: '本机办理范围',
  jobs: '工程任务',
  nav: '助手与频道',
} as const
export type Panel = keyof typeof dialogs
