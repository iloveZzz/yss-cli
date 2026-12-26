import { sha256 } from '../../../protocol.js'
import type { ProgressConfig, ProgressJob, ProgressRun, ProgressScope } from '../../../protocol/board-progress.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import { conflict, removedBoardClause } from '../../../contexts/team-forge/index.js'
import type { DeliveryRoutesContext } from '../context.js'
import type { Context, load } from './acceptance-board-source.js'

export type Services = Context & Pick<DeliveryRoutesContext, 'verifiers'>
export type Board = ReturnType<typeof load>
export type Target = ProgressConfig['targets'][number]
export type Seat = { channel: string; conversation: string; bot: string; tag: string; project: string }
export type Binding = {
  host?: Seat
  worktrees?: string[]
  review: Seat
  joint: string
  checkouts: Record<string, string>
  targets: (Target & { host: Seat; tag: string; config: string })[]
}
export type WriteReceipt = { id: string; digest: string; at: string; evidence: string; head: string }
export type Candidate = {
  job: string
  digest: string
  key: string
  written?: WriteReceipt
  pending?: boolean
}
export type Dispatch = ProgressJob & { request: string; key: string; promptDigest: string; channel: string }
export type Step = 'current' | 'develop' | 'candidate' | 'write' | 'actual'
export type State = Omit<ProgressRun, 'jobs'> & {
  jobs: Dispatch[]
  spec: string
  version: string
  binding: string
  step: Step
  cycle: number
  waitingFor?: string
  checks?: string[]
  failures?: string[]
  diagnosis?: string
  baseline?: string
  validated?: string
  pendingCheck?: { combination: string; at: string; receipt?: string; source?: 'direct' | 'batch' }
  candidates: Record<string, Candidate>
  // Keep the last proven write per repository even when only one side is repaired.
  previous: Record<string, Candidate>
}
export type Book = { spec: string; version: string; config: ProgressConfig; binding: string; runs: State[] }
export const hash = (data: unknown) => sha256(JSON.stringify(data))
export const active = (run: ProgressRun) => !['passed', 'paused', 'blocked', 'failed', 'stopped'].includes(run.phase)
export function scopeRows(reader: SpecReader, scope: ProgressScope) {
  let items = reader.acs.filter((c) => !removedBoardClause(c))
  if (scope.kind === 'requirement') {
    if (!scope.requirement || scope.clauses || reader.frs.filter((f) => f.id === scope.requirement).length !== 1)
      conflict('请核对完整需求。')
    items = items.filter((c) => c.frRefs?.includes(scope.requirement!))
  } else if (scope.kind === 'selected') {
    if (!scope.clauses?.length || scope.requirement || scope.clauses.some((id) => !items.some((c) => c.id === id)))
      conflict('勾选范围已变化，请核对有效条款。')
    items = items.filter((c) => scope.clauses!.includes(c.id))
  } else if (scope.clauses || scope.requirement) conflict('整版推进不能同时指定部分条款。')
  if (!items.length) conflict('该范围没有可推进的验收条款。')
  return [...new Map(items.map((c) => [c.id, c])).values()]
}

export function projectRun(run: State): ProgressRun {
  const { id, clause, task, phase, reason, round, updated, projects, evidence } = run
  const jobs = run.jobs.map(({ project, bot, job, conversation, stage, status }) => ({
    project,
    bot,
    job,
    conversation,
    stage,
    status,
  }))
  return { id, clause, task, phase, reason, round, updated, projects, evidence, jobs,
    config: run.config, batch: run.batch, issued: run.issued, token: hash(run) }
}
export type Session = {
  // An interactive command can cover multiple clauses. Neither this cache nor
  // the selected set survives a new command, restart, or revoked authorization.
  batch?: { selected: Set<string>; observations: Map<string, string> }
  ctx: Services
  identity: string
  allowed: Set<string>
  config: ProgressConfig
  binding: Binding
  spec: string
  version: string
  source: string
  access: (pid: string | undefined, mode: 'read' | 'write') => Promise<void>
}
export interface Execution extends Session {
  run: State
  signal: AbortSignal
  check: () => Promise<void>
  save: () => void
  reader: () => SpecReader
}
