// Read-only labels for the workbench's own review envelope. The caller has
// already established access to this job. Never use this to link or approve it.
type ReviewJob = { status?: unknown; agentStartedAt?: unknown; result?: unknown; bot?: unknown }
const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}

function parse(line: string): Record<string, unknown> {
  try { return fields(JSON.parse(line)) } catch { return {} }
}

export function boardReviewDisplay(job: ReviewJob) {
  const { prompt, boardProjects } = fields(job.bot)
  if (!Array.isArray(boardProjects) || !boardProjects.length || typeof prompt !== 'string' ||
      prompt.length > 32000 || !prompt.startsWith('按验收目标逐项核实现有结果。')) return
  const last = prompt.slice(prompt.lastIndexOf('\n') + 1)
  if (!last.startsWith('> ')) return
  const { clause, version, acceptance } = parse(last.slice(2))
  if (typeof clause !== 'string' || !/^AC-[\w.-]{1,90}$/i.test(clause) ||
      typeof version !== 'string' || !/^[a-f\d]{64}$/i.test(version)) return
  const first = Array.isArray(acceptance) ? acceptance[0] : null
  const name = typeof first === 'string' && first.startsWith(clause + ' ') && !/[\r\n<>[\]]/.test(first)
    ? first.slice(0, 90) : clause
  const title = '核对验收 · ' + name
  const raw = fields(job.result).boardCheck
  const receipt = job.status === 'completed' && !job.agentStartedAt &&
    typeof raw === 'string' && raw.length <= 32000 ? parse(raw) : undefined
  const checked = receipt?.clause === clause && Array.isArray(receipt.checks)
  const note = checked ? (receipt.result === 'unverified' ? '实测依据不足，尚未验证。' : '核对结果请查看验收依据。') +
    '本次未启动助手。' : undefined
  return { title, version: version.slice(0, 12), note }
}
