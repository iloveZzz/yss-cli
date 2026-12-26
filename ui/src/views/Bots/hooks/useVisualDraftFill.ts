import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { ApiError } from '@/services/workbench'
import { getBotConversation, type BotCanvasSnapshot, type BotConversationView } from '@/services/workbench-bots'
import { terminalJob } from '@/services/workbench-platform'
import { runSettingsKey, type useBots } from './useBots'
import type { useComposerReview } from './useComposerReview'
import type { useBotVisualization } from './useBotVisualization'

export const MAX_DRAFT_BYTES = 32_768
export function appendDeduplicatedDraftSegment(existing: string, segment: string) {
  const clean = segment.trim()
  if (!clean || existing.replace(/\r\n?/g, '\n').includes(clean)) return { next: existing, duplicate: true }
  return { next: existing.trimEnd() + (existing.trim() ? '\n\n' : '') + clean, duplicate: false }
}

type Source = { kind: 'card'; roundId: string } | {
  kind: 'fix' | 'discuss'
  snapshot: BotCanvasSnapshot
  label: string
  text: string
}
type Canvas = Exclude<Source, { kind: 'card' }>
type FillResult = { kind: 'applied' | 'duplicate' } | { kind: 'rejected'; reason: string }
const reject = (reason: string): FillResult => ({ kind: 'rejected', reason })

function canvasText({ snapshot, kind, label, text }: Canvas, channel: boolean) {
  const producer = channel && snapshot.assistantName ? ' · 产出助手：' + snapshot.assistantName : ''
  const title = snapshot.title + ' v' + (snapshot.version ?? 1) + producer
  return kind === 'fix'
    ? '【画布修复 · ' + title + '】\n运行异常：' + text + '\n请修复上述画布问题并更新同一画布（id="' + snapshot.logicalId + '"）。'
    : '【画布讨论 · ' + title + (label ? ' · ' + label : '') + '】\n' + text
}

function latestCanvas(snapshot: BotCanvasSnapshot, items: readonly BotCanvasSnapshot[], id: string) {
  // A live canvas has no persisted conversation ID. Its local list and active round bind it to the view.
  const belongs = (item: BotCanvasSnapshot) => item.conversationId === id || item.liveInFlight && !item.conversationId
  const ready = (item: BotCanvasSnapshot) => belongs(item) && item.logicalId === snapshot.logicalId &&
    item.status === 'ready' && item.version !== null && !!(item.html || item.report)
  return ready(snapshot) && !snapshot.inheritedFromBranch &&
    items.some(item => ready(item) && !item.inheritedFromBranch && item.version === snapshot.version &&
      item.roundId === snapshot.roundId && item.id === snapshot.id && !!item.liveInFlight === !!snapshot.liveInFlight) &&
    !items.some(item => ready(item) && item.version! > snapshot.version!)
}

export function useVisualDraftFill(state: ReturnType<typeof useBots>, composer: ReturnType<typeof useComposerReview>,
  visualization: ReturnType<typeof useBotVisualization>, pane: Ref<unknown>, canFill: Ref<boolean>,
  readOnlyReason: Ref<string | null>, pulse: () => void, consent: () => boolean) {
  const { selected, view, editor, active, channelOwner } = state
  const { activeLogicalId, activeVersion, rightPaneMode, allSnapshots } = visualization
  const visualDraftNotice = shallowRef('')
  const canvasNotice = shallowRef('')
  let timer: ReturnType<typeof setTimeout> | undefined
  let activation = 0, sequence = 0
  let alive = true
  const reads = new Set<AbortController>()
  function showVisualDraftNotice(message: string, canvas = false) {
    visualDraftNotice.value = canvas ? '' : message
    canvasNotice.value = canvas ? message : ''
    clearTimeout(timer)
    if (message) timer = setTimeout(() => showVisualDraftNotice(''), 4500)
  }
  function invalidate() {
    for (const read of reads) read.abort()
    reads.clear()
    showVisualDraftNotice('')
  }
  onScopeDispose(() => { alive = false; invalidate() })
  watch(composer.generation, invalidate, { flush: 'sync' })
  const currentCanvas = computed(() => allSnapshots.value.find(s => s.logicalId === activeLogicalId.value &&
    s.version === activeVersion.value && s.status === 'ready' && !!(s.html || s.report)))
  watch([() => pane.value, () => rightPaneMode.value, activeLogicalId, activeVersion, () => currentCanvas.value?.id], () => {
    activation++
    canvasNotice.value = ''
  }, { flush: 'sync' })

  // Only observe this full snapshot during a read, including edits that leave the text unchanged.
  function revision() {
    const d = editor.value
    const c = view.value?.conversation
    return d && JSON.stringify([d.version, d.changes, d.text, d.assistantId, d.recipientIds, d.needsRecipient,
      d.reference, d.composerReferences, d.images?.map(i => i.mediaId), d.expectedDelivery, d.previewOnly, d.prepared,
      d.intakeId, d.continuation, d.newMatter, d.replyMatterId, d.detached, d.confirmedTarget, d.reviewedRoute,
      c && runSettingsKey(c), state.approveWrites.value, state.channelProject.value, state.sharedAnswers.value, consent(),
      composer.destination.value, state.submissionBlocked.value, canFill.value])
  }

  function visible(source: Source) {
    if (source.kind === 'card') return view.value?.rounds.at(-1)?.id === source.roundId
    const snap = source.snapshot
    return !!pane.value && rightPaneMode.value === 'canvas' && currentCanvas.value?.id === snap.id &&
      (!snap.liveInFlight || active.value?.id === snap.roundId && view.value?.rounds.at(-1)?.id === snap.roundId) &&
      latestCanvas(snap, allSnapshots.value, selected.value)
  }

  function validate(source: Source, latest: BotConversationView, mayRefresh: boolean) {
    const conv = latest?.conversation, current = view.value?.conversation
    const expectedScope = editor.value?.slot?.scope ?? view.value?.draftCacheScope
    if (!conv || !current || conv.id !== selected.value || conv.archived || latest.contextSession?.invalidatedNeedsFresh ||
      runSettingsKey(conv) !== runSettingsKey(current) || expectedScope !== latest.draftCacheScope ||
      conv.draft?.version !== editor.value?.version || !Array.isArray(latest.rounds))
      return '会话或草稿版本已变化，请刷新后重新填入。'
    const stale = source.kind === 'card' ? latest.rounds.at(-1)?.id !== source.roundId
      : !latestCanvas(source.snapshot, latest.canvases ?? [], conv.id)
    if (stale) {
      // Refresh just the read-only projection. Never hydrate an editor on a rejected fill.
      const newer = source.kind === 'card' ? latest.rounds.some(r => r.id === source.roundId) :
        latest.canvases?.some(c => c.status === 'ready' && c.logicalId === source.snapshot.logicalId &&
          (c.version ?? 0) > (source.snapshot.version ?? 0))
      if (mayRefresh && newer && view.value && conv.version >= current.version &&
          latest.canvases?.every(c => c.conversationId === conv.id) !== false &&
          latest.rounds.every(r => r.bot.conversationId === conv.id)) {
        view.value = { ...view.value, rounds: latest.rounds, canvases: latest.canvases ?? view.value.canvases }
      }
      return source.kind === 'card' ? '该会话已受理新轮次，旧轮交互卡已转为只读回看。'
        : '画布已更新或不可用，请打开最新版本后重新填入。'
    }
    if (latest.rounds.find(job => !terminalJob(job.status))?.id !== active.value?.id)
      return '运行中的任务已变化，请刷新后重新填入。'
  }

  async function fill(source: Source, segment: string): Promise<boolean> {
    const request = ++sequence, start = composer.generation.value, mount = activation
    let changed = false
    const present = () => alive && start === composer.generation.value && (source.kind === 'card' || mount === activation)
    function finish(result: FillResult) {
      if (present() && request === sequence) {
        if (result.kind !== 'rejected') pulse()
        showVisualDraftNotice(result.kind === 'rejected' ? result.reason :
          result.kind === 'applied' ? '已追加到草稿，请核对后手动发送。' : '草稿中已有这段内容。', source.kind !== 'card')
      }
      return result.kind !== 'rejected'
    }
    const draft = editor.value
    const id = selected.value
    if (!present() || !id || !draft || !canFill.value || view.value?.conversation.id !== id)
      return finish(reject(readOnlyReason.value || '当前会话状态不可回填草稿。'))
    if (!visible(source)) return finish(reject('来源已变化，请核对最新轮次或画布版本。'))
    const target = composer.capture()
    if (source.kind === 'card' || !source.snapshot.liveInFlight) {
      const controller = new AbortController()
      const original = view.value
      reads.add(controller)
      const stop = watch([revision, () => visible(source)], () => { changed = true }, { flush: 'sync' })
      try {
        const latest = await getBotConversation(id, controller.signal)
        if (!present()) return false
        const reason = validate(source, latest, request === sequence && !changed && original === view.value && canFill.value)
        if (reason) return finish(reject(reason))
      } catch (cause) {
        // Only a GET transport failure has status 0. Denials, cancellation and malformed replies fail closed.
        if (source.kind === 'card' || controller.signal.aborted || !(cause instanceof ApiError && cause.status === 0))
          return finish(reject('暂时无法核对来源，请恢复连接后重试。'))
      } finally { stop(); reads.delete(controller) }
    }
    if (!present() || !canFill.value || changed || !target.stillCurrent() || !visible(source))
      return finish(reject('会话、草稿或来源已变化，请核对后重新填入。'))
    const { next, duplicate } = appendDeduplicatedDraftSegment(draft.text, segment)
    if (duplicate) return finish({ kind: 'duplicate' })
    if (new TextEncoder().encode(next).byteLength > MAX_DRAFT_BYTES)
      return finish(reject('追加后将超出草稿 32 KB 容量上限，已保留原草稿。'))
    return finish(target.append(next) ? { kind: 'applied' } : reject('草稿已变化，请核对后重新填入。'))
  }

  function appendAssistantUiToDraft(roundId: string, text: string) {
    return fill({ kind: 'card', roundId }, text)
  }
  function handleCanvasFillDraft(payload: Canvas) {
    return fill({ ...payload, snapshot: { ...payload.snapshot } }, canvasText(payload, !!channelOwner.value))
  }
  return { visualDraftNotice, canvasNotice, showVisualDraftNotice, appendAssistantUiToDraft, handleCanvasFillDraft }
}
