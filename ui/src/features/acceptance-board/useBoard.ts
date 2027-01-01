import { actionable, draftKey } from './decisions'
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { useIntervalFn, useEventListener, useTimeoutFn } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { apiRequest, ApiError, errorMessage, expired } from '@/services/workbench'
import { readSpec, type Reader } from '@/services/spec-reader'
import {
  attemptFinished,
  readBoard,
  changeBoard,
  setChannel,
  type ChannelSettings,
  type BoardAction,
  type BoardCommand,
  type BoardSnapshot,
  type Work,
} from '@/services/acceptance-board'

// One navigation only. Browser history gets an opaque key, never the answers.
let transfer: { id: string; owner: string; task: string; answers: Map<string, string> } | undefined

export function useBoard(team: () => string, active: () => boolean, recordOnly = false,
  project: () => string | undefined = () => undefined) {
  const data = shallowRef<BoardSnapshot>()
  const reader = shallowRef<Reader>()
  const spec = ref('')
  const version = ref('')
  // An empty project (for example one whose specs were archived) must not
  // silently select another project's first manuscript or start reading it.
  function selectInScope(available: BoardSnapshot['specs']) {
    if (recordOnly) return
    const id = project()
    const choices = id ? available.filter(s => s.project === id) : available
    if (!choices.some(s => s.id === spec.value)) spec.value = choices[0]?.id ?? ''
  }
  watch(project, () => {
    if (data.value) selectInScope(data.value.specs)
  })
  const busy = ref(false)
  const writing = ref(false)
  const error = ref('')
  const readError = ref('')
  const epoch = ref(0)
  const draftEpoch = ref(0)
  // A transport failure hides the board. Restore page drafts only after rechecking access.
  let draftAccess = ''
  function accessKey(b: BoardSnapshot) {
    return JSON.stringify([team(), b.identity, b.actor, b.members, b.projects, b.specs.map(s => [s.id, s.versions])])
  }
  const uncertain = shallowRef<BoardCommand>()
  // Keep unrelated answers through a task refresh. They never leave this board instance.
  const replies = reactive<Record<string, { answer: string; reason: string }>>({})
  let arriving = transfer && transfer.id === window.history.state?.boardTransfer ? transfer : undefined
  transfer = undefined
  function carryReplies(task: Work) {
    const snapshot = data.value
    if (!snapshot || writing.value || uncertain.value) return
    const answers = new Map<string, string>()
    for (const d of task.decisions) {
      const key = draftKey(task, d)
      const choice = replies[key]?.answer
      if (!d.review && choice && actionable(task, d, snapshot) && d.options.includes(choice)) answers.set(key, choice)
    }
    if (!answers.size) return
    transfer = { id: crypto.randomUUID(), owner: draftOwner, task: task.id, answers }
    return transfer.id
  }
  const checked = ref(false)
  let pendingIdentity = ''
  let disposed = false
  let generation = 0
  let draftOwner = ''
  const identity = computed(() => data.value?.identity)
  let ctrl: AbortController | undefined
  let source: AbortController | undefined
  function clear(keepRequest = false) {
    ctrl?.abort()
    source?.abort()
    data.value = undefined
    reader.value = undefined
    spec.value = ''
    if (!keepRequest) {
      draftAccess = ''
      draftEpoch.value++
      uncertain.value = undefined
      for (const key of Object.keys(replies)) delete replies[key]
    }
    checked.value = false
    generation++
    epoch.value++
  }
  function accept(snapshot: BoardSnapshot) {
    if (uncertain.value && pendingIdentity !== snapshot.identity) {
      uncertain.value = undefined
      error.value = ''
    }
    const access = accessKey(snapshot)
    if (draftAccess && draftAccess !== access) draftEpoch.value++
    const before = data.value
    if (
      before &&
      (before.identity !== snapshot.identity ||
        JSON.stringify(before.members) !== JSON.stringify(snapshot.members) ||
        before.tasks.some((t) =>
          t.proofs.some((p) => !snapshot.tasks.find((w) => w.id === t.id)?.proofs.some((f) => f.id === p.id)),
        ) ||
        before.tasks.some((t) => !snapshot.tasks.some((n) => n.id === t.id)) ||
        before.specs.some((s) => !snapshot.specs.some((n) => n.id === s.id && (!s.versions || !!n.versions))))
    )
      clear()
    const owner = JSON.stringify([snapshot.identity, snapshot.actor, team()])
    if (owner !== draftOwner) {
      for (const key of Object.keys(replies)) delete replies[key]
      draftOwner = owner
    }
    if (arriving) {
      const { owner: origin, task, answers } = arriving
      arriving = undefined
      const t = snapshot.tasks.find(row => row.id === task)
      if (origin === owner && t) {
        for (const d of t.decisions) {
          const key = draftKey(t, d)
          const answer = answers.get(key)
          if (!d.review && answer && actionable(t, d, snapshot) && d.options.includes(answer))
            replies[key] = { answer, reason: '' }
        }
      }
    }
    const valid = new Set(snapshot.tasks.flatMap(t =>
      t.decisions.filter(d => actionable(t, d, snapshot)).map(d => draftKey(t, d))))
    for (const key of Object.keys(replies)) if (!valid.has(key)) delete replies[key]
    const cmd = uncertain.value
    const a = cmd?.action
    if (cmd && a?.kind === 'answer') {
      const t = snapshot.tasks.find(t => t.id === cmd.task)
      const d = t?.decisions.find(d => d.id === a.id && d.revision === a.decision)
      checked.value = !!t && !!d && actionable(t, d, snapshot)
      if (!checked.value) {
        uncertain.value = undefined
        error.value = d?.answer && !d.invalid
          ? (d.answer === a.answer && d.reason === a.reason ? '' : '已有其他答复，请核对当前结果。')
          : '原请求已变化或不可用，请重新核对。'
      }
    }
    draftAccess = access
    data.value = snapshot
    selectInScope(snapshot.specs)
  }
  async function loadSource() {
    source?.abort()
    const request = (source = new AbortController())
    if (!spec.value) {
      readError.value = ''
      reader.value = undefined
      return
    }
    try {
      const result = version.value
        ? await apiRequest<Reader>(
            '/api/acceptance-board/archive?' + new URLSearchParams({ team: team(), spec: spec.value, version: version.value }),
            { signal: request.signal },
          )
        : await readSpec(spec.value, !!team(), request.signal)
      if (!request.signal.aborted && result.specId === spec.value) {
        reader.value = result
        readError.value = ''
      }
    } catch (e) {
      if (!request.signal.aborted) {
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) draftEpoch.value++
        reader.value = undefined
        readError.value = errorMessage(e)
      }
    }
  }
  async function refresh() {
    if (disposed || !active() || expired.value || writing.value) return
    ctrl?.abort()
    const request = (ctrl = new AbortController())
    busy.value = true
    try {
      const b = await readBoard(team(), request.signal)
      if (request.signal.aborted) return
      const oldSpec = spec.value
      accept(b)
      readError.value = ''
      if (oldSpec === spec.value && spec.value) await loadSource()
    } catch (e) {
      if (!request.signal.aborted) {
        arriving = undefined
        readError.value = errorMessage(e)
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) clear()
        else if (team() || recordOnly) clear(true)
      }
    } finally {
      if (ctrl === request) busy.value = false
    }
  }
  async function submit(command?: BoardCommand, settings?: ChannelSettings) {
    if (disposed || !data.value || writing.value || (!command && !settings)) return
    const id = data.value.identity
    const current = generation
    checked.value = false
    // Freeze the exact wire payload before a draft can be edited during a lost response.
    const sent: BoardCommand | undefined = command && JSON.parse(JSON.stringify(command))
    let findingSaved = false
    ctrl?.abort()
    writing.value = true
    busy.value = false
    error.value = ''
    try {
      if (settings) await setChannel(team(), id, settings)
      else if (sent) {
        const result = await changeBoard(team(), id, sent)
        if (identity.value !== id || generation !== current) return
        uncertain.value = undefined
        accept(result)
        // A local finding returns the updated board without changing the
        // Spec. The caller refreshes the affected progress separately.
        findingSaved = sent.action.kind === 'finding'
        return result.task
      }
      return 'saved'
    } catch (e) {
      if (identity.value !== id || generation !== current) return
      error.value = errorMessage(e)
      if (!(e instanceof ApiError) || e.status === 0 || e.status === 408 || e.status >= 500 || e.context.uncertain === true) {
        pendingIdentity = id
        uncertain.value = sent
        error.value += ' · 结果待核实，请刷新并核对原请求。'
      } else {
        uncertain.value = undefined
        if ([401, 403, 404].includes(e.status)) clear()
      }
    } finally {
      writing.value = false
      if (active() && !findingSaved) void refresh()
    }
  }
  const run = (action: BoardAction, task?: Work, key = crypto.randomUUID() as string) => {
    if (uncertain.value) {
      error.value = '上次操作结果待核实，请先核对原请求。'
      return Promise.resolve(undefined)
    }
    if (action.kind === 'remind' && task?.reminderRequest) action = {...action, previous:task.reminderRequest}
    return submit({ key, action, task: task?.id ?? '', revision: task?.revision ?? 0 })
  }
  watch(
    spec,
    () => {
      version.value = ''
    },
    { flush: 'sync' },
  )
  watch([spec, version], () => {
    reader.value = undefined
    void loadSource()
  })
  watch(
    [team, expired],
    () => {
      clear()
      error.value = ''
      void refresh()
    },
    { immediate: true },
  )
  watch(active, (value) => {
    if (value) void refresh()
  })
  // A round event only invalidates the visible snapshot. The authenticated
  // board read remains authoritative, including after a reconnect.
  const followsRun = computed(() => !recordOnly && active() && !expired.value &&
    !!data.value?.tasks.some(t => t.attempts.some(a => !attemptFinished(a.status))))
  const events = useTimeoutFn(() => {
    if (!followsRun.value || document.hidden || writing.value) return
    if (busy.value) events.start()
    else void refresh()
  }, 450, { immediate: false })
  useRealtimeTopic(() => followsRun.value ? ['bots:overview', 'queue'] : undefined, () => {
    if (!document.hidden && !events.isPending.value) events.start()
  }, { includeResync: true })
  useEventListener(document, 'visibilitychange', () => {
    if (!document.hidden && followsRun.value && !busy.value) void refresh()
  })
  // An idle personal board can follow the progress view's 30-second fallback.
  // Active work, team views and uncertain writes keep the faster readback.
  const pollDelay = computed(() => {
    if (recordOnly || team() || !data.value || uncertain.value || readError.value) return 15000
    const running = data.value.tasks.some(t => t.dispatchRequest ||
      t.attempts.some(a => !attemptFinished(a.status)) || t.delivery?.some(d => d.status === 'running'))
    return running ? 15000 : 30000
  })
  useIntervalFn(() => {
    if (!document.hidden && !busy.value) void refresh()
  }, pollDelay)
  useEventListener(window, 'focus', () => {
    if (!busy.value) void refresh()
  })
  onScopeDispose(() => {
    disposed = true
    generation++
    ctrl?.abort()
    source?.abort()
  })
  return {
    data,
    reader,
    spec,
    version,
    busy,
    writing,
    error,
    readError,
    epoch,
    draftEpoch,
    refresh,
    run,
    uncertain,
    replies,
    carryReplies,
    clear,
    retry: () => {
      if (!uncertain.value) return
      if (uncertain.value.action.kind === 'answer' && !checked.value) return refresh()
      return submit(uncertain.value)
    },
    configure: (s: ChannelSettings) => submit(undefined, s),
  }
}
