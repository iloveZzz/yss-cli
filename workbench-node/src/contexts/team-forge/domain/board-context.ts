import { attemptFinished, type Access, type BoardDelivery, type Decision, type Proof, type Work } from '../../../protocol/acceptance-board.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'

export type BoardContext = {
  actor: string
  now: string
  shared: boolean
  verifiedJob?: string
  can: (actor: string, project: string, role: Access, clauses?: string[]) => boolean
  reader: (spec: string, version?: string) => SpecReader | undefined
  verify: (proof: Proof, task: Work, viewer?: string) => boolean
}

export function permitted(ctx: BoardContext, task: Work, role: Access, actor = ctx.actor, clauses?: string[]) {
  return (
    (!task.personal || actor === task.owner) &&
    (!task.hidden || actor === task.creator) &&
    task.projects.every((p) => ctx.can(actor, p, role, clauses))
  )
}

export function pending(d: Decision, now: string) {
  return !d.invalid && !d.receivedAt && (!d.expires || Date.parse(d.expires) > Date.parse(now))
}

export const delivering = (t: Work) => t.delivery?.some(d => d.status === 'running')
export const active = (t: Work) => delivering(t) || t.attempts.some((a) => !attemptFinished(a.status))

// A user's original task can stay visible after a delegated checkout is revoked.
// Apply the same per-clause permissions to its latest receipt and its history.
export function canReadDelivery(ctx: BoardContext, row: BoardDelivery) {
  return !row.partial || (!!row.projects?.length && row.projects.every((p) => ctx.can(ctx.actor, p, 'view')))
}

export function deliveryProjection(ctx: BoardContext, task: Work, manage: boolean) {
  return {
    delivery: task.delivery?.filter((d) => canReadDelivery(ctx, d)),
    log: manage ? task.log.filter((l) => (!l.delivery || canReadDelivery(ctx, l.delivery)) &&
      (!l.finding || (!ctx.shared && l.finding.projects.every(p => ctx.can(ctx.actor, p, 'view'))))) : [],
  }
}

export function canFinishManually(ctx: BoardContext, task: Work) {
  if (!task.delivery?.length) return true
  if (task.delivery.some(d => !d.partial || d.status !== 'passed' || !d.evidence.length || !canReadDelivery(ctx, d)))
    return false
  return !!task.scope?.clauses.every(id => task.delivery!.some(d => d.version === task.scope!.version && d.clause === id))
}
