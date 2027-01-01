<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight, Columns3, ListChecks } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { workStatus, branchKey, type Work } from '@/services/acceptance-board'
import type { Row } from '../schemas/acceptance'

const props=defineProps<{
  tasks: Work[]
  rows: Row[]
  visible: boolean
  partial: boolean
  local: boolean
  failed: boolean
  ready: boolean
  clause: string
}>()
const emit=defineEmits<{open:[id:string];board:[]}>()
const expanded=ref(false)
const active=computed(()=>props.tasks.filter(t=>!t.deliveryHistory && t.stage!=='已结束').length)
const ended=computed(()=>props.tasks.filter(t=>!t.deliveryHistory && t.stage==='已结束').length)
const elsewhere=computed(()=>props.tasks.filter(t=>t.originLink).length)
const evidence=computed(()=>{
  const ids=new Set(props.rows.map(r=>r.c.id))
  const tested=new Set<string>()
  const signed=new Set<string>()
  for(const t of props.tasks){
    if (t.deliveryHistory || !t.scope) continue
    for (const p of t.proofs) {
      if (!['实测','复验','联调'].includes(p.kind) || p.version!==t.scope.version) continue
      for (const id of p.clauses) if (ids.has(id) && t.scope.clauses.includes(id)) tested.add(id)
    }
    for (const s of t.signoffs ?? []) {
      if (t.blocked || t.comparison || !t.confirmed?.includes(branchKey(s))) continue
      for (const id of s.clauses) if (ids.has(id) && t.scope.clauses.includes(id)) signed.add(id)
    }
  }
  if (props.ready && !props.failed) for (const row of props.rows) {
    if (row.reviewed || row.reviewAvailable || row.measured || row.experience || row.trial) tested.add(row.c.id)
  }
  return {tested:tested.size,signed:signed.size}
})
function choose(id?:string){
  expanded.value=false
  if (id) emit('open',id)
  else emit('board')
}
</script>

<template>
  <Popover v-model:open="expanded">
    <PopoverTrigger as-child>
      <Button variant="outline" size="sm" data-clause-work><ListChecks/>关联工作 {{visible ? (partial?'至少 ':'')+tasks.length : '…'}}</Button>
    </PopoverTrigger>
    <PopoverContent class="clause-work" align="start" :aria-label="clause+' 的本版工作'">
      <strong>{{clause}} · 本版工作</strong>
      <small v-if="!visible || partial" role="status">{{visible?'部分来源待核实，仅列出可查记录。':'正在核对其他来源…'}}</small>
      <p>在办 {{active}} 项 · 已结束 {{ended}} 项</p>
      <small v-if="tasks.length>active+ended">另有 {{tasks.length-active-ended}} 项历史记录，仅供查阅</small>
      <small v-if="elsewhere">{{elsewhere}} 项来自其他范围，请点原任务查阅。看板只筛当前来源。</small>
      <div class="proof-summary">
        <span v-if="evidence.tested">有本版实测记录 {{evidence.tested}} / {{rows.length}} 条</span>
        <span v-else>{{failed || !visible || partial?'实测依据待核实':local&&!ready?'正在查本版实测…':'关联工作内未见本版实测记录'}}</span>
        <span>{{evidence.signed?'有已签收分支的条件 '+evidence.signed+' 条':'未查到可核实的业务签收'}}</span>
      </div>
      <div v-if="tasks.length" class="work-links">
        <Button v-for="task in tasks" :key="task.id" variant="ghost" @click="choose(task.id)">
          <span>#{{task.number}} {{task.title}}<small>{{task.originLink?.title}} {{task.stage==='已结束'?'已结束 · ':''}}{{workStatus(task)}}</small></span><ArrowUpRight/>
        </Button>
      </div>
      <Button size="sm" @click="choose()"><Columns3/>按此范围查看任务看板</Button>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.clause-work[data-slot]{display:grid;grid-template-columns:minmax(0,1fr);gap:9px;width:min(350px,calc(100vw - 24px));max-height:min(var(--reka-popover-content-available-height,75dvh),75dvh);overflow:auto;font-size:13px;overflow-wrap:anywhere}
.proof-summary,.work-links{display:grid;gap:4px;min-width:0}
.proof-summary{background:var(--brand-color-fill-secondary);padding:8px 10px;border-radius:8px}
.work-links{max-height:32dvh;overflow:auto}
.work-links [data-slot]{white-space:normal;font-size:13px;text-align:start;justify-content:space-between;height:auto;padding:6px}
small{display:block;font-size:12px;color:var(--brand-color-text-secondary)}
@media(width<720px),(pointer:coarse){.clause-work [data-slot=button]{min-height:44px}}
</style>
