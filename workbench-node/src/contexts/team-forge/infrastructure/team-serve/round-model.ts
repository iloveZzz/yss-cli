import type { DecisionInput, Goal, OldRound, ReportInput, TeamAction } from '../../domain/team-protocol.js'

export type Entry = { id: string, actor: string, at: string, delegatedBy?: string }
export type Version = Entry & {
  version: string, value: Goal, reason: string, detached?: Goal['items'], omitted?: string[], revision?: number, rebasedFrom?: string,
  impact?: Extract<TeamAction, { kind: 'goal' }>['impact'],
}
export type Report = Entry & {
  input: ReportInput, attribution: 'current' | 'late' | 'observation' | 'reverified', reusable?: boolean, gaps?: string[],
}
export type Hold = Entry & {
  steps: string[], items?: string[], reason: string, source: string, goalVersion: string,
  declaration?: true, goal?: Goal,
  resolution?: Entry & { reason: string, source: string },
}
export type Decision = Entry & { input: DecisionInput, condition: string, rule: string, evidence: string[], check?: string }
export type Legacy = Entry & {
  observed: OldRound, state: 'pending' | 'redirected' | 'resolved',
  verified?: OldRound, reason?: string, source?: string,
}
export type Binding = Entry & Pick<Extract<TeamAction, { kind: 'bindWork' }>, 'step' | 'goalVersion' | 'candidate' | 'source' | 'items'>
export type Invalidation = Entry & { reportId: string, item?: string, reason: string, source: string }
export type Outcome = Entry & {
  kind: 'closed' | 'cancelled' | 'corrected' | 'restored',
  method?: 'automatic' | 'authorized', reason: string, source?: string, endpointReport?: string,
}
export type Round = {
  id: string, specId: string, projectId: string, revision: number, active: boolean,
  acceptancePolicy?: 'evidence', basisPolicy?: 'delivery', holds?: Hold[],
  versions: Version[], reports: Report[], decisions: Decision[], conflicts: Legacy[],
  bindings: Binding[], invalidations: Invalidation[], outcomes: Outcome[],
}
