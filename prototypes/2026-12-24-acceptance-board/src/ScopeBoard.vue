<script setup lang="ts">
import QuickActions from './QuickActions.vue'
import type { Pilot } from './pilot'
import { computed } from 'vue'
import AcceptanceLanes from '../../../ui/src/components/workflow/AcceptanceLanes.vue'
import { Checkbox } from '@/components/ui/checkbox'
import { summary, scopeStates } from './progress'
import { type AC, type Task } from './model'
const props = defineProps<{
  pilot: Pilot
  readonly: boolean
  items: AC[]
  chosen: string[]
  state: (a: AC) => string
  linked: (id: string) => Task[]
}>()
const emit = defineEmits<{ quick: [id: string, mode: string]; open: [a: AC]; toggle: [id: string] }>()
const cards = computed(() => props.items.map(a => {
  const links = props.linked(a.id)
  const message = summary(a, links, props.pilot)
  return {
    id: a.id, title: a.title.replace('【已裁剪/延后】', ''), stage: props.state(a), refs: a.fr.length,
    summary: message, attention: /失败|异常|退回/.test(message),
    count: links.length, selected: props.chosen.includes(a.id), selectable: !props.readonly && !a.excluded,
  }
}))
function open(id: string) {
  const item = props.items.find(a => a.id === id)
  if (item) emit('open', item)
}
</script>
<template>
  <AcceptanceLanes :cards="cards" :stages="scopeStates" @open="open" @work="open">
    <template #pick="{ row }">
      <label v-if="row.selectable" class="p4-pick">
        <Checkbox :aria-label="'选择 ' + row.id" :model-value="row.selected" @update:model-value="emit('toggle', row.id)" />
      </label>
    </template>
    <template #actions="{ row }">
      <QuickActions v-if="row.selectable" :id="row.id" @choose="emit('quick', row.id, $event)" />
    </template>
  </AcceptanceLanes>
</template>
