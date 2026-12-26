import { attemptFinished, type Access, type Decision, type Proof, type Work } from '../../../protocol/acceptance-board.js'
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
