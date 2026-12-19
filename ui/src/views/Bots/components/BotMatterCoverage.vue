<script setup lang="ts">
import { computed } from 'vue'
import { decidedCheck } from '@yss/protocol/contracts/bot-matter.js'
import { ChevronDown, Info } from '@lucide/vue'
import type { ChannelMatter } from '@/services/workbench-matters'
import { checkLabel, uncoveredNote } from '../schemas/channel-matter'

const props = defineProps<{ item: ChannelMatter }>()
const pending = computed(() => props.item.checks.some(check => checkLabel(props.item, check) !== '已通过'))
const notes = computed(() => {
  const groups = new Map<string, string[]>()
  for (const check of props.item.checks) {
    const entry = props.item.evidence.find(e => e.id === check.evidenceId && e.checkId === check.id)
    if (!entry) continue
    const note = uncoveredNote(entry)
    if (!note) continue
    const names = groups.get(note) ?? []
    names.push(decidedCheck(props.item, check))
    groups.set(note, names)
  }
  return [...groups].map(([text, names]) => ({ text, names }))
})
</script>

<template>
  <details v-if="notes.length" class="coverage">
    <summary>
      <Info :size="15" /><strong>未覆盖范围</strong>
      <span class="text-[12px]">{{ notes.length }} 条</span><span v-if="pending" class="text-[12px]">上次记录</span>
      <ChevronDown class="ms-auto" :size="15" />
      <span v-if="!pending" class="coverage-excerpt">{{ notes[0]?.text }}</span>
    </summary>
    <div v-for="note in notes" :key="note.text" class="mt-2">
      <p class="font-medium">{{ note.names.join('、') }}</p>
      <p class="whitespace-pre-wrap">{{ note.text }}</p>
    </div>
  </details>
</template>

<style scoped>
.coverage { font-size: 12px; padding: 10px 12px; border-radius: 9px; color: var(--foreground); background: var(--muted, #f2f6fc); overflow-wrap: anywhere; }
summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
summary::-webkit-details-marker { display: none; }
summary > span, summary > svg { color: var(--muted-foreground, #465979); }
.coverage-excerpt { width: 100%; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
details[open] .coverage-excerpt { display: none; }
details[open] summary > svg:last-of-type { transform: rotate(180deg); }
</style>
