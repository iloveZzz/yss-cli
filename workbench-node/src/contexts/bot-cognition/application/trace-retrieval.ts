import type { ModelRow } from '../../../store.js'
import { toolTitle, type TraceStep } from './local-bot-prompt.js'

export function correlateRetrievals(readOnlyToolCalls: ModelRow[], allSteps: TraceStep[], retrievalKeys: Map<string, string>) {
  // Correlate read-only retrieval audit records with matching tool steps (FR-03 & RQ1).
  const matchedStepIds = new Set<string>()
  // Match explicit IDs before consuming candidates for legacy/ACP events without IDs.
  const priority = (call: ModelRow) => call.toolCallId ? 2 : call.retrievalKey ? 1 : 0
  for (const call of [...readOnlyToolCalls].sort((a, b) => priority(b) - priority(a))) {
    const key = call.retrievalKey
    delete call.retrievalKey
    const callAt = Number(call.at) || 0
    const callTool = typeof call.tool === 'string' ? call.tool : ''
    let best: TraceStep | null = null
    let bestDist = Infinity
    for (const step of allSteps) {
      if (step.kind !== 'tool' || matchedStepIds.has(step.id)) continue
      const opMatches = step.operation === callTool || (callTool && step.title.includes(toolTitle(callTool)))
      if (!opMatches) continue
      if (call.toolCallId && step.toolCallId !== call.toolCallId) continue
      if (call.toolCallId) { best = step; break }
      if (key && retrievalKeys.get(step.toolCallId ?? '') !== key) continue
      if (step.errorCode === 'host_permission_denied') continue
      if (call.denied && step.outcome === 'completed') continue
      if (!call.denied && step.outcome === 'denied') continue
      const stepEnd = step.end ?? step.start
      const dist = callAt >= step.start && callAt <= stepEnd
        ? 0
        : Math.min(Math.abs(callAt - step.start), Math.abs(callAt - stepEnd))
      if ((key || dist <= 5000) && dist < bestDist) {
        bestDist = dist
        best = step
      }
    }
    if (best) {
      matchedStepIds.add(best.id)
      call.stepId = best.id
      if (key && best.toolCallId) call.toolCallId = best.toolCallId
      if (call.denied === true) {
        best.outcome = 'denied'
        best.errorCode = best.errorCode || 'policy_denied'
        const reasonText = typeof call.reason === 'string' && call.reason.trim()
          ? call.reason.trim()
          : '受控只读检索因作用域或权限策略被拒绝（403）。'
        if (!best.error || !best.errorCode || best.errorCode === 'policy_denied') best.error = reasonText
        if (!best.errorDetail) {
          const scopeText = typeof call.scope === 'string' && call.scope ? `作用域：${call.scope}\n` : ''
          const targetText = typeof call.target === 'string' && call.target
            ? `目标：${call.target}\n`
            : (typeof call.query === 'string' && call.query ? `查询：${call.query}\n` : '')
          best.errorDetail = `${scopeText}${targetText}原因：${reasonText}`.trim()
        }
      }
    }
  }
}
