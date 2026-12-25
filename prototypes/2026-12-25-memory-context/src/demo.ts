export const projectA = 'SCRM',
  projectB = '数据平台',
  primary = '前端助手',
  channel = '研发频道'
export const always = '始终使用',
  relevant = '相关时使用'
export const kinds = ['全部', '个人记忆', '工程事实', '工作经验', '待确认', '已停用']
export const modes = [
  ['自动', '按原设置续接，按需使用记忆与近期简报'],
  ['精简', '保留任务决定与必要回执，减少无关材料'],
  ['临时', '另开隔离话题，不读记忆、不提炼'],
]
export type Row = {
  id: number
  title: string
  body: string
  kind: string
  scope: string
  use: string
  state: string
  source: string
  who: string
  project: string
  version: number
  topic: string
  aliases: string
  paths: string
  locked?: boolean
  old?: number
}
let serial = 0
export function entry(
  title: string,
  body: string,
  kind = '个人记忆',
  scope = '工程私用',
  use = relevant,
  state = '有效',
  source = '联系人列表优化 · 第 8 轮',
  who = primary,
  project = projectA,
): Row {
  return {
    topic: title,
    aliases: '',
    paths: '',
    id: ++serial,
    title,
    body,
    kind,
    scope,
    use,
    state,
    source,
    who,
    project,
    version: 1,
  }
}
export function seed() {
  const items = [
    entry('联系人列表保留筛选', '从联系人详情返回列表时，保留原筛选条件和滚动位置，避免重新定位。'),
    entry(
      '使用简体中文沟通',
      '结论放在开头，说明实际验证范围和未完成项。',
      '个人记忆',
      '助手通用',
      always,
      '有效',
      '手动添加',
    ),
    entry(
      '联系人分配须核对归属',
      '分配前检查当前归属与可操作范围，避免重复分配。',
      '工程事实',
      '工程共享',
      relevant,
      '有效',
      '分配规则 · 已确认',
    ),
    entry(
      '表单字段清空后回焦',
      '清空可编辑字段时恢复输入焦点，并保留其他字段的草稿值。',
      '工作经验',
      '工程共享',
      relevant,
      '有效',
      '表单回归 · 已验证',
    ),
    entry(
      '联系人列表保留原始姓名',
      '各列宽均展示全名，窄屏下换行显示。',
      '个人记忆',
      '工程私用',
      relevant,
      '待确认',
      '联系人窄屏评审 · 第 2 轮',
    ),
    entry(
      '优先使用项目图标库',
      '新增操作图标前先查现有图标库。',
      '个人记忆',
      '工程私用',
      always,
      '有效',
      '手动添加',
    ),
    entry(
      '导出使用当前筛选范围',
      '只导出当前有权查看的筛选结果。',
      '工程事实',
      '工程共享',
      relevant,
      '有效',
      '随仓事实 · 只读',
    ),
    entry(
      '旧版侧栏配色',
      '沿用旧版浅色侧栏。',
      '个人记忆',
      '工程私用',
      relevant,
      '已停用',
      '历史话题 · 外观调整',
    ),
    entry(
      '窄屏姓名采用省略号',
      '窄屏下省略超长姓名，悬停后显示全名。',
      '个人记忆',
      '工程私用',
      relevant,
      '待复核',
      '窄屏评审 · 第 1 轮',
    ),
    entry(
      '质量检查结果先列异常',
      '先显示未通过的规则。',
      '个人记忆',
      '工程私用',
      relevant,
      '有效',
      '质检日报 · 第 3 轮',
      primary,
      projectB,
    ),
    entry(
      '批次号不可重复',
      '同一来源的同批数据只登记一次。',
      '工程事实',
      '工程共享',
      always,
      '有效',
      '批次登记 · 已确认',
      primary,
      projectB,
    ),
    entry('先列业务差异', '给出风险和依据。', '个人记忆', '助手通用', always, '有效', '手动添加', '产品助手'),
  ]
  Object.assign(items[0], { topic: '联系人', aliases: '通讯录，客户列表', paths: 'src/views/contacts' })
  items[2].topic = '分配'
  items[3].topic = '表单'
  items[4].topic = '窄屏'
  items[6].topic = '导出'
  items[8].topic = '窄屏'
  items[9].topic = '质检'
  items[7].topic = '侧栏'
  items[4].old = items[8].id
  return items
}
