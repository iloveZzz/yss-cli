<script setup lang="ts">
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ChevronRight, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { useVisibleSelection } from '@/hooks/useVisibleSelection'
import type { DeliveryItem } from '@/services/workbench-delivery'
import { acceptanceRow } from './delivery-acceptance'

const props = defineProps<{ items: DeliveryItem[]; locked: boolean; compact: boolean; repairItems?: string[] }>()
const selected = defineModel<string[]>({ required: true })
const query = shallowRef('')
const onlySelected = shallowRef(!!props.repairItems?.length && !props.locked)
const expanded = shallowRef('')
const rows = computed(() => props.items.map(acceptanceRow))
const filtered = computed(() => onlySelected.value || !!query.value.trim())
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return rows.value.filter(item =>
    (!onlySelected.value || selected.value.includes(item.id)) &&
    (!needle || (item.id + ' ' + item.text).toLowerCase().includes(needle)))
})
const { all, partial, toggle, disabled } = useVisibleSelection(selected, () =>
  props.locked ? [] : visible.value.filter(item => !item.mandatory).map(item => item.id))
const collapsed = shallowRef(props.compact)
const list = useTemplateRef('list')
const pickerId = useId()
watch([query, onlySelected, () => props.items], () => {
  if (list.value) list.value.scrollTop = 0
  expanded.value = ''
})
</script>

<template>
  <section class="item-picker" aria-label="原 Spec 验收项">
    <div class="picker-header">
      <h3>验收项 <span role="status">已选 {{ selected.length }} / {{ items.length }}</span></h3>
      <Button v-if="compact" class="picker-toggle" type="button" variant="ghost" size="sm" :aria-expanded="!collapsed"
        :aria-controls="pickerId" @click="collapsed = !collapsed">
        {{ collapsed ? (locked ? '查看范围' : '调整范围') : '收起验收项' }}<ChevronRight class="delivery-chevron" />
      </Button>
      <small v-if="locked" class="lock-hint">原任务范围已锁定</small>
      <small v-else-if="items.some(item => item.mandatory)" class="lock-hint">必验项已锁定</small>
    </div>
    <div :class="{ collapsed: compact && collapsed }" :id="pickerId">
      <div class="picker-tools">
        <div class="search-box">
          <Search aria-hidden="true" />
          <input v-model="query" type="search" aria-label="搜索验收项" placeholder="搜索编号或内容" @keydown.enter.prevent />
        </div>
        <label v-if="!locked"><input type="checkbox" :checked="all" :indeterminate="partial" :disabled="disabled" @change="toggle" />
          {{ filtered ? '全选筛选结果' : '全选' }}</label>
        <label v-if="!locked"><input v-model="onlySelected" type="checkbox" />只看已选</label>
      </div>
      <div ref="list" class="delivery-rows workbench-scroll">
        <div v-for="item in visible" :key="item.id" class="delivery-row">
          <label>
            <input v-model="selected" type="checkbox" :value="item.id" :disabled="item.mandatory || locked" />
            <b>{{ item.id }}</b>
            <span class="item-title">{{ item.title }}</span>
            <span v-if="item.mandatory || item.experience || item.independentReview || repairItems?.includes(item.id)" class="flags">
              <span v-if="repairItems?.includes(item.id)" class="repair-label">待修复</span>
              <span v-if="item.mandatory">必验</span>
              <span v-if="item.experience">需体验</span>
              <span v-if="item.independentReview">独立核对</span>
            </span>
          </label>
          <Button type="button" variant="ghost" size="icon" :aria-label="item.id + ' 验收详情'"
            :title="expanded === item.id ? '收起详情' : '查看验收详情'" :aria-expanded="expanded === item.id"
            @click="expanded = expanded === item.id ? '' : item.id">
            <ChevronRight class="delivery-chevron" />
          </Button>
          <div v-if="expanded === item.id" class="item-detail">
            <p v-for="(line, index) in item.lines" :key="index">{{ line }}</p>
            <details v-if="item.lines.length">
              <summary>查看原文</summary>
              <p>{{ item.text }}</p>
            </details>
            <p v-else>{{ item.text }}</p>
          </div>
        </div>
        <div v-if="!visible.length" class="picker-empty" role="status">
          {{ onlySelected && !selected.length ? '尚未选择验收项' : '没有匹配的验收项' }}
          <Button v-if="filtered" type="button" variant="outline" @click="query = ''; onlySelected = false">重置筛选</Button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.item-picker { container: picker / inline-size; min-width: 0; }
.picker-header, .picker-tools, .picker-empty { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 14px; }
.picker-header { justify-content: space-between; }
.picker-header span { font-size: 12px; font-weight: 450; color: var(--brand-color-text-secondary); margin-left: 6px; font-variant-numeric: tabular-nums; }
.picker-tools { margin-block: 8px; }
.search-box { flex: 1 1 150px; position: relative; }
.search-box svg { width: 15px; position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--brand-color-text-secondary); pointer-events: none; }
.item-picker .search-box input[type=search] { padding-left: 30px; }
.picker-empty { justify-content: center; padding: 20px 0; }
.delivery-rows {
  max-height: clamp(240px, 44dvh, 465px);
  overflow-y: auto;
  scrollbar-width: thin;
  border-block: 1px solid var(--yss-colors-border);
}
.delivery-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
.delivery-row + .delivery-row { border-top: 1px solid var(--yss-colors-border); }
.delivery-row:hover { background: var(--brand-color-fill-secondary); }
.delivery-row:has(input:checked) { background: var(--yss-colors-primary-bg); }
.delivery-row label:has(input[type=checkbox]) {
  display: grid;
  grid-template-columns: auto minmax(74px, 13%) 1fr auto;
  align-items: center;
  gap: 4px 8px;
  padding: 8px;
  min-height: 36px;
}
.delivery-row b { font-weight: 550; font-variant-numeric: tabular-nums; }
.repair-label { color: var(--ap-bad); }
.flags { display: flex; flex-wrap: wrap; gap: 5px; color: var(--brand-color-text-secondary); font-size: 12px; }
.item-detail { grid-column: 1/-1; padding: 0 12px 10px 31px; white-space: pre-wrap; line-height: 1.65; }
.item-detail summary { color: var(--yss-color-primary-control); border: none; }
@container draft (min-width: 820px) {
  .picker-toggle { display: none; }
}
@container draft (max-width: 819px) {
  .collapsed, .picker-toggle + .lock-hint { display: none; }
}
@container picker (max-width: 510px) {
  .delivery-row label:has(input[type=checkbox]) { grid-template-columns: auto minmax(74px, 32%) 1fr; }
  .item-title { grid-area: 2 / 2 / auto / -1; }
  .flags { justify-self: end; justify-content: end; }
  .delivery-row > button { align-self: start; }
  .search-box { flex-basis: 100%; }
  .delivery-row > button { min-width: 36px; min-height: 40px; }
}
</style>
