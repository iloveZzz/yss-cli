export const specTitle = '数据表格（DataTable）能力增强 Spec'
export const mainFile = '2026-11-30-data-table-enhancement-spec.md'
export const permissionLabel = {
  edit: '编辑原工程',
  read: '只读分析',
  isolated: '隔离执行',
} as const
export const hostLabel = { grok: 'Grok Build', pi: 'Pi', dsh: 'DeepSeek Harness' } as const
export type Host = keyof typeof hostLabel

export type Scene = {
  id: string
  title: string
  host: Host
  permission: keyof typeof permissionLabel
  action: string
  outcome: 'no-change' | 'changed' | 'observed' | 'isolated' | 'unknown'
  response: string
  writeRejected?: boolean
  preflightIssue?: string
}

export const scenes: Scene[] = [
  {
    id: 'rejected',
    title: '更新下证据',
    host: 'grok',
    permission: 'edit',
    action: '编辑主 Spec',
    outcome: 'no-change',
    writeRejected: true,
    response: '我整理了跨浏览器复验和矮屏虚拟滚动的证据。文件工具拒绝了本次写入，主 Spec 需要重新核对。',
  },
  {
    id: 'observed',
    title: '核对写入与外部改动',
    host: 'grok',
    permission: 'edit',
    action: '编辑主 Spec',
    outcome: 'observed',
    writeRejected: true,
    response: '写入权限检查拒绝了本次编辑。随后读取到文件已有变化，需核对变更来源。',
  },
  {
    id: 'preflight',
    title: '核对工程授权',
    host: 'grok',
    permission: 'edit',
    action: '核对工程范围',
    outcome: 'no-change',
    response: '上一轮已在原工程权限下核对资料。',
    preflightIssue: '准备期间工程检出已变化，请刷新工程范围后重试。',
  },
  {
    id: 'read',
    title: '核对验收证据',
    host: 'grok',
    permission: 'read',
    action: '读取交互说明',
    outcome: 'no-change',
    response: '桌面 WebKit 已复验快速滚动到底。矮屏下仍会挂载全部数据行，需继续验证整页滚动的虚拟化。',
  },
  {
    id: 'changed',
    title: '补充交互说明',
    host: 'grok',
    permission: 'edit',
    action: '编辑主 Spec',
    outcome: 'changed',
    response: '已在主 Spec 的交付状态补充桌面复验证据及矮屏限制，并重新读取修改段落。',
  },
  {
    id: 'isolated',
    title: '审阅隔离成果',
    host: 'pi',
    permission: 'isolated',
    action: '更新隔离工作区',
    outcome: 'isolated',
    response: '隔离工作区已生成证据摘要。请在成果区审阅差异。',
  },
  {
    id: 'unknown',
    title: '核对中断轮次',
    host: 'pi',
    permission: 'isolated',
    action: '读取验收材料',
    outcome: 'unknown',
    response: '已读取现有验收材料。本轮的成果快照尚未核对。',
  },
]

const draftFixtures = {
  grok: {
    permission: 'edit', action: '读取交互说明', outcome: 'no-change',
    response: '已核对交互说明。桌面 WebKit 回跳已复验，矮屏虚拟化仍待修复。',
  },
  pi: {
    permission: 'isolated', action: '读取验收材料', outcome: 'no-change',
    response: '已核对隔离工作区里的验收材料。',
  },
  dsh: {
    permission: 'read', action: '读取交互说明', outcome: 'no-change',
    response: '已核对 DataTable 交互说明。建议补充桌面 WebKit 回跳复验证据，并保留矮屏虚拟化待修复项。',
  },
} as const

export function draftScene(id: string, host: Host = 'grok'): Scene {
  return { id, host, title: '新会话', ...draftFixtures[host] }
}

export function avatarHost(host: Host) {
  return host === 'dsh' ? undefined : host
}

export const outcomeLabel = {
  'no-change': '本轮无文件改动',
  changed: '原工程 1 个文件有改动',
  observed: '原工程检测到文件差异 · 来源待核对',
  isolated: '隔离成果待审阅',
  unknown: '结果待核对',
} as const

export const mockDifference = '+ 已复验桌面 WebKit 滚动回跳修复。\n+ 矮屏虚拟化仍待修复并复验。'
export const observedDifference = '+ 补充矮屏复验备注。'
