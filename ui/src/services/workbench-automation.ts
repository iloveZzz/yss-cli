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
export interface AutomationScope {
  executorId: string
  target: string
  summary: string
  paths: string[]
  bindingDigest: string
  actions: string[]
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
  | { action: 'reschedule'; id: string; version: number; timing: ScheduleTiming }
  | { action: 'create'; requestId: string; plan: SchedulePlan }
  | { action: 'grant'; id: string; version: number; bindingDigest: string; expiresAt: string; budget: AutomationLimits }
  | { action: 'pause' | 'resume' | 'stop' | 'revoke' | 'run'; id: string; version: number }
  | { action: 'read' | 'reconcile'; runId: string }

const url = '/api/automation'
export const readAutomation = (signal?: AbortSignal) => apiRequest<AutomationSnapshot>('/api/bots/schedules', { signal })
export const readAutomationAttention = () => apiRequest<{ count: number; title: string }>(url + '/attention')
export const readAutomationScope = (id: string) =>
  apiRequest<AutomationScope>(url + '/' + encodeURIComponent(id) + '/scope')
export const previewSchedule = (timing: ScheduleTiming) =>
  apiRequest<{ dates: string[] }>(url + '/preview', { body: timing, trackIntent: false })
export const changeAutomation = (command: ScheduleCommand) => apiRequest<Schedule | ScheduleRun>(
  command.action === 'grant' ? '/api/bots/automation-grants' : '/api/bots/schedules', { body: command, trackIntent: false, retryUncertain: false },
)
