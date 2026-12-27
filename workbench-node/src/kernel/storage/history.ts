import type { ModelRow, WorkbenchStore } from '../../store.js'

export function editHistory(edit: ModelRow) {
  const writes = edit.status === 'completed' ? [{
    eventId: edit.id, recordedAt: edit.recordedAt, projectId: edit.projectId, path: edit.path,
    beforeDigest: edit.beforeDigest, afterDigest: edit.afterDigest, before: edit.before, after: edit.after,
  }] : []
  const checkout = edit.checkout as ModelRow | undefined
  const branch = typeof checkout?.branch === 'string' ? checkout.branch.replace(/^refs\/heads\//, '') : null
  const transaction = edit.transaction as ModelRow | undefined
  return {
    id: edit.id, runId: edit.id, specDigest: edit.specDigest, status: edit.status, updatedAt: edit.updatedAt,
    host: edit.dshSessionId ? 'dsh-desktop' : 'yss-cli', sessionId: edit.dshSessionId,
    projectRoot: edit.projectRoot, checkout: checkout ? { branch, head: checkout.head } : null,
    authorizedPath: edit.path, transactionId: transaction?.id ?? edit.transactionId,
    checkoutDigest: edit.checkoutDigest,
    recoveryPath: edit.status === 'recoveryRequired' ? edit.recoveryPath : undefined,
    writes: { items: writes, truncated: false },
  }
}

export function receiptHistory(store: WorkbenchStore, specId: string, requestId?: string, sessionId?: string) {
  const edits = [...store.extensionRows('specFileEdit', '$.specId', specId),
    ...store.extensionRows('nodeSpecEdit', '$.specId', specId)]
  const reviews = store.extensionRows('specReadOnlyReview', '$.specId', specId)
  const proposals = store.extensionRows('specDshProposal', '$.basis.specId', specId)
  const knownEdits = new Set(edits.map(entry => entry.id))
  const selected = (id: unknown, session: unknown) =>
    (requestId === undefined || requestId === id) && (sessionId === undefined || sessionId === session)
  const rows = [
    ...edits.filter(edit => selected(edit.id, edit.dshSessionId)).map(editHistory),
    ...reviews.filter(review => selected(review.id, review.dshSessionId)).map(review => {
      const checkout = review.checkout as ModelRow
      return {
        id: review.id, runId: review.id, specDigest: checkout.specDigest,
        host: review.dshSessionId ? 'dsh-desktop' : 'yss-cli', sessionId: review.dshSessionId, status: 'completed',
        updatedAt: review.createdAt, mode: 'readOnly', referenceOnly: checkout.referenceOnly === true, projectRoot: checkout.projectRoot,
        checkout: checkout.checkout, checkoutDigest: checkout.checkoutDigest, writes: { items: [], truncated: false },
      }
    }),
    ...proposals.flatMap(proposal => {
      const basis = proposal.basis as ModelRow
      if (knownEdits.has(basis.requestId) || !selected(basis.requestId, basis.sessionId)) return []
      return [{
        id: basis.requestId, host: 'dsh', status: proposal.status, updatedAt: proposal.updatedAt,
        sessionId: basis.sessionId, specDigest: basis.specDigest, checkoutDigest: basis.checkoutDigest,
        mode: 'proposal', fileRequestIds: Array.isArray(proposal.files)
          ? proposal.files.map(file => String(file.requestId)) : [],
        authorizedPath: proposal.path, writes: { items: [], truncated: false },
      }]
    }),
  ].sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
  return { total: rows.length, items: rows.slice(0, 20) }
}

export function restoreDshRecord(kind: 'job' | 'agentRun' | 'agentRound', row: ModelRow): ModelRow {
  const [hostKey, metaKey] = kind === 'job' ? ['agentHost', 'agentSelection'] : ['host', 'hostSettings']
  const meta = row[metaKey] as ModelRow | null | undefined
  if (row[hostKey] !== 'codex' || (row.dshRecord !== true && meta?.dshRecord !== true)) return row
  const next: ModelRow = { ...row, [hostKey]: 'dsh' }
  delete next.dshRecord
  if (meta && typeof meta === 'object') {
    const { dshRecord: _marker, ...rest } = meta
    next[metaKey] = Object.keys(rest).length ? rest : null
  }
  return next
}

export function encodeDshRecord(kind: 'job' | 'agentRun' | 'agentRound', row: ModelRow): ModelRow {
  const [hostKey, metaKey] = kind === 'job' ? ['agentHost', 'agentSelection'] : ['host', 'hostSettings']
  if (row[hostKey] !== 'dsh') return row
  const meta = row[metaKey] as ModelRow | null | undefined
  return {
    ...row,
    [hostKey]: 'codex',
    dshRecord: true,
    [metaKey]: meta && typeof meta === 'object' ? { ...meta, dshRecord: true } : { dshRecord: true },
  }
}

export function recordedJob(job: ModelRow) {
  return restoreDshRecord('job', job)
}

export function historicalJob(job: ModelRow) {
  const selection = job.agentSelection as ModelRow | undefined
  return typeof selection?.deliveryId !== 'string'
}

const terminalStatuses = new Set(['completed', 'succeeded', 'failed', 'canceled', 'cancelled', 'interrupted', 'stopped', 'recoveryRequired'])

export function terminalJobStatus(status: string) {
  return terminalStatuses.has(status)
}
