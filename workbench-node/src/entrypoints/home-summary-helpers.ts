import { resolve } from 'node:path'
import type {
  BotOverviewItem,
  DelegationViewAccess,
} from '../contexts/bot-cognition/index.js'
import { extractJobProjectIds } from '../kernel/storage/local-recovery-disposal.js'
import type { ChannelMatter } from '../protocol/contracts/bot-matter.js'
import type { DelegationTaskRecord } from '../protocol/contracts/bot-delegation.js'
import type {
  HomeAiAttentionItem,
  HomeFacilityAlert,
  HomeRouteTarget,
  HomeSpecReminderCategory,
  HomeSpecReminderItem,
} from '../protocol/workbench-home.js'
import type { ModelRow } from '../store.js'
import type { ServerContext, SessionView } from '../transport/http/context.js'

export const MATTER_ATTENTION_STATUSES = new Set([
  'authorization',
  'blocked',
  'signoff',
  'recheck',
  'takenOver',
])

export const MATTER_RUNNING_STATUSES = new Set(['pending', 'running', 'summary', 'stopping'])

export const DELEGATION_ATTENTION_STATUSES = new Set([
  'waiting_human',
  'failed',
  'timed_out',
  'interrupted',
  'unverifiable',
])

export const DELEGATION_RUNNING_STATUSES = new Set(['queued', 'running', 'waiting_children', 'canceling'])

export const QUEUE_BLOCKED_STATUSES = new Set(['paused', 'suspended', 'revoking', 'revoking_paused'])

const NON_DELIVERY_STATE_PREFIXES = ['l1_draft', 'watcher', 'coordinator', 'cognitive']
const URGENT_BOT_STATE_CODES = new Set(['recovery', 'mandate_suspended', 'accept_pending', 'op_stop', 'op_cancel'])
const URGENT_ANSWER_RE = /审批|写入|接管|权限/u
const CHAT_MEDIA_QUOTA_ALERT_RATIO = 0.85
const SPEC_REMINDER_MAX_ITEMS = 30

export function warnHomeSummary(scope: string, cause: unknown): void {
  const msg = cause instanceof Error ? cause.message : String(cause)
  console.warn(`[home-summary] ${scope}: ${msg}`)
}

export function hideLocalPaths(text: string): string {
  return text.replace(
    /(?:\/(?:Users|home|private|tmp|var|Volumes|opt|mnt|root|srv|Applications)\/|[A-Za-z]:[\\/])[^\s"'，；。]*/gu,
    '[本机路径]',
  )
}

export function safeText(text: string, redact: boolean): string {
  return redact ? hideLocalPaths(text) : text
}

export function buildDelegationAccess(session: SessionView): DelegationViewAccess {
  if (session.kind === 'dsh') {
    return { kind: 'dsh', readOnly: session.readOnly }
  }
  if (session.kind === 'mobile') {
    return { kind: 'mobile', readOnly: false }
  }
  return { kind: session.kind, readOnly: session.readOnly }
}

export function extractErrorMessage(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (raw && typeof raw === 'object') {
    const msg = (raw as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return ''
}

export interface ProjectLookup {
  readonly nameById: ReadonlyMap<string, string>
  readonly idByRoot: ReadonlyMap<string, string>
  readonly projectIdBySpecId: ReadonlyMap<string, string>
}

export function resolveJobProjectId(job: ModelRow, lookup: ProjectLookup): string | null {
  for (const candidate of extractJobProjectIds(job)) {
    if (lookup.nameById.has(candidate)) return candidate
  }
  const agentSpecId = typeof job.agentSpecId === 'string' ? job.agentSpecId : ''
  if (agentSpecId) {
    const pid = lookup.projectIdBySpecId.get(agentSpecId)
    if (pid) return pid
  }
  const localTask = job.localProjectTask
  if (localTask && typeof localTask === 'object') {
    const pid = (localTask as { projectId?: unknown }).projectId
    if (typeof pid === 'string' && lookup.nameById.has(pid)) return pid
  }
  const roots = Array.isArray(job.roots) ? job.roots : []
  for (const root of roots) {
    if (typeof root !== 'string' || !root) continue
    const direct = lookup.idByRoot.get(root) ?? lookup.idByRoot.get(resolve(root))
    if (direct) return direct
  }
  return null
}

export function botItemRoute(item: BotOverviewItem): HomeRouteTarget {
  if (item.target.kind === 'conversation') {
    const query: Record<string, string> = { conversation: item.target.conversationId }
    if (item.target.roundId) query.round = item.target.roundId
    if (item.target.questionId) query.question = item.target.questionId
    return { path: '/bots', query }
  }
  if (item.target.view === 'spec' && item.target.specId) {
    return { path: `/specs/${encodeURIComponent(item.target.specId)}`, query: { tab: 'delivery' } }
  }
  if (item.target.view === 'team' && item.target.teamSpecId) {
    return { path: `/specs/team/${encodeURIComponent(item.target.teamSpecId)}` }
  }
  if (item.target.view === 'queue') {
    return { path: '/jobs' }
  }
  const syntheticNonDelivery = NON_DELIVERY_STATE_PREFIXES.some(prefix => item.stateCode.startsWith(prefix))
  if (syntheticNonDelivery) {
    if (item.target.specId && !item.stateCode.startsWith('l1_draft') && !item.stateCode.startsWith('coordinator')) {
      return { path: `/specs/${encodeURIComponent(item.target.specId)}` }
    }
    return { path: '/bots' }
  }
  if (item.target.deliveryId) {
    return { path: `/bots/deliveries/${encodeURIComponent(item.target.deliveryId)}` }
  }
  return { path: '/bots' }
}

export function botItemSourceKind(item: BotOverviewItem): HomeAiAttentionItem['sourceKind'] {
  if (item.stateCode.startsWith('watcher')) return 'watcher'
  if (item.stateCode.startsWith('l1_draft') || item.inlineProposal?.kind === 'l1_draft') return 'l1_draft'
  if (item.stateCode.startsWith('coordinator')) return 'coordinator'
  if (item.target.kind === 'engineering') return 'delivery'
  return 'conversation'
}

export function isBotItemUrgent(item: BotOverviewItem): boolean {
  if (URGENT_BOT_STATE_CODES.has(item.stateCode)) return true
  if (item.stateCode === 'answer' && URGENT_ANSWER_RE.test(item.stateLabel)) return true
  return false
}

export function matterNeedsAttention(
  matter: ChannelMatter,
  redactPrivate: boolean,
): { needed: boolean; reason: string; urgent: boolean } {
  if (matter.status === 'completed' || matter.status === 'terminated') {
    return { needed: false, reason: '', urgent: false }
  }
  if (redactPrivate) {
    if (MATTER_ATTENTION_STATUSES.has(matter.status)) {
      return { needed: true, reason: '请由有权的办理者在原频道核对。', urgent: matter.status === 'authorization' || matter.status === 'blocked' }
    }
    return { needed: false, reason: '', urgent: false }
  }
  if (matter.writeHolds && matter.writeHolds.length > 0) {
    return { needed: true, reason: '存在跨事项写冻结待解除', urgent: true }
  }
  if (matter.scopes.some(s => s.status === 'pending')) {
    return { needed: true, reason: '等待批准频道写范围授权', urgent: true }
  }
  if (matter.sourceChange) {
    return { needed: true, reason: '来源变更提案待拍板', urgent: true }
  }
  if (matter.proposedGoal && matter.proposedGoal.trim()) {
    return { needed: true, reason: '事项目标冲突待澄清', urgent: true }
  }
  if (matter.plan?.confirmation === 'required') {
    return { needed: true, reason: '协作计划待确认', urgent: false }
  }
  if (matter.deliveryAmbiguous) {
    return { needed: true, reason: '交付归属歧义待核对', urgent: false }
  }
  if (MATTER_ATTENTION_STATUSES.has(matter.status)) {
    const labels: Record<string, string> = {
      authorization: '等待写权限或执行授权',
      blocked: matter.blockers[0] || '频道事项已阻塞',
      signoff: '成果已就绪，待人工签收',
      recheck: '成果变更需重新复核',
      takenOver: '已由人工接管待继续',
    }
    return {
      needed: true,
      reason: labels[matter.status] || '频道事项待处理',
      urgent: matter.status === 'authorization' || matter.status === 'blocked',
    }
  }
  return { needed: false, reason: '', urgent: false }
}

export function delegationStateLabel(task: DelegationTaskRecord): string {
  switch (task.status) {
    case 'waiting_human':
      if (task.waitingType === 'guiHandoff') return '委派等待人工接管'
      if (task.waitingType === 'writeApproval') return '委派待批写入'
      return '委派待人工处理'
    case 'unverifiable':
      return task.protectiveWriteLockHeld ? '委派持写锁待核对' : '委派结果待核对'
    case 'failed':
      return '委派失败'
    case 'timed_out':
      return '委派超时'
    case 'interrupted':
      return '委派中断'
    case 'running':
      return '委派运行中'
    case 'waiting_children':
      return '等待子委派'
    case 'queued':
      return '委派排队中'
    case 'canceling':
      return '委派中止中'
    default:
      return task.status
  }
}

export function collectLiveFacilityAlerts(
  ctx: ServerContext,
  session: SessionView,
  cuaStatus: ReturnType<ServerContext['guiControl']['getCachedStatusSummary']> | null,
): HomeFacilityAlert[] {
  const alerts: HomeFacilityAlert[] = []
  const runtimeHealth = ctx.health.snapshot()
  if (runtimeHealth.status === 'stalled') {
    alerts.push({
      id: 'facility:runtime-stalled',
      kind: 'runtime_stalled',
      severity: 'error',
      label: '本机服务异步 I/O 停滞',
      detail: runtimeHealth.message || '写操作已保护性熔断，请核对在途作业后重启服务。',
      settingsTab: 'general',
    })
  }

  const isLocalOrOwner = session.kind === 'owner' || session.kind === 'local'
  if (!isLocalOrOwner) return alerts

  if (cuaStatus) {
    const handoffLease = cuaStatus.activeLeases.find(l => l.waitingReason === 'handoff' || l.waitingApproval)
    if (handoffLease) {
      alerts.push({
        id: 'facility:cua-handoff',
        kind: 'cua_handoff_lease',
        severity: 'warning',
        label: '桌面控制等待人工接管/审批',
        detail: `${handoffLease.assistantName || '助手'} 当前持有桌面租约并等待确认。`,
        settingsTab: 'cua',
      })
    }
    const permDenied =
      cuaStatus.probed &&
      cuaStatus.installed &&
      (cuaStatus.permissions?.accessibility === 'denied' ||
        cuaStatus.permissions?.screenRecording === 'denied' ||
        cuaStatus.issues.some(i => i.severity === 'error'))
    if (permDenied) {
      alerts.push({
        id: 'facility:cua-permission',
        kind: 'cua_permission',
        severity: 'warning',
        label: '桌面控制权限或诊断异常',
        detail: cuaStatus.issues.find(i => i.severity === 'error')?.message || '请检查辅助功能或录屏系统权限。',
        settingsTab: 'cua',
      })
    }
  }

  if (session.kind === 'owner') {
    try {
      const mobile = ctx.mobileControl.getFacilityHealthSnapshot()
      if (mobile.pendingPairingCount > 0) {
        alerts.push({
          id: 'facility:mobile-pairing',
          kind: 'mobile_pairing_pending',
          severity: 'warning',
          label: '移动设备配对待批准',
          detail: mobile.pendingPairingDeviceName
            ? `设备「${mobile.pendingPairingDeviceName}」正在等待本机批准配对。`
            : '有新的移动设备配对请求待本机批准。',
          settingsTab: 'mobile',
        })
      }
      if (mobile.relayMode !== 'off' && mobile.activeDeviceCount > 0 && (mobile.relayUnavailable || !mobile.relayConnected)) {
        alerts.push({
          id: 'facility:mobile-relay',
          kind: 'mobile_relay',
          severity: 'warning',
          label: '移动中继暂未连通',
          detail: mobile.relayError || '已配对移动设备可能无法收到远程同步或推送。',
          settingsTab: 'mobile',
        })
      }
    } catch (cause) {
      warnHomeSummary('mobile-facility', cause)
    }
  }

  try {
    const mediaStats = ctx.chatMedia.getCachedQuotaSnapshot()
    if (mediaStats.quotaBytes > 0 && mediaStats.totalBytes / mediaStats.quotaBytes >= CHAT_MEDIA_QUOTA_ALERT_RATIO) {
      const pct = Math.round((mediaStats.totalBytes / mediaStats.quotaBytes) * 100)
      alerts.push({
        id: 'facility:chat-media-quota',
        kind: 'chat_media_quota',
        severity: pct >= 95 ? 'error' : 'warning',
        label: `对话图片缓存占用 ${pct}%`,
        detail: '接近本机存储配额上限，建议前往存储维护清理历史媒体。',
        settingsTab: 'storage',
      })
    }
  } catch (cause) {
    warnHomeSummary('chat-media-quota', cause)
  }

  return alerts
}

const SPEC_REMINDER_ORDER: readonly {
  kind: HomeSpecReminderCategory
  label: string
  actionLabel: string
}[] = [
  { kind: 'decision', label: '待你决定', actionLabel: '处理事项' },
  { kind: 'signoff', label: '待签收', actionLabel: '逐项签收' },
  { kind: 'writeback', label: '待回写', actionLabel: '核对回写' },
  { kind: 'overdue', label: '需要复查', actionLabel: '复查事项' },
  { kind: 'research', label: '待补充', actionLabel: '补充信息' },
  { kind: 'ready', label: '可确认', actionLabel: '检查并确认' },
]

export function collectSpecReminders(
  ctx: ServerContext,
  scopeProjectId: string | undefined,
  redactPaths: boolean,
  lookup: ProjectLookup,
  fresh = false,
): { total: number; questionTotal: number; pending: number; items: HomeSpecReminderItem[] } {
  try {
    const overview = ctx.specReads.overviewCached(scopeProjectId, fresh)
    let rowTotal = 0
    let questionTotal = 0
    const items: HomeSpecReminderItem[] = []
    for (const def of SPEC_REMINDER_ORDER) {
      const group = overview.reminders?.[def.kind]
      if (!group) continue
      rowTotal += group.total
      questionTotal += group.questionTotal
      for (const entry of group.items) {
        if (items.length >= SPEC_REMINDER_MAX_ITEMS) break
        const firstQuestion = entry.questions[0]
        const needsReconfirm = def.kind === 'ready' && Boolean(entry.needsReconfirmation)
        let title = entry.title
        let detail = '主规格已具备确认条件'
        let categoryLabel = def.label
        let actionLabel = def.actionLabel
        let blocking = false
        if (firstQuestion) {
          title = firstQuestion.title
          detail = entry.count > 1 ? `${entry.title} · 共 ${entry.count} 项${def.label}` : entry.title
          blocking = Boolean(firstQuestion.blocking)
        } else if (needsReconfirm) {
          categoryLabel = '新版待确认'
          actionLabel = '核对新版'
          detail = entry.materialChange?.reason || '确认范围或采用材料已变化'
        } else if (def.kind !== 'ready') {
          detail = `共 ${entry.count} 项${def.label}`
        }
        const query: Record<string, string> = {
          tab: 'content',
          category: def.kind,
        }
        if (entry.task && entry.round) {
          title = entry.task.title
          detail = [entry.title, entry.task.source].filter(Boolean).join(' · ')
          const labels = {
            decision: ['待你决定', '查看变化'], adopt: ['待你纳入', '受理决定'],
            review: ['证据待复核', '核对凭证'], blocked: ['有阻塞', '核对阻塞'], close: ['待结案', '查看终点'],
          } as const
          ;[categoryLabel, actionLabel] = labels[entry.task.kind]
          blocking = entry.task.kind !== 'close'
          query.tab = 'lifecycle'
          delete query.category
          query.team = '1'
          query.round = entry.round
          query.task = entry.task.id
          if (entry.item) query.item = entry.item
        }
        const signoffEntry = entry
        if (def.kind === 'signoff' && signoffEntry.round && signoffEntry.item) {
          detail = `${signoffEntry.pending ?? entry.count} 条需逐项签收`
          query.tab = 'lifecycle'
          delete query.category
          query.team = '1'
          query.round = signoffEntry.round
          query.item = signoffEntry.item
        }
        if (firstQuestion) query.questionId = firstQuestion.id
        if (needsReconfirm) query.focus = 'materials'
        items.push({
          id: ['spec-rem', def.kind, entry.specId, firstQuestion?.id ?? entry.task?.id].filter(Boolean).join(':'),
          category: def.kind,
          categoryLabel,
          specId: entry.specId,
          specTitle: safeText(entry.title, redactPaths),
          projectId: lookup.projectIdBySpecId.get(entry.specId) ?? null,
          projectName: safeText(entry.projectName, redactPaths),
          title: safeText(title, redactPaths),
          detail: safeText(detail, redactPaths),
          blocking,
          ...(needsReconfirm ? { needsReconfirmation: true } : {}),
          count: entry.count,
          actionLabel,
          route: { path: `/specs/${encodeURIComponent(entry.specId)}`, query },
        })
      }
    }
    return { total: rowTotal, questionTotal, pending: overview.reminders.signoff?.pending ?? 0, items }
  } catch (cause) {
    warnHomeSummary('spec-reminders', cause)
    return { total: 0, questionTotal: 0, pending: 0, items: [] }
  }
}
