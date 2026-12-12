import {
  DELEGATION_REPLY_PAGE_DEFAULT_CHARS,
  DELEGATION_REPLY_PAGE_MAX_CHARS,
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
} from './delegation-types.js'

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
    const restricted = access.kind === 'dsh' || access.kind === 'mobile' || access.delegatedBy
    if (restricted) {
      task = JSON.parse(JSON.stringify(task, (key, value) => {
        if (key === 'checkoutIdentity' || key === 'requestDigest') return undefined
        return typeof value === 'string' ? hideLocalPaths(value) : value
      })) as DelegationTaskRecord
    }
    // B-6: delegatedBy NEVER sees personal solo-chat delegations (zero metadata returned!)
    if (access.delegatedBy) {
      if (!task.parentChannelId) {
        return { visible: false, task }
      }
      if (task.targetProjectId && access.allowedProjectIds && !access.allowedProjectIds.has(task.targetProjectId)) {
        return {
          visible: true,
          masked: true,
          task: {
            ...task,
            title: '[无权查看此受托工程范围外的子任务]',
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
    return {
      task,
      calleeArchived,
      canRetry: canOperate && !isStalled && !calleeArchived && isDelegationRetryable(task.status),
      canCancel: canOperate && isDelegationNonTerminal(task.status),
      canReconcileUnverifiable: isLocalOwner && !isStalled && task.status === 'unverifiable',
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
    const restartNotice = this.state.restartInterruptNotices.get(cid) ?? null
    const pendingWakeup = (this.state.pendingWakeupsByConv.get(cid)?.length ?? 0) > 0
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

  listOverview(query: DelegationOverviewQuery, access: DelegationViewAccess) {
    const bucket = query.bucket ?? 'all'
    const q = (query.q ?? '').trim().toLowerCase()
    const limit = Math.min(100, Math.max(1, query.limit ?? 30))
    const offset = Math.max(0, query.offset ?? 0)

    const visible: DelegationTreeNodeView[] = []
    for (const raw of this.ledger.allTasks()) {
      const s = this.sanitizeTaskForView(raw, access)
      if (!s.visible) continue
      if (bucket !== 'all' && computeDelegationFilterBucket(s.task.status) !== bucket) continue
      if (query.callerAssistantId && s.task.callerAssistantId !== query.callerAssistantId) continue
      if (query.calleeAssistantId && s.task.calleeAssistantId !== query.calleeAssistantId) continue
      if (query.traceId && s.task.traceId !== query.traceId) continue
      if (q) {
        const hay = `${s.task.title} ${s.task.callerAssistantNameSnapshot} ${s.task.calleeAssistantNameSnapshot} ${s.task.traceId} ${s.task.targetProjectName ?? ''}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      visible.push({ ...this.decorateTreeNode(s.task, access, s.masked), children: [] })
    }

    // Compute counts across all visible tasks (ignoring bucket filter)
    const counts: Record<DelegationFilterBucket, number> = {
      all: 0,
      active: 0,
      waiting_human: 0,
      failed_or_interrupted: 0,
      completed: 0,
    }
    for (const raw of this.ledger.allTasks()) {
      const s = this.sanitizeTaskForView(raw, access)
      if (!s.visible) continue
      counts.all += 1
      counts[computeDelegationFilterBucket(s.task.status)] += 1
    }

    return {
      total: visible.length,
      counts,
      items: visible.slice(offset, offset + limit),
      hasMore: offset + limit < visible.length,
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
  ) {
    if (access.readOnly || access.kind === 'mobile' || access.delegatedBy) {
      throw new WorkbenchError('FORBIDDEN', '只读或受托入口禁止查阅子任务完整正文。', 403)
    }
    const task = this.ledger.requireTask(delegationId)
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
    const fullText = (reply.text || '').trim()
    if (fullText && !scanStructuredSecrets('delegation-reply-view', fullText).clean) {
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
