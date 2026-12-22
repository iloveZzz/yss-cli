import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  mergeHandoff,
  type HandoffConflicts,
  type HandoffEditor,
  type HandoffInput,
} from '@yss/protocol/contracts/bot-handoff'
import { ApiError, errorMessage } from '@/services/workbench'
import { readHandoffEditor, saveHandoffEditor, type BotHandoffDraft } from '@/services/workbench-bots'

export const newOperation = () => crypto.randomUUID().replaceAll('-', '')

type Conflict = keyof HandoffConflicts
export function useHandoffEditor() {
  const sections = ref<HandoffInput['sections']>({
    goalAndStage: '',
    confirmedDecisions: '',
    filesAndState: '',
    excludedAttempts: '',
    pendingConstraints: '',
    nextSteps: '',
  })
  const outcome = shallowRef<HandoffInput['outcome']>('resolved')
  const rule = shallowRef<HandoffInput['rule']>('mask')
  const remark = shallowRef('')
  const note = shallowRef('')
  const previousRemark = shallowRef('')
  const conflicts = shallowRef<HandoffConflicts>({})
  const saving = shallowRef(false)
  const saveError = shallowRef('')
  const dirty = shallowRef(false)
  const loading = shallowRef(false)
  const snapshot = shallowRef<HandoffEditor>()
  const id = shallowRef('')
  const input = computed<HandoffInput>(() => ({
    sections: { ...sections.value },
    remark: remark.value,
    note: note.value,
    rule: rule.value,
    outcome: outcome.value,
  }))
  const hasConflicts = computed(() => Object.keys(conflicts.value).length > 0)
  let resolved: Conflict[] = []
  let applying = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let reading = 0
  let activeRead: { revision: number; result: Promise<void> } | undefined
  let pending: Promise<boolean> | undefined
  let localConflict = false
  function apply(data: HandoffInput, issues: HandoffConflicts) {
    applying = true
    sections.value = { ...data.sections }
    remark.value = data.remark
    note.value = data.note
    rule.value = data.rule
    outcome.value = data.outcome
    conflicts.value = issues
    applying = false
  }
  function reset(draft?: BotHandoffDraft) {
    reading++
    activeRead = undefined
    clearTimeout(timer)
    id.value = draft?.id ?? ''
    loading.value = false
    snapshot.value = undefined
    dirty.value = localConflict = false
    saveError.value = previousRemark.value = ''
    resolved = []
    apply(
      {
        sections: draft?.sections ?? {
          goalAndStage: '',
          confirmedDecisions: '',
          filesAndState: '',
          excludedAttempts: '',
          pendingConstraints: '',
          nextSteps: '',
        },
        remark: '',
        note: '',
        outcome: 'resolved',
        rule: 'mask',
      },
      {},
    )
  }
  function changed() {
    if (applying || !snapshot.value) return
    revision++
    dirty.value = true
    saveError.value = ''
    clearTimeout(timer)
    timer = setTimeout(() => void flush(), 500)
  }
  watch(input, changed, { flush: 'sync' })

  function accept(next: HandoffEditor) {
    const old = snapshot.value
    if (old && (next.baseRevision < old.baseRevision || next.editRevision < old.editRevision)) return
    if (dirty.value && old) {
      const merged = mergeHandoff(old, input.value, next)
      localConflict = localConflict || !!Object.keys(merged.conflicts).length
      apply(merged.input, { ...conflicts.value, ...next.conflicts, ...merged.conflicts })
    } else {
      apply(next, next.conflicts)
    }
    previousRemark.value = next.previousRemark ?? ''
    snapshot.value = next
  }
  // The operation receipt and parent view can deliver the same revision
  // together. Share only the pending read, never a cached editor snapshot.
  function load(draft: BotHandoffDraft) {
    if (draft.id !== id.value) reset(draft)
    if (activeRead?.revision === draft.revision) return activeRead.result
    const result = restore(draft).finally(() => {
      if (activeRead?.result === result) activeRead = undefined
    })
    activeRead = { revision: draft.revision, result }
    return result
  }
  async function restore(draft: BotHandoffDraft) {
    const read = ++reading
    loading.value = true
    try {
      if (pending) await pending
      if (read !== reading) return
      const next = await readHandoffEditor(draft.id)
      if (read !== reading || next.baseRevision < draft.revision) return
      accept(next)
      saveError.value = ''
    } catch (cause) {
      if (read !== reading) return
      if (cause instanceof ApiError && [403, 404, 410].includes(cause.status)) reset()
      saveError.value = errorMessage(cause)
    } finally {
      if (read === reading) loading.value = false
    }
  }

  async function commit() {
    const target = id.value
    saving.value = true
    try {
      for (let retry = 0; dirty.value && id.value === target; retry++) {
        const base = snapshot.value
        if (!base || (localConflict && hasConflicts.value)) return false
        const sent = revision
        const savingInput = input.value
        const choices = resolved.slice()
        try {
          const next = await saveHandoffEditor(target, {
            ...savingInput,
            saveId: newOperation(),
            expectedRevision: base.baseRevision,
            expectedEditRevision: base.editRevision,
            resolved: choices,
          })
          if (id.value !== target) return false
          snapshot.value = next
          resolved = resolved.slice(choices.length)
          dirty.value = sent !== revision
          saveError.value = ''
          if (!dirty.value) conflicts.value = next.conflicts
        } catch (cause) {
          if (id.value !== target) return false
          if (!(cause instanceof ApiError) || cause.status !== 409 || retry >= 2) throw cause
          const next = await readHandoffEditor(target)
          if (id.value !== target) return false
          accept(next)
          resolved = []
        }
      }
      return id.value === target
    } catch (cause) {
      if (id.value === target) {
        if (cause instanceof ApiError && [403, 404, 410].includes(cause.status)) reset()
        saveError.value = errorMessage(cause)
      }
      return false
    } finally {
      saving.value = false
    }
  }
  function flush(): Promise<boolean> {
    clearTimeout(timer)
    if (!dirty.value) return Promise.resolve(true)
    if (!pending)
      pending = commit().finally(() => {
        pending = undefined
      })
    return pending
  }
  function resolve(key: Conflict, useNew: boolean) {
    const value = conflicts.value[key]
    if (value === undefined) return
    const next = { ...conflicts.value }
    delete next[key]
    const data = input.value
    if (useNew) {
      if (key in data.sections) Object.assign(data.sections, { [key]: value })
      else Object.assign(data, { [key]: value })
    }
    apply(data, next)
    if (!hasConflicts.value) localConflict = false
    resolved.push(key)
    changed()
  }
  function onLeave() {
    void flush()
  }
  window.addEventListener('pagehide', onLeave)
  onScopeDispose(() => {
    window.removeEventListener('pagehide', onLeave)
    reading++
    onLeave()
  })
  return {
    sections,
    remark,
    note,
    outcome,
    rule,
    previousRemark,
    conflicts,
    hasConflicts,
    saving,
    dirty,
    loading,
    saveError,
    snapshot,
    load,
    reset,
    flush,
    resolve,
  }
}
