<script setup lang="ts">
import { inject, ref, watch } from 'vue'
import { History } from '@lucide/vue'
import type { Work } from '@/services/acceptance-board'
import { elapsed, taskExecution } from '../hooks/taskExecution'

const props=defineProps<{task:Work;started?:string;numbered?:boolean;compact?:boolean;elapsedOnly?:boolean}>()
const process=inject(taskExecution,undefined)
const now=ref(Date.now())
watch(()=>props.started,(value,_,onCleanup)=>{
  if (!value) return
  now.value=Date.now()
  const timer=setInterval(()=>{now.value=Date.now()},1000)
  onCleanup(()=>clearInterval(timer))
},{immediate:true})
</script>
<template>
  <small v-if="elapsedOnly && started && process?.available(task)">已用 {{elapsed(started, now)}}</small>
  <button v-else-if="!elapsedOnly && process?.available(task)" type="button" class="execution-link" :class="{compact}" :title="compact ? '查看执行过程' : undefined" aria-haspopup="dialog"
    :data-return-id="'process:' + task.id" :aria-label="'查看执行过程 · 任务 #'+task.number" @click.stop="process.show(task, $event.currentTarget)">
    <History aria-hidden="true" /><span v-if="numbered">#{{ task.number }} · </span>{{ compact ? '过程' : '查看执行过程' }}<span v-if="started">· {{elapsed(started,now)}}</span>
  </button>
</template>
<style scoped>
button.execution-link {
  display:inline-flex; flex-wrap:wrap; gap:4px; align-items:center; width:fit-content;
  min-height:28px; color:var(--acb-accent,var(--primary)); font-size:13px; font-weight:500;
  text-align:start; font-variant-numeric:tabular-nums;
}
.execution-link:hover { text-decoration:underline }
.execution-link svg { width:14px; height:14px }
</style>
