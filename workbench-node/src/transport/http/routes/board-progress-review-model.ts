import type { ExperienceNote, MeasurementDecision, TrialResult } from '../../../protocol/board-progress.js'
import type { recheckSnapshot, ScenarioPlan, ScenarioRecipe } from '../../../contexts/execution-sandbox/index.js'
import type {
  MeasurementOrigin, ReviewCheckout as Checkout, ReviewOrigin, ReviewPin as Pin,
} from '../../../contexts/spec-governance/index.js'
import type { Context } from './acceptance-board-source.js'

type Reference = ReviewOrigin & { scope: string }
type Home = Awaited<ReturnType<Context['specGovernance']['channelHomeBindings']>>
export type ReviewSpace = { source: string; home: Home; pins: Map<string, Pin>; checkouts: Map<string, Checkout>; snapshots: TrialSpace; scenarios?:Map<string,ScenarioPlan> }
export type ReviewReceipt = {
  spec: string; version: string; task: string; clause: string; project: string
  basis: string; fact: string; operation: string; at: string; request: string; decision: MeasurementDecision
  comparison?: string
  joint?: { scope: string; shared: string; item: string }
  reference?: Reference
  git?: MeasurementOrigin
  notes?: (ExperienceNote & { request: string })[]
}

type Snapshot = Awaited<ReturnType<typeof recheckSnapshot>>
export type TrialSpace = Map<string, Snapshot>
type Projection = Omit<TrialResult,'scenario'|'sources'|'token'|'experienceToken'|'following'|'serviceStarted'|'localService'>
export type TrialRecord = Projection & {
  id: string; task: string; spec: string; version: string; clause: string
  projects: string[]; basis: string; snapshot: string; at: string; receipt?: string; original: string
  recipe?: ScenarioRecipe
  follow?: string
  lease?: { key:string; started:string; instance?:string }
  local?: {
    grant:string
    attempts:number
    phase?:NonNullable<TrialResult['localService']>['phase']
    retryAt?:string
    issue?:string
  }
}
