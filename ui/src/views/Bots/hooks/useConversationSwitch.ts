import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter, type RouteLocationNormalized } from 'vue-router'
import { withTimeout } from '@/lib/abort'
import { dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { getBotConversation, type BotCatalog, type BotConversationView } from '@/services/workbench-bots'
import { terminalJob } from '@/services/workbench-platform'
import { provideBotHistory } from './botHistory'
import { readChannelRoster, type Roster } from '@/services/channel-roster'
import { readDirectRequests, supportsDirect } from './useDirectRequests'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'

interface Incoming {
  id: string
  view?: BotConversationView
  error?: string
  channel?: { roster?: Roster; error?: string }
  direct?: { items?: DirectRequest[]; error?: string }
}

// Keep the route, draft and displayed conversation together until the next
// timeline is ready. Only the incoming navigation may consume these reads.
export function useConversationSwitch(catalog: Ref<BotCatalog | undefined>, view: Ref<BotConversationView | undefined>,
  readingTarget: (id: string) => string | undefined) {
  const switchingTo = shallowRef('')
  const prepareHistory = provideBotHistory(() => view.value?.conversation.id)
  let controller: AbortController | undefined
  let destination: RouteLocationNormalized | undefined
  let incoming: Incoming | undefined

  function cancel() {
    controller?.abort()
    controller = undefined
    destination = undefined
    incoming = undefined
    switchingTo.value = ''
  }
  onScopeDispose(cancel)
  onBeforeRouteLeave(cancel)
  onScopeDispose(useRouter().afterEach((to, _, failure) => {
    if (failure && to === destination) cancel()
  }))
  watch([expired, dshWorkbenchView, dshReadOnlyView], cancel, { flush: 'sync' })

  onBeforeRouteUpdate(async (to, from) => {
    cancel()
    const id = to.query.conversation
    if (typeof id !== 'string' || !id || id === from.query.conversation ||
      !view.value || view.value.conversation.id !== from.query.conversation || expired.value) return

    const read = controller = new AbortController()
    destination = to
    const { signal, dispose } = withTimeout(read.signal, 10000)
    switchingTo.value = id
    const next: Incoming = { id }
    try {
      const data = await getBotConversation(id, signal)
      signal.throwIfAborted()
      if (data.conversation.id !== id) throw new Error('话题已变化，请重新读取。')
      next.view = data
      const target = to.query.round || readingTarget(id)
      const job = data.rounds.find(row => row.id === target) ?? data.rounds.at(-1)
      const history = job && terminalJob(job.status) && job.bot.conversationId === id && !dshReadOnlyView.value
        ? prepareHistory(id, job, read.signal) : undefined
      const owner = data.conversation.ownerId
      // Member capability probes can be slow. Only gate history on the
      // roster when its permissions determine which answers may be shown.
      if (data.channelAnswers?.length && catalog.value?.catalog.channels.some(item => item.id === owner)) {
        next.channel = await readChannelRoster(id, signal)
          .then(roster => ({ roster }), cause => ({ error: errorMessage(cause) }))
      } else if (catalog.value?.catalog.assistants.some(item => item.id === owner) && supportsDirect(data)) {
        next.direct = await readDirectRequests(id, signal).catch(cause => ({ error: errorMessage(cause) }))
      }
      if (history) await history
    } catch (cause) {
      next.error = errorMessage(cause)
    } finally {
      dispose()
    }
    if (read.signal.aborted) return false
    incoming = next
  })

  function initial(id: string) {
    return incoming?.id === id ? incoming : undefined
  }
  return { switchingTo, cancel, initial }
}
