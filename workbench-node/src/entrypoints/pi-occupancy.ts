import { recordedJob, terminalJobStatus } from '../kernel/storage/history.js'
import type { ModelRow } from '../store.js'

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' ? value as ModelRow : {}
}

// Queue messages are inputs, not runtime reservations. A linked job is counted by its own ID.
export function piOccupancy(jobs: ModelRow[], deliveries: ModelRow[], mandates: ModelRow[], notes: ModelRow[]) {
  const blockers = new Map<string, string>()
  const diagnostics: string[] = []
  const byId = new Map(jobs.map(raw => [String(raw.id), recordedJob(raw)]))
  const inspect = (id: string, status: unknown, ...hosts: unknown[]) => {
    const known = hosts.filter(h => h != null && h !== '')
    if (known.length && known.every(h => h === 'dsh' || h === 'codex' || h === 'mcode' || h === 'opencode')) return
    const reason = known.includes('pi') ? 'Pi' : '宿主不明，可能占用 Pi'
    blockers.set(id, `${id}（${String(status ?? '未知状态')}，${reason}）`)
  }
  for (const [id, job] of byId) {
    if (terminalJobStatus(String(job.status)) && job.status !== 'recoveryRequired') continue
    if (!['running', 'queued', 'preparing', 'waitingInput', 'stopping', 'admissionPending', 'stopPending', 'recoveryRequired'].includes(String(job.status)))
      diagnostics.push(`作业 ${id} 状态 ${job.status} 待核实`)
    inspect(id, job.status, job.agentHost, row(job.agentSelection).host, job.runtimeHost)
  }
  for (const task of deliveries) {
    const status = String(task.status)
    if (!task.status && Array.isArray(task.revisions)) continue
    const active = ['running', 'admissionPending', 'stopPending', 'canceling'].includes(status)
    const attempts = Array.isArray(task.attempts) ? task.attempts.map(row) : []
    const unsettled = attempts.filter(a => !a.withdrawn && !a.settledLocallyAt && a.jobId)
    for (const attempt of unsettled) {
      if (!byId.has(String(attempt.jobId))) inspect(String(attempt.jobId), status, attempt.runtimeHost)
    }
    if (status === 'admissionPending' || !unsettled.length && (active || task.pendingRequest != null || !['draft', 'review', 'canceled', 'passed', 'returned'].includes(status))) {
      const pending = row(task.pendingRequest)
      const id = String(pending.jobId ?? task.jobId ?? task.id)
      if (byId.has(id)) continue
      // Multiple previews can coexist. Only the admitted request and its pinned revision identify the host.
      const requestId = task.dispatchRequestId ?? pending.requestId
      const candidates = attempts.filter(a => !a.withdrawn && !a.settledLocallyAt && !a.jobId &&
        (requestId == null || a.requestId === requestId))
      const scopes = Array.isArray(task.scopes) ? task.scopes.map(row) : []
      const hosts = candidates.map(attempt => {
        const scope = scopes.find(s => s.revision != null && s.revision === attempt.revision)
        const role = row(attempt.input).role
        const target = role === 'review' ? scope?.review ?? scope?.implement : role === 'implement' ? scope?.implement : null
        return attempt.runtimeHost ?? row(target).runtimeHost ?? pending.runtimeHost ?? 'unknown'
      })
      if (hosts.length) inspect(id, status, ...hosts)
      else inspect(id, status, pending.runtimeHost ?? (requestId == null ? task.runtimeHost : undefined))
    }
  }
  for (const mandate of mandates) {
    const status = String(mandate.status)
    const review = status === 'auto_review' || mandate.autoReviewStatus === 'running'
    const id = String((review ? mandate.autoReviewJobId : mandate.jobId) ?? mandate.id)
    if (byId.has(id) && !review && !blockers.has(id)) continue
    if (!review && ['suspended', 'paused', 'frozen', 'ready_accept', 'manual_handoff', 'superseded', 'terminated'].includes(status)) continue
    const host = row(review ? mandate.autoReview : mandate.implement).runtimeHost
    if (!['queued', 'running', 'revoking', 'revoking_paused', 'auto_review'].includes(status))
      diagnostics.push(`授权单 ${id} 的状态 ${status} 无法识别`)
    if (!blockers.has(id)) inspect(id, status, host)
  }
  for (const note of notes) {
    if (!['queued', 'consumed', 'readyToSend', 'unconsumed_retained', 'withdrawn'].includes(String(note.status))) {
      diagnostics.push(`消息 ${note.id} 的状态 ${note.status} 无法识别`)
      if (note.jobId && !byId.has(String(note.jobId))) inspect(String(note.jobId), note.status, note.runtimeHost)
    }
  }
  return { blockers: [...blockers.values()], diagnostics }
}
