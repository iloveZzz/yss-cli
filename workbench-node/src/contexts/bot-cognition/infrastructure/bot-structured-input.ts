import { z } from 'zod'
import { validateCanvasBlock } from '../domain/canvas-snapshots.js'
import { invalidPreviewNotice, skillAnswerSchema, skillInteractionSchema, skillSummary, usesRecommendations, validateSkillAnswer, type SkillInteraction } from '../../../protocol/bot-skill-interaction.js'
import { assertNoMemorySecrets } from './bot-memory-facts.js'
import type { StructuredInputField, StructuredInputRequest } from '../../agent-runtime/index.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'

export const BOT_STRUCTURED_INPUT_KIND = 'botStructuredInput'

export type StructuredInputStatus = 'pending' | 'submitting' | 'answered' | 'cancelled' | 'deliveryFailed' | 'expired'

export interface StoredStructuredInputCard {
  interaction?: SkillInteraction
  prototypeIssue?: string
  matterId?: string
  revision?: number
  revises?: string
  textOnly?: boolean
  id: string
  jobId: string
  conversationId: string
  sessionKind: 'setup_guide' | 'conversation'
  isChannel: boolean
  isEditRound: boolean
  cardType: 'choice' | 'form' | 'draft' | 'confirm'
  title: string
  reason: string
  multiSelect: boolean
  options: Array<{ label: string, description?: string }>
  fields: StructuredInputField[]
  draftLabel: string | null
  draftContent: string | null
  confirmPreview: string | null
  confirmActions: string[]
  status: StructuredInputStatus
  lockedAction: 'submit' | 'cancel' | null
  lockedPayload: unknown
  readableSummary: string | null
  deliveryError: string | null
  expiredReason: string | null
  createdAt: string
  resolvedBy?: string
  updatedAt: string
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function asCard(row: ModelRow | null): StoredStructuredInputCard | null {
  if (!row || typeof row.id !== 'string' || typeof row.cardType !== 'string') return null
  return row as unknown as StoredStructuredInputCard
}

function isValidIsoDate(val: string): boolean {
  if (!DATE_RE.test(val)) return false
  const [y, m, d] = val.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d
}

/**
 * FR-05: Persistent Structured Interactive Input Cards (`choice` / `form` / `draft` / `confirm`).
 * Guarantees refresh persistence, lock-before-wake immutability, double-layer secret blocking,
 * distinct `cancelled` (wakes round) vs `expired` (aborts/timeout/restart), and `deliveryFailed` retry.
 */
export class BotStructuredInputService {
  private readonly waiters = new Map<string, {
    canAnswer?: () => boolean
    resolve: (wireText: string) => void
    reject: (err: Error) => void
  }>()

  constructor(
    private readonly store: WorkbenchStore,
    private readonly onChanged?: () => void,
  ) {}

  listForConversation(conversationId: string): StoredStructuredInputCard[] {
    return this.store.extensionRows(BOT_STRUCTURED_INPUT_KIND)
      .map(asCard)
      .filter((c): c is StoredStructuredInputCard => c !== null && c.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  listForJob(jobId: string): StoredStructuredInputCard[] {
    return this.store.extensionRows(BOT_STRUCTURED_INPUT_KIND)
      .map(asCard)
      .filter((c): c is StoredStructuredInputCard => c !== null && c.jobId === jobId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  get(cardId: string): StoredStructuredInputCard {
    const card = asCard(this.store.extensionById(BOT_STRUCTURED_INPUT_KIND, opaqueId.parse(cardId)))
    if (!card) throw new WorkbenchError('NOT_FOUND', '找不到指定的结构化收集卡。', 404)
    return card
  }

  /**
   * FR-05.1: Overview inline answering is ONLY permitted for solo read-only rounds with `choice` or `confirm`.
   * `form`, `draft`, edit-granted solo rounds, channels, and setup guide cards are forbidden inline.
   */
  canAnswerInlineInOverview(card: StoredStructuredInputCard): boolean {
    if (card.sessionKind !== 'conversation') return false
    if (card.isChannel || card.isEditRound) return false
    return card.cardType === 'choice' || card.cardType === 'confirm'
  }

  /** Create a pending card and suspend until user submits, cancels, or the round aborts/expires. */
  createAndWait(
    params: {
      jobId: string
      conversationId: string
      sessionKind: 'setup_guide' | 'conversation'
      isChannel: boolean
      isEditRound: boolean
      request: StructuredInputRequest
      matterId?: string
      textOnly?: boolean
      canAnswer?: () => boolean
    },
    signal: AbortSignal,
    onPersisted?: (card: StoredStructuredInputCard) => void,
  ): Promise<{ card: StoredStructuredInputCard, wireText: string }> {
    const now = new Date().toISOString()
    let interaction = params.request.interaction
    if (interaction && !skillInteractionSchema.safeParse(interaction).success)
      throw new WorkbenchError('INVALID_INPUT', '交互材料无效，请核对题组或提交完整预览正文。', 400)
    let prototypeIssue: string | undefined
    if (interaction?.purpose === 'review' && !!interaction.prototypeHtml !== !!interaction.guide) {
      prototypeIssue = '原型或交互说明未生成完整。'
    } else if (interaction?.prototypeHtml) {
      const check = validateCanvasBlock({
        indexInRound: 0, fenceLang: 'canvas', title: params.request.title, summary: params.request.reason,
        rawHtml: interaction.prototypeHtml, explicitLogicalId: null, closed: true,
      }, { roundId: params.jobId })
      if (check.status !== 'ready' || check.blockedExternalCount) {
        prototypeIssue = '原型未通过离线预览检查，请提供完整、无外部依赖的版本。'
      }
    }
    if (prototypeIssue) {
      if (interaction?.purpose !== 'review' || !interaction.spec) throw new WorkbenchError('INVALID_INPUT', prototypeIssue, 400)
      // Never store an unsafe or incomplete preview in history or a future write.
      interaction = { ...interaction, prototypeHtml: undefined, guide: undefined }
    }
    const scope = interaction ? this.listForConversation(params.conversationId)
      .filter(c => c.matterId === params.matterId && c.interaction) : []
    if (interaction && (params.sessionKind !== 'conversation' ||
      scope.some(c => ['pending','submitting','deliveryFailed'].includes(c.status)))) {
      throw new WorkbenchError('CONFLICT', '此事项已有待答题组，等待原题回执后再继续。', 409)
    }
    const previousVersion = scope.filter(c => c.interaction?.key === interaction?.key &&
      c.interaction?.purpose === interaction?.purpose).at(-1)
    const revision = (previousVersion?.revision ?? 0) + 1
    const card: StoredStructuredInputCard = {
      ...(params.matterId ? { matterId: params.matterId } : {}),
      ...(interaction ? { interaction, revision, textOnly: !!params.textOnly, prototypeIssue } : {}),
      id: newId(),
      jobId: params.jobId,
      conversationId: params.conversationId,
      sessionKind: params.sessionKind,
      isChannel: params.isChannel,
      isEditRound: params.isEditRound,
      cardType: params.request.cardType,
      title: params.request.title,
      reason: params.request.reason ?? '',
      multiSelect: Boolean(params.request.multiSelect),
      options: params.request.options ?? [],
      fields: params.request.fields ?? [],
      draftLabel: params.request.draftLabel ?? null,
      draftContent: params.request.draftContent ?? null,
      confirmPreview: params.request.confirmPreview ?? null,
      confirmActions: params.request.confirmActions ?? ['确认继续', '取消'],
      status: 'pending',
      lockedAction: null,
      lockedPayload: null,
      readableSummary: null,
      deliveryError: null,
      expiredReason: null,
      createdAt: now,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, card.id, card as unknown as ModelRow)
    onPersisted?.(card)
    this.onChanged?.()

    return new Promise((resolveWait, rejectWait) => {
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        this.waiters.delete(card.id)
      }
      const onAbort = () => {
        cleanup()
        this.expireCard(card.id, 'round_aborted_or_disconnected')
        rejectWait(new WorkbenchError('CANCELED', '所属轮次已中止或连接断开，收集卡已过期。', 409))
      }
      this.waiters.set(card.id, {
        canAnswer: params.canAnswer,
        resolve: (wireText) => {
          cleanup()
          resolveWait({ card: this.get(card.id), wireText })
        },
        reject: (err) => {
          cleanup()
          rejectWait(err)
        },
      })
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  // A later correction gets a fresh receipt; it never resolves a finished host waiter again.
  revise(cardId: string, body: unknown): StoredStructuredInputCard {
    const card = this.get(cardId)
    const pack = card.interaction
    if (!pack || card.status !== 'answered' || card.sessionKind !== 'conversation') {
      throw new WorkbenchError('CONFLICT', '只有已受理的技能答复可修订。', 409)
    }
    const scope = this.listForConversation(card.conversationId).filter(c => c.matterId === card.matterId)
    const index = scope.findIndex(c => c.id === card.id)
    if (index < 0 || scope.slice(index + 1).some(c => c.interaction && c.status === 'answered' &&
      (pack.purpose !== 'clarify' || (c.interaction.purpose === 'clarify' && c.interaction.key === pack.key)))
      || scope.some(c => ['pending','submitting','deliveryFailed'].includes(c.status))) {
      throw new WorkbenchError('CONFLICT', '已有新版或其他问题待处理，请返回当前题组。', 409)
    }
    const value = skillAnswerSchema.parse(body)
    if (value.source !== 'selection' && !(value.source === 'review' && value.confirmed)) {
      throw new WorkbenchError('INVALID_INPUT', '修订只接受逐题选择或同版分项确认。', 400)
    }
    const previous = skillAnswerSchema.parse(card.lockedPayload)
    if (value.confirmed) {
      if (previous.source !== 'draft' && (!previous.confirmed || value.confirmed.every(part => previous.confirmed!.includes(part)))) {
        throw new WorkbenchError('CONFLICT', '本版未进入分项确认或所选内容已确认。', 409)
      }
      value.confirmed = [...new Set([...(previous.confirmed ?? []), ...value.confirmed])]
    }
    const { normalizedPayload, readableSummary } = this.validateAndFormatAnswer(card, value)
    const now = new Date().toISOString()
    const next = {
      ...card, id: newId(), revises: card.id, revision: pack.purpose === 'clarify' ? (card.revision ?? 1) + 1 : card.revision,
      lockedPayload: normalizedPayload, readableSummary, createdAt: now, updatedAt: now,
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, next.id, next as unknown as ModelRow)
    this.onChanged?.()
    return next
  }

  private checkSkillScope(card: StoredStructuredInputCard) {
    if (!card.interaction) return
    const waiter = this.waiters.get(card.id)
    if (!waiter || waiter.canAnswer?.() === false) {
      throw new WorkbenchError('CONFLICT', '原话题已失效或权限已变化，请刷新查看最新状态。', 409)
    }
  }

  // Probe the original waiter, without replacing its delivery scope or locking an answer.
  channelScopeIssue(card: StoredStructuredInputCard): string | undefined {
    if (!card.isChannel || !card.interaction || card.sessionKind !== 'conversation' ||
        (card.status !== 'pending' && card.status !== 'deliveryFailed')) return
    try {
      this.checkSkillScope(card)
    } catch (error) {
      if (error instanceof WorkbenchError && (error.status === 409 || error.status === 404)) return error.message
      throw error
    }
  }

  /** FR-05.2: Validate & lock user answer payload, format readable summary, then attempt to wake round. */
  submit(
    cardId: string,
    body: unknown,
    actor: { delegatedBy?: string | null, dshReadOnly?: boolean, fromOverviewInline?: boolean, resolvedBy?: string } = {},
  ): StoredStructuredInputCard {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止提交结构化收集卡。', 403)
    }
    const card = this.get(cardId)
    this.checkSkillScope(card)
    if (actor.fromOverviewInline && !this.canAnswerInlineInOverview(card)) {
      throw new WorkbenchError(
        'CONFLICT',
        '该收集卡属于多字段表单、可编辑草稿、已授权编辑轮或频道，禁止在总览原地提交，请前往原会话填写。',
        409,
      )
    }
    if (card.status !== 'pending') {
      throw new WorkbenchError('CONFLICT', `收集卡当前处于 ${card.status} 状态，已锁定不可篡改或重复提交。`, 409)
    }

    const input = z.object({
      value: z.unknown(),
      simulateWakeFailure: z.boolean().optional(),
    }).parse(body ?? {})

    const { normalizedPayload, readableSummary, wireText } = this.validateAndFormatAnswer(card, input.value)

    // Step 1: Persist locked payload BEFORE waking (FR-05.2: refresh-safe & tamper-proof)
    const now = new Date().toISOString()
    const submitting: StoredStructuredInputCard = {
      ...card,
      status: 'submitting',
      lockedAction: 'submit',
      resolvedBy: actor.resolvedBy ?? '桌面端',
      lockedPayload: normalizedPayload,
      readableSummary,
      deliveryError: null,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, card.id, submitting as unknown as ModelRow)

    return this.attemptWake(submitting, wireText, Boolean(input.simulateWakeFailure))
  }

  /** FR-05.2: "取消/跳过本次收集" — locks immutable cancel receipt and wakes original round (`cancelled`). */
  cancel(
    cardId: string,
    body?: unknown,
    actor: { delegatedBy?: string | null, dshReadOnly?: boolean } = {},
  ): StoredStructuredInputCard {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止取消收集卡。', 403)
    }
    const card = this.get(cardId)
    this.checkSkillScope(card)
    if (card.status !== 'pending') {
      throw new WorkbenchError('CONFLICT', `收集卡当前处于 ${card.status} 状态，无法取消。`, 409)
    }
    const opts = z.object({
      reason: z.string().trim().max(400).optional(),
      simulateWakeFailure: z.boolean().optional(),
    }).parse(body ?? {})
    if (opts.reason) assertNoMemorySecrets('structured-input-cancel-reason', opts.reason)

    const now = new Date().toISOString()
    const summary = opts.reason
      ? `已跳过本次收集（说明：${opts.reason}）`
      : '用户选择了「取消/跳过本次收集」，请基于现有信息降级处理或收尾。'
    const submitting: StoredStructuredInputCard = {
      ...card,
      status: 'submitting',
      lockedAction: 'cancel',
      lockedPayload: { cancelled: true, reason: opts.reason ?? null },
      readableSummary: summary,
      deliveryError: null,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, card.id, submitting as unknown as ModelRow)

    const wireText = JSON.stringify({
      cardId: card.id,
      cardType: card.cardType,
      action: 'cancelled',
      reason: opts.reason ?? null,
      message: summary,
    })
    return this.attemptWake(submitting, wireText, Boolean(opts.simulateWakeFailure))
  }

  /** FR-05.2: Retry waking round with the exact same locked payload when status is `deliveryFailed`. */
  retryDelivery(
    cardId: string,
    actor: { delegatedBy?: string | null, dshReadOnly?: boolean } = {},
  ): StoredStructuredInputCard {
    if (actor.delegatedBy || actor.dshReadOnly) {
      throw new WorkbenchError('FORBIDDEN', '当前入口或受托账号禁止重试送达收集卡。', 403)
    }
    const card = this.get(cardId)
    this.checkSkillScope(card)
    if (card.status !== 'deliveryFailed') {
      throw new WorkbenchError('CONFLICT', `仅送达失败（deliveryFailed）状态的收集卡允许重试送达，当前状态为 ${card.status}。`, 409)
    }
    if (card.lockedAction === 'submit' && card.interaction && !skillInteractionSchema.safeParse(card.interaction).success)
      throw new WorkbenchError('INVALID_INPUT', invalidPreviewNotice, 400)
    const wireText = card.lockedAction === 'cancel'
      ? JSON.stringify({
          cardId: card.id,
          cardType: card.cardType,
          action: 'cancelled',
          payload: card.lockedPayload,
          message: card.readableSummary,
        })
      : this.formatWireText(card, card.lockedPayload, card.readableSummary ?? '')
    return this.attemptWake(card, wireText, false)
  }

  /** Converge all `pending` and `deliveryFailed` cards of a job to `expired` on abort/timeout/cold-restart. */
  expireForJob(jobId: string, reason = 'round_terminated'): number {
    const cards = this.listForJob(jobId).filter(c => c.status === 'pending' || c.status === 'deliveryFailed' || c.status === 'submitting')
    if (cards.length === 0) return 0
    const now = new Date().toISOString()
    for (const c of cards) {
      const waiter = this.waiters.get(c.id)
      if (waiter) {
        this.waiters.delete(c.id)
        waiter.reject(new WorkbenchError('CANCELED', '收集卡已随轮次终结过期。', 409))
      }
      const expired: StoredStructuredInputCard = {
        ...c,
        status: 'expired',
        expiredReason: reason,
        updatedAt: now,
      }
      this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, c.id, expired as unknown as ModelRow)
    }
    this.onChanged?.()
    return cards.length
  }

  /** Cold-restart reconciliation: all non-terminal cards converge to `expired`, keeping locked text read-only. */
  startupReconcile(): void {
    const now = new Date().toISOString()
    for (const row of this.store.extensionRows(BOT_STRUCTURED_INPUT_KIND)) {
      const c = asCard(row)
      if (!c) continue
      if (c.status === 'pending' || c.status === 'submitting' || c.status === 'deliveryFailed') {
        const next: StoredStructuredInputCard = {
          ...c,
          status: 'expired',
          expiredReason: 'service_cold_restart',
          updatedAt: now,
        }
        this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, c.id, next as unknown as ModelRow)
      }
    }
  }

  private expireCard(cardId: string, reason: string): void {
    const cur = asCard(this.store.extensionById(BOT_STRUCTURED_INPUT_KIND, cardId))
    if (!cur || cur.status === 'answered' || cur.status === 'cancelled' || cur.status === 'expired') return
    const next: StoredStructuredInputCard = {
      ...cur,
      status: 'expired',
      expiredReason: reason,
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, cardId, next as unknown as ModelRow)
    this.onChanged?.()
  }

  private attemptWake(card: StoredStructuredInputCard, wireText: string, simulateFailure: boolean): StoredStructuredInputCard {
    const now = new Date().toISOString()
    const waiter = this.waiters.get(card.id)
    if (simulateFailure || !waiter) {
      const failed: StoredStructuredInputCard = {
        ...card,
        status: 'deliveryFailed',
        deliveryError: simulateFailure ? '模拟唤醒通道临时异常，已锁定内容可点击「重试送达」。' : '原轮等待通道暂未就绪，已锁定内容可点击「重试送达」。',
        updatedAt: now,
      }
      this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, card.id, failed as unknown as ModelRow)
      this.onChanged?.()
      return failed
    }
    const finalStatus: StructuredInputStatus = card.lockedAction === 'cancel' ? 'cancelled' : 'answered'
    const settled: StoredStructuredInputCard = {
      ...card,
      status: finalStatus,
      deliveryError: null,
      updatedAt: now,
    }
    this.store.saveExtension(BOT_STRUCTURED_INPUT_KIND, card.id, settled as unknown as ModelRow)
    this.onChanged?.()
    waiter.resolve(wireText)
    return settled
  }

  private validateAndFormatAnswer(
    card: StoredStructuredInputCard,
    rawValue: unknown,
  ): { normalizedPayload: unknown, readableSummary: string, wireText: string } {
    const scanText = (label: string, val: string) => {
      try {
        assertNoMemorySecrets(label, val)
      } catch (e) {
        throw new WorkbenchError('FORBIDDEN', e instanceof Error ? e.message : '提交内容检测到敏感凭据或私钥，按安全红线已拦截。', 403)
      }
    }

    if (card.interaction) {
      if (card.cardType !== 'form' || !skillInteractionSchema.safeParse(card.interaction).success) {
        throw new WorkbenchError('INVALID_INPUT', '当前题组格式无法识别，未保存答复。请返回原话题核对。', 400)
      }
      const parsed = skillAnswerSchema.safeParse(rawValue)
      if (!parsed.success) {
        // Older pages submit a skill question group as a form with no fields.
        if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) && !Object.keys(rawValue).length) {
          throw new WorkbenchError('CLIENT_UPGRADE_REQUIRED', '当前页面没有提交题组内容。请更新工作台页面，重新打开原话题后逐题答复。', 426)
        }
        throw new WorkbenchError('INVALID_INPUT', '题组答复格式不正确，请核对原题和答复内容后重新提交。', 400)
      }
      const reply = parsed.data
      if (reply.cardId !== card.id) throw new WorkbenchError('CONFLICT', '题目版本不一致，请刷新后核对。', 409)
      if (usesRecommendations(card.interaction, reply) && this.listForConversation(card.conversationId)
        .some(c => c.id !== card.id && ['pending', 'submitting', 'deliveryFailed'].includes(c.status))) {
        throw new WorkbenchError('CONFLICT', '有多个待答事项，请单独核对当前题组并手动提交。', 409)
      }
      const issue = validateSkillAnswer(card.interaction, reply)
      if (issue) throw new WorkbenchError('INVALID_INPUT', issue, 400)
      for (const value of Object.values(reply.answers)) scanText('skill-answer', value)
      if (reply.text) scanText('skill-message', reply.text)
      const readableSummary = skillSummary(card.interaction, reply)
      return { normalizedPayload: reply, readableSummary, wireText: this.formatWireText(card, reply, readableSummary) }
    }

    if (card.cardType === 'choice') {
      const selected = Array.isArray(rawValue)
        ? rawValue.map(v => String(v ?? '').trim()).filter(Boolean)
        : [String(rawValue ?? '').trim()].filter(Boolean)
      if (selected.length === 0) {
        throw new WorkbenchError('INVALID_INPUT', '请至少选择 1 个选项。', 400)
      }
      if (!card.multiSelect && selected.length > 1) {
        throw new WorkbenchError('INVALID_INPUT', '当前收集卡仅支持单选。', 400)
      }
      for (const s of selected) scanText('choice-value', s)
      const normalizedPayload = card.multiSelect ? { selected } : { selected: selected[0] }
      const readableSummary = `已选择：${selected.join('、')}`
      return { normalizedPayload, readableSummary, wireText: this.formatWireText(card, normalizedPayload, readableSummary) }
    }

    if (card.cardType === 'confirm') {
      const action = String(rawValue ?? '').trim()
      if (!action) throw new WorkbenchError('INVALID_INPUT', '请选择确认操作。', 400)
      scanText('confirm-action', action)
      const normalizedPayload = { action }
      const readableSummary = `已确认：${action}`
      return { normalizedPayload, readableSummary, wireText: this.formatWireText(card, normalizedPayload, readableSummary) }
    }

    if (card.cardType === 'draft') {
      const text = typeof rawValue === 'string'
        ? rawValue
        : (rawValue && typeof rawValue === 'object' && typeof (rawValue as Record<string, unknown>).text === 'string'
            ? String((rawValue as Record<string, unknown>).text)
            : '')
      const trimmed = text.trim()
      if (!trimmed) throw new WorkbenchError('INVALID_INPUT', '草稿内容不能为空。', 400)
      if (trimmed.length > 16 * 1024) throw new WorkbenchError('INVALID_INPUT', '草稿内容超过 16 KiB 上限。', 400)
      scanText('draft-text', trimmed)
      const normalizedPayload = { text: trimmed }
      const firstLine = trimmed.split(/\r?\n/)[0]?.slice(0, 80) ?? ''
      const readableSummary = `已回传可编辑草稿（${trimmed.length} 字）：${firstLine}${trimmed.length > 80 ? '…' : ''}`
      return { normalizedPayload, readableSummary, wireText: this.formatWireText(card, normalizedPayload, readableSummary) }
    }

    if (card.cardType !== 'form' || !card.fields?.length) {
      throw new WorkbenchError('INVALID_INPUT', '收集卡缺少可填写的字段，请返回原话题核对。', 400)
    }
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new WorkbenchError('INVALID_INPUT', '短表单提交值必须为字段键值对象。', 400)
    }
    const obj = rawValue as Record<string, unknown>
    const normalized: Record<string, string> = {}
    const parts: string[] = []
    for (const field of card.fields) {
      const val = typeof obj[field.id] === 'string' ? obj[field.id] as string : String(obj[field.id] ?? '')
      const trimmed = val.trim()
      if (field.required && !trimmed) {
        throw new WorkbenchError('INVALID_INPUT', `请填写必填字段「${field.label}」。`, 400)
      }
      if (trimmed) {
        if (field.type === 'date' && !isValidIsoDate(trimmed)) {
          throw new WorkbenchError('INVALID_INPUT', `日期字段「${field.label}」格式须为有效的 YYYY-MM-DD。`, 400)
        }
        if (field.type === 'select' && field.options?.length && !field.options.includes(trimmed)) {
          throw new WorkbenchError('INVALID_INPUT', `下拉字段「${field.label}」的值不在合法选项内。`, 400)
        }
        scanText(`form-field-${field.id}`, trimmed)
        normalized[field.id] = trimmed
        parts.push(`${field.label}：${trimmed}`)
      }
    }
    const readableSummary = parts.length ? parts.join('；') : '已提交表单'
    return { normalizedPayload: normalized, readableSummary, wireText: this.formatWireText(card, normalized, readableSummary) }
  }

  private formatWireText(card: StoredStructuredInputCard, payload: unknown, summary: string): string {
    return `${summary}\n\n[structured_input_json]\n${JSON.stringify({ cardId: card.id, cardType: card.cardType, action: 'answered', payload,
      key: card.interaction?.key, purpose: card.interaction?.purpose, revision: card.revision, prototypeIssue: card.prototypeIssue })}`
  }
}
