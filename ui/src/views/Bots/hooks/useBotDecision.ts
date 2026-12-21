import { computed, shallowRef, watch } from 'vue'
import { ApiError, errorMessage, pendingRequests, resolvePendingRequest } from '@/services/workbench'
import { answerJob, terminalJob } from '@/services/workbench-platform'
import type { BotGuiApproval, BotRound, BotWriteApproval } from '@/services/workbench-bots'

export function pendingInput(job: string, id: string) {
  return pendingRequests.value.find(item => item.requestId === id && item.path === '/api/jobs/' + encodeURIComponent(job) + '/input')
}

// A transport failure is not a refusal. Only reread the same round until its
// matching request is answered or has been invalidated by the host.
export function useBotDecision(
  job: () => Pick<BotRound, 'id' | 'status'>,
  source: () => BotWriteApproval | BotGuiApproval | undefined,
  blocked: () => boolean,
  refresh: () => Promise<void>,
  updated: (round: BotRound) => void,
) {
  const failure = shallowRef('')
  const conflict = shallowRef('')
  const posting = shallowRef(false)
  const verifying = shallowRef(false)
  const accepted = shallowRef(false)
  const intent = computed(() => {
    const request = source()
    return request && pendingInput(job().id, request.id)
  })
  const uncertain = computed(() => intent.value?.status === 'uncertain')
  const busy = computed(() => posting.value || !!intent.value || accepted.value || !!conflict.value)
  watch(() => source()?.id, () => {
    failure.value = conflict.value = ''
    accepted.value = false
  })
  watch([source, uncertain, () => job().status], ([request, unknown, status]) => {
    if (!request || (request.status === 'pending' && !terminalJob(status))) return
    if (unknown) resolvePendingRequest(request.id)
    accepted.value = false
    failure.value = ''
  }, { immediate: true })

  async function check() {
    if (verifying.value) return
    verifying.value = true
    try { await refresh() }
    finally { verifying.value = false }
  }

  async function decide(choice: 'allow' | 'deny') {
    const request = source()
    if (blocked() || request?.status !== 'pending' || busy.value) return
    posting.value = true
    failure.value = ''
    try {
      const response = await answerJob(job().id, request.id, choice, { retryUncertain: false, persistInBrowser: true })
      if (source()?.id !== request.id) return
      accepted.value = source()?.status === 'pending'
      if (response?.id === job().id && 'bot' in response && response.bot) updated(response as BotRound)
    } catch (cause) {
      if (source()?.id !== request.id) return
      if (cause instanceof ApiError && String(cause.context.oppositeDecision) === 'true') {
        conflict.value = cause.message
      } else if (!uncertain.value) {
        failure.value = errorMessage(cause)
      }
    } finally {
      posting.value = false
    }
    await check()
  }

  return { busy, failure, conflict, uncertain, verifying, check, decide }
}
