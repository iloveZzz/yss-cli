export function stoppedRound(status: string) {
  return ['interrupted', 'stopped', 'cancelled', 'canceled'].includes(status)
}

// One bot round, before pagination. Only counts and public request identities travel with a page.
export type Confirmation = {
  requestId: string
  eventId: number
  kind: 'question' | 'structuredInput' | 'writeApproval' | 'guiApproval'
}
export type ProcessCategory = 'write' | 'command' | 'search' | 'list' | 'read' | 'other'
export interface RoundProcess {
  operations: number
  failed: number
  categories: Record<ProcessCategory, number>
  confirmations: Confirmation[]
  complete: boolean
}
type ProcessRow = {
  kind: string
  text: string
  itemId?: string
  operation?: string
  status: string
  exitCode: number | null
  error?: string
}
export function confirmationTool(operation?: string) {
  return /^(?:mcp__yss__)?(?:ask_structured_input|ask_bot_question|ask_spec_question)$/.test(operation ?? '')
}
export function processAction(row: ProcessRow) {
  const op = row.operation?.replace(/^mcp__yss__/, '')
  if (op === 'channel_home' || op === 'home_workspace') {
    if (op === 'channel_home') {
      const action = /^(?:action=)?(run|edit|write)(?:\s|$)/.exec(row.text)?.[1]
      if (action) return action === 'run' ? 'command' : action
    }
    if (op === 'home_workspace') {
      const labels: Record<string, string> = { 读文件: 'read', 列目录: 'list', 写文件: 'write', 编辑文件: 'edit', 运行命令: 'command' }
      const label = row.text.split(' · ', 1)[0]
      if (label && Object.hasOwn(labels, label)) return labels[label]
    }
    // Earlier Pi hosts recorded the public subcommand in the display summary.
    const match = /^(?:(?:action|operation)=)?(read|ls|list|list_files|search|grep|glob|find|stat)(?:\s|$)/.exec(row.text)
    if (match) return match[1]
  }
  return op
}
export function processCategory(row: ProcessRow): ProcessCategory | undefined {
  if (row.kind === 'command') return 'command'
  if (row.kind !== 'tool' || confirmationTool(row.operation) || row.operation === 'compact') return
  switch (processAction(row)) {
    case 'write': case 'edit': case 'delete': case 'move': case 'write_word_document':
    case 'apply_patch': case 'git_commit': case 'git_push': return 'write'
    case 'ls': case 'list': case 'list_files': return 'list'
    case 'search': case 'grep': case 'find': case 'glob': case 'web_search':
    case 'search_memory_and_history': return 'search'
    case 'read': case 'stat': case 'read_file': case 'read_word_document':
    case 'read_skill': case 'read_project_wiki': return 'read'
    case 'command': case 'bash': case 'run_verifier': return 'command'
    default: return 'other'
  }
}

// Activity indexing has already folded start, delta and finish by turn and call ID.
export function summarizeRoundProcess(rows: readonly ProcessRow[], confirmations: Confirmation[]): RoundProcess {
  const categories = { write: 0, command: 0, search: 0, list: 0, read: 0, other: 0 }
  let operations = 0
  let failed = 0
  let complete = true
  for (const row of rows) {
    if (confirmationTool(row.operation) && !confirmations.length && row.status !== 'failed') complete = false
    const category = processCategory(row)
    if (!category) continue
    if (!row.itemId) complete = false
    categories[category]++
    operations++
    if (row.error || row.status === 'failed' || (row.exitCode != null && row.exitCode !== 0)) failed++
  }
  return { operations, failed, categories, confirmations, complete }
}
