import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import type { PathCheckRequest, PathCheckResult, PathTarget, PathCheckScope } from '@yss/protocol/contracts/project-path-check'
import { checkProjectPaths } from '@/services/workbench-bots'
import { ApiError } from '@/services/workbench'

type Draft = Omit<PathCheckRequest, 'phase'> & PathCheckScope
export function useProjectPathCheck(read: () => Draft | undefined) {
  const input = computed(() => {
    const draft = read()
    if (!draft) return
    const needsName = draft.targets.some(t => t.kind === 'new' && t.fillMode === 'shared')
    const phase = needsName && !draft.projectKey ? 'parent' : 'targets'
    return { ...draft, phase } satisfies PathCheckRequest
  })
  const result = shallowRef<PathCheckResult>()
  const problem = ref('')
  const legacy = ref(false)
  const checking = ref(false)
  const follows = (t: PathTarget) => t.kind === 'new' && t.fillMode === 'shared'
  const blocked = computed(() => !!problem.value || result.value?.state === 'blocked')
  const parents = computed(() => result.value?.alternatives.map(a => a.parent) ?? [])
  const canSwitch = computed(() => {
    const draft = input.value
    if (!draft) return false
    const shared = draft.targets.filter(follows)
    return shared.length > 0 && (!draft.sharedParent || !!problem.value ||
      result.value?.issues.some(i => shared.some(t => i.roles.includes(t.role))))
  })
  const first = computed(() => canSwitch.value ? result.value?.alternatives[0] : undefined)
  let generation = 0
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<boolean> | undefined
  function cancel() {
    ++generation
    controller?.abort()
    controller = undefined
    clearTimeout(timer)
    timer = undefined
    running = undefined
    checking.value = false
  }
  async function request(details = false) {
    const snapshot = input.value
    if (!snapshot || legacy.value) return true
    if (running) return running
    clearTimeout(timer)
    timer = undefined
    const id = ++generation
    const current = controller = new AbortController()
    problem.value = ''
    checking.value = true
    const deadline = setTimeout(() => current.abort(), 15000)
    running = (async () => {
      try {
        const reply = await checkProjectPaths({ ...snapshot, includeParentInfo: details }, current.signal)
        if (id !== generation || snapshot !== input.value) return false
        if (reply?.version !== 1 || !Array.isArray(reply.issues) || !Array.isArray(reply.alternatives) ||
          !['ready', 'blocked', 'incomplete'].includes(reply.state)) throw new Error()
        result.value = reply
        return reply.state === 'ready'
      } catch (cause) {
        if (id !== generation) return false
        result.value = undefined
        if (cause instanceof ApiError && cause.status === 501 && cause.context.code === 'NOT_IMPLEMENTED') {
          legacy.value = true
          return true
        }
        problem.value = cause instanceof ApiError && [403, 409].includes(cause.status)
          ? cause.message : '暂时无法检查目录，请重试或重新选择。'
        return false
      } finally {
        clearTimeout(deadline)
        if (id === generation) {
          checking.value = false
          running = undefined
        }
      }
    })()
    return running
  }
  watch(input, (value, previous) => {
    cancel()
    result.value = undefined
    problem.value = ''
    if (!value || legacy.value) return
    const modes = (d: Draft) => d.targets.map(t => t.kind === 'new'
      ? [t.role,t.kind,t.generation,t.fillMode].join('/') : t.role + '/reuse').join(',')
    const delay = previous && modes(previous) === modes(value) ? 300 : 0
    // Reserve the feedback line during debounce so blur doesn't move the button being clicked.
    checking.value = true
    timer = setTimeout(() => { void request() }, delay)
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(cancel)

  return reactive({
    result, checking, problem, legacy, blocked, parents, first,
    canSwitch,
    inspect: () => request(true),
    retry: () => request(),
    flush: () => { if (timer) void request() },
    ensure: async () => {
      if (!input.value || legacy.value) return true
      if (blocked.value) return false
      if (result.value?.state === 'ready') return true
      return request()
    },
    parentChecked: computed(() => !!input.value?.sharedParent && input.value.phase === 'parent' &&
      result.value?.state === 'incomplete'),
  })
}
export type PathCheck = ReturnType<typeof useProjectPathCheck>
