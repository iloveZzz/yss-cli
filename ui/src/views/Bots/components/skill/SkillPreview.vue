<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import type { SkillInteraction } from '@yss/protocol/bot-skill-interaction'

const props = defineProps<{ pack: SkillInteraction; previous?: SkillInteraction }>()
const mode = ref<'all' | 'changes' | 'acceptance'>('all')
const content = (pack?: SkillInteraction) => pack?.spec || pack?.guide || ''
const lines = computed(() => content(props.pack).split('\n'))
const prior = computed(() => content(props.previous).split('\n'))
const target = ref<number>()
const headings = computed(() => lines.value.flatMap((text,i) =>
  /^(?:#{1,5}\s|(?:R|FR-|AC-)\d+)/i.test(text.trim()) ? [{ i, text: text.replace(/^#+\s*/, '') }] : []))
const visible = computed(() => {
  if (mode.value === 'changes') {
    let start = 0, end = lines.value.length, oldEnd = prior.value.length
    while (start < end && start < oldEnd && lines.value[start] === prior.value[start]) start++
    while (end > start && oldEnd > start && lines.value[end - 1] === prior.value[oldEnd - 1]) { end--; oldEnd-- }
    return [
      ...prior.value.slice(start, oldEnd).map(text => ({ kind: 'old', text })),
      ...lines.value.slice(start, end).map(text => ({ kind: 'new', text })),
    ]
  }
  const start = target.value ?? 0
  const end = target.value === undefined ? lines.value.length : headings.value.find(row => row.i > start)?.i ?? lines.value.length
  let acceptance = false
  return lines.value.slice(start, end).flatMap(text => {
    if (/^#+\s/.test(text)) acceptance = /验收|acceptance/i.test(text)
    if (mode.value === 'acceptance' && !acceptance && !/验收|\bAC-\d+|acceptance/i.test(text)) return []
    return [{ kind: 'normal', text }]
  })
})
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" :variant="mode === 'all' ? 'secondary' : 'ghost'" @click="mode = 'all'; target = undefined">全文</Button>
      <Button v-if="pack.spec" size="sm" :variant="mode === 'acceptance' ? 'secondary' : 'ghost'" @click="mode = 'acceptance'; target = undefined">验收条款</Button>
      <Button v-if="previous" size="sm" :variant="mode === 'changes' ? 'secondary' : 'ghost'" @click="mode = 'changes'">对照上版</Button>
    </div>
    <select v-if="headings.length && mode === 'all'" v-model="target" class="w-full rounded-md border bg-background p-2" aria-label="定位条款">
      <option :value="undefined">全文 · 定位条款</option>
      <option v-for="row in headings" :key="row.i" :value="row.i">{{ row.text.slice(0, 80) }}</option>
    </select>
    <p v-if="!visible.length" class="text-muted-foreground">{{ mode === 'changes' ? '本段文字与上版一致。' : '未定位到明确的验收条款，请查阅全文。' }}</p>
    <div v-else class="whitespace-pre-wrap leading-relaxed">
      <p v-for="(row,i) in visible" :key="i" class="min-h-3 px-1" :class="{
        'bg-destructive/10': row.kind === 'old', 'bg-emerald-500/10': row.kind === 'new',
        'my-2 font-semibold': row.text.startsWith('#'),
      }"><span v-if="row.kind !== 'normal'" class="mr-2 text-xs">{{ row.kind === 'old' ? '上版' : '本版' }}</span>{{ row.text }}</p>
    </div>
  </div>
</template>
