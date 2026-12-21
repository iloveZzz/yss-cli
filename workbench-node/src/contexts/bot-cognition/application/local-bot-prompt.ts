import type { BotPermission } from '../../../protocol/contracts/bot-access.js'
import { audienceChoice } from '../../../protocol/contracts/bot-matter.js'
import { z } from 'zod'
import {
  compileMemoryContext,
  formatSkillPointerIndexBlock,
} from './memory-context-compiler.js'
import type { BotFolderScope } from './admin/admin-types-and-options.js'
import { identifier, opaqueId } from '../../../protocol.js'
import { composerReferences } from '../../../protocol/contracts/bot-composer.js'
import { userImageAttachmentsSchema } from '../../../protocol/contracts/bot-media.js'
import type { ModelRow } from '../../../store.js'

export type { BotFolderScope }

export const PREVIEW_BYTES = 16 * 1024
export const BOT_SETUP_PROPOSAL_KIND = 'botSetupProposal'
export const BOT_SETUP_RECEIPT_KIND = 'botSetupReceipt'

export { PROFILE_INSTRUCTIONS } from '../../../protocol/contracts/bot-profiles.js'

export const sendSchema = z.object({
  requestId: identifier,
  prompt: z.string().max(32 * 1024),
  assistantId: identifier,
  retryRoundId: identifier.optional(),
  expectedRuntime: z.object({
    thinkingLevel: z.string().max(64).nullable().optional(),
    host: z.string().min(1).max(32),
    model: z.object({ provider: z.string().max(64), id: z.string().max(128) }).nullable(),
  }).optional(),
  approvedOpinions: z.object({
    root: identifier, roundIds: z.array(identifier).max(32), hostTag: z.string().length(64),
  }).strict().optional(),
  routeDecision: z.string().length(64).optional(),
  approveChannelWrites: z.array(identifier).min(1).max(100).optional(),
  deliveryTags: z.record(identifier, z.string().length(64)).optional(),
  expectedDefaultId: identifier.optional(),
  audience: audienceChoice.optional(),
  expectedHostId: identifier.optional(),
  channelProject: identifier.optional(),
  expectedChannelProject: identifier.optional(),
  turnPolicy: z.union([
    z.object({ action: z.enum(['preview', 'question']) }).strict(),
    z.object({ action: z.literal('edit'), permission: z.enum(['requestEdit', 'fullAccess']),
      source: z.object({ id: identifier, at: z.string().max(64), path: z.string().min(1).max(512) }).strict().optional(),
    }).strict(),
  ]).optional(),
  recipientIds: z.array(identifier).max(100).optional(),
  matterId: opaqueId.optional(),
  draftMatterId: opaqueId.optional(),
  replyMatterId: opaqueId.optional(),
  confirmedMatterVersion: z.int().positive().optional(),
  newMatter: z.boolean().optional(),
  version: z.int().nonnegative(),
  draftVersion: z.int().nonnegative(),
  grantId: identifier.nullable(),
  composerReferences: composerReferences.optional(),
  images: userImageAttachmentsSchema.optional(),
  homeId: identifier.optional(),
  specChange: z.object({ specId: identifier, sourceDigest: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  scopeRef: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  scopeVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict()

export const inputSchema = z.object({
  requestId: z.string().min(1).max(256),
  value: z.unknown(),
}).strict()

export interface FileDiffRecord {
  mixed?: boolean
  restored?: boolean
  later?: boolean
  binary?: boolean
  hidden?: boolean
  workspace?: { root: string; relative: string; verify: () => Promise<void> }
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
  kind: 'model' | 'reasoning' | 'tool' | 'wait'
  title: string
  start: number
  end: number | null
  outcome: 'completed' | 'failed' | 'denied' | 'stopped' | 'unknown' | null
  error: string | null
  errorDetail?: string | null
  errorCode?: string | null
  exitCode?: number | null
  masked?: boolean
  truncated?: boolean
  questionId: string | null
  source?: 'workbench' | 'builtin' | 'extension' | null
  operation?: string | null
  toolCallId?: string | null
  target?: string | null
  detail?: string | null
  waitType?: 'question' | 'structuredInput' | 'writeApproval' | 'guiForeground' | 'guiUpload' | 'guiHandoff' | null
  waitResolution?: 'pending' | 'answered' | 'approved' | 'denied' | 'invalidated' | 'stopped' | 'closed' | 'timedOut' | null
  charCount?: number | null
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
    case 'host_permission_denied':
      return '宿主权限策略拒绝了本次调用。'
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
  const op = typeof operation === 'string' ? operation.trim() : ''
  switch (op.replace(/^(?:mcp__yss__|yss_)(?=git_)/, '')) {
    case 'git_status':
      return '查看 Git 状态'
    case 'git_diff':
      return '核对 Git 差异'
    case 'git_push':
      return '推送当前话题分支'
    case 'git_commit':
      return '请求本地 Git 提交'
    case 'home_workspace':
      return '操作 Home 工程与规格'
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
    case 'find':
    case 'glob':
      return '查找工程文件'
    case 'bash':
    case 'command':
      return '执行命令'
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
    case 'web_search':
      return '联网搜索'
    case 'fetch_content':
    case 'fetch':
      return '抓取网页内容'
    case 'get_search_content':
      return '读取搜索详情'
    case 'run_subagent':
      return '只读子代理'
    case 'subagent':
      return '委派子代理'
    case 'codemode':
      return '执行代码沙箱'
    case 'tool_search':
      return '检索扩展工具'
    case 'lsp':
      return '语言服务查询'
    case 'mcp':
      return '调用 MCP 工具'
    case 'cua_list_apps':
      return '枚举运行应用'
    case 'cua_list_windows':
      return '枚举可见窗口'
    case 'cua_get_window_state':
      return '观测原生窗口'
    case 'cua_capture_screenshot':
      return '轻量截屏'
    case 'cua_verify_state':
      return '断言原生控件'
    case 'cua_launch_app':
      return '启动白名单应用'
    case 'cua_click':
      return '点击原生控件'
    case 'cua_type_text':
      return '输入文本'
    case 'cua_set_value':
      return '语义设值'
    case 'cua_press_key':
      return '发送按键'
    case 'cua_hotkey':
      return '发送快捷键'
    case 'cua_scroll':
      return '滚动窗口'
    case 'cua_drag':
      return '拖拽元素'
    case 'cua_invoke_menu':
      return '调用应用菜单'
    case 'cua_set_window_frame':
      return '调整窗口区域'
    case 'cua_run_steps':
      return '原生批量操作'
    case 'cua_run_script':
      return '执行原生脚本'
    case 'cua_browser_run_steps':
      return '核验浏览器场景'
    case 'cua_browser_prepare':
      return '准备受控浏览器'
    case 'cua_request_human_handoff':
      return '申请人工浏览器接管'
    case 'cua_get_browser_state':
      return '观测隔离页面'
    case 'cua_browser_navigate':
      return '隔离浏览器导航'
    case 'cua_browser_click':
      return '页面类型化点击'
    case 'cua_browser_type':
      return '页面类型化输入'
    case 'cua_browser_pointer':
      return '页面指针交互'
    case 'cua_browser_dialog':
      return '处理页面弹窗'
    case 'cua_browser_set_input_files':
      return '上传本地文件'
    case 'cua_browser_download':
      return '受控隔离下载'
    case 'cua_get_guide':
      return '查阅受控 GUI 指引'
    case 'list_delegate_bots':
      return '发现可委派 Bot'
    case 'delegate_to_bot':
      return '委派任务给其他 Bot'
    case 'follow_up_delegation':
      return '向委派子任务续轮追问'
    case 'read_delegation_result':
      return '读取子任务完整结果'
    case 'cancel_delegation':
      return '中止跨 Bot 委派子任务'
    default:
      return op || '工具调用'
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
  onBudget?: (report: ReturnType<typeof compileMemoryContext>['budgetReport']) => void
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
  homeWorkspace?: boolean
  accessMode?: BotPermission
  folderScope: BotFolderScope | null
  referenceText: string | null
  expectedDelivery: string[]
  priorTurns: Array<{ assistantName: string, prompt: string, reply: string }>
  guiGuidance?: string | null
}): string {
  const mode = params.accessMode === 'requestEdit'
    ? '本轮访问权限为「先询问」。通过受控工具读取允许的文件，首个合法 write 或 edit 调用由工作台暂停并请求操作人确认。'
    : params.accessMode === 'fullAccess'
      ? (params.homeWorkspace
          ? '本轮访问权限为「完全访问」，可直接通过 home_workspace（先 select 再 edit / write）在有效工作区范围内读写工程文件。'
          : '本轮访问权限为「完全访问」，在有效工作区范围内通过受控工具直接读写。')
      : params.accessMode === 'readOnly' ? '本轮为只读，只使用允许的读取工具。' : ''
  const { prompt, budgetReport } = compileMemoryContext(params)
  params.onBudget?.(budgetReport)
  return mode && params.resumedTurn ? mode + '\n\n' + prompt : prompt
}

/**
 * Normal (non-delivery) Bot conversation turn orchestration, trace replay, and workspace evidence service.
 */
