<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FolderGit2, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { dshWorkbenchView, errorMessage } from '@/services/workbench'
import { worktrees } from '@/services/workbench-worktrees'
import BotWorktreeResults from './BotWorktreeResults.vue'

const props = defineProps<{stalled?:boolean; routeEntry?:boolean}>()
const emit=defineEmits<{changed:[]}>()
const route = useRoute()
const router = useRouter()
const open=ref(false)
const loading=ref(false)
const error=ref('')
const data=shallowRef<Awaited<ReturnType<typeof worktrees.inventory>>>()
const labels={running:'运行中',candidate:'待采用',attention:'需要处理',written:'已写回',retained:'保留与回收',removed:'已回收'}
const groups=computed(()=>{
  const rows=data.value?.rows ?? []
  return Array.from(new Set(rows.map(r=>r.group)),key=>{
    const items=rows.filter(r=>r.group===key)
    return {key,first:items[0]!,items:items.sort((a,b)=>Object.keys(labels).indexOf(a.state)-Object.keys(labels).indexOf(b.state))}
  })
})
async function refresh(release?:string) {
  if (loading.value) return
  loading.value=true
  error.value=''
  try {
    if (release) await worktrees.releaseTrial(release)
    data.value=await worktrees.inventory()
  } catch(e){error.value=errorMessage(e)}
  finally{loading.value=false}
}
function restoreTrigger(event: Event) {
  if (!props.routeEntry) return
  const trigger = document.getElementById('bot-board-more')
  if (trigger) {
    event.preventDefault()
    trigger.focus({preventScroll:true})
  }
}
function setOpen(next: boolean) {
  open.value = next
  if (!next && props.routeEntry && route.query.worktrees) {
    const nextQuery = { ...route.query }
    delete nextQuery.worktrees
    delete nextQuery.overviewTab
    void router.replace({ query: nextQuery })
  }
}
watch(
  [() => route.query.worktrees, () => props.stalled, dshWorkbenchView],
  ([flag, stalled, isDsh]) => {
    if (!props.routeEntry) return
    if (flag !== '1' || isDsh) open.value = false
    if (flag === '1' && !stalled && !isDsh && !open.value) {
      open.value = true
      void refresh()
    }
  },
  { immediate: true },
)
</script>

<template>
  <Button v-if="!routeEntry && !dshWorkbenchView" size="sm" variant="outline" class="h-7 text-xs" :disabled="stalled" @click="open=true;refresh()">
    <FolderGit2/>工作树管理
  </Button>
  <Sheet :open="open" @update:open="setOpen">
    <SheetContent side="right" @close-auto-focus="restoreTrigger" class="delegation-sheet-solid flex flex-col gap-0 p-0 sm:max-w-[680px]">
      <SheetHeader class="border-b px-4 py-3 pe-12 text-start">
        <SheetTitle class="flex items-center gap-2 text-sm">
          工作树管理
          <Button size="sm" variant="ghost" aria-label="刷新工作树" :disabled="loading" @click="refresh()"><RefreshCw :size="14"/></Button>
        </SheetTitle>
        <SheetDescription v-if="!data" class="sr-only">查看工作树占用、任务和验证结果</SheetDescription>
        <SheetDescription v-else class="text-xs">全工作台运行 {{data.occupied}}/4 · 任务工作树 {{data.rows.length}} · 验证工作树 {{data.trials.length}}</SheetDescription>
      </SheetHeader>
      <div class="flex-1 overflow-y-auto px-4 py-3 text-xs space-y-4">
        <p v-if="error" role="alert" class="text-destructive">{{error}}</p>
        <p v-if="loading" role="status">正在核对工作树…</p>
        <p v-else-if="!groups.length && !data?.queued.length && !error" class="text-muted-foreground">当前没有受管工作树。</p>
        <p v-if="data?.unknown" class="text-muted-foreground">检测到 {{data.unknown}} 个来源不明的目录，已保留。</p>
        <section v-if="data?.queued.length" class="space-y-2">
          <strong>等待分配 · {{data.queued.length}}</strong>
          <p v-for="row in data.queued" :key="row.id">{{row.project}} · {{row.branch}} · {{row.assistant}} · {{row.title}} · {{row.reason}}</p>
        </section>
        <section v-for="group in groups" :key="group.key" class="space-y-1">
          <div class="rounded-md bg-muted px-3 py-2">
            <strong>{{group.first.project}} · {{group.first.branch || '分离检出'}}</strong>
            <span class="float-right tabular-nums">同仓运行 {{group.first.occupied}}/2</span>
            <p class="mt-1 break-all text-muted-foreground">{{group.first.root}}</p>
          </div>
          <article v-for="row in group.items" :key="row.id" class="flex items-center gap-3 border-b px-2 py-3">
            <span class="shrink-0" :class="row.state==='attention'?'text-destructive':'text-muted-foreground'">{{labels[row.state]}}</span>
            <div class="min-w-0 flex-1 space-y-1 break-all">
              <strong>{{row.assistant}} · {{row.title}} <span v-if="row.version">v{{row.version}}</span></strong>
              <p v-if="row.note" class="text-muted-foreground">{{row.note}}</p>
              <p v-for="dep in row.dependencies" :key="dep.id">依赖 {{dep.title}} v{{dep.version ?? '待核实'}}</p>
              <p v-if="row.refs.length">被 {{row.refs.join('、')}} 引用</p>
            </div>
            <BotWorktreeResults :task="row" :stalled="stalled" @changed="refresh();emit('changed')"/>
          </article>
        </section>
        <section v-if="data?.trials.length" class="space-y-3">
          <strong>验证目录 · 保留与回收</strong>
          <article v-for="trial in data.trials" :key="trial.id" class="space-y-1 break-all rounded-md border p-3">
            <p>{{trial.location}}</p>
            <p>{{trial.note || (trial.busy?'等待执行退出':'可核对回收')}} · {{trial.bytes ?? '—'}} 字节变更</p>
            <Button size="sm" variant="outline" :disabled="loading || trial.busy || stalled" @click="refresh(trial.id)">核对并安全回收</Button>
          </article>
        </section>
      </div>
    </SheetContent>
  </Sheet>
</template>
