<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { Assistant } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  groups: { id: string; name: string; assistants: Assistant[] }[]
  pending: boolean
  filtered: boolean
  unread: boolean
}>()
const emit = defineEmits<{ review: [trigger: EventTarget | null]; clearFilter: [] }>()
const selected = defineModel<string[]>({ required: true })
const chosen = computed(() => new Set(selected.value))
const visible = computed(() => props.groups.flatMap(group => group.assistants))
const hiddenCount = computed(() => selected.value.length - visible.value.filter(a => chosen.value.has(a.id)).length)
const panel = useTemplateRef<HTMLElement>('panel')
function checked(rows: Assistant[]) {
  const count = rows.filter(a => chosen.value.has(a.id)).length
  return count === 0 ? false : count === rows.length ? true : 'indeterminate'
}
function toggle(rows: Assistant[], add: boolean) {
  const next = new Set(selected.value)
  for (const row of rows) {
    if (add) next.add(row.id)
    else next.delete(row.id)
  }
  selected.value = [...next]
}
function focus(id?: string) {
  const selector = id ? '[data-choice="' + CSS.escape(id) + '"]' : '[role=checkbox]'
  const target = panel.value?.querySelector<HTMLElement>(selector)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'nearest' })
}
defineExpose({ focus })
</script>

<template>
  <div ref="panel" class="assistant-selector" role="group" aria-label="批量选择助手">
    <div class="selection-header">
      <label>
        <Checkbox class="batch-checkbox" :model-value="checked(visible)" :disabled="!visible.length" @update:model-value="toggle(visible, $event === true)" />
        {{ unread ? '全选未读' : filtered ? '全选结果' : '全选助手' }} ({{ visible.length }})
      </label>
      <Button v-if="selected.length" variant="ghost" size="xs" @click="selected = []">清空</Button>
    </div>
    <div v-scroll-edges class="bot-entries scroll-fade-y">
      <section v-for="group in groups" :key="group.id">
        <label v-if="group.id || groups.length > 1" class="selection-folder">
          <Checkbox class="batch-checkbox" :aria-label="'全选文件夹 ' + group.name" :model-value="checked(group.assistants)"
            @update:model-value="toggle(group.assistants, $event === true)" />
          <span class="truncate">{{ group.name }}</span><small>{{ group.assistants.length }}</small>
        </label>
        <label v-for="bot in group.assistants" :key="bot.id" class="selection-row" :data-selected="chosen.has(bot.id)">
          <Checkbox class="batch-checkbox" :data-choice="bot.id" :aria-label="'选择助手 ' + bot.settings.name" :model-value="chosen.has(bot.id)"
            @update:model-value="toggle([bot], $event === true)" />
          <BotAvatar :avatar="bot.settings.avatar" :identity="bot.id" :size="32" />
          <span class="min-w-0 grid" :title="bot.settings.name">
            <strong class="truncate">{{ bot.settings.name }}</strong>
            <small class="truncate">{{ bot.settings.title || bot.settings.runtime.host }}</small>
          </span>
        </label>
      </section>
      <p v-if="!visible.length" class="catalog-empty muted px-3 py-3">
        没有匹配的助手
        <Button v-if="filtered" variant="link" @click="emit('clearFilter')">清除筛选</Button>
      </p>
    </div>
    <div class="selection-footer">
      <div role="status">已选 {{ selected.length }} 个
        <small v-if="hiddenCount" class="block">含筛选外 {{ hiddenCount }} 个</small>
      </div>
      <Button type="button" size="sm" variant="destructive" :disabled="pending || !selected.length"
        @click="emit('review', $event.currentTarget)"><Trash2 />删除</Button>
    </div>
  </div>
</template>

<style scoped>
.assistant-selector { display:flex; flex-direction:column; flex:1; min-height:0; font-size:13px; color:var(--workbench-text); }
.assistant-selector label { display:flex; align-items:center; gap:9px; min-width:0; cursor:pointer; }
.selection-header, .selection-footer { display:flex; align-items:center; justify-content:space-between; gap:4px; flex:none; }
.selection-header { min-height:36px; border-bottom:1px solid var(--border); margin:0 12px 6px; padding-left:2px; }
.selection-header label { font-weight:500; min-height:32px; }
.selection-footer { padding:10px 12px; border-top:1px solid var(--border); }
.selection-footer button { gap:5px; }
.assistant-selector section { flex:none; display:grid; grid-template-columns:minmax(0, 1fr); gap:3px; min-width:0; }
.selection-folder { font-size:12px; font-weight:600; padding:7px 8px; }
.selection-row { padding:6px 8px; min-height:48px; border-radius:9px; transition:var(--workbench-choice-transition); }
@media (hover:hover) {
  .selection-row:hover { background-color:var(--workbench-choice-hover); }
}
.selection-row[data-selected=true] {
  background-color:var(--workbench-choice-selected);
  box-shadow:inset 0 0 0 1px var(--workbench-choice-edge);
}
.selection-row:has([data-touch-pressed]), .selection-row:active:not(:where([data-touch-input] *)) {
  background-color:var(--workbench-choice-pressed);
}
@media (prefers-contrast:more), (forced-colors:active) {
  .selection-row[data-selected=true] { outline:1px solid currentColor; outline-offset:-1px; }
}
.selection-row strong { font-weight:550; }
.assistant-selector small { font-size:12px; font-weight:400; color:var(--muted-foreground); }
</style>
