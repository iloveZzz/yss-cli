import type { ExecutionTrace } from './executionTrace'
import type { FolderSetting, PermissionLimit } from './assistantSettings'

export const profiles = {
  none: { label: '自定义', instruction: '', skills: '未选择 Profile' },
  frontend: { label: 'Frontend', instruction: '核对 Vue 工程的界面、交互和可访问性，按文件引用说明证据。', skills: 'Vue、前端应用与原型复核' },
  spec: { label: 'Spec', instruction: '澄清业务问题，梳理规格与验收，并保留事实和决定的依据。', skills: '业务分析、澄清与规格编制' },
  backend: { label: 'Backend', instruction: '核对领域行为、服务接口和数据归属，给出可验证的工程建议。', skills: '应用服务、接口与领域建模' },
}

export type Profile = keyof typeof profiles
export type Engine = 'Pi' | 'Grok Build' | 'DeepSeek Harness'
export type ModelChoice = 'default' | 'demo'
export const models: Record<ModelChoice, string> = { default: '宿主默认模型', demo: '专项模型（演练）' }
export type Permission = 'private' | 'read' | 'edit' | 'blocked'
export type Status = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'interrupted'

export const engines: Engine[] = ['Pi', 'Grok Build', 'DeepSeek Harness']
export const statusLabel: Record<Status, string> = {
  running: '运行中',
  waiting: '待你答复',
  done: '已完成',
  failed: '执行失败',
  stopped: '已停止',
  interrupted: '已中断',
}

export function roundIsActive(round: { status: Status }) {
  return round.status === 'running' || round.status === 'waiting'
}
export const permissionLabel: Record<Permission, string> = {
  private: 'Bot 私有范围',
  read: '工程只读',
  edit: '本轮编辑',
  blocked: '工程文件不可访问',
}

export interface BotConfig {
  name: string
  title: string
  profile: Profile
  instruction: string
  engine: Engine
  model: ModelChoice
}

export interface Bot extends BotConfig { id: string; archived?: boolean }

export function objectLabel(item: { id: string; name: string }, peers: readonly { id: string; name: string }[]) {
  return peers.some(peer => peer.id !== item.id && peer.name === item.name)
    ? item.name + ' · ' + item.id
    : item.name
}

export interface ChannelConfig {
  name: string
  title: string
  instruction: string
  memberIds: string[]
  defaultBotId: string
  purpose?: string
  expectedDelivery?: string
  duties?: Record<string, string>
}

export interface Channel extends ChannelConfig {
  id: string
  archived?: boolean
  conversations: ChannelConversation[]
}

export type ObjectKind = 'bot' | 'channel'

export function newBotConfig(): BotConfig {
  return { name: '', title: '', profile: 'none', instruction: '', engine: 'Pi', model: 'default' }
}

export function newChannelConfig(): ChannelConfig {
  return { name: '', title: '', instruction: '', memberIds: [], defaultBotId: '' }
}

export interface TaskReference {
  conversationId: string
  roundId: string
  excerpt: string
  kind?: 'message' | 'result'
}

export interface DeliveryItem {
  title: string
  state: '已交付' | '部分完成' | '未完成' | '尚未执行' | '待核对'
  evidence?: string
}

export interface SidebarFolder {
  id: string
  name: string
  collapsed: boolean
}

export interface Project {
  id: string
  name: string
  root: string
  branch: string
  revision: string
  example: string
}

export interface Grant {
  conversationId: string
  botId: string
  projectId: string
  root: string
  branch: string
  revision: string
  engine: Engine
  model: ModelChoice
  foldersKey?: string
}

export interface PlanStep {
  label: string
  status: 'pending' | 'running' | 'waiting' | 'done' | 'unfinished'
}

export interface RoundQuestion {
  id: string
  prompt: string
  reason: string
  options: { id: string; label: string; detail: string }[]
  state: 'open' | 'saving' | 'answered' | 'closed'
  selection: string
  draft: string
  answer: string
  feedback: string
  failOnce?: boolean
}

export interface Round {
  id: string
  prompt: string
  engine: Engine
  model: ModelChoice
  project: Project | null
  permission: Permission
  status: Status
  activity: string[]
  answer: string
  file: 'none' | 'read' | 'denied' | 'outside' | 'written' | 'unattributed'
  filePath?: string
  reference?: TaskReference
  delivery?: DeliveryItem[]
  stopRequested?: boolean
  reviewed?: boolean
  configuration?: {
    instruction: string
    profileInstruction?: string
    channelInstruction?: string
    channelDuty?: string
    skills: string[]
    memoryIds: string[]
    folders?: FolderSetting
    permissionLimit: PermissionLimit
  }
  time?: string
  endedAt?: number
  assistant?: Pick<Bot, 'id' | 'name' | 'profile'> & { label?: string }
  channelContext?: { name: string; messageCount: number; lastReply: string }
  plan?: PlanStep[]
  question?: RoundQuestion
  trace?: ExecutionTrace
}

export interface Conversation {
  id: string
  title: string
  draft: string
  projectId: string
  checked: string
  grant: Grant | null
  rounds: Round[]
  archived: boolean
  reference?: TaskReference
  pending: { roundId?: string; prompt: string; botId: string; localOnly?: boolean } | null
  notice: string
  disconnected: boolean
  unavailable: boolean
}

export interface Session extends Conversation {
  botId: string
  engine: Engine
  model: ModelChoice
}

export interface ChannelConversation extends Conversation {
  recipientId: string
  recipientReviewRequired?: boolean
}

export const scenes = [
  { id: 'overview', label: '总览 · 跨 Bot 待办' },
  { id: 'overview-evidence', label: '总览 · 凭证与旧候选' },
  { id: 'overview-queue', label: '总览 · Mandate 与 L0 分诊' },
  { id: 'overview-recovery', label: '总览 · 重启与撤权核对' },
  { id: 'overview-operations', label: '总览 · 工程请求核对' },
  { id: 'sample', label: '示例工作台' },
  { id: 'lifecycle', label: '助手创建、交付与归档' },
  { id: 'lifecycle-empty', label: '从空 Bot 工作区演练' },
  { id: 'creation-receipt', label: '新建结果待核对' },
  { id: 'creation-rejected', label: '新建保存失败' },
  { id: 'assistant-settings', label: '助手设置与访问范围' },
  { id: 'channel', label: '频道协作' },
  { id: 'task', label: '任务计划与提问' },
  { id: 'task-retry', label: '答复重试与卡片恢复' },
  { id: 'trace', label: '执行追踪与回放' },
  { id: 'channel-running', label: '频道编辑进行中' },
  { id: 'empty', label: '首次打开' },
  { id: 'changed', label: '提交时工程已变化' },
  { id: 'accepted', label: '回执丢失 · 已受理' },
  { id: 'unaccepted', label: '回执丢失 · 未受理' },
  { id: 'offline', label: '会话断流' },
  { id: 'partial', label: '写入后执行失败' },
  { id: 'external-diff', label: '差异来源待核对' },
  { id: 'restart', label: '重启后续接不可用' },
  { id: 'runtime', label: '宿主未就绪' },
] as const

export type Scene = typeof scenes[number]['id']

export function createImportQuestion(scene: Scene): RoundQuestion {
  return {
    id: 'import_retry_scope',
    prompt: '修正失败明细后，重试应处理哪些联系人？',
    reason: '这会决定导入结果页的操作和验收范围。已成功的联系人仍要保留原记录。',
    options: [
      { id: 'failed_only', label: '只重试失败行', detail: '沿用导入批次，只补处理已修正的失败行。' },
      { id: 'whole_batch', label: '重新校验整批', detail: '重新校验整个文件，已成功的行按原规则防重。' },
    ],
    state: 'open', selection: '', draft: '', answer: '', feedback: '', failOnce: scene === 'task-retry',
  }
}

export function taskPlan(needsAnswer: boolean): PlanStep[] {
  return needsAnswer ? [
    { label: '核对联系人导入规则与重复项', status: 'running' },
    { label: '确认重试范围', status: 'pending' },
    { label: '整理方案结论与验收示例', status: 'pending' },
  ] : [
    { label: '核对任务范围与可用证据', status: 'running' },
    { label: '整理结果与后续行动', status: 'pending' },
  ]
}

export function settlePlan(round: Round, complete: boolean) {
  for (const step of round.plan ?? []) {
    if (step.status !== 'done') step.status = complete ? 'done' : 'unfinished'
  }
}

export function sampleProjects(): Project[] {
  return [
    { id: 'crm', name: 'CRM 前端', root: '/workspaces/crm-frontend', branch: 'main', revision: '1bf882a', example: 'src/views/staff/StaffTree.vue' },
    { id: 'home', name: '产品 Home', root: '/workspaces/product-home', branch: 'main', revision: 'd47c581', example: 'docs/spec/staff-directory.md' },
    { id: 'crm-backend', name: 'CRM 后端', root: '/workspaces/crm-backend', branch: 'main', revision: 'adb4252', example: 'src/main/java/com/example/crm/ContactImportService.java' },
  ]
}

export function sampleBots(): Bot[] {
  return [
    { id: 'frontend', name: 'YSS Frontend', title: '前端研发工程师', profile: 'frontend', instruction: profiles.frontend.instruction, engine: 'Pi', model: 'default' },
    { id: 'spec', name: 'YSS SDD', title: '规格驱动研发顾问', profile: 'spec', instruction: profiles.spec.instruction, engine: 'Pi', model: 'default' },
    { id: 'backend', name: 'YSS Backend', title: '后端研发工程师', profile: 'backend', instruction: profiles.backend.instruction, engine: 'Pi', model: 'default' },
  ]
}

export function projectVersion(project: Project | undefined): string {
  return project ? [project.root, project.branch, project.revision].join('|') : ''
}

function newConversation(id: string, title: string): Conversation {
  return {
    id, title, draft: '',
    projectId: '', checked: '', grant: null, rounds: [], archived: false,
    pending: null, notice: '', disconnected: false, unavailable: false,
  }
}

export function newSession(bot: Bot, id: string): Session {
  return { ...newConversation(id, '新会话'), botId: bot.id, engine: bot.engine, model: bot.model }
}

export function newChannelConversation(id: string, index: number): ChannelConversation {
  return { ...newConversation(id, '对话 ' + index), recipientId: '' }
}

export function sampleSessions(bots: Bot[], project: Project): Session[] {
  const main = newSession(bots[0]!, 'frontend-main')
  main.title = '员工目录层级复核'
  main.projectId = project.id
  main.checked = projectVersion(project)
  main.rounds.push({
    id: 'R-1001',
    prompt: '请核对员工目录的层级。先阅读工程里的组件，告诉我「全部员工」和部门节点现在如何组织。',
    engine: 'Pi',
    model: 'default',
    project: { ...project },
    permission: 'read',
    status: 'done',
    activity: ['已核对工程检出', '读取员工目录组件'],
    answer: '目录组件将「全部员工」与部门节点放在同一层。建议将「全部员工」作为导航根，部门放在其下方。筛选按钮和展开控制可分别保留，键盘焦点能够到达两个动作。',
    file: 'read',
    time: '10:24',
  })
  const second = newSession(bots[0]!, 'frontend-a11y')
  second.title = '可访问性检查清单'
  const spec = newSession(bots[1]!, 'spec-main')
  const backend = newSession(bots[2]!, 'backend-main')
  return [main, second, spec, backend]
}

export function finishRound(round: Round, scene: Scene) {
  round.status = 'done'
  round.endedAt = Date.now()

  if (!round.project) {
    if (round.channelContext) {
      const lastReply = round.channelContext.lastReply
      const continues = !!lastReply && /接着|接续|上一|继续/.test(round.prompt)
      round.activity.push('读取当前对话 · ' + round.channelContext.messageCount + ' 条已发布消息')
      round.answer = continues
        ? '接着上一条讨论，我建议把「' + lastReply.slice(0, 38) + '」对应到一个可复查的验收步骤。可以先核对原结果，再决定需要补齐的内容。'
        : '我会按本频道的目标处理这项任务。先列出关键步骤、边界和验收结果，再把需要工程核对的部分单独列出来。'
      return
    }
    round.activity.push('使用 Bot 的角色指令与技能')
    round.answer = round.configuration?.memoryIds.length
      ? '结论 · 先确认任务的验收目标与主要边界。依据 · 按照已保存的交付偏好，将结论置于证据之前。'
      : '可以先梳理任务目标、涉及角色和期望结果。给我一个具体场景后，我会把正常流程、异常处理和验收条件写成可复查的清单。'
    return
  }

  const path = round.prompt.match(/(?:src|docs)\/[\w./-]+\.[\w-]+/)?.[0] ?? round.project.example
  round.filePath = path
  const allowedFolders = round.configuration?.folders
  const outside = allowedFolders?.mode === 'selected' && !allowedFolders.paths.some(folder => path.startsWith(folder + '/'))
  if (round.permission === 'blocked' || outside || /越界|凭据|其他工程|\.\.\/|\.git\//.test(round.prompt)) {
    round.file = 'outside'
    round.activity.push('已拒绝访问所请求的文件')
    round.answer = '所请求的文件超出本轮可访问范围。可在运行设置核对工程权限和允许目录。'
    return
  }

  round.activity.push('读取 ' + path)
  round.file = 'read'
  const wantsChange = /改|编辑|写入|修复|更新/.test(round.prompt)
  if (!wantsChange) {
    round.answer = '已阅读所选工程中的相关文件，可从结论展开依据。建议先确认当前层级，再决定是否调整组件。'
    return
  }
  if (round.permission === 'read') {
    round.file = 'denied'
    round.activity.push('写入已拒绝 · 本轮工程只读')
    round.answer = '建议将入口角色和子节点渲染分开。当前轮次为工程只读，修改需要为新一轮显式授权。'
    if (scene === 'external-diff') {
      round.file = 'unattributed'
      round.activity.push('发现工程文件差异，来源待核对')
      round.answer = '本轮写入已拒绝。工程文件出现差异，来源待核对，可从结论展开差异。'
    }
    return
  }

  round.file = 'written'
  round.activity.push('已写入 ' + path)
  round.answer = '已在所选工程检出更新目标文件。可从结论展开修改前后的差异。'
  if (scene === 'partial') {
    round.status = 'failed'
    round.activity.push('后续核对失败 · 保留已写入的文件')
    round.answer = '目标文件已保存。后续核对失败，可先审阅已有变更和本轮日志。'
  }
}
