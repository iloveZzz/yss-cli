import { hasCurrentFactSource } from '../infrastructure/bot-memory-facts.js'
import { isBotAvatar, type BotAvatarChoice } from '../../../protocol/bot-avatar.js'
import { historicalJob, recordedJob, terminalJobStatus } from '../../../kernel/storage/history.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import type {
  AcceptanceEntry,
  AcceptanceRequest,
  CoordinatorMandateRecord,
  L1DraftRecord,
  StoredMandate,
  StoredMandateCycle,
  StoredQueueItem,
} from '../../delivery-autonomy/index.js'
import type { StoredTriageBinding, StoredTriageItem, TeamOverviewContext } from '../../team-forge/index.js'
import type { BotOverviewReadPort } from '../application/bot-overview-read-model.js'
import type { StoredCognitiveReview } from '../infrastructure/bot-cognitive-review.js'
import type { StoredProjectFactDoc } from '../infrastructure/bot-memory-facts.js'
import type { StoredBotWatcher } from '../infrastructure/bot-watchers.js'
import {
  EVIDENCE_BASIS_KIND,
  parseDeliveryTasksStrict,
  projectEngineeringItems,
} from './bot-overview-engineering.js'
import {
  asObject,
  asString,
  hostLabel,
  type BotOverviewItem,
  type BotOverviewSnapshot,
  type BotOverviewTriageOnlyItem,
  type EngineeringTarget,
  type OverviewQuarantineWarning,
} from './bot-overview-types.js'

const ATTENTION_REVIEWED_KIND = 'botAttentionReviewed'
const OVERVIEW_DISPOSITION_KIND = 'botOverviewDisposition'
const MAX_RECENT_PER_CONVERSATION = 3
const MAX_TOTAL_RECENT = 40
const MAX_ARCHIVED_RECENT = 80
const MAX_QUARANTINE_WARNINGS = 64

function reminderId(...parts: unknown[]): string {
  return sha256(JSON.stringify(parts))
}

/**
 * True CQRS SQL read-only projection for BotOverview (FR-08 / AC-07).
 * - ZERO write-service dependencies: depends solely on read-only `WorkbenchStore` SQLite queries.
 * - Non-core extension rows tolerate malformed JSON via `quarantine-and-warn` (never crashing overview).
 * - Core execution ledgers (`botDeliveryMandate`, `botCoordinatorMandate`, `unifiedQueueItem`,
 *   `activeProcessLease`, `botDelivery`) enforce Fail-Closed (`RECOVERY_REQUIRED` 409) on corrupt rows.
 */
export class BotOverviewQuery implements BotOverviewReadPort<BotOverviewSnapshot, TeamOverviewContext> {
  private readonly warnings: OverviewQuarantineWarning[] = []

  constructor(private readonly store: WorkbenchStore) {}

  recentQuarantineWarnings(): readonly OverviewQuarantineWarning[] {
    return this.warnings
  }

  private recordQuarantine(kind: string, id: string, reason: string): void {
    this.warnings.push({ kind, id, reason, observedAt: new Date().toISOString() })
    if (this.warnings.length > MAX_QUARANTINE_WARNINGS) this.warnings.shift()
  }

  private readRawList(
    kind: string, policy: 'quarantine-and-warn' | 'fail-closed',
    rawRows = this.store.extensionRowsRaw(kind),
  ): Array<{ id: string, data: ModelRow }> {
    const out: Array<{ id: string, data: ModelRow }> = []
    for (const row of rawRows) {
      let parsed: unknown
      try {
        parsed = JSON.parse(row.rawPayload)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (policy === 'fail-closed') {
          throw new WorkbenchError('RECOVERY_REQUIRED', `核心台账 ${kind}/${row.id} JSON 损坏：${msg}`, 409)
        }
        this.recordQuarantine(kind, row.id, `invalid JSON: ${msg}`)
        continue
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (policy === 'fail-closed') {
          throw new WorkbenchError('RECOVERY_REQUIRED', `核心台账 ${kind}/${row.id} 结构非法（非对象）。`, 409)
        }
        this.recordQuarantine(kind, row.id, 'payload is not a JSON object')
        continue
      }
      const data = parsed as ModelRow
      if (policy === 'fail-closed') {
        const idOk = typeof data.id === 'string' && data.id.length > 0
        const statusOk = kind === 'activeProcessLease'
          ? (typeof data.pid === 'number' || typeof data.kind === 'string')
          : kind === 'botDelivery'
            ? ((typeof data.status === 'string' && data.status.length > 0) || Array.isArray(data.revisions))
            : (typeof data.status === 'string' && data.status.length > 0)
        if (!idOk || !statusOk) {
          throw new WorkbenchError('RECOVERY_REQUIRED', `核心台账 ${kind}/${row.id} 缺少必需字段，禁止静默跳过。`, 409)
        }
      }
      out.push({ id: row.id, data })
    }
    return out
  }

  private readRawOne(kind: string, id: string): ModelRow | null {
    const raw = this.store.extensionByIdRaw(kind, id)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.recordQuarantine(kind, id, 'payload is not a JSON object')
        return null
      }
      return parsed as ModelRow
    } catch (err) {
      this.recordQuarantine(kind, id, `invalid JSON: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  snapshot(entry: AcceptanceEntry = 'workbench', teamContext?: TeamOverviewContext): BotOverviewSnapshot {
    const generatedAt = new Date().toISOString()
    const revision = this.store.revision()

    // 1. Catalog, active projects, conversations (read-only SQL)
    const catalogRow = this.readRawOne('botCatalog', 'main')
    const catalogAssistants = Array.isArray(catalogRow?.assistants) ? catalogRow.assistants.map(asObject) : []
    const catalogChannels = Array.isArray(catalogRow?.channels) ? catalogRow.channels.map(asObject) : []
    const projects = this.store.rows('projects').filter(row => row.active === true)

    const assistants = new Map<string, { id: string, name: string, title: string, profile: string, avatar?: BotAvatarChoice }>()
    for (const row of catalogAssistants) {
      const id = String(row.id ?? '')
      if (!id) continue
      const settings = asObject(row.settings)
      assistants.set(id, {
        id,
        name: asString(settings.name) || id,
        title: asString(settings.title),
        profile: asString(settings.profile) || 'custom',
        ...(isBotAvatar(settings.avatar) ? { avatar: settings.avatar } : {}),
      })
    }
    const channels = new Map(catalogChannels.map(row => [String(row.id), asString(asObject(row.settings).name)]))
    const projectNames = new Map(projects.map(row => [String(row.id), asString(row.name) || String(row.id)]))

    // The channel owns its rounds even if the assistant who handled them has since retired.
    const ownerIds = [...catalogAssistants, ...catalogChannels]
      .filter(row => row.archived !== true).map(row => asString(row.id)).filter(Boolean)
    const conversations = this.store.overviewRowsRaw('botConversation', ownerIds)
    const conversationMap = new Map<string, ModelRow>()
    for (const { id, data } of this.readRawList('botConversation', 'quarantine-and-warn', conversations)) {
      if (data.id === id) conversationMap.set(id, data)
    }

    const items: BotOverviewItem[] = []
    const triageOnly: BotOverviewTriageOnlyItem[] = []

    // 2. Jobs (Bot conversation rounds)
    const jobs = new Map<string, ModelRow>()
    const jobRows = this.store.overviewRowsRaw('job', conversationMap.keys())
    for (const { id, data } of this.readRawList('job', 'quarantine-and-warn', jobRows)) {
      const rec = recordedJob(data)
      jobs.set(asString(rec.id) || id, rec)
    }
    const attentionReviewedIds = new Set(
      this.readRawList(ATTENTION_REVIEWED_KIND, 'quarantine-and-warn').map(r => r.id),
    )

    for (const [jobId, job] of jobs) {
      if (!historicalJob(job)) continue
      const bot = asObject(job.bot)
      const conversationId = asString(bot.conversationId)
      const conversation = conversationMap.get(conversationId)
      if (!conversation) continue
      const ownerId = String(conversation.ownerId)
      const channel = channels.get(ownerId)
      const botId = asString(bot.assistantId) || (channel ? null : ownerId)
      const botOwner = botId ? assistants.get(botId) : undefined
      const projectId = asString(asObject(bot.checkout).projectId) || null
      if (projectId && !projectNames.has(projectId)) continue
      const updatedAt = asString(job.updatedAt) || asString(job.createdAt) || generatedAt
      const status = asString(job.status)
      const requestId = asString(job.requestId) || null
      const title = asString(bot.prompt).slice(0, 160) || asString(conversation.title) || '未命名任务'
      const error = asString(asObject(job.error).message) || asString(job.error)
      const common = {
        id: `conv:${conversationId}:job:${jobId}`,
        kind: channel ? 'channel' as const : 'conversation' as const,
        title, context: null, botId,
        botName: asString(bot.assistantName) || botOwner?.name || '接手助手',
        botProfile: asString(bot.assistantProfile) || botOwner?.profile || null,
        ownerId, ownerName: channel || asString(conversation.title) || null,
        projectId, projectName: projectId ? projectNames.get(projectId)! : null,
        host: hostLabel(job.agentHost ?? asObject(bot.runtime).host),
        updatedAt, triage: null,
      }
      const target = { kind: 'conversation' as const, conversationId, roundId: jobId, jobId, requestId }
      if (status === 'waitingInput') {
        const waiting = this.store.latestJobEvent(jobId, 'inputRequested')
        const questionId = asString(waiting?.payload.requestId)
        const structuredCardType = asString(waiting?.payload.structuredCardType) || null
        const request = asObject(waiting?.payload.request)
        const writeApproval = request.protocolMethod === 'bot/requestWrite'
        const guiApproval = request.protocolMethod === 'bot/requestGuiApproval'
        const guiHandoff = guiApproval && asObject(request.params).kind === 'human_browser_handoff'
        const questions = asObject(request.params).questions
        const prompt = Array.isArray(questions) ? asString(asObject(questions[0]).question) : ''
        const structuredInlineAllowed = !structuredCardType || structuredCardType === 'choice' || structuredCardType === 'confirm'
        const canInlineAnswer = !writeApproval && !guiApproval && !channel && bot.edit !== true && bot.homeWorkspace !== true && Boolean(questionId) && structuredInlineAllowed
        const waitDesc = guiHandoff
          ? '本轮正在等待本机操作者在受控浏览器中完成登录/认证接管，请返回原会话操作。'
          : guiApproval
            ? '本轮触发受控桌面/浏览器单次审批（切前台或跨边界上传），请返回原会话在本机核对后答复。'
            : writeApproval
              ? '请返回原会话核对并答复写入范围。'
              : bot.edit === true
                ? '本轮已授权编辑，请返回原会话核对范围后答复。'
                : !structuredInlineAllowed
                  ? '本轮包含多字段表单或可编辑草稿收集卡，请前往原会话填写。'
                  : '原轮次正在等待你的答复。'
        items.push({
          ...common, title: prompt.slice(0, 160) || title,
          section: 'attention', stateCode: 'answer',
          reminderIds: [reminderId(jobId, status, questionId, waiting?.createdAt)],
          stateLabel: guiHandoff ? '待你答复 · 人工浏览器接管' : guiApproval ? '待你答复 · 桌面控制确认' : writeApproval ? '待你答复 · 写入确认' : '待你答复',
          tone: 'attention', description: waitDesc, sortTime: waiting?.createdAt ?? updatedAt,
          actionLabel: guiHandoff ? '前往原会话接管' : guiApproval ? '前往原会话审批' : writeApproval ? '查看写入确认' : canInlineAnswer && entry !== 'dsh' ? '原地答复 / 查看原问题' : (structuredInlineAllowed ? '查看原问题' : '前往原会话填写'),
          target: { ...target, state: 'answer', ...(questionId ? { questionId } : {}) },
          inlineProposal: canInlineAnswer
            ? {
                kind: 'solo_readonly_question', targetId: jobId, revision: 1, questionId,
                prompt: prompt || title, ...(structuredCardType ? { questionCardType: structuredCardType } : {}),
              }
            : null,
        })
      } else if (status === 'stopping') {
        items.push({
          ...common, section: 'attention', stateCode: 'stop', stateLabel: '停止待核对', tone: 'attention',
          reminderIds: [`local:stop:${conversationId}:${jobId}`],
          description: '已提交停止请求，等待确认原轮停止结果。', sortTime: updatedAt, actionLabel: '查看停止记录',
          target: { ...target, state: 'stop' },
        })
      } else if (['interrupted', 'recoveryRequired'].includes(status) && !attentionReviewedIds.has(jobId)) {
        const finishedAt = this.store.latestJobEvent(jobId, 'finished')?.createdAt
        items.push({
          reminderIds: [reminderId(jobId, status, finishedAt || job.updatedAt || job.createdAt)],
          ...common, section: 'attention', stateCode: 'interrupted', tone: 'attention',
          stateLabel: status === 'recoveryRequired' ? '结果待核对' : '中断待核对',
          description: error || '请核对原轮已有写入与结论。',
          sortTime: finishedAt ?? updatedAt,
          actionLabel: '查看中断结果', target: { ...target, state: 'interrupted' },
        })
      } else if (status === 'queued' || status === 'preparing' || status === 'running') {
        const stateLabel = status === 'queued' ? '排队中' : status === 'preparing' ? '准备中' : '运行中'
        items.push({
          ...common, section: 'running', stateCode: status, stateLabel, tone: 'running',
          description: '', sortTime: updatedAt, actionLabel: '查看原轮次',
          target: { ...target, state: status, ...(bot.matterId ? { matterRound: true } : {}) },
        })
      } else if (terminalJobStatus(status)) {
        const completed = status === 'completed' || status === 'succeeded'
        const stateLabel = completed ? '已结束' : status === 'failed' ? '执行失败'
          : ['canceled', 'cancelled', 'stopped'].includes(status) ? '已停止' : '已中断'
        const finishedAt = this.store.latestJobEvent(jobId, 'finished')?.createdAt || updatedAt
        items.push({
          ...common, section: 'recent', stateCode: status, stateLabel, tone: completed ? 'success' : 'neutral',
          description: asString(job.summary) || error, updatedAt: finishedAt, sortTime: finishedAt,
          actionLabel: '查看原回报', target: { ...target, state: status },
        })
      }
    }

    // 3. Core execution ledgers (Fail-Closed!) & engineering deliveries
    const rawDeliveries = this.readRawList('botDelivery', 'fail-closed').map(r => r.data)
    const trashed = new Set(rawDeliveries.filter(task => task.trash).map(task => task.id))
    const queues = this.readRawList('unifiedQueueItem', 'fail-closed')
      .map(r => r.data as unknown as StoredQueueItem)
      .filter(item => !trashed.has(item.ref.deliveryId))
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    const activeLeases = this.readRawList('activeProcessLease', 'fail-closed').map(r => r.data)
    const deliveryTasks = parseDeliveryTasksStrict(rawDeliveries).filter(task => !trashed.has(task.id))
    const mandatesRaw = this.readRawList('botDeliveryMandate', 'fail-closed')
      .map(r => r.data as unknown as StoredMandate)
      .sort((a, b) => (a.revisionNo ?? 0) - (b.revisionNo ?? 0) || String(a.issuedAt || '').localeCompare(String(b.issuedAt || '')))
    const mandatesByDelivery = new Map<string, StoredMandate[]>()
    for (const m of mandatesRaw) {
      const list = mandatesByDelivery.get(m.deliveryId) ?? []
      list.push(m)
      mandatesByDelivery.set(m.deliveryId, list)
    }
    const cyclesByMandateId = new Map<string, StoredMandateCycle>(
      this.readRawList('botDeliveryCycle', 'quarantine-and-warn')
        .map(r => [r.id, r.data as unknown as StoredMandateCycle]),
    )
    const acceptanceRequestsByDelivery = new Map<string, AcceptanceRequest[]>()
    for (const { data } of this.readRawList('botDeliveryAcceptanceRequest', 'quarantine-and-warn')) {
      const req = data as unknown as AcceptanceRequest
      if (!req.deliveryId) continue
      const list = acceptanceRequestsByDelivery.get(req.deliveryId) ?? []
      list.push(req)
      acceptanceRequestsByDelivery.set(req.deliveryId, list)
    }
    const triageBindingsByDelivery = new Map<string, StoredTriageBinding>(
      this.readRawList('mrTriageBinding', 'quarantine-and-warn')
        .map(r => [asString(r.data.deliveryId) || r.id, r.data as unknown as StoredTriageBinding]),
    )
    const triageItemsByDelivery = new Map<string, StoredTriageItem[]>()
    for (const { data } of this.readRawList('mrTriageItem', 'quarantine-and-warn')) {
      const item = data as unknown as StoredTriageItem
      if (!item.deliveryId) continue
      const list = triageItemsByDelivery.get(item.deliveryId) ?? []
      list.push(item)
      triageItemsByDelivery.set(item.deliveryId, list)
    }
    for (const list of triageItemsByDelivery.values()) {
      list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    }
    const evidenceBasisById = new Map<string, ModelRow>(
      this.readRawList(EVIDENCE_BASIS_KIND, 'quarantine-and-warn').map(r => [r.id, r.data]),
    )

    projectEngineeringItems(
      {
        store: this.store, entry, generatedAt, teamContext, assistants, projectNames, jobs,
        deliveryTasks, acceptanceRequestsByDelivery, mandatesByDelivery, cyclesByMandateId,
        queues, activeLeases, triageBindingsByDelivery, triageItemsByDelivery, evidenceBasisById,
      },
      items,
      triageOnly,
    )

    const attention = items.filter(row => row.section === 'attention').sort((a, b) => a.sortTime.localeCompare(b.sortTime))
    const running = items.filter(row => row.section === 'running').sort((a, b) => b.sortTime.localeCompare(a.sortTime))
    const recentPool: BotOverviewItem[] = items.filter(row => row.section === 'recent')

    // 4. Coordinator Mandates (Fail-Closed core ledger!)
    const attentionCoordinatorProjects = new Set<string>()
    const attentionCoordinatorDeliveries = new Set<string>()
    const coordinators = this.readRawList('botCoordinatorMandate', 'fail-closed')
      .map(r => r.data as unknown as CoordinatorMandateRecord)
      .filter(c => c.status !== 'superseded' && c.status !== 'completed' && c.status !== 'revoked')
    for (const coord of coordinators) {
      const attentionChildren = (coord.children ?? []).filter(c =>
        ['blockedByDependency', 'upstreamChanged', 'paused', 'failedOrSuspended', 'revoking_paused'].includes(c.status),
      )
      const needsAttention = attentionChildren.length > 0
      if (needsAttention) {
        for (const ch of coord.children ?? []) {
          attentionCoordinatorProjects.add(ch.projectId)
          if (ch.deliveryId) attentionCoordinatorDeliveries.add(ch.deliveryId)
        }
      }
      const primaryProject = coord.children?.[0]?.projectId ?? null
      const row: BotOverviewItem = {
        id: `coordinator:${coord.id}`,
        section: needsAttention ? 'attention' : 'running',
        kind: 'engineering',
        stateCode: needsAttention ? 'coordinator_attention' : 'coordinator_running',
        stateLabel: needsAttention ? `跨仓 Mandate 待处置（${attentionChildren.length} 仓）` : `跨仓 Mandate 推进中（v${coord.version}）`,
        tone: needsAttention ? 'attention' : 'running',
        title: `跨仓协同 Mandate v${coord.version}（${coord.children?.length ?? 0} 仓）`,
        description: needsAttention
          ? `需处置子仓：${attentionChildren.map(c => `${projectNames.get(c.projectId) ?? c.projectId}(${c.status})`).join('、')}`
          : `全局已用轮次 ${coord.usedTotalRounds}/${coord.globalBudget?.maxTotalRounds ?? 0}`,
        context: coord.specId, botId: null, botName: '跨仓协同', botProfile: null, ownerId: null, ownerName: null,
        projectId: primaryProject, projectName: primaryProject ? (projectNames.get(primaryProject) ?? primaryProject) : null,
        host: 'Coordinator', updatedAt: coord.updatedAt, sortTime: coord.updatedAt,
        actionLabel: needsAttention ? '处置跨仓异常' : '查看拓扑进度',
        target: {
          kind: 'engineering', deliveryId: coord.children?.[0]?.deliveryId ?? coord.id,
          specId: coord.specId, frozenId: null, mandateId: coord.id, queueItemId: null, requestId: null, view: 'task',
        },
        triage: null, inlineProposal: null,
      }
      if (needsAttention) attention.push(row)
      else running.push(row)
    }

    // 5. Active L1-Drafts + project verifiers (stored per-project container `{ projectId, items: StoredVerifierSpec[] }`)
    const verifiersByProject = new Map<string, Array<{ id: string, name: string, command: string }>>()
    for (const { id: rowProjectId, data } of this.readRawList('projectVerifiers', 'quarantine-and-warn')) {
      const pid = asString(data.projectId) || rowProjectId
      if (!pid || !Array.isArray(data.items)) continue
      const list = verifiersByProject.get(pid) ?? []
      for (const rawItem of data.items) {
        const item = asObject(rawItem)
        if (item.enabled === false) continue
        const vid = asString(item.id)
        if (!vid) continue
        const cmd = Array.isArray(item.command) ? item.command.map(String).join(' ') : ''
        list.push({ id: vid, name: asString(item.name), command: cmd })
      }
      verifiersByProject.set(pid, list)
    }

    const activeL1DraftIds = new Set<string>()
    const existingTeamReturnKeys = new Set(
      attention
        .filter(item => item.stateCode === 'team_returned' && item.target.kind === 'engineering' && item.target.teamRoundId && item.target.teamStepId)
        .map(item => `${(item.target as EngineeringTarget).teamRoundId}:${(item.target as EngineeringTarget).teamStepId}`),
    )
    const l1Drafts = this.readRawList('botL1Draft', 'quarantine-and-warn')
      .map(r => r.data as unknown as L1DraftRecord)
      .filter(d => d.status === 'pendingReview')
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    for (const draft of l1Drafts) {
      activeL1DraftIds.add(draft.id)
      if (draft.deliveryId && (trashed.has(draft.deliveryId) || attentionCoordinatorDeliveries.has(draft.deliveryId))) continue
      if (attentionCoordinatorProjects.has(draft.projectId)) continue
      if (draft.sourceKind === 'team_return' && draft.teamContext?.roundId && draft.teamContext?.stepId) {
        if (existingTeamReturnKeys.has(`${draft.teamContext.roundId}:${draft.teamContext.stepId}`)) continue
      }
      attention.push({
        id: `l1-draft:${draft.id}`, section: 'attention', kind: 'engineering', stateCode: 'l1_draft_pending',
        stateLabel: draft.sourceKind === 'mr_triage' ? 'MR 失败待核对草稿'
          : draft.sourceKind === 'team_return' ? '团队退回待核对草稿' : '团队换版待核对草稿',
        tone: 'attention', title: draft.title, description: draft.goalSummary, context: draft.sourceId,
        botId: null, botName: 'L1-Draft 自动起草', botProfile: null, ownerId: null, ownerName: null,
        projectId: draft.projectId, projectName: projectNames.get(draft.projectId) ?? draft.projectId,
        host: '只读起草', updatedAt: draft.updatedAt, sortTime: draft.updatedAt,
        actionLabel: entry === 'dsh' ? '查看草稿' : '原地微调并签发',
        target: {
          kind: 'engineering', deliveryId: draft.deliveryId ?? draft.id, specId: draft.specId,
          frozenId: null, mandateId: null, queueItemId: null, requestId: null,
          view: draft.sourceKind === 'mr_triage' ? 'triage' : 'team',
          ...(draft.teamContext?.roundId ? { teamRoundId: draft.teamContext.roundId } : {}),
          ...(draft.teamContext?.stepId ? { teamStepId: draft.teamContext.stepId } : {}),
        },
        triage: null,
        inlineProposal: {
          kind: 'l1_draft', targetId: draft.id, revision: draft.revision,
          projectId: draft.projectId, deliveryId: draft.deliveryId, draftAction: draft.draftAction,
          adoptedSpecClauses: draft.adoptedSpecClauses, untrustedExternalExcerpts: draft.untrustedExternalExcerpts,
          suggestedAllowedPaths: draft.suggestedAllowedPaths, recommendedBudget: draft.recommendedBudget,
          teamContext: draft.teamContext
            ? {
                bindingId: draft.teamContext.bindingId ?? null, roundId: draft.teamContext.roundId ?? null,
                stepId: draft.teamContext.stepId ?? null, online: Boolean(draft.teamContext.bindingId),
              }
            : null,
          availableVerifiers: verifiersByProject.get(draft.projectId) ?? [],
        },
      })
    }

    // 6. Active Watchers / Heartbeats
    const pausedReminderIds: string[] = []
    const restartPausedList: BotOverviewSnapshot['restartPausedWatchers']['items'] = []
    const watchers = this.readRawList('botWatcher', 'quarantine-and-warn')
      .map(r => r.data as unknown as StoredBotWatcher)
      .filter(w => !['expired', 'closed'].includes(w.status))
    for (const w of watchers) {
      if (w.deliveryId && trashed.has(w.deliveryId)) continue
      if (w.kind === 'conversation_heartbeat' && !conversationMap.has(w.conversationId ?? '')) continue
      if (w.status === 'paused' && w.pauseReason === 'restart_paused') {
        const remId = reminderId('restart_paused', w.id, w.revision, w.updatedAt)
        pausedReminderIds.push(remId)
        const dismissed = this.store.hasExtension('botReminderDismissal', remId)
        restartPausedList.push({
          id: w.id, kind: w.kind, title: w.title,
          projectId: w.projectId, conversationId: w.conversationId, expiresAt: w.expiresAt,
          updatedAt: w.updatedAt,
          ...(dismissed ? {} : { reminderId: remId }),
        })
        continue
      }
      if (w.status === 'paused') continue
      if (w.status === 'alerted') {
        if (w.linkedL1DraftId && activeL1DraftIds.has(w.linkedL1DraftId)) continue
        if (w.deliveryId && attentionCoordinatorDeliveries.has(w.deliveryId)) continue
        if (w.projectId && w.kind !== 'conversation_heartbeat' && attentionCoordinatorProjects.has(w.projectId)) continue
        attention.push({
          id: `watcher:${w.id}`, section: 'attention',
          kind: w.kind === 'conversation_heartbeat' ? 'conversation' : 'engineering',
          stateCode: 'watcher_alerted',
          // Ordinary checks advance updatedAt and revision even without a new alert.
          reminderIds: [reminderId('alerted', w.id, w.lastAlertRevision ?? w.lastChangeSummary)],
          stateLabel: w.kind === 'conversation_heartbeat' ? '会话跟进提醒' : '主动盯盘命中变化',
          tone: 'attention', title: w.title,
          description: w.lastChangeSummary || '盯盘对象已检测到新变化（仅只读摘要，未写盘）。',
          context: `${w.checksUsed}/${w.maxChecks} 次检查`, botId: w.assistantId,
          botName: w.kind === 'conversation_heartbeat' ? '会话跟进' : '主动盯盘',
          botProfile: null, ownerId: null, ownerName: null,
          projectId: w.projectId, projectName: w.projectId ? (projectNames.get(w.projectId) ?? w.projectId) : null,
          host: '只读盯盘', updatedAt: w.updatedAt, sortTime: w.updatedAt, actionLabel: '查看并标记已阅',
          target: w.kind === 'conversation_heartbeat'
            ? { kind: 'conversation', conversationId: w.conversationId ?? '', roundId: null, jobId: null, requestId: null, state: 'heartbeat' }
            : { kind: 'engineering', deliveryId: w.deliveryId ?? w.id, specId: w.specId ?? '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' },
          triage: null, inlineProposal: null,
        })
      } else if (w.status === 'active') {
        running.push({
          id: `watcher:${w.id}`, section: 'running',
          kind: w.kind === 'conversation_heartbeat' ? 'conversation' : 'engineering',
          stateCode: 'watcher_active',
          stateLabel: w.kind === 'conversation_heartbeat' ? '会话跟进中' : '外部盯盘中',
          tone: 'running', title: w.title,
          description: `已检查 ${w.checksUsed}/${w.maxChecks} 次 · 截止 ${w.expiresAt}`,
          context: null, botId: w.assistantId,
          botName: w.kind === 'conversation_heartbeat' ? '会话跟进' : '主动盯盘',
          botProfile: null, ownerId: null, ownerName: null,
          projectId: w.projectId, projectName: w.projectId ? (projectNames.get(w.projectId) ?? w.projectId) : null,
          host: '只读盯盘', updatedAt: w.updatedAt, sortTime: w.updatedAt, actionLabel: '管理盯盘',
          target: w.kind === 'conversation_heartbeat'
            ? { kind: 'conversation', conversationId: w.conversationId ?? '', roundId: null, jobId: null, requestId: null, state: 'heartbeat' }
            : { kind: 'engineering', deliveryId: w.deliveryId ?? w.id, specId: w.specId ?? '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'triage' },
          triage: null, inlineProposal: null,
        })
      }
    }
    if (restartPausedList.length > 0) {
      attention.unshift({
        id: 'watchers:restart_paused_summary', section: 'attention', kind: 'engineering',
        reminderIds: pausedReminderIds.sort(),
        stateCode: 'watchers_restart_paused', stateLabel: `重启待恢复盯盘（${restartPausedList.length} 项）`,
        tone: 'attention',
        title: `工作台冷重启已暂停 ${restartPausedList.length} 条未过期盯盘/会话跟进`,
        description: '为遵守零静默后台重启红线，请展开按工程/单聊逐项一键恢复或关闭。',
        context: null, botId: null, botName: '主动盯盘', botProfile: null, ownerId: null, ownerName: null,
        projectId: restartPausedList[0]?.projectId ?? null,
        projectName: restartPausedList[0]?.projectId ? (projectNames.get(restartPausedList[0].projectId) ?? restartPausedList[0].projectId) : null,
        host: '只读盯盘', updatedAt: generatedAt, sortTime: generatedAt, actionLabel: '逐项恢复或关闭',
        target: { kind: 'engineering', deliveryId: '', specId: '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'queue' },
        triage: null, inlineProposal: null,
      })
    }

    // 7. Cognitive Reviews
    const reviews = this.readRawList('botCognitiveReview', 'quarantine-and-warn')
      .map(r => r.data as unknown as StoredCognitiveReview)
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 20)
    for (const rev of reviews) {
      const isRunning = rev.status === 'blindReview' || rev.status === 'debateR1' || rev.status === 'debateR2'
      const row: BotOverviewItem = {
        id: `cognitive:${rev.id}`, section: isRunning ? 'running' : 'recent', kind: 'engineering',
        stateCode: `cognitive_${rev.status}`,
        stateLabel: isRunning ? (rev.mode === 'committee' ? '双模型辩论中' : '顾问二审中')
          : rev.status === 'converged' ? '协同复核已收敛'
            : rev.status === 'splitVerdict' ? '存在未收敛分歧待裁决' : '协同复核部分中断',
        tone: isRunning ? 'running' : rev.status === 'converged' ? 'success' : 'neutral',
        title: `${rev.mode === 'committee' ? 'Committee 辩论' : 'Advisor 二审'} · ${rev.targetKind} (${rev.targetId.slice(0, 12)})`,
        description: rev.degradedHomogeneous
          ? `单模型降级盲审 · ${rev.consensus?.length ?? 0} 项共识 / ${rev.disagreements?.length ?? 0} 项分歧`
          : rev.failureReason || `${rev.rounds?.length ?? 0} 轮只读复核 · ${rev.consensus?.length ?? 0} 项共识 / ${rev.disagreements?.length ?? 0} 项分歧`,
        context: rev.targetVersion, botId: null,
        botName: rev.mode === 'committee' ? 'Committee 协同' : 'Advisor 二审',
        botProfile: null, ownerId: null, ownerName: null,
        projectId: rev.projectId, projectName: rev.projectId ? (projectNames.get(rev.projectId) ?? rev.projectId) : null,
        host: rev.degradedHomogeneous ? '单模型降级' : '异构只读',
        updatedAt: rev.updatedAt, sortTime: rev.updatedAt, actionLabel: '查看复核结论',
        target: { kind: 'engineering', deliveryId: rev.targetId, specId: rev.targetKind === 'spec' ? rev.targetId : '', frozenId: null, mandateId: null, queueItemId: null, requestId: null, view: 'task' },
        triage: null, inlineProposal: null,
        disagreementBadge: rev.status === 'splitVerdict' ? '存在未收敛分歧待裁决' : null,
      }
      if (isRunning) running.push(row)
      else recentPool.push(row)
    }

    // 8. Dispositions (archive/dismiss), recent bounding, retained queued-notes badges
    const archivedMap = new Map<string, string>()
    const dismissedSet = new Set<string>()
    for (const { id, data: disp } of this.readRawList(OVERVIEW_DISPOSITION_KIND, 'quarantine-and-warn')) {
      const dispId = asString(disp.id) || id
      const dispState = asString(disp.state)
      if (!dispId) continue
      if (dispState === 'dismissed') dismissedSet.add(dispId)
      else if (dispState === 'archived') archivedMap.set(dispId, asString(disp.updatedAt) || generatedAt)
    }

    const sortedRecentPool = recentPool
      .filter(row => !dismissedSet.has(row.id))
      .sort((a, b) => b.sortTime.localeCompare(a.sortTime))
    const recentByConversation = new Map<string, number>()
    const recent: BotOverviewItem[] = []
    const archivedRecent: BotOverviewItem[] = []
    for (const row of sortedRecentPool) {
      const archivedAt = archivedMap.get(row.id)
      if (archivedAt) {
        archivedRecent.push({ ...row, archivedAt })
        continue
      }
      if (row.target.kind === 'conversation') {
        const seen = recentByConversation.get(row.target.conversationId) ?? 0
        if (seen >= MAX_RECENT_PER_CONVERSATION) continue
        recentByConversation.set(row.target.conversationId, seen + 1)
      }
      if (recent.length < MAX_TOTAL_RECENT) recent.push(row)
    }
    archivedRecent.sort((a, b) =>
      (b.archivedAt ?? b.sortTime).localeCompare(a.archivedAt ?? a.sortTime) || b.sortTime.localeCompare(a.sortTime),
    )
    const boundedArchivedRecent = archivedRecent.slice(0, MAX_ARCHIVED_RECENT)

    const retainedCounts = new Map<string, number>()
    for (const { data: note } of this.readRawList('botQueuedNote', 'quarantine-and-warn')) {
      if (note.status !== 'unconsumed_retained') continue
      const targetKind = asString(note.targetKind)
      const targetId = asString(note.targetId)
      if (!targetKind || !targetId) continue
      const key = `${targetKind}:${targetId}`
      retainedCounts.set(key, (retainedCounts.get(key) ?? 0) + 1)
    }
    for (const row of [...attention, ...running, ...recent, ...boundedArchivedRecent]) {
      const key = row.target.kind === 'conversation'
        ? `conversation:${row.target.conversationId}`
        : (row.target.mandateId ? `mandate:${row.target.mandateId}` : '')
      const count = key ? (retainedCounts.get(key) ?? 0) : 0
      if (count > 0) row.unconsumedQueuedCount = count
    }

    // 9. Pending memory & project fact candidates
    const pendingMemories: BotOverviewSnapshot['pendingProposals']['memories'] = []
    for (const assistant of catalogAssistants) {
      if (assistant.archived === true) continue
      const aid = String(assistant.id ?? '')
      if (!aid) continue
      const rawOpts = this.readRawOne('botAssistantOptions', aid)
      const rev = typeof rawOpts?.revision === 'number' ? rawOpts.revision : 0
      const memories = Array.isArray(rawOpts?.memories) ? (rawOpts.memories as Array<Record<string, unknown>>) : []
      const assistantName = asString(asObject(assistant.settings).name) || aid
      for (const mem of memories) {
        if (mem.state !== 'candidate' || mem.archived === true) continue
        pendingMemories.push({
          assistantId: aid, assistantName, memoryId: asString(mem.id),
          text: asString(mem.text), topic: asString(mem.topic) || '默认',
          scope: mem.scope, projectId: mem.projectId, category: mem.category, reviewStatus: mem.reviewStatus,
          intent: mem.intent, supersedes: mem.supersedes, legacy: mem.legacy, sourceRefs: mem.sourceRefs,
          memoryRevision: Number(mem.revision ?? 1), revision: rev, updatedAt: asString(mem.updatedAt) || generatedAt,
        })
      }
    }
    const pendingProjectFacts: BotOverviewSnapshot['pendingProposals']['projectFacts'] = []
    for (const { data } of this.readRawList('botProjectFact', 'quarantine-and-warn')) {
      const doc = data as unknown as StoredProjectFactDoc
      if (!doc.projectId || !Array.isArray(doc.facts)) continue
      for (const fact of doc.facts) {
        if (fact.state !== 'candidate' || fact.archived || !hasCurrentFactSource(this.store, fact,
          (kind, id) => this.readRawOne(kind === 'delivery' ? 'botDelivery' : 'botDeliveryMandate', id))) continue
        pendingProjectFacts.push({
          projectId: doc.projectId, projectName: projectNames.get(doc.projectId) ?? doc.projectId,
          factId: fact.id, text: fact.text, topic: fact.topic,
          experience:!!fact.experience,replacementReason:fact.replacementReason,
          revision: typeof doc.revision === 'number' ? doc.revision : 0,
          updatedAt: fact.updatedAt,
        })
      }
    }

    // Only the bell consumes these IDs. Keep every actionable row and the original counts.
    for (const row of attention) {
      const ids = row.reminderIds ?? [reminderId(row.id, row.stateCode, row.target, row.sortTime)]
      row.reminderIds = ids.filter(id => !this.store.hasExtension('botReminderDismissal', id))
    }
    const dismissedLocalReminderIds = this.store.extensionRowsRaw('botReminderDismissal', '$.status', 'local')
      .map(row => row.id).filter(id => conversationMap.has(id.split(':')[2]))

    return {
      dismissedLocalReminderIds,
      generatedAt, revision, attentionCount: attention.length,
      items: [...attention, ...running, ...recent],
      archivedRecent: boundedArchivedRecent,
      triageOnly,
      restartPausedWatchers: { count: restartPausedList.length, items: restartPausedList },
      pendingProposals: { memories: pendingMemories, projectFacts: pendingProjectFacts },
      bots: [...assistants.values()],
      projects: [...projectNames].map(([id, name]) => ({ id, name })),
    }
  }
}
