import type { BotPermission } from '../../../protocol/contracts/bot-access.js'
import { z } from 'zod'
import {
  compileMemoryContext,
  formatSkillPointerIndexBlock,
} from './memory-context-compiler.js'
import type { BotFolderScope } from '../infrastructure/local-bots-admin.js'
import { identifier } from '../../../protocol.js'
import { composerReferences } from '../../../protocol/contracts/bot-composer.js'
import type { ModelRow } from '../../../store.js'

export type { BotFolderScope }

export const PREVIEW_BYTES = 16 * 1024
export const BOT_SETUP_PROPOSAL_KIND = 'botSetupProposal'
export const BOT_SETUP_RECEIPT_KIND = 'botSetupReceipt'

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
  composerReferences: composerReferences.optional(),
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
    case 'unsafe_path':
      return '目标路径受保护、超出范围或无法安全访问。'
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
    case 'no_checkout':
      return '会话未关联工程。'
    case 'tool_unavailable':
      return '本轮工作台工具通道不可用。'
    case 'tool_connection_lost':
      return '工作台工具连接中断。'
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
    case 'list_files':
      return '列出工程文件'
    case 'grep':
      return '搜索工程文件'
    case 'update_plan':
      return '更新执行计划'
    case 'ask_bot_question':
      return '发布待答问题'
    case 'ask_structured_input':
      return '发起结构化收集卡'
    case 'inspect_bot_setup':
      return '盘点工作台配置'
    case 'propose_bot_setup':
      return '生成配置变更提案'
    case 'run_verifier':
      return '运行受控验证'
    case 'search_memory_and_history':
      return '检索历史与记忆'
    case 'read_project_wiki':
      return '读取项目 Wiki'
    case 'read_skill':
      return '按需读取技能'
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

export function formatSkillPointerIndex(
  skills: ReadonlyArray<{ id: string, name: string, description: string, source: string }>,
): string | null {
  return formatSkillPointerIndexBlock(skills)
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
  dynamicMemories?: Array<{ topic: string, text: string }>
  projectFacts?: Array<{ topic: string, text: string }>
  dynamicProjectFacts?: Array<{ topic: string, text: string }>
  repoFactsBlock?: string | null
  recentWorkBrief?: string | null
  handoffSummaryBlock?: string | null
  deltaBlock?: string | null
  skillIndex?: Array<{ id: string, name: string, description: string, source: string }>
  skills?: Array<{ name: string, content: string }>
  resumedTurn?: boolean
  checkout: ModelRow | null
  edit: boolean
  accessMode?: BotPermission
  folderScope: BotFolderScope | null
  referenceText: string | null
  expectedDelivery: string[]
  priorTurns: Array<{ assistantName: string, prompt: string, reply: string }>
}): string {
  const mode = params.accessMode === 'requestEdit'
    ? '本轮访问权限为「先询问」。通过受控工具读取允许的文件，首个合法 write 或 edit 调用由工作台暂停并请求操作人确认。'
    : params.accessMode === 'fullAccess'
      ? '本轮访问权限为「完全访问」，在有效工作区范围内通过受控工具直接读写。'
      : params.accessMode === 'readOnly' ? '本轮为只读，只使用允许的读取工具。' : ''
  const prompt = compileMemoryContext(params).prompt
  return mode && params.resumedTurn ? mode + '\n\n' + prompt : prompt
}

/**
 * Normal (non-delivery) Bot conversation turn orchestration, trace replay, and workspace evidence service.
 */
