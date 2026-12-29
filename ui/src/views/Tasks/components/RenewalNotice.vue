<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { ProgressRun } from '@yss/protocol/board-progress'
import { runGroups, type ProgressIntent } from '../schemas/delivery'
const props = defineProps<{ runs:ProgressRun[]; busy:boolean; canWrite:boolean }>()
const emit = defineEmits<{ progress:[intent:ProgressIntent] }>()
const groups = computed(() => runGroups(props.runs.filter(r=>r.renewal?.token && !r.precheckHold)).map(rows=>({
  change:rows[0].renewal!, total:rows.length, ready:rows.slice(0,1000)
})))
</script>
<template>
  <div v-for="{change,ready,total} in groups" :key="change.group" class="renewal">
    <div>
      <b>{{change.currentHome ? '原委托已失效' : change.branch ? '验收配置待核对' : '验收助手更换了模型'}}<span v-if="ready.length<total">，本次核对前 {{ready.length}} 条，共 {{total}} 条</span><span v-else-if="ready.length>1">，本组只需核对一次</span></b>
      <small v-if="change.currentHome">核对 {{ready[0].projects.length}} 个工程的当前分支和验收助手，确认后只运行验收，不写回代码。</small>
      <small v-else-if="change.branch">{{change.current}} · {{change.branch}}</small>
      <small v-else>{{change.previous.split('/').at(-1)}} <ArrowRight aria-label="变更为" /> {{change.current.split('/').at(-1)}}</small>
      <small v-if="!change.currentHome">原工程、分支和成员已核对 · 仅验收，不写回代码</small>
    </div>
    <Button v-if="canWrite && ready.length" :disabled="busy" @click="emit('progress',{action:'renew',runs:ready.map(r=>r.id)})">
      {{ready.length<total ? '核对前 '+ready.length+' 条' : ready.length>1 ? '核对本组 · '+ready.length+' 条' : '核对 '+ready[0].clause+' 委托'}}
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
