import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { homeInputHint } from './file-tool-definitions.js'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'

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

/** Each EditServer lives for one turn. Hints never suppress a corrected request. */
export function turnFailureHints() {
  const seen = new Map<string, string>()
  return (name: string, args: Record<string, unknown>, code?: string) => {
    if (!['list_files', 'read', 'edit', 'write', 'read_skill', 'read_project_wiki', 'home_workspace'].includes(name)) return ''
    const path = args.path ?? args.dir
    const key = createHash('sha256').update(JSON.stringify([name, typeof path === 'string' ? posix.normalize(path) : name === 'list_files' ? '.' : '',
      args.skillId, args.reference, args.target, args.project, args.action, args.query, args.limit, args.offset, args.digest, args.inventory])).digest('hex')
    if (!code) { seen.delete(key); return '' }
    const hint = guidance.get(code)
    if (!hint) return ''
    const repeated = seen.get(key) === code
    seen.set(key, code)
    return '\n' + (repeated ? '同一目标再次失败，请勿重复相同调用。' : '') + hint
  }
}

// Validation frames can include a complete write request after the diagnostic.
// Only retain the name of the offending parameter.
export function toolValidationFailure(text: string | undefined, homeMode?: { readOnly?: boolean, filesOnly?: boolean }) {
  if (!text || !/^(?:Validation failed for tool|Invalid arguments for tool)\b/.test(text)) return
  const field = /^\s*-\s*([a-zA-Z_]\w{0,48}):/m.exec(text.split(/Received arguments:/, 1)[0])?.[1]
  if (homeMode) return { errorCode: 'invalid_input', error: homeInputHint(field, homeMode) }
  const error = field === 'digest' || field === 'offset'
    ? '首次读取请省略 digest 和 offset。续读须原样使用上一段返回的 offset 和完整 64 位小写十六进制 SHA-256 digest。'
    : '工具参数' + (field ? ' ' + field + ' ' : '') + '不符合声明，请修正后重试。'
  return { errorCode: 'invalid_input', error }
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
  return ['搜索文件', label(args.project, 25), label(args.path, 58) || '.', query && '“' + query + '”']
    .filter(Boolean).join(' · ')
}
