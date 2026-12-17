import { computed, shallowRef, watch, type Ref } from 'vue'
import { getBotConfiguration, type BotCatalog } from '@/services/workbench-bots'
import { getProjectVerifiers, getVerifierCapability, type StoredVerifierSpec } from '@/services/workbench-autonomy'
import type { DeliveryDraft } from '@/services/workbench-delivery'

/** Show only commands usable with the selected Bot and paths. The server rechecks every digest at dispatch. */
export function useDeliveryChecks(
  assistantId: Ref<string>, projectId: Ref<string>, catalog: Ref<BotCatalog>,
  allowChecks: Ref<boolean>, initial?: DeliveryDraft,
) {
  const verifiers = shallowRef<StoredVerifierSpec[]>([])
  const checkedIds = shallowRef<string[]>([])
  const checking = shallowRef(false)
  const checkError = shallowRef('')
  const botScope = shallowRef<string[]>([])
  const botWarning = shallowRef('')
  const loadingBot = shallowRef(false)
  const readOnlyBot = shallowRef(false)
  const scopeKnown = shallowRef(false)
  watch([assistantId, projectId, catalog], async ([bot, project], _, cleanup) => {
    const reader = new AbortController()
    cleanup(() => reader.abort())
    botScope.value = []
    botWarning.value = ''
    scopeKnown.value = false
    readOnlyBot.value = false
    loadingBot.value = false
    if (!bot || !project) return
    loadingBot.value = true
    try {
      const { options } = await getBotConfiguration(bot, project, undefined, reader.signal)
      if (reader.signal.aborted) return
      readOnlyBot.value = options.permission === 'readOnly'
      const folder = options.folders[project]
      if (folder?.mode === 'selected') botScope.value = Object.keys(folder.directories)
      if (folder?.mode === 'blocked' || (folder?.mode === 'selected' && !botScope.value.length)) {
        botWarning.value = '该 Bot 无权访问此工程，请更换 Bot 或工程。'
      }
      scopeKnown.value = true
    } catch {
      // The service still checks the real scope on create, prepare and send.
      if (!reader.signal.aborted) checkError.value = '暂时无法预读 Bot 权限，执行时将重新核对。'
    } finally {
      if (!reader.signal.aborted) loadingBot.value = false
    }
  }, { immediate: true })
  const supportsChecks = computed(() => allowChecks.value && scopeKnown.value &&
    !botScope.value.length && !botWarning.value)
  const savedChecks = new Map<string, string[]>()
  const busyOptions = computed(() => loadingBot.value || checking.value)
  watch([projectId, supportsChecks], async ([id, supported], previous, cleanup) => {
    if (previous?.[0] && previous[1] && !checking.value && verifiers.value.length) {
      savedChecks.set(previous[0], verifiers.value.filter(v => checkedIds.value.includes(v.id)).map(v => v.configDigest))
    }
    const reader = new AbortController()
    cleanup(() => reader.abort())
    verifiers.value = []
    checkedIds.value = []
    checking.value = false
    checkError.value = ''
    if (!id || !supported) return
    checking.value = true
    try {
      const [available, capability] = await Promise.all([getProjectVerifiers(id, reader.signal), getVerifierCapability(false, reader.signal)])
      if (reader.signal.aborted) return
      if (available.items.some(item => item.enabled) && !capability.ready) {
        checkError.value = '此设备暂时无法隔离运行验证命令，可核对实现后补充凭证。'
        return
      }
      verifiers.value = available.items.filter(item => item.enabled)
      const saved = initial?.implement.projectId === id ? initial.checks : undefined
      const prior = savedChecks.get(id)
      checkedIds.value = verifiers.value.filter(v => prior ? prior.includes(v.configDigest) :
        saved ? saved.some(check => v.id === check.id && v.configDigest === check.configDigest) :
          v.reportsAcceptance && !initial).map(v => v.id)
      if (saved && checkedIds.value.length !== saved.length) checkError.value = '部分原验证命令已变更或停用，请重新选择。'
    } catch {
      if (!reader.signal.aborted) checkError.value = '无法读取验证命令，可先进行只读核对并补充实测证据。'
    } finally {
      if (!reader.signal.aborted) checking.value = false
    }
  }, { immediate: true })

  const checks = computed(() => supportsChecks.value
    ? verifiers.value.filter(v => checkedIds.value.includes(v.id)).map(({ id, configDigest }) => ({ id, configDigest }))
    : [])
  return { verifiers, checkedIds, checking, checkError, botScope, botWarning, readOnlyBot, scopeKnown, supportsChecks, busyOptions, checks }
}
