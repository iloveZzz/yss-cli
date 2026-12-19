import type { CandidateSnapshotRef } from '../../../../protocol/contracts/bot-matter.js'
import type { DelegationTaskRecord } from '../../../../protocol/contracts/bot-delegation.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { DelegationSharedState } from './delegation-types.js'
import { digest, type WorktreeRecords } from './worktree-records.js'

function stale(): never { throw new WorkbenchError('CONFLICT','候选版本、授权或验证依据已变化。请核对上游。',409) }

/** Only immutable, re-hashed revision blobs are read. The checkout and validation trial are never shared. */
export function frozenCandidate(state: DelegationSharedState, records: WorktreeRecords, task: DelegationTaskRecord,
  key: string, upstreamSnapshotIds: string[]) {
  const tree = task.worktreeId && records.tree(task.worktreeId)
  const snapshot = records.snapshot(key)
  if (!tree || tree.pending || tree.removed || tree.review || tree.unconfirmed || !tree.revision ||
      tree.taskId !== task.id || !snapshot || snapshot.target !== task.targetProjectId ||
      snapshot.contributors[tree.id] !== tree.revision || !snapshot.selected.includes(tree.id) ||
      snapshot.selected.length !== 1 || !snapshot.results?.length || !snapshot.checks.length ||
      snapshot.results.length !== snapshot.checks.length + 1 ||
      !snapshot.checks.some(c => c.kind === 'automatic') ||
      snapshot.results.some(r => r.digest !== key || r.status !== 'passed')) stale()
  const row = records.revision(tree.revision)
  if (!row || row.taskId !== task.id || row.treeId !== tree.id || row.attempt !== task.attemptCount || row.seal !== tree.seal) stale()
  const changes = records.read(row.id)
  const candidateFiles = changes.map(c => c.path)
  if (!changes.length || !state.ports?.canReviewMatterTree?.(task, candidateFiles, false)) stale()
  // Never fall back to sharing the whole revision after withdrawal of a limited grant.
  const grants = task.matterId ? state.ports.matterGrants?.(task) : undefined
  const limited = grants?.some(g => g.sharedFiles !== undefined)
  const allowed = new Set(grants?.flatMap(g => g.status === 'approved' && !g.withdrawnAt ? g.sharedFiles ?? [] : []))
  const files = limited ? changes.filter(c => allowed.has(c.path)) : changes
  if (!files.length) stale()
  const service = state.ports.verifiers
  if (!service) stale()
  const enabled = service.listMatterVerifiers(snapshot.target,!!task.matterId).items
  for (const check of snapshot.checks) {
    const result = snapshot.results.find(r => r.kind === check.kind && r.id === check.id)
    if (check.kind === 'manual') {
      if (!result?.evidence || !state.store.readArtifactBlob(result.evidence).length) stale()
      continue
    }
    const credential = result?.evidence && service.getCredential(result.evidence).credential
    if (!credential || check.kind !== 'automatic' || !check.config || credential.projectId !== snapshot.target || credential.upstreamDigest !== snapshot.upstreamDigest ||
        credential.status !== 'passed' || 'verifier:' + credential.verifierId !== check.id ||
        credential.verifierConfigDigest !== check.config || !enabled.some(v => v.id === credential.verifierId &&
          v.enabled && v.configDigest === check.config)) stale()
  }
  const ref = { sourceKind: 'matter' as const, sourceTaskId: task.id, sourceAttempt: row.attempt, projectId:snapshot.target,
    baseline:snapshot.head, candidateRevision:row.id, contentDigest:row.seal, ...(limited && { candidateFiles }), allowedFiles:files.map(c => c.path),
    verificationDigest:digest([key,snapshot.results]), upstreamSnapshotIds }
  // Renewing a receipt on the same immutable candidate keeps downstream pins usable.
  const required = snapshot.checks.filter(c => c.kind === 'automatic').map(c => [c.id,c.config]).sort()
  const snapshotRef: CandidateSnapshotRef = { ...ref, id:digest([task.id, row.attempt, row.id, row.seal,
    snapshot.target, snapshot.head, snapshot.scopes, snapshot.bindings, snapshot.contributors, required, upstreamSnapshotIds, ...(limited ? [ref.allowedFiles] : [])]) }
  return { snapshotRef, files }
}
