<script setup lang="ts" generic="T extends { id: number | string }">
import { computed, ref } from 'vue'
import { useElementSize } from '@vueuse/core'
import { CircleDashed, CircleDot, Clock3, FileQuestion, CircleCheck, ChevronDown, ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { vFlowChange } from './flowChange'

const props = defineProps<{
  lanes: { stage: string; items: T[] }[]
  status: string
}>()
const emit = defineEmits<{ status: [value: string] }>()
defineSlots<{ default(scope: { item: T; stage: string }): unknown }>()
const folded = defineModel<string[]>('folded', { required:true })
const reveal = defineModel<boolean>('reveal', { required:true })
const area = ref<HTMLElement>()
const { width } = useElementSize(area)
const icons: Record<string, typeof CircleDot> = {
  待开始: CircleDashed, 进行中: CircleDot, 等待中: Clock3, 待确认: FileQuestion, 已结束: CircleCheck,
}
const compact = computed(() => !props.status && width.value >= 900 && width.value < 1128)
const signature = computed(() => JSON.stringify(props.lanes.map(l => [l.stage, l.items.map(i => i.id)])))

function collapsed(stage: string) {
  if (props.status === stage) return false
  return compact.value && stage === '已结束' ? !reveal.value : folded.value.includes(stage)
}

function toggle(stage: string) {
  if (compact.value && stage === '已结束') reveal.value = !reveal.value
  else folded.value = folded.value.includes(stage) ? folded.value.filter(v => v !== stage) : [...folded.value, stage]
}
</script>

<template>
  <div ref="area" class="task-lanes">
    <div v-flow-change="signature" class="lane-grid" :class="{ single:!!status }">
      <section v-for="{stage,items} in lanes" :key="stage" :class="{ finished:stage==='已结束' }" :aria-label="stage">
        <header>
          <Button variant="ghost" :aria-pressed="status===stage" :title="status===stage?'查看所有阶段':'只看'+stage"
            @click="emit('status',stage)">
            <component :is="icons[stage] ?? CircleDashed" :data-stage="stage" aria-hidden="true" />
            <strong>{{ stage }}</strong><small>{{ items.length }}</small>
          </Button>
          <Button v-if="!status && items.length" class="lane-fold" variant="ghost" :aria-expanded="!collapsed(stage)"
            :aria-label="(collapsed(stage)?'展开':'收起')+stage" @click="toggle(stage)">
            <template v-if="compact && stage==='已结束'">{{ collapsed(stage)?'展开结果':'收起结果' }}</template>
            <component :is="collapsed(stage)?ChevronRight:ChevronDown" />
          </Button>
        </header>
        <div v-if="!collapsed(stage)" class="lane-items">
          <small v-if="!items.length" class="lane-empty">暂无任务</small>
          <template v-for="item in items" :key="item.id">
            <slot :item="item" :stage="stage" />
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.task-lanes { container:tasks / inline-size; min-width:0; overflow-wrap:anywhere; }
.lane-grid,.lane-items { display:grid; gap:8px; align-items:start; grid-template-columns:minmax(0,1fr); }
.lane-grid > section { background:var(--acb-tint); border:1px solid var(--acb-line); border-radius:11px; padding:6px; min-width:0; }
.lane-items { grid-template-columns:repeat(auto-fill,minmax(min(244px,100%),1fr)); margin-top:5px; }
.lane-empty { text-align:center; padding:18px 2px; }
small { font-size:12px; color:var(--acb-muted); }
header {
  display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:3px 6px;
  position:sticky; top:0; z-index:3; background:var(--acb-tint); padding-block:3px; border-radius:8px;
}
header [data-slot] { font-size:13px; min-height:30px; height:auto; padding:3px 6px; gap:6px; }
header .lane-fold { color:var(--acb-muted); font-size:12px; }
header strong { font-size:14px; font-weight:600; }
header svg { width:14px; height:14px; flex:none; }
header svg[data-stage] { width:17px; height:17px; }
header svg[data-stage=待开始] { color:var(--acb-muted); }
header svg[data-stage=进行中] { color:var(--acb-accent); }
header svg[data-stage=等待中] { color:var(--ap-wait,var(--workbench-warning)); }
header svg[data-stage=待确认] { color:var(--ap-purple,#733e9e); }
header small {
  font-variant-numeric:tabular-nums; font-weight:500; padding:1px 5px; border-radius:5px;
  background:color-mix(in srgb,var(--acb-muted) 9%,transparent);
}
@container tasks (width >= 900px){
  .lane-grid:not(.single){grid-template-columns:repeat(4,minmax(0,1fr))}
  .lane-grid:not(.single) .finished{grid-column:1/-1}
  .lane-grid:not(.single) section:not(.finished) .lane-items{grid-template-columns:minmax(0,1fr)}
}
@container tasks (width >= 1128px){
  .lane-grid:not(.single){grid-template-columns:repeat(5,minmax(0,1fr))}
  .lane-grid:not(.single) .finished{grid-column:auto}
  .lane-grid:not(.single) .finished .lane-items{grid-template-columns:minmax(0,1fr)}
}
@media (width < 720px), (pointer:coarse) {
  header [data-slot] { min-height:44px; }
  header .lane-fold { min-width:44px; }
}
</style>
