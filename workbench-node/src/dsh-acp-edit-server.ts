import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { inside, missing } from './paths.js'
import { sameSecret, sha256, WorkbenchError } from './protocol.js'

const MAX_EDIT_FILE_BYTES = 512 * 1024
const MAX_MCP_BODY_BYTES = 4 * 1024 * 1024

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
  beforeBytes?: Buffer | null
  afterBytes?: Buffer
}

export interface EditServerOptions {
  root: string
  readOnly?: boolean
  allowFileTools?: boolean
  allowedPath?: (relPath: string) => boolean
  canReadPath?: (relPath: string) => boolean
  canWritePath?: (relPath: string) => boolean
  onFileRead?: (event: DshFileReadEvent) => Promise<void> | void
  onFileWritten: (event: DshFileWriteEvent) => Promise<void> | void
  onFileWriteFailed?: (event: { path: string, reason: string }) => Promise<void> | void
  onBoundaryViolation?: (event: { kind: 'read' | 'write', path: string, reason: string }) => Promise<void> | void
  onAskQuestion?: (input: { prompt: string, reason: string, options: string[] }) => Promise<string>
  onUpdatePlan?: (steps: Array<{ title: string, status: 'pending' | 'inProgress' | 'completed' }>) => Promise<void> | void
  onRunVerifier?: (input: { verifierId: string, target?: string }) => Promise<{ text: string, isError?: boolean }>
}

export interface EditServerHandle {
  port: number
  token: string
  allowFileTools: boolean
  interactiveTools: boolean
  verifierTools: boolean
  descriptor: () => Record<string, unknown>
  arm: () => void
  disarm: () => void
  waitSettled: (timeoutMs?: number) => Promise<boolean>
  close: () => Promise<void>
}

/** Normalize and verify a workspace relative path against protected names and traversal. */
export function normalizeRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') throw new WorkbenchError('INVALID_INPUT', '文件路径必须是字符串。')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new WorkbenchError('UNSAFE_PATH', '仅允许使用工作区内的相对路径。')
  }
  const parts = trimmed.split('/').filter(Boolean)
  if (parts.length === 0) throw new WorkbenchError('UNSAFE_PATH', '文件路径不能为空。')
  for (const part of parts) {
    if (part === '.' || part === '..' || isProtectedFileName(part)) {
      throw new WorkbenchError('UNSAFE_PATH', `禁止访问受保护或越界路径：${part}`)
    }
  }
  return parts.join('/')
}

/** Match protected configuration/credential filenames blocked from agent file tools. */
export function isProtectedFileName(part: string): boolean {
  const lower = part.toLowerCase()
  return (
    lower === '.git' ||
    lower === '.gitmodules' ||
    lower === '.yss' ||
    lower === '.grok' ||
    lower === '.claude' ||
    lower === '.cursor' ||
    lower === '.mcp.json' ||
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.key') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.pfx')
  )
}

function resolveWorkspaceTarget(realRoot: string, relPath: string): { absPath: string, realParent: string } {
  const segments = relPath.split('/')
  let current = realRoot
  for (let i = 0; i < segments.length; i += 1) {
    const next = join(current, segments[i])
    try {
      const st = lstatSync(next)
      if (st.isSymbolicLink()) throw new WorkbenchError('UNSAFE_PATH', `禁止经过符号链接访问：${relPath}`)
      if (i < segments.length - 1 && !st.isDirectory()) {
        throw new WorkbenchError('UNSAFE_PATH', `父路径不是目录：${relPath}`)
      }
      if (i === segments.length - 1 && !st.isFile()) {
        throw new WorkbenchError('UNSAFE_PATH', `目标不是普通文件：${relPath}`)
      }
      current = realpathSync(next)
      if (!inside(realRoot, current)) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
    } catch (error) {
      if (!missing(error)) throw error
      for (let j = i; j < segments.length - 1; j += 1) {
        current = join(current, segments[j])
      }
      const absPath = resolve(realRoot, relPath)
      if (!inside(realRoot, absPath) || absPath === realRoot) {
        throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
      }
      return { absPath, realParent: dirname(absPath) }
    }
  }
  const absPath = resolve(realRoot, relPath)
  if (!inside(realRoot, absPath) || absPath === realRoot) {
    throw new WorkbenchError('UNSAFE_PATH', `路径越出工作区边界：${relPath}`)
  }
  return { absPath, realParent: dirname(absPath) }
}

function writeAtomicRegularFile(absPath: string, bytes: Buffer, mode = 0o644): void {
  const dir = dirname(absPath)
  const tmp = join(dir, `.yss-edit-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, bytes, { mode, flag: 'wx' })
    renameSync(tmp, absPath)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error
  }
}

function rollbackWorkspaceFile(absPath: string, existed: boolean, prevBytes: Buffer | null, prevMode: number): void {
  if (existed && prevBytes !== null) {
    writeAtomicRegularFile(absPath, prevBytes, prevMode)
  } else {
    rmSync(absPath, { force: true })
  }
}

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

function mcpToolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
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

  const listAllowedFiles = (subDirRaw: unknown, limit = 200): string[] => {
    let baseRel = ''
    if (typeof subDirRaw === 'string' && subDirRaw.trim() && subDirRaw.trim() !== '.') {
      baseRel = normalizeRelativePath(subDirRaw)
    }
    const startDir = baseRel ? resolve(realRoot, baseRel) : realRoot
    const results: string[] = []
    const walk = (dir: string, relPrefix: string) => {
      if (results.length >= limit) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        if (results.length >= limit) break
        if (entry.isSymbolicLink() || isProtectedFileName(entry.name) || entry.name === 'node_modules') continue
        const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        const childAbs = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(childAbs, childRel)
        } else if (entry.isFile() && allowRead(childRel)) {
          results.push(childRel)
        }
      }
    }
    try {
      const st = lstatSync(startDir)
      if (st.isSymbolicLink() || !st.isDirectory() || !inside(realRoot, realpathSync(startDir))) {
        throw new WorkbenchError('UNSAFE_PATH', `目录不在允许范围内：${baseRel || '.'}`)
      }
    } catch (error) {
      if (error instanceof WorkbenchError) throw error
      throw new WorkbenchError('NOT_FOUND', `目录不存在：${baseRel || '.'}`, 404)
    }
    walk(startDir, baseRel)
    return results
  }

  const handleToolCall = async (name: string, args: Record<string, unknown>) => {
    if (!armed || closed) return mcpToolResult('工具通道当前未启用或已撤回。', true)

    if (name === 'ask_bot_question') {
      if (!options.onAskQuestion) {
        return mcpToolResult('当前会话未启用提问工具。', true)
      }
      const parsed = z.object({
        prompt: z.string().trim().min(1, '问题内容不能为空').max(4000, '问题内容过长'),
        reason: z.string().trim().max(4000, '说明内容过长').optional().default(''),
        options: z.array(z.string().trim().min(1, '选项不能为空').max(512, '选项过长')).max(5, '选项最多 5 项').optional().default([]),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult(parsed.error.issues[0]?.message ?? '提问参数无效。', true)
      }
      const answer = await options.onAskQuestion(parsed.data)
      return mcpToolResult(answer.trim() ? answer : '（用户未填写文字，已确认继续）')
    }

    if (name === 'update_plan') {
      if (!options.onUpdatePlan) {
        return mcpToolResult('当前会话未启用计划工具。', true)
      }
      const parsed = z.object({
        steps: z.array(z.object({
          title: z.string().trim().min(1).max(512),
          status: z.enum(['pending', 'inProgress', 'completed']),
        })).min(1).max(20),
      }).safeParse(args)
      if (!parsed.success) {
        return mcpToolResult('update_plan 参数无效：steps 须包含 1 到 20 条有效步骤。', true)
      }
      await options.onUpdatePlan(parsed.data.steps)
      return mcpToolResult('已更新本轮执行计划。')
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

    if (!allowFileTools) {
      return mcpToolResult('当前会话未关联登记工程，不支持工程文件工具。', true)
    }

    if (name === 'list_files') {
      try {
        const files = listAllowedFiles(args.dir)
        return mcpToolResult(files.length ? files.join('\n') : '(无匹配文件)')
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          await options.onBoundaryViolation?.({ kind: 'read', path: String(args.dir ?? ''), reason: error.message })
          return mcpToolResult(error.message, true)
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
        return mcpToolResult(error.message, true)
      }
      throw error
    }

    if (name === 'read') {
      if (!allowRead(relPath)) {
        const reason = `路径不在本轮允许读取范围内：${relPath}`
        await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason })
        return mcpToolResult(reason, true)
      }
      let absPath: string
      try {
        absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
      } catch (error) {
        if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
          await options.onBoundaryViolation?.({ kind: 'read', path: relPath, reason: error.message })
          return mcpToolResult(error.message, true)
        }
        throw error
      }
      const st = lstatSync(absPath)
      if (!st.isFile()) return mcpToolResult(`路径不是可读取文件：${relPath}`, true)
      if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`文件过大（超过 512 KiB）：${relPath}`, true)
      const bytes = readFileSync(absPath)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      await options.onFileRead?.({ path: relPath, digest: sha256(bytes), bytes: bytes.length })
      return mcpToolResult(text)
    }

    if (options.readOnly) {
      const reason = '当前为只读核对模式，禁止修改文件。'
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true)
    }
    if (name !== 'edit' && name !== 'write') {
      return mcpToolResult(`未知工具：${name}`, true)
    }
    if (!allowWrite(relPath)) {
      const reason = `路径不在本轮允许写入白名单内：${relPath}`
      await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason })
      return mcpToolResult(reason, true)
    }

    let absPath: string
    try {
      absPath = resolveWorkspaceTarget(realRoot, relPath).absPath
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'UNSAFE_PATH') {
        await options.onBoundaryViolation?.({ kind: 'write', path: relPath, reason: error.message })
        return mcpToolResult(error.message, true)
      }
      throw error
    }
    let existed = false
    let prevBytes: Buffer | null = null
    let prevMode = 0o644
    try {
      const st = lstatSync(absPath)
      if (!st.isFile()) return mcpToolResult(`目标不是普通文件：${relPath}`, true)
      if (st.size > MAX_EDIT_FILE_BYTES) return mcpToolResult(`原文件过大：${relPath}`, true)
      existed = true
      prevBytes = readFileSync(absPath)
      prevMode = st.mode & 0o777
    } catch (error) {
      if (!missing(error)) throw error
      if (name === 'edit') return mcpToolResult(`待编辑文件不存在：${relPath}`, true)
    }

    let nextContent: string
    if (name === 'edit') {
      if (typeof args.oldText !== 'string' || typeof args.newText !== 'string' || !args.oldText.length) {
        return mcpToolResult('edit 工具需要非空 oldText 和 newText 字符串。', true)
      }
      const prevText = new TextDecoder('utf-8', { fatal: true }).decode(prevBytes!)
      const matches = prevText.split(args.oldText).length - 1
      if (matches === 0) return mcpToolResult(`未在 ${relPath} 中找到匹配 oldText。`, true)
      if (matches > 1) return mcpToolResult(`${relPath} 中存在多处匹配 oldText，请补充更精确上下文。`, true)
      nextContent = prevText.replace(args.oldText, () => String(args.newText))
    } else {
      if (typeof args.content !== 'string') return mcpToolResult('write 工具需要 content 字符串。', true)
      nextContent = args.content
    }

    const nextBytes = Buffer.from(nextContent, 'utf8')
    if (nextBytes.length > MAX_EDIT_FILE_BYTES) {
      return mcpToolResult(`写入内容超过 512 KiB 限制：${relPath}`, true)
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
        beforeBytes: prevBytes,
        afterBytes: nextBytes,
      })
    } catch (persistError) {
      const reason = persistError instanceof Error ? persistError.message : String(persistError)
      try {
        rollbackWorkspaceFile(absPath, existed, prevBytes, prevMode)
      } catch (rollbackError) {
        const rbMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        try {
          await options.onFileWriteFailed?.({ path: relPath, reason: `持久化及回滚均失败：${reason}; ${rbMsg}` })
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

    return mcpToolResult(`已${name === 'edit' ? '编辑' : '写入'} ${relPath}（${nextBytes.length} bytes）`)
  }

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
      const tools: Array<Record<string, unknown>> = []
      if (allowFileTools) {
        tools.push(
          {
            name: 'list_files',
            description: '列出工作区允许读取范围内的普通文件路径（最多 200 条）。',
            inputSchema: {
              type: 'object',
              properties: { dir: { type: 'string', description: '可选相对目录路径，默认工作区根路径' } },
            },
          },
          {
            name: 'read',
            description: '读取工作区允许范围内的文本文件。',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string', description: '相对工作区根路径的文件路径' } },
              required: ['path'],
            },
          },
        )
        if (!options.readOnly) {
          tools.push(
            {
              name: 'edit',
              description: '对允许编辑的文件做精确唯一文本替换。',
              inputSchema: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  oldText: { type: 'string' },
                  newText: { type: 'string' },
                },
                required: ['path', 'oldText', 'newText'],
              },
            },
            {
              name: 'write',
              description: '创建或覆写允许范围内的文本文件。',
              inputSchema: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  content: { type: 'string' },
                },
                required: ['path', 'content'],
              },
            },
          )
        }
      }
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
          description: '在复杂任务中报告本轮实际步骤。每次提交完整列表，随执行更新状态。',
          inputSchema: {
            type: 'object',
            properties: {
              steps: {
                type: 'array',
                minItems: 1,
                maxItems: 20,
                items: {
                  type: 'object',
                  properties: {
                    title: { type: 'string', minLength: 1, maxLength: 512 },
                    status: { type: 'string', enum: ['pending', 'inProgress', 'completed'] },
                  },
                  required: ['title', 'status'],
                },
              },
            },
            required: ['steps'],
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
      respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: { tools } })
      return
    }

    if (rpc.method === 'tools/call') {
      inFlight += 1
      try {
        const toolName = typeof params.name === 'string' ? params.name : ''
        const toolArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {}
        const result = await handleToolCall(toolName, toolArgs)
        respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        respondJson(res, 200, { jsonrpc: '2.0', id: rpc.id, result: mcpToolResult(msg, true) })
      } finally {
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
    token,
    allowFileTools,
    interactiveTools,
    verifierTools: Boolean(options.onRunVerifier),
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
export function isRelativeWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith('/')
}
