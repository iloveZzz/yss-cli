import type { DeliveryWindow } from '../../../delivery-autonomy/index.js'
import { jobProof } from '../../domain/team-protocol.js'
import { affectedScope, independentFrom, itemsIn } from './adoption.js'
import type { Round } from './round-model.js'

export interface JobAccess {
  proof: string
  accountId: string
  delegatedBy?: string
  window: DeliveryWindow
}

/** Preserve only a running job's original authority. Closed, reassigned,
 * suspended or changed work cannot become executable when tracking stops. */
export function previousJobAccess(round: Round): JobAccess[] {
  if (!round.active || !round.bindings.length) return []
  const current = round.versions.at(-1)!
  const affected = affectedScope(round)
  const conflicts = (step: string, item?: string) => round.conflicts.some(row => {
    const old = row.verified ?? row.observed
    return row.state !== 'resolved' && (old.coverage !== 'selected' ||
      old.steps.includes(step) || (item !== undefined && old.items.includes(item)))
  })
  return round.bindings.flatMap(binding => {
    const { actor, delegatedBy, step, candidate, goalVersion } = binding
    const before = round.versions.find(row => row.version === goalVersion)?.value
    const previous = before?.steps.find(row => row.id === step)
    const target = current.value.steps.find(row => row.id === step)
    if (!before || !previous || !target || !before.specDigest || target.repository !== previous.repository ||
        target.assignee && target.assignee !== (delegatedBy ?? actor) ||
        current.value.candidate !== candidate || before.candidate !== candidate ||
        affected.steps.has(step) || conflicts(step)) return []
    const originals = itemsIn(before).filter(row => row.step === step)
    const applicable = itemsIn(current.value).filter(row => row.step === step)
    const locked = binding.items ?? originals.map(row => row.id)
    if (locked.some(id => !originals.some(item => item.id === id))) return []
    const whole = goalVersion === current.version || independentFrom(round, step).includes(goalVersion)
    const active = locked.filter(id => applicable.some(row => row.id === id) &&
      !affected.items.has(id) && !conflicts(step, id) && (whole || independentFrom(round, step, id).includes(goalVersion)))
    if (!active.length && (locked.length || !whole)) return []
    const paused = locked.filter(id => !active.includes(id))
    const partial = !whole || paused.length || active.length !== originals.length || active.length !== applicable.length
    const paths = new Set<string>()
    for (const id of active) {
      const oldPaths = originals.find(row => row.id === id)?.paths
      const newPaths = applicable.find(row => row.id === id)?.paths
      if (!oldPaths?.length || !newPaths || oldPaths.length !== newPaths.length || !oldPaths.every(path => newPaths.includes(path))) {
        if (partial) return []
        paths.clear()
        break
      }
      for (const path of oldPaths) paths.add(path)
    }
    return [{
      accountId: actor, delegatedBy,
      proof: jobProof({ projectId: round.projectId, specId: round.specId, roundId: round.id, bindingId: binding.id,
        accountId: actor, goalVersion, candidate, repository: previous.repository, step, specDigest: before.specDigest, items: locked }),
      window: { items: active, paused, ...(paths.size && { paths: [...paths] }) },
    }]
  })
}
