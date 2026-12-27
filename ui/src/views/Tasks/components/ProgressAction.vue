<script setup lang="ts">
import { FileSearch, ListChecks, Pause, Play } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Action } from '../schemas/acceptance'
import type { ProgressIntent } from '../schemas/delivery'

defineProps<{ action:Action; busy:boolean; filtered?:boolean }>()
const emit = defineEmits<{ progress:[intent:ProgressIntent] }>()
const icons = {pause:Pause, play:Play, inspect:FileSearch, verify:ListChecks}
</script>
<template>
  <Button :disabled="busy" class="progress-action" @click="emit('progress', action.intent)">
    <component :is="icons[action.icon]" aria-hidden="true" />
    {{ action.label }}<span v-if="filtered && action.icon!=='inspect'">含筛选外</span>
  </Button>
</template>
<style scoped>
.progress-action[data-slot=button] { min-height:34px; height:auto; gap:6px; font-size:13px; white-space:normal; line-height:1.4; }
.progress-action svg { width:16px; height:16px; flex:none; }
.progress-action span { font-size:12px; }
@media (width < 720px), (pointer:coarse) {
  .progress-action[data-slot=button] { min-height:44px; }
}
</style>
