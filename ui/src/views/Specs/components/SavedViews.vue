<script setup lang="ts">
import { computed, useId } from 'vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { savedSpecQuery } from '@/domains/spec'
import type { WorkQuery, SavedView } from '@/services/workbench'
const props = defineProps<{ query: WorkQuery; viewId?: string }>()
const emit = defineEmits<{ apply: [view: SavedView]; removed: [] }>()
const { catalog } = useWorkbenchCatalog()
const id = useId()
const views = computed(() => catalog.value?.savedViews.filter((view) => view.query.entity === 'spec') ?? [])
const current = computed(() => views.value.find((view) => view.id === props.viewId))
const changed = computed(() => {
  if (!current.value) return false
  const saved = savedSpecQuery(current.value)
  return (Object.keys(props.query) as (keyof WorkQuery)[]).some((key) =>
    JSON.stringify(saved[key]) !== JSON.stringify(props.query[key]))
})
const viewOptions = computed(() => [
  { value: 'temporary', label: '临时查询' },
  ...(props.viewId && props.viewId !== 'temporary' && !current.value
    ? [{ value: props.viewId, label: catalog.value ? '视图已失效' : '正在读取视图' }]
    : []),
  ...views.value.map((view) => ({ value: view.id, label: view.name }))
])
function select(value: string) {
  if (value === 'temporary') {
    emit('removed')
    return
  }
  const view = views.value.find((item) => item.id === value)
  if (view) emit('apply', view)
}
</script>
<template>
 <div class="saved-views">
  <label :for="id+'views'" class="view-label">视图</label>
  <SingleSelect :id="id+'views'" :model-value="viewId??'temporary'" :options="viewOptions" aria-label="视图" class="view-select" @update:model-value="select" />
  <span v-if="changed" class="view-changed">已调整</span>
 </div>
</template>

<style scoped>
.saved-views { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:0; min-width:0; }
.view-label { color:var(--brand-color-text-secondary); font-size:12px; }
.saved-views :deep(.view-select) { width:180px; max-width:100%; min-width:0; height:var(--workbench-field-height); color:#555d6a; }
.view-changed { color:#96601e; background:#fff5e5; border-radius:4px; padding:2px 5px; font-size:10px; }
@media (width < 720px) { .saved-views { margin-left:0; }.saved-views :deep(.view-select) { width:auto; flex:1; max-width:220px; } }
</style>
