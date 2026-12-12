<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef } from 'vue'
import { Search, X } from '@lucide/vue'
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '@/components/ui/popover'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

const props = defineProps<{
 label: string
 summary?: string
 count?: number
 totalCount?: number
 clearable?: boolean
 searchable?: boolean
 searchPlaceholder?: string
}>()
const emit = defineEmits<{ clear: [] }>()
const search = defineModel<string>('search', { default: '' })
const onlySelected = defineModel<boolean>('onlySelected', { default: false })
const id = useId()
const footer = useTemplateRef<HTMLDivElement>('footer')
const body = useTemplateRef<HTMLDivElement>('body')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const showSearch = computed(() => props.searchable ?? (props.totalCount ?? 0) >= 8)

function onOpenChange(open: boolean) {
 if (!open) {
  search.value = ''
  onlySelected.value = false
  return
 }
 void nextTick(() => {
  body.value?.querySelector<HTMLElement>('.filter-option.checked')?.scrollIntoView({ block: 'nearest' })
 })
}

async function clear() {
 emit('clear')
 onlySelected.value = false
 await nextTick()
 footer.value?.querySelector<HTMLButtonElement>('[data-filter-done]')?.focus()
}

function clearSearch() {
 search.value = ''
 searchInput.value?.focus()
}
</script>

<template>
 <Popover @update:open="onOpenChange">
  <PopoverTrigger as-child>
   <Button type="button" variant="outline" class="filter-trigger" :class="{ selected: count }">
    <span>{{ label }}</span>
    <span v-if="summary" class="filter-summary">{{ summary }}</span>
    <Badge v-if="count" variant="secondary" class="filter-count">{{ count }}</Badge>
    <svg class="filter-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
   </Button>
  </PopoverTrigger>
   <PopoverContent as-child class="p-0" align="start" :side-offset="7" :collision-padding="12">
    <div class="filter-popover" :aria-labelledby="id">
     <div class="popover-heading">
      <strong :id="id">{{ label }}</strong>
      <span v-if="clearable" class="muted">
       {{ count ? (totalCount ? `已选 ${count} / ${totalCount}` : `已选 ${count} 项`) : (totalCount ? `全部（${totalCount}）` : '全部') }}
      </span>
     </div>
     <div v-if="showSearch || (count ?? 0) > 0 && (totalCount ?? 0) >= 8" class="popover-controls">
      <div v-if="showSearch" class="popover-search">
       <Search :size="13" aria-hidden="true" />
       <input ref="searchInput" v-model="search" type="search" :placeholder="searchPlaceholder ?? `搜索${label}`" :aria-label="`搜索${label}`" autocomplete="off" />
       <button v-if="search" type="button" class="popover-search-clear" aria-label="清除搜索" @click="clearSearch">
        <X :size="12" aria-hidden="true" />
       </button>
      </div>
      <Button v-if="(count ?? 0) > 0 && (totalCount ?? 0) >= 8" type="button" variant="ghost" size="xs" class="popover-only-selected" :aria-pressed="onlySelected" @click="onlySelected = !onlySelected">
       {{ onlySelected ? '看全部' : '仅看已选' }}
      </Button>
     </div>
     <div ref="body" v-scroll-edges class="popover-body scroll-fade-y"><slot /></div>
     <div ref="footer" class="popover-footer">
      <Button v-if="clearable" type="button" variant="ghost" :disabled="!count" @click="clear">清除</Button>
      <PopoverClose as-child><Button type="button" variant="outline" data-filter-done>完成</Button></PopoverClose>
     </div>
    </div>
   </PopoverContent>
 </Popover>
</template>

<style scoped>
.filter-trigger { font-size:12px; gap:7px; max-width:100%; min-width:0; height:var(--workbench-field-height); min-height:var(--workbench-field-height); border-radius:6px; padding:0 10px; border-color:var(--yss-colors-border-control); }
.filter-trigger.selected { color:#315dcf; border-color:#cbd8fa; background:#f5f8ff; }
.filter-summary { max-width:100px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--brand-color-text-secondary); font-weight:400; }
.filter-count { display:grid; place-items:center; min-width:18px; height:18px; padding:0 4px; border-radius:5px; background:#e4ecff; color:#315dcf; font-size:11px; }
.filter-chevron { flex:none; color:var(--brand-color-text-secondary); transition:transform .15s; }
.filter-trigger[data-state=open] .filter-chevron { transform:rotate(180deg); }
.filter-popover {
 z-index:30;
 width:280px;
 max-width:min(calc(100vw - 24px), var(--reka-popover-content-available-width, 100vw));
 max-height:var(--reka-popover-content-available-height, calc(100dvh - 24px));
 display:flex;
 flex-direction:column;
 border:1px solid #dce2eb;
 border-radius:10px;
 background:#fff;
 color:var(--brand-color-text);
 box-shadow:0 8px 30px #1721361f;
 overflow:hidden;
}
.popover-heading { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:12px 14px; border-bottom:1px solid #edf0f4; font-size:12px; }
.popover-controls { display:flex; align-items:center; gap:6px; padding:8px 10px; border-bottom:1px solid #edf0f4; background:#fafbfc; flex:none; }
.popover-search { position:relative; display:flex; align-items:center; flex:1; min-width:0; }
.popover-search svg { position:absolute; left:8px; color:var(--brand-color-text-secondary); pointer-events:none; }
.popover-search input { width:100%; height:28px; min-height:28px; padding:2px 24px 2px 26px; border:1px solid var(--yss-colors-border-control); border-radius:6px; background:#fff; font-size:12px; }
.popover-search-clear { position:absolute; right:4px; display:grid; place-items:center; width:20px; height:20px; border:0; border-radius:4px; background:transparent; color:var(--brand-color-text-secondary); }
.popover-search-clear:hover { background:var(--brand-color-fill-secondary); color:var(--brand-color-text); }
.popover-only-selected { flex:none; height:28px; min-height:28px; padding-inline:8px; font-size:11px; }
.popover-only-selected[aria-pressed='true'] { background:var(--yss-colors-primary-bg); color:var(--yss-color-primary-control-active); }
.popover-body { overflow:auto; overscroll-behavior:contain; padding:6px; min-height:0; max-height:320px; }
.popover-footer { display:flex; justify-content:flex-end; gap:8px; padding:8px 10px; border-top:1px solid #edf0f4; }
.popover-footer>:first-child:not(:last-child) { margin-right:auto; }
@media (width < 720px) { .filter-trigger { min-height:44px; }.popover-search input { min-height:36px; font-size:16px; }.popover-only-selected { min-height:36px; }.popover-footer :deep(button) { min-height:44px; } }
</style>
