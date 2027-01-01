<script lang="ts">
import type { AcceptanceCard } from './AcceptanceLanes.vue'

export type GroupedClause = AcceptanceCard & { workLabel?: string; references?: string[] }
export interface AcceptanceGroup {
  key: string
  title: string
  total: number
  linked: number
  rows: GroupedClause[]
}
</script>
<script setup lang="ts">
import { computed } from 'vue'
import { Check, ChevronDown, ChevronRight, FileText, Minus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { vFlowChange } from './flowChange'

const props = defineProps<{ groups: AcceptanceGroup[]; readonly: boolean }>()
const emit = defineEmits<{
  pick: [ids: string[], checked: boolean, group: string]
  open: [id: string, group: string]
  work: [id: string, group: string]
}>()
const folded = defineModel<string[]>('folded', { required: true })
const signature = computed(() => JSON.stringify(props.groups.flatMap(g => g.rows.map(row => [row.id, row.stage]))))
const collapsed = computed(() => new Set(folded.value))
const allFolded = computed(() => props.groups.every(g => collapsed.value.has(g.key)))
const foldLabel = computed(() => allFolded.value ? '全部展开' : '全部收起')
const sections = computed(() => props.groups.map(group => {
  const eligible = group.rows.filter(row => row.selectable)
  const count = eligible.filter(row => row.selected).length
  const checked = count === 0 ? false : count === eligible.length ? true : 'indeterminate' as const
  return { group, ids: eligible.map(row => row.id), checked }
}))
function fold(keys: string[], hide: boolean) {
  const next = new Set(folded.value)
  for (const key of keys) {
    if (hide) next.add(key)
    else next.delete(key)
  }
  folded.value = [...next]
}
</script>

<template>
  <div v-flow-change="signature" class="acb-table acceptance-groups" :class="{ 'read-only': readonly }">
    <div class="acb-grid acb-ac acb-head">
      <span>需求 / 验收条件</span><span>工作状态</span><span>关联工作</span><span>进展与验收依据</span>
      <Button variant="ghost" class="fold-all" :aria-label="foldLabel" :title="foldLabel"
        @click="fold(groups.map(g => g.key), !allFolded)">
        <component :is="allFolded ? ChevronRight : ChevronDown" aria-hidden="true" />
      </Button>
    </div>
    <section v-for="{ group, ids, checked } in sections" :key="group.key"
      class="acb-scope-tree" role="group" :aria-label="group.total ? group.key : group.title">
      <div class="acb-group acb-scope-group">
        <label v-if="!readonly" class="pick">
          <Checkbox :aria-label="'全选 ' + (group.total ? group.key : group.title) + ' 当前筛选的验收条款'" :disabled="!ids.length"
            :model-value="checked" @update:model-value="emit('pick', ids, $event === true, group.key)">
            <Minus v-if="checked === 'indeterminate'" /><Check v-else />
          </Checkbox>
        </label>
        <Button variant="ghost" :aria-expanded="!collapsed.has(group.key)"
          @click="fold([group.key], !collapsed.has(group.key))">
          <span class="acb-scope-name">
            <component :is="collapsed.has(group.key) ? ChevronRight : ChevronDown" aria-hidden="true" />
            <FileText class="accent" aria-hidden="true" />
            <span>{{ group.title }}</span>
          </span>
          <small class="acb-scope-count">
            <template v-if="group.total">
              <progress :max="group.total" :value="group.linked" aria-hidden="true" />
              {{ group.linked }}/{{ group.total }} 已安排
            </template>
            <span v-if="group.total !== group.rows.length">当前显示 {{ group.rows.length }} 条</span>
          </small>
        </Button>
        <slot name="group" :group="group" />
      </div>
      <template v-if="!collapsed.has(group.key)">
        <div v-for="row in group.rows" :key="row.id" class="acb-grid acb-ac acb-row"
          :data-flow-id="row.id" :data-flow-stage="row.stage"
          :class="{ 'is-selected': row.selected }" @click.self="emit('open', row.id, group.key)">
          <div class="acb-line" @click.self="emit('open', row.id, group.key)">
            <label v-if="!readonly" class="pick">
              <Checkbox :disabled="!row.selectable && !row.selected" :aria-label="'选择 ' + row.id"
                :model-value="row.selected" @update:model-value="emit('pick', [row.id], $event === true, group.key)" />
            </label>
            <Button variant="ghost" data-flow-action="open" :data-clause="row.id" :title="row.title" @click="emit('open', row.id, group.key)">
              <small>{{ row.id }}</small>
              <span>{{ row.title }} <small v-if="row.refs > 1" :title="row.references?.join('、')">另 {{ row.refs - 1 }} 项需求</small></span>
            </Button>
          </div>
          <span class="work-state" @click="emit('open', row.id, group.key)">
            <b class="acb-badge" :data-stage="row.stage">{{ row.stage }}</b>
          </span>
          <span class="related-work" :class="{ 'no-value': !row.count && !row.workLabel }" @click.self="emit('open', row.id, group.key)">
            <Button v-if="row.workLabel" data-flow-action="work" variant="ghost" class="accent" :aria-label="row.id + ' · ' + row.workLabel"
              @click="emit('work', row.id, group.key)">{{ row.workLabel }}</Button>
            <template v-else>{{ row.count ? row.count + ' 项' : '—' }}</template>
          </span>
          <span class="work-note" :class="{ attention: row.attention, 'no-value': !row.summary && !row.verdict }" @click="emit('open', row.id, group.key)">
            <span v-if="row.verdict">{{ row.verdict }}<template v-if="row.summary"> · </template></span>{{ row.summary || (row.verdict ? '' : '—') }}
          </span>
          <slot name="actions" :row="row" :group="group" />
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.acb-table.acceptance-groups {
  --action-size: 32px;
  --flow-highlight: var(--acb-accent);
  container: acceptance-groups / inline-size;
  overflow: clip;
  font-size: 13px;
}
.acceptance-groups .acb-grid.acb-ac {
  grid-template-columns: minmax(0, 2.35fr) minmax(96px, .56fr) minmax(94px, .64fr) minmax(130px, 1.45fr) var(--action-size);
}
.acceptance-groups .acb-head {
  padding-block: 2px;
  min-height: 36px;
  position: sticky;
  z-index: 3;
  top: 0;
  background: color-mix(in srgb, var(--acb-tint) 55%, var(--acb-paper));
}
.acceptance-groups .acb-head .fold-all {
  justify-self: end;
  width: var(--action-size);
  height: var(--action-size);
  padding: 0;
  color: var(--acb-muted);
}
.acceptance-groups .acb-scope-group > button[aria-expanded],
.acceptance-groups .acb-line [data-clause] {
  justify-content: flex-start;
  height: auto;
  padding-inline: 0;
  gap: 9px;
  white-space: normal;
  text-align: start;
  font-size: inherit;
  font-weight: inherit;
  line-height: 1.55;
  background: transparent;
  border: 0;
  box-shadow: none;
}
.acceptance-groups .acb-scope-count { flex-wrap: wrap; gap: 2px 9px; }
.acceptance-groups .acb-row {
  cursor: pointer;
  scroll-margin-block: 48px 88px;
  outline: 2px solid transparent;
  outline-offset: -2px;
}
.acceptance-groups .acb-scope-group > button[aria-expanded]:hover,
.acceptance-groups .acb-line [data-clause]:hover { color: var(--acb-accent); }
.acceptance-groups .acb-row:has([aria-expanded=true]) { background: var(--acb-tint); }
.acceptance-groups .acb-line [data-clause] {
  flex: 1 1 0;
  padding-block: 0;
  min-height: 30px;
  overflow: hidden;
}
.acceptance-groups .acb-line [data-clause] > span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.acceptance-groups .pick {
  display: inline-grid;
  place-items: center;
  flex: none;
  margin: -6px;
  width: 28px;
  min-height: 28px;
  cursor: pointer;
}
.acceptance-groups .pick:has(:disabled) { cursor: default; }
.acceptance-groups .related-work .accent { padding: 0 4px; font-size: 13px; }
.acceptance-groups .work-note.attention { color: var(--workbench-warning, #975414); }
.read-only .acb-scope-tree { --branch-start: 7px; --branch-indent: 30px; }
@media (width < 720px), (pointer: coarse) {
  .acb-table.acceptance-groups { --action-size: 44px; }
  .acceptance-groups .pick { min-height: 44px; }
  .acceptance-groups .acb-line [data-clause], .acceptance-groups .related-work .accent { min-height: 44px; }
}
@container acceptance-groups (width < 820px) {
  .acceptance-groups .acb-head { display: flex; justify-content: space-between; }
  .acb-head > span:not(:first-child) { display: none; }
  .acceptance-groups .acb-scope-tree { --branch-start: 6px; --branch-indent: 20px; }
  .acceptance-groups .acb-grid.acb-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) var(--action-size);
    gap: 3px 8px;
    padding: 7px 12px;
  }
  .acb-grid .acb-line { grid-area: 1 / 1 / 2 / 3; }
  .acb-grid .no-value { display: none; }
  .acceptance-groups .acb-line [data-clause] { flex-wrap: wrap; gap: 2px 6px; }
  .acceptance-groups .acb-line [data-clause] > span { white-space: normal; }
  .acceptance-groups .acb-line [data-clause] > small { max-inline-size: 100%; }
  .work-state { grid-area: 2 / 1; padding-inline-start: var(--branch-indent); }
  .related-work { grid-area: 2 / 2 / 3 / -1; }
  .work-note { grid-column: 1 / -1; padding-inline-start: var(--branch-indent); }
  .acb-row :deep(.clause-actions) { grid-area: 1 / 3; }
  .acceptance-groups .acb-row:not(:last-child)::before { inset-inline-start: calc(12px + var(--branch-start)); }
}
@container acceptance-groups (width < 520px) {
  .acceptance-groups .acb-scope-tree { --branch-indent: 0px; }
  .acceptance-groups .acb-scope-tree .acb-line::before,
  .acceptance-groups .acb-scope-tree .acb-row::before,
  .acceptance-groups .acb-scope-name .accent { display: none; }
  .acceptance-groups .acb-scope-group > button[aria-expanded] { row-gap: 3px; }
  .acceptance-groups .acb-scope-group .acb-scope-count { flex-basis: 100%; margin-inline-start: 0; }
  .acceptance-groups .acb-scope-count > span { white-space: nowrap; }
  .acceptance-groups .acb-scope-count progress { width: 32px; }
  .acceptance-groups .acb-scope-name { gap: 5px; }
  .acb-scope-tree .acb-row { row-gap: 1px; }
}
</style>
