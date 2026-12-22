import type { HandoffProgress, HandoffMode, HandoffRequest } from '@yss/protocol/contracts/bot-handoff'
import { newOperation, useHandoffEditor } from './useHandoffEditor'
import { handoffForm } from './handoff-form'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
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
  startHandoff,
  readHandoffOperation,
  type HandoffOperation,
} from '@/services/workbench-bots'

interface Receipt {
  draftId: string
  confirmationId: string
  expectedRevision: number
}

export function useHandoffReview(
  props: { targetId?: string; view: BotConversationView; active: boolean; saveDraft: (id: string) => Promise<boolean> },
  refresh: (draft?: BotHandoffDraft | null) => void,
  opened: (id: string) => void,
) {
  const cid = props.view.conversation.id
  const storageKey = 'bot-handoff-receipt/' + cid
  const pending = shallowRef<Receipt>()
  const draft = shallowRef<BotHandoffDraft | null>()
  const editor = useHandoffEditor()
  let clickAt = 0
  let editableAt = -1
  function measure(stage: string, token: number) {
    if (!clickAt || !valid(token)) return
    const start = clickAt
    const id = progress.value?.operationId
    requestAnimationFrame(() => {
      if (!valid(token) || !document.querySelector('[data-a2ui-surface="handoff"]')) return
      if (stage === 'editable') {
        if (editableAt === start || !document.querySelector('#handoff-nextSteps:enabled')) return
        editableAt = start
      }
      const name = 'handoff.' + stage
      performance.clearMeasures(name)
      performance.measure(name, { start, detail: { operationId: id } })
    })
  }
  const { sections, outcome, rule, remark, note } = editor
  const error = shallowRef('')
  const notice = shallowRef('')
  const busy = shallowRef(false)
  const generating = shallowRef(false)
  const v2 = shallowRef(false)
  const progressive = shallowRef(false)
  const checked = shallowRef(false)
  const reusable = shallowRef(false)
  const confirmedId = shallowRef('')
  const progress = shallowRef<HandoffProgress>()
  const operationKey = 'bot-handoff-operation/' + cid
  const phase = computed(
    () =>
      ({
        preparing: '正在准备整理材料',
        waiting: '等待模型回复',
        writing: '正在生成摘要',
        checking: '正在核对结果',
        ready: '摘要已就绪',
        stopped: '已停止',
        failed: '未完成',
      })[progress.value?.phase ?? 'preparing'],
  )
  const blocked = computed(
    () => !!props.view.contextSession?.invalidatedNeedsFresh || draft.value?.status === 'handoffStaleBlocked',
  )
  const ready = computed(() => draft.value?.status === 'handoffReady' && !blocked.value)
  const drafting = computed(() => generating.value || draft.value?.status === 'handoffDrafting')
  const completing = computed(() => ready.value && progress.value?.progressive === true &&
    progress.value.draftId === draft.value?.id && drafting.value)
  const form = computed(() =>
    handoffForm(
      sections.value,
      draft.value?.coverage,
      remark.value,
      rule.value,
      outcome.value,
      note.value,
      draft.value?.sections.confirmedDecisions,
    ),
  )
  const disabled = computed(
    () =>
      busy.value ||
      props.active ||
      !!pending.value ||
      blocked.value ||
      props.view.conversation.archived ||
      !checked.value ||
      editor.loading.value,
  )
  let alive = true
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let reader: AbortController | undefined
  function nextEpoch() {
    clearTimeout(timer)
    reader?.abort()
    reader = undefined
    return ++epoch
  }
  onScopeDispose(() => {
    alive = false
    nextEpoch()
  })
  function valid(token: number) {
    return alive && epoch === token && !blocked.value
  }
  function rememberOperation(id?: string) {
    try {
      if (id) localStorage.setItem(operationKey, id)
      else localStorage.removeItem(operationKey)
    } catch {
      /* only an opaque reference is retained */
    }
  }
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
    const old = draft.value
    if (props.view.contextSession?.invalidatedNeedsFresh) next = null
    if (
      old &&
      next &&
      next.status !== 'handoffStaleBlocked' &&
      (old.id === next.id ? old.revision > next.revision : old.updatedAt > next.updatedAt)
    )
      return
    const editable = next != null && ['handoffReady', 'handoffStaleRegular'].includes(next.status)
    const same = editable && old && old.id === next?.id && ['handoffReady', 'handoffStaleRegular'].includes(old.status)
    if (!same) editor.reset(editable ? (next ?? undefined) : undefined)
    draft.value = next
    if (next && editable && !pending.value && v2.value && (!same || editor.snapshot.value?.baseRevision !== next.revision))
      return editor.load(next)
  }

  // A lost or delayed POST receipt must not stall the panel. The fallback
  // only reads the original operation. The first response wins.
  async function submit(request: HandoffRequest, token: number) {
    const probe = new AbortController()
    reader = probe
    let retry: ReturnType<typeof setTimeout> | undefined
    const recovery = new Promise<HandoffOperation>((resolve) => {
      const discover = async () => {
        if (!valid(token) || probe.signal.aborted) return
        try {
          resolve(await readHandoffOperation(cid, request.operationId, undefined, probe.signal))
        } catch {
          if (valid(token) && !probe.signal.aborted) retry = setTimeout(discover, 1000)
        }
      }
      retry = setTimeout(discover, 300)
    })
    try {
      return await Promise.race([startHandoff(cid, request), recovery])
    } finally {
      clearTimeout(retry)
      probe.abort()
      if (reader === probe) reader = undefined
    }
  }

  function track(result: HandoffOperation, token: number, delay = 0) {
    if (!valid(token)) return
    const event = result.progress
    if (progress.value?.operationId === event.operationId && progress.value.stateSeq > event.stateSeq) return
    progress.value = event
    const ended = ['ready', 'failed', 'stopped'].includes(event.phase)
    generating.value = !ended
    if (!ended) rememberOperation(event.operationId)
    const restored = result.draft.status !== 'failed' ? sync(result.draft) : undefined
    if (progressive.value && result.draft.status === 'handoffReady') {
      void Promise.resolve(restored).then(() => {
        if (editor.snapshot.value && !editor.loading.value) measure('editable', token)
      })
    }
    if (ended) {
      clearTimeout(timer)
      rememberOperation()
      if (event.phase !== 'ready') {
        error.value = event.error ?? '整理未完成'
        if (draft.value?.status === 'handoffDrafting') sync(null)
        void reload()
      } else {
        notice.value = ''
        refresh(result.draft)
        if (result.draft.status === 'handoffReady')
          void Promise.resolve(restored).then(() => {
            if (!editor.saveError.value) measure('review', token)
          })
      }
    } else {
      clearTimeout(timer)
      timer = setTimeout(() => void poll(event.operationId, token, 0, event.stateSeq), delay)
    }
  }

  async function poll(id: string, token: number, attempt = 0, after?: number) {
    if (!valid(token)) return
    reader?.abort()
    const current = new AbortController()
    reader = current
    const start = performance.now()
    try {
      const signal = AbortSignal.any([current.signal, AbortSignal.timeout(10000)])
      const result = await readHandoffOperation(cid, id, after, signal)
      if (!valid(token) || current.signal.aborted) return
      notice.value = ''
      // An older server may ignore the sequence and return immediately.
      const unchanged = result.progress.stateSeq === after && performance.now() - start < 500
      track(result, token, unchanged ? 850 : 0)
    } catch (cause) {
      if (!valid(token) || current.signal.aborted) return
      if (cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)) {
        rememberOperation()
        generating.value = false
        error.value = errorMessage(cause)
        void reload()
        return
      }
      notice.value = '连接暂时中断，正在核对原整理请求。'
      timer = setTimeout(() => void poll(id, token, attempt + 1), Math.min(8000, 1000 * 2 ** attempt))
    } finally {
      if (reader === current) reader = undefined
    }
  }

  async function reload(opening?: { factsOnly: boolean; stillOpen: () => boolean }) {
    const openedAt = performance.now()
    if (opening) clickAt = openedAt
    if (blocked.value || !alive) return
    const token = nextEpoch()
    try {
      const state = await getConversationHandoff(cid)
      if (!valid(token)) return
      checked.value = true
      v2.value = !!state.handoffV2
      progressive.value = v2.value && !!state.progressiveDraft
      reusable.value = !!state.reusable
      confirmedId.value = state.confirmedId ?? ''
      const restore =
        state.draft && editor.snapshot.value?.baseRevision === state.draft.revision && draft.value?.id === state.draft.id
      if (state.progress && state.draft) {
        track({ draft: state.draft, progress: state.progress }, token)
        return
      }
      const loaded = sync(state.draft)
      const refreshEditor = restore && state.draft && !pending.value && v2.value && !editor.dirty.value
        ? editor.load(state.draft) : loaded
      if (opening && state.draft?.status === 'handoffReady') void Promise.resolve(refreshEditor).then(() => {
        if (editor.snapshot.value && !editor.loading.value) measure('editable', token)
      })
      generating.value = false
      progress.value = undefined
      if (state.draft?.status === 'handoffDrafting') timer = setTimeout(() => void reload(), 850)
      else if (state.handoffV2) {
        let remembered: string | null = null
        try {
          remembered = localStorage.getItem(operationKey)
        } catch {
          /* no receipt */
        }
        if (remembered) {
          void poll(remembered, token)
          return
        }
        // Only an explicit panel opening may request model work. Refreshes and polls are reads.
        if (opening?.stillOpen() && progressive.value && !disabled.value && props.targetId &&
            !pending.value && (!state.draft || state.draft.status === 'confirmed')) {
          const scopes = new Set(props.view.rounds.map(r => r.bot.matterId ?? null))
          const matter = scopes.values().next().value ?? null
          if (scopes.size === 1 && (!state.draft || (state.draft.targetAssistantId === props.targetId &&
              state.draft.coverage?.matterId === matter))) {
            await generate(opening.factsOnly ? 'facts' : state.reusable ? 'reuse' : 'auto', matter, openedAt)
          }
        }
      }
    } catch (cause) {
      if (valid(token)) {
        error.value = errorMessage(cause)
        if (cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)) {
          generating.value = false
          editor.reset()
          checked.value = false
        } else timer = setTimeout(() => void reload(), 2500)
      }
    }
  }

  watch(
    () => props.view.handoffDraft,
    (next) => {
      if (next?.status === 'handoffStaleBlocked' || props.view.contextSession?.invalidatedNeedsFresh) sync(next)
      else if (!generating.value || (next?.id === draft.value?.id && next?.status === 'handoffStaleRegular')) sync(next)
      if (!generating.value && next?.status === 'handoffDrafting') void reload()
      else if (
        generating.value &&
        progress.value &&
        next?.id === progress.value.draftId &&
        next.status === 'handoffReady' &&
        next.revision > (draft.value?.revision ?? 0)
      ) {
        clearTimeout(timer)
        void poll(progress.value.operationId, epoch)
      }
    },
    { immediate: true },
  )
  watch(
    blocked,
    (value) => {
      if (value) {
        nextEpoch()
        editor.reset()
        remember()
        rememberOperation()
        generating.value = false
        error.value = notice.value = ''
      }
    },
    { immediate: true },
  )
  // Do not clear a failure merely because a late server snapshot re-rendered the form.
  watch(editor.dirty, (changed) => {
    if (changed) error.value = ''
  })

  async function generate(mode: HandoffMode, matterId?: string | null, startedAt = performance.now()) {
    if (!props.targetId || disabled.value || drafting.value || editor.hasConflicts.value) return
    const token = nextEpoch()
    clickAt = startedAt
    measure('feedback', token)
    generating.value = true
    notice.value = error.value = ''
    progress.value = undefined
    const current = draft.value
    const assistantId = props.targetId
    if (!(await editor.flush()) || !valid(token)) {
      if (valid(token)) generating.value = false
      return
    }
    const operationId = newOperation()
    try {
      if (v2.value) {
        const base =
          current &&
          (mode === 'auto' || mode === 'incremental' ||
            mode === 'reuse' ||
            current.status === 'handoffStaleRegular' ||
            current.status === 'handoffReady')
        rememberOperation(operationId)
        const result = await submit({
          operationId,
          mode,
          matterId,
          assistantId,
          ...(base ? { baseDraftId: current.id, expectedRevision: current.revision } : {}),
        }, token)
        track(result, token)
      } else {
        const discover = async () => {
          if (!valid(token) || !generating.value) return
          try {
            const result = await getConversationHandoff(cid)
            if (!valid(token) || !generating.value) return
            if (result.draft?.status === 'handoffDrafting') sync(result.draft)
            if (result.draft?.status === 'handoffReady') {
              generating.value = false
              nextEpoch()
              sync(result.draft)
              refresh(result.draft)
              return
            }
          } catch {
            /* legacy POST reports the error */
          }
          if (valid(token)) timer = setTimeout(discover, 850)
        }
        timer = setTimeout(discover, 250)
        const result = await generateConversationHandoff(cid, { manual: mode === 'facts', matterId, assistantId })
        if (!valid(token)) return
        clearTimeout(timer)
        generating.value = false
        sync(result.draft)
        refresh(result.draft)
      }
    } catch (cause) {
      if (!valid(token)) return
      if (
        v2.value &&
        (!(cause instanceof ApiError) || cause.status < 400 || cause.status >= 500 || cause.context.uncertain)
      ) {
        notice.value = '正在核对原整理请求。'
        void poll(operationId, token)
        return
      }
      rememberOperation()
      generating.value = false
      error.value = errorMessage(cause)
      void reload()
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
    if (!id || !drafting.value || (!progress.value && draft.value?.status !== 'handoffDrafting')) return
    return run(async () => {
      const token = nextEpoch()
      let result
      try {
        result = await stopConversationHandoff(id, progress.value?.operationId)
      } catch (cause) {
        void reload()
        throw cause
      }
      if (!valid(token)) return
      progress.value = undefined
      rememberOperation()
      generating.value = false
      sync(result.draft)
      refresh(result.draft.status === 'failed' ? null : result.draft)
      notice.value = result.stalledNotice || '已停止整理，原话题和未发输入均保留。'
      void reload()
    })
  }
  function discard() {
    const id = draft.value?.id
    if (!id || disabled.value || drafting.value) return
    return run(async () => {
      if (!(await editor.flush()) && !editor.saveError.value) return
      await discardConversationHandoff(
        id,
        v2.value
          ? { expectedRevision: draft.value?.revision, expectedEditRevision: editor.snapshot.value?.editRevision ?? 0 }
          : undefined,
      )
      nextEpoch()
      sync(null)
      notice.value = '已放弃交接，原话题和未发输入均保留。'
      refresh(null)
      void reload()
    })
  }

  function confirm() {
    const current = draft.value
    if (
      !current ||
      !ready.value ||
      (drafting.value && !completing.value) ||
      editor.hasConflicts.value ||
      disabled.value ||
      form.value.issue ||
      !props.targetId ||
      (current.targetAssistantId && current.targetAssistantId !== props.targetId)
    )
      return
    const { sections: payload, review: decision } = form.value
    const target = props.targetId
    return run(async () => {
      if (!(await editor.flush()) || editor.hasConflicts.value || form.value.issue) return
      if (v2.value && editor.snapshot.value?.baseRevision !== current.revision) throw new Error('请重新打开交接稿核对版本。')
      if (!(await props.saveDraft(cid))) throw new Error('未发输入尚未保存，请返回原话题核对后再确认。')
      if (
        !alive ||
        !ready.value ||
        blocked.value ||
        props.active ||
        props.view.conversation.archived ||
        target !== props.targetId ||
        current.id !== draft.value?.id ||
        current.revision !== draft.value?.revision
      )
        return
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
          ...(v2.value
            ? { expectedEditRevision: editor.snapshot.value?.editRevision }
            : { sections: payload, review: decision }),
        })
        remember()
        rememberOperation()
        nextEpoch()
        generating.value = false
        if (alive && !blocked.value) opened(result.conversation.id)
      } catch (cause) {
        if (
          cause instanceof ApiError &&
          cause.status >= 400 &&
          cause.status < 500 &&
          cause.status !== 408 &&
          !cause.context.uncertain
        ) {
          remember()
          if (cause.status === 403 || cause.status === 409) void reload()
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
        remember()
        sync(latest.draft)
        notice.value = '已核实原请求未受理，请检查最新状态后再决定是否确认。'
        refresh(latest.draft)
      }
    })
  }
  return {
    ...editor,
    reload,
    progress,
    phase,
    reusable,
    confirmedId,
    v2,
    checked,
    ready,
    blocked,
    drafting,
    completing,
    progressive,
    draft,
    form,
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
