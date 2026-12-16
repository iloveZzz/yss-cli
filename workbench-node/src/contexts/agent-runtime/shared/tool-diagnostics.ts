import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { homeActionHint } from './file-tool-definitions.js'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { posix } from 'node:path'
import { object } from './acp-stdio.js'

const guidance = new Map([
  ['permission_denied', '当前权限不允许该操作，请停止原样重试。'],
  ['forbidden', '禁止该操作，请停止原样重试。'],
  ['read_only', '当前为只读模式，请继续只读核对。'],
  ['project_read_only', '工程为只读，请勿重复写入。'],
  ['path_outside_scope', '请只处理本轮授权范围内的目标。'],
  ['unsafe_path', '路径不安全，请停止原样重试。'],
  ['protected_path', '目标受保护，请勿重复操作。'],
  ['invalid_input', '请按工具参数说明修正后重试。'],
  ['not_found', '请从已有目录清单重新定位目标。'],
  ['concurrent_change', '请重新读取最新版本，勿覆盖并发修改。'],
  ['read_before_write', '请先核对当前版本，避免重复写入。'],
  ['file_not_observed', '请先读取目标文件，再决定是否修改。'],
  ['incomplete_read', '请继续读取剩余内容，再决定是否写入。'],
  ['changed_after_read', '请重新读取文件，不要覆盖最新版本。'],
  ['tool_connection_lost', '工具连接已中断，请先核对连接和上次操作结果。'],
  ['edit_match', '请读取原文后提供唯一匹配的 oldText。'],
])

const trustedCodes = new Set([...guidance.keys(), 'tool_failed', 'no_checkout', 'tool_unavailable',
  'edit_conflict', 'baseline_changed', 'workspace_changed', 'path_not_reviewable', 'invalid_path'])

/** Each EditServer lives for one turn. Hints never suppress a corrected request. */
export function turnFailureHints() {
  const seen = new Map<string, string>()
  return (name: string, args: Record<string, unknown>, code?: string) => {
    if (!['list_files', 'read', 'edit', 'write', 'read_skill', 'read_project_wiki', 'home_workspace'].includes(name)) return ''
    const path = args.path ?? args.dir ?? args.projectPath ?? args.projectDir ?? args.wikiPath
    const key = createHash('sha256').update(JSON.stringify([name, typeof path === 'string' ? posix.normalize(path) : name === 'list_files' ? '.' : '',
      args.skillId, args.reference, args.target, args.project, args.action, args.query])).digest('hex')
    if (!code) { seen.delete(key); return '' }
    const hint = guidance.get(code)
    if (!hint) return ''
    const repeated = seen.get(key) === code
    seen.set(key, code)
    return '\n' + (repeated ? '同一目标再次失败，请勿重复相同调用。' : '') + hint
  }
}

function textBlock(value: unknown) {
  if (!Array.isArray(value)) return undefined
  const first = object(value[0])
  return first.type === 'content' ? object(first.content).text : first.text
}

// Validation frames can include a complete write request after the diagnostic.
// Only retain the name of the offending parameter.
export function toolValidationFailure(text: string | undefined, homeMode?: { readOnly?: boolean, filesOnly?: boolean }) {
  if (!text || !/^(?:Validation failed for tool|Invalid arguments for tool)\b/.test(text)) return
  const field = /^\s*-\s*([a-zA-Z_]\w{0,48}):/m.exec(text.split(/Received arguments:/, 1)[0])?.[1]
  if (homeMode) {
    const error = field === 'query' ? 'search 请提供非空单行 query，最多 256 字符。'
      : field === 'project' ? '请用 project 指定当前 Home 地图中的成员标识。'
      : 'Home 工具参数' + (field ? ' ' + field + ' ' : '') + '不符合声明。' + homeActionHint(homeMode)
    return { errorCode: 'invalid_input', error }
  }
  const error = field === 'digest' || field === 'offset'
    ? '首次读取请省略 digest 和 offset。续读须原样使用上一段返回的 offset 和完整 64 位小写十六进制 SHA-256 digest。'
    : '工具参数' + (field ? ' ' + field + ' ' : '') + '不符合声明，请修正后重试。'
  return { errorCode: 'invalid_input', error }
}

// Only failed tool frames, never model text or successful file content.
function acpFailure(update: Record<string, unknown>, controlled: boolean, homeMode?: { readOnly: boolean, filesOnly: boolean }) {
  const raw = object(update.rawOutput)
  const value = raw.error ?? textBlock(raw.content) ?? textBlock(update.content)
  const text = typeof value === 'string' ? value.trim() : ''
  const rule = /^Permission denied for [\w-]+: Blocked: matched (?:global|session|project) deny permission rule for ([\w-]+)\./i.exec(text)
  if (rule) return { errorCode: 'host_permission_denied', error: '宿主策略拒访，命中 ' + rule[1] + ' 拒绝规则。请停止原样重试。' }
  const validation = toolValidationFailure(text, homeMode)
  if (validation) return validation
  if (controlled && /^(?:MCP error -32000: Connection closed|MCP server disconnected|MCP connection closed)\b/i.test(text)) {
    return { errorCode: 'tool_connection_lost', error: '工作台工具连接中断，请核对上次操作结果。' }
  }
  const prefix = /^\[YSS_ERROR ([a-z_]+)\]\s*/.exec(text)
  const code = object(raw.structuredContent).errorCode ?? prefix?.[1]
  const errorCode = controlled && typeof code === 'string' && trustedCodes.has(code) ? code : 'tool_failed'
  // Never include the request dump that a host can append after the first line.
  const error = text.slice(prefix?.[0].length ?? 0).split(/\r?\n/, 1)[0]?.slice(0, 220)
  return { errorCode, ...(error ? { error } : {}) }
}

export function homeSearchSummary(args: Record<string, unknown>) {
  if (args.action !== 'search') return
  const label = (value: unknown, limit: number) => {
    if (typeof value !== 'string') return ''
    if (value.length > 4096 || !scanManagedContent('home_search', value).clean) return '[已隐藏]'
    const text = value.replace(/\s+/g, ' ').trim()
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text
  }
  const query = label(args.query, 60)
  return ['搜索文件', label(args.project, 25), label(args.projectPath ?? args.path, 58) || '.', query && '“' + query + '”']
    .filter(Boolean).join(' · ')
}

function target(operation: string, input: unknown) {
  const args = object(input)
  const value = operation === 'list_files' ? args.projectDir ?? args.dir
    : operation === 'read_skill' ? args.skillId
    : operation === 'read_project_wiki' ? args.wikiPath ?? args.path
    : ['read', 'write', 'edit'].includes(operation) ? args.projectPath ?? args.path : undefined
  if (typeof value !== 'string' || !value || /^(?:[~/]|[A-Za-z]:)|[\r\n\\]|(?:^|\/)\.\.(?:\/|$)/.test(value)) return undefined
  const reference = operation === 'read_skill' && typeof args.reference === 'string' &&
    /^references\/[\p{L}\p{N}_.\/-]+\.md$/u.test(args.reference) ? '/' + args.reference : ''
  return (value + reference).slice(0, 220)
}

// MCP requests can precede their ACP events. Join both directions without
// persisting the query or an unsalted digest of potentially sensitive input.
export function createRetrievalKey() {
  const salt = randomBytes(32)
  return (operation: string, args: Record<string, unknown>) => {
    if (!['read_skill', 'read_project_wiki', 'search_memory_and_history'].includes(operation)) return
    const fields = Object.keys(args).sort().map(k => [k, args[k]])
    return createHmac('sha256', salt).update(JSON.stringify([operation, fields])).digest('hex')
  }
}

export function acpToolEvents(prefix: 'mcp__yss__' | 'yss_', retrieval?: ReturnType<typeof createRetrievalKey>, readOnly = false) {
  const calls = new Map<string, { name: string; operation: string; displayPath?: string; message?: string; retrievalKey?: string }>()
  return (update: Record<string, unknown>) => {
    const id = String(update.toolCallId ?? '')
    const start = update.sessionUpdate === 'tool_call'
    const terminal = ['completed', 'failed', 'canceled', 'stopped'].includes(String(update.status))
    if (!id) return
    if (start) {
      const title = String(update.name ?? update.title)
      const name = title.startsWith(prefix) ? title.match(/^[\w-]+/)?.[0] ?? '受限工具' : '受限工具'
      const operation = name.startsWith(prefix) ? name.slice(prefix.length) : name
      calls.set(id, { name, operation, displayPath: target(operation, update.rawInput) })
    }
    const call = calls.get(id)
    if (!call) return
    if (update.status === 'in_progress' || start || terminal) {
      call.displayPath = target(call.operation, update.rawInput) ?? call.displayPath
      if (call.operation === 'home_workspace') call.message = homeSearchSummary(object(update.rawInput)) ?? call.message
      if (update.rawInput && (!terminal || !call.retrievalKey)) call.retrievalKey = retrieval?.(call.operation, object(update.rawInput))
    }
    if (!start && !terminal) return
    if (terminal) {
      calls.delete(id)
      if (call.operation === 'list_files' && !call.displayPath && update.status === 'completed') call.displayPath = '.'
    }
    const isError = update.status === 'failed'
    const controlled = call.name.startsWith(prefix)
    return { ...call, type: terminal ? 'end' : 'start', id, toolCallId: id,
      source: controlled ? 'workbench' : 'builtin', status: terminal ? update.status : 'running', isError,
      ...(isError ? acpFailure(update, controlled, call.operation === 'home_workspace' ? { filesOnly: true, readOnly } : undefined) : {}) }
  }
}
