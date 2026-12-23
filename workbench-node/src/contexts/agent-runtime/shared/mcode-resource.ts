import { WorkbenchError } from '../../../protocol.js'

// MCODE interprets path/dir as native filesystem capabilities (including
// list_files.dir as a write). YSS resources belong to the registered checkout.
export function normalizeMcodeResource(toolName: string, args: Record<string, unknown>) {
  const key = toolName === 'list_files' || toolName === 'search_files' ? 'projectDir' : toolName === 'read_project_wiki' ? 'wikiPath'
    : ['read', 'write', 'edit', 'home_workspace'].includes(toolName) ? 'projectPath' : null
  if (!key) return
  const aliases = ['path', 'dir', 'projectPath', 'projectDir', 'wikiPath']
  const required = (key === 'projectPath' && !(toolName === 'read' && args.locationRef) && (toolName !== 'home_workspace' || !['select', 'list', 'search'].includes(String(args.action)))) || (key === 'wikiPath' && args.action === 'read')
  const value = args[key]
  if (aliases.some(k => k !== key && Object.hasOwn(args, k)) ||
      (value !== undefined && typeof value !== 'string') || (required && !value)) {
    throw new WorkbenchError('INVALID_INPUT', '请仅使用 ' + key + ' 指定相对资源路径。')
  }
  args[key === 'projectDir' ? 'dir' : 'path'] = value
  delete args[key]
}
