import { computed, onScopeDispose, reactive, shallowRef, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { useDebounceFn, useEventListener, useOnline } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { InvalidMatterSnapshot, listBotMatters, submitBotMatter, type MatterCommand, type MatterList } from '@/services/workbench-matters'
import { isClosedMatter } from '../schemas/channel-matter'

export function useBotMatters(selected: Ref<string>, isChannel: Ref<boolean>, archived: Ref<boolean>) {
  const route = useRoute()
  const { sourceState, changesError } = useWorkbench()
  const stalled = computed(() => sourceState.value?.runtimeHealth?.status === 'stalled')
  const online = useOnline()
  const activityOnly = computed(() => !!selected.value && !isChannel.value)
  const source = computed(() => expired.value || (activityOnly.value && dshReadOnlyView.value) ? null : activityOnly.value ? '' : selected.value)
  const activity = shallowRef<MatterList['activity']>()
  const resync = shallowRef(false)
  const snapshot = shallowRef<MatterList>()
  const readError = shallowRef('')
  const notice = shallowRef('')
  const loading = shallowRef(false)
  const pending = shallowRef('')
  const busy = shallowRef(false)
  const uncertain = computed(() => !online.value || !!changesError.value || stalled.value || resync.value ||
    !!readError.value || (!!pending.value && !busy.value))
  const canInspectScopes = computed(() => !dshReadOnlyView.value && !dshWorkbenchView.value && !!snapshot.value?.permissions.canManage)
  const items = computed(() => snapshot.value?.matters ?? [])
  const unfinished = computed(() => items.value.filter(item => !isClosedMatter(item)))
  const currentId = computed(() => isChannel.value && typeof route.query.matter === 'string' ? route.query.matter : '')
  const current = computed(() => items.value.find(item => item.id === currentId.value))
  const summaryOnly = computed(() => activityOnly.value || dshReadOnlyView.value || !snapshot.value?.permissions?.canCoordinate)
  const authorized = computed(() => Boolean(source.value && online.value && !resync.value && !archived.value && !dshReadOnlyView.value
    && snapshot.value?.permissions?.canCoordinate && !readError.value && !pending.value))
  const emergencyOnly = computed(() => authorized.value && (stalled.value || !!changesError.value))
  const canCoordinate = computed(() => authorized.value && !emergencyOnly.value)
  const canStop = computed(() => authorized.value && canInspectScopes.value)
  const canManage = computed(() => canCoordinate.value && canInspectScopes.value)
  const projectOptions = computed(() => snapshot.value?.projectsByAssistant ?? [])
  const capabilities = computed(() => snapshot.value?.capabilities ?? [])
  const key = (id: string) => (dshWorkbenchView.value ? 'yss.bot.dsh.matter.' : 'yss.bot.matter.') + id
  let controller: AbortController | undefined
  let generation = 0
  let resyncVersion = 0
  let queued = false

  // Keep incoming changes behind an explicit approval/receipt read. Coalesce bursts into one fresh read.
  const invalidate = useDebounceFn(() => {
    if (loading.value || busy.value) queued = true
    else void refresh()
  }, 180, { maxWait: 1200 })

  function drain() {
    if (queued && !loading.value && !busy.value) {
      queued = false
      void invalidate()
    }
  }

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
    const observed = resyncVersion
    queued = false
    const requestId = verify ? pending.value : ''
    loading.value = true
    try {
      const data = await listBotMatters(id, read.signal, requestId, activityOnly.value ? 'only' : 'include')
      if (read.signal.aborted || source.value !== id) return
      const prior = snapshot.value?.permissions
      if (prior && (prior.canManage !== data.permissions.canManage || prior.canCoordinate !== data.permissions.canCoordinate)) generation++
      if (id && data.permissions.canCoordinate && snapshot.value?.permissions.canManage === data.permissions.canManage &&
        data.matters.some(row => items.value.some(old => old.id === row.id && old.version > row.version))) {
        readError.value = '读取到较早的事项版本，请重新核对。'
        return
      }
      activity.value = !dshReadOnlyView.value && data.permissions.canCoordinate ? data.activity : undefined
      snapshot.value = activityOnly.value ? undefined : data
      resync.value = observed !== resyncVersion
      readError.value = ''
      if (requestId && requestId === pending.value && data.receipt && ['accepted', 'notAccepted'].includes(data.receipt.state)) {
        remember(id, '')
        notice.value = data.receipt.state === 'accepted' ? '原操作已受理，事项状态已更新。' : '原操作未受理，请核对后重新提交。'
        return data.receipt
      }
    } catch (cause) {
      if (read.signal.aborted || source.value !== id) return
      if (cause instanceof InvalidMatterSnapshot || (cause instanceof ApiError && [401, 403, 404].includes(cause.status))) {
        generation++
        snapshot.value = undefined
        activity.value = undefined
      }
      readError.value = errorMessage(cause)
    } finally {
      if (!read.signal.aborted) {
        loading.value = false
        drain()
      }
    }
  }

  watch([source, activityOnly, dshReadOnlyView, dshWorkbenchView], ([id, , readOnly, dsh], prior) => {
    generation++
    queued = false
    invalidate.cancel()
    if (id === null || readOnly || prior[2] !== readOnly || prior[3] !== dsh) activity.value = undefined
    controller?.abort()
    snapshot.value = undefined
    readError.value = notice.value = pending.value = ''
    loading.value = false
    if (id === null) return
    try { pending.value = id && localStorage.getItem(key(id)) || '' } catch { /* No persistent storage. */ }
    void refresh()
  }, { immediate: true, flush: 'sync' })
  function recheck() {
    resyncVersion++
    resync.value = true
    void invalidate()
  }
  useRealtimeTopic(['bots:overview', 'directory'], event => {
    if (event.type === 'resync') recheck()
    else void invalidate()
  }, { includeResync: true })
  useEventListener(window, 'online', recheck)
  useEventListener(document, 'visibilitychange', () => { if (!document.hidden) recheck() })
  watch([stalled, changesError], ([blocked,error]) => { if (!blocked && !error) recheck() }, { flush: 'sync' })
  onScopeDispose(() => { generation++; queued = false; controller?.abort(); invalidate.cancel() })

  async function submit(command: MatterCommand) {
    const id = source.value
    const urgent = command.action === 'takeover' || (canStop.value && ['pauseWrites', 'terminate', 'revokeScope', 'revokeInvite', 'rejectScope'].includes(command.action))
    if (!id || busy.value || (!canCoordinate.value && !(urgent && emergencyOnly.value))) throw new Error('当前不能办理，请先核对权限和待处理请求。')
    if ('matterId' in command && (command.matterId !== current.value?.id || current.value.version !== command.version))
      throw new Error('事项已更新，请关闭后重新核对。')
    // A request may outlive its channel or the privileges used to submit it.
    const origin = generation
    const isCurrent = () => origin === generation && source.value === id && pending.value === command.requestId
    busy.value = true
    notice.value = ''
    remember(id, command.requestId)
    try {
      const { matter, notice: detail } = await submitBotMatter(id, command)
      if (!isCurrent()) throw new Error('事项上下文已切换。')
      remember(id, '')
      if (id === source.value && snapshot.value) {
        notice.value = detail ?? ''
        if (!items.value.some(item => item.id === matter.id && item.version > matter.version))
          snapshot.value = { ...snapshot.value, matters: [matter, ...items.value.filter(item => item.id !== matter.id)] }
        void refresh()
      }
      return matter
    } catch (cause) {
      if (!isCurrent()) throw new Error('频道或权限已变化，请在原频道核对原操作。')
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500
        && cause.status !== 408 && !cause.context.uncertain) {
        remember(id, '')
        if (id === source.value && [403, 409].includes(cause.status)) {
          if (cause.status === 403) { activity.value = undefined; snapshot.value = undefined }
          if (cause.status === 409 && command.action === 'sign') notice.value = '签收未生效。请核对最新版本、证据和未完成项。'
          void refresh()
        }
        throw cause
      }
      throw new Error('办理结果待核对，已保留输入。请先核对原操作。')
    } finally {
      busy.value = false
      drain()
    }
  }

  return reactive({ activity, uncertain, canInspectScopes, items, current, currentId, unfinished, projectOptions, capabilities, readError, notice, pending, loading, busy,
    canCoordinate, canManage, summaryOnly, emergencyOnly, canStop, stalled, refresh, submit, invalidate })
}
