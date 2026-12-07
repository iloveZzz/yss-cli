import { isEvidenceBasisAvailable } from './bot-delivery-evidence.js'
import { DELIVERY_TASK_KIND, type DeliveryScope, type StoredDeliveryTask } from './bot-delivery.js'
import type { BotMandateService, StoredMandate, StoredMandateCycle } from './bot-mandate.js'
import { historicalJob, recordedJob } from './history.js'
import type { LocalBots } from './local-bots.js'
import type { MrTriageService } from './mr-triage.js'
import type { ModelRow, WorkbenchStore } from './store.js'
import type { StoredQueueItem, UnifiedQueueService } from './unified-queue.js'

export type OverviewSection = 'attention' | 'running' | 'recent'
export type OverviewKind = 'conversation' | 'channel' | 'engineering'
export type OverviewTone = 'attention' | 'running' | 'success' | 'neutral'

export interface BotOverviewTriageSummary {
  mergeRequest: string
  itemCount: number
  latestTitle: string
  checkedAt: string
}

export interface BotOverviewTriageOnlyItem {
  deliveryId: string
  specId: string
  title: string
  botId: string | null
  botName: string
  projectId: string | null
  projectName: string | null
  triage: BotOverviewTriageSummary
}

export type BotOverviewTarget =
  | {
    kind: 'conversation'
    conversationId: string
    roundId: string | null
    jobId: string | null
    requestId: string | null
    state: string
  }
  | {
    kind: 'engineering'
    deliveryId: string
    specId: string
    frozenId: string | null
    mandateId: string | null
    queueItemId: string | null
    requestId: string | null
    view: 'task' | 'queue' | 'spec' | 'triage'
  }

export interface BotOverviewItem {
  id: string
  section: OverviewSection
  kind: OverviewKind
  stateCode: string
  stateLabel: string
  tone: OverviewTone
  title: string
  description: string
  context: string | null
  botId: string | null
  botName: string
  botProfile: string | null
  ownerId: string | null
  ownerName: string | null
  projectId: string | null
  projectName: string | null
  host: string
  updatedAt: string
  sortTime: string
  actionLabel: string
  target: BotOverviewTarget
  triage: BotOverviewTriageSummary | null
}

export interface BotOverviewSnapshot {
  generatedAt: string
  revision: number
  attentionCount: number
  items: BotOverviewItem[]
  triageOnly: BotOverviewTriageOnlyItem[]
  bots: Array<{ id: string, name: string, title: string, profile: string }>
  projects: Array<{ id: string, name: string }>
}

const ATTENTION_REVIEWED_KIND = 'botAttentionReviewed'
const MAX_RECENT_PER_CONVERSATION = 3
const MAX_TOTAL_RECENT = 40

function asObject(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function hostLabel(raw: unknown): string {
  const value = asString(raw).trim().toLowerCase()
  if (value === 'pi') return 'Pi'
  if (value === 'dsh') return 'DeepSeek Harness'
  if (value === 'grok') return 'Grok Build'
  return value ? String(raw) : '宿主待核对'
}

function currentScope(task: StoredDeliveryTask): DeliveryScope | undefined {
  return task.scopes[task.scopes.length - 1]
}

function parseDeliveryTask(raw: ModelRow): StoredDeliveryTask | null {
  if (typeof raw.id !== 'string' || !Array.isArray(raw.scopes) || !raw.scopes.length) return null
  return raw as StoredDeliveryTask
}

function suspendReasonText(mandate: StoredMandate, cycle: StoredMandateCycle | null): string {
  if (cycle?.pendingQuestion && !cycle.pendingQuestion.answeredAt) {
    return cycle.pendingQuestion.prompt
  }
  if (cycle?.suspendedMessage) return cycle.suspendedMessage
  if (mandate.terminatedReason) return mandate.terminatedReason
  return 'Mandate 已挂起，等待操作者确认处理。'
}

export class BotOverviewService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly bots: LocalBots,
    private readonly mandates: BotMandateService,
    private readonly queue: UnifiedQueueService,
    private readonly triage: MrTriageService,
  ) {}

  snapshot(): BotOverviewSnapshot {
    const generatedAt = new Date().toISOString()
    const revision = this.store.revision()
    const catalogData = this.bots.catalog()
    const assistants = catalogData.catalog.assistants
    const channels = catalogData.catalog.channels
    const conversations = catalogData.conversations
    const projects = catalogData.projects

    const assistantMap = new Map<string, { id: string, name: string, title: string, profile: string }>()
    for (const row of assistants) {
      const id = asString(row.id)
      const settings = asObject(row.settings)
      if (!id) continue
      assistantMap.set(id, {
        id,
        name: asString(settings.name) || id,
        title: asString(settings.title),
        profile: asString(settings.profile) || 'custom',
      })
    }

    const channelMap = new Map<string, { id: string, name: string }>()
    for (const row of channels) {
      const id = asString(row.id)
      const settings = asObject(row.settings)
      if (!id) continue
      channelMap.set(id, { id, name: asString(settings.name) || id })
    }

    const projectMap = new Map<string, { id: string, name: string }>()
    for (const project of projects) {
      const id = asString(project.id)
      if (!id) continue
      projectMap.set(id, { id, name: asString(project.name) || id })
    }

    const conversationMap = new Map(conversations.map(row => [String(row.id), row]))

    const items: BotOverviewItem[] = []
    const triageOnly: BotOverviewTriageOnlyItem[] = []

    // 1. 普通 Bot 会话与频道轮次
    const allJobs = this.store.extensionRows('job')
      .filter(historicalJob)
      .map(recordedJob)
      .sort((a, b) => asString(b.updatedAt || b.createdAt).localeCompare(asString(a.updatedAt || a.createdAt)))

    const recentCountByConversation = new Map<string, number>()

    for (const job of allJobs) {
      const bot = asObject(job.bot)
      const conversationId = asString(bot.conversationId)
      const jobId = asString(job.id)
      if (!conversationId || !jobId) continue

      const conv = conversationMap.get(conversationId)
      const ownerId = asString(conv?.ownerId) || null
      const channel = ownerId ? channelMap.get(ownerId) : undefined
      const kind: OverviewKind = channel ? 'channel' : 'conversation'

      const assistantId = asString(bot.assistantId) || (!channel ? ownerId : null)
      const assistant = assistantId ? assistantMap.get(assistantId) : undefined
      const botName = assistant?.name || asString(bot.assistantName) || '接手助手'
      const botProfile = assistant?.profile || asString(bot.assistantProfile) || null

      const checkout = asObject(bot.checkout)
      const projectId = asString(checkout.projectId) || null
      const projectName = projectId ? (projectMap.get(projectId)?.name || asString(checkout.name) || projectId) : null

      const runtime = asObject(bot.runtime)
      const host = hostLabel(runtime.host)
      const prompt = asString(bot.prompt).slice(0, 160) || asString(conv?.title) || '未命名任务'
      const updatedAt = asString(job.updatedAt) || asString(job.createdAt) || generatedAt
      const createdAt = asString(job.createdAt) || updatedAt
      const requestId = asString(job.requestId) || null
      const status = asString(job.status)

      if (status === 'waitingInput') {
        items.push({
          id: `conv:${conversationId}:job:${jobId}`,
          section: 'attention',
          kind,
          stateCode: 'answer',
          stateLabel: '待你答复',
          tone: 'attention',
          title: prompt,
          description: asString(conv?.title) || '原轮次正在等待你的答复。',
          context: null,
          botId: assistantId,
          botName,
          botProfile,
          ownerId,
          ownerName: channel?.name ?? null,
          projectId,
          projectName,
          host,
          updatedAt,
          sortTime: updatedAt,
          actionLabel: '查看原问题',
          target: { kind: 'conversation', conversationId, roundId: jobId, jobId, requestId, state: 'answer' },
          triage: null,
        })
        continue
      }

      if (status === 'stopping') {
        items.push({
          id: `conv:${conversationId}:job:${jobId}`,
          section: 'attention',
          kind,
          stateCode: 'stop',
          stateLabel: '停止待核对',
          tone: 'attention',
          title: prompt,
          description: '已提交停止请求，等待确认原轮停止结果。',
          context: null,
          botId: assistantId,
          botName,
          botProfile,
          ownerId,
          ownerName: channel?.name ?? null,
          projectId,
          projectName,
          host,
          updatedAt,
          sortTime: updatedAt,
          actionLabel: '查看停止记录',
          target: { kind: 'conversation', conversationId, roundId: jobId, jobId, requestId, state: 'stop' },
          triage: null,
        })
        continue
      }

      if ((status === 'interrupted' || status === 'recoveryRequired') && !this.store.hasExtension(ATTENTION_REVIEWED_KIND, jobId)) {
        items.push({
          id: `conv:${conversationId}:job:${jobId}`,
          section: 'attention',
          kind,
          stateCode: 'interrupted',
          stateLabel: status === 'recoveryRequired' ? '结果待核对' : '中断待核对',
          tone: 'attention',
          title: prompt,
          description: asString(job.error) || '原轮次已中断，请核对已有写入与结论。',
          context: null,
          botId: assistantId,
          botName,
          botProfile,
          ownerId,
          ownerName: channel?.name ?? null,
          projectId,
          projectName,
          host,
          updatedAt,
          sortTime: updatedAt,
          actionLabel: '查看中断结果',
          target: { kind: 'conversation', conversationId, roundId: jobId, jobId, requestId, state: 'interrupted' },
          triage: null,
        })
        continue
      }

      if (status === 'preparing' || status === 'running') {
        items.push({
          id: `conv:${conversationId}:job:${jobId}`,
          section: 'running',
          kind,
          stateCode: status,
          stateLabel: status === 'preparing' ? '准备中' : '运行中',
          tone: 'running',
          title: prompt,
          description: asString(conv?.title) || '原轮次正在执行中。',
          context: null,
          botId: assistantId,
          botName,
          botProfile,
          ownerId,
          ownerName: channel?.name ?? null,
          projectId,
          projectName,
          host,
          updatedAt,
          sortTime: createdAt,
          actionLabel: '查看原轮次',
          target: { kind: 'conversation', conversationId, roundId: jobId, jobId, requestId, state: status },
          triage: null,
        })
        continue
      }

      // 终态：纳入近期结果（每个会话最多取最近 MAX_RECENT_PER_CONVERSATION 条）
      const seen = recentCountByConversation.get(conversationId) ?? 0
      if (seen >= MAX_RECENT_PER_CONVERSATION) continue
      recentCountByConversation.set(conversationId, seen + 1)

      const stateLabel = status === 'completed'
        ? '已结束'
        : status === 'failed'
          ? '执行失败'
          : status === 'canceled'
            ? '已停止'
            : '已中断'
      items.push({
        id: `conv:${conversationId}:job:${jobId}`,
        section: 'recent',
        kind,
        stateCode: status,
        stateLabel,
        tone: status === 'completed' ? 'success' : 'neutral',
        title: prompt,
        description: asString(job.summary) || asString(job.error) || asString(conv?.title) || stateLabel,
        context: null,
        botId: assistantId,
        botName,
        botProfile,
        ownerId,
        ownerName: channel?.name ?? null,
        projectId,
        projectName,
        host,
        updatedAt,
        sortTime: updatedAt,
        actionLabel: '查看原回报',
        target: { kind: 'conversation', conversationId, roundId: jobId, jobId, requestId, state: status },
        triage: null,
      })
    }

    // 2. 工程交付任务 + Mandate + UnifiedQueue + MR Triage 统一归并（FR-33～FR-35）
    const queueItems = this.queue.allItems()
    const queueByDelivery = new Map<string, StoredQueueItem[]>()
    const claimedQueueIds = new Set<string>()
    for (const q of queueItems) {
      if (q.ref?.deliveryId) {
        const list = queueByDelivery.get(q.ref.deliveryId) ?? []
        list.push(q)
        queueByDelivery.set(q.ref.deliveryId, list)
      }
    }

    const deliveryTasks = this.store.extensionRows(DELIVERY_TASK_KIND)
      .map(parseDeliveryTask)
      .filter((t): t is StoredDeliveryTask => t !== null)

    for (const task of deliveryTasks) {
      const scope = currentScope(task)
      if (!scope) continue
      const specId = task.source.specId
      const title = scope.draft.goal || task.source.title || task.id
      const botId = scope.implement.assistantId || null
      const assistant = botId ? assistantMap.get(botId) : undefined
      const botName = assistant?.name || scope.implement.assistantName || '工程 Bot'
      const botProfile = assistant?.profile || 'backend'
      const projectId = scope.implement.projectId || null
      const projectName = projectId ? (projectMap.get(projectId)?.name || projectId) : null

      const taskMandates = this.mandates.listForDelivery(task.id)
      const latestMandate = taskMandates[0] ?? null
      let latestCycle: StoredMandateCycle | null = null
      let linkedQueue: StoredQueueItem | null = null
      if (latestMandate) {
        try {
          const detail = this.mandates.getMandate(latestMandate.id)
          latestCycle = detail.cycle
          linkedQueue = detail.queueItem
        } catch {
          // 忽略只读读取缺失
        }
      }

      const taskQueueItems = queueByDelivery.get(task.id) ?? []
      for (const q of taskQueueItems) claimedQueueIds.add(q.id)
      if (linkedQueue) claimedQueueIds.add(linkedQueue.id)
      const activeQueueItem = linkedQueue
        ?? taskQueueItems.find(q => ['revoking', 'revoking_paused', 'paused', 'suspended', 'running', 'queued'].includes(q.status))
        ?? null

      const host = latestMandate?.implement.runtimeHost
        ? hostLabel(latestMandate.implement.runtimeHost)
        : task.attempts.length
          ? hostLabel(task.attempts[task.attempts.length - 1]?.runtimeIdentity)
          : '宿主待核对'

      // 读取 L0 分诊摘要（严格遵守权限：仅 active 状态展示，解绑或 auth_revoked 收起）
      let triageSummary: BotOverviewTriageSummary | null = null
      try {
        const triageData = this.triage.getForDelivery(task.id)
        if (triageData.binding && triageData.binding.status === 'active') {
          const activeTriageItems = triageData.items.filter(item => item.lifecycle === 'active')
          if (activeTriageItems.length > 0) {
            const top = activeTriageItems[0]!
            triageSummary = {
              mergeRequest: `${triageData.binding.slug} #${triageData.binding.mrNumber}`,
              itemCount: activeTriageItems.length,
              latestTitle: top.summary || top.untrustedPayload.title || 'MR 分诊建议',
              checkedAt: triageData.binding.lastSuccessAt || triageData.binding.updatedAt,
            }
          }
        }
      } catch {
        // 无分诊记录或不可访问时静默收起
      }

      const latestFreeze = task.freezes[task.freezes.length - 1] ?? null
      const latestAttempt = task.attempts[task.attempts.length - 1] ?? null
      const beforeItemCount = items.length

      // 历史冻结候选的生效回执（不同于当前冻结候选的，保留历史回看）
      for (const receipt of task.receipts) {
        if (latestFreeze && receipt.frozen.id === latestFreeze.id) continue
        items.push({
          id: `delivery:${task.id}:receipt:${receipt.requestId}`,
          section: 'recent',
          kind: 'engineering',
          stateCode: receipt.passed ? 'passed' : 'returned',
          stateLabel: receipt.passed ? '验收通过' : '验收退回',
          tone: receipt.passed ? 'success' : 'neutral',
          title,
          description: receipt.reason || (receipt.passed ? '已记录人工验收通过回执。' : '已记录人工验收退回回执。'),
          context: `历史记录 · 修订 R${receipt.frozen.revision} · 冻结 ${receipt.frozen.digest.slice(0, 12)}`,
          botId,
          botName,
          botProfile,
          ownerId: null,
          ownerName: task.source.title || null,
          projectId,
          projectName,
          host,
          updatedAt: receipt.createdAt,
          sortTime: receipt.createdAt,
          actionLabel: '查看原回执',
          target: {
            kind: 'engineering',
            deliveryId: task.id,
            specId,
            frozenId: receipt.frozen.id,
            mandateId: latestMandate?.id ?? null,
            queueItemId: null,
            requestId: receipt.requestId,
            view: 'spec',
          },
          triage: null,
        })
      }

      // 主状态判定（按 FR-34 / FR-35 优先级：先逐轮操作待核对 / 撤权与暂停 / Mandate 挂起，再候选依据与验收）
      const pushEngineering = (row: Omit<BotOverviewItem, 'kind' | 'title' | 'botId' | 'botName' | 'botProfile' | 'ownerId' | 'ownerName' | 'projectId' | 'projectName' | 'host' | 'triage'>) => {
        items.push({
          ...row,
          kind: 'engineering',
          title,
          botId,
          botName,
          botProfile,
          ownerId: null,
          ownerName: task.source.title || null,
          projectId,
          projectName,
          host,
          triage: triageSummary,
        })
      }

      if (task.status === 'admissionPending' || task.status === 'stopPending' || task.status === 'canceling') {
        const isCancel = task.status === 'canceling'
        const isStop = task.status === 'stopPending'
        const unresolvedAttempts = task.attempts.filter(a => !a.withdrawn && !a.settledLocallyAt)
        pushEngineering({
          id: `delivery:${task.id}:op:${task.status}`,
          section: 'attention',
          stateCode: isCancel ? 'op_cancel' : isStop ? 'op_stop' : 'op_dispatch',
          stateLabel: isCancel ? '取消待核对' : isStop ? '停止待核对' : '受理待核对',
          tone: 'attention',
          description: isCancel
            ? `父任务取消待核对，仍有 ${Math.max(1, unresolvedAttempts.length)} 个子请求等待封闭确认。`
            : isStop
              ? '已请求停止当前工程执行轮，等待原轮回报停止结果。'
              : '逐轮工程派发受理结果待核对，确认前保留原写入占用。',
          context: latestAttempt ? `原请求 ${latestAttempt.requestId} · 修订 R${scope.revision}` : `修订 R${scope.revision}`,
          updatedAt: task.updatedAt,
          sortTime: task.updatedAt,
          actionLabel: '核对原请求',
          target: {
            kind: 'engineering',
            deliveryId: task.id,
            specId,
            frozenId: latestFreeze?.id ?? null,
            mandateId: latestMandate?.id ?? null,
            queueItemId: activeQueueItem?.id ?? null,
            requestId: latestAttempt?.requestId ?? null,
            view: 'task',
          },
        })
      } else if (
        activeQueueItem && ['revoking', 'revoking_paused', 'paused'].includes(activeQueueItem.status)
        || (latestMandate && ['revoking', 'revoking_paused', 'paused'].includes(latestMandate.status))
      ) {
        const qStatus = activeQueueItem?.status ?? latestMandate?.status ?? 'paused'
        const isRevoke = qStatus === 'revoking' || qStatus === 'revoking_paused' || activeQueueItem?.pauseCategory === 'revoking_interrupted'
        pushEngineering({
          id: `delivery:${task.id}:recovery`,
          section: 'attention',
          stateCode: isRevoke ? 'recovery_revoke' : 'recovery_paused',
          stateLabel: isRevoke ? '撤权待核对' : '重启后暂停',
          tone: 'attention',
          description: activeQueueItem?.pauseReason || (isRevoke ? '旧进程封闭尚待核对，原写入占用继续保留。' : '后台重启后任务已暂停，需核对封闭与检出条件后显式恢复。'),
          context: `修订 R${scope.revision}${latestMandate ? ` · Mandate R${latestMandate.revisionNo}` : ''}`,
          updatedAt: activeQueueItem?.updatedAt || latestMandate?.updatedAt || task.updatedAt,
          sortTime: activeQueueItem?.updatedAt || latestMandate?.updatedAt || task.updatedAt,
          actionLabel: '查看原队列',
          target: {
            kind: 'engineering',
            deliveryId: task.id,
            specId,
            frozenId: latestFreeze?.id ?? null,
            mandateId: latestMandate?.id ?? null,
            queueItemId: activeQueueItem?.id ?? null,
            requestId: activeQueueItem?.requestId ?? null,
            view: 'queue',
          },
        })
      } else if (latestMandate && (latestMandate.status === 'suspended' || latestMandate.status === 'manual_handoff')) {
        pushEngineering({
          id: `delivery:${task.id}:mandate:${latestMandate.id}`,
          section: 'attention',
          stateCode: 'mandate_suspended',
          stateLabel: latestMandate.status === 'manual_handoff' ? '待人工接管' : '待你答复',
          tone: 'attention',
          description: suspendReasonText(latestMandate, latestCycle),
          context: `Mandate R${latestMandate.revisionNo} · Spec ${task.source.version}`,
          updatedAt: latestMandate.updatedAt,
          sortTime: latestMandate.updatedAt,
          actionLabel: '查看原任务',
          target: {
            kind: 'engineering',
            deliveryId: task.id,
            specId,
            frozenId: latestMandate.frozenId ?? latestFreeze?.id ?? null,
            mandateId: latestMandate.id,
            queueItemId: activeQueueItem?.id ?? null,
            requestId: null,
            view: 'task',
          },
        })
      } else if (latestFreeze && task.status !== 'canceled') {
        const latestReceipt = [...task.receipts].reverse().find(r => r.frozen.id === latestFreeze.id)
        if (latestReceipt) {
          pushEngineering({
            id: `delivery:${task.id}:candidate:${latestFreeze.id}`,
            section: 'recent',
            stateCode: latestReceipt.passed ? 'passed' : 'returned',
            stateLabel: latestReceipt.passed ? '验收通过' : '验收退回',
            tone: latestReceipt.passed ? 'success' : 'neutral',
            description: latestReceipt.reason || (latestReceipt.passed ? '已通过人工验收。' : '人工验收已退回。'),
            context: `修订 R${latestFreeze.revision} · 冻结 ${latestFreeze.digest.slice(0, 12)} · Spec ${task.source.version}`,
            updatedAt: latestReceipt.createdAt,
            sortTime: latestReceipt.createdAt,
            actionLabel: '查看原回执',
            target: {
              kind: 'engineering',
              deliveryId: task.id,
              specId,
              frozenId: latestFreeze.id,
              mandateId: latestMandate?.id ?? null,
              queueItemId: null,
              requestId: latestReceipt.requestId,
              view: 'spec',
            },
          })
        } else {
          // FR-35 逐项核对必验项凭证与独立只读核对
          const missingReasons: string[] = []
          const requiredItemIds = latestMandate?.mandatoryItemIds?.length
            ? latestMandate.mandatoryItemIds
            : scope.items.map(item => item.id)

          for (const itemId of requiredItemIds) {
            const currentEv = [...task.evidences].reverse()
              .find(e => e.frozenId === latestFreeze.id && e.input.itemId === itemId)
            if (!currentEv) {
              const hasOldPassed = task.evidences.some(e => e.frozenId !== latestFreeze.id && e.input.itemId === itemId && e.input.outcome === 'passed')
              missingReasons.push(`${itemId}（${hasOldPassed ? '仅有旧版凭证' : '尚未执行'}）`)
              continue
            }
            if (currentEv.input.outcome !== 'passed') {
              const label = currentEv.input.outcome === 'failed' ? '验证失败'
                : currentEv.input.outcome === 'notRun' ? '尚未执行' : '待核实'
              missingReasons.push(`${itemId}（${label}）`)
              continue
            }
            const basisOk = isEvidenceBasisAvailable(this.store, currentEv.id, {
              id: latestFreeze.id,
              revision: latestFreeze.revision,
              digest: latestFreeze.digest,
            })
            if (!basisOk) {
              missingReasons.push(`${itemId}（凭证原件缺失）`)
            }
          }

          const reviewRequired = Boolean(scope.review) || Boolean(latestMandate?.autoReview?.enabled)
          const latestReview = [...task.reviews].reverse().find(r => r.frozenId === latestFreeze.id)
          const reviewInFlight = latestMandate?.status === 'auto_review'
            || latestMandate?.autoReviewStatus === 'running'
            || task.attempts.some(a => a.input.role === 'review' && a.frozenId === latestFreeze.id && !a.settledLocallyAt && !a.withdrawn)
          const reviewClear = Boolean(latestReview?.clear)

          if (reviewRequired && !reviewClear) {
            if (!reviewInFlight) {
              const detail = latestMandate?.autoReviewStatus === 'failed' ? '独立只读核对失败'
                : latestMandate?.autoReviewStatus === 'timeout' ? '独立只读核对超时'
                  : latestMandate?.autoReviewStatus === 'stopped' ? '独立只读核对已停止'
                    : latestMandate?.autoReviewStatus === 'skipped_drift' ? '独立只读核对因漂移中止'
                      : latestReview ? '独立只读核对存在未处理阻塞' : '缺少独立只读核对回报'
              missingReasons.push(detail)
            }
          }

          const candidateCtx = `修订 R${latestFreeze.revision} · 冻结 ${latestFreeze.digest.slice(0, 12)} · Spec ${task.source.version}`
          if (missingReasons.length === 0 && !reviewInFlight) {
            pushEngineering({
              id: `delivery:${task.id}:candidate:${latestFreeze.id}`,
              section: 'attention',
              stateCode: 'ready_accept',
              stateLabel: '待人工验收',
              tone: 'attention',
              description: '当前冻结候选的必验凭证与独立只读核对已齐备，等待你在原 Spec 提交验收决定。',
              context: candidateCtx,
              updatedAt: task.updatedAt,
              sortTime: latestFreeze.createdAt || task.updatedAt,
              actionLabel: '回原 Spec 验收',
              target: {
                kind: 'engineering',
                deliveryId: task.id,
                specId,
                frozenId: latestFreeze.id,
                mandateId: latestMandate?.id ?? null,
                queueItemId: activeQueueItem?.id ?? null,
                requestId: null,
                view: 'spec',
              },
            })
          } else if (missingReasons.length === 0 && reviewInFlight) {
            pushEngineering({
              id: `delivery:${task.id}:candidate:${latestFreeze.id}`,
              section: 'running',
              stateCode: 'evidence_waiting',
              stateLabel: '等待在途核对',
              tone: 'running',
              description: '独立只读核对已受理，正在等待回报。',
              context: candidateCtx,
              updatedAt: task.updatedAt,
              sortTime: latestFreeze.createdAt || task.updatedAt,
              actionLabel: '查看核对进度',
              target: {
                kind: 'engineering',
                deliveryId: task.id,
                specId,
                frozenId: latestFreeze.id,
                mandateId: latestMandate?.id ?? null,
                queueItemId: activeQueueItem?.id ?? null,
                requestId: null,
                view: 'task',
              },
            })
          } else {
            pushEngineering({
              id: `delivery:${task.id}:candidate:${latestFreeze.id}`,
              section: 'attention',
              stateCode: 'evidence_missing',
              stateLabel: '待补验收依据',
              tone: 'attention',
              description: `尚缺有效依据：${missingReasons.slice(0, 3).join('、')}${missingReasons.length > 3 ? ` 等 ${missingReasons.length} 项` : ''}。`,
              context: reviewInFlight ? `${candidateCtx} · 同时等待独立只读核对` : candidateCtx,
              updatedAt: task.updatedAt,
              sortTime: latestFreeze.createdAt || task.updatedAt,
              actionLabel: '查看缺项',
              target: {
                kind: 'engineering',
                deliveryId: task.id,
                specId,
                frozenId: latestFreeze.id,
                mandateId: latestMandate?.id ?? null,
                queueItemId: activeQueueItem?.id ?? null,
                requestId: null,
                view: 'task',
              },
            })
          }
        }
      } else if (
        task.status === 'running'
        || (latestMandate && ['queued', 'running', 'frozen', 'auto_review'].includes(latestMandate.status))
        || (activeQueueItem && ['queued', 'running'].includes(activeQueueItem.status))
      ) {
        const subStatus = latestMandate?.status === 'queued' || activeQueueItem?.status === 'queued'
          ? '排队中'
          : latestMandate?.status === 'auto_review'
            ? '独立只读核对中'
            : latestMandate?.status === 'frozen'
              ? '候选冻结中'
              : '执行中'
        pushEngineering({
          id: `delivery:${task.id}:running`,
          section: 'running',
          stateCode: 'running',
          stateLabel: subStatus,
          tone: 'running',
          description: latestMandate ? `Mandate R${latestMandate.revisionNo} · ${subStatus}` : '工程任务正在执行中。',
          context: `修订 R${scope.revision} · Spec ${task.source.version}`,
          updatedAt: latestMandate?.updatedAt || activeQueueItem?.updatedAt || task.updatedAt,
          sortTime: latestMandate?.issuedAt || task.updatedAt,
          actionLabel: '查看执行进度',
          target: {
            kind: 'engineering',
            deliveryId: task.id,
            specId,
            frozenId: latestFreeze?.id ?? null,
            mandateId: latestMandate?.id ?? null,
            queueItemId: activeQueueItem?.id ?? null,
            requestId: null,
            view: 'task',
          },
        })
      }

      // 如果该工程任务未产出主行但有绑定的有效 L0 分诊摘要，放入 triageOnly
      const addedRowForTask = items.slice(beforeItemCount).some(row => row.target.kind === 'engineering' && row.target.deliveryId === task.id && row.triage !== null)
      if (!addedRowForTask && triageSummary) {
        triageOnly.push({
          deliveryId: task.id,
          specId,
          title,
          botId,
          botName,
          projectId,
          projectName,
          triage: triageSummary,
        })
      }
    }

    // 3. 未归属到任何工程交付任务的独立队列项（如 specWrite）
    for (const q of queueItems) {
      if (claimedQueueIds.has(q.id)) continue
      if (['completed', 'terminated'].includes(q.status)) continue
      const projectName = projectMap.get(q.projectId)?.name || q.projectId
      const isAttention = ['revoking', 'revoking_paused', 'paused', 'suspended', 'manual_handoff'].includes(q.status)
      items.push({
        id: `queue:${q.id}`,
        section: isAttention ? 'attention' : 'running',
        kind: 'engineering',
        stateCode: isAttention ? (q.status.startsWith('revoking') ? 'recovery_revoke' : 'recovery_paused') : q.status,
        stateLabel: q.status === 'queued' ? '排队中'
          : q.status === 'running' ? '执行中'
            : q.status.startsWith('revoking') ? '撤权待核对'
              : q.status === 'paused' ? '重启后暂停' : '待处理',
        tone: isAttention ? 'attention' : 'running',
        title: q.title || `队列任务 #${q.seq}`,
        description: q.pauseReason || `工程队列 #${q.seq}（${q.kind}）`,
        context: q.writesProject ? '写入占位' : '只读任务',
        botId: null,
        botName: '工作台队列',
        botProfile: null,
        ownerId: null,
        ownerName: null,
        projectId: q.projectId,
        projectName,
        host: '工作台',
        updatedAt: q.updatedAt,
        sortTime: q.updatedAt,
        actionLabel: '查看原队列',
        target: {
          kind: 'engineering',
          deliveryId: q.ref.deliveryId || '',
          specId: q.ref.specId || '',
          frozenId: null,
          mandateId: q.ref.mandateId || null,
          queueItemId: q.id,
          requestId: q.requestId,
          view: 'queue',
        },
        triage: null,
      })
    }

    // 4. 按 FR-33 排序：待办按进入等待时间，近期结果按终态/回执时间从近到远
    const attentionItems = items
      .filter(i => i.section === 'attention')
      .sort((a, b) => a.sortTime.localeCompare(b.sortTime))
    const runningItems = items
      .filter(i => i.section === 'running')
      .sort((a, b) => b.sortTime.localeCompare(a.sortTime))
    const recentItems = items
      .filter(i => i.section === 'recent')
      .sort((a, b) => b.sortTime.localeCompare(a.sortTime))
      .slice(0, MAX_TOTAL_RECENT)

    return {
      generatedAt,
      revision,
      attentionCount: attentionItems.length,
      items: [...attentionItems, ...runningItems, ...recentItems],
      triageOnly,
      bots: [...assistantMap.values()],
      projects: [...projectMap.values()],
    }
  }
}
