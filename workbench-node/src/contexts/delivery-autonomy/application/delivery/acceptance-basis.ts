import type { WorkbenchStore } from '../../../../store.js'
import { frozenAcceptanceMethod, readEvidenceBasisText } from '../../infrastructure/bot-delivery-evidence.js'
import { currentScope, type StoredDeliveryTask, type StoredFrozenRef, type StoredEvidence } from '../bot-delivery-types.js'

export function hasDeliveryJobReport(ctx: { readonly store: WorkbenchStore }, jobId: string): boolean {
  let cursor = 0
  for (;;) {
    const events = ctx.store.eventsThrough(jobId, cursor, Number.MAX_SAFE_INTEGER)
    const last = events[events.length - 1]
    if (!last) return false
    if (
      events.some((evt) => {
        if (evt.kind !== 'item/completed') return false
        const item = evt.payload.item as Record<string, unknown> | undefined
        return item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim().length > 0
      })
    ) {
      return true
    }
    cursor = last.id
  }
}

export function computeAcceptanceBasis(
  ctx: { readonly store: WorkbenchStore },
  task: StoredDeliveryTask,
  frozen: StoredFrozenRef,
) {
  const scope = currentScope(task)
  const evidence = task.evidences.filter(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const missing = []
  let readyAt = frozen.createdAt
  for (const item of scope.items) {
    const rows = evidence.filter(row => row.input.itemId === item.id)
    const failed = rows.some(row => row.input.outcome === 'failed')
    const method = frozenAcceptanceMethod(item)
    const legacyExperience = scope.draft.purpose && /约定体验|体验签收|需人工体验/.test(item.text)
    const experience = method === 'both' || method === 'human' || legacyExperience
    const objective = method === 'both' || (legacyExperience && /客观实测/.test(item.text))
    // Use the verified original, not the row's self-reported basisKind. A single
    // successful observation cannot stand in for both parts of a combined AC.
    let valid: StoredEvidence | undefined
    let manual = false, measured = false
    if (!failed) for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index]
      if (row.input.outcome !== 'passed' || !row.input.kind) continue
      const stored = readEvidenceBasisText(ctx.store, row.id, frozen)
      if (!stored || (row.basisKind && row.basisKind !== stored.basis.kind)) continue
      if (stored.basis.kind === 'manualObservation') manual = true
      else measured = true
      valid ??= row
      if ((!experience || manual) && (!objective || measured)) break
    }
    if (valid) {
      if (method === 'unresolved') {
        missing.push({ id: item.id, reason: '验收方式待核对' })
        continue
      }
      if (experience && !manual) {
        missing.push({ id: item.id, reason: '待体验' })
        continue
      }
      if (objective && !measured) {
        missing.push({ id: item.id, reason: '待客观实测' })
        continue
      }
      if (valid.createdAt > readyAt) readyAt = valid.createdAt
      continue
    }
    const outcome = failed ? 'failed' : rows.at(-1)?.input.outcome
    const reason = outcome === 'passed' ? '逐项实测依据或原件缺失'
      : outcome === 'failed' ? '验证失败'
        : outcome === 'unverified' ? '待核实'
          : outcome === 'notRun' ? '尚未执行'
            : task.evidences.some(row => row.frozenId !== frozen.id && row.input.itemId === item.id && row.input.outcome === 'passed')
              ? '仅有旧版凭证' : '尚未执行'
    missing.push({ id: item.id, reason })
  }
  const reviewRequired = Boolean(scope.review || (scope.draft.purpose && scope.items.some(item => item.independentReview)))
  const review = task.reviews.findLast(row => row.revision === scope.revision && row.frozenId === frozen.id)
  const reviewClear = Boolean(review?.clear && hasDeliveryJobReport(ctx, review.jobId))
  if (reviewClear && review && review.createdAt > readyAt) readyAt = review.createdAt
  return { missing, reviewRequired, reviewClear, review, readyAt }
}
