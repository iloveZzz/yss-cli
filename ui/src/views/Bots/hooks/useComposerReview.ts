import { computed, onScopeDispose, shallowReactive, shallowRef, watch, type Ref, type UnwrapNestedRefs } from 'vue'
import { directoryGeneration } from '@/hooks/useWorkbenchReads'
import { dshReadOnlyView, dshWorkbenchView, expired } from '@/services/workbench'
import type { ChannelIntake } from '@/services/workbench-bots'
import { routeDifferences, type ChannelRoutePreview } from '../schemas/channel-route-review'
import type { useBots } from './useBots'
import type { useTurnSupplement } from './useTurnSupplement'
import type { useTurnIntent } from './useTurnIntent'

type Bots = ReturnType<typeof useBots>
type Editor = NonNullable<Bots['editor']['value']>
type Supplement = UnwrapNestedRefs<ReturnType<typeof useTurnSupplement>>

interface Destination {
  kind: 'linked' | 'guide' | 'learn' | 'info' | 'turn'
  action: string
  recipient: string
  round: string
  project: string
  access: string
  scope: string
  ambiguous: boolean
  route?: ChannelRoutePreview
}

function differences(before: Destination | null, current: Destination) {
  const changes = routeDifferences(before?.route, current.route)
  const label = (v: Destination) => [...new Set([v.action, v.recipient, v.project, v.access].filter(Boolean))].join(' · ')
  if (!before) changes.push('实际发送 · ' + label(current))
  else {
    if (before.action !== current.action || before.recipient !== current.recipient ||
      before.project !== current.project || before.access !== current.access)
      changes.push('实际发送 · ' + label(before) + ' → ' + label(current))
    else if (changes.length) changes.push('实际发送 · ' + label(current))
    if (before.round !== current.round) {
      const tag = (id: string) => id ? '#' + id.slice(-8) : '无'
      changes.push('目标轮次或关联消息 · ' + tag(before.round) + ' → ' + tag(current.round))
    }
    if (before.scope !== current.scope && !changes.length) changes.push('接收成员、工程或写入范围已变化 · ' + label(current))
  }
  if (current.ambiguous) changes.push(current.kind === 'linked' ? '原消息已变化，请重新关联。' :
    '接收人不明确，请核对正文中的 @ 与已选成员。')
  return changes
}

// An ordinary channel preview is not the destination of a linked reply or a /guide request.
// Keep proof only on this editor instance. A restored draft cannot inherit another editor's consent.
export function useComposerReview(state: Bots, supplement: Supplement, linked: Ref<ChannelIntake | undefined>,
  turn: ReturnType<typeof useTurnIntent>, home: Ref<string>) {
  const { editor, view, selected, draftKey, channelOwner, recipient, routeReview, hasTask } = state
  const destination = computed<Destination>(() => {
    const draft = editor.value, conv = view.value?.conversation
    const route = state.dispatchRoute.value
    const project = route?.project ?? turn.projectName.value
    const base = [conv?.ownerId, conv?.contextStart, conv?.checkout?.projectId, conv?.checkout?.identity ?? conv?.checkout?.digest,
      home.value, conv?.permission, draft?.replyMatterId, draft?.newMatter, draft?.intakeId, draft?.continuation]
    const question = linked.value
    if (question && !supplement.control) {
      const current = view.value?.intakes?.find(item => item.id === question.id && item.initializationStatus !== 'completed')
      return { kind: 'linked', action: '补充原消息', recipient: '原问题', round: question.id, project, access: '',
        scope: JSON.stringify([...base, question.revision, current?.revision]), ambiguous: current?.revision !== question.revision, route }
    }
    const guide = supplement.destination
    if (guide) return {
      kind: 'guide', action: guide.action, recipient: guide.recipient, round: guide.job, project: guide.project,
      access: guide.waiting && guide.mode === 'interrupt' ? '原问题或审批将失效' : '',
      scope: JSON.stringify([...base, guide.scope, guide.target, guide.waiting]), ambiguous: !guide.target, route,
    }
    const learn = draft?.text.trim() === '/learn' && !draft.composerReferences?.length
    const info = state.infoQuery.value
    const action = learn ? '经验蒸馏' : info ? '频道信息查询' : turn.choices.value.length ? '准备写入' : '发送任务'
    return {
      kind: learn ? 'learn' : info ? 'info' : 'turn',
      action, recipient: learn || info ? '工作台' : route?.destination ?? recipient.value?.settings.name ?? '待核对',
      round: route?.source || draft?.prepared?.id || draft?.reference?.roundId || '',
      project, access: learn || info ? '只读' : [turn.summary.value, state.writeSummary.value].filter(Boolean).join(' · '),
      scope: JSON.stringify([...base, recipient.value?.id, channelOwner.value ? state.intent.value.mode : '',
        state.sharedAnswers.value, draft?.prepared, turn.choices.value.map(c => [c.id, c.at, c.path])]),
      ambiguous: !learn && !info && !recipient.value, route,
    }
  })
  const reviewed = shallowReactive(new WeakMap<Editor, Destination | null>())
  const versions = new WeakMap<Editor, number>()
  watch([editor, () => editor.value?.version, hasTask], ([draft, version, task]) => {
    if (!draft || version === undefined) return
    const previous = versions.get(draft)
    versions.set(draft, version)
    const incoming = view.value?.conversation.draft
    const serverReplaced = previous !== undefined && previous !== version && !draft.saving && draft.saved === draft.changes
    if (serverReplaced && incoming?.version === version && (incoming.text.trim() || incoming.images?.length ||
      incoming.composerReferences?.some(r => r.kind === 'skill'))) reviewed.set(draft, null)
    else if (!task) reviewed.delete(draft)
    else if (previous === undefined || serverReplaced) reviewed.set(draft, null)
  }, { immediate: true, flush: 'sync' })
  watch([expired, dshWorkbenchView, directoryGeneration], () => {
    if (editor.value && hasTask.value) reviewed.set(editor.value, null)
  }, { flush: 'sync' })

  const review = computed(() => {
    const draft = editor.value
    const previous = draft && reviewed.get(draft)
    const current = destination.value
    const ordinary = routeReview.value
    const actual = previous === undefined ? [] : differences(previous, current)
    const changes = [...new Set([...ordinary.changes, ...actual])]
    return { changes, restored: previous === null, ambiguous: current.ambiguous, confirm() {
      if (!draft || editor.value !== draft || current !== destination.value || current.ambiguous ||
        expired.value || dshReadOnlyView.value || draft.reviewDraft || state.hasReceipt.value ||
        state.inFlight.has(selected.value) || view.value?.conversation.id !== selected.value ||
        channelOwner.value && (!state.channelRoster.canCoordinate || state.invalidRecipients.value.length)) return
      ordinary.confirm()
      if (previous !== undefined) reviewed.set(draft, current)
    } }
  })
  watch(() => review.value.changes.length > 0, blocked => { state.submissionBlocked.value = blocked },
    { immediate: true, flush: 'sync' })

  const generation = shallowRef(0)
  // Unchanged shallow refs in a mixed watch force callbacks on every view refresh, including our own save.
  watch([selected, draftKey, editor, () => view.value?.conversation.id, () => state.switchingTo.value,
    () => expired.value, () => dshReadOnlyView.value, () => dshWorkbenchView.value,
    () => directoryGeneration.value, () => home.value], () => { generation.value++ }, { flush: 'sync' })
  onScopeDispose(() => { generation.value++ })
  function capture() {
    const draft = editor.value
    const before = destination.value
    const revision = draft?.changes, start = generation.value, id = selected.value, key = draftKey.value
    const scope = JSON.stringify(before)
    const stillCurrent = () => generation.value === start && !state.switchingTo.value && selected.value === id && view.value?.conversation.id === id &&
      editor.value === draft && draftKey.value === key && draft?.changes === revision &&
      !expired.value && !dshReadOnlyView.value && JSON.stringify(destination.value) === scope
    function append(text: string) {
      if (!draft || !stillCurrent()) return false
      if (!state.appendVisualDraft(key, draft, text)) return false
      if (!reviewed.has(draft)) reviewed.set(draft, before)
      return true
    }
    return { stillCurrent, append }
  }

  return { review, destination, generation, capture }
}
