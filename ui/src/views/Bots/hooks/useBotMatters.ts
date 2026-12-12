import { computed, onScopeDispose, reactive, shallowRef, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { listBotMatters, submitBotMatter, type MatterCommand, type MatterList } from '@/services/workbench-matters'
import { isClosedMatter } from '../schemas/channel-matter'

export function useBotMatters(selected: Ref<string>, isChannel: Ref<boolean>, archived: Ref<boolean>) {
  const route = useRoute()
  const { sourceState } = useWorkbench()
  const stalled = computed(() => sourceState.value?.runtimeHealth?.status === 'stalled')
  const source = computed(() => expired.value || (selected.value && !isChannel.value) ? null : selected.value)
  const snapshot = shallowRef<MatterList>()
  const readError = shallowRef('')
  const notice = shallowRef('')
  const loading = shallowRef(false)
  const pending = shallowRef('')
  const busy = shallowRef(false)
  const items = computed(() => snapshot.value?.matters ?? [])
  const unfinished = computed(() => items.value.filter(item => !isClosedMatter(item)))
  const currentId = computed(() => isChannel.value && typeof route.query.matter === 'string' ? route.query.matter : '')
  const current = computed(() => items.value.find(item => item.id === currentId.value))
  const summaryOnly = computed(() => dshReadOnlyView.value || !snapshot.value?.permissions?.canCoordinate)
  const authorized = computed(() => Boolean(source.value && !archived.value && !dshReadOnlyView.value
    && snapshot.value?.permissions?.canCoordinate && !readError.value && !pending.value))
  const canCoordinate = computed(() => authorized.value && !stalled.value)
  const emergencyOnly = computed(() => authorized.value && stalled.value)
  const canStop = computed(() => authorized.value && !dshWorkbenchView.value && !!snapshot.value?.permissions?.canManage)
  const canManage = computed(() => canCoordinate.value && !dshWorkbenchView.value && !!snapshot.value?.permissions?.canManage)
  const projectOptions = computed(() => snapshot.value?.projectsByAssistant ?? [])
  const key = (id: string) => (dshWorkbenchView.value ? 'yss.bot.dsh.matter.' : 'yss.bot.matter.') + id
  let controller: AbortController | undefined

  function remember(id: string, requestId: string) {
    if (id === source.value) pending.value = requestId
    try {
      if (requestId) localStorage.setItem(key(id), requestId)
      else localStorage.removeItem(key(id))
    } catch { /* The in-memory receipt still prevents resubmission. */ }
  }

  async function refresh(verify = false) {
    const id = source.value
    if (id === null) return
    controller?.abort()
    const read = controller = new AbortController()
    const requestId = verify ? pending.value : ''
    loading.value = true
    try {
      const data = await listBotMatters(id, read.signal, requestId)
      if (read.signal.aborted || source.value !== id) return
      snapshot.value = data
      readError.value = ''
      if (requestId && requestId === pending.value && data.receipt && ['accepted', 'notAccepted'].includes(data.receipt.state)) {
        remember(id, '')
        notice.value = data.receipt.state === 'accepted' ? '原操作已受理，事项状态已更新。' : '原操作未受理，请核对后重新提交。'
        return data.receipt
      }
    } catch (cause) {
      if (read.signal.aborted || source.value !== id) return
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) snapshot.value = undefined
      readError.value = errorMessage(cause)
    } finally {
      if (!read.signal.aborted) loading.value = false
    }
  }

  watch([source, dshReadOnlyView, dshWorkbenchView], ([id]) => {
    controller?.abort()
    snapshot.value = undefined
    readError.value = notice.value = pending.value = ''
    loading.value = false
    if (id === null) return
    try { pending.value = id && localStorage.getItem(key(id)) || '' } catch { /* No persistent storage. */ }
    void refresh()
  }, { immediate: true, flush: 'sync' })
  const invalidate = useDebounceFn(() => { if (!busy.value) void refresh() }, 180, { maxWait: 1200 })
  useRealtimeTopic(['bots:overview', 'directory'], () => void invalidate(), { includeResync: true })
  useEventListener(window, 'online', () => void invalidate())
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void invalidate() })
  onScopeDispose(() => { controller?.abort(); invalidate.cancel() })

  async function submit(command: MatterCommand) {
    const id = source.value
    const urgent = command.action === 'takeover' || (canStop.value && ['pauseWrites', 'terminate', 'revokeScope', 'revokeInvite', 'rejectScope'].includes(command.action))
    if (!id || busy.value || (!canCoordinate.value && !(urgent && emergencyOnly.value))) throw new Error('当前不能办理，请先核对权限和待处理请求。')
    if ('matterId' in command && (command.matterId !== current.value?.id || current.value.version !== command.version))
      throw new Error('事项已更新，请关闭后重新核对。')
    busy.value = true
    notice.value = ''
    remember(id, command.requestId)
    try {
      const { matter, notice: detail } = await submitBotMatter(id, command)
      remember(id, '')
      if (id === source.value && snapshot.value) {
        notice.value = detail ?? ''
        snapshot.value = { ...snapshot.value, matters: [matter, ...items.value.filter(item => item.id !== matter.id)] }
        void refresh()
      }
      return matter
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500
        && cause.status !== 408 && !cause.context.uncertain) {
        remember(id, '')
        if (id === source.value && [403, 409].includes(cause.status)) {
          if (cause.status === 409 && command.action === 'sign') notice.value = '签收未生效。请核对最新版本、证据和未完成项。'
          void refresh()
        }
        throw cause
      }
      throw new Error('办理结果待核对，已保留输入。请先核对原操作。')
    } finally {
      busy.value = false
    }
  }

  return reactive({ items, current, currentId, unfinished, projectOptions, readError, notice, pending, loading, busy,
    canCoordinate, canManage, summaryOnly, emergencyOnly, canStop, stalled, refresh, submit, invalidate })
}
