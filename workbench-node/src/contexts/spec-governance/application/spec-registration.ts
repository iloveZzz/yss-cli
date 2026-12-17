import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { SpecReadModel } from './spec-reads.js'

export const registrationChange = z.strictObject({
  requestId: identifier,
  operation: z.enum(['release', 'delete']),
  targets: z.array(z.strictObject({ specId: identifier, projectId: identifier, token: digest })).min(1).max(200)
    .refine(items => new Set(items.map(item => item.specId)).size === items.length, '不能重复选择同一份 Spec。'),
})

export function changeRegistrations(repository: SpecGovernanceRepository, reads: SpecReadModel, request: z.infer<typeof registrationChange>) {
  const { operation, targets } = request
  const fingerprint = sha256(JSON.stringify(['specRegistrations', operation, targets]))
  // Force a fresh disk read, even when the SQLite revision did not change (e.g. git restore).
  // No await between the read and the single writer transaction.
  const snapshot = reads.refresh()
  const rows = new Map(snapshot.rows.map(({ item }) => [item.specId, item]))
  return repository.changeRegistrations(request, fingerprint, snapshot.revision, target => {
    const item = rows.get(target.specId)
    if (!item || item.projectId !== target.projectId || item.registrationToken !== target.token ||
        (operation === 'release' && !item.active))
      throw new WorkbenchError('CONCURRENT_CHANGE', '所选 Spec 的登记、来源或待核实状态已变化，请刷新后重新选择。', 409)
  })
}
