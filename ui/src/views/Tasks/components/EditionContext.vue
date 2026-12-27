<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ShieldCheck } from '@lucide/vue'
import type { ProgressView } from '@yss/protocol/board-progress'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { homeProjects } from '../schemas/collaboration'
import { latestRuns, memberName } from '../schemas/delivery'

const props = defineProps<{version:string; project?:string; view?:ProgressView; count:number}>()
const members = computed(() => props.view ? homeProjects(props.view, props.project) : [])
const runs = computed(()=>[...latestRuns(props.view?.runs ?? []).values()])
const mode = computed(() => {
  if (!props.view) return '版本信息'
  if (!runs.value.length) return '验收范围'
  if (runs.value.every(r=>r.config?.verificationOnly)) return '仅验收'
  if (runs.value.every(r=>r.config?.verificationOnly===false)) return '研发与验收'
  return '委托范围'
})
const current = computed(()=>runs.value.length && runs.value.every(r=>r.config?.automatic))
const assignments = computed(()=>{
  const view = props.view
  if (!view) return []
  return [...new Set(runs.value.flatMap(r=>{
    const config=r.config
    if (!config?.reviewer) return []
    const channel=view.options.flatMap(p=>p.channels).find(c=>c.id===config.reviewChannel)
    return [[channel?.name,memberName(view,config.reviewer)].filter(Boolean).join(' · ')]
  }))]
})
</script>
<template>
  <Collapsible class="context">
    <div class="metadata">
      <code>{{version.slice(0,12)}}</code>
      <span>{{count}} 项需求</span>
      <CollapsibleTrigger aria-label="查看本版工程与委托">
        <ShieldCheck />{{mode}}{{members.length?' · Home '+members.length+' 个工程':''}}<ChevronDown />
      </CollapsibleTrigger>
    </div>
    <CollapsibleContent class="context-detail">
      <strong v-for="title in assignments" :key="title">{{title}}</strong>
      <p v-if="members.length">{{current ? '当前工作树' : 'Home 工程'}} · {{ members.map(p=>p.name+(p.readOnly?'（只读）':'')).join('、') }}</p>
      <p v-if="current && mode==='仅验收'">包含未提交改动。只采集证据，不写业务代码或共享服务。</p>
      <p v-else-if="current">包含未提交改动，各项沿用原委托权限。</p>
      <p v-else-if="view && !runs.length">验收本版只采集证据，不改业务代码。</p>
      <code>{{version}}</code>
    </CollapsibleContent>
  </Collapsible>
</template>
<style scoped>
.context { color:var(--acb-muted); font-size:12px; }
.metadata { padding-left:7px; display:flex; gap:3px 11px; align-items:center; flex-wrap:wrap; }
.metadata button { display:flex; align-items:center; gap:5px; min-height:28px; border-radius:6px; cursor:pointer; }
.metadata button:hover, .metadata button[aria-expanded=true] { color:var(--acb-accent); }
.metadata button:focus-visible { outline:2px solid var(--acb-accent); }
.metadata button[aria-expanded=true] svg:last-child { transform:rotate(180deg); }
.metadata svg { width:14px; height:14px; }
.context-detail { display:grid; gap:3px; margin:6px 0 3px; padding:11px 15px; background:var(--acb-tint); border-radius:7px; overflow-wrap:anywhere; }
.context-detail strong { color:var(--acb-ink); font-weight:550; }
.context-detail code { user-select:text; }
@container (width < 460px) { .metadata { gap:0 8px; padding-left:0; } }
@media (width < 720px), (pointer:coarse) { .metadata button { min-height:44px; } }
</style>
