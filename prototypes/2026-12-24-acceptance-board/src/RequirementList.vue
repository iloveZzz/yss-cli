<script setup lang="ts">
import { computed } from 'vue'
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Archive,
  CircleDashed,
  CircleDot,
  History,
  TriangleAlert,
  FolderTree,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { fr, type AC, type Task } from './model'
import { summary, scopeStates } from './progress'
import type { Pilot } from './pilot'
const props = defineProps<{
  items: AC[]
  chosen: string[]
  readonly: boolean
  pilot: Pilot
  requirement: string
  state: (a: AC) => string
  linked: (id: string) => Task[]
}>()
defineEmits<{ open: [a: AC]; toggle: [id: string] }>()
const folded = defineModel<string[]>('folded', { required: true })
function toggleGroup(k: string) {
  folded.value = folded.value.includes(k) ? folded.value.filter((id) => id !== k) : [...folded.value, k]
}
// Display each AC once without changing its source mappings.
const groups = computed(() => {
  const buckets = new Map<string, AC[]>()
  for (const a of props.items) {
    const related = props.linked(a.id).find((t) => a.fr.includes(t.primary))
    const key = a.excluded
      ? 'removed'
      : props.requirement !== 'all' && a.fr.includes(props.requirement)
        ? props.requirement
        : related?.primary || a.fr[0]
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(a)
  }
  const rank = (a: AC) => scopeStates.indexOf(props.state(a))
  return [...buckets]
    .map(([key, items]) => {
      const rows = items
        .sort((a, b) => rank(a) - rank(b))
        .map((a) => ({
          a,
          n: props.linked(a.id).length,
          detail: summary(a, props.linked(a.id), props.pilot),
        }))
      return {
        key,
        rows,
        linked: rows.filter((r) => r.n > 0).length,
        active: rows.filter(({ a }) => rank(a) === 0).length,
      }
    })
    .sort(
      (a, b) =>
        Number(a.key === 'removed') - Number(b.key === 'removed') ||
        Number(!a.active) - Number(!b.active) ||
        a.key.localeCompare(b.key),
    )
})
</script>
<template>
  <div class="requirements">
    <div class="req-columns">
      <span>需求 / 验收条件</span><span>工作状态</span><span>团队任务</span><span>进展与验收依据</span>
      <Button
        variant="ghost"
        class="compact"
        @click="folded = groups.every((g) => folded.includes(g.key)) ? [] : groups.map((g) => g.key)"
        >{{ groups.every((g) => folded.includes(g.key)) ? '全部展开' : '全部收起' }}</Button
      >
    </div>
    <section v-for="g in groups" :key="g.key" class="fr-group">
      <Button
        variant="ghost"
        class="fr-title"
        :aria-expanded="!folded.includes(g.key)"
        @click="toggleGroup(g.key)"
      >
        <component :is="folded.includes(g.key) ? ChevronRight : ChevronDown" /><FileText />
        <span v-if="fr[g.key]">{{ g.key }}</span><b>{{ fr[g.key] || '本期移出' }}</b
        ><small>{{ g.rows.length }} 条</small>
        <em v-if="g.key !== 'removed'" class="frmeter22" :title="'当前分组中有团队任务的验收条款占比'"
          ><span class="meter22" aria-hidden="true"
            ><i :style="{ width: (100 * g.linked) / g.rows.length + '%' }" /></span
          >{{ g.linked }}/{{ g.rows.length }} 已关联</em
        >
      </Button>
      <template v-if="!folded.includes(g.key)">
        <div
          class="clause"
          v-for="{ a, n, detail } in g.rows"
          :key="a.id"
          :class="{ picked: chosen.includes(a.id) }"
        >
          <Checkbox
            v-if="!readonly"
            :disabled="a.excluded"
            :aria-label="'选择 ' + a.id"
            :model-value="chosen.includes(a.id)"
            @update:model-value="$emit('toggle', a.id)"
          />
          <Button variant="ghost" class="actitle" @click="$emit('open', a)">
            <span class="clause-title"
              ><small>{{ a.id }}</small
              ><span>{{ a.title.replace('【已裁剪/延后】', '') }}</span
              ><small v-if="a.fr.length > 1" :title="a.fr.join('、')"
                >另 {{ a.fr.length - 1 }} 项需求</small
              ></span
            >
            <span class="flag scope22" :class="['f1', 'f0', 'f4', 'f0'][scopeStates.indexOf(state(a))]"
              ><component
                :is="[CircleDot, CircleDashed, History, Archive][scopeStates.indexOf(state(a))]"
              />{{ state(a) }}</span
            >
            <span class="related-count" :class="{ absent: !n }"
              ><FolderTree v-if="n" />{{ n ? n + ' 项' : '' }}</span
            >
            <span
              class="insight"
              :class="{ issue: detail.includes('失败') || detail.includes('异常'), absent: !detail }"
              ><TriangleAlert v-if="detail.includes('失败') || detail.includes('异常')" />{{ detail }}</span
            >
            <ChevronRight />
          </Button>
        </div>
      </template>
    </section>
  </div>
</template>
