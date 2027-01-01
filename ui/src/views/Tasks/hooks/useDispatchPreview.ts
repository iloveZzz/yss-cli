import { computed, ref, watch } from 'vue'
import { withTimeout } from '@/lib/abort'
import { readChannelRoster } from '@/services/channel-roster'
import type { BoardChannel } from '@/services/acceptance-board'

// First use can initialize the runtime's local account directory. Resolve
// the channel before committing a target. Never substitute a different tag.
export function useDispatchPreview(channel: () => BoardChannel | undefined, assistant: () => string) {
  const member = computed(() => assistant() ? channel()?.members.find(m => m.id === assistant()) : undefined)
  const checking = ref(false)
  const issue = ref('')
  const retry = ref(0)
  watch([() => member.value && channel()?.conversation, () => member.value?.id, () => member.value?.deliveryTag, retry],
    async ([id, recipient, tag], _, onCleanup) => {
      issue.value = ''
      checking.value = false
      if (!id || !recipient || !tag) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const timeout = withTimeout(controller.signal, 12000)
      checking.value = true
      try {
        const result = await readChannelRoster(id, timeout.signal)
        if (controller.signal.aborted) return
        if (result.capabilities && result.capabilities.find(m => m.assistantId === recipient)?.deliveryTag !== tag)
          issue.value = '频道或助手配置已更新，请刷新后核对执行安排。'
      } catch {
        if (!controller.signal.aborted) issue.value = '暂时无法核对频道和助手，请重试。'
      } finally {
        timeout.dispose()
        if (!controller.signal.aborted) checking.value = false
      }
    }, { immediate: true })
  return { checking, issue, recheck: () => retry.value++ }
}
