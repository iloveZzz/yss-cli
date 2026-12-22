import { apiRequest } from './workbench'

export type HomeUrgentBlockerKind =
  | 'gui_handoff'
  | 'recovery_required'
  | 'queue_blocked'
  | 'delegation_write_lock'

export type HomeAiAttentionSourceKind =
  | 'conversation'
  | 'channel_matter'
  | 'delegation'
  | 'delivery'
  | 'coordinator'
  | 'l1_draft'
  | 'watcher'

export type HomeRunningSourceKind =
  | 'conversation'
  | 'channel_matter'
  | 'delegation'
  | 'delivery'
  | 'job'

export type HomeFacilityAlertKind =
  | 'runtime_stalled'
  | 'cua_permission'
  | 'cua_handoff_lease'
  | 'mobile_relay'
  | 'mobile_pairing_pending'
  | 'chat_media_quota'

export interface HomeRouteTarget {
  path: string
  query?: Record<string, string>
}

export interface HomeUrgentBlocker {
  id: string
  kind: HomeUrgentBlockerKind
  severity: 'error' | 'warning'
  title: string
  detail: string
  projectId: string | null
  projectName: string | null
  scope: 'project' | 'global'
  recoveryDismissal?: { jobId: string; revision: string }
  expiresAt?: string
  updatedAt: string
  actionLabel: string
  route: HomeRouteTarget
}

export interface HomeAiAttentionItem {
  id: string
  sourceKind: HomeAiAttentionSourceKind
  stateCode: string
  stateLabel: string
  tone: 'attention' | 'running' | 'success' | 'neutral'
  urgent: boolean
  title: string
  detail: string
  botName: string | null
  projectId: string | null
  projectName: string | null
  updatedAt: string
  actionLabel: string
  route: HomeRouteTarget
  reminderIds?: string[]
  reminderDismissed?: boolean
  delegationRemoval?: { taskId: string; revision: string }
  watcherId?: string
}

export function dismissRecoveryReminder({ jobId, revision }: NonNullable<HomeUrgentBlocker['recoveryDismissal']>) {
  return apiRequest<{ dismissed: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/dismiss-recovery-reminder`, {
    body: { revision },
  })
}

export function removeDelegationAttention({ taskId, revision }: NonNullable<HomeAiAttentionItem['delegationRemoval']>) {
  return apiRequest<{ removed: boolean }>(`/api/bots/delegations/${encodeURIComponent(taskId)}/remove-attention`, {
    body: { revision },
  })
}

export interface HomeRunningItem {
  id: string
  sourceKind: HomeRunningSourceKind
  stateLabel: string
  title: string
  detail: string
  botName: string | null
  projectId: string | null
  projectName: string | null
  updatedAt: string
  route: HomeRouteTarget
}

export interface HomeWorktreeSummaryItem {
  id: string
  taskId: string
  title: string
  status: 'running' | 'candidate' | 'attention'
  projectId: string | null
  projectName: string | null
  updatedAt: string
  route: HomeRouteTarget
}

export interface HomeFacilityAlert {
  id: string
  kind: HomeFacilityAlertKind
  severity: 'error' | 'warning'
  label: string
  detail: string
  settingsTab: 'general' | 'cua' | 'mobile' | 'storage'
}

export interface WorkbenchHomeSummary {
  generatedAt: string
  revision: number
  scopeProjectId: string | null
  urgentBlockers: HomeUrgentBlocker[]
  dismissedRecoveries?: Array<{ jobId: string; title: string }>
  urgentTotal?: number
  scopedUrgentHiddenCount: number
  aiAttention: {
    total: number
    undismissedTotal?: number
    scopedHiddenGlobalCount: number
    scopedHiddenOtherCount: number
    items: HomeAiAttentionItem[]
  }
  running: {
    total: number
    jobsTotal: number
    worktrees: {
      occupied: number
      limit: number
      candidateCount: number
      attentionCount: number
      items: HomeWorktreeSummaryItem[]
    }
    items: HomeRunningItem[]
  }
  shellBadges: {
    workbenchHardBlockers: number
    botsAttention: number
  }
  facilityAlerts: HomeFacilityAlert[]
}

export function loadWorkbenchHomeSummary(
  signal?: AbortSignal,
  projectId?: string,
  fresh = false,
): Promise<WorkbenchHomeSummary> {
  const params = new URLSearchParams()
  if (projectId) params.set('project', projectId)
  if (fresh) params.set('fresh', '1')
  const query = params.toString()
  return apiRequest<WorkbenchHomeSummary>(`/api/workbench/home-summary${query ? `?${query}` : ''}`, { signal })
}

export function blockerKindLabel(kind: HomeUrgentBlockerKind): string {
  switch (kind) {
    case 'gui_handoff':
      return '人工接管'
    case 'recovery_required':
      return '工程锁死'
    case 'queue_blocked':
      return '写队列中断'
    case 'delegation_write_lock':
      return '委派写锁'
  }
}

export function aiSourceKindLabel(kind: HomeAiAttentionSourceKind): string {
  switch (kind) {
    case 'channel_matter':
      return '频道事项'
    case 'delegation':
      return '跨 Bot 委派'
    case 'delivery':
      return '工程交付'
    case 'coordinator':
      return '跨仓协同'
    case 'l1_draft':
      return 'L1 提案'
    case 'watcher':
      return '盯盘守望'
    case 'conversation':
      return '助手对话'
  }
}

export function runningSourceKindLabel(kind: HomeRunningSourceKind): string {
  if (kind === 'job') return '作业'
  return aiSourceKindLabel(kind)
}

export function formatCountdownLabel(expiresAt: string | undefined, nowMs: number): string {
  if (!expiresAt) return ''
  const diff = Date.parse(expiresAt) - nowMs
  if (!Number.isFinite(diff)) return ''
  if (diff <= 0) return '已超时待核对'
  const totalSec = Math.ceil(diff / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `剩余 ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function hiddenScopeSummary(globalCount: number, otherCount: number, noun = '待办'): string {
  if (globalCount > 0 && otherCount > 0) {
    return `另有 ${globalCount} 项全局与 ${otherCount} 项其他工程${noun}`
  }
  if (globalCount > 0) {
    return `另有 ${globalCount} 项全局/跨工程${noun}`
  }
  if (otherCount > 0) {
    return `另有 ${otherCount} 项其他工程${noun}`
  }
  return ''
}

export function facilityAlertRoute(alert: HomeFacilityAlert): HomeRouteTarget {
  return { path: '/settings', query: { section: alert.settingsTab } }
}
