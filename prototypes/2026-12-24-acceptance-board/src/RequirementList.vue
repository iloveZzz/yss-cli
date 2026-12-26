<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronRight, FileText, Check, Minus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { active, fr, type AC, type Task } from './model'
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
defineEmits<{ quick: [id: string, mode: string]; open: [a: AC]; toggle: [id: string] }>()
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
        : a.fr.find(k => k.toLowerCase() === props.query.trim().toLowerCase()) || related?.primary || a.fr[0]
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
      const full = active.filter(a => a.fr.includes(key))
      return {
        key, total: full.length,
        rows,
        ids: rows.filter(({ a }) => !a.excluded).map(({ a }) => a.id),
        linked: full.filter(a => props.linked(a.id).length).length,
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
function selection(ids: string[]) {
  const count = ids.filter((id) => props.chosen.includes(id)).length
  return count === 0 ? false : count === ids.length ? true : 'indeterminate'
}
</script>
<template>
  <div class="acb-table">
    <div class="acb-grid acb-ac acb-head">
      <span>需求 / 验收条件</span><span>工作状态</span><span>关联工作</span><span>进展与验收依据</span>
      <Button
        variant="ghost"
        class="fold-all"
        :aria-label="groups.every((g) => folded.includes(g.key)) ? '全部展开' : '全部收起'"
        :title="groups.every((g) => folded.includes(g.key)) ? '全部展开' : '全部收起'"
        @click="folded = groups.every((g) => folded.includes(g.key)) ? [] : groups.map((g) => g.key)"
      >
        <component :is="groups.every((g) => folded.includes(g.key)) ? ChevronRight : ChevronDown" />
      </Button>
    </div>
    <section v-for="g in groups" :key="g.key" class="acb-scope-tree" role="group" :aria-label="g.key">
      <div class="acb-group acb-scope-group">
        <Checkbox
          v-if="!readonly"
          :aria-label="'全选 ' + g.key + ' 当前筛选的验收条款'"
          :disabled="!g.ids.length"
          :model-value="selection(g.ids)"
          @update:model-value="
            (checked) =>
              g.ids
                .filter((id) => chosen.includes(id) !== (checked === true))
                .forEach((id) => $emit('toggle', id))
          "
        >
          <Minus v-if="selection(g.ids) === 'indeterminate'" /><Check v-else />
        </Checkbox>
        <Button variant="ghost" :aria-expanded="!folded.includes(g.key)" @click="toggleGroup(g.key)">
          <span class="acb-scope-name"
            ><component :is="folded.includes(g.key) ? ChevronRight : ChevronDown" /><FileText
              class="accent"
            />
            <span>{{ g.key === 'removed' ? '本期移出' : g.key + ' ' + fr[g.key] }}</span></span
          >
          <small class="acb-scope-count">
            <template v-if="g.total"><progress :max="g.total" :value="g.linked" aria-hidden="true" />{{ g.linked }}/{{ g.total }} 已安排</template>
            <span v-if="g.total !== g.rows.length">当前显示 {{ g.rows.length }} 条</span>
          </small>
        </Button>
      </div>
      <template v-if="!folded.includes(g.key)">
        <div
          v-for="{ a, n, detail } in g.rows"
          :key="a.id"
          class="acb-grid acb-ac acb-row"
          :class="{ 'is-selected': chosen.includes(a.id) }"
          @click.self="$emit('open', a)"
        >
          <div class="acb-line" @click.self="$emit('open', a)">
            <Checkbox
              v-if="!readonly"
              :disabled="a.excluded"
              :aria-label="'选择 ' + a.id"
              :model-value="chosen.includes(a.id)"
              @update:model-value="$emit('toggle', a.id)"
            />
            <Button variant="ghost" :data-clause="a.id" @click="$emit('open', a)"
              ><small>{{ a.id }}</small>
              <span
                >{{ a.title.replace('【已裁剪/延后】', '') }}
                <small v-if="a.fr.length > 1" :title="a.fr.join('、')"
                  >另 {{ a.fr.length - 1 }} 项需求</small
                ></span
              >
            </Button>
          </div>
          <span @click="$emit('open', a)"
            ><b class="acb-badge" :data-stage="state(a)">{{ state(a) }}</b></span
          >
          <span v-if="a.excluded || readonly" @click="$emit('open',a)">{{n?n+' 项':'—'}}</span>
          <span v-else><Button variant="ghost" class="accent" @click="$emit('quick',a.id,'start')">{{n===1?'查看 #'+linked(a.id)[0].id:n?'查看 '+n+' 项':'我来处理'}}</Button></span>
          <span @click="$emit('open', a)">{{ detail || '—' }}</span>
          <QuickActions v-if="!readonly && !a.excluded" :id="a.id" @choose="$emit('quick', a.id, $event)" />
        </div>
      </template>
    </section>
  </div>
</template>
