import { computed, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import type { BotContextStatusSnapshot, BotContextUsageSnapshot, BotConversationView, BotRound, BotRuntime } from '@/services/workbench-bots'
import { terminalJob } from '@/services/workbench-platform'
import { contextPhase, lastOnly, newestContext, sameModel } from '../schemas/bot-context'

export interface BotContextSelection {
  multiple?: number
  candidates?: Array<{ id: string; label: string }>
  unmatched?: boolean
  job?: BotRound
  status?: BotContextStatusSnapshot
  usage?: BotContextUsageSnapshot | null
  pending?: boolean
}

export function useBotContext(
  view: Ref<BotConversationView | undefined>,
  selection: () => {
    memberId?: string
    runtime?: BotRuntime
    channel: boolean
    explicit: boolean
    project?: string
    pending?: string
    readOnly: boolean
  },
) {
  const inspectedJob = shallowRef<string>()
  const live = shallowReactive(new Map<string, { status?: BotContextStatusSnapshot; usage?: BotContextUsageSnapshot }>())
  watch([() => view.value?.conversation.id, () => view.value?.conversation.contextStart,
    () => view.value?.contextSession?.invalidatedNeedsFresh, () => selection().readOnly], () => {
    live.clear()
    inspectedJob.value = undefined
  }, { flush: 'sync' })
  watch([() => selection().explicit, () => selection().memberId], () => { inspectedJob.value = undefined })

  function onContext(job: BotRound, update: { status?: BotContextStatusSnapshot; usage?: BotContextUsageSnapshot }) {
    const current = view.value
    if (!current || current.contextSession?.invalidatedNeedsFresh || job.bot.conversationId !== current.conversation.id ||
        job.bot.contextStart !== current.conversation.contextStart || selection().readOnly) return
    const previous = live.get(job.id)
    if (update.status) {
      const status = newestContext(job, previous?.status, update.status)
      if (status && status !== previous?.status) live.set(job.id, { status })
    } else if (update.usage && !previous?.status && sameModel(update.usage.model, job.bot.runtime.model)) {
      live.set(job.id, { usage: update.usage })
    }
  }

  const selectedContext = computed<BotContextSelection>(() => {
    const current = view.value
    if (!current || current.contextSession?.invalidatedNeedsFresh) return {}
    const { memberId, explicit, channel, runtime, project, pending, readOnly } = selection()
    const { conversation, contextSession } = current
    const matches = current.rounds.filter(({ bot }) => bot.conversationId === conversation.id &&
      bot.contextStart === conversation.contextStart && (!explicit || !memberId || bot.assistantId === memberId))
    const active = matches.filter(job => !terminalJob(job.status))
    const candidates = active.length > 1 && !readOnly ? active.map((row, i) =>
      ({ id: row.id, label: `${i + 1} · ${row.bot.assistantName}` })) : undefined
    const focused = active.length > 1 ? active.find(row => row.id === inspectedJob.value) : active[0]
    if (active.length > 1 && !focused) return { multiple: active.length, candidates }
    if (!active.length && pending && (!memberId || pending === memberId)) return { pending: true }
    // A running job owns its actual runtime, even if the user is preparing a different next turn.
    const job = focused ?? (memberId && runtime ? matches.findLast(({ bot }) =>
      bot.assistantId === memberId && bot.runtime?.host === runtime.host && sameModel(bot.runtime.model, runtime.model) &&
      (bot.checkout?.projectId ?? 'no_project') === (project ?? 'no_project')) : undefined)
    if (job) {
      const entry = live.get(job.id)
      const status = readOnly ? undefined : newestContext(job, entry?.status)
      if (status || entry?.usage || active.length || lastOnly(contextPhase(job))) {
        return { job, status, candidates, usage: entry?.usage }
      }
    } else if (memberId && matches.some(row => row.bot.assistantId === memberId)) {
      // A member record has no project key. A different checkout/model cannot certify that fallback.
      return { unmatched: true }
    }
    // Legacy sessions carry no job identity. Never use them for a running or failed job.
    if (!channel && runtime?.model && contextSession?.host === runtime.host &&
        sameModel(contextSession.contextUsage?.model ?? null, runtime.model)) return { usage: contextSession.contextUsage }
    return {}
  })
  function inspectContextJob(id: string) {
    if (selectedContext.value.candidates?.some(job => job.id === id)) {
      inspectedJob.value = inspectedJob.value === id ? undefined : id
    }
  }

  return { selectedContext, onContext, inspectContextJob }
}
