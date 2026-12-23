import { inject, onScopeDispose, shallowReactive, shallowRef, type ShallowRef } from 'vue'
import { lastTraceReading, newestContext } from '../schemas/bot-context'
import { botHistoryKey } from './botHistory'
import { useEventListener } from '@vueuse/core'
import { activityKey, conversationEvent } from '@/features/assistant-conversation'
import type { WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
import {
  getBotMessages,
  getBotTrace,
  type BotContextStatusSnapshot,
  type BotContextUsageSnapshot,
  type BotAutomaticContext,
  type BotRound,
  type BotTrace,
} from '@/services/workbench-bots'
import { objectValue, streamJob, terminalJob, type JobActivity, type JobEvent } from '@/services/workbench-platform'

export interface BotRoundLiveUpdate {
  questions: ReadonlyMap<number, WorkbenchFeedbackReceipt>
  result?: WorkbenchFeedbackReceipt
}

export interface UseBotRoundLiveStreamOptions {
  conversationId: () => string
  jobId: () => string
  isTerminal: () => boolean
  version: () => string
  priority: () => number
  currentJob: () => BotRound
  captureFeedback: () => WorkbenchFeedbackReceipt | undefined
  onTraceJobUpdated: (job: BotRound) => void
  onContextUsage: (usage: BotContextUsageSnapshot) => void
  onContextStatus: (status: BotContextStatusSnapshot) => void
}

export interface UseBotRoundLiveStreamReturn {
  page: ShallowRef<Awaited<ReturnType<typeof getBotMessages>> | undefined>
  rows: ShallowRef<JobActivity[]>
  trace: ShallowRef<BotTrace | undefined>
  error: ShallowRef<string>
  connected: ShallowRef<boolean>
  checkingConnection: ShallowRef<boolean>
  checkingResult: ShallowRef<boolean>
  liveUpdate: ShallowRef<BotRoundLiveUpdate | undefined>
  older: (before: number, signal: AbortSignal) => ReturnType<typeof getBotMessages>
  mergeSnapshot: (incoming: readonly JobActivity[]) => void
  refreshNow: () => Promise<void>
  attach: (jobId: string, signal: AbortSignal) => void
  reset: () => void
}

function isLiveTextRow(row: JobActivity): boolean {
  return (row.kind === 'message' && !row.status) || (row.kind === 'reasoning' && row.status === 'inProgress')
}

function isTextDeltaEvent(event: JobEvent): boolean {
  return event.kind === 'item/agentMessage/delta' || event.kind === 'item/piReasoning/delta'
}

function isNonStructuralLiveEvent(event: JobEvent): boolean {
  return isTextDeltaEvent(event)
    || event.kind === 'botContextStatus'
    || event.kind === 'acpContextUsage'
    || event.kind === 'piUsage'
    || event.kind === 'botModelCall'
}

/**
 * Direct-delta + rAF-batched streaming store for a single BotRoundCard.
 *
 * - Consumes `item/agentMessage/delta` & `item/piReasoning/delta` directly into
 *   per-row `shallowReactive` objects on the next animation frame without HTTP polling.
 * - Reconciles authoritative `getBotMessages` + `getBotTrace` snapshots on initial
 *   open, structural transitions (tools/plans/questions/approvals/completion), and reconnect.
 */
export function useBotRoundLiveStream(options: UseBotRoundLiveStreamOptions): UseBotRoundLiveStreamReturn {
  let automaticContext: BotAutomaticContext | undefined
  let contextStatus: BotContextStatusSnapshot | undefined
  const history = inject(botHistoryKey, () => undefined)
  function cached() {
    const session = history()
    if (options.isTerminal() && session?.owner === options.conversationId()) {
      return session.round(options.jobId(), options.version(), options.priority)
    }
  }
  const page = shallowRef<Awaited<ReturnType<typeof getBotMessages>>>()
  const rows = shallowRef<JobActivity[]>([])
  const trace = shallowRef<BotTrace>()
  const error = shallowRef('')
  const connected = shallowRef(false)
  const checkingConnection = shallowRef(false)
  const checkingResult = shallowRef(false)
  const liveUpdate = shallowRef<BotRoundLiveUpdate>()

  // Canonical row store keyed by stable row.id, plus itemId -> row.id lookup.
  const rowMap = new Map<number, JobActivity>()
  const keyMap = new Map<string, number>()
  // Live rows are wrapped in `shallowReactive` so text deltas mutate only that row's text.
  const displayed = new Map<number, { source: JobActivity; row: JobActivity }>()
  const pendingText = new Map<number, JobActivity>()
  let lastTool = 0

  let structureChanged = false
  let frameId: number | undefined
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined
  let activeRefresh: (() => Promise<void>) | undefined

  function cancelPublish() {
    if (frameId !== undefined) {
      cancelAnimationFrame(frameId)
      frameId = undefined
    }
    if (hiddenTimer !== undefined) {
      clearTimeout(hiddenTimer)
      hiddenTimer = undefined
    }
  }

  function publish() {
    cancelPublish()
    for (const [id, source] of pendingText) {
      const view = displayed.get(id)
      if (view && rowMap.get(id) === source) {
        // Visibility is structural. Only re-partition the round when a blank
        // message becomes visible (or is cleared), not for every token.
        if (source.kind === 'message' && Boolean(view.row.text.trim()) !== Boolean(source.text.trim())) {
          structureChanged = true
        }
        view.row.text = source.text
        view.row.toolBreaks = source.toolBreaks
        view.row.updatedEventId = source.updatedEventId
        view.source = source
      }
    }
    pendingText.clear()

    if (structureChanged) {
      structureChanged = false
      rows.value = [...rowMap.values()]
        .sort((a, b) => a.id - b.id)
        .map((source) => {
          if (!isLiveTextRow(source)) {
            displayed.delete(source.id)
            return source
          }
          const existing = displayed.get(source.id)
          if (existing) {
            if (existing.source !== source) {
              Object.assign(existing.row, source)
              existing.source = source
            }
            return existing.row
          }
          const reactiveRow = shallowReactive({ ...source })
          displayed.set(source.id, { source, row: reactiveRow })
          return reactiveRow
        })
    }
  }

  function schedulePublish() {
    if (frameId !== undefined || hiddenTimer !== undefined) return
    if (typeof document !== 'undefined' && document.hidden) {
      hiddenTimer = setTimeout(publish, 32)
    } else {
      frameId = requestAnimationFrame(publish)
    }
  }

  if (typeof document !== 'undefined') {
    useEventListener(document, 'visibilitychange', () => {
      if (frameId === undefined && hiddenTimer === undefined) return
      cancelPublish()
      schedulePublish()
    })
  }

  function remember(incoming: JobActivity, textOnly = false): number {
    if (incoming.kind === 'tool') lastTool = Math.max(lastTool, incoming.updatedEventId)
    const key = incoming.itemId ? activityKey(incoming.kind, incoming.itemId, incoming.turnId) : undefined
    const knownId = key ? keyMap.get(key) : undefined
    const id = Math.min(knownId ?? incoming.id, incoming.id)
    const previous = rowMap.get(knownId ?? id)

    if (knownId !== undefined && knownId !== id) {
      rowMap.delete(knownId)
      const oldView = displayed.get(knownId)
      if (oldView) {
        displayed.delete(knownId)
        oldView.row.id = id
        displayed.set(id, oldView)
      }
    }

    let merged: JobActivity
    if (previous && previous.updatedEventId > incoming.updatedEventId) {
      // Live delta is ahead of HTTP snapshot: keep newer text/status, absorb authoritative extras.
      merged = {
        ...previous,
        citations: incoming.citations ?? previous.citations,
        displayPath: incoming.displayPath ?? previous.displayPath,
        projectLabel: incoming.projectLabel ?? previous.projectLabel,
        projectId: incoming.projectId ?? previous.projectId,
        toolSource: incoming.toolSource ?? previous.toolSource,
        commandDiagnostics: incoming.commandDiagnostics ?? previous.commandDiagnostics,
      }
    } else if (previous && previous.updatedEventId === incoming.updatedEventId && previous.text === incoming.text &&
      previous.status === incoming.status && previous.toolBreaks?.length === incoming.toolBreaks?.length &&
      previous.textTruncated === incoming.textTruncated && incoming.kind !== 'tool' && incoming.kind !== 'command') {
      merged = previous
    } else {
      merged = previous
        ? {
            ...previous,
            ...incoming,
            toolBreaks: incoming.toolBreaks,
            // Preserve live duration/createdAt if snapshot omits it
            createdAt: incoming.createdAt || previous.createdAt,
            durationMs: incoming.durationMs ?? previous.durationMs,
          }
        : incoming
    }

    const entry = merged.id === id ? merged : { ...merged, id }
    if (entry === previous && knownId === id) return id

    rowMap.set(id, entry)
    if (key) keyMap.set(key, id)

    if (
      textOnly
      && !structureChanged
      && displayed.has(id)
      && isLiveTextRow(entry)
      && previous?.status === entry.status
      && previous?.durationMs === entry.durationMs
    ) {
      pendingText.set(id, entry)
    } else {
      structureChanged = true
    }
    return id
  }

  function mergeSnapshot(incoming: readonly JobActivity[]) {
    for (const row of incoming) {
      remember(row, false)
    }
    publish()
  }

  function reset() {
    automaticContext = undefined
    contextStatus = undefined
    cancelPublish()
    rowMap.clear()
    keyMap.clear()
    displayed.clear()
    pendingText.clear()
    structureChanged = false
    lastTool = 0
    page.value = undefined
    rows.value = []
    trace.value = undefined
    error.value = ''
    connected.value = false
    checkingConnection.value = false
    checkingResult.value = false
    liveUpdate.value = undefined
  }

  function attach(jobId: string, signal: AbortSignal) {
    const owner = options.conversationId()
    let reconcileTimer: ReturnType<typeof setTimeout> | undefined
    let request: Promise<void> | undefined
    let newest = 0
    let readingThrough = 0
    const questions = new Map<number, WorkbenchFeedbackReceipt>()
    let result: WorkbenchFeedbackReceipt | undefined

    connected.value = false
    checkingConnection.value = Boolean(trace.value)
    liveUpdate.value = undefined

    const clearReconcileTimer = () => {
      if (reconcileTimer !== undefined) {
        clearTimeout(reconcileTimer)
        reconcileTimer = undefined
      }
    }

    signal.addEventListener('abort', () => {
      clearReconcileTimer()
      cancelPublish()
    }, { once: true })

    function acceptContext(value: unknown, job = options.currentJob()) {
      if (signal.aborted || job.id !== jobId || job.bot.conversationId !== owner || dshReadOnlyView.value) return
      const next = newestContext(job, contextStatus, value)
      if (!next || next === contextStatus) return
      contextStatus = next
      options.onContextStatus(next)
      if (trace.value) trace.value = { ...trace.value, contextStatus: next }
    }

    function refresh(): Promise<void> {
      // A read already in flight may predate the last input request. The host
      // can stay silent until the user answers, so don't lose that refresh.
      if (request && readingThrough < newest) {
        const target = newest
        return request.then(() => {
          if (!signal.aborted && readingThrough < target) return refresh()
        })
      }
      request ??= (async () => {
        readingThrough = newest
        const round = cached()
        // Mount a prepared terminal card at its real height before the
        // parent restores scroll, without briefly rendering its skeleton.
        const snapshot = !dshReadOnlyView.value && round?.snapshot()
        const results = snapshot && snapshot.page && snapshot.trace
          ? [{ status: 'fulfilled', value: snapshot.page }, { status: 'fulfilled', value: snapshot.trace }] as const
          : await Promise.allSettled([
            dshReadOnlyView.value ? null : round?.messages() ?? getBotMessages(owner, jobId, undefined, signal),
            round?.trace() ?? getBotTrace(owner, jobId, signal),
          ])
        if (signal.aborted) return
        if (results[0].status === 'fulfilled' && results[0].value && results[0].value.cursor >= (page.value?.cursor ?? 0)
          && (!page.value?.terminal || results[0].value.terminal)) {
          page.value = results[0].value
          mergeSnapshot(page.value.items)
        }
        if (results[1].status === 'fulfilled' && results[1].value.job.id === jobId
          && (!trace.value?.terminal || results[1].value.terminal)
          && (!trace.value || results[1].value.job.updatedAt >= trace.value.job.updatedAt || results[1].value.terminal && !trace.value.terminal)) {
          const next = results[1].value
          const received = new Map<number, WorkbenchFeedbackReceipt>()
          for (const question of next.questions) {
            const receipt = questions.get(question.eventId)
            if (receipt) received.set(question.eventId, receipt)
            questions.delete(question.eventId)
          }
          liveUpdate.value = trace.value?.job.id === jobId
            ? { questions: received, result }
            : undefined
          if (!next.viewerAccess?.restricted) acceptContext(next.contextStatus, next.job)
          if (!contextStatus && !dshReadOnlyView.value && next.job.bot.conversationId === owner) {
            const reading = lastTraceReading(next)
            if (reading) {
              const measured = new Date(Date.parse(next.job.createdAt) + reading.reportedAt)
              options.onContextUsage({
                ...reading, model: next.job.bot.runtime?.model ?? null, warningLevel: 'unknown',
                reportedAt: Number.isFinite(measured.valueOf()) ? measured.toISOString() : '',
              })
            }
          }
          trace.value = contextStatus && !next.viewerAccess?.restricted ? { ...next, contextStatus } : next
          options.onTraceJobUpdated(next.job)
        }
        const rejected = results.find(item => item.status === 'rejected')
        error.value = rejected?.status === 'rejected' ? errorMessage(rejected.reason) : ''
      })().finally(() => {
        request = undefined
      })
      return request
    }

    activeRefresh = refresh

    function scheduleReconcile(delayMs = 260) {
      if (reconcileTimer !== undefined || signal.aborted) return
      reconcileTimer = setTimeout(() => {
        reconcileTimer = undefined
        void refresh()
      }, delayMs)
    }

    function disconnect() {
      connected.value = false
      checkingConnection.value = !checkingResult.value
      if (checkingConnection.value) questions.clear()
    }

    void (async () => {
      await refresh()
      if (signal.aborted || options.isTerminal()) return
      // Read-only DSH may read this round's trace, but not the message or job stream.
      if (dshReadOnlyView.value) {
        const poll = async () => {
          if (signal.aborted || options.isTerminal()) return
          if (!document.hidden) await refresh()
          if (!signal.aborted && !options.isTerminal()) reconcileTimer = setTimeout(poll, 3000)
        }
        reconcileTimer = setTimeout(poll, 3000)
        return
      }
      try {
        newest = page.value?.cursor ?? 0
        connected.value = true
        checkingConnection.value = false
        await streamJob(jobId, newest, signal, (event) => {
          if (signal.aborted || event.jobId !== jobId || event.id <= newest) return
          newest = event.id
          const payload = objectValue(event.payload)

          if (event.kind === 'botContextStatus') {
            if (!trace.value?.viewerAccess?.restricted) acceptContext(payload)
            return
          }
          if (event.kind === 'inputRequested' && objectValue(payload.request).protocolMethod === 'bot/askQuestion') {
            const receipt = options.captureFeedback()
            if (receipt) questions.set(event.id, receipt)
          } else if (event.kind === 'botContextReduced' || event.kind === 'hostCompacted' ||
              (event.kind === 'botContextInjection' && payload.automaticContext)) {
            automaticContext = event.kind === 'hostCompacted' ? undefined :
              (event.kind === 'botContextReduced' ? payload : payload.automaticContext) as BotAutomaticContext
            options.onContextUsage({ used:null, size:null, ratio:null, warningLevel:'unknown', automaticContext,
              model:options.currentJob().bot.runtime?.model ?? null, reportedAt:new Date().toISOString() })
          } else if (event.kind === 'acpContextUsage') {
            const used = typeof payload.used === 'number' && Number.isFinite(payload.used) && payload.used >= 0 ? Math.round(payload.used) : null
            const size = typeof payload.size === 'number' && Number.isFinite(payload.size) && payload.size > 0 ? Math.round(payload.size) : null
            if (used !== null && size !== null) {
              const ratio = used / size
              const warningLevel: BotContextUsageSnapshot['warningLevel'] = ratio >= 0.9 ? 'warn90' : ratio >= 0.75 ? 'warn75' : 'none'
              options.onContextUsage({
                automaticContext, used,
                size,
                ratio,
                warningLevel,
                model: options.currentJob().bot.runtime?.model ?? null,
                reportedAt: new Date().toISOString(),
              })
            } else {
              options.onContextUsage({ automaticContext, used, size, ratio:null, warningLevel:'unknown',
                model:options.currentJob().bot.runtime?.model ?? null, reportedAt:new Date().toISOString() })
            }
          } else if (event.kind === 'finished') {
            checkingResult.value = true
            result = options.captureFeedback()
          }

          // Fold live conversation events directly on the client for instant, jank-free streaming.
          const lookup = (key: string) => rowMap.get(keyMap.get(key) ?? -1)
          const folded = conversationEvent(event, lookup)
          if (folded) {
            if (folded.kind === 'message' && folded.itemId && lastTool) {
              const prior = lookup(activityKey('message', folded.itemId, folded.turnId))
              if (prior && !isTextDeltaEvent(event) && !folded.text.startsWith(prior.text)) {
                delete folded.toolBreaks
              } else if (prior?.text && prior.updatedEventId < lastTool && folded.text.length > prior.text.length) {
                folded.toolBreaks = [...(prior.toolBreaks ?? []), prior.text.length]
              }
            }
            remember(folded, isTextDeltaEvent(event))
            schedulePublish()
          }

          // Only reconcile authoritative HTTP snapshots on structural events, never on pure text deltas.
          if (event.kind === 'finished') {
            clearReconcileTimer()
            void refresh()
          } else if (event.kind === 'piPlan' || event.kind === 'inputRequested' || event.kind === 'inputResolved') {
            scheduleReconcile(120)
          } else if (!isNonStructuralLiveEvent(event)) {
            scheduleReconcile(420)
          }
        })

        if (!signal.aborted) {
          disconnect()
          clearReconcileTimer()
          await refresh()
          if (!options.isTerminal()) {
            error.value = '实时更新已中断。可以补读原轮。'
          }
        }
      } catch (cause) {
        if (!signal.aborted) {
          disconnect()
          error.value = errorMessage(cause)
        }
      }
    })()
  }

  onScopeDispose(() => {
    cancelPublish()
    activeRefresh = undefined
  })

  return {
    page,
    rows,
    trace,
    error,
    connected,
    checkingConnection,
    checkingResult,
    liveUpdate,
    older: (before, signal) => cached()?.messages(before) ?? getBotMessages(options.conversationId(), options.jobId(), before, signal),
    mergeSnapshot,
    refreshNow: () => activeRefresh?.() ?? Promise.resolve(),
    attach,
    reset,
  }
}

export function isTerminalBotRound(status: string): boolean {
  return terminalJob(status)
}
