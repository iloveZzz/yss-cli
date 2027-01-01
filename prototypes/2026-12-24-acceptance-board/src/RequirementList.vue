<script setup lang="ts">
import { computed } from 'vue'
import AcceptanceGroups, { type AcceptanceGroup } from '../../../ui/src/components/workflow/AcceptanceGroups.vue'
import { active, byId, fr, type AC, type Task } from './model'
import { summary, scopeStates } from './progress'
import QuickActions from './QuickActions.vue'
import type { Pilot } from './pilot'

const props = defineProps<{
  items: AC[]
  chosen: string[]
  readonly: boolean
  pilot: Pilot
  requirement: string
  query: string
  state: (a: AC) => string
  linked: (id: string) => Task[]
}>()
const emit = defineEmits<{ quick: [id: string, mode: string]; open: [a: AC]; toggle: [id: string] }>()
const folded = defineModel<string[]>('folded', { required: true })
function pick(ids: string[], checked: boolean) {
  for (const id of ids) if (props.chosen.includes(id) !== checked) emit('toggle', id)
}
// Display each AC once without changing its source mappings.
const groups = computed((): AcceptanceGroup[] => {
  const buckets = new Map<string, AC[]>()
  const term = props.query.trim().toLowerCase()
  for (const a of props.items) {
    const related = props.linked(a.id).find(t => a.fr.includes(t.primary))
    const key = a.excluded ? 'removed'
      : a.fr.includes(props.requirement) ? props.requirement
      : a.fr.find(k => k.toLowerCase() === term) || related?.primary || a.fr[0]
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(a)
  }
  const rank = (a: AC) => scopeStates.indexOf(props.state(a))
  return [...buckets].map(([key, items]) => {
    const full = active.filter(a => a.fr.includes(key))
    const rows = items.sort((a, b) => rank(a) - rank(b)).map(a => {
      const links = props.linked(a.id)
      const selectable = !props.readonly && !a.excluded
      return {
        id: a.id, title: a.title.replace('【已裁剪/延后】', ''), stage: props.state(a),
        refs: a.fr.length, references: a.fr, selected: props.chosen.includes(a.id), selectable,
        count: links.length, summary: summary(a, links, props.pilot),
        workLabel: !selectable ? undefined : links.length === 1 ? '查看 #' + links[0].id
          : links.length ? '查看 ' + links.length + ' 项' : '我来处理',
      }
    })
    return {
      key, title: key === 'removed' ? '本期移出' : key + ' ' + fr[key],
      total: full.length, linked: full.filter(a => props.linked(a.id).length).length, rows,
    }
  }).sort((a, b) => Number(a.key === 'removed') - Number(b.key === 'removed') ||
    Number(a.rows[0].stage !== scopeStates[0]) - Number(b.rows[0].stage !== scopeStates[0]) || a.key.localeCompare(b.key))
})
</script>
<template>
  <AcceptanceGroups v-model:folded="folded" :groups="groups" :readonly="readonly"
    @pick="pick" @open="id => emit('open', byId(id))" @work="id => emit('quick', id, 'start')">
    <template #actions="{ row }">
      <QuickActions v-if="row.selectable" :id="row.id" @choose="emit('quick', row.id, $event)" />
    </template>
  </AcceptanceGroups>
</template>
