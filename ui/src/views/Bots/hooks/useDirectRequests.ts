import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { apiRequest, errorMessage } from '@/services/workbench'
import { asksForAnswer, asksForStatus, needsCoordination } from '@yss/protocol/contracts/bot-channel-routing.js'
import { instructionText } from '@yss/protocol/contracts/bot-matter-control.js'
import type { DirectRequest, DirectTarget } from '@yss/protocol/contracts/bot-direct.js'
import { matterStatusLabels } from '../schemas/channel-matter'

export function directState(item: DirectRequest) {
  if (!item.link) return ''
  const { status, pendingAuthorization, paused, delivered, revoked } = item.link
  if (status === 'terminated') return revoked ? '频道 · 授权已撤回' : '频道 · 已停止'
  if (status === 'completed') return delivered ? '频道 · 已交付' : '频道 · 已办结'
  if (paused && status !== 'stopping') return '频道 · 已暂停'
  return '频道 · ' + (pendingAuthorization && !['terminated', 'completed', 'stopping'].includes(status)
    ? '待授权' : status === 'running' ? '进行中' : matterStatusLabels[status])
}

// Decisions are handled on the original channel receipt, never by the private assistant.
export function isChannelDecision(prompt: string, active = true) {
  const text = instructionText(prompt).replace(/[\s。！!]+/g, '')
  // A closed handoff must not capture a bare "继续" in a later private conversation.
  const subject = /^(?:请)?(?:原|当前|上次的)?频道(?:里|中|内)?(?:的)?(?:工作|任务|事项)?[,、:]?/
  const command = text.replace(subject, '')
  if (/^(?:请)?(?:继续(?:执行|推进)?|暂停|停止|恢复|撤回|终止|批准|授权)(?:上次|之前|原来|刚才|那次|当前|这次|原)?的?(?:转交(?:给)?(?:频道)?|频道)(?:里|中|内)?的?原?(?:那个|那件|这件|这项|上次)?(?:工作|事项|任务|交办|授权|开发)?$/.test(text)) return true
  if (!active && command === text) return false
  return /^(?:请)?(?:先停一下|暂停|停止|继续|恢复|撤回授权|恢复自动推进|确认(?:按|采用|改用)?第[一二三四五六七八九十百\d]+版(?:继续|执行|推进)?|同意授权|授权本次)$/.test(command)
}

// Only propose a private preview. No channel request is sent by this decision.
export function suggestsHandoff(prompt: string) {
  const text = instructionText(prompt)
  if (!text || /[?？]|^(?:请问|为何|如何|怎么|解释|介绍|能否|能不能|是否)|(?:给|提).{0,6}建议|先给方案|只(?:问|聊|讨论)|(?:仅|只)(?:限|让|由|需要)?(?:你|本人|本助手)|(?:不用|不要|不许|禁止|无需|别|暂不)(?:再)?(?:转交|转发|协作|联调|委派|交给|安排)|别动代码/.test(text)
      || asksForAnswer(text) || asksForStatus(text)) return false
  if (/(?:转交|转到|交给|移交).{0,16}(?:频道|团队|多人|前后端)/.test(text)) return true
  return needsCoordination(text) && /前后端|多人|多位|各方|多方|跨(?:团队|仓|工程)|独立(?:验收|验证|复验|测试)|联调|分工|(?:请|帮我|让).{0,8}(?:协调|安排|委派|组织)|前端.{0,28}后端|后端.{0,28}前端/.test(text)
}

// Seed only a task category and explicit version. Never copy free text, attachments or notes.
export function initialSummary(prompt: string) {
  const text = instructionText(prompt)
  const version = text.match(/第\s*\d{1,5}\s*版/)?.[0] ?? ''
  const work = /前后端/.test(text) && /开发|做完|实现/.test(text) ? '前后端开发' : ''
  const verify = /联调|组合实测/.test(text) ? '联调' : /验收|验证/.test(text) ? '独立验收' : ''
  const task = [work, verify].filter(Boolean).join('和')
  if (!task || /(?:先|只|仅|不要|不许|禁止|无需|别|暂不).{0,5}(?:改代码|实现|开发|修复|验收|联调)/.test(text)) return ''
  return '请' + (/规格|spec/i.test(text) ? '按 Spec ' + version : version ? '按' + version : '') + '完成' + task + '。仅交付隔离成果，不发布。'
}

const path = (id: string) => '/api/bots/conversations/' + encodeURIComponent(id) + '/direct'
export const directPreview = (id: string, request: string, conversationId: string, summary: string, signal: AbortSignal) =>
  apiRequest<DirectTarget>(path(id) + '/preview', { body: { id: request, conversationId, summary }, signal, trackIntent: false })
export const directCancel = (id: string, request: string) =>
  apiRequest<{ cancelled: true }>(path(id) + '/cancel', {
    body: { id: request }, trackIntent: false, retryUncertain: false,
  })
export const directConfirm = (id: string, request: string, target: DirectTarget, summary: string) =>
  apiRequest<{ accepted: true } | { accepted: false; target: DirectTarget }>(path(id) + '/confirm', {
    body: { id: request, summary, conversationId: target.conversationId, fingerprint: target.fingerprint },
    trackIntent: false, retryUncertain: false,
  })
export const directPrepare = (id: string, prompt: string, version: number, draftVersion: number, localOnly: boolean) =>
  apiRequest<{ id: string }>(path(id) + '/prepare', {
    body: { requestId: crypto.randomUUID(), version, draftVersion, prompt, localOnly: localOnly || undefined },
    trackIntent: false, retryUncertain: false,
  })
export const directRetry = (id: string, roundId: string, version: number, scope: { homeId?: string; scopeRef?: string; scopeVersion?: string }) =>
  apiRequest(path(id) + '/retry', { body: { roundId, version, ...scope }, trackIntent: false, retryUncertain: false })

export function useDirectRequests(source: Ref<string>) {
  const items = shallowRef<DirectRequest[]>([])
  const readError = shallowRef('')
  const previewOpen = shallowRef(false)
  const pending = computed(() => items.value.find(item => item.pending))
  const recent = computed(() => items.value.findLast(item => item.link))
  const linked = computed(() => {
    const latest = recent.value
    return latest?.link && !latest.link.revoked && !['terminated', 'completed', 'stopping'].includes(latest.link.status)
      ? latest : undefined
  })
  let read: AbortController | undefined

  async function refresh() {
    const id = source.value
    if (!id) return
    invalidate.cancel()
    read?.abort()
    const current = new AbortController()
    read = current
    try {
      const result = await apiRequest<{ items: DirectRequest[] }>(path(id), { signal: current.signal })
      if (current.signal.aborted || id !== source.value) return
      items.value = result.items
      readError.value = ''
      return result.items
    } catch (error) {
      if (current.signal.aborted) return
      items.value = []
      readError.value = errorMessage(error)
    } finally {
      if (read === current) read = undefined
    }
  }

  // Never abort a click's authorization check for a reconnect or realtime notification.
  const invalidate = useDebounceFn(() => {
    if (read) void invalidate()
    else void refresh()
  }, 180, { maxWait: 1200 })
  watch(source, () => {
    read?.abort()
    invalidate.cancel()
    items.value = []
    previewOpen.value = false
    readError.value = ''
    void refresh()
  }, { immediate: true, flush: 'sync' })
  watch(() => pending.value?.id, () => { previewOpen.value = false }, { flush: 'sync' })
  useRealtimeTopic(() => source.value ? ['bots:overview', 'directory'] : null, () => void invalidate(), { includeResync: true })
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void invalidate() })
  useEventListener(window, 'online', () => void invalidate())
  onScopeDispose(() => { read?.abort(); invalidate.cancel() })
  return { items, pending, linked, recent, previewOpen, readError, refresh }
}
