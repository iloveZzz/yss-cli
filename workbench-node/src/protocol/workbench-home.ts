import { z } from 'zod'
import { identifier } from '../protocol.js'
import { wireObject } from './wire.js'

export type HomeUrgentBlockerKind =
  | 'gui_handoff'
  | 'recovery_required'
  | 'queue_blocked'
  | 'delegation_write_lock'
  | 'team_pending_report'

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

export type HomeSpecReminderCategory =
  | 'decision'
  | 'signoff'
  | 'research'
  | 'overdue'
  | 'writeback'
  | 'ready'

export interface HomeSpecReminderItem {
  id: string
  category: HomeSpecReminderCategory
  categoryLabel: string
  specId: string
  specTitle: string
  projectId: string | null
  projectName: string
  title: string
  detail: string
  blocking: boolean
  needsReconfirmation?: boolean
  count: number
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

export interface WorkbenchHomeSummaryResponse {
  generatedAt: string
  revision: number
  scopeProjectId: string | null
  urgentBlockers: HomeUrgentBlocker[]
  dismissedRecoveries?: Array<{ jobId: string; title: string }>
  urgentTotal: number
  scopedUrgentHiddenCount: number
  aiAttention: {
    total: number
    undismissedTotal: number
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

export const workbenchHomeSummaryQuery = wireObject({
  project: identifier.optional(),
  fresh: z.enum(['0', '1']).optional(),
})
