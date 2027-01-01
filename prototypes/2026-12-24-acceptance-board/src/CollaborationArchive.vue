<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight, FolderGit2, History, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import CollaborationPair from '../../../ui/src/components/workflow/CollaborationPair.vue'
import { status } from './model'
import { phase } from './team'
import type { Run } from './trail'
import Choice from './Choice.vue'

const props = defineProps<{
  history: { caller: string; run: Run }[]
  trees: boolean
  shared: boolean
  focus: number
}>()
const emit = defineEmits<{ close: []; select: [run: Run]; clear: [] }>()
const search = ref(''), by = ref('all'), to = ref('all'), bucket = ref('全部')
const choices = (all: string, values: string[]) => Object.fromEntries([['all',all], ...values.map(name=>[name,name])])
const callers = computed(() => choices('全部发起助手', props.history.map(h=>h.caller)))
const callees = computed(() => choices('全部接手助手', props.history.map(h=>h.run.who)))
const buckets = ['全部','进行中','待人工确认','失败或中断','已完成']
function state({task}: Run) {
  if (/失败|中断|超时/.test(status(task))) return '失败或中断'
  if (phase(task) === 4) return '已完成'
  return /待.*答复|待人工确认|待复核/.test(status(task)) ? '待人工确认' : '进行中'
}
const rows = computed(() => props.history.filter(({caller,run}) => {
  if (props.trees) return [28,51].includes(run.task.id)
  return (!props.focus || props.focus===run.task.id) && (by.value==='all'||caller===by.value) &&
    (to.value==='all'||run.who===to.value) &&
    [run.task.title, '#'+run.task.id, caller, run.who, run.task.bot?.project, props.shared ? '' : run.ref]
      .join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
}))
const matches = computed(() => rows.value.filter(({run})=>bucket.value==='全部'||state(run)===bucket.value))
function reset() { bucket.value='全部'; by.value=to.value='all'; search.value='' }
</script>
<template>
  <Sheet :open="true" @update:open="!$event && emit('close')">
    <SheetContent class="collab-archive">
      <SheetHeader>
        <SheetTitle><FolderGit2 v-if="trees"/><History v-else/>{{trees?'工作树管理':'协作记录'}}</SheetTitle>
        <SheetDescription>{{trees?'本地模拟 · 仅展示隔离候选和原任务。':'按发起和接手助手查找历史，打开协作详情可核对流程与回执。'}}</SheetDescription>
      </SheetHeader>
      <div class="archive-content">
        <template v-if="!trees">
          <div v-if="focus" class="current-scope">任务 #{{focus}} · 仅查看本轮协作<Button variant="ghost" size="sm" @click="reset(); emit('clear')">查看全部记录</Button></div>
          <div class="queries">
            <div class="capsule">
              <Button v-for="cap in buckets" :key="cap" variant="ghost" size="sm" :aria-pressed="bucket===cap" @click="bucket=cap">
                {{cap}} {{cap==='全部' ? rows.length : rows.filter(h=>state(h.run)===cap).length}}
              </Button>
              <Button v-if="by!=='all'||to!=='all'||search||bucket!=='全部'" variant="ghost" size="sm" @click="reset">重置</Button>
            </div>
            <div class="selectors">
              <Choice v-model="by" label="按发起助手筛选" :options="callers"/>
              <Choice v-model="to" label="按接手助手筛选" :options="callees"/>
              <label class="archive-search"><Search/><input type="search" v-model="search" aria-label="搜索协作记录" placeholder="搜索标题、助手、工程或编号" autocomplete="off"></label>
            </div>
          </div>
        </template>
        <div class="ledger">
          <button v-for="{caller,run} in matches" :key="run.ref" class="archive-item" @click="emit('select',run)">
            <span class="record-line"><strong>#{{run.task.id}} {{run.task.title}}</strong><span class="record-status" :data-state="state(run)">{{trees?'隔离候选':status(run.task)}}</span></span>
            <span class="record-line"><CollaborationPair :caller="caller" :callee="run.who"/><small>{{run.task.bot?.project}}</small><small v-if="!shared">{{run.ref}}</small></span>
            <span class="excerpt">{{shared ? run.task.bot?.result : run.result}}</span>
            <span class="detail-link">协作详情 <ArrowUpRight/></span>
          </button>
          <p v-if="!matches.length" role="status">{{ trees ? '当前没有可查看的候选。' : '没有符合条件的协作记录。' }}</p>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
<style>
.collab-archive[data-slot=sheet-content].inset-y-0 {
  --edge: var(--workbench-hairline, var(--line));
  --paper: var(--acb-paper, var(--ap-bg, white));
  --wash: color-mix(in srgb, currentColor 5%, var(--paper));
  width: min(100vw, 820px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0;
  gap: 0;
  background: var(--paper);
  color: var(--ap-ink, var(--ink));
  font-size: 13px;
}
</style>
<style scoped>
.collab-archive [data-slot=sheet-header] {padding:16px 46px 16px 20px;border-bottom:1px solid var(--edge);text-align:left;gap:4px}
.collab-archive [data-slot=sheet-description] {font-size:12px}
.collab-archive [data-slot=sheet-title], .record-line, .current-scope, .capsule, .detail-link, .archive-search {
  display:flex; align-items:center; gap:7px; flex-wrap:wrap;
}
.collab-archive [data-slot=sheet-title] {font-size:16px;font-weight:600}
.collab-archive svg {width:15px;height:15px;flex:none}
.archive-content {overflow:auto;min-height:0;padding:16px}
.queries, .ledger {border:1px solid var(--edge);border-radius:12px;background:var(--paper)}
.queries {padding:10px 12px;margin-bottom:12px}
.current-scope {justify-content:space-between;margin-bottom:10px;background:var(--wash);border-radius:8px;padding:4px 12px}
.capsule {gap:3px}
.capsule button {height:30px;padding:0 9px;font-size:12px}
.capsule [aria-pressed=true] {background:var(--wash);font-weight:600}
.selectors {display:grid;grid-template-columns:150px 150px minmax(0,1fr);gap:8px;margin-top:10px;align-items:center}
.selectors :deep(button),.archive-search {width:100%;height:32px;font-size:12px;min-width:0}
.archive-search {padding:0 9px;border:1px solid var(--edge);border-radius:7px;flex-wrap:nowrap}
.archive-search:focus-within {outline:2px solid var(--ap-link, var(--blue))}
.archive-search input[type=search] {flex:1;min-width:0;outline:none;background:none;box-shadow:none;border:none;padding:0;color:inherit;font:inherit;height:28px}
.ledger {overflow:hidden}
.archive-item {
  display:grid; gap:6px; position:relative; width:100%; height:auto; white-space:normal; padding:14px 105px 14px 14px;
  text-align:start; justify-content:stretch; overflow-wrap:anywhere; border:none; border-radius:0; font-size:13px;
  background:transparent; color:inherit; cursor:pointer;
}
.archive-item+.archive-item {border-top:1px solid var(--edge)}
.archive-item:hover,.archive-item:focus-visible {background:var(--wash);outline-offset:-2px}
.record-status {color:var(--workbench-action, var(--ap-link));background:var(--wash);font-size:11px;padding:1px 7px;border-radius:12px}
.record-status[data-state='失败或中断'] {color:var(--workbench-danger,#a12830);background:var(--workbench-danger-bg,#fff0f1)}
.record-status[data-state='待人工确认'] {color:var(--workbench-warning,#85531b);background:var(--workbench-warning-bg,#fff5e4)}
.excerpt, small, .ledger p {color:var(--workbench-secondary,var(--dim));font-size:12px}
.detail-link {color:var(--ap-link,var(--blue));position:absolute;right:14px;top:14px;font-size:12px}
.ledger p {padding:26px;text-align:center}
@media(min-width:681px) and (min-height:620px){
  .queries {position:sticky;top:0;z-index:1}
}
@media(max-width:680px){
  .selectors{grid-template-columns:repeat(2,minmax(0,1fr))}
  .archive-search{grid-column:1/-1}
  .archive-item{padding-right:14px}
  .detail-link{position:static}
  .capsule button {padding:0 5px}
}
</style>
