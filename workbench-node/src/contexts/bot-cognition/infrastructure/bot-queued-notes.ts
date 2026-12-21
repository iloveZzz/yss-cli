import type { ActiveTurnGuideInput } from '../../../protocol/contracts/mobile.js'
import type { TaskAccess } from '../../../protocol/contracts/bot-access.js'
import { z } from 'zod'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

export const BOT_QUEUED_NOTE_KIND = 'botQueuedNote'

// Suggested default bounds (FR-04.1)
export const MAX_UNCONSUMED_QUEUED_NOTES = 5
export const MAX_QUEUED_NOTE_CHARS = 2000

export type QueuedNoteTargetKind = 'mandate' | 'conversation'
export type QueuedNoteStatus = 'queued' | 'consumed' | 'readyToSend' | 'unconsumed_retained' | 'withdrawn'

export interface StoredQueuedNote {
  // Set only by the active-turn service, never parsed from an enqueue/edit body.
  taskAccess?: TaskAccess
  manualRequestId?: string
  draft?: ModelRow
  order?: number
  continueOnce?: boolean
  transfer?: { request?: ActiveTurnGuideInput; job: string; requestId: string; mode: 'steer' | 'interrupt' }
  originalDeliveryTag?: string
  channelDeliveryTag?: string
  matterId?: string
  assistantId?: string
  originJobId?: string
  expectedRuntime?: unknown
  id: string
  revision: number
  targetKind: QueuedNoteTargetKind
  targetId: string
  projectId: string | null
  status: QueuedNoteStatus
  content: string
  autoContinueReadOnly: boolean
  author: string
  delegatedBy: string | null
  consumedAt: string | null
  consumedInSubTurn: number | null
  retainedReason: string | null
  createdAt: string
  updatedAt: string
}

const enqueueNoteSchema = z.object({
  matterId: opaqueId.optional(),
  assistantId: opaqueId.optional(),
  originJobId: opaqueId.optional(),
  expectedRuntime: z.unknown().optional(),
  targetKind: z.enum(['mandate', 'conversation']),
  targetId: opaqueId,
  projectId: z.string().max(128).nullable().optional().default(null),
  content: z.string().trim().min(1).max(MAX_QUEUED_NOTE_CHARS),
  autoContinueReadOnly: z.boolean().optional().default(false),
  author: z.string().trim().min(1).max(120).optional().default('local-owner'),
})

const queueKey = z.object({ id: opaqueId, revision: z.int().positive() })
const open = (note: StoredQueuedNote) => note.status !== 'consumed' && note.status !== 'withdrawn'
const locked = () => new WorkbenchError('CONFLICT', '此条消息送达待核对，请先核对原请求。', 409)
const position = (note: StoredQueuedNote) => note.order ?? Date.parse(note.createdAt)
const editNoteSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  content: z.string().trim().min(1).max(MAX_QUEUED_NOTE_CHARS),
  autoContinueReadOnly: z.boolean().optional(),
})

function asNote(row: ModelRow | null): StoredQueuedNote | null {
  if (!row || typeof row.id !== 'string') return null
  const note = row as unknown as StoredQueuedNote
  // Pre-composer notes can contain the old conversation permission, but only authorize a read-only follow-up.
  if (note.targetKind === 'conversation' && !note.manualRequestId && note.taskAccess)
    return { ...note, taskAccess: { ...note.taskAccess, permission: 'readOnly' } }
  return note
}

/**
 * Persistent next-turn queue (`queue`) for running Mandates & single-chat Bot rounds (FR-04 / AC-04).
 * Strictly forbids volatile runtime `steer`; never widens writePaths, verifier requirements, edit grants, or budgets;
 * never auto-unfreezes frozen candidates or auto-consumes retained notes on resume.
 */
export class BotQueuedNotesService {
  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
  ) {}

  private allNotes(): StoredQueuedNote[] {
    return this.store.extensionRows(BOT_QUEUED_NOTE_KIND)
      .map(asNote)
      .filter((n): n is StoredQueuedNote => n !== null)
      .sort((a, b) => position(a) - position(b))
  }

  list(filter?: { targetKind?: QueuedNoteTargetKind, targetId?: string, includeTerminal?: boolean }): StoredQueuedNote[] {
    return this.allNotes().filter(n => {
      if (filter?.targetKind && n.targetKind !== filter.targetKind) return false
      if (filter?.targetId && n.targetId !== filter.targetId) return false
      if (!filter?.includeTerminal && (n.status === 'consumed' || n.status === 'withdrawn')) return false
      return true
    })
  }

  get(id: string): StoredQueuedNote {
    const note = asNote(this.store.extensionById(BOT_QUEUED_NOTE_KIND, opaqueId.parse(id)))
    if (!note) throw new WorkbenchError('NOT_FOUND', '未找到指定的下轮生效队列条目。', 404)
    return note
  }

  enqueue(body: unknown, actor?: { delegatedBy?: string | null; manualRequestId?: string; draft?: ModelRow; continueOnce?: boolean; originalDeliveryTag?: string; channelDeliveryTag?: string; taskAccess?: TaskAccess; projectId?: string | null }): StoredQueuedNote {
    const input = (actor?.draft ? enqueueNoteSchema.extend({ content: z.string().trim().max(32768) }) : enqueueNoteSchema).parse(body)
    const ordinary = actor?.manualRequestId ? this.list({ targetKind: 'conversation', targetId: input.targetId }) : []
    if (actor?.continueOnce && ordinary.length)
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列已有消息，请取消一次接续后再排队。', 409)
    if (actor?.delegatedBy && input.targetKind === 'conversation') {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止向他人个人单聊写入队列补充说明。', 403)
    }
    const activeForTarget = this.allNotes().filter(
      n => n.targetKind === input.targetKind && n.targetId === input.targetId && n.matterId===input.matterId && n.assistantId===input.assistantId && !n.manualRequestId &&
        (n.status === 'queued' || n.status === 'readyToSend' || n.status === 'unconsumed_retained'),
    )
    if (!actor?.manualRequestId && activeForTarget.length >= MAX_UNCONSUMED_QUEUED_NOTES) {
      throw new WorkbenchError(
        'CONFLICT',
        `单个任务的未消费补充队列上限为 ${MAX_UNCONSUMED_QUEUED_NOTES} 条，请先编辑或撤回旧条目。`,
        409,
      )
    }
    const now = new Date().toISOString()
    const note: StoredQueuedNote = {
      id: newId(),
      revision: 1,
      targetKind: input.targetKind,
      targetId: input.targetId,
      matterId:input.matterId, assistantId:input.assistantId, originJobId:input.originJobId, expectedRuntime:input.expectedRuntime,
      projectId: actor?.taskAccess ? actor.projectId ?? null : input.projectId,
      ...(actor?.taskAccess && { taskAccess: actor.taskAccess }),
      ...(actor?.manualRequestId && { manualRequestId: actor.manualRequestId, originalDeliveryTag: actor.originalDeliveryTag,
        draft: actor.draft, continueOnce: actor.continueOnce,
        order: Math.max(Date.now(), ordinary.length ? position(ordinary[ordinary.length - 1]) + 1 : 0) }),
      ...(actor?.channelDeliveryTag && { channelDeliveryTag: actor.channelDeliveryTag }),
      status: 'queued',
      content: input.content,
      autoContinueReadOnly: !actor?.manualRequestId && input.targetKind === 'conversation' && !!input.autoContinueReadOnly,
      author: input.author,
      delegatedBy: actor?.delegatedBy ?? null,
      consumedAt: null,
      consumedInSubTurn: null,
      retainedReason: null,
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_QUEUED_NOTE_KIND, note.id, note as unknown as ModelRow)
    this.onChanged?.()
    return note
  }

  edit(id: string, body: unknown, actor?: { delegatedBy?: string | null }): StoredQueuedNote {
    const note = this.get(id)
    if (note.transfer) throw locked()
    if (actor?.delegatedBy && note.targetKind === 'conversation') {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止编辑个人单聊队列条目。', 403)
    }
    if (note.status !== 'queued' && note.status !== 'readyToSend') {
      throw new WorkbenchError('CONFLICT', `仅未消费条目允许编辑（当前状态：${note.status}）。`, 409)
    }
    const input = (note.manualRequestId ? editNoteSchema.extend({ content: z.string().trim().max(32768) }) : editNoteSchema).parse(body)
    const mentions = (value: string) => value.match(/(?<![a-zA-Z0-9._%+-])@[^\s，。！,;]+/gu)?.join(' ')
    if (note.manualRequestId && mentions(note.content) !== mentions(input.content))
      throw new WorkbenchError('CONFLICT', '编辑只改正文，换人请撤回后重新点名。', 409)
    const images = note.draft?.images
    const references = note.draft?.composerReferences
    if (!input.content && !(Array.isArray(images) && images.length || Array.isArray(references) && references.some(r => r?.kind === 'skill')))
      throw new WorkbenchError('INVALID_INPUT', '请输入正文或保留可发送的材料。')
    if (input.expectedRevision !== undefined && input.expectedRevision !== note.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '该队列条目已被更新，请刷新后重试。', 409)
    }
    const updated: StoredQueuedNote = {
      ...note,
      revision: note.revision + 1,
      content: input.content, continueOnce: false,
      ...(note.draft && { draft: { ...note.draft, text: input.content } }),
      ...(note.targetKind === 'conversation' && { channelDeliveryTag: undefined, autoContinueReadOnly: false }),
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_QUEUED_NOTE_KIND, updated.id, updated as unknown as ModelRow)
    this.onChanged?.()
    return updated
  }

  withdraw(id: string, actor?: { delegatedBy?: string | null }): StoredQueuedNote {
    const note = this.get(id)
    if (note.transfer) throw locked()
    if (actor?.delegatedBy && note.targetKind === 'conversation') {
      throw new WorkbenchError('FORBIDDEN', '受托账号（delegatedBy）禁止撤回个人单聊队列条目。', 403)
    }
    if (note.status === 'consumed' || note.status === 'withdrawn') {
      throw new WorkbenchError('CONFLICT', `条目已处于 ${note.status}，不可撤回。`, 409)
    }
    const updated: StoredQueuedNote = {
      ...note,
      revision: note.revision + 1,
      status: 'withdrawn',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_QUEUED_NOTE_KIND, updated.id, updated as unknown as ModelRow)
    this.onChanged?.()
    return updated
  }

  /** FR-04.3: Explicit operator opt-in to requeue retained notes after Mandate manual resume/revision (never auto-consumed). */
  requeueRetained(id: string, channel = false): StoredQueuedNote {
    const note = this.get(id)
    if (note.transfer) throw locked()
    if (note.status !== 'unconsumed_retained') {
      throw new WorkbenchError('CONFLICT', `仅 unconsumed_retained 状态允许显式重新入队（当前：${note.status}）。`, 409)
    }
    const updated: StoredQueuedNote = {
      ...note,
      revision: note.revision + 1,
      // An interrupted turn can never finish again. Require a fresh manual send.
      status: channel || note.targetKind === 'conversation' ? 'readyToSend' : 'queued',
      ...(note.targetKind === 'conversation' && { autoContinueReadOnly: false, channelDeliveryTag: undefined, originJobId: note.manualRequestId ? note.originJobId : undefined }),
      retainedReason: null,
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_QUEUED_NOTE_KIND, updated.id, updated as unknown as ModelRow)
    this.onChanged?.()
    return updated
  }

  /** FR-04.2: Consume FIFO queued notes at the start of a Mandate sub-turn (never widens scope/budget/verifiers). */
  consumeForMandateSubTurn(mandateId: string, subTurnNo: number): {
    consumed: StoredQueuedNote[]
    promptSection: string | null
  } {
    const pending = this.allNotes().filter(
      n => n.targetKind === 'mandate' && n.targetId === mandateId && n.status === 'queued',
    )
    if (pending.length === 0) return { consumed: [], promptSection: null }
    const now = new Date().toISOString()
    const consumed: StoredQueuedNote[] = []
    this.store.mutateExtension(() => {
      for (const note of pending) {
        const next: StoredQueuedNote = {
          ...note,
          revision: note.revision + 1,
          status: 'consumed',
          consumedAt: now,
          consumedInSubTurn: subTurnNo,
          updatedAt: now,
        }
        this.store.writeExtension(BOT_QUEUED_NOTE_KIND, note.id, next as unknown as ModelRow)
        consumed.push(next)
      }
      return { changed: true, result: { count: consumed.length } }
    })
    this.onChanged?.()
    const lines = consumed.map((n, i) => `${i + 1}. [${n.author} @ ${n.createdAt}] ${n.content}`)
    const promptSection = [
      '# 操作者队列补充业务说明（下轮生效，不扩权不加预算）',
      '以下补充说明仅用于细化业务理解，严禁据此越过既有写入路径白名单、跳过必跑受控验证项或突破预算上限：',
      ...lines,
    ].join('\n')
    return { consumed, promptSection }
  }

  /** FR-04.3: Retain unconsumed notes when target freezes, terminates, revokes, suspends, pauses, or fails abnormally. */
  retainUnconsumed(targetKind: QueuedNoteTargetKind, targetId: string, reason: string, jobId?:string): StoredQueuedNote[] {
    const pending = this.allNotes().filter(
      n => n.targetKind === targetKind && n.targetId === targetId && (!jobId || !n.originJobId || n.originJobId===jobId) && n.status === 'queued',
    )
    if (pending.length === 0) return []
    const now = new Date().toISOString()
    const retained: StoredQueuedNote[] = []
    this.store.mutateExtension(() => {
      for (const note of pending) {
        const next: StoredQueuedNote = {
          ...note,
          revision: note.revision + 1,
          status: 'unconsumed_retained', continueOnce: false,
          autoContinueReadOnly: false,
          retainedReason: reason,
          updatedAt: now,
        }
        this.store.writeExtension(BOT_QUEUED_NOTE_KIND, note.id, next as unknown as ModelRow)
        retained.push(next)
      }
      return { changed: true, result: { count: retained.length } }
    })
    this.onChanged?.()
    return retained
  }

  /**
   * Settle saved notes separately from explicitly sent channel supplements.
   * - If original round failed/stopped/aborted -> retain as `unconsumed_retained` and cancel auto-continue.
   * - If succeeded & user opted into `autoContinueReadOnly` (and original round was NOT a Heartbeat round) ->
   *   consume only the queue head. An existing write approval never transfers.
   * - Otherwise -> move to `readyToSend` awaiting one-click manual send.
   */
  onConversationRoundFinished(
    conversationId: string,
    outcome: { jobId?:string, channelAssistantId?: string, succeeded: boolean, isHeartbeatRound?: boolean, reason?: string, prohibitAutoContinue?: boolean },
  ): {
    action: 'none' | 'auto_continue' | 'ready_to_send' | 'retained'
    notes: StoredQueuedNote[]
    combinedPrompt: string | null
    stageQueuedNote?: () => { kind: string; id: string; payload: ModelRow }
  } {
    const pending = this.allNotes().filter(
      n => n.targetKind === 'conversation' && n.targetId === conversationId && (!n.originJobId || n.originJobId===outcome.jobId) && n.status === 'queued',
    )
    if (pending.length === 0) return { action: 'none', notes: [], combinedPrompt: null }

    if (!outcome.succeeded) {
      const retained = this.retainUnconsumed('conversation', conversationId, outcome.reason || 'round_stopped_or_failed',outcome.jobId)
      return { action: 'retained', notes: retained, combinedPrompt: null }
    }

    const once = pending[0]
    const eligible = !outcome.isHeartbeatRound && !outcome.prohibitAutoContinue
    const channel = outcome.channelAssistantId
    const solo = channel === undefined && pending[0]!.autoContinueReadOnly && !pending[0]!.channelDeliveryTag
    const tag = pending.find(n => n.channelDeliveryTag)?.channelDeliveryTag
    const now = new Date().toISOString()
    const consumed: StoredQueuedNote[] = []
    const ready: StoredQueuedNote[] = []
    this.store.mutateExtension(() => {
      for (const note of pending) {
        const send = eligible && !note.transfer && !note.manualRequestId && note === pending[0] && (solo || !!(channel && tag && note.channelDeliveryTag === tag &&
          note.originJobId === outcome.jobId && note.assistantId === channel && !note.matterId && note.autoContinueReadOnly))
        const next: StoredQueuedNote = {
          ...note, revision: note.revision + 1, updatedAt: now,
          status: send ? 'consumed' : 'readyToSend', continueOnce: false,
          ...(send ? { consumedAt: now, consumedInSubTurn: 1 } : { autoContinueReadOnly: false }),
        }
        this.store.writeExtension(BOT_QUEUED_NOTE_KIND, note.id, next as unknown as ModelRow)
        if (send) consumed.push(next)
        else ready.push(next)
      }
      return { changed: true, result: { count: pending.length } }
    })
    this.onChanged?.()
    if (eligible && once?.continueOnce && once.manualRequestId && !once.transfer &&
        this.list({ targetKind: 'conversation', targetId: conversationId })[0]?.id === once.id) {
      const queued = this.prepareReadyToSend(conversationId)
      if (queued.notes[0].id === once.id) return { ...queued, action: 'auto_continue' }
    }
    if (consumed.length) return {
      action: 'auto_continue', notes: consumed, combinedPrompt: consumed.map(n => n.content).join('\n\n'),
    }
    return { action: 'ready_to_send', notes: ready, combinedPrompt: null }
  }

  /** GAP-01: Revert consumed notes back to `unconsumed_retained` when follow-up round fails to start. */
  revertConsumedToRetained(noteIds: readonly string[], reason: string): StoredQueuedNote[] {
    const idSet = new Set(noteIds)
    const targets = this.allNotes().filter(n => idSet.has(n.id) && n.status === 'consumed')
    if (targets.length === 0) return []
    const now = new Date().toISOString()
    const reverted: StoredQueuedNote[] = []
    this.store.mutateExtension(() => {
      for (const note of targets) {
        const next: StoredQueuedNote = {
          ...note,
          revision: note.revision + 1,
          status: 'unconsumed_retained', continueOnce: false,
          autoContinueReadOnly: false,
          consumedAt: null,
          consumedInSubTurn: null,
          retainedReason: reason,
          updatedAt: now,
        }
        this.store.writeExtension(BOT_QUEUED_NOTE_KIND, note.id, next as unknown as ModelRow)
        reverted.push(next)
      }
      return { changed: true, result: { count: reverted.length } }
    })
    this.onChanged?.()
    return reverted
  }

  /** FR-02.3: Category B invalidation immediately disarms auto-continue and moves queued/ready notes to `unconsumed_retained`. */
  cancelForCategoryB(conversationId: string, reason: string, inTx = false): StoredQueuedNote[] {
    const pending = this.allNotes().filter(
      n => n.targetKind === 'conversation'
        && n.targetId === conversationId
        && (n.status === 'queued' || n.status === 'readyToSend'),
    )
    if (pending.length === 0) return []
    const now = new Date().toISOString()
    const retained: StoredQueuedNote[] = []
    const apply = () => {
      for (const note of pending) {
        const next: StoredQueuedNote = {
          ...note,
          revision: note.revision + 1,
          status: 'unconsumed_retained', continueOnce: false,
          autoContinueReadOnly: false,
          retainedReason: reason,
          updatedAt: now,
        }
        this.store.writeExtension(BOT_QUEUED_NOTE_KIND, note.id, next as unknown as ModelRow)
        retained.push(next)
      }
      return { changed: true, result: { count: retained.length } }
    }
    if (inTx) apply()
    else { this.store.mutateExtension(apply); this.onChanged?.() }
    return retained
  }

  reorder(conversationId: string, body: unknown) {
    const { expected, ids } = z.object({ expected: z.array(queueKey), ids: z.array(opaqueId) }).parse(body)
    const current = this.list({ targetKind: 'conversation', targetId: conversationId }).filter(n => n.manualRequestId)
    const byId = new Map(current.map(n => [n.id, n]))
    if (!current.length || ids.length !== current.length || new Set(ids).size !== current.length ||
        expected.length !== current.length || ids.some(id => !byId.has(id)) ||
        current.some((n, i) => n.transfer || n.id !== expected[i].id || n.revision !== expected[i].revision))
      throw new WorkbenchError('CONCURRENT_CHANGE', '队列已变化，请按最新顺序操作。', 409)
    const updatedAt = new Date().toISOString()
    const first = position(current[0])
    this.store.commitEffects({ records: ids.map((id, i) => {
      const note = byId.get(id)!
      return { kind: BOT_QUEUED_NOTE_KIND, id, payload: {
        ...note, order: first + i, revision: note.revision + 1, continueOnce: false, updatedAt,
      } }
    }) })
    this.onChanged?.()
  }

  // Lock the exact item, not the text. A missing acknowledgement never releases the lock.
  transferRecord(id: string, transfer: NonNullable<StoredQueuedNote['transfer']>, action: 'claim' | 'consume' | 'release') {
    const note = this.get(id)
    if (!open(note) || (action === 'claim' ? !!note.transfer : note.transfer?.requestId !== transfer.requestId)) throw locked()
    const now = new Date().toISOString()
    return { kind: BOT_QUEUED_NOTE_KIND, id, payload: {
      ...note, revision: note.revision + 1, continueOnce: false, autoContinueReadOnly: false, updatedAt: now,
      transfer: action === 'claim' ? transfer : undefined,
      ...(action === 'consume' && { status: 'consumed', consumedAt: now }),
    } }
  }

  /** No ordinary turn survives a cold restart. Never forward its pending notes to a later turn. */
  recoverManualQueue(): void {
    const pending = this.allNotes().filter(n => n.targetKind === 'conversation' && n.manualRequestId && n.status === 'queued')
    if (!pending.length) return
    const updatedAt = new Date().toISOString()
    this.store.commitEffects({ records: pending.map(note => ({
      kind: BOT_QUEUED_NOTE_KIND, id: note.id,
      payload: { ...note, revision: note.revision + 1, updatedAt, autoContinueReadOnly: false, continueOnce: false,
        status: 'unconsumed_retained', retainedReason: '工作台重启，原轮已结束。请核对后恢复为待发。' },
    })) })
    this.onChanged?.()
  }

  /** Validate now and again after asynchronous turn preparation. Only the job transaction consumes the head. */
  prepareReadyToSend(conversationId: string, expectedNotes?: unknown, matterId?: string, assistantId?: string) {
    const current = () => this.allNotes().filter(n => n.targetKind === 'conversation' && n.targetId === conversationId &&
      n.matterId === matterId && (!matterId || n.assistantId === assistantId) && n.status === 'readyToSend')
    const ready = current()
    const head = ready[0]
    if (head?.transfer) throw locked()
    const first = !matterId && this.list({ targetKind: 'conversation', targetId: conversationId })
      .find(n => !n.matterId && (n.manualRequestId || n.status === 'readyToSend'))
    if (first && first.id !== head?.id) throw new WorkbenchError('CONFLICT', '请先恢复、调整或撤回队首消息。', 409)
    if (!head) throw new WorkbenchError('CONFLICT', '当前会话没有待发送的队列补充条目。', 409)
    const changed = () => new WorkbenchError('CONCURRENT_CHANGE', '待发送的队列已变化，请核对最新内容后再发送。', 409)
    // The five-item enqueue limit is per recipient. A channel snapshot can include several recipients.
    const matches = (items: readonly Pick<StoredQueuedNote, 'id' | 'revision'>[]) =>
      items.length === ready.length && ready.every((n, i) => items[i].id === n.id && items[i].revision === n.revision)
    if (expectedNotes !== undefined) {
      if (!Array.isArray(expectedNotes) || expectedNotes.length !== ready.length) throw changed()
      const snapshot = z.array(queueKey).parse(expectedNotes)
      if (!matches(snapshot)) throw changed()
    }
    const now = new Date().toISOString()
    const note: StoredQueuedNote = { ...head, revision: head.revision + 1, status: 'consumed', consumedAt: now, updatedAt: now }
    const stageQueuedNote = () => {
      if (!matches(current())) throw changed()
      return { kind: BOT_QUEUED_NOTE_KIND, id: note.id, payload: { ...note } }
    }
    return { notes: [note], combinedPrompt: head.content, stageQueuedNote }
  }

  /** Used by BotWatcherService (FR-02.3) so Heartbeat yields `skipped_busy` whenever a queued auto-continue is pending. */
  hasPendingAutoContinue(conversationId: string): boolean {
    return this.allNotes().some(
      n => n.targetKind === 'conversation' && n.targetId === conversationId && n.status === 'queued' && n.autoContinueReadOnly,
    )
  }

  countRetainedByTarget(): Map<string, number> {
    const map = new Map<string, number>()
    for (const n of this.allNotes()) {
      if (n.status !== 'unconsumed_retained') continue
      const key = `${n.targetKind}:${n.targetId}`
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }
}
