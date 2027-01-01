<script setup lang="ts">
import { computed } from 'vue'
import { Bot, ChevronRight, CircleUserRound, FileText, History } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { digest, owners, status, type Task } from './model'
import { lead, progress } from './team'
import { clearedFor, runsFor, type Run } from './trail'
import type { Pilot } from './pilot'
import RunPlayback from './RunPlayback.vue'

const props = defineProps<{ items:Task[]; pilot:Pilot; visible:boolean }>()
defineEmits<{ open:[id:number]; record:[run:Run]; requirements:[] }>()
const current = computed(() => props.items.filter(t => t.ids.length && (!t.bot || t.bot.scope === '本版明确')))
const records = computed(() => current.value.flatMap(task => {
  if (!task.bot || props.pilot.member !== 'engineer' || clearedFor(props.pilot,task)) return []
  return runsFor(task, props.pilot).filter(run => run.who === task.owner)
}))
const other = computed(() => current.value.filter(t => !records.value.some(r => r.task.id === t.id)))
</script>
<template>
  <div class="p4-executions">
    <div class="execution-title">
      <FileText /><strong>移动端 MVP</strong>
      <code>{{ digest.slice(0,12) }}</code>
      <Button variant="ghost" size="sm" @click="$emit('requirements')">需求与验收<ChevronRight/></Button>
    </div>
    <div class="execution-overview">
      <span>本版可见工作 {{ current.length }} 项</span>
      <span>执行记录 {{ records.length }} 条</span>
      <span>工作已结束与验收通过分别统计</span>
    </div>
    <section v-if="records.length">
      <h3><Bot/>Bot 执行记录 <small>{{records.length}} 条</small></h3>
      <article v-for="r in records" :key="r.ref">
        <div class="exec-line">
          <img v-if="owners[r.who]" :src="owners[r.who]" alt="" width="28" height="28" />
          <button type="button" class="exec-row" data-slot="run-record" @click="$emit('open',r.task.id)">
            <strong>#{{r.task.id}}　{{ r.title }}</strong>
            <small>{{r.who}} · {{ r.ref }} · {{r.result || '等待结果'}}</small>
          </button>
          <Button variant="outline" size="sm" @click="$emit('record',r)"><History/>工作记录</Button>
        </div>
        <RunPlayback class="execution-replay" :items="[r.task]" :run="r" :p="pilot" :visible="visible" />
      </article>
    </section>
    <div v-else class="execution-title empty"><Bot/>本版暂无可见的 Bot 记录
      <Button variant="outline" size="sm" @click="$emit('requirements')">选择需求<ChevronRight/></Button>
    </div>
    <section v-if="other.length">
      <h3><CircleUserRound/>其他工作 <small>{{other.length}} 项</small></h3>
      <article v-for="t of other" :key="t.id">
        <div class="exec-line">
          <button type="button" class="exec-row" data-slot="run-record" @click="$emit('open',t.id)">
            <strong>#{{t.id}}　{{ t.title }}</strong>
            <small>{{lead(t)}} · {{status(t)}} · {{progress(t)}}</small>
          </button>
          <Button variant="outline" size="sm" @click="$emit('open',t.id)">查看原任务</Button>
        </div>
      </article>
    </section>
  </div>
</template>
<style scoped>
.p4-executions { display:grid; gap:12px; min-width:0; padding:2px 1px 22px; text-align:start; }
.p4-executions :deep(svg) { width:16px; height:16px; flex:none; }
.execution-title,.execution-overview,.exec-line,h3 { display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; }
.execution-title strong { font-size:16px; flex:1; }
.execution-title > svg { color:var(--acb-accent); }
.execution-title code,small,.execution-overview { font-size:12px; color:var(--acb-muted); font-weight:400; }
.execution-overview { justify-content:start; }
.execution-overview span:last-child { margin-inline-start:auto; }
section,.empty { padding:10px 16px; background:var(--acb-paper); border:1px solid var(--acb-line); border-radius:11px; }
.empty { justify-content:center; font-size:13px; }
h3 { margin:0; font-size:14px; padding:5px 0 12px; font-weight:600; }
article { padding:9px 2px; border-top:1px solid var(--acb-line); }
.exec-row { display:grid; flex:1 1 175px; gap:3px; text-align:left; height:auto; padding:0; overflow-wrap:anywhere; font-size:13px; }
.exec-row:hover strong { color:var(--acb-accent); }
.exec-row strong { font-weight:550; }
.execution-replay { margin:4px 0 0 40px; }
@media (width < 720px) {
  section { padding:8px 12px; }
  .execution-replay,.execution-overview span:last-child { margin-inline-start:0; }
  .exec-line button,.execution-title button { min-height:44px; }
}
</style>
