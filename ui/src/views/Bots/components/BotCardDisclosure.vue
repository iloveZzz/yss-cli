<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import type { BotStructuredInputCard } from '@/services/workbench-bots'

const props = defineProps<{
  card: BotStructuredInputCard
  label?: string
  fixed?: boolean
}>()
const labels = {
  pending: '待你答复', submitting: '正在送达', deliveryFailed: '送达失败待重试',
  cancelled: '已跳过', answered: '已答复', expired: '已过期',
}
const bodyId = useId()
const manual = ref<boolean>()
const automatic = ref(true)
watch(() => props.card.status, status => {
  if (status !== 'submitting') automatic.value = status === 'pending' || status === 'deliveryFailed'
}, { immediate: true })
const open = computed(() => props.fixed || (manual.value ?? automatic.value))
const action = computed(() => open.value ? '收起卡片' : '展开卡片')
</script>

<template>
  <header class="flex min-w-0 items-center justify-between gap-2">
    <div class="min-w-0">
      <h3 class="text-sm font-semibold" :class="open ? 'wrap-anywhere' : 'truncate'" :title="card.title">
        {{ card.title }}<template v-if="card.revision"> · 第 {{ card.revision }} 版</template>
      </h3>
      <p v-if="!open && card.status === 'answered' && card.readableSummary" class="truncate text-xs text-muted-foreground">
        {{ card.readableSummary }}
      </p>
    </div>
    <span class="ml-auto shrink-0 text-xs" :class="card.status === 'deliveryFailed' ? 'text-destructive' : 'text-muted-foreground'" role="status">
      {{ card.status === 'deliveryFailed' ? labels.deliveryFailed : label || labels[card.status] }}
    </span>
    <button v-if="!fixed" type="button" data-card-toggle :aria-expanded="open" :aria-controls="bodyId"
      :title="action" :aria-label="action + '，' + card.title"
      class="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-muted focus-visible:ring-2"
      @click="manual = !open">
      <component :is="open ? ChevronDown : ChevronRight" :size="15" aria-hidden="true" />
    </button>
  </header>
  <div v-if="open" :id="bodyId" class="min-w-0" :class="card.interaction && 'space-y-3'">
    <slot />
  </div>
</template>
