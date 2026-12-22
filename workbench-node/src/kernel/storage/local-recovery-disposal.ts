import { z } from 'zod'
import { sha256, WorkbenchError } from '../../protocol.js'
import { assertMandatorySecurityConstraints, parseSecurityConstraintObject } from '../../protocol/wire.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'
const DELIVERY_REQUEST_KIND = 'deliveryRequest'
const DELIVERY_TASK_KIND = 'botDelivery'

const ATTENTION_REVIEWED_KIND = 'botAttentionReviewed'

const resolveRecoveryShape = {
  status: z.enum(['interrupted', 'failed']),
  reason: z.string().trim().min(1).max(500),
  confirmedNoActiveProcess: z.literal(true),
  requestId: z.string().min(1).max(128).optional(),
}

export function extractJobProjectIds(job: ModelRow): string[] {
  const ids = new Set<string>()
  if (typeof job.projectId === 'string' && job.projectId) ids.add(job.projectId)
  if (Array.isArray(job.projectIds)) {
    for (const item of job.projectIds) if (typeof item === 'string' && item) ids.add(item)
  }
  const scope = job.scope as ModelRow | undefined
  if (scope && typeof scope.projectId === 'string' && scope.projectId) ids.add(scope.projectId)
  const target = job.target as ModelRow | undefined
  if (target && typeof target.projectId === 'string' && target.projectId) ids.add(target.projectId)
  return [...ids]
}

export function findRecoveryLockingJobsForProject(store: WorkbenchStore, projectId: string): ModelRow[] {
  return store.extensionRows('job').filter(job => {
    if (String(job.status ?? '') !== 'recoveryRequired') return false
    return extractJobProjectIds(job).includes(projectId)
  })
}

export function assertProjectNotLockedByRecovery(store: WorkbenchStore, projectId: string): void {
  const blocking = findRecoveryLockingJobsForProject(store, projectId)
  if (blocking.length > 0) {
    throw new WorkbenchError(
      'RECOVERY_REQUIRED',
      `工程存在未收口的待核对历史作业（${blocking.map(j => String(j.id)).join(', ')}），请先在工作台核实收口后再继续。`,
      409,
    )
  }
}

export function listRecoveryRequiredJobs(store: WorkbenchStore): ModelRow[] {
  return store.extensionRows('job')
    .filter(job => String(job.status ?? '') === 'recoveryRequired')
    .sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')))
}

// Acknowledgement belongs to one version of the alert, never to the job's lifecycle.
function reminderRevision(job: ModelRow): string {
  return sha256(JSON.stringify(job))
}

export function listRecoveryReminders(store: WorkbenchStore) {
  return listRecoveryRequiredJobs(store).map(job => {
    const revision = reminderRevision(job)
    const dismissed = store.extensionById('recoveryReminderDismissal', String(job.id))?.revision === revision
    return { job, revision, dismissed }
  })
}

export function dismissRecoveryReminder(store: WorkbenchStore, jobId: string, revision: string) {
  return store.mutateExtension(() => {
    const job = store.extensionById('job', jobId)
    if (job?.status !== 'recoveryRequired' || reminderRevision(job) !== revision) {
      throw new WorkbenchError('CONFLICT', '作业状态已变化，请查看最新提醒。', 409)
    }
    const changed = store.extensionById('recoveryReminderDismissal', jobId)?.revision !== revision
    if (changed) {
      store.writeExtension('recoveryReminderDismissal', jobId, { id: jobId, revision, dismissedAt: new Date().toISOString() })
    }
    return { changed, result: { dismissed: true } }
  })
}

export function resolveRecoveryJob(store: WorkbenchStore, jobId: string, body: unknown): ModelRow {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkbenchError('INVALID_INPUT', '待核对作业终态处置格式无效。', 400)
  }
  assertMandatorySecurityConstraints(
    body as Record<string, unknown>,
    ['status', 'reason', 'confirmedNoActiveProcess'],
    '待核对作业终态处置',
  )
  const input = parseSecurityConstraintObject(resolveRecoveryShape, body, '待核对作业终态处置')
  const receiptKey = input.requestId ? `resolve-recovery:${jobId}:${input.requestId}` : null
  const fingerprint = sha256(JSON.stringify({ jobId, status: input.status, reason: input.reason }))
  if (receiptKey) {
    const existing = store.findReceipt(receiptKey, fingerprint)
    if (existing) return existing
  }

  const current = store.extensionById('job', jobId)
  if (!current) {
    throw new WorkbenchError('NOT_FOUND', '未找到指定的作业记录。', 404)
  }
  if (String(current.status ?? '') !== 'recoveryRequired') {
    throw new WorkbenchError(
      'CONFLICT',
      `仅处于 recoveryRequired 状态的作业允许执行终态核实收口（当前状态：${String(current.status ?? 'unknown')}）。`,
      409,
    )
  }

  const now = new Date().toISOString()
  const updated: ModelRow = {
    ...current,
    status: input.status,
    updatedAt: now,
    finishedAt: typeof current.finishedAt === 'string' ? current.finishedAt : now,
    resolvedRecoveryAt: now,
    resolvedRecoveryReason: input.reason,
    agentDispatchUncertain: false,
  }

  // Single-transaction atomic convergence: update job + attention marker + linked Bot delivery attempts + receipt + increment revision.
  return store.mutateExtension(() => {
    if (receiptKey) {
      const existingInTx = store.findReceipt(receiptKey, fingerprint)
      if (existingInTx) return { changed: false, result: existingInTx }
    }
    const original = store.extensionById('job', jobId)
    const deliveryId = (current.agentSelection as ModelRow | undefined)?.deliveryId
    if (!original || original.status !== 'recoveryRequired' || original.requestId !== current.requestId ||
        original.updatedAt !== current.updatedAt ||
        store.extensionRows('activeProcessLease').some(lease => !lease.closedAt &&
          (lease.jobId === jobId || (deliveryId && lease.deliveryId === deliveryId)))) {
      throw new WorkbenchError('CONFLICT', '原作业已更新或仍有进程占用，请重新核对。', 409)
    }
    store.writeExtension('job', jobId, updated)
    store.writeExtension(ATTENTION_REVIEWED_KIND, jobId, {
      reviewed: true,
      resolvedAt: now,
      status: input.status,
      reason: input.reason,
    })
    let settledAttempts = 0
    const jobRequestId = typeof current.requestId === 'string' ? current.requestId : null
    for (const kind of [DELIVERY_TASK_KIND, DELIVERY_REQUEST_KIND] as const) {
      for (const recRow of store.extensionRows(kind)) {
        if (kind === DELIVERY_TASK_KIND && (!deliveryId || recRow.id !== deliveryId)) continue
        const attempts = Array.isArray(recRow.attempts) ? (recRow.attempts as ModelRow[]) : []
        let modified = false
        for (const attempt of attempts) {
          const matches = attempt && (
            (attempt.jobId === jobId && (!jobRequestId || attempt.requestId === jobRequestId)) ||
            (!attempt.jobId && jobRequestId && attempt.requestId === jobRequestId &&
              (recRow.id === deliveryId || (deliveryId && recRow.deliveryId === deliveryId)))
          )
          if (matches && !attempt.settledLocallyAt) {
            attempt.settledLocallyAt = now
            modified = true
            settledAttempts++
          }
        }
        if (modified && typeof recRow.id === 'string') {
          if (kind === DELIVERY_TASK_KIND) {
            if (typeof recRow.version !== 'number') throw new WorkbenchError('CONFLICT', '原任务版本无法核实。', 409)
            recRow.version++
            if (['running', 'canceling', 'admissionPending', 'stopPending'].includes(String(recRow.status)) &&
                (!recRow.dispatchRequestId || recRow.dispatchRequestId === jobRequestId) &&
                !attempts.some(a => a.jobId && !a.settledLocallyAt)) {
              recRow.status = recRow.status === 'canceling' ? 'canceled' : 'review'
              delete recRow.dispatchRequestId
            }
          }
          store.writeExtension(kind, recRow.id, { ...recRow, attempts, updatedAt: now })
        }
      }
    }
    const response: ModelRow = {
      job: updated,
      settledDeliveryAttempts: settledAttempts,
      releasedProjectIds: extractJobProjectIds(updated),
      revision: store.revision() + 1,
    }
    if (receiptKey) {
      store.saveReceipt(receiptKey, fingerprint, response)
    }
    return {
      changed: true,
      result: response,
    }
  })
}
