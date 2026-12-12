<script setup lang="ts">
import { computed } from 'vue'
import { Waves, CirclePause } from '@lucide/vue'
import { Button } from '@/components/ui/button'
const props = defineProps<{ compact?: boolean; system: boolean; reduced: boolean }>()
defineEmits<{ toggle: [] }>()
const label = computed(() =>
  props.system ? '已跟随系统减少动态效果' : props.reduced ? '恢复动态效果' : '减少动态效果',
)
</script>
<template>
  <Button
    :variant="compact ? 'ghost' : 'outline'"
    :class="{ icon: compact, orb: compact }"
    :title="label"
    :aria-label="label"
    :disabled="system"
    @click="$emit('toggle')"
  >
    <component :is="reduced ? Waves : CirclePause" />
    <template v-if="!compact">{{ label }}</template>
  </Button>
</template>
