import { computed, inject, onScopeDispose, ref, shallowRef, watch, type InjectionKey } from 'vue'
import type { ManualMeasurement, TrialCommand } from '@yss/protocol/board-progress'
import type { RecheckScope } from '../schemas/recheck'

export const recordMeasurement: InjectionKey<(input: ManualMeasurement, visible: () => boolean) => Promise<string | undefined>> =
  Symbol('recordMeasurement')

export type TrialAction = Exclude<TrialCommand, {kind:'service'|'claim'|'release'|'automatic'|'verify'|'start'}>
export const submitTrial: InjectionKey<(task: string, action: TrialAction) => Promise<string | undefined>> =
  Symbol('submitTrial')

// Freeze only the checks the user started. A refresh can invalidate a check,
// but must never substitute an updated file, a new task or a different clause.
export function useRecheck(scope: () => RecheckScope, edition: () => string) {
  const record = inject(recordMeasurement)
  const manual = computed(() => !record ? [] : scope().affected.flatMap(({ group, task, checks }) =>
    checks.flatMap(({ ac, capture, failure }) => capture ? [{
      ac, capture, failure, task:task.id, destination: group.source.split(' · .yss/')[0],
      environmentKey: JSON.stringify([capture.project, capture.scope, capture.target]),
    }] : [])))
  const queue = shallowRef<string[]>([])
  const step = shallowRef<(typeof manual.value)[number]>()
  // If the files changed while typing, keep the old input visible for
  // reference on this same AC only. No old observation can be resubmitted.
  const active = computed(() => {
    const original = step.value
    return original && manual.value.some(c => c.task === original.task && c.ac.id === original.ac.id &&
      c.environmentKey === original.environmentKey) ? original : undefined
  })
  const stale = computed(() => !!active.value && !manual.value.some(c => c.capture.token === queue.value[0]))
  const saving = ref(false)
  const error = ref('')
  const environments = new Map<string, string>()
  const initialEnvironment = computed(() => active.value ? environments.get(active.value.environmentKey) : undefined)

  function stop() {
    step.value = undefined
    queue.value = []
    error.value = ''
    environments.clear()
  }
  watch(edition, stop)
  onScopeDispose(stop)
  function start(index = 0) {
    stop()
    step.value = manual.value[index]
    const tokens = manual.value.map(c => c.capture.token)
    queue.value = [...tokens.slice(index), ...tokens.slice(0, index)]
  }
  function advance() {
    const remaining = new Set(manual.value.map(c => c.capture.token))
    queue.value = queue.value.slice(1).filter(token => remaining.has(token))
    step.value = manual.value.find(c => c.capture.token === queue.value[0])
    if (!step.value) stop()
  }
  async function save(input: ManualMeasurement) {
    const current = active.value
    if (!record || !current || stale.value || saving.value || current.capture.token !== input.token) return
    saving.value = true
    error.value = ''
    try {
      const message = await record(input, () => step.value === current && !!active.value)
      if (queue.value[0] !== input.token) return
      if (message) error.value = message
      else {
        // Never retain verdicts, raw readings, notes or consent for the next test.
        environments.set(current.environmentKey, input.environment)
        advance()
      }
    } finally {
      saving.value = false
    }
  }
  return { manual, active, stale, initialEnvironment, start, save, advance, stop, queue, saving, error }
}
