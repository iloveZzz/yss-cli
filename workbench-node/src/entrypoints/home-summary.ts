import { resolve } from 'node:path'
import type { BotOverviewSnapshot } from '../contexts/bot-cognition/index.js'
import { WorkbenchError } from '../protocol.js'
import type { ChannelMatter } from '../protocol/contracts/bot-matter.js'
import type { DelegationTreeNodeView } from '../protocol/contracts/bot-delegation.js'
import type {
  HomeAiAttentionItem,
  HomeRouteTarget,
  HomeRunningItem,
  HomeUrgentBlocker,
  WorkbenchHomeSummaryResponse,
} from '../protocol/workbench-home.js'
import type { HomeSummaryReadOptions, ServerContext, SessionView } from '../transport/http/context.js'
import {
  botItemRoute,
  botItemSourceKind,
  buildDelegationAccess,
  collectLiveFacilityAlerts,
  collectSpecReminders,
  DELEGATION_ATTENTION_STATUSES,
  DELEGATION_RUNNING_STATUSES,
  delegationStateLabel,
  extractErrorMessage,
  isBotItemUrgent,
  MATTER_RUNNING_STATUSES,
  matterNeedsAttention,
  QUEUE_BLOCKED_STATUSES,
  resolveJobProjectId,
  safeText,
  warnHomeSummary,
  type ProjectLookup,
} from './home-summary-helpers.js'

const PREVIEW_LIMIT = 20
const URGENT_PREVIEW_LIMIT = 10
const SUMMARY_CACHE_MAX_KEYS = 32
const SUMMARY_CACHE_TTL_MS = 1500
const ACTIVE_JOB_STATUSES = new Set(['queued', 'preparing', 'running', 'stopping'])

interface CachedSqliteProjection {
  readonly revision: number
  readonly expiresAt: number
  readonly lookup: ProjectLookup
  readonly urgentBlockers: HomeUrgentBlocker[]
  readonly aiAttention: HomeAiAttentionItem[]
  readonly running: HomeRunningItem[]
  readonly activeJobsProjectIds: Array<string | null>
}

function sessionCacheKey(session: SessionView): string {
  const mode = session.readOnly ? 'ro' : 'rw'
  if (session.kind === 'mobile') {
    const privilege = session.highPrivilege ? 'hp' : 'std'
    return `${session.kind}:${mode}:${session.deviceId}:${privilege}`
  }
  return `${session.kind}:${mode}`
}

export class HomeSummaryAggregator {
  private readonly cache = new Map<string, CachedSqliteProjection>()

  invalidate(): void {
    this.cache.clear()
  }

  read(
    ctx: ServerContext,
    projectId: string | undefined,
    session: SessionView | undefined,
    fresh = false,
    options: HomeSummaryReadOptions = {},
  ): WorkbenchHomeSummaryResponse {
    if (!session) {
      throw new WorkbenchError('UNAUTHORIZED', '未认证会话禁止读取工作台首页聚合数据。', 401)
    }
    if (session.specId || session.jobId) {
      throw new WorkbenchError('FORBIDDEN', '单对象受限会话无权读取全工作台首页聚合数据。', 403)
    }

    const revision = ctx.jobLedger.revision()
    const key = sessionCacheKey(session)
    const nowMs = performance.now()
    let base = !fresh ? this.cache.get(key) : undefined
    if (!base || base.revision !== revision || nowMs >= base.expiresAt) {
      base = this.computeSqliteProjection(ctx, session, revision, nowMs)
      if (this.cache.size > SUMMARY_CACHE_MAX_KEYS) this.cache.clear()
      this.cache.set(key, base)
    }

    return this.mergeLiveState(ctx, base, projectId, session, fresh, options)
  }

  private computeSqliteProjection(
    ctx: ServerContext,
    session: SessionView,
    revision: number,
    nowMs: number,
  ): CachedSqliteProjection {
    const generatedAt = new Date().toISOString()
    const isDsh = session.kind === 'dsh'
    const isDshReadOnly = isDsh && session.readOnly
    const isLocalOrOwner = session.kind === 'owner' || session.kind === 'local'
    const entry: 'workbench' | 'dsh' = isDsh ? 'dsh' : 'workbench'
    const delegationAccess = buildDelegationAccess(session)

    const catalog = ctx.workbench.catalog()
    const lookup: ProjectLookup = {
      nameById: new Map<string, string>(catalog.projects.map(p => [String(p.id), String(p.name)])),
      idByRoot: new Map<string, string>(
        catalog.projects.flatMap(p => {
          const root = String(p.rootPath)
          const pid = String(p.id)
          const resolved = resolve(root)
          return resolved === root ? [[root, pid]] : [[root, pid], [resolved, pid]]
        }),
      ),
      projectIdBySpecId: new Map<string, string>(catalog.specs.map(s => [String(s.id), String(s.projectId)])),
    }

    const allUrgent: HomeUrgentBlocker[] = []
    const urgentSeen = new Set<string>()
    const urgentRecoveryJobIds = new Set<string>()
    const urgentQueueItemIds = new Set<string>()
    const urgentDelegationIds = new Set<string>()
    const pushUrgent = (item: HomeUrgentBlocker) => {
      if (urgentSeen.has(item.id)) return
      urgentSeen.add(item.id)
      allUrgent.push(item)
    }

    const cachedTeamContext = (() => {
      try {
        return ctx.teamBridge.cachedOverviewContext()
      } catch (cause) {
        warnHomeSummary('team-overview-context', cause)
        return undefined
      }
    })()

    let botSnapshot: BotOverviewSnapshot | null = null
    try {
      botSnapshot = ctx.overview.snapshot(entry, cachedTeamContext)
    } catch (cause) {
      if (cause instanceof WorkbenchError && cause.code === 'RECOVERY_REQUIRED') {
        pushUrgent({
          id: 'bot-ledger:recovery-required',
          kind: 'recovery_required',
          severity: 'error',
          title: '执行台账完整性待核对',
          detail: safeText(cause.message, isDsh),
          projectId: null,
          projectName: null,
          scope: 'global',
          updatedAt: generatedAt,
          actionLabel: '查看执行记录',
          route: { path: '/jobs' },
        })
      } else {
        warnHomeSummary('bot-overview-snapshot', cause)
      }
    }
    const botNameById = new Map<string, string>((botSnapshot?.bots ?? []).map(b => [b.id, b.name]))

    const matters: ChannelMatter[] = (() => {
      try {
        return ctx.botMatters.service.list().filter(m => m.status !== 'completed' && m.status !== 'terminated')
      } catch (cause) {
        warnHomeSummary('bot-matters', cause)
        return []
      }
    })()

    const delegations: DelegationTreeNodeView[] = (() => {
      try {
        return ctx.botDelegation.listSummaryTasks(delegationAccess)
      } catch (cause) {
        warnHomeSummary('bot-delegations', cause)
        return []
      }
    })()

    // 1. Urgent blockers from SQLite / local files
    if (isLocalOrOwner) {
      const recoveryJobs = (() => {
        try {
          return ctx.jobLedger.listRecoveryRequiredJobs()
        } catch (cause) {
          warnHomeSummary('recovery-jobs', cause)
          return []
        }
      })()
      for (const job of recoveryJobs) {
        const id = typeof job.id === 'string' ? job.id : ''
        if (!id) continue
        urgentRecoveryJobIds.add(id)
        const pid = resolveJobProjectId(job, lookup)
        const pname = pid ? lookup.nameById.get(pid) ?? null : null
        const errMsg = extractErrorMessage(job.error)
        pushUrgent({
          id: `recovery:${id}`,
          kind: 'recovery_required',
          severity: 'error',
          title: typeof job.title === 'string' && job.title ? job.title : '异常中断作业待恢复收口',
          detail: errMsg || '该作业重启后待人工核实，将阻塞所属工程后续写入。',
          projectId: pid,
          projectName: pname,
          scope: pid ? 'project' : 'global',
          updatedAt: typeof job.updatedAt === 'string' ? job.updatedAt : generatedAt,
          actionLabel: '去恢复收口',
          route: { path: `/jobs/${encodeURIComponent(id)}` },
        })
      }
    }

    const activeQueue = (() => {
      try {
        return ctx.queue.list({ includeTerminal: false }).items
      } catch (cause) {
        warnHomeSummary('active-queue', cause)
        return []
      }
    })()
    for (const qItem of activeQueue) {
      const closureMissing = qItem.closureVerified === false
      if (!QUEUE_BLOCKED_STATUSES.has(qItem.status) && !closureMissing) continue
      urgentQueueItemIds.add(qItem.id)
      const pid = qItem.projectId && lookup.nameById.has(qItem.projectId) ? qItem.projectId : null
      const pname = pid ? lookup.nameById.get(pid) ?? null : null
      let detail = `队列状态为 ${qItem.status}，需人工处置后恢复排队。`
      if (qItem.pauseReason) detail = qItem.pauseReason
      else if (closureMissing) detail = '残留进程封闭尚未核实，工程写槽位已保护性暂停。'
      pushUrgent({
        id: `queue:${qItem.id}`,
        kind: 'queue_blocked',
        severity: 'error',
        title: pname ? `${pname} 写队列已阻断` : '工程写队列已阻断',
        detail: safeText(detail, isDsh),
        projectId: pid,
        projectName: pname,
        scope: pid ? 'project' : 'global',
        updatedAt: qItem.updatedAt || generatedAt,
        actionLabel: '处置队列',
        route: { path: '/jobs' },
      })
    }

    for (const node of delegations) {
      const task = node.task
      if (task.status === 'unverifiable' && task.protectiveWriteLockHeld) {
        urgentDelegationIds.add(task.id)
        pushUrgent({
          id: `delegation-lock:${task.id}`,
          kind: 'delegation_write_lock',
          severity: 'error',
          title: `委派持有写保护锁：${safeText(task.title, isDsh)}`,
          detail: '隔离委派状态待核对，已锁定关联工程写入，请核实并解除保护锁。',
          projectId: task.targetProjectId ?? null,
          projectName: task.targetProjectName ?? null,
          scope: task.targetProjectId ? 'project' : 'global',
          updatedAt: task.updatedAt,
          actionLabel: '核对委派',
          route: { path: '/bots', query: { overviewTab: 'delegations' } },
        })
      }
    }

    const localTeamPending = (() => {
      try {
        return ctx.teamBridge.team.listLocalPending()
      } catch (cause) {
        warnHomeSummary('team-local-pending', cause)
        return []
      }
    })()
    const teamBindings = (() => {
      const byTeamSpec = new Map<string, { localProjectId: string | null; localSpecId: string | null }>()
      try {
        for (const delivery of ctx.deliveryRepo.list('botDelivery')) {
          if (delivery.trash) continue
          const teamBinding = delivery.teamBinding as { teamSpecId?: string } | undefined
          if (!teamBinding?.teamSpecId) continue
          const source = delivery.source as { specId?: string } | undefined
          const scopes = Array.isArray(delivery.scopes) ? delivery.scopes as Array<{ implement?: { projectId?: string } }> : []
          const lastImplProjectId = scopes.at(-1)?.implement?.projectId
          let specId: string | null = null
          if (typeof source?.specId === 'string') specId = source.specId
          else if (typeof delivery.specId === 'string') specId = delivery.specId

          let rawPid: string | null = null
          if (typeof lastImplProjectId === 'string') rawPid = lastImplProjectId
          else if (typeof delivery.projectId === 'string') rawPid = delivery.projectId

          let pid: string | null = null
          if (rawPid && lookup.nameById.has(rawPid)) pid = rawPid
          else if (specId) pid = lookup.projectIdBySpecId.get(specId) ?? null

          byTeamSpec.set(teamBinding.teamSpecId, { localProjectId: pid, localSpecId: specId })
        }
      } catch (cause) {
        warnHomeSummary('team-bindings', cause)
      }
      return byTeamSpec
    })()
    for (const pending of localTeamPending) {
      const mapped = teamBindings.get(pending.specId)
      const localPid = mapped?.localProjectId ?? lookup.projectIdBySpecId.get(pending.specId) ?? null
      const localPname = localPid ? lookup.nameById.get(localPid) ?? null : null
      const route: HomeRouteTarget = mapped?.localSpecId
        ? { path: `/specs/${encodeURIComponent(mapped.localSpecId)}`, query: { tab: 'lifecycle' } }
        : { path: `/specs/team/${encodeURIComponent(pending.specId)}` }
      pushUrgent({
        id: `team-pending:${pending.projectId}:${pending.specId}:${pending.operationId}`,
        kind: 'team_pending_report',
        severity: 'warning',
        title: '团队离线报告待提交或核对',
        detail: safeText(pending.message || `本机暂存上报处于 ${pending.state} 状态，联网后请核对提交。`, isDsh),
        projectId: localPid,
        projectName: localPname,
        scope: localPid ? 'project' : 'global',
        updatedAt: pending.savedAt || generatedAt,
        actionLabel: '查看团队进度',
        route,
      })
    }

    // 2. Unified AI attention items (deduplicated against urgent blockers & channel matters)
    const allAiAttention: HomeAiAttentionItem[] = []
    const matterConversationIds = new Set<string>()
    const matterDeliveryIds = new Set<string>()

    for (const matter of matters) {
      const check = matterNeedsAttention(matter, isDshReadOnly)
      if (!check.needed) continue
      matterConversationIds.add(matter.conversationId)
      for (const d of matter.deliveries) {
        if (d.id) matterDeliveryIds.add(d.id)
      }
      const pid = matter.projectId && lookup.nameById.has(matter.projectId) ? matter.projectId : null
      allAiAttention.push({
        id: `matter:${matter.id}`,
        sourceKind: 'channel_matter',
        stateCode: `matter_${matter.status}`,
        stateLabel: check.urgent ? '事项待拍板' : '事项待处理',
        tone: 'attention',
        urgent: check.urgent,
        title: safeText(isDshReadOnly ? '频道协作事项' : (matter.goal || '频道协作事项'), isDsh),
        detail: safeText(check.reason, isDsh),
        botName: null,
        projectId: pid,
        projectName: pid ? lookup.nameById.get(pid) ?? null : null,
        updatedAt: matter.updatedAt,
        actionLabel: '打开事项',
        route: { path: '/bots', query: { conversation: matter.conversationId, matter: matter.id } },
      })
    }

    const seenBotJobIds = new Set<string>()
    for (const item of botSnapshot?.items ?? []) {
      if (item.target.kind === 'conversation' && item.target.jobId) {
        seenBotJobIds.add(item.target.jobId)
      }
    }

    for (const item of (botSnapshot?.items ?? []).filter(i => i.section === 'attention')) {
      if (item.id === 'watchers:restart_paused_summary') continue
      if (item.target.kind === 'conversation' && matterConversationIds.has(item.target.conversationId)) continue
      if (item.target.kind === 'engineering' && matterDeliveryIds.has(item.target.deliveryId)) continue
      if (item.target.kind === 'conversation' && item.target.jobId && urgentRecoveryJobIds.has(item.target.jobId)) continue
      if (item.target.kind === 'engineering' && item.target.view === 'queue' && item.target.queueItemId && urgentQueueItemIds.has(item.target.queueItemId)) continue
      const watcherId = item.stateCode === 'watcher_alerted' && item.id.startsWith('watcher:')
        ? item.id.slice('watcher:'.length)
        : undefined
      const reminderDismissed = Array.isArray(item.reminderIds) && item.reminderIds.length === 0
      allAiAttention.push({
        id: `bot:${item.id}`,
        sourceKind: botItemSourceKind(item),
        stateCode: item.stateCode,
        stateLabel: item.stateLabel,
        tone: item.tone,
        urgent: isBotItemUrgent(item),
        title: safeText(item.title, isDsh),
        detail: safeText(item.description || item.context || item.stateLabel, isDsh),
        botName: item.botName || null,
        projectId: item.projectId ?? null,
        projectName: item.projectName ?? null,
        updatedAt: item.updatedAt,
        actionLabel: item.actionLabel || '前往处理',
        route: botItemRoute(item),
        ...(item.reminderIds?.length ? { reminderIds: item.reminderIds } : {}),
        ...(reminderDismissed ? { reminderDismissed: true } : {}),
        ...(watcherId ? { watcherId } : {}),
      })
    }

    if (botSnapshot && botSnapshot.restartPausedWatchers.count > 0) {
      for (const watcher of botSnapshot.restartPausedWatchers.items) {
        const pid = watcher.projectId ?? null
        const reminderDismissed = !watcher.reminderId
        allAiAttention.push({
          id: `watcher-paused:${watcher.id}`,
          sourceKind: 'watcher',
          stateCode: 'watcher_restart_paused',
          stateLabel: '守望器待恢复',
          tone: 'attention',
          urgent: false,
          title: safeText(watcher.title || '盯盘守望器重启暂停', isDsh),
          detail: '服务重启后已暂停，如需继续盯盘请恢复运行。',
          botName: null,
          projectId: pid,
          projectName: pid ? lookup.nameById.get(pid) ?? null : null,
          updatedAt: watcher.updatedAt || generatedAt,
          actionLabel: '去恢复',
          route: watcher.conversationId
            ? { path: '/bots', query: { conversation: watcher.conversationId } }
            : { path: '/bots' },
          ...(watcher.reminderId ? { reminderIds: [watcher.reminderId] } : {}),
          ...(reminderDismissed ? { reminderDismissed: true } : {}),
        })
      }
    }

    for (const node of delegations) {
      const task = node.task
      if (!DELEGATION_ATTENTION_STATUSES.has(task.status)) continue
      if (urgentDelegationIds.has(task.id)) continue
      const canOpen = node.canOpenConversation && !node.maskedUnauthorized && Boolean(task.calleeConversationId)
      const route: HomeRouteTarget =
        task.status === 'waiting_human' && canOpen && task.calleeConversationId
          ? { path: '/bots', query: { conversation: task.calleeConversationId } }
          : { path: '/bots', query: { overviewTab: 'delegations' } }
      allAiAttention.push({
        id: `delegation:${task.id}`,
        sourceKind: 'delegation',
        stateCode: `delegation_${task.status}`,
        stateLabel: delegationStateLabel(task),
        tone: 'attention',
        urgent: task.status === 'waiting_human' || Boolean(task.protectiveWriteLockHeld),
        title: safeText(task.title, isDsh),
        detail: safeText(task.waitingReason || task.failureDetail || delegationStateLabel(task), isDsh),
        botName: botNameById.get(task.calleeAssistantId) ?? null,
        projectId: task.targetProjectId ?? null,
        projectName: task.targetProjectName ?? null,
        updatedAt: task.updatedAt,
        actionLabel: task.status === 'waiting_human' ? '前往处理' : '核对委派',
        route,
      })
    }

    allAiAttention.sort((a, b) => {
      if (a.urgent !== b.urgent) return a.urgent ? -1 : 1
      const aDismissed = Boolean(a.reminderDismissed)
      const bDismissed = Boolean(b.reminderDismissed)
      if (aDismissed !== bDismissed) return aDismissed ? 1 : -1
      return b.updatedAt.localeCompare(a.updatedAt)
    })

    // 3. Running items (Matters + BotOverview running + Delegations + non-bot active jobs)
    const allRunning: HomeRunningItem[] = []
    const runningMatterConvIds = new Set<string>()

    for (const matter of matters) {
      if (!MATTER_RUNNING_STATUSES.has(matter.status)) continue
      runningMatterConvIds.add(matter.conversationId)
      const pid = matter.projectId && lookup.nameById.has(matter.projectId) ? matter.projectId : null
      allRunning.push({
        id: `run-matter:${matter.id}`,
        sourceKind: 'channel_matter',
        stateLabel: matter.status === 'stopping' ? '事项停止中' : '事项推进中',
        title: safeText(isDshReadOnly ? '频道协作事项' : (matter.goal || '频道协作事项'), isDsh),
        detail: safeText(isDshReadOnly ? '多助手协作进行中' : (matter.nextStep || '多助手协作进行中'), isDsh),
        botName: null,
        projectId: pid,
        projectName: pid ? lookup.nameById.get(pid) ?? null : null,
        updatedAt: matter.updatedAt,
        route: { path: '/bots', query: { conversation: matter.conversationId, matter: matter.id } },
      })
    }

    for (const item of (botSnapshot?.items ?? []).filter(i => i.section === 'running')) {
      if (item.target.kind === 'conversation' && runningMatterConvIds.has(item.target.conversationId)) continue
      allRunning.push({
        id: `run-bot:${item.id}`,
        sourceKind: item.target.kind === 'engineering' ? 'delivery' : 'conversation',
        stateLabel: item.stateLabel || '运行中',
        title: safeText(item.title, isDsh),
        detail: safeText(item.description || item.context || '任务执行中', isDsh),
        botName: item.botName || null,
        projectId: item.projectId ?? null,
        projectName: item.projectName ?? null,
        updatedAt: item.updatedAt,
        route: botItemRoute(item),
      })
    }

    for (const node of delegations) {
      const task = node.task
      if (!DELEGATION_RUNNING_STATUSES.has(task.status)) continue
      if (task.lastCalleeJobId) seenBotJobIds.add(task.lastCalleeJobId)
      allRunning.push({
        id: `run-delegation:${task.id}`,
        sourceKind: 'delegation',
        stateLabel: delegationStateLabel(task),
        title: safeText(task.title, isDsh),
        detail: safeText(task.queuedReason || '跨 Bot 隔离任务执行中', isDsh),
        botName: botNameById.get(task.calleeAssistantId) ?? null,
        projectId: task.targetProjectId ?? null,
        projectName: task.targetProjectName ?? null,
        updatedAt: task.updatedAt,
        route: { path: '/bots', query: { overviewTab: 'delegations' } },
      })
    }

    const activeJobsProjectIds: Array<string | null> = []
    if (isLocalOrOwner) {
      const visibleJobs = (() => {
        try {
          return ctx.jobLedger.listVisibleJobs(ctx.capabilities.canDeliver(), (job) => {
            try {
              ctx.delivery.checkJobVisibility(job)
              return true
            } catch {
              return false
            }
          })
        } catch (cause) {
          warnHomeSummary('visible-jobs', cause)
          return []
        }
      })()
      for (const job of visibleJobs) {
        const jid = typeof job.id === 'string' ? job.id : ''
        const jStatus = typeof job.status === 'string' ? job.status : ''
        if (!jid || !ACTIVE_JOB_STATUSES.has(jStatus)) continue
        const pid = resolveJobProjectId(job, lookup)
        activeJobsProjectIds.push(pid)
        if (seenBotJobIds.has(jid)) continue
        if (job.bot && typeof job.bot === 'object') continue
        allRunning.push({
          id: `run-job:${jid}`,
          sourceKind: 'job',
          stateLabel: jStatus === 'queued' ? '排队中' : '作业运行中',
          title: typeof job.title === 'string' && job.title ? job.title : '后台作业',
          detail: typeof job.kind === 'string' && job.kind ? job.kind : '工作台执行记录',
          botName: null,
          projectId: pid,
          projectName: pid ? lookup.nameById.get(pid) ?? null : null,
          updatedAt: typeof job.updatedAt === 'string' ? job.updatedAt : generatedAt,
          route: { path: `/jobs/${encodeURIComponent(jid)}` },
        })
      }
    }

    allRunning.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    return {
      revision,
      expiresAt: nowMs + SUMMARY_CACHE_TTL_MS,
      lookup,
      urgentBlockers: allUrgent,
      aiAttention: allAiAttention,
      running: allRunning,
      activeJobsProjectIds,
    }
  }

  private mergeLiveState(
    ctx: ServerContext,
    base: CachedSqliteProjection,
    scopeProjectId: string | undefined,
    session: SessionView,
    fresh: boolean,
    options: HomeSummaryReadOptions,
  ): WorkbenchHomeSummaryResponse {
    const generatedAt = new Date().toISOString()
    const isDsh = session.kind === 'dsh'
    const isDshReadOnly = isDsh && session.readOnly
    const isLocalOrOwner = session.kind === 'owner' || session.kind === 'local'
    const delegationAccess = buildDelegationAccess(session)

    const cuaStatus = isLocalOrOwner
      ? (() => {
          try {
            return ctx.guiControl.getCachedStatusSummary({ redactPaths: false })
          } catch (cause) {
            warnHomeSummary('gui-control-status', cause)
            return null
          }
        })()
      : null

    // Merge real-time in-memory GUI handoff / approval leases (local/owner only)
    const liveUrgent: HomeUrgentBlocker[] = []
    if (isLocalOrOwner && cuaStatus) {
      for (const [idx, lease] of cuaStatus.activeLeases.entries()) {
        if (lease.waitingReason !== 'handoff' && !lease.waitingApproval) continue
        const isHandoff = lease.waitingReason === 'handoff'
        const convId = 'conversationId' in lease && typeof lease.conversationId === 'string' ? lease.conversationId : undefined
        const convTitle = 'conversationTitle' in lease && typeof lease.conversationTitle === 'string' ? lease.conversationTitle : ''
        const jobId = 'jobId' in lease && typeof lease.jobId === 'string' ? lease.jobId : undefined
        const route: HomeRouteTarget = convId
          ? { path: '/bots', query: { conversation: convId } }
          : { path: '/settings', query: { section: 'cua' } }
        liveUrgent.push({
          id: `gui-lease:${jobId ?? convId ?? `${lease.leaseKind}:${lease.acquiredAt}:${idx}`}`,
          kind: 'gui_handoff',
          severity: 'error',
          title: isHandoff
            ? `${lease.assistantName || '桌面助手'} 等待人工接管浏览器`
            : `${lease.assistantName || '桌面助手'} 等待桌面操作审批`,
          detail: convTitle || (isHandoff ? '人工接管有超时倒计时，超时后轮次将自动中止。' : '请前往审批桌面控制权限。'),
          projectId: null,
          projectName: null,
          scope: 'global',
          ...(lease.handoffExpiresAt ? { expiresAt: lease.handoffExpiresAt } : {}),
          updatedAt: lease.acquiredAt,
          actionLabel: isHandoff ? '立即接管' : '去审批',
          route,
        })
      }
    }

    const allUrgent = [...liveUrgent, ...base.urgentBlockers].sort((a, b) => {
      if (a.expiresAt && !b.expiresAt) return -1
      if (!a.expiresAt && b.expiresAt) return 1
      if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1
      return b.updatedAt.localeCompare(a.updatedAt)
    })

    const facilityAlerts = options.includeFacilityAlerts === false
      ? []
      : collectLiveFacilityAlerts(ctx, session, cuaStatus)

    const specReminders = options.includeSpecReminders === false || session.readOnly
      ? { total: 0, questionTotal: 0, items: [] }
      : collectSpecReminders(ctx, scopeProjectId, isDsh, base.lookup, fresh)

    const worktreeSummary = (() => {
      try {
        return ctx.botDelegation.summarizeWorktrees(delegationAccess, scopeProjectId)
      } catch (cause) {
        warnHomeSummary('worktree-summary', cause)
        return { occupied: 0, limit: scopeProjectId ? 2 : 4, candidateCount: 0, attentionCount: 0, items: [] }
      }
    })()

    let visibleUrgent = allUrgent
    let scopedUrgentHiddenCount = 0
    let visibleAiAttention = base.aiAttention
    let scopedHiddenGlobalCount = 0
    let scopedHiddenOtherCount = 0
    let visibleRunning = base.running
    let jobsTotal = base.activeJobsProjectIds.length

    if (scopeProjectId) {
      visibleUrgent = allUrgent.filter(item => item.projectId === scopeProjectId || item.kind === 'gui_handoff')
      scopedUrgentHiddenCount = allUrgent.length - visibleUrgent.length

      visibleAiAttention = base.aiAttention.filter(item => item.projectId === scopeProjectId)
      const hiddenAi = base.aiAttention.filter(item => item.projectId !== scopeProjectId)
      scopedHiddenGlobalCount = hiddenAi.filter(item => item.projectId === null).length
      scopedHiddenOtherCount = hiddenAi.length - scopedHiddenGlobalCount

      visibleRunning = base.running.filter(item => item.projectId === scopeProjectId)
      jobsTotal = base.activeJobsProjectIds.filter(pid => pid === scopeProjectId).length
    }

    const undismissedTotal = visibleAiAttention.filter(item => !item.reminderDismissed).length

    return {
      generatedAt,
      revision: base.revision,
      scopeProjectId: scopeProjectId ?? null,
      urgentBlockers: visibleUrgent.slice(0, URGENT_PREVIEW_LIMIT),
      urgentTotal: visibleUrgent.length,
      scopedUrgentHiddenCount,
      aiAttention: {
        total: visibleAiAttention.length,
        undismissedTotal,
        scopedHiddenGlobalCount,
        scopedHiddenOtherCount,
        items: visibleAiAttention.slice(0, PREVIEW_LIMIT),
      },
      specReminders,
      running: {
        total: visibleRunning.length,
        jobsTotal,
        worktrees: {
          occupied: worktreeSummary.occupied,
          limit: worktreeSummary.limit,
          candidateCount: worktreeSummary.candidateCount,
          attentionCount: worktreeSummary.attentionCount,
          items: worktreeSummary.items.map(wt => {
            const route: HomeRouteTarget = isDshReadOnly
              ? { path: '/bots', query: { overviewTab: 'delegations' } }
              : { path: '/bots', query: { overviewTab: 'delegations', worktrees: '1' } }
            return {
              ...wt,
              title: safeText(wt.title, isDsh),
              route,
            }
          }),
        },
        items: visibleRunning.slice(0, PREVIEW_LIMIT),
      },
      shellBadges: {
        workbenchHardBlockers: allUrgent.length,
        botsAttention: base.aiAttention.length,
      },
      facilityAlerts,
    }
  }
}
