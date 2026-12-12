import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  confirmConversationHandoff,
  discardConversationHandoff,
  generateConversationHandoff,
  getConversationHandoff,
  reconcileHandoff,
  stopConversationHandoff,
  type BotConversationView,
  type BotHandoffDraft,
  type BotHandoffSections,
  type HandoffReview,
} from '@/services/workbench-bots'

interface Receipt {
  draftId: string
  confirmationId: string
  expectedRevision: number
}

export function useHandoffReview(
  props: { targetId?: string; view: BotConversationView; active: boolean; saveDraft: (id: string) => Promise<boolean> },
  refresh: () => void,
  opened: (id: string) => void,
) {
  const cid = props.view.conversation.id
  const storageKey = 'bot-handoff-receipt/' + cid
  const pending = shallowRef<Receipt>()
  const draft = shallowRef<BotHandoffDraft | null>()
  const sections = ref<BotHandoffSections>({
    goalAndStage: '',
    confirmedDecisions: '',
    filesAndState: '',
    excludedAttempts: '',
    pendingConstraints: '',
    nextSteps: '',
  })
  const review = shallowRef<HandoffReview['kind']>()
  const note = shallowRef('')
  const error = shallowRef('')
  const notice = shallowRef('')
  const busy = shallowRef(false)
  const generating = shallowRef(false)
  const blocked = computed(
    () => !!props.view.contextSession?.invalidatedNeedsFresh || draft.value?.status === 'handoffStaleBlocked',
  )
  const ready = computed(() => draft.value?.status === 'handoffReady' && !blocked.value)
  const drafting = computed(() => generating.value || draft.value?.status === 'handoffDrafting')
  const needsNote = computed(() => review.value === 'resolved' || review.value === 'excluded')
  const disabled = computed(
    () => busy.value || props.active || !!pending.value || blocked.value || props.view.conversation.archived,
  )
  let alive = true
  let timer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => {
    alive = false
    clearTimeout(timer)
  })

  function remember(value?: Receipt) {
    pending.value = value
    try {
      if (value) localStorage.setItem(storageKey, JSON.stringify(value))
      else localStorage.removeItem(storageKey)
    } catch {
      /* no message content is stored; current view still holds the request id */
    }
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if (saved?.draftId && saved.confirmationId && Number.isSafeInteger(saved.expectedRevision)) pending.value = saved
  } catch {
    /* no saved receipt */
  }

  function sync(next?: BotHandoffDraft | null) {
    if (next?.id && draft.value?.id === next.id && draft.value.revision > next.revision) return
    if (next?.id !== draft.value?.id || (next?.status === 'handoffReady' && !ready.value) || blocked.value) {
      if (next?.sections && !blocked.value) sections.value = { ...next.sections }
      else for (const key of Object.keys(sections.value) as Array<keyof BotHandoffSections>) sections.value[key] = ''
      review.value = undefined
      note.value = ''
    }
    draft.value = next
  }
  watch(
    () => props.view.handoffDraft,
    (next) => sync(next),
    { immediate: true },
  )
  watch(blocked, (value) => {
    if (value) {
      sync(props.view.handoffDraft)
      remember()
      error.value = ''
      notice.value = ''
    }
  })
  watch(
    sections,
    () => {
      review.value = undefined
      note.value = ''
    },
    { deep: true, flush: 'sync' },
  )

  async function generate(manual: boolean, matterId?: string | null) {
    if (!props.targetId || disabled.value || drafting.value) return
    generating.value = true
    notice.value = error.value = ''
    // The POST stays open until the host finishes. Lookup only discovers the job to stop it.
    const discover = async () => {
      if (!alive || !generating.value || draft.value?.status === 'handoffDrafting') return
      try {
        const result = await getConversationHandoff(cid)
        if (generating.value && result.draft?.status === 'handoffDrafting') sync(result.draft)
      } catch {
        /* the pending POST reports failure */
      }
      if (alive && generating.value) timer = setTimeout(discover, 1200)
    }
    if (!manual) timer = setTimeout(discover, 250)
    try {
      const result = await generateConversationHandoff(cid, { manual, matterId, assistantId: props.targetId })
      if (!alive || blocked.value || !generating.value) return
      sync(result.draft)
      refresh()
    } catch (cause) {
      if (alive && generating.value && !blocked.value) {
        error.value = errorMessage(cause)
        if (draft.value?.status === 'handoffDrafting') sync(null)
        refresh()
      }
    } finally {
      generating.value = false
      clearTimeout(timer)
    }
  }

  async function run(action: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    notice.value = error.value = ''
    try {
      await action()
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally {
      busy.value = false
    }
  }

  function stop() {
    const id = draft.value?.id
    if (!id || draft.value?.status !== 'handoffDrafting') return
    return run(async () => {
      const result = await stopConversationHandoff(id)
      generating.value = false
      sync(result.draft)
      notice.value = result.stalledNotice || '已停止整理，原话题和未发输入均保留。'
      refresh()
    })
  }
  function discard() {
    const id = draft.value?.id
    if (!id || disabled.value) return
    return run(async () => {
      await discardConversationHandoff(id)
      sync(null)
      notice.value = '已放弃交接，原话题和未发输入均保留。'
      refresh()
    })
  }

  function confirm() {
    const current = draft.value
    if (
      !current ||
      !ready.value ||
      disabled.value ||
      !review.value ||
      !props.targetId ||
      (current.targetAssistantId && current.targetAssistantId !== props.targetId)
    )
      return
    const decision: HandoffReview = { kind: review.value, note: needsNote.value ? note.value.trim() : undefined }
    if (needsNote.value && !decision.note) return
    const payload = { ...sections.value }
    if (decision.note) {
      const label = decision.kind === 'excluded' ? '本次排除，不执行' : '核对后采用'
      payload.pendingConstraints = [payload.pendingConstraints.trim(), label + ' · ' + decision.note]
        .filter(Boolean)
        .join('\n')
    }
    return run(async () => {
      if (!(await props.saveDraft(cid))) throw new Error('未发输入尚未保存，请返回原话题核对后再确认。')
      if (!alive || !ready.value || blocked.value || props.active || current.revision !== draft.value?.revision) return
      const request = {
        draftId: current.id,
        confirmationId: crypto.randomUUID().replaceAll('-', ''),
        expectedRevision: current.revision,
      }
      remember(request)
      try {
        const result = await confirmConversationHandoff(current.id, {
          confirmationId: request.confirmationId,
          expectedRevision: request.expectedRevision,
          sections: payload,
          review: decision,
        })
        remember()
        if (alive) opened(result.conversation.id)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) {
          remember()
          throw cause
        }
        notice.value = '未收到确认回执，请核对原请求。'
      }
    })
  }
  function reconcile() {
    const request = pending.value
    if (!request) return
    return run(async () => {
      const result = await reconcileHandoff(request.draftId, request)
      remember()
      if (result.accepted && result.conversationId) {
        if (alive) opened(result.conversationId)
      } else {
        const latest = await getConversationHandoff(cid)
        sync(latest.draft)
        notice.value = '已核实原请求未受理，请检查最新状态后再决定是否确认。'
        refresh()
      }
    })
  }
  return {
    ready,
    blocked,
    drafting,
    draft,
    sections,
    review,
    note,
    needsNote,
    error,
    notice,
    busy,
    disabled,
    pending,
    generate,
    confirm,
    reconcile,
    stop,
    discard,
  }
}
