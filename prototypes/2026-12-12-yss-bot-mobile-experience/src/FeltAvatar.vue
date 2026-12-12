<script setup lang="ts">
import { computed } from 'vue'
import FeltFace from '@mobile/FeltFace.vue'
import type { Portrait, Reaction } from '@mobile/portraits'
const props = defineProps<{ host: string; bot: string; event?: { kind: Reaction; key: string } }>()
// Fixture catalogue. Real devices use the host's saved settings.
const samples: Record<string, Record<string, Portrait>> = {
  '9A4F': {
    后端研发: { shape: 'side-part', color: 'rust' },
    前端验收: { shape: 'crop', color: 'teal' },
    运行分析: { shape: 'shoulder-length', color: 'marine' },
  },
  '3C8E': {
    后端研发: { shape: 'updo', color: 'plum' },
    前端验收: { shape: 'crop', color: 'indigo' },
    报表助手: { shape: 'glasses', color: 'plum' },
  },
  '7B12': {
    后端研发: { shape: 'glasses', color: 'moss' },
    前端验收: { shape: 'crop', color: 'slate' },
    构建助手: { shape: 'stand-collar', color: 'gold' },
  },
}
const members = computed(() =>
  (props.bot === '订单协作频道' ? ['后端研发', '前端验收'] : [props.bot])
    .map((id) => samples[props.host]?.[id])
    .filter(Boolean),
)
</script>
<template><FeltFace :members="members" :event="event" /></template>
