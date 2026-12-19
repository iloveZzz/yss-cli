<script setup lang="ts">
import { computed, ref } from 'vue'
import type { BotFileInventory } from '@/services/workbench-bots'

const props = defineProps<{ data: BotFileInventory; project?: string; shown: number; inline?: boolean }>()
const labels = { extra: '自动补查', all: '全部可见', done: '有确认记录', todo: '有未完成项', gap: '依据不足', waiting: '尚未核对' }
type Filter = keyof typeof labels
const filter = ref<Filter>(props.data.rows.some(row => row.supplement) ? 'extra' : 'all')
const totals = computed(() => {
  const counts = { extra: props.data.rows.filter(row => row.supplement).length, all: props.data.rows.length, done: 0, todo: 0, gap: 0, waiting: 0 }
  for (const row of props.data.rows) if (row.status) counts[row.status]++
  return counts
})
// Current inventories supply file evidence only. Older traces may also have
// per-row decisions. Do not infer progress from a file count or a digest.
const classified = computed(() => totals.value.all > 0 && totals.value.all ===
  totals.value.done + totals.value.todo + totals.value.gap + totals.value.waiting)
const visible = computed(() => props.data.rows.filter(row =>
  filter.value === 'extra' && totals.value.extra ? row.supplement : !classified.value || filter.value === 'all' || row.status === filter.value))
function closeRow(event: KeyboardEvent) {
  const row = event.currentTarget as HTMLDetailsElement
  if (!row.open) return
  event.preventDefault()
  event.stopPropagation()
  row.open = false
  row.querySelector('summary')?.focus()
}
</script>

<template>
  <section :class="inline ? ['my-2 space-y-2 text-xs [overflow-wrap:anywhere]', classified ? 'rounded-lg border bg-background p-3' : 'text-muted-foreground'] : ''">
    <template v-if="inline && classified">
      <div class="flex flex-wrap justify-between gap-1 font-medium" role="status">
        <span>{{ project ? project + ' · ' : '' }}{{ data.truncated ? '仅核对可见清单' : totals.waiting ? '部分材料待核对' : '已逐份核对' }}</span>
        <span>{{ totals.all - totals.waiting }} / {{ totals.all }} 份</span>
      </div>
      <div class="flex gap-px overflow-hidden rounded-sm" aria-hidden="true">
        <span v-for="row in data.rows" :key="row.path" class="h-1 flex-1"
          :class="row.status === 'gap' ? 'bg-amber-500' : row.status === 'waiting' ? 'bg-muted' : 'bg-primary'" />
      </div>
      <div class="flex flex-wrap gap-x-4 text-muted-foreground">
        <span>已判定 {{ totals.done + totals.todo }}</span><span>依据不足 {{ totals.gap }}</span><span>尚未核对 {{ totals.waiting }}</span>
      </div>
    </template>
    <details class="space-y-2">
      <summary class="cursor-pointer font-medium">
        <template v-if="!classified">{{ project ? project + ' · ' : '' }}查看核对依据 · {{ totals.all }} 份材料</template>
        <template v-else-if="inline">核对明细<span v-if="totals.extra"> · 自动补查 {{ totals.extra }} 份</span></template>
        <template v-else>{{ project ? project + ' · ' : '' }}规格盘点 · 可判定 {{ totals.done + totals.todo }} / {{ totals.all }} 份</template>
        <span v-if="data.truncated"> · 清单不完整</span>
      </summary>
      <p class="text-muted-foreground">仅列本轮可见的文件依据。<span v-if="shown < totals.all">本批返回 {{ shown }} 份，请分目录补查。</span></p>
      <div v-if="classified || totals.extra" class="flex flex-wrap gap-1" role="group" aria-label="筛选核对结果">
        <button v-for="(label,key) in labels" v-show="key === 'extra' ? !!totals.extra : classified || key === 'all'" :key="key" type="button" :aria-pressed="filter === key"
          class="rounded-md px-2 py-1 hover:bg-muted aria-pressed:bg-accent aria-pressed:text-primary" @click="filter = key">
          {{ label }} {{ totals[key] }}
        </button>
      </div>
      <div class="max-h-64 divide-y overflow-y-auto">
        <p v-if="!visible.length" class="py-2 text-muted-foreground">没有符合条件的文件</p>
        <template v-for="row in visible" :key="row.path">
          <p v-if="row.status === 'waiting'" class="py-1.5 text-muted-foreground">{{ row.path }} · {{ row.reason }}</p>
          <details v-else class="py-1.5" @keydown.esc="closeRow">
            <summary class="cursor-pointer">{{ row.path }}<template v-if="row.status"> · {{ labels[row.status] }}</template><template v-else-if="row.supplement"> · 自动补查</template></summary>
            <p class="mt-1 text-muted-foreground">
              {{ row.reason }}<span v-if="row.line"> · 第 {{ row.line }} 行</span>
              <span v-if="row.digest" :title="row.digest"> · 版本 {{ row.digest.slice(0,12) }}</span>
            </p>
          </details>
        </template>
      </div>
    </details>
  </section>
</template>
