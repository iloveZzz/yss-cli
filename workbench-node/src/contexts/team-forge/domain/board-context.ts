import type { Access, Proof, Work } from '../../../protocol/acceptance-board.js'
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
