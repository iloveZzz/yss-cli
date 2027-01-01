<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { BotTrace } from '@/services/workbench-bots'

const props = defineProps<{
  timing: NonNullable<BotTrace['timing']>
  terminal: boolean
  paused: boolean
  check?: boolean
}>()

// Tick only this label. New snapshots include all active time through the server read.
const seconds = shallowRef(0)
watch([() => props.timing, () => props.paused, () => props.terminal], ([timing, paused, terminal], previous, onCleanup) => {
  if (paused && timing === previous[0]) return
  const base = timing.activeMs ?? 0
  seconds.value = Math.floor(base / 1000)
  if (!timing.running || terminal || paused) return

  const received = performance.now()
  let timer: ReturnType<typeof setTimeout>
  function tick() {
    const elapsed = base + (performance.now() - received)
    seconds.value = Math.floor(elapsed / 1000)
    // Align to the next whole second even after a partial second or a throttled tab.
    timer = setTimeout(tick, Math.ceil(1000 - elapsed % 1000))
  }
  tick()
  onCleanup(() => clearTimeout(timer))
}, { immediate: true })

const duration = computed(() => {
  if (props.terminal && props.timing.activeMs != null && props.timing.activeMs < 1000)
    return Math.max(0, Math.round(props.timing.activeMs)) + ' 毫秒'
  const s = seconds.value
  const hours = Math.floor(s / 3600)
  const minutes = Math.floor(s / 60) % 60
  return [hours && hours + 'h', (minutes || hours) && minutes + 'm', s % 60 + 's'].filter(Boolean).join(' ')
})
</script>

<template>
  <span class="bot-round-duration" title="本轮执行时长，已扣除等待用户输入和审批的时间">
    <span class="bot-duration-prefix">{{ check ? '核对用时' : terminal ? '工作了' : '已工作' }}</span> {{ duration }}
  </span>
</template>
