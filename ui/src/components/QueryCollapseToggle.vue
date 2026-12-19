<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { Button } from '@/components/ui/button'

const collapsed = defineModel<boolean>('collapsed', { required: true })
defineProps<{ label?: string; count?: number; chevron?: boolean }>()
const trigger = useTemplateRef<InstanceType<typeof Button>>('trigger')
defineExpose({ focus: () => trigger.value?.$el.focus() })
</script>

<template>
  <Button
    ref="trigger"
    type="button"
    variant="ghost"
    :size="chevron ? 'sm' : 'xs'"
    class="query-collapse-toggle"
    :aria-expanded="!collapsed"
    @click="collapsed = !collapsed"
  >
    <ChevronDown v-if="chevron" :size="14" aria-hidden="true" />
    <span>{{ collapsed ? '展开' : '收起' }}{{ label ?? '筛选' }}{{ count ? `（${count}）` : '' }}</span>
  </Button>
</template>

<style scoped>
.query-collapse-toggle[aria-expanded='true'] svg { transform: rotate(180deg); }
@media (prefers-reduced-motion: no-preference) {
  .query-collapse-toggle svg {
    transition: transform var(--workbench-motion-enter) var(--workbench-motion-ease);
  }
}
@media (width < 720px), (pointer: coarse) {
  .query-collapse-toggle[data-slot='button'] {
    min-block-size: 44px;
    padding-inline: 6px;
  }
}
</style>
