import { computed, onScopeDispose, reactive, shallowRef, watch } from 'vue'
import { directoryGeneration } from '@/hooks/useWorkbenchReads'
import { inputPreferences, preferencesReady, sendKey } from '@/services/composer-preferences'
import { writeRestriction } from '@yss/protocol/contracts/bot-matter-control'
import { guideRecipient } from '@yss/protocol/bot-guidance'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { guideBotTurn, type TurnGuide } from '@/services/workbench-bots'
import type { useBots } from './useBots'

interface Submission {
  job: string
  key: string
  writer?: string
  changes: number
  request: TurnGuide & { composerDraftVersion: number }
}

export function useTurnSupplement(state: ReturnType<typeof useBots>, blocked: () => boolean,
  refreshQueue: () => void, linked: () => boolean) {
  const { active, selected, view, editor, channelOwner, channelRoster } = state
  // The one-shot choice belongs to this conversation and run, even across a tab switch.
  type Mode = 'steer' | 'queue' | 'interrupt'
  const choices = reactive<Record<string, { job: string; mode: Mode }>>({})
  const choiceKey = (id: string) => 'yss.bot.queue-once.' + id
  function choose(id: string, job: string, mode?: Mode) {
    if (mode) choices[id] = { job, mode }
    else if (choices[id]?.job === job) delete choices[id]
    try {
      if (mode) sessionStorage.setItem(choiceKey(id), job + ':' + mode)
      else if (sessionStorage.getItem(choiceKey(id))?.split(':')[0] === job) sessionStorage.removeItem(choiceKey(id))
    } catch { /* The in-memory choice remains tied to its run. */ }
  }
  function setMode(mode: Mode) {
    if (active.value) choose(selected.value, active.value.id, mode)
  }
  const mode = computed<Mode>(() => {
    const choice = choices[selected.value]
    if (choice && choice.job === active.value?.id) return choice.mode
    return inputPreferences.value.append ? 'steer' : 'queue'
  })
  const sending = reactive(new Set<string>())
  const pending = reactive<Record<string, Submission[]>>({})
  const notices = reactive<Record<string, string>>({})
  const storageKey = (id: string) => 'yss.bot.supplement.' + id
  // Resolve the current run or matching text first. An inconclusive receipt from
  // an earlier run must not prevent a different submission to a later one.
  const control = computed(() => !!active.value && !!writeRestriction(editor.value?.text ?? ''))
  const blockingReceipt = computed(() => {
    const items = pending[selected.value]
    return items?.find(item => item.request.text === editor.value?.text.trim()) ??
      items?.find(item => item.job === active.value?.id && !channelOwner.value && !control.value)
  })
  const checking = computed(() => blockingReceipt.value ?? pending[selected.value]?.[0])
  const blocksSend = computed(() => !!blockingReceipt.value)
  const busy = computed(() => sending.has(selected.value))
  const notice = computed(() => notices[selected.value])
  const waiting = computed(() => active.value?.status === 'waitingInput' || state.inputPending.value)
  const dshQueue = computed(() => dshWorkbenchView.value && state.catalog.value?.capabilities?.dshQueue &&
    !channelOwner.value && active.value?.bot.runtime.host === 'dsh' && !view.value?.conversation.delegationIsolated)
  const running = computed(() => !!active.value && active.value.status !== 'stopping' &&
    (!dshWorkbenchView.value || dshQueue.value) && !dshReadOnlyView.value &&
    (!channelOwner.value || (channelRoster.canManage && !channelRoster.summaryOnly)))
  const assistant = computed(() => active.value?.bot.assistantName ?? '当前助手')
  const multiple = computed(() => !!channelOwner.value && !control.value && (editor.value?.recipientIds.length ?? 0) > 1)
  const target = computed(() => {
    const original = active.value?.bot.assistantId
    const draft = editor.value
    if (!draft || !channelOwner.value || !original || control.value) return original
    const members = state.catalog.value?.catalog.assistants.filter(a =>
      !a.archived && channelOwner.value?.settings.memberIds.includes(a.id)) ?? []
    if (multiple.value) return state.intent.value.independent || state.intent.value.mode === 'coordinate'
      ? state.recipient.value?.id : undefined
    return guideRecipient(draft.text, members.map(a => ({ id: a.id, name: a.settings.name })), original,
      draft.recipientIds[0] || draft.assistantId || undefined) ?? undefined
  })
  const recipient = computed(() => multiple.value ? editor.value!.recipientIds.map(state.memberName).join('、') :
    target.value && channelOwner.value ? state.memberName(target.value) : assistant.value)
  const other = computed(() => target.value !== active.value?.bot.assistantId)
  const materials = computed(() => !!(editor.value?.reference || editor.value?.images?.length ||
    editor.value?.composerReferences?.length || editor.value?.expectedDelivery?.some(v => v.trim())))
  const unsupported = computed(() => active.value?.turnInput === 'unsupported')
  const interrupt = computed(() => !dshWorkbenchView.value && !multiple.value && !active.value?.bot.consultation && !control.value && mode.value === 'interrupt')
  const pendingRun = computed(() => !!channelOwner.value && !!pending[selected.value]?.some(i => i.job === active.value?.id))
  const queueOnly = computed(() => !!dshQueue.value || unsupported.value || waiting.value || multiple.value || materials.value || other.value ||
    !!active.value?.bot.consultation || pendingRun.value)
  const queue = computed(() => !control.value && !interrupt.value && (queueOnly.value || mode.value === 'queue'))
  const action = computed<TurnGuide['mode']>(() => interrupt.value ? 'interrupt' : queue.value ? 'queue' : 'steer')
  const label = computed(() => control.value ? '立即停写' : interrupt.value ? '中止并发送' :
    queue.value ? (unsupported.value || dshQueue.value ? '排队待确认' : '排队发送') : '追加给 ' + assistant.value)
  // /guide resolves a textual @ independently of the ordinary channel route.
  // Use this same decision for the review, the interrupt dialog and the request.
  const destination = computed(() => {
    const job = active.value
    if (!job) return
    const id = target.value
    const ids = multiple.value ? [...editor.value!.recipientIds] : []
    const caps = channelRoster.capabilities
    const members = id ? [...new Set([id, ...ids])] : []
    const scope = members.map(member => {
      const cap = caps.find(row => row.assistantId === member)
      return [member, cap?.deliveryTag, cap?.projectId, cap?.permission, cap?.blocked,
        state.catalog.value?.catalog.assistants.find(a => a.id === member)?.version]
    })
    const cap = caps.find(row => row.assistantId === id)
    const mode = action.value
    return {
      job: job.id, mode, target: id, scope, waiting: waiting.value,
      action: control.value ? '立即停写' : interrupt.value ? '中止并发送' : queue.value ? '排队发送' : '立即追加',
      recipient: !id ? '接收人待核对' : multiple.value && !ids.includes(id)
        ? state.memberName(id) + ' 协调 · ' + recipient.value : recipient.value,
      project: (cap ? cap.projectName || cap.projectId : job.bot.checkout?.name) || '仅本次材料',
    }
  })
  const reason = computed(() => {
    const job = active.value
    const draft = editor.value
    if (state.submissionBlocked.value || state.routeChanged.value) return '发送范围已变化，请先核对。'
    if (dshQueue.value && control.value) return '需要停写时请停止本轮，排队内容不会中断当前任务。'
    if (linked() && !control.value) return '请在原消息继续，或解除关联后独立发送。'
    if (!preferencesReady.value) return '请先核对输入与发送设置。'
    if (!job || !draft || !running.value || blocked() || state.switchingTo.value || state.hasReceipt.value || draft.reviewDraft)
      return '当前无法发送，请核对原轮状态或处理上方卡片。'
    if (['human_handoff', 'browser_handoff'].includes(String(job.bot.guiApproval?.kind)))
      return '人工接管中，请在原卡处理。草稿已保留。'
    if (!waiting.value && (job.status !== 'running' || job.turnInput === 'blocked' && !job.bot.consultation))
      return job.turnInputReason || '当前无法追加，草稿已保留。'
    if (/^\/learn(?:\s|$)/i.test(draft.text.trim())) return '请在本轮结束后使用 /learn。'
    if (draft.prepared || draft.previewOnly || draft.newMatter || draft.replyMatterId ||
        draft.continuation || draft.intakeId || state.sharedAnswers.value.length || state.channelProject.value)
      return '已保留原任务关联和材料，请在原消息继续，或解除关联后独立发送。'
    if (!target.value || draft.needsRecipient || state.invalidRecipients.value.length) return '请核对接手成员，当前消息不会广播。'
    if (materials.value && interrupt.value) return '改向仅支持纯文字。请改选排队以保留全部材料。'
    if (draft.text.trim().length > (queue.value ? 32768 : 2000))
      return queue.value ? '待发送消息过长，请缩短后再排队。' : '补充最多 2000 字，请缩短后发送。'
    if (state.hasTask.value && !queue.value && !interrupt.value && !control.value && (!job.turnInput || job.turnInput === 'starting'))
      return '正在核对本轮接收能力，草稿已保留。'
    return ''
  })
  const hint = computed(() => reason.value || (control.value ? '立即限制原轮后续写入，不会回滚已完成的操作。' :
    interrupt.value ? '提交后需确认中止并交给 ' + recipient.value + '。' :
    waiting.value ? '请在原卡答复或审批。新消息只排队，不会批准操作。' :
    unsupported.value ? '本轮不支持追加，按 ' + sendKey.value + ' 排队，等待确认发送给 ' + recipient.value + '。' :
    queueOnly.value ? '单独排队给 ' + recipient.value + '，保留完整消息，等待确认。' : ''))
  const disabled = computed(() => busy.value || blocksSend.value || !!reason.value || !state.hasTask.value)
  const allowOnce = computed(() => queue.value && !queueOnly.value && !active.value?.bot.fromQueuedNote &&
    active.value?.turnInput === 'ready' && !reason.value && !!editor.value?.text.trim() && editor.value.text.trim().length <= 2000)
  const once = shallowRef(false)
  const confirmation = shallowRef<{ prompt: string; text: string; recipient: string; waiting: boolean }>()
  let revision = 0
  onScopeDispose(() => { revision++ })
  watch([selected, editor, state.draftKey, linked, () => directoryGeneration.value, () => expired.value,
    () => dshReadOnlyView.value, () => dshWorkbenchView.value, () => state.switchingTo.value,
    () => editor.value?.changes, () => active.value?.status, () => JSON.stringify(destination.value),
    () => state.submissionBlocked.value, state.routeChanged], () => {
    revision++
    once.value = false
    confirmation.value = undefined
  }, { flush: 'sync' })
  watch([selected, () => active.value?.id], ([id, job]) => {
    if (!id || !job || dshReadOnlyView.value) return
    try {
      const saved = sessionStorage.getItem(choiceKey(id))
      const [run, action = 'queue'] = saved?.split(':') ?? []
      if (run === job && (action === 'steer' || action === 'queue' || action === 'interrupt'))
        choices[id] = { job, mode: action }
      else if (run) choose(id, run)
    } catch { /* The run ID still prevents carrying a choice into the next turn. */ }
  }, { immediate: true })
  watch(selected, id => {
    if (!id || pending[id] || dshReadOnlyView.value) return
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(id)) ?? 'null')
      // Earlier sessions stored just one outstanding submission.
      const items = (Array.isArray(saved) ? saved : [saved]).filter(item =>
        item?.request?.requestId && typeof item.request.text === 'string' && item.job && item.key === id)
      if (items.length) pending[id] = items
    } catch { /* Server receipts remain available after a reload. */ }
  }, { immediate: true })
  watch(() => editor.value?.text, value => { if (value && !busy.value && !blocksSend.value) delete notices[selected.value] })

  // Job events also arrive as lightweight status snapshots. Refresh the full
  // conversation only while capability negotiation or consumption is outstanding.
  watch(() => {
    const job = active.value
    if (running.value && job?.status === 'running' && (!job.turnInput || job.turnInput === 'starting' ||
        job.supplements?.some(s => s.status === 'unknown' || s.status === 'accepted'))) return job.id
  }, (jobId, _, cleanup) => {
    if (!jobId) return
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const refresh = async () => {
      if (stopped || active.value?.id !== jobId || expired.value) return
      if (!busy.value) await state.open(selected.value)
      if (!stopped) timer = setTimeout(refresh, 1500)
    }
    timer = setTimeout(refresh, 700)
    cleanup(() => { stopped = true; clearTimeout(timer) })
  }, { immediate: true })

  function remember(id: string, submission: Submission, resolved = false) {
    const items = (pending[id] ?? []).filter(item => item.request.requestId !== submission.request.requestId)
    if (!resolved) items.push(submission)
    if (items.length) pending[id] = items
    else delete pending[id]
    try {
      if (items.length) sessionStorage.setItem(storageKey(id), JSON.stringify(items))
      else sessionStorage.removeItem(storageKey(id))
    } catch { /* The in-memory entry still prevents resubmission. */ }
  }

  async function send(lookup = false, confirmed = false) {
    const id = selected.value
    if (!id || sending.has(id) || expired.value || dshReadOnlyView.value) return
    let item = lookup ? checking.value : undefined
    if (lookup ? !item : disabled.value) return
    if (!lookup && interrupt.value) {
      if (!confirmed) {
        confirmation.value = { prompt: active.value!.bot.prompt, text: editor.value!.text,
          recipient: recipient.value, waiting: waiting.value }
        return
      }
      if (!confirmation.value) return
      confirmation.value = undefined
    } else if (confirmed) return
    sending.add(id)
    delete notices[id]
    try {
      if (!item) {
        const job = active.value
        const draft = editor.value
        if (!job || !draft || reason.value || !state.hasTask.value) return
        const changes = draft.changes
        const key = state.draftKey.value
        const plan = destination.value
        if (!plan?.target) return
        const { mode, target: assistantId } = plan
        const before = revision
        const consent = allowOnce.value && once.value
        const status = job.status
        if (!await state.saveDraft(id) || selected.value !== id || active.value?.id !== job.id ||
          expired.value || revision !== before || view.value?.conversation.id !== id || blocksSend.value ||
          reason.value || editor.value !== draft || changes !== draft.changes || draft.saved !== changes ||
          key !== state.draftKey.value || status !== active.value.status || consent !== (allowOnce.value && once.value)) {
          notices[id] = '原轮、草稿或接收状态已变化，请核对后再发送。'
          return
        }
        const request = { requestId: crypto.randomUUID(), mode, text: draft.text.trim(),
          assistantId, composerDraftVersion: draft.version, ...(consent && { continueOnce: true as const }),
          ...(mode === 'interrupt' && plan.waiting && { confirmAbortWaiting: true }),
          expectedConversationVersion: view.value?.conversation.version } as const
        item = { job: job.id, key, writer: draft.slot?.storageKey, changes, request }
        remember(id, item)
      }
      const result = await guideBotTurn(id, item.job, item.request, lookup)
      remember(id, item, true)
      state.acknowledgeSupplement(item.key, item.request.composerDraftVersion, item.changes, result.clearedDraftVersion, item.writer)
      choose(id, item.job)
      if (item.request.mode === 'interrupt' || result.delivered === 'write_restricted') notices[id] = result.message
      if (selected.value === id) once.value = false
      if (selected.value === id) {
        refreshQueue()
        await state.open(id)
      }
    } catch (cause) {
      if (cause instanceof ApiError && ((cause.status >= 400 && cause.status < 500 && cause.status !== 408 &&
          String(cause.context.uncertain) !== 'true') || (!lookup && String(cause.context.preserveDraft) === 'true'))) {
        if (item) remember(id, item, true)
        notices[id] = errorMessage(cause) + (item && editor.value?.text.trim() !== item.request.text ? ' 未发送的原文：' + item.request.text : '')
      } else if (!item) notices[id] = errorMessage(cause)
    } finally { sending.delete(id) }
  }

  return { destination, multiple, confirmation, once, allowOnce, queueOnly, control, running, checking, blocksSend, busy, notice, queue, interrupt, setMode, unsupported, label, hint, disabled, send }
}
