<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { ProgressRun } from '@yss/protocol/board-progress'
import { runGroups, type ProgressIntent } from '../schemas/delivery'
const props = defineProps<{ runs:ProgressRun[]; busy:boolean; canWrite:boolean }>()
const emit = defineEmits<{ progress:[intent:ProgressIntent] }>()
const groups = computed(() => runGroups(props.runs.filter(r=>r.renewal?.token && !r.precheckHold)).map(rows=>({
  change:rows[0].renewal!, ready:rows.slice(0,1000)
})))
</script>
<template>
  <div v-for="{change,ready} in groups" :key="change.group" class="renewal">
    <div>
      <b>验收助手的模型已变更</b>
      <small>{{change.previous.split('/').at(-1)}} <ArrowRight aria-label="变更为" /> {{change.current.split('/').at(-1)}}</small>
      <small>原工程、分支和成员已核对 · 仅验收，不写回代码</small>
    </div>
    <Button v-if="canWrite && ready.length" :disabled="busy" @click="emit('progress',{action:'renew',runs:ready.map(r=>r.id)})">
      核对 {{ready.length}} 条委托
    </Button>
  </div>
</template>
<style scoped>
.renewal { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; border-radius:8px; background:color-mix(in srgb,var(--acb-accent) 6%,var(--acb-paper)); margin-block:6px 12px; padding:12px 15px; font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
.renewal div { min-width:0; }
small { display:block; font-size:12px; color:var(--acb-muted); margin-top:2px; }
small svg { display:inline; vertical-align:middle; width:14px; height:14px; }
button[data-slot=button] { height:auto; font-size:13px; min-height:34px; }
@media (pointer:coarse) { button[data-slot=button] { min-height:44px; } }
</style>
