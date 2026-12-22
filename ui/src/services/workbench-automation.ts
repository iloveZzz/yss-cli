import { apiRequest } from './workbench'

export type AutomationMode = 'reminder' | 'read' | 'verify' | 'candidateWrite'
export type ScheduleTiming =
  | { kind: 'once'; zone: string; at: string }
  | { kind: 'interval'; zone: string; at: string; minutes: number }
  | { kind: 'daily'; zone: string; time: string }
  | { kind: 'weekly'; zone: string; time: string; weekdays: number[] }
  | { kind: 'cron'; zone: string; expression: string }

export interface AutomationSource {
  kind: 'matter' | 'delivery'
  id: string
  title: string
  conversationId?: string
  closed?: boolean
  specId?: string
  delegationIds: string[]
  verifiers: { id: string; project: string; name: string }[]
}
export interface SchedulePlan {
  title: string
  source: Pick<AutomationSource, 'kind' | 'id'>
  timing: ScheduleTiming
  mode: AutomationMode
  requiredVerifierIds: string[]
  instruction: string
}
export interface Schedule extends SchedulePlan {
  id: string
  version: number
  ruleVersion?: number
  nextAt: string | null
  status: 'active' | 'paused' | 'completed' | 'stopped'
  reason: string
  grantId: string | null
  grantRevision: number
}
export interface AutomationLimits {
  maxRounds: number
  maxActiveDurationMs: number
  sameErrorThreshold: number
  verifierTimeoutMs: number
}
export interface AutomationGrant {
  id: string
  revision: number
  scheduleId: string
  status: 'active' | 'expired' | 'revoked' | 'exhausted' | 'invalidated'
  expiresAt: string
  usedMs: number
  usedRounds: number
  sameBlocks: number
  summary: string
  reason: string
  budget: AutomationLimits
  actions: string[]
}
export interface ScheduleRun {
  id: string
  scheduleId: string
  linkedRunId?: string
  scheduleVersion?: number
  grantRevision: number
  dueAt: string
  firstMissedAt: string | null
  startedAt: string
  endedAt: string | null
  status: 'claimed' | 'running' | 'completed' | 'blocked' | 'unknown' | 'skipped' | 'stopped'
  reason: string
  refId: string | null
  read: boolean
}
export interface AutomationSnapshot {
  schedules: Schedule[]
  grants: AutomationGrant[]
  runs: ScheduleRun[]
  sources: AutomationSource[]
}
type ScheduleCommand =
  | { action: 'pause' | 'stop' | 'revoke'; id: string; version: number }
  | { action: 'read' | 'reconcile'; runId: string }

const url = '/api/automation'
export const readAutomation = (signal?: AbortSignal) => apiRequest<AutomationSnapshot>('/api/bots/schedules', { signal })
export const readAutomationAttention = () => apiRequest<{ count: number; title: string }>(url + '/attention')
export const changeAutomation = (command: ScheduleCommand) => apiRequest<Schedule | ScheduleRun>(
  '/api/bots/schedules', { body: command, trackIntent: false, retryUncertain: false },
)
