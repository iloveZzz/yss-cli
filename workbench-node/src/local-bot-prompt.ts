import { z } from 'zod'
import type { BotFolderScope } from './local-bots-admin.js'
import { identifier } from './protocol.js'
import type { ModelRow } from './store.js'

export const PREVIEW_BYTES = 16 * 1024

export const PROFILE_INSTRUCTIONS: Record<string, string> = {
  spec: '负责需求澄清、业务规格编制、验收边界设计与原型核对；只依据真实代码、文档和接口，不虚构未确认细节。',
  frontend: '负责前端页面结构、交互逻辑、状态流与可访问性实现及核对；优先复用现有组件与设计规范。',
  backend: '负责后端接口、领域建模、持久化映射、并发保护与验证核对；遵循既有工程约定。',
  custom: '',
}

export const sendSchema = z.object({
  requestId: identifier,
  prompt: z.string().max(32 * 1024),
  assistantId: identifier,
  version: z.int().nonnegative(),
  draftVersion: z.int().nonnegative(),
  grantId: identifier.nullable(),
}).strict()

export const inputSchema = z.object({
  requestId: z.string().min(1).max(256),
  value: z.unknown(),
}).strict()

export interface FileDiffRecord {
  path: string
  before: string | null
  after: string | null
  beforeDigest: string | null
  afterDigest: string | null
  beforeTruncated: boolean
  afterTruncated: boolean
}

export interface TraceStep {
  id: string
  kind: 'model' | 'tool' | 'wait' | 'request'
  title: string
  start: number
  end: number | null
  outcome: 'completed' | 'failed' | 'stopped' | 'unknown' | null
  error: string | null
  questionId: string | null
}

export function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ModelRow) : {}
}

export function asArray(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value.filter((v): v is ModelRow => Boolean(v && typeof v === 'object' && !Array.isArray(v))) : []
}

export function epochMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function failureLabel(code: unknown): string {
  switch (typeof code === 'string' ? code : '') {
    case 'permission_denied':
    case 'read_only':
    case 'project_read_only':
      return '本轮工程权限不允许此操作。'
    case 'path_outside_scope':
      return '请求超出本轮工程范围。'
    case 'protected_path':
      return '受保护对象无法访问。'
    case 'path_not_reviewable':
      return '该文件不支持受控编辑。'
    case 'missing_path':
    case 'not_found':
      return '目标路径不存在。'
    case 'concurrent_change':
    case 'workspace_changed':
    case 'baseline_changed':
    case 'changed_after_read':
      return '工程或文件在本轮运行中发生变化。'
    case 'file_not_observed':
    case 'read_before_write':
      return '编辑前需读取当前文件。'
    case 'edit_match':
    case 'edit_conflict':
      return '编辑目标无法唯一匹配。'
    case 'invalid_input':
    case 'invalid_path':
      return '工具参数无效。'
    default:
      return '宿主报告该调用未成功。'
  }
}

export function toolTitle(operation: unknown): string {
  switch (typeof operation === 'string' ? operation : '') {
    case 'read':
      return '读取工程文件'
    case 'write':
      return '写入工程文件'
    case 'edit':
      return '编辑工程文件'
    case 'ls':
      return '列出工程文件'
    case 'grep':
      return '搜索工程文件'
    case 'update_plan':
      return '更新执行计划'
    case 'ask_bot_question':
      return '发布待答问题'
    default:
      return '工具调用'
  }
}

export function decodePreview(bytes?: Buffer | null): { text: string | null, truncated: boolean } {
  if (!bytes) return { text: null, truncated: false }
  if (bytes.includes(0)) return { text: null, truncated: bytes.length > PREVIEW_BYTES }
  const truncated = bytes.length > PREVIEW_BYTES
  const slice = truncated ? bytes.subarray(0, PREVIEW_BYTES) : bytes
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: !truncated }).decode(slice),
      truncated,
    }
  } catch {
    return { text: null, truncated }
  }
}

export function composeBotPrompt(params: {
  prompt: string
  assistantName: string
  profileInstruction: string
  assistantInstruction: string
  channelInstruction: string | null
  channelPurpose?: string
  memberDuty?: string
  memories: string[]
  projectFacts?: Array<{ topic: string, text: string }>
  skills: Array<{ name: string, content: string }>
  checkout: ModelRow | null
  edit: boolean
  folderScope: BotFolderScope | null
  referenceText: string | null
  expectedDelivery: string[]
  priorTurns: Array<{ assistantName: string, prompt: string, reply: string }>
}): string {
  const sections: string[] = []
  sections.push(`你是 YSS 工作台助手「${params.assistantName}」。请直接围绕本轮需求准确作答。`)
  if (params.profileInstruction) sections.push(`# Profile 默认规则\n${params.profileInstruction}`)
  if (params.assistantInstruction.trim()) sections.push(`# 角色指令\n${params.assistantInstruction.trim()}`)
  if (params.channelInstruction !== null) {
    const channelLines: string[] = []
    if (params.channelInstruction.trim()) channelLines.push(`频道指令：${params.channelInstruction.trim()}`)
    if (params.channelPurpose?.trim()) channelLines.push(`频道用途：${params.channelPurpose.trim()}`)
    if (params.memberDuty?.trim()) channelLines.push(`你的分工：${params.memberDuty.trim()}`)
    if (channelLines.length) sections.push(`# 频道协作说明\n${channelLines.join('\n')}`)
  }
  if (params.memories.length) {
    sections.push(
      `# 已保存记忆\n以下为经用户确认的长期偏好，请按当前任务相关性采用，明确的本轮要求优先：\n${params.memories.map((m, idx) => `${idx + 1}. ${m}`).join('\n')}`,
    )
  }
  if (params.projectFacts?.length) {
    sections.push(
      `# 项目只读共享事实（按当前工程隔离）\n以下为经人工审核确认的工程客观约束与术语事实，仅适用于当前工程：\n${params.projectFacts.map((f, idx) => `${idx + 1}. [${f.topic}] ${f.text}`).join('\n')}`,
    )
  }
  if (params.skills.length) {
    const skillBlocks = params.skills.map(skill =>
      skill.content.trim()
        ? `## 已分配技能「${skill.name}」\n仅在任务适用时遵循以下技能规范，且不得越过本轮权限边界：\n${skill.content.trim()}`
        : `## 已分配技能「${skill.name}」`,
    )
    sections.push(`# 启用技能\n${skillBlocks.join('\n\n')}`)
  }
  if (params.checkout) {
    const dirs = params.folderScope?.mode === 'selected' ? Object.keys(params.folderScope.directories) : []
    const scopeLine = dirs.length ? `允许目录：${dirs.join('、')}` : '允许范围：工程内非保护路径'
    const modeLine = params.edit
      ? '本轮已获得受控编辑授权，仅可使用 yss 工具的 read / edit / write 在允许范围内修改工程文件。'
      : '本轮处于只读模式，仅可通过 yss read 工具查看允许范围内的工程文件，禁止修改工程文件。'
    sections.push(
      `# 关联工程与权限\n工程：${String(params.checkout.name ?? params.checkout.projectId)}\n分支：${String(params.checkout.branch ?? '分离 HEAD')} (${String(params.checkout.head ?? '')})\n${scopeLine}\n${modeLine}`,
    )
  } else {
    sections.push('# 工作范围\n当前会话未关联登记工程（独立只读讨论模式）。')
  }
  sections.push(
    '# 可用交互工具\n当任务必须由用户做出关键决策、确认取舍或从多个可选方案中选择时，请调用 `ask_bot_question` 工具（或 `mcp__yss__ask_bot_question`）向用户提问并等待答复；复杂多步骤任务可调用 `update_plan`（或 `mcp__yss__update_plan`）汇报并更新执行步骤。',
  )
  if (params.referenceText) {
    sections.push(`# 引用上下文\n${params.referenceText}`)
  }
  if (params.expectedDelivery.length) {
    sections.push(`# 本轮预期交付物\n${params.expectedDelivery.map(d => `- ${d}`).join('\n')}`)
  }
  if (params.priorTurns.length) {
    const historyLines = params.priorTurns.map(
      (t, i) => `### 第 ${i + 1} 轮\n用户：${t.prompt}\n助手「${t.assistantName}」：${t.reply || '（无文本结论）'}`,
    )
    sections.push(`# 同会话前序上下文\n${historyLines.join('\n\n')}`)
  }
  sections.push(`# 用户本轮任务\n${params.prompt}`)
  return sections.join('\n\n')
}

/**
 * Normal (non-delivery) Bot conversation turn orchestration, trace replay, and workspace evidence service.
 */
