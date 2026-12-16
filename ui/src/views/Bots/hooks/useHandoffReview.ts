import { handoffForm } from './handoff-form'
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
  const outcome = shallowRef<'resolved' | 'excluded'>('resolved')
  const rule = shallowRef<'mask' | 'omit'>('mask')
  const remark = shallowRef('')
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
  const form = computed(() => handoffForm(sections.value, draft.value?.coverage, remark.value, rule.value, outcome.value, note.value, draft.value?.sections.confirmedDecisions))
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
    if (props.view.contextSession?.invalidatedNeedsFresh) next = null
    else if (next?.id && draft.value?.id === next.id && next.status !== 'handoffStaleBlocked' &&
        draft.value.revision > next.revision) return
    if (next?.id !== draft.value?.id || next?.status !== draft.value?.status || blocked.value ||
        (next?.revision !== draft.value?.revision && (next?.sourceDigest !== draft.value?.sourceDigest ||
          JSON.stringify(next?.sections) !== JSON.stringify(draft.value?.sections) ||
          JSON.stringify(next?.coverage) !== JSON.stringify(draft.value?.coverage)))) {
      if (next?.sections && next.status === 'handoffReady' && !props.view.contextSession?.invalidatedNeedsFresh) sections.value = { ...next.sections }
      else for (const key of Object.keys(sections.value) as Array<keyof BotHandoffSections>) sections.value[key] = ''
      outcome.value = 'resolved'
      rule.value = 'mask'
      note.value = remark.value = ''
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
      if (props.view.contextSession?.invalidatedNeedsFresh) sync(null)
      remember()
      error.value = ''
      notice.value = ''
    }
  }, { immediate: true })
  watch(form, () => { error.value = '' })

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
      form.value.issue ||
      !props.targetId ||
      (current.targetAssistantId && current.targetAssistantId !== props.targetId)
    )
      return
    const { sections: payload, review: decision } = form.value
    const target = props.targetId
    return run(async () => {
      if (!(await props.saveDraft(cid))) throw new Error('未发输入尚未保存，请返回原话题核对后再确认。')
      if (!alive || !ready.value || blocked.value || props.active || props.view.conversation.archived ||
          target !== props.targetId || current.id !== draft.value?.id || current.revision !== draft.value?.revision) return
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
        if (alive && !blocked.value) opened(result.conversation.id)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 && !cause.context.uncertain) {
          remember()
          if (cause.status === 403 || cause.status === 409) refresh()
          throw cause
        }
        notice.value = '未收到确认回执，请核对原请求。'
      }
    })
  }
  function reconcile() {
    const request = pending.value
    if (!request || blocked.value) return
    return run(async () => {
      const result = await reconcileHandoff(request.draftId, request)
      if (!alive || blocked.value) return
      if (result.accepted) {
        if (!result.conversationId) throw new Error('尚未找到关联话题，请继续核对原请求。')
        remember()
        opened(result.conversationId)
      } else {
        const latest = await getConversationHandoff(cid)
        if (!alive || blocked.value) return
        sync(latest.draft)
        remember()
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
    form,
    rule,
    outcome,
    note,
    remark,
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
