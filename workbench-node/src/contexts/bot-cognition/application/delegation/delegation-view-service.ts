import {
  DELEGATION_REPLY_PAGE_DEFAULT_CHARS,
  DELEGATION_REPLY_PAGE_MAX_CHARS,
  type BoardCollaboration,
  type DelegationFilterBucket,
  type DelegationTaskRecord,
  type DelegationTreeNodeView,
} from '../../../../protocol/contracts/bot-delegation.js'
import { publicJobReply } from '../../../../kernel/storage/local-activities.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'
import {
  computeDelegationFilterBucket,
  isDelegationNonTerminal,
  isDelegationRetryable,
} from '../../domain/delegation-state-machine.js'
import type {
  DelegationLedger,
  DelegationOverviewQuery,
  DelegationSharedState,
  DelegationViewAccess,
  RestartInterruptNotice,
} from './delegation-types.js'
import { atAttempt } from './delegation-types.js'
import type { ManagedWorktree } from './worktree-records.js'

const WORKTREE_STATUS_RANK: Record<'attention' | 'candidate' | 'running', number> = {
  attention: 0,
  candidate: 1,
  running: 2,
}

function hideLocalPaths(text: string): string {
  return text.replace(/(?:\/(?:Users|home|private|tmp|var|Volumes|opt|mnt|root|srv|Applications)\/|[A-Za-z]:[\\/])[^\s"'，；。]*/gu, '[本机路径]')
}

export class DelegationViewService {
  constructor(
    private readonly state: DelegationSharedState,
    private readonly ledger: DelegationLedger,
  ) {}

  private sanitizeTaskForView(
    task: DelegationTaskRecord,
    access: DelegationViewAccess,
  ): { visible: boolean; masked?: boolean; task: DelegationTaskRecord } {
    const restricted = access.kind === 'dsh' || access.kind === 'mobile' || access.delegatedBy || access.readOnly
    if (restricted) {
      task = JSON.parse(JSON.stringify(task, (key, value) => {
        if (['worktreeReviewRevision','managedIdentity','dependencyVersions','checkoutIdentity','requestDigest','worktreeKey','worktreeDependencies','worktreeChecks','worktreeNote','linkedFrom'].includes(key)) return undefined
        return typeof value === 'string' ? hideLocalPaths(value) : value
      })) as DelegationTaskRecord
    }
    if (!access.delegatedBy && task.targetProjectId && access.allowedProjectIds && !access.allowedProjectIds.has(task.targetProjectId)) {
      return { visible: false, task }
    }
    // B-6: delegatedBy NEVER sees personal solo-chat delegations (zero metadata returned!)
    if (access.delegatedBy) {
      if (!task.parentChannelId || !access.allowedProjectIds?.size || !task.targetProjectId ||
          (task.matterId && !access.allowedProjectIds.has(task.targetProjectId))) {
        return { visible: false, task }
      }
      if (task.targetProjectId && access.allowedProjectIds && !access.allowedProjectIds.has(task.targetProjectId)) {
        return {
          visible: true,
          masked: true,
          task: {
            ...task,
            title: '[无权查看此受托工程范围外的子任务]',
            targetProjectId: null, targetProjectName: null, lastCalleeJobId: null,
            waitingReason: null, queuedReason: null, timeline: [], idempotencyKey: null,
            taskBrief: '',
            expectedOutputHint: null,
            resultSummary: null,
            structuredResult: null,
            changeFilePaths: [],
            failureDetail: null,
            calleeConversationId: null,
            evidenceRef: null,
            attempts: [],
          },
        }
      }
      return {
        visible: true,
        task: {
          ...task,
          taskBrief: '',
          resultSummary: task.resultSummary ? `${task.resultSummary.slice(0, 200)}${task.resultSummary.length > 200 ? '…' : ''}` : null,
          structuredResult: null,
          expectedOutputHint: null, changeFilePaths: [], failureDetail: null, timeline: [],
          waitingReason: null, queuedReason: null, lastCalleeJobId: null, idempotencyKey: null,
          calleeConversationId: null,
          evidenceRef: null,
          attempts: [],
        },
      }
    }

    // DSH readOnly: summary only, strip raw brief/details/conversation jump
    if (access.readOnly || access.kind === 'mobile') {
      return {
        visible: true,
        task: {
          ...task,
          taskBrief: '（只读视图隐藏原始委派简报）',
          resultSummary: task.resultSummary ? `${task.resultSummary.slice(0, 300)}${task.resultSummary.length > 300 ? '…' : ''}` : null,
          structuredResult: null,
          calleeConversationId: null,
          evidenceRef: null,
          expectedOutputHint: null, changeFilePaths: [], failureDetail: null, timeline: [],
          waitingReason: null, queuedReason: null, lastCalleeJobId: null, idempotencyKey: null,
          attempts: [],
        },
      }
    }

    return { visible: true, task }
  }

  private decorateTreeNode(
    task: DelegationTaskRecord,
    access: DelegationViewAccess,
    masked?: boolean,
  ): Omit<DelegationTreeNodeView, 'children'> {
    const calleeArchived = this.ledger.isAssistantArchived(task.calleeAssistantId)
    const isStalled = this.state.ports?.isStalled() === true
    const canOperate = !access.readOnly && !access.delegatedBy && !masked && access.kind !== 'mobile'
    const isLocalOwner = (access.kind === 'owner' || access.kind === 'local') && !access.delegatedBy
    let batch = task.batchId && !masked ? this.ledger.getBatch(task.batchId) : null
    const visited = new Set<string>()
    while (batch?.forwardedToBatchId && !visited.has(batch.id)) {
      visited.add(batch.id)
      const next = this.ledger.getBatch(batch.forwardedToBatchId)
      if (!next || next.memberAttempts?.[task.id] !== task.attemptCount || next.matterId !== batch.matterId
          || next.wakeTargetAssistantId !== batch.wakeTargetAssistantId) break
      batch = next
    }
    const receipt = batch?.receiptStatus ? {
      batchId: batch.id, status: batch.receiptStatus, recipientId: batch.wakeTargetAssistantId, coldRecoveryAt: batch.coldRecoveryAt,
      reason: !canOperate || !batch.wakeCancelReason ? null
        : isLocalOwner ? batch.wakeCancelReason : hideLocalPaths(batch.wakeCancelReason),
      canRecover: !batch.matterId && canOperate && !isStalled && (batch.wakeStatus === 'interrupted' || !!batch.paused)
        && batch.delegationIds.some(id => {
          const member = this.ledger.getTask(id)
          return member && member.status !== 'interrupted' && member.status !== 'canceled'
        }),
    } : undefined
    return {
      task,
      receipt,
      calleeArchived,
      canRetry: task.worktreeResult !== 'reclaimed' && canOperate && !isStalled && !calleeArchived && !task.summaryBatchId && (isDelegationRetryable(task.status) || this.ledger.matterPolicy(task.matterId)?.canRetryReturned?.(task) === true),
      canCancel: (canOperate || (access.kind === 'mobile' && !access.readOnly && !access.delegatedBy && !masked))
        && isDelegationNonTerminal(task.status) && task.status !== 'canceling',
      canReconcileUnverifiable: canOperate && isLocalOwner && !isStalled && task.status === 'unverifiable',
      canOpenConversation: canOperate && Boolean(task.calleeConversationId),
      canViewTrace: canOperate && Boolean(task.lastCalleeJobId),
      ...(masked ? { maskedUnauthorized: true } : {}),
    }
  }

  listForConversation(conversationId: string, access: DelegationViewAccess) {
    const cid = opaqueId.parse(conversationId)
    const all = this.ledger.allTasks().filter(t => t.rootConversationId === cid || t.parentConversationId === cid)
    const visible: DelegationTreeNodeView[] = []
    for (const raw of all) {
      const s = this.sanitizeTaskForView(raw, access)
      if (!s.visible) continue
      visible.push({ ...this.decorateTreeNode(s.task, access, s.masked), children: [] })
    }
    const activeCount = visible.filter(v => isDelegationNonTerminal(v.task.status)).length
    const queuedCount = visible.filter(v => v.task.status === 'queued').length
    const waitingChildrenCount = visible.filter(v => v.task.status === 'waiting_children').length
    const waitingHumanCount = visible.filter(v => v.task.status === 'waiting_human').length
    const unresolved = visible.filter(v => v.receipt && !['processed', 'aborted'].includes(v.receipt.status)
      && !isDelegationNonTerminal(v.task.status) && !['interrupted', 'canceled'].includes(v.task.status))
    const pendingWakeup = unresolved.length > 0
    const interrupted = visible.filter(v => v.task.status === 'interrupted' && !v.task.summaryBatchId)
    const cold = unresolved.filter(v => v.receipt?.coldRecoveryAt)
    const traces = new Set([...interrupted, ...cold].map(v => v.task.traceId))
    const restartNotice: RestartInterruptNotice | null = traces.size ? {
      interruptedCount: interrupted.length,
      completedCount: visible.filter(v => traces.has(v.task.traceId) && v.task.status === 'completed').length,
      pendingSummaryCount: new Set(cold.map(v => v.receipt?.batchId)).size,
      traceIds: [...traces],
      at: (interrupted[0] ?? cold[0])!.task.updatedAt,
    } : null
    const rawIsolated = this.ledger.allTasks().find(t => t.calleeConversationId === cid) ?? null
    let isolatedTask: DelegationTreeNodeView | null = null
    if (rawIsolated) {
      const s = this.sanitizeTaskForView(rawIsolated, access)
      if (s.visible) {
        isolatedTask = { ...this.decorateTreeNode(s.task, access, s.masked), children: [] }
      }
    }

    return {
      conversationId: cid,
      items: visible,
      isolatedTask,
      summary: {
        total: visible.length,
        activeCount,
        queuedCount,
        waitingChildrenCount,
        waitingHumanCount,
        pendingWakeup,
      },
      restartNotice,
    }
  }

  private dismissed(task: DelegationTaskRecord) {
    const revision = this.ledger.attentionRevision(task)
    return !!revision && (task.sourceTombstone || this.state.directoryRepo.has('botReminderDismissal', revision))
  }

  boardCollaborations(access: DelegationViewAccess): BoardCollaboration[] {
    const cards: BoardCollaboration[] = []
    let recent = 0
    // allTasks is ordered by most recent change. Never cap pending or active work.
    for (const raw of this.ledger.allTasks()) {
      if (raw.sourceTombstone) continue
      const bucket = computeDelegationFilterBucket(raw.status)
      const section = bucket === 'active' ? 'running' :
        raw.status === 'completed' || raw.status === 'canceled' ? 'recent' : 'attention'
      if (section === 'recent' && recent >= 24) continue
      const { visible, masked, task } = this.sanitizeTaskForView(raw, access)
      if (!visible || masked || (section === 'attention' && this.dismissed(raw))) continue
      if (section === 'recent') recent++
      const node = this.decorateTreeNode(task, access)
      cards.push({
        id: task.id, traceId: task.traceId, section, status: task.status, title: task.title,
        callerId: task.callerAssistantId, caller: task.callerAssistantNameSnapshot,
        calleeId: task.calleeAssistantId, callee: task.calleeAssistantNameSnapshot,
        projectId: task.targetProjectId, projectName: task.targetProjectName,
        updatedAt: task.updatedAt, paused: !!task.paused,
        note: (task.waitingReason || task.failureDetail || task.queuedReason || task.resultSummary || '').slice(0, 240),
        canViewTrace: node.canViewTrace,
        conversationId: node.canOpenConversation ? task.calleeConversationId : null,
        jobId: node.canOpenConversation ? task.lastCalleeJobId : null,
      })
    }
    return cards
  }

  listOverview(query: DelegationOverviewQuery, access: DelegationViewAccess) {
    const bucket = query.bucket ?? 'all'
    const q = (query.q ?? '').trim().toLowerCase()
    const limit = Math.min(100, Math.max(1, query.limit ?? 30))
    const offset = Math.max(0, query.offset ?? 0)

    // Count the same authorized search results as the list, before choosing a status.
    const counts: Record<DelegationFilterBucket, number> = {
      all: 0, active: 0, waiting_human: 0, failed_or_interrupted: 0, completed: 0,
    }
    const items: DelegationTreeNodeView[] = []
    let total = 0
    for (const raw of this.ledger.allTasks()) {
      const s = this.sanitizeTaskForView(raw, access)
      if (!s.visible) continue
      if (query.taskId && s.task.id !== query.taskId) continue
      if (query.rootJobId && s.task.rootJobId !== query.rootJobId) continue
      if (query.rootConversationId && s.task.rootConversationId !== query.rootConversationId) continue
      if (query.callerAssistantId && s.task.callerAssistantId !== query.callerAssistantId) continue
      if (query.calleeAssistantId && s.task.calleeAssistantId !== query.calleeAssistantId) continue
      if (query.traceId && s.task.traceId !== query.traceId) continue
      if (q) {
        const hay = `${s.task.title} ${s.task.callerAssistantNameSnapshot} ${s.task.calleeAssistantNameSnapshot} ${s.task.traceId} ${s.task.targetProjectName ?? ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      const status = computeDelegationFilterBucket(s.task.status)
      counts.all += 1
      counts[status] += 1
      if (bucket !== 'all' && status !== bucket) continue
      if (total++ >= offset && items.length < limit) {
        items.push({ ...this.decorateTreeNode(s.task, access, s.masked), children: [] })
      }
    }

    return {
      total,
      counts,
      items,
      hasMore: offset + limit < total,
    }
  }

  listSummaryTasks(access: DelegationViewAccess) {
    const relevant: Array<DelegationTreeNodeView & { attentionRevision?: string }> = []
    const canRemove = (access.kind === 'local' || access.kind === 'owner') &&
      !access.readOnly && !access.delegatedBy && !access.allowedProjectIds
    for (const raw of this.ledger.allTasks()) {
      const s = this.sanitizeTaskForView(raw, access)
      if (!s.visible) continue
      const bucket = computeDelegationFilterBucket(s.task.status)
      if (bucket !== 'active' && bucket !== 'waiting_human' && bucket !== 'failed_or_interrupted') continue
      const revision = this.ledger.attentionRevision(raw)
      if (revision && (raw.sourceTombstone || this.state.directoryRepo.has('botReminderDismissal', revision))) continue
      relevant.push({
        ...this.decorateTreeNode(s.task, access, s.masked), children: [],
        ...(revision && canRemove && !s.masked ? { attentionRevision: revision } : {}),
      })
    }
    return relevant
  }

  summarizeWorktrees(access: DelegationViewAccess, projectId?: string) {
    const WORKTREE_PROJECT_LIMIT = 2
    const WORKTREE_GLOBAL_LIMIT = 4
    const WORKTREE_PREVIEW_LIMIT = 5
    const rawTrees = this.state.directoryRepo.list('botDelegationWorktree')
    const restricted = Boolean(access.delegatedBy || access.allowedProjectIds || access.readOnly)
    const activeWriteTaskIds = new Set<string>(this.state.activeWriteClaims.keys())

    let occupied = 0
    let candidateCount = 0
    let attentionCount = 0
    const items: Array<{
      id: string
      taskId: string
      title: string
      status: 'running' | 'candidate' | 'attention'
      projectId: string | null
      projectName: string | null
      updatedAt: string
    }> = []

    for (const row of rawTrees) {
      if (!row || typeof row !== 'object') continue
      const tree = row as ManagedWorktree
      if (typeof tree.removed === 'string' && tree.removed) continue
      const taskId = typeof tree.taskId === 'string' ? tree.taskId : ''
      const rawTask = taskId ? this.ledger.getTask(taskId) : null
      if (!rawTask && restricted) continue
      let effectiveTask = rawTask
      if (rawTask) {
        const sanitized = this.sanitizeTaskForView(rawTask, access)
        if (!sanitized.visible) continue
        effectiveTask = sanitized.task
      }
      const taskProjectId = effectiveTask?.targetProjectId ?? null
      if (projectId && taskProjectId !== projectId) continue

      const isRunning = Boolean(rawTask && isDelegationNonTerminal(rawTask.status))
      const hasApplied = Array.isArray(tree.applied) && tree.applied.length > 0 && !tree.unconfirmed
      const needsAttention = Boolean(
        tree.review ||
        tree.pending ||
        rawTask?.status === 'unverifiable' ||
        rawTask?.status === 'failed' ||
        rawTask?.status === 'interrupted',
      )
      const isCandidate = Boolean(!isRunning && !hasApplied && (tree.revision || tree.unconfirmed))

      if (isRunning || (taskId && activeWriteTaskIds.has(taskId))) {
        occupied += 1
      }
      if (needsAttention) attentionCount += 1
      else if (isCandidate) candidateCount += 1

      if (needsAttention || isCandidate || isRunning) {
        let status: 'attention' | 'candidate' | 'running' = 'running'
        if (needsAttention) status = 'attention'
        else if (isCandidate) status = 'candidate'
        items.push({
          id: typeof tree.id === 'string' ? tree.id : taskId,
          taskId,
          title: effectiveTask?.title || '受管工作树',
          status,
          projectId: taskProjectId,
          projectName: effectiveTask?.targetProjectName ?? null,
          updatedAt:
            (typeof tree.last === 'string' && tree.last) ||
            effectiveTask?.updatedAt ||
            new Date(0).toISOString(),
        })
      }
    }

    items.sort((a, b) =>
      WORKTREE_STATUS_RANK[a.status] - WORKTREE_STATUS_RANK[b.status] || b.updatedAt.localeCompare(a.updatedAt),
    )

    return {
      occupied,
      limit: projectId ? WORKTREE_PROJECT_LIMIT : WORKTREE_GLOBAL_LIMIT,
      candidateCount,
      attentionCount,
      items: items.slice(0, WORKTREE_PREVIEW_LIMIT),
    }
  }

  getTraceTree(traceId: string, access: DelegationViewAccess) {
    if (access.readOnly || access.kind === 'mobile' || access.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '只读或受托入口禁止查阅跨 Bot 调用树正文与执行明细。', 403)
    }
    const tid = opaqueId.parse(traceId)
    const tasks = this.ledger.allTasks()
      .filter(t => t.traceId === tid)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    if (tasks.length === 0) {
      throw new WorkbenchError('NOT_FOUND', '未找到指定的跨 Bot 调用链路。', 404)
    }

    const nodeMap = new Map<string, DelegationTreeNodeView>()
    for (const t of tasks) {
      const s = this.sanitizeTaskForView(t, access)
      if (!s.visible) continue
      nodeMap.set(t.id, { ...this.decorateTreeNode(s.task, access, s.masked), children: [] })
    }
    const roots: DelegationTreeNodeView[] = []
    for (const node of nodeMap.values()) {
      const pid = node.task.parentDelegationId
      if (pid && nodeMap.has(pid)) {
        nodeMap.get(pid)!.children.push(node)
      } else {
        roots.push(node)
      }
    }
    return {
      traceId: tid,
      totalNodes: nodeMap.size,
      maxDepth: Math.max(...tasks.map(t => t.hopDepth), 1),
      roots,
    }
  }

  async getTaskFullReplyForView(
    delegationId: string,
    offset: number,
    limit: number,
    access: DelegationViewAccess,
    signal?: AbortSignal,
    attempt?: number,
  ) {
    if (access.readOnly || access.kind === 'mobile' || access.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '只读或受托入口禁止查阅子任务完整正文。', 403)
    }
    const task = atAttempt(this.ledger.requireTask(delegationId), attempt)
    if (task.targetProjectId && access.allowedProjectIds && !access.allowedProjectIds.has(task.targetProjectId)) {
      throw new WorkbenchError('FORBIDDEN', '当前入口无权查阅该工程的原始回报。', 403)
    }
    if (task.failureCode === 'secret_detected') {
      return {
        delegationId: task.id,
        offset: 0,
        nextOffset: null,
        totalChars: 0,
        hasMore: false,
        text: task.failureDetail ?? '输出命中密文已阻断。',
      }
    }
    if (!task.lastCalleeJobId) {
      const text = task.resultSummary ?? ''
      return {
        delegationId: task.id,
        offset: 0,
        nextOffset: null,
        totalChars: text.length,
        hasMore: false,
        text,
      }
    }
    const reply = await publicJobReply(this.state.store, task.lastCalleeJobId, signal ?? AbortSignal.timeout(5000))
    const original = (reply.text || '').trim()
    const fullText = access.kind === 'dsh' ? hideLocalPaths(original) : original
    if (reply.truncated || !scanStructuredSecrets('delegation-reply-view', original).clean) {
      throw new WorkbenchError('FORBIDDEN', '子任务完整正文命中疑似真实凭据/密钥，已阻断读取。', 403)
    }
    const boundedLimit = Math.min(
      DELEGATION_REPLY_PAGE_MAX_CHARS,
      Math.max(200, limit || DELEGATION_REPLY_PAGE_DEFAULT_CHARS),
    )
    const safeOffset = Math.max(0, offset)
    const slice = fullText.slice(safeOffset, safeOffset + boundedLimit)
    const nextOffset = safeOffset + slice.length
    return {
      delegationId: task.id,
      offset: safeOffset,
      nextOffset: nextOffset < fullText.length ? nextOffset : null,
      totalChars: fullText.length,
      hasMore: nextOffset < fullText.length,
      text: slice,
    }
  }
}
