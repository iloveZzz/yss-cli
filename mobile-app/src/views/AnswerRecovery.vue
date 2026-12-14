<script setup lang="ts">
import { computed, ref } from 'vue'
import Control from '@/ui/Control.vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { row, str } from '@/stores/mobile-data'

const props = defineProps<{ requestKey: string }>()
const hub = useMobileHubStore()
const working = ref(false)
const op = computed(() => hub.operations.latest(hub.cockpit.hostId, props.requestKey))
const retry = computed(() => op.value?.state === 'rejected' && !op.value.outcome && !!op.value.cardVersion)
const answer = computed(() => {
  const value = op.value?.body.value
  if (Array.isArray(value)) return value.join('、')
  if (typeof value === 'string') return value
  return Object.values(row(row(value).answers ?? value))
    .map((s) => str(s))
    .filter(Boolean)
    .join('、')
})
async function check() {
  if (working.value) return
  working.value = true
  try {
    if (retry.value) await hub.retryAnswer(props.requestKey)
    else {
      await hub.operations.check(hub.cockpit.hostId)
      await hub.reload()
    }
  } finally {
    working.value = false
  }
}
</script>
<template>
  <div class="stack" aria-live="polite">
    <small v-if="op"
      >原请求 {{ op.id.slice(-8) }} ·
      {{ retry ? '主机明确未受理' : op.state === 'accepted' ? '已受理，正在核对结果' : '待核实' }}
    </small>
    <p v-if="answer">原答复 · {{ answer }}</p>
    <p v-if="op?.missing">暂查不到记录，不能据此重发。</p>
    <Control
      variant="outline"
      :disabled="
        working ||
        !hub.available(hub.cockpit.hostId) ||
        !!hub.originalCardReason ||
        hub.inFlight.has(requestKey)
      "
      @click="check"
    >
      {{ working ? '正在核实…' : retry ? '确认原内容并重试' : '查询原回执' }}
    </Control>
  </div>
</template>
