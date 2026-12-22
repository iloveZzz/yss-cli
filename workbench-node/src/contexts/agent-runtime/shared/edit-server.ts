import { rollbackWorkspaceFile, writeAtomicRegularFile } from './workspace-write.js'
import { inventoryOutput, specInventory } from './spec-inventory.js'
import { createEditQueue, homePathHint, type HomeFileScope, listAllowedFiles, resolveWorkspaceTarget, MAX_EDIT_FILE_BYTES } from './workspace-files.js'
import { fileToolDefinitions, homeActions, homeActionHint, HOME_ACTIONS, projectWikiDescription } from './file-tool-definitions.js'
import { normalizeMcodeResource } from './mcode-resource.js'
import { recoverClarification, skillInteractionFileInput, skillInteractionSchema, skillInteractionToolSchema, type SkillInteraction } from '../../../protocol/bot-skill-interaction.js'
import { readLocal } from '../../../kernel/app-paths.js'
import { createResultBatch, excerptOutput, filePage, requestedReadLength, resultBudget, type ContextExcerpt, type PageLedger } from './context-page.js'
import { pendingEdit } from './pending-edit.js'
import { wordToolDefinitions } from './word-tools.js'
import { createRetrievalKey, turnFailureHints } from './tool-diagnostics.js'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { z } from 'zod'
import { assertNoMemorySecrets, assertNoStructuredSecrets } from '../../../kernel/runtime/memory-security.js'
import { isProtectedFileName, isRelativeWithinRoot, isRepoFactFile, missing, normalizeRelativePath } from '../../../kernel/paths.js'
import { sameSecret, sha256, WorkbenchError } from '../../../protocol.js'

type RetrievalAudit = { toolCallId?: string; retrievalKey?: string }

const MAX_MCP_BODY_BYTES = 16 * 1024 * 1024

function realpathChecked(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    throw new WorkbenchError('NOT_FOUND', `找不到目标路径：${path}`, 404)
  }
}

export interface DshFileReadEvent {
  path: string
  digest: string
  bytes: number
}

export interface DshFileWriteEvent {
  path: string
  beforeDigest: string | null
  afterDigest: string
  bytesWritten: number
  mode: 'edit' | 'write'
  resource?: {before: Buffer|null;after:Buffer}
  beforeBytes?: Buffer | null
  afterBytes?: Buffer
}

export interface StructuredInputField {
  id: string
  label: string
  type: 'text' | 'textarea' | 'select' | 'date'
  required?: boolean
  placeholder?: string
  options?: string[]
  defaultValue?: string
}

export interface StructuredInputRequest {
  interaction?: SkillInteraction
  cardType: 'choice' | 'form' | 'draft' | 'confirm'
  title: string
  reason: string
  multiSelect?: boolean
  options?: Array<{ label: string, description?: string }>
  fields?: StructuredInputField[]
  draftLabel?: string
  draftContent?: string
  confirmPreview?: string
  confirmActions?: string[]
}

export interface McpToolDef { name: string; description: string; inputSchema: Record<string, unknown> }
export interface TextToolPack {
  definitions: ReadonlyArray<McpToolDef>
  invoke: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ text: string; isError?: boolean; errorCode?: string }>
}
export interface EditServerOptions {
  controlledHost?: 'delivery' | 'mandate'
  host?: 'pi' | 'dsh' | 'mcode' | 'opencode'
  root: string
  readOnly?: boolean
  allowFileTools?: boolean
  homeFile?: HomeFileScope
  allowedPath?: (relPath: string) => boolean
  canReadPath?: (relPath: string) => boolean
  canWritePath?: (relPath: string) => boolean
  verifyToolResult?: () => void
  verifyToolAccess?: (name: string) => Promise<void>
  skipUnchangedWrites?: boolean
  // Optional Bot receipts. A comparison is not a write event.
  onFileCompared?: (path: string, digest: string) => void
  onWriteRejected?: (path: string, reason: string) => void
  textToolErrorCodes?: boolean
  beforeWrite?: (target: { path: string; currentDigest: string | null; action: 'edit' | 'write'; proposedText?: () => string; documentSummary?: string; preview?: () => string | undefined }, signal: AbortSignal) => Promise<void>
  onFileRead?: (event: DshFileReadEvent) => Promise<void> | void
  onFileWritten: (event: DshFileWriteEvent) => Promise<void> | void
  onFileWriteFailed?: (event: { path: string, reason: string, uncertain?: boolean }) => Promise<void> | void
  onBoundaryViolation?: (event: { kind: 'read' | 'write', path: string, reason: string }) => Promise<void> | void
  onAskQuestion?: (input: { prompt: string, reason: string, options: string[] }, signal: AbortSignal) => Promise<string>
  onAskStructuredInput?: (input: StructuredInputRequest, signal: AbortSignal) => Promise<string>
  onUpdatePlan?: (steps: Array<{ title: string, status: 'pending' | 'inProgress' | 'completed' }>) => Promise<void> | void
  workspaceFilesOnly?: boolean
  onHomeWorkspace?: (args: Record<string, unknown>, signal: AbortSignal) => Promise<{
    text: string, memberContext?: string, isError?: boolean, errorCode?: string
  }>
  onRunVerifier?: (input: { verifierId: string, target?: string }) => Promise<{ text: string, isError?: boolean }>
  onInspectBotSetup?: (input: { scope?: 'overview' | 'assistant' | 'channel', id?: string, name?: string }) => Promise<{ text: string, isError?: boolean }>
  onProposeBotSetup?: (input: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }>
  /** FR-04.2: Strictly read-only retrieval tools — denials NEVER trigger Mandate onBoundaryViolation! */
  onSearchMemoryAndHistory?: (input: { query: string, scope?: string, since?: string, cursor?: string }, signal?:AbortSignal, budget?:number, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadProjectWiki?: (input: { action: 'list' | 'search' | 'read', target?: 'project' | 'home', path?: string, query?: string }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  onReadSkill?: (input: { skillId: string, reference?: string }, audit?: RetrievalAudit) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  /** Governed Word (.docx) document analysis & template/generation tools available across all Bot sessions. */
  onReadWordDocument?: (input: { path: string, maxChars?: number, includeHeadersFooters?: boolean, includeComments?: boolean }) => Promise<{ text: string, isError?: boolean, errorCode?: string }>
  workspaceWordOnly?: boolean
  onWriteWordDocument?: (
    input: {
      outputPath: string
      outputTarget?: 'staging' | 'workspace'
      templatePath?: string
      replacementsJson?: string
      contentMarkdown?: string
      appendMarkdown?: string
      title?: string
    },
    signal?: AbortSignal,
  ) => Promise<{ text: string, isError?: boolean, errorCode?: string, workspaceWrite?: { path: string, bytes: Buffer } }>
  /** FR-08.2 / CM-Q10: Explicit authorization predicate for CONTEXT.md / docs/project-facts.md writes (default false). */
  allowRepoFactWrite?: (relPath: string) => boolean
  onContextExcerpt?: (event: ContextExcerpt) => void
  onContextReduction?: (stats: { changed:number; removed:number; used:number; size:number }) => void
  resultBatch?: (requested: number) => number
  pageLedger?: PageLedger
  searchVersions?: ReadonlyMap<string, string>
  /** Live context watermark provider for mid-turn context explosion alerts. */
  getContextWatermark?: () => {
    used: number | null
    size: number | null
    ratio: number | null
    warningLevel: 'none' | 'normal' | 'warn75' | 'warn90' | 'unknown'
  } | null
  /** Governed read-only OCR tools (FR-07): safe under readOnly sandbox, zero shell interpolation. */
  gitTools?: TextToolPack
  ocrTools?: TextToolPack
  /** Governed Cua GUI control tool proxy (FR-02.1): unified across Pi (including sandboxed) and DSH. */
  cuaTools?: {
    definitions: ReadonlyArray<McpToolDef>
    invoke: (name: string, args: Record<string, unknown>, signal?: AbortSignal, toolCallId?: string) => Promise<{
      content: Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>
      isError?: boolean; errorCode?: string
    }>
  }
  /** Multi-Bot delegation tools (Stage 1 Spec FR-01–FR-08): unified across Pi and DSH. */
  subagentTools?: TextToolPack
  channelHomeTools?: TextToolPack
  delegationTools?: TextToolPack
}

export interface EditServerHandle {
  readonly toolsListed?: boolean
  readonly readOnly?: boolean
  readonly controlledHost?: 'delivery' | 'mandate'
  retrievalKey?: ReturnType<typeof createRetrievalKey>
  port: number
  token: string
  allowFileTools: boolean
  interactiveTools: boolean
  structuredInputTools: boolean
  setupTools: boolean
  verifierTools: boolean
  homeWorkspaceTools?: boolean
  workspaceFileTools?: boolean
  wordDocumentTools?: boolean
  /** An unavailable isolated browser must not enable a different browser extension. */
  browserUnavailable?: boolean
  cuaTools?: ReadonlyArray<McpToolDef>
  subagentTools?: ReadonlyArray<McpToolDef>
  channelHomeTools?: ReadonlyArray<McpToolDef>
  delegationTools?: ReadonlyArray<McpToolDef>
  gitTools?: ReadonlyArray<McpToolDef>
  ocrTools?: ReadonlyArray<McpToolDef>
  invoke?: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<ReturnType<typeof mcpToolResult>>
  readonlyRetrievalTools: boolean
  descriptor: () => Record<string, unknown>
  arm: () => void
  disarm: () => void
  waitSettled: (timeoutMs?: number) => Promise<boolean>
  close: () => Promise<void>
}

export { isProtectedFileName, isRelativeWithinRoot, normalizeRelativePath }

function readJsonBody(req: IncomingMessage, limitBytes: number): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limitBytes) {
        rejectBody(new WorkbenchError('INVALID_INPUT', 'MCP 请求体积超过限制。'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        rejectBody(new WorkbenchError('INVALID_INPUT', 'MCP JSON 无效。'))
      }
    })
    req.on('error', rejectBody)
  })
}

function mcpToolResult(text: string, isError = false, errorCode?: string): {
  content: Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>
  isError?: boolean
  structuredContent?: { errorCode: string }
} {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
    ...(errorCode ? { structuredContent: { errorCode } } : {}),
  }
}

function mcpMultimodalToolResult(
  content: Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>,
  isError = false,
  errorCode?: string,
) {
  return {
    content: content.length > 0 ? content : [{ type: 'text' as const, text: '' }],
    ...(isError ? { isError: true } : {}),
    ...(errorCode ? { structuredContent: { errorCode } } : {}),
  }
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * Start a loopback authenticated HTTP MCP file server (`read`, `edit`, `write`) for isolated DSH Delivery turns.
 * Guarantees strong SQLite write persistence by atomically rolling back workspace files if persistence fails.
 */
export async function startEditServer(options: EditServerOptions): Promise<EditServerHandle> {
  const allowFileTools = options.allowFileTools !== false
  const interactiveTools = Boolean(options.onAskQuestion || options.onUpdatePlan)
  const realRoot = allowFileTools ? realpathChecked(options.root) : ''
  const token = randomBytes(24).toString('hex')
  const expectedAuth = `Bearer ${token}`
  let armed = false
  let closed = false
  let inFlight = 0
  const idleWaiters: Array<() => void> = []

  const finishOp = () => {
    inFlight -= 1
    if (inFlight <= 0) {
      inFlight = 0
      while (idleWaiters.length) idleWaiters.shift()?.()
    }
  }

  const allowRead = (relPath: string): boolean => {
    if (options.canReadPath) return options.canReadPath(relPath)
    if (options.allowedPath) return options.allowedPath(relPath)
    return true
  }

  const allowWrite = (relPath: string): boolean => {
    if (options.canWritePath) return options.canWritePath(relPath)
    if (options.allowedPath) return options.allowedPath(relPath)
    return true
  }

  const hint = turnFailureHints()
  const retrieval = options.host === 'mcode' || options.host === 'opencode' ? createRetrievalKey() : undefined
  const paged: PageLedger = options.pageLedger ?? new Map()
  const serializeEdit = createEditQueue()
  const cardInput = allowFileTools ? skillInteractionFileInput.transform(async (input): Promise<SkillInteraction> => {
    const parts = [input.spec, input.prototypeHtml, input.guide]
    if (parts.some(value => typeof value === 'object')) {
      await options.verifyToolAccess?.('read')
      if (closed || !armed) throw new WorkbenchError('CANCELED', '工具通道已撤回。', 409)
    }
    const snapshot = (value: typeof parts[number]) => {
      if (typeof value !== 'object') return value
      const path = normalizeRelativePath(value.path)
      const seen = paged.get(path)
      if (!allowRead(path)) throw new WorkbenchError('FORBIDDEN', '预览文件超出本轮可读范围。', 403)
      if (!seen || seen.through !== seen.total)
        throw new WorkbenchError('INCOMPLETE_READ', '预览前请在本轮完整读取文件。', 409)
      const bytes = readLocal(resolveWorkspaceTarget(realRoot, path).absPath, MAX_EDIT_FILE_BYTES)
      if (sha256(bytes) !== seen.digest)
        throw new WorkbenchError('CONCURRENT_CHANGE', '预览文件已变化，请重新读取核对。', 409)
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
    return { ...input, spec: snapshot(input.spec), prototypeHtml: snapshot(input.prototypeHtml), guide: snapshot(input.guide) }
  }).pipe(skillInteractionSchema) : skillInteractionSchema
  const allocate = options.resultBatch ?? createResultBatch(() => options.getContextWatermark?.())
  const deferred = '已暂缓大批读取。请先核对在途回执和已读范围，整理后从未读位置继续。'
  const handleToolCall = async (name: string, args: Record<string, unknown>, questionSignal?: AbortSignal, toolCallId?: string, retrievalKey?: string) => {
    if (!armed || closed || questionSignal?.aborted) return mcpToolResult('工具通道当前未启用或已撤回。', true, 'tool_unavailable')

    if (name === 'ask_bot_question') {
      if (!options.onAskQuestion || !questionSignal) {
        return mcpToolResult('当前会话未启用提问工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        prompt: z.string().trim().min(1, '问题内容不能为空').max(4000, '问题内容过长'),
        reason: z.string().trim().max(4000, '说明内容过长').optional().default(''),
        options: z.array(z.string().trim().min(1, '选项不能为空').max(512, '选项过长')).max(5, '选项最多 5 项').optional().default([]),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? '提问参数无效。', true, 'invalid_input')
      }
      const answer = await options.onAskQuestion(parsed.data, questionSignal)
      return mcpToolResult(answer.trim() ? answer : '（用户未填写文字，已确认继续）')
    }

    if (name === 'ask_structured_input') {
      if (!options.onAskStructuredInput || !questionSignal) {
        return mcpToolResult('当前会话未启用结构化交互收集卡工具。', true, 'tool_unavailable')
      }
      const forbiddenSecretKeyRe = /(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|bearer|credential|auth[_-]?code|密码|私钥|密钥|凭据|口令|令牌)/i
      const parsed = await z.object({
        interaction: cardInput.optional(),
        cardType: z.enum(['choice', 'form', 'draft', 'confirm']),
        title: z.string().trim().min(1, '标题不能为空').max(400),
        reason: z.string().trim().max(1000).optional().default(''),
        multiSelect: z.boolean().optional().default(false),
        options: z.array(z.object({
          label: z.string().trim().min(1).max(200),
          description: z.string().trim().max(400).optional(),
        })).max(10).optional(),
        fields: z.array(z.object({
          id: z.string().trim().min(1).max(64),
          label: z.string().trim().min(1).max(120),
          type: z.enum(['text', 'textarea', 'select', 'date']),
          required: z.boolean().optional().default(false),
          placeholder: z.string().trim().max(200).optional(),
          options: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
          defaultValue: z.string().max(1000).optional(),
        })).max(6, '短表单字段上限为 6 个').optional(),
        draftLabel: z.string().trim().max(120).optional(),
        draftContent: z.string().max(16 * 1024).optional(),
        confirmPreview: z.string().max(4000).optional(),
        confirmActions: z.array(z.string().trim().min(1).max(64)).min(2).max(3).optional(),
      }).safeParseAsync(recoverClarification(args))
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        if (issue?.path[0] === 'interaction' && ['spec', 'prototypeHtml', 'guide'].includes(String(issue.path[1]))) {
          return mcpToolResult(`预览材料 ${String(issue.path[1])} 无效，请提供完整原文` +
            (allowFileTools ? '或 {"path":"本轮已读完或写入的工程相对路径"}' : '') + '，不要重复提交占位符。', true, 'invalid_input')
        }
        return mcpToolResult('请检查 ' + (issue?.path.join('.') || '卡片') + '。' +
          (issue?.message ?? '结构化收集卡参数无效。') + ' 如需澄清，请改用 ask_bot_question 在原轮提问并等待答复，不展示协议 JSON。', true, 'invalid_input')
      }
      const data = parsed.data
      // Allow login terminology only on structured choices.
      const sensitive = (text: string) => {
        if (data.interaction?.purpose !== 'clarify' || !data.interaction.questions?.every(q => q.choices.length >= 2))
          return forbiddenSecretKeyRe.test(text)
        if (/输入|填写|提供|发送|粘贴|告诉|你的|您的|真实|实际值|提交|上传|give|paste|enter|provide/i.test(text))
          return forbiddenSecretKeyRe.test(text)
        return forbiddenSecretKeyRe.test(text.replace(/(?:账号|帐号|账户|用户名)?[+与和、/]?密码(?:登录|登陆|认证|校验|策略|规则|错误|为空|提示)/g, ''))
      }
      if (sensitive(data.title) || sensitive(data.reason)) {
        return mcpToolResult('结构化收集卡严禁索取密码、私钥、API Key、Token 或凭据。', true, 'forbidden')
      }
      if (data.cardType === 'choice' && (!data.options || data.options.length === 0)) {
        return mcpToolResult('choice 收集卡须至少提供 1 个选项。', true, 'invalid_input')
      }
      if (data.interaction) {
        if (data.cardType !== 'form' || data.fields?.length || data.options?.length || data.draftContent || data.confirmPreview) {
          return mcpToolResult('技能交互只使用 form + interaction，不可混合普通字段。', true, 'invalid_input')
        }
        for (const q of data.interaction.questions ?? []) {
          if (forbiddenSecretKeyRe.test(q.id) || sensitive(q.prompt) || q.choices.some(c => sensitive(c.label))) {
            return mcpToolResult('不得索取敏感凭据。', true, 'forbidden')
          }
        }
        try {
          assertNoMemorySecrets('skill-interaction', JSON.stringify(data.interaction))
        } catch {
          return mcpToolResult('交互材料疑似包含敏感凭据。', true, 'forbidden')
        }
      } else if (data.cardType === 'form') {
        if (!data.fields || data.fields.length === 0) {
          return mcpToolResult('form 收集卡须至少提供 1 个字段（最多 6 个）。', true, 'invalid_input')
        }
        for (const f of data.fields) {
          if (forbiddenSecretKeyRe.test(f.id) || forbiddenSecretKeyRe.test(f.label)) {
            return mcpToolResult(`字段「${f.label}」疑似索取敏感密钥或密码，按安全红线已拦截。`, true, 'forbidden')
          }
          if (f.defaultValue) {
            try {
              assertNoMemorySecrets(`structured-card-default-${f.id}`, f.defaultValue)
            } catch (e) {
              return mcpToolResult(e instanceof Error ? e.message : '字段默认值触发敏感凭据拦截。', true, 'forbidden')
            }
          }
        }
      }
      if (data.cardType === 'draft' && data.draftContent) {
        try {
          assertNoMemorySecrets('structured-card-draft-prefill', data.draftContent)
        } catch (e) {
          return mcpToolResult(e instanceof Error ? e.message : '草稿预填文本触发敏感凭据拦截。', true, 'forbidden')
        }
      }
      if (data.confirmPreview) {
        try {
          assertNoMemorySecrets('structured-card-confirm-preview', data.confirmPreview)
        } catch (e) {
          return mcpToolResult(e instanceof Error ? e.message : '确认预览文本触发敏感凭据拦截。', true, 'forbidden')
        }
      }
      const answer = await options.onAskStructuredInput(data, questionSignal)
      return mcpToolResult(answer.trim() ? answer : '（用户已完成或取消本次结构化收集）')
    }

    if (name === 'inspect_bot_setup') {
      if (!options.onInspectBotSetup) {
        return mcpToolResult('当前会话类型不允许盘点工作台 Bot 配置（仅系统搭建引导与普通单聊/频道开放）。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        scope: z.enum(['overview', 'assistant', 'channel']).optional().default('overview'),
        id: z.string().trim().max(128).optional(),
        name: z.string().trim().max(128).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'inspect_bot_setup 参数无效。', true, 'invalid_input')
      }
      const res = await options.onInspectBotSetup(parsed.data)
      return mcpToolResult(res.text, res.isError === true)
    }

    if (name === 'propose_bot_setup') {
      if (!options.onProposeBotSetup) {
        return mcpToolResult('当前会话类型不允许提交 Bot 配置变更提案（仅系统搭建引导与普通单聊/频道开放）。', true, 'tool_unavailable')
      }
      const res = await options.onProposeBotSetup(args)
      return mcpToolResult(res.text, res.isError === true)
    }

    if (name === 'update_plan') {
      if (!options.onUpdatePlan) {
        return mcpToolResult('当前会话未启用计划工具。', true)
      }
      const normalizeStepItem = (item: unknown): { title: string; status: 'pending' | 'inProgress' | 'completed' } | null => {
        if (typeof item === 'string') {
          const trimmed = item.trim()
          if (!trimmed) return null
          const prefixMatch = /^[\[【]\s*([^\]】]+?)\s*[\]】]\s*(.+)$/.exec(trimmed)
          if (prefixMatch) {
            const rawTag = prefixMatch[1]!.trim().toLowerCase()
            const title = prefixMatch[2]!.trim().slice(0, 512)
            if (!title) return null
            if (rawTag === '进行中' || rawTag === 'inprogress' || rawTag === 'in_progress' || rawTag === 'doing' || rawTag === 'active') {
              return { title, status: 'inProgress' }
            }
            if (rawTag === '已完成' || rawTag === '完成' || rawTag === 'completed' || rawTag === 'done') {
              return { title, status: 'completed' }
            }
            return { title, status: 'pending' }
          }
          return { title: trimmed.slice(0, 512), status: 'pending' }
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>
          const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 512) : ''
          const status = rec.status === 'pending' || rec.status === 'inProgress' || rec.status === 'completed' ? rec.status : 'pending'
          if (!title) return null
          return { title, status }
        }
        return null
      }
      const rawSteps = Array.isArray(args.steps) ? args.steps : []
      const normalizedSteps = rawSteps
        .map(normalizeStepItem)
        .filter((s): s is { title: string; status: 'pending' | 'inProgress' | 'completed' } => s !== null)
      if (normalizedSteps.length < 1 || normalizedSteps.length > 20 || normalizedSteps.length !== rawSteps.length) {
        return mcpToolResult('update_plan 参数无效：steps 须包含 1 到 20 条有效步骤（字符串数组如 ["[进行中] 步骤一"] 或对象数组）。请勿反复重试，直接继续主任务。', true)
      }
      await options.onUpdatePlan(normalizedSteps)
      return mcpToolResult('已更新本轮执行计划。')
    }

    if (name === 'home_workspace') {
      if (!options.onHomeWorkspace || !questionSignal) return mcpToolResult('当前会话没有 Home 工作区。', true, 'tool_unavailable')
      const mode = { filesOnly: options.workspaceFilesOnly, readOnly: options.readOnly }
      if (!homeActions(mode).some(action => action === args.action)) {
        const forbidden = HOME_ACTIONS.some(action => action === args.action)
        return mcpToolResult('当前工作区不支持此操作。' + homeActionHint(mode), true, forbidden ? 'forbidden' : 'invalid_input')
      }
      const result = await options.onHomeWorkspace(args, questionSignal)
      const response = mcpToolResult(result.text, result.isError, result.errorCode)
      if (result.memberContext) response.content.push({ type: 'text', text: result.memberContext })
      return response
    }

    if (name === 'run_verifier') {
      if (!options.onRunVerifier) {
        return mcpToolResult('当前会话未启用受控验证运行器。', true)
      }
      const parsed = z.object({
        verifierId: z.string().trim().min(1, 'verifierId 不能为空').max(64),
        target: z.string().trim().max(256).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'run_verifier 参数无效。', true)
      }
      const res = await options.onRunVerifier(parsed.data)
      return mcpToolResult(res.text, res.isError === true)
    }

    // FR-04.2: Strictly read-only retrieval tools — denials return structured tool error ONLY and NEVER trigger onBoundaryViolation!
    if (name === 'search_memory_and_history') {
      if (!options.onSearchMemoryAndHistory) {
        return mcpToolResult('当前会话未启用历史与记忆只读检索工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        query: z.string().max(400).optional().default(''),
        scope: z.string().max(64).optional(),
        since: z.string().max(64).optional(),
        cursor: z.string().max(128).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult('search_memory_and_history 参数无效。', true, 'invalid_input')
      }
      const requested = Math.min(6000, resultBudget(options.getContextWatermark?.()))
      const budget = options.onContextExcerpt ? allocate(requested) : requested
      if (budget < 800) return mcpToolResult(deferred, true, 'context_budget')
      const res = await options.onSearchMemoryAndHistory(parsed.data, questionSignal, budget, { toolCallId, retrievalKey })
      return mcpToolResult(res.text, res.isError === true, res.errorCode)
    }

    if (name === 'read_project_wiki') {
      if (!options.onReadProjectWiki) {
        return mcpToolResult('当前会话未启用项目 Wiki 只读工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        action: z.enum(['list', 'search', 'read']).default('list'),
        target: z.enum(['project', 'home']).optional().default('project'),
        path: z.string().max(512).optional(),
        query: z.string().max(256).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult('read_project_wiki 参数无效，请检查 ' + parsed.error.issues[0]?.path.join('.') + '。', true, 'invalid_input')
      }
      const res = await options.onReadProjectWiki(parsed.data, { toolCallId, retrievalKey })
      return mcpToolResult(res.text, res.isError === true, res.errorCode)
    }

    if (name === 'read_skill') {
      if (!options.onReadSkill) {
        return mcpToolResult('当前会话未启用技能只读读取工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        skillId: z.string().trim().min(1, 'skillId 不能为空').max(768),
        reference: z.string().max(512).regex(/^references\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_.-]+\.md$/u, '请使用技能正文声明的 references/ 下的 Markdown 文件。').optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'read_skill 参数无效。', true, 'invalid_input')
      }
      const res = await options.onReadSkill(parsed.data, { toolCallId, retrievalKey })
      return mcpToolResult(res.text, res.isError === true, res.errorCode)
    }

    let documentWrite: { bytes: Buffer, text: string } | undefined
    if (options.workspaceWordOnly && (name === 'read_word_document' || name === 'write_word_document')) {
      if (!allowFileTools) return mcpToolResult('本轮未关联工程。', true, 'no_checkout')
      try {
        const source = name === 'read_word_document' ? args.path : args.template_path
        if (source) {
          const path = normalizeRelativePath(source)
          if (!allowRead(path)) return mcpToolResult('文档不在允许范围内。', true, 'unsafe_path')
          resolveWorkspaceTarget(realRoot, path)
        }
        if (name === 'write_word_document') normalizeRelativePath(args.output_path)
      } catch {
        return mcpToolResult('仅允许使用工程内安全的相对路径。', true, 'unsafe_path')
      }
    }
    if (name === 'read_word_document') {
      if (!options.onReadWordDocument) {
        return mcpToolResult('当前会话未启用 Word 文档读取工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        path: z.string().trim().min(1, 'path 不能为空').max(1024),
        max_chars: z.number().int().min(1000).max(60000).optional(),
        include_headers_footers: z.boolean().optional(),
        include_comments: z.boolean().optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'read_word_document 参数无效。', true, 'invalid_input')
      }
      const res = await options.onReadWordDocument({
        path: parsed.data.path,
        maxChars: parsed.data.max_chars,
        includeHeadersFooters: parsed.data.include_headers_footers,
        includeComments: parsed.data.include_comments,
      })
      return mcpToolResult(res.text, res.isError === true, res.errorCode)
    }

    if (name === 'write_word_document') {
      if (!options.onWriteWordDocument) {
        return mcpToolResult('当前会话未启用 Word 文档生成工具。', true, 'tool_unavailable')
      }
      const parsed = z.object({
        output_path: z.string().trim().min(1, 'output_path 不能为空').max(512),
        output_target: z.enum(['staging', 'workspace']).optional(),
        template_path: z.string().trim().max(1024).optional(),
        replacements_json: z.string().max(100000).optional(),
        content_markdown: z.string().max(250000).optional(),
        append_markdown: z.string().max(250000).optional(),
        title: z.string().trim().max(256).optional(),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? 'write_word_document 参数无效。', true, 'invalid_input')
      }
      const res = await options.onWriteWordDocument({
        outputPath: parsed.data.output_path,
        outputTarget: parsed.data.output_target,
        templatePath: parsed.data.template_path || undefined,
        replacementsJson: parsed.data.replacements_json || undefined,
        contentMarkdown: parsed.data.content_markdown || undefined,
        appendMarkdown: parsed.data.append_markdown || undefined,
        title: parsed.data.title || undefined,
      }, questionSignal)
      if (!res.workspaceWrite || res.isError) return mcpToolResult(res.text, res.isError === true, res.errorCode)
      // Only the trusted renderer can supply binary bytes. Commit through the same path as text.
      documentWrite = { bytes: res.workspaceWrite.bytes, text: res.text }
      name = 'write'
      args = { path: res.workspaceWrite.path }
    }

    if (name.startsWith('cua_')) {
      if (!options.cuaTools) {
        return mcpToolResult('当前会话未启用桌面与浏览器控制工具（档位为 G0 或链路已锁定关闭）。', true, 'gui_disabled')
      }
      const res = await options.cuaTools.invoke(name, args, questionSignal, toolCallId)
      return mcpMultimodalToolResult(res.content, res.isError === true, res.errorCode)
    }

    if (name.startsWith('git_')) {
      const pack = options.gitTools
      if (options.readOnly && (name === 'git_commit' || name === 'git_push'))
        return mcpToolResult('当前工程为只读，无法执行 Git 写入。', true, 'forbidden')
      if (!pack?.definitions.some(tool => tool.name === name))
        return mcpToolResult('当前工程工具列表中没有这项 Git 操作。', true, 'forbidden')
      const result = await pack.invoke(name, args, questionSignal)
      return mcpToolResult(result.text, result.isError, result.errorCode)
    }
    const pack = name === 'channel_home' ? options.channelHomeTools : name === 'run_subagent' ? options.subagentTools :
      name.startsWith('ocr_') ? options.ocrTools : options.delegationTools
    if (pack?.definitions.some(def => def.name === name)) {
      const res = await pack.invoke(name, args, questionSignal)
      return mcpToolResult(res.text, res.isError === true, res.errorCode)
    }
    if (name.startsWith('ocr_')) return mcpToolResult('当前会话未绑定有效本地工程，无法调用受控只读 OCR 工具。', true, 'ocr_disabled')
    if (name === 'run_subagent') return mcpToolResult('本轮未启用子代理。', true, 'tool_unavailable')

    if (!allowFileTools) {
      return mcpToolResult('当前会话未关联登记工程，不支持工程文件工具。', true, 'no_checkout')
    }

    if (name === 'list_files') {
      try {
        if (options.homeFile && !args.inventory) {
          const hint = homePathHint(realRoot, args.dir, allowRead, options.homeFile, 'list')
          if (hint) return mcpToolResult(hint)
        }
        const listing = listAllowedFiles(realRoot, args.dir, allowRead, undefined, options.homeFile?.mayDescend)
        if (args.inventory === true && options.onContextExcerpt) {
          const inventory = await specInventory(realRoot, listing, allowRead, questionSignal, options.searchVersions)
          questionSignal?.throwIfAborted()
          if (closed || !armed) return mcpToolResult('工具通道已撤回。', true, 'tool_unavailable')
          await options.verifyToolAccess?.(name)
          if (inventory.rows.some(row => !allowRead(row.path))) return mcpToolResult('可见范围已变化。', true, 'unsafe_path')
          const { text, shown } = inventoryOutput(inventory, allocate)
          options.onContextExcerpt({ kind: 'inventory', tool: name, inventory,
            start: 0, end: shown, total: inventory.rows.length })
          return mcpToolResult(text)
        }
        const suffix = listing.skipped || listing.truncated ? '\n清单未完整返回，请缩小目录。' : ''
        return mcpToolResult((listing.files.join('\n') || '(无匹配文件)') + suffix)
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          await options.onBoundaryViolation?.({ kind: 'read', path: String(args.dir ?? ''), reason: error.message })
          return mcpToolResult(error.message, true, 'unsafe_path')
        }
        throw error
      }
    }

    let relPath: string
    try {
      relPath = normalizeRelativePath(args.path)
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        const kind = name === 'read' ? 'read' : 'write'
        await options.onBoundaryViolation?.({ kind, path: String(args.path ?? ''), reason: error.message })
        return mcpToolResult(error.message, true, 'unsafe_path')
      }
      throw error
    }

    if (name === 'read') {
      if (!allowRead(relPath)) {
        const reason = `路径不在本轮允许读取范围内：${relPath}`
        await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason })
        return mcpToolResult(reason, true, 'path_outside_scope')
      }
      let absPath: string
      try {
        absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          if (options.homeFile) homePathHint(realRoot, relPath, allowRead, options.homeFile, 'read')
          await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason: error.message })
          return mcpToolResult(error.message, true, 'unsafe_path')
        }
        throw error
      }
      const st = lstatSync(absPath, { throwIfNoEntry: !options.homeFile })
      if (!st && options.homeFile) homePathHint(realRoot, relPath, allowRead, options.homeFile, 'read')
      if (!st?.isFile()) return mcpToolResult(`路径不是可读取文件：${relPath}`, true, 'invalid_input')
      if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`文件过大（超过 512 KiB）：${relPath}`, true)
      const bytes = readFileSync(absPath)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const digest = sha256(bytes)
      const offset = typeof args.offset === 'number' ? args.offset : 0
      const seen = paged.get(relPath)
      if (options.onContextExcerpt && offset > 0 && (!seen || seen.digest !== args.digest || offset > seen.through)) {
        const hint = seen && seen.digest === digest && seen.through < seen.total
          ? `请从已读位置续读，使用 offset=${seen.through} 和 digest=${seen.digest}。`
          : '请省略 offset 和 digest，从当前检出的文件开头重新读取。'
        return mcpToolResult('无法从指定位置续读。' + hint, true, 'incomplete_read')
      }
      const length = requestedReadLength(text, offset, options.homeFile?.lineLimit)
      const limit = options.onContextExcerpt ? allocate(length) : length
      if (limit < 256 && length > limit && (args.digest == null || args.digest === digest)) {
        options.onContextExcerpt?.({ tool: 'read', kind: 'file', path: relPath, digest, start: offset, end: offset, total: text.length })
        return mcpToolResult(deferred, true, 'context_budget')
      }
      const page = options.onContextExcerpt ? filePage(text, relPath, digest, args, limit) : { text }
      if (page.event) options.onContextExcerpt?.(page.event)
      if (page.error) return mcpToolResult(page.text, true, page.error)
      await options.onFileRead?.({ path: relPath, digest, bytes: bytes.length })
      if (page.event?.kind === 'file') {
        const last = paged.get(relPath)
        const through = last?.digest === digest ? last.through : 0
        paged.set(relPath, { digest, total:text.length, through:page.event.start <= through ? Math.max(through,page.event.end) : through })
      } else if (options.onContextExcerpt || options.onAskStructuredInput) paged.set(relPath, { digest, total: text.length, through: text.length })
      return mcpToolResult(page.text)
    }

    if (options.readOnly) {
      const reason = '当前为只读核对模式，禁止修改文件。'
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true, 'read_only')
    }
    if (name !== 'edit' && name !== 'write') {
      return mcpToolResult(`未知工具：${name}`, true)
    }
    const rejectTarget = (reason: string, code?: 'invalid_input' | 'not_found' | 'edit_match' | 'concurrent_change' | 'protected_path') => {
      options.onWriteRejected?.(relPath, reason)
      return mcpToolResult(reason, true, code)
    }
    // Only the current caller can grant an exact, scoped fact path.
    if (isRepoFactFile(relPath) && !options.allowRepoFactWrite?.(relPath)) {
      const reason = `随仓受控工程事实文件（${relPath}）不在本轮可写范围内，禁止修改（403）。`
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return rejectTarget(reason, 'protected_path')
    }
    if (!allowWrite(relPath)) {
      const reason = `路径不在本轮允许写入白名单内：${relPath}`
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true, 'path_outside_scope')
    }

    let absPath: string
    try {
      absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason: error.message })
        return mcpToolResult(error.message, true, 'unsafe_path')
      }
      throw error
    }
    const byteLimit = documentWrite ? 20 * 1024 * 1024 : MAX_EDIT_FILE_BYTES
    let existed = false
    let prevBytes: Buffer | null = null
    let prevMode = documentWrite ? 0o600 : 0o644
    try {
      const st = lstatSync(absPath)
      if (!st.isFile()) return rejectTarget(`目标不是普通文件：${relPath}`, 'invalid_input')
      if (st.size > byteLimit) return rejectTarget(`原文件过大：${relPath}`)
      existed = true
      prevBytes = readFileSync(absPath)
      prevMode = st.mode & 0o777
    } catch (error) {
      if (!missing(error)) throw error
      if (name === 'edit') return rejectTarget(`待编辑文件不存在：${relPath}`, 'not_found')
    }

    const progress = paged.get(relPath)
    if (progress && (!prevBytes || sha256(prevBytes) !== progress.digest))
      return rejectTarget('原件与已读片段版本不同，请按权限重新核对。', 'concurrent_change')
    if (options.onContextExcerpt && prevBytes && !documentWrite && !progress)
      return mcpToolResult('请先用 read 核对当前版本，搜索结果不能代替原文。', true, 'incomplete_read')
    if (name === 'write' && progress && progress.through < progress.total)
      return mcpToolResult('尚未读完原文件，请继续读取或用 edit 精确修改已核实的片段。',true,'incomplete_read')

    let nextBytes: Buffer
    if (documentWrite) {
      nextBytes = documentWrite.bytes
    } else if (name === 'edit') {
      if (typeof args.oldText !== 'string' || typeof args.newText !== 'string' || !args.oldText.length) {
        return mcpToolResult('edit 工具需要非空 oldText 和 newText 字符串。', true, 'invalid_input')
      }
      const prevText = new TextDecoder('utf-8', { fatal: true }).decode(prevBytes!)
      const match = prevText.indexOf(args.oldText)
      if (progress && match >= 0 && match + args.oldText.length > progress.through)
        return mcpToolResult('修改范围尚未读到，请继续核对原文。', true, 'incomplete_read')
      const matches = prevText.split(args.oldText).length - 1
      if (matches === 0) return rejectTarget(`未在 ${relPath} 中找到匹配 oldText。`, 'edit_match')
      if (matches > 1) return rejectTarget(`${relPath} 中存在多处匹配 oldText，请补充更精确上下文。`, 'edit_match')
      nextBytes = Buffer.from(prevText.replace(args.oldText, () => String(args.newText)), 'utf8')
    } else {
      if (typeof args.content !== 'string') return mcpToolResult('write 工具需要 content 字符串。', true, 'invalid_input')
      nextBytes = Buffer.from(args.content, 'utf8')
    }

    if (nextBytes.length > byteLimit) {
      if (documentWrite) return mcpToolResult('Word 文档超过 20 MiB 限制。', true)
      return mcpToolResult(`写入内容超过 512 KiB 限制：${relPath}`, true)
    }
    if (isRepoFactFile(relPath)) {
      assertNoStructuredSecrets(relPath, nextBytes.toString('utf8'), '随仓工程事实含敏感凭据，已阻止写入。')
    }
    if (options.beforeWrite) {
      if (!questionSignal) return mcpToolResult('缺少本次写入的审批通道。', true, 'tool_unavailable')
      await options.beforeWrite({ path: relPath, currentDigest: prevBytes ? sha256(prevBytes) : null, action: name,
        proposedText: documentWrite ? undefined : () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(nextBytes),
        documentSummary: documentWrite
          ? (prevBytes ? '替换 Word 文档（原文件 ' + prevBytes.length + ' 字节）' : '新增 Word 文档') +
            '，新文件 ' + nextBytes.length + ' 字节。无法逐行预览二进制内容。'
          : undefined,
        preview: documentWrite ? undefined : () => pendingEdit(prevBytes, nextBytes) }, questionSignal)
      if (closed || !armed || questionSignal.aborted) {
        return mcpToolResult('写入请求已失效。', true, 'canceled')
      }
      const target = resolveWorkspaceTarget(realRoot, relPath)
      if (target.absPath !== absPath || !allowWrite(relPath)) {
        return rejectTarget('目标路径已变化，请重新核对。', 'concurrent_change')
      }
      let currentBytes: Buffer | null = null
      try {
        const current = lstatSync(absPath)
        if (!current.isFile() || current.size > byteLimit || (existed && (current.mode & 0o777) !== prevMode)) {
          return rejectTarget('目标文件已变化，请重新读取。', 'concurrent_change')
        }
        currentBytes = readFileSync(absPath)
      } catch (error) {
        if (!missing(error)) throw error
      }
      if (existed !== (currentBytes !== null) || (prevBytes && !prevBytes.equals(currentBytes!))) {
        return rejectTarget('目标文件内容已变化，请重新读取。', 'concurrent_change')
      }
    }
    if (options.skipUnchangedWrites && prevBytes?.equals(nextBytes)) {
      options.onFileCompared?.(relPath, sha256(prevBytes))
      return mcpToolResult('内容一致，未重复写入 ' + relPath)
    }
    mkdirSync(dirname(absPath), { recursive: true })
    writeAtomicRegularFile(absPath, nextBytes, prevMode)

    const beforeDigest = prevBytes ? sha256(prevBytes) : null
    const afterDigest = sha256(nextBytes)
    try {
      await options.onFileWritten({
        path: relPath,
        beforeDigest,
        afterDigest,
        bytesWritten: nextBytes.length,
        mode: name,
        ...(!documentWrite ? { beforeBytes: prevBytes, afterBytes: nextBytes } : {resource:{before:prevBytes,after:nextBytes}}),
      })
    } catch (persistError) {
      const reason = persistError instanceof Error ? persistError.message : String(persistError)
      try {
        const current = resolveWorkspaceTarget(realRoot, relPath).absPath
        if (current !== absPath || lstatSync(current).size !== nextBytes.length || !readFileSync(current).equals(nextBytes)) {
          throw new Error('写入后文件已被其他操作更改，已保留当前内容。')
        }
        rollbackWorkspaceFile(absPath, existed, prevBytes, prevMode)
      } catch (rollbackError) {
        const rbMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        try {
          await options.onFileWriteFailed?.({ path: relPath, uncertain: true, reason: `持久化及回滚均失败：${reason}，${rbMsg}` })
        } catch {
          // Best-effort audit record after double failure.
        }
        return mcpToolResult(`写入记录持久化失败且文件回滚受阻（${rbMsg}），请核查工作树。`, true)
      }
      try {
        await options.onFileWriteFailed?.({ path: relPath, reason })
      } catch {
        // Best-effort failure record; file rollback already succeeded.
      }
      return mcpToolResult(`写入记录持久化失败，已自动回滚工作区文件 ${relPath}：${reason}`, true)
    }

    // A non-paged host can also reference material in a review card. An edit
    // alone does not establish that the rest of a previously unseen file was read.
    if ((options.onContextExcerpt || options.onAskStructuredInput) && !documentWrite &&
        (name === 'write' || (progress && progress.through === progress.total))) {
      const length = new TextDecoder().decode(nextBytes).length
      paged.set(relPath, { digest: sha256(nextBytes), total: length, through: length })
    } else paged.delete(relPath)
    if (documentWrite) return mcpToolResult(documentWrite.text)
    return mcpToolResult(`已${name === 'edit' ? '编辑' : '写入'} ${relPath}（${nextBytes.length} bytes）`)
  }

  const excerptTools = new Set(['git_diff', 'git_status', 'list_files', 'run_verifier', 'read_project_wiki',
    'read_skill', 'read_word_document', 'ocr_git_diff', 'ocr_review'])

  async function handleToolCallWithWatermark(
    name: string,
    args: Record<string, unknown>,
    questionSignal?: AbortSignal,
    toolCallId?: string, retrievalKey?: string,
  ) {
    const invoke = async () => {
      if (options.verifyToolAccess) await options.verifyToolAccess(name)
      return handleToolCall(name, args, questionSignal, toolCallId, retrievalKey)
    }
    const result = name === 'edit' ? await serializeEdit(args.path, invoke) : await invoke()
    options.verifyToolResult?.()
    // Keep structured input, approvals, media and write receipts intact.
    const homeAction = name === 'home_workspace' ? String(args.action) : ''
    if (name === 'list_files' && args.inventory === true) return result
    if (options.onContextExcerpt && (excerptTools.has(name) || homeAction === 'run')) {
      for (const block of result.content) {
        if (block.type !== 'text' || !block.text || block.text.length < 256) continue
        const limit = allocate(block.text.length)
        if (block.text.length <= limit) continue
        const keep = homeAction === 'run' || name === 'run_verifier' || result.isError
        const budget = keep ? Math.max(800, limit) : limit
        if (block.text.length <= budget) continue
        options.onContextExcerpt({ tool: homeAction || name, kind: 'excerpt', total: block.text.length, start: 0, end: budget })
        block.text = budget < 256 ? deferred : excerptOutput(block.text, budget)
      }
    }
    return result
  }

  let toolsListed = false
  const server = createServer(async (req, res) => {
    if (req.headers.origin !== undefined || !sameSecret(req.headers.authorization, expectedAuth)) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(404).end()
      return
    }

    let body: unknown
    try {
      body = await readJsonBody(req, MAX_MCP_BODY_BYTES)
    } catch {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    const rpc = body as { jsonrpc?: unknown, id?: unknown, method?: unknown, params?: Record<string, unknown> }
    if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      respondJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    if (rpc.id === undefined) {
      if (armed && !closed && options.host === 'pi' && rpc.method === 'notifications/yss/context-reduced') {
        const positive = z.number().int().positive().safe()
        const stats = z.object({ changed: positive, removed: positive, used: positive, size: positive }).strict().safeParse(rpc.params)
        if (stats.success && stats.data.used / stats.data.size >= 0.7) {
          try { options.onContextReduction?.(stats.data) } catch { /* Telemetry cannot interrupt the model request. */ }
        }
      }
      res.writeHead(202).end()
      return
    }

    const params = rpc.params ?? {}
    if (rpc.method === 'initialize') {
      const reqVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion =
        reqVer === '2025-03-26' || reqVer === '2025-06-18' || reqVer === '2025-11-25' ? reqVer : '2025-11-25'
      respondJson(res, 200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'yss', version: '0.1.0' },
        },
      })
      return
    }

    if (rpc.method === 'ping') {
      respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: {} })
      return
    }

    if (rpc.method === 'tools/list') {
      toolsListed = true
      const wikiPath = options.host === 'mcode' ? 'wikiPath' : 'path'
      const tools = fileToolDefinitions({ host: options.host, readOnly: options.readOnly, excerpts: !!options.onContextExcerpt,
        workspaceFiles: !!options.onHomeWorkspace && !!options.workspaceFilesOnly }, allowFileTools)
      if (options.onAskQuestion) {
        tools.push({
          name: 'ask_bot_question',
          description: '任务必须由用户决定时，在本轮询问并等待答复。可用自然语言给出建议和可选答复（最多 5 项）。',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: '需要用户回答的具体问题' },
              reason: { type: 'string', description: '这个决定如何影响原任务' },
              options: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 5,
                description: '一种可选答复列表（最多 5 项）',
              },
            },
            required: ['prompt', 'reason'],
          },
        })
      }
      if (options.onUpdatePlan) {
        tools.push({
          name: 'update_plan',
          description: '仅在复杂多步骤任务中汇报本轮实际步骤；简单单步任务无需调用；若调用失败请勿反复重试，直接继续主任务。支持字符串数组（如 ["[进行中] 步骤一", "[待办] 步骤二"]）或对象数组。',
          inputSchema: {
            type: 'object',
            properties: {
              steps: {
                type: 'array',
                minItems: 1,
                maxItems: 20,
                items: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 512,
                },
              },
            },
            required: ['steps'],
          },
        })
      }
      if (options.onAskStructuredInput) {
        tools.push({
          name: 'ask_structured_input',
          description: '在搭建引导、普通单聊或频道中发起结构化交互收集卡（单/多选 choice、最多 6 字段短表单 form、可编辑草稿 draft、简单确认 confirm）；严禁索取任何密码、私钥或 API Key。',
          inputSchema: {
            type: 'object',
            properties: {
              cardType: { type: 'string', enum: ['choice', 'form', 'draft', 'confirm'] },
              title: { type: 'string', description: '收集卡标题或核心问题' },
              interaction: skillInteractionToolSchema(allowFileTools),
              reason: { type: 'string', description: '收集这些信息的用途说明' },
              multiSelect: { type: 'boolean', description: 'choice 卡片是否允许多选' },
              options: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { label: { type: 'string' }, description: { type: 'string' } },
                  required: ['label'],
                },
              },
              fields: {
                type: 'array',
                maxItems: 6,
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    type: { type: 'string', enum: ['text', 'textarea', 'select', 'date'] },
                    required: { type: 'boolean' },
                    placeholder: { type: 'string' },
                    options: { type: 'array', items: { type: 'string' } },
                    defaultValue: { type: 'string' },
                  },
                  required: ['id', 'label', 'type'],
                },
              },
              draftLabel: { type: 'string' },
              draftContent: { type: 'string' },
              confirmPreview: { type: 'string' },
              confirmActions: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 3 },
            },
            required: ['cardType', 'title'],
          },
        })
      }
      if (options.onInspectBotSetup) {
        tools.push({
          name: 'inspect_bot_setup',
          description: '受控只读盘点当前工作台的内置 Profile、就绪宿主模型、在用助手与频道（返回稳定 ID，同名返回全部供区分）、左栏文件夹及具权工程与已发现技能；不含私有记忆原文与凭据。',
          inputSchema: {
            type: 'object',
            properties: {
              scope: { type: 'string', enum: ['overview', 'assistant', 'channel'] },
              id: { type: 'string', description: '按稳定 ID 精确查询助手或频道' },
              name: { type: 'string', description: '按名称查询助手或频道（同名返回全部项及稳定 ID）' },
            },
          },
        })
      }
      if (options.onProposeBotSetup) {
        tools.push({
          name: 'propose_bot_setup',
          description: '提交声明式批量 Bot 配置变更提案（最多 10 项原子操作：create_assistant / update_assistant / create_channel / update_channel / create_folder；严禁归档或删除）；已有对象用稳定 ID 引用，同批新建可按批内唯一名称向前引用；服务端前置干跑校验通过后渲染提案卡供用户人工确认。',
          inputSchema: {
            type: 'object',
            properties: {
              summary: { type: 'string', description: '一句话提案摘要' },
              operations: {
                type: 'array',
                minItems: 1,
                maxItems: 10,
                items: { type: 'object' },
              },
            },
            required: ['summary', 'operations'],
          },
        })
      }
      if (options.onRunVerifier) {
        tools.push({
          name: 'run_verifier',
          description: '通过工作台受控验证运行器执行当前 Mandate 锁定的预登记测试/检查项，产出原生验证凭证。',
          inputSchema: {
            type: 'object',
            properties: {
              verifierId: { type: 'string', description: '当前 Mandate 已锁定的验证项标识' },
              target: { type: 'string', description: '可选单个测试文件路径或安全测试用例筛选标识（仅当该验证项允许筛选）' },
            },
            required: ['verifierId'],
          },
        })
      }
      if (options.onSearchMemoryAndHistory) {
        tools.push({
          name: 'search_memory_and_history',
          description: '在当前会话合法权限作用域内只读检索历史问答、情景日志、已确认记忆/项目事实与交付验收摘要。',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '中英文关键词或多词空格交集检索词' },
              scope: { type: 'string', description: '可选记录类型：conversation_round | episodic_log | delivery_summary | personal_memory | project_fact' },
              since: { type: 'string', description: '可选 ISO 起始时间过滤' },
              cursor: { type: 'string', description: '可选本会话翻页游标（15 分钟内有效）' },
            },
          },
        })
      }
      if (options.onReadProjectWiki) {
        tools.push({
          name: 'read_project_wiki',
          description: projectWikiDescription,
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['list', 'search', 'read'], description: '操作类型' },
              target: { type: 'string', enum: ['project', 'home'], description: 'project=当前绑定工程 wiki/；home=唯一活跃产品 Home 自身 wiki/' },
              [wikiPath]: { type: 'string', description: 'action=read 时的 wiki 相对路径，如 index.md' },
              query: { type: 'string', description: 'action=search 时的检索关键词' },
            },
            required: ['action'],
          },
        })
      }
      if (options.onReadSkill) {
        tools.push({
          name: 'read_skill',
          description: '读取已启用或本轮手选的技能正文，reference 仅限已声明的工程 Markdown 引用或随包示例。',
          inputSchema: {
            type: 'object',
            properties: {
              skillId: { type: 'string', description: '本轮索引中的完整技能 ID。用 @index/1 分页查阅本轮可读 ID，按 next 续查。' },
              reference: { type: 'string', description: '正文声明的相对路径，例如 references/ingest.md。仅可读取该技能当前绑定来源中已校验的文档。' },
            },
            required: ['skillId'],
          },
        })
      }
      tools.push(...wordToolDefinitions({
        read: !!options.onReadWordDocument,
        write: !!options.onWriteWordDocument,
        workspaceWordOnly: options.workspaceWordOnly,
      }))
      for (const def of [...(options.cuaTools?.definitions ?? []), ...(options.gitTools?.definitions ?? []), ...(options.ocrTools?.definitions ?? []), ...(options.channelHomeTools?.definitions ?? []), ...(options.delegationTools?.definitions ?? []), ...(options.subagentTools?.definitions ?? [])]) {
        tools.push({ name: def.name, description: def.description, inputSchema: def.inputSchema })
      }
      respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: { tools } })
      return
    }

    if (rpc.method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : ''
      const observeDisconnect = toolName === 'search_memory_and_history' || toolName === 'home_workspace' || toolName === 'channel_home' || toolName === 'ask_bot_question' || toolName === 'ask_structured_input'
        || toolName.startsWith('cua_')
        || toolName === 'run_subagent' || toolName === 'delegate_to_bot' || toolName === 'follow_up_delegation'
        || toolName === 'ocr_review' || toolName === 'git_commit' || toolName === 'git_push'
        || (options.beforeWrite && (toolName === 'edit' || toolName === 'write' || toolName === 'write_word_document'))
      const questionConnection = observeDisconnect ? new AbortController() : undefined
      function disconnectQuestion() {
        if (!res.writableFinished) questionConnection?.abort()
      }
      if (questionConnection) {
        res.once('close', disconnectQuestion)
        if (res.destroyed) disconnectQuestion()
      }
      // Some ACP hosts discard MCP structuredContent on errors and forward only the text.
      const toolArgs = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? params.arguments as Record<string, unknown> : {}
      const sendToolResult = (result: ReturnType<typeof mcpToolResult>) => {
        if (res.destroyed) return
        const code = result.structuredContent?.errorCode
        const first = result.content[0]
        if (options.host && ['pi', 'mcode', 'opencode'].includes(options.host) && first?.type === 'text') {
          const guidance = hint(toolName, toolArgs, result.isError ? code ?? 'tool_failed' : undefined)
          if (guidance) first.text = (first.text ?? '') + guidance
        }
        if (options.textToolErrorCodes && result.isError && code && first?.type === 'text') {
          first.text = '[YSS_ERROR ' + code + '] ' + (first.text ?? '')
        }
        respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result })
      }
      inFlight += 1
      try {
        const rawToolCallId = req.headers['x-yss-tool-call-id']
        const toolCallId = typeof rawToolCallId === 'string' && rawToolCallId.trim() ? rawToolCallId.trim().slice(0, 128) : undefined
        const retrievalKey = retrieval?.(toolName, toolArgs)
        if (options.host === 'mcode') normalizeMcodeResource(toolName, toolArgs)
        const result = await handleToolCallWithWatermark(toolName, toolArgs, questionConnection?.signal, toolCallId, retrievalKey)
        sendToolResult(result)
      } catch (error) {
        if (!res.destroyed) {
          const msg = missing(error) ? '目标文件或目录不存在。' : error instanceof Error ? error.message : String(error)
          const code = missing(error) ? 'not_found' : error instanceof WorkbenchError ? error.code.toLowerCase() : 'tool_failed'
          sendToolResult(mcpToolResult(msg, true, code))
        }
      } finally {
        if (questionConnection) res.removeListener('close', disconnectQuestion)
        finishOp()
      }
      return
    }

    respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } })
  })

  server.requestTimeout = 0
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new WorkbenchError('IO', '无法获取 EditServer 监听端口。')

  return {
    port: addr.port,
    get toolsListed() { return toolsListed },
    controlledHost: options.controlledHost,
    readOnly: !!options.readOnly,
    retrievalKey: retrieval,
    token,
    allowFileTools,
    interactiveTools,
    structuredInputTools: Boolean(options.onAskStructuredInput),
    setupTools: Boolean(options.onInspectBotSetup || options.onProposeBotSetup),
    verifierTools: Boolean(options.onRunVerifier),
    homeWorkspaceTools: Boolean(options.onHomeWorkspace && !options.workspaceFilesOnly),
    workspaceFileTools: Boolean(options.onHomeWorkspace && options.workspaceFilesOnly),
    wordDocumentTools: Boolean(options.onReadWordDocument || options.onWriteWordDocument),
    cuaTools: options.cuaTools?.definitions,
    subagentTools: options.subagentTools?.definitions,
    channelHomeTools: options.channelHomeTools?.definitions,
    delegationTools: options.delegationTools?.definitions,
    gitTools: options.gitTools?.definitions,
    ocrTools: options.ocrTools?.definitions,
    invoke: handleToolCallWithWatermark,
    readonlyRetrievalTools: Boolean(options.onSearchMemoryAndHistory || options.onReadProjectWiki || options.onReadSkill),
    descriptor: () => ({
      name: 'yss',
      type: 'http',
      url: `http://127.0.0.1:${addr.port}/mcp`,
      headers: [{ name: 'Authorization', value: expectedAuth }],
    }),
    arm: () => {
      armed = true
    },
    disarm: () => {
      armed = false
    },
    waitSettled: async (timeoutMs = 2_000) => {
      if (inFlight === 0) return true
      if (timeoutMs === Infinity) return new Promise<boolean>(done => idleWaiters.push(() => done(true)))
      return new Promise<boolean>((resolveWait) => {
        const timer = setTimeout(() => {
          const idx = idleWaiters.indexOf(onIdle)
          if (idx >= 0) idleWaiters.splice(idx, 1)
          resolveWait(false)
        }, timeoutMs)
        function onIdle() {
          clearTimeout(timer)
          resolveWait(true)
        }
        idleWaiters.push(onIdle)
      })
    },
    close: async () => {
      closed = true
      armed = false
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

/** Check whether `path` falls strictly inside a resolved workspace root using relative path rules. */
