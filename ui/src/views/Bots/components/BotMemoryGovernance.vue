<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { Activity, RefreshCw, ShieldCheck } from '@lucide/vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { desktopMemory, memoryReport, type DesktopMemoryStatus, type MemoryReport } from '@/services/workbench-bots'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'

const props = defineProps<{
  projects: Array<{ id:string; name:string; rootPath?:string }>
  bots?: Array<{ id:string; name:string }>
  initialProject?:string
}>()
defineEmits<{ manage:[id:string] }>()
const pid = ref(props.initialProject || props.projects[0]?.id || '')
const assistant = ref('')
const projects = computed(() => props.projects.map(p=>({ value:p.id, label:p.name+' · '+p.id.slice(0,8), description:p.rootPath || p.id })))
const bots = computed(() => [{value:'',label:'工程共享'}, ...(props.bots ?? []).map(b=>({value:b.id,label:b.name+' · 私用'}))])
const report = ref<MemoryReport>()
const service = ref<DesktopMemoryStatus>()
const error = ref(''), changing = ref(false)
const phases = { unsupported:'当前环境不支持增强', off:'未启用', sleeping:'休眠', restoring:'正在恢复',
  starting:'正在准备', ready:'已就绪', fallback:'同步异常', clearing:'清理中', retry:'清理待重试', cleared:'已清除' }
const health = computed(() => {
  const h = report.value?.health
  return h ? [['有效',h.active],['待审',h.pending],['冲突',h.conflict],['已过期',h.expired],['已替代',h.superseded]] : []
})
const metrics = computed(() => {
  const c = report.value?.total
  if (!c) return []
  return [
    { name:'检索命中率', n:c.hits, d:c.queries, tip:'有主要结果的查询 / 成功查询' },
    { name:'语义新增率', n:c.semantic, d:c.successes, tip:'语义新增查询 / 增强成功查询' },
    { name:'工具选入率', n:c.selected, d:c.candidates, tip:'实际选入工具的资料 / 可用增强候选' },
    { name:'引用率', n:c.cited, d:c.replies, tip:'有可核验引用的回答 / 获得增强资料的有效回答' },
    { name:'回退率', n:c.fallbacks, d:c.attempts, tip:'异常回退查询 / 应调用增强查询' },
    { name:'反馈有效率', n:c.helpful, d:c.feedback, tip:'有帮助 / 已提交反馈' },
  ]
})
let request:AbortController | undefined
let timer:ReturnType<typeof setTimeout> | undefined
function cancel() {
  clearTimeout(timer)
  request?.abort()
  changing.value = false
}
async function refresh(action?:'retry'|'rebuild', mask = true) {
  cancel()
  const id = pid.value, bot = assistant.value, previous = service.value
  if (mask) report.value = service.value = undefined
  error.value = ''
  if (document.hidden || !id || !projects.value.some(p=>p.value===id) || !bots.value.some(b=>b.value===bot)) return
  const ctrl = new AbortController()
  request = ctrl
  changing.value = !!action
  try {
    const signal = AbortSignal.any([ctrl.signal,AbortSignal.timeout(4000)])
    const [data,state] = await Promise.all([memoryReport(id,bot,signal), desktopMemory(id,signal,
      action && previous ? {action,revision:previous.revision} : undefined)])
    if (ctrl.signal.aborted) return
    report.value = data
    service.value = state
  } catch {
    if (ctrl.signal.aborted) return
    report.value = service.value = undefined
    error.value = '无法核实此范围的访问权或本机状态，请检查工程权限、助手和存储后刷新。'
  } finally {
    if (!ctrl.signal.aborted) {
      changing.value = false
      timer = setTimeout(()=>void refresh(undefined,false),2000)
    }
  }
}
function recheck() { void refresh() }
watch(pid,()=>{ assistant.value = '' },{flush:'sync'})
watch([pid,assistant,projects,bots],recheck,{immediate:true,flush:'sync'})
useRealtimeTopic('bots:overview',recheck,{includeResync:true})
window.addEventListener('focus',recheck)
document.addEventListener('visibilitychange',recheck)
onScopeDispose(()=>{
  cancel()
  window.removeEventListener('focus',recheck)
  document.removeEventListener('visibilitychange',recheck)
})
</script>

<template>
  <section class="memory-governance bot-ui-surface" aria-label="记忆治理">
    <header class="line"><Activity :size="15" /><h4>记忆治理</h4><span class="muted">本机 · 近 30 天</span>
      <Button class="ml-auto" variant="ghost" size="sm" :disabled="changing" @click="recheck"><RefreshCw :size="13" />刷新</Button>
    </header>
    <div v-if="projects.length" class="filters">
      <SingleSelect v-model="pid" :options="projects" aria-label="治理工程" class="w-full" />
      <SingleSelect v-model="assistant" :options="bots" aria-label="治理范围" class="w-full" />
    </div>
    <p v-if="!projects.length" class="muted">暂无可查看的工程。</p>
    <p v-else-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <template v-else-if="report && service">
      <div class="line"><h5>记忆健康度</h5>
        <Button variant="outline" size="sm" class="ml-auto" @click="$emit('manage',pid)">查看与核对</Button>
      </div>
      <dl class="health">
        <div v-for="[label,value] in health" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
      </dl>
      <div class="line"><h5>检索效果与采用反馈</h5><span class="muted">共 {{ report.total.queries }} 次查询</span></div>
      <dl class="metrics">
        <div v-for="m in metrics" :key="m.name">
          <dt>{{ m.name }}</dt>
          <dd>{{ m.d ? (100*m.n/m.d).toFixed(1)+'%' : '暂无样本' }} <small v-if="m.d">{{ m.n }} / {{ m.d }}</small></dd>
          <small>{{ m.tip }}</small>
        </div>
      </dl>
      <p class="muted">精确命中 {{ report.total.exact }} · 语义新增 {{ report.total.semantic }} · 无主要命中 {{ report.total.queries-report.total.hits }} · 相关线索 {{ report.total.clues }}</p>
      <p v-if="report.total.selected && !report.total.cited" class="muted">已有工具选入，未确认采用。</p>
      <details v-if="report.days.length">
        <summary>每日趋势与回退记录</summary>
        <ul><li v-for="d in report.days" :key="d.day">
          {{ d.day }}　命中 {{ d.hits }}/{{ d.queries }} · 新增 {{ d.semantic }} · 线索 {{ d.clues }} · 回退 {{ d.fallbacks }} · 引用 {{ d.cited }}
        </li></ul>
        <p class="muted">增强服务准备中、不可用或结果失效时使用原搜索。仅有线索的查询不计入命中。</p>
      </details>
      <div class="line divider"><h5>工程索引</h5><span class="bot-ui-pill" :data-tone="service.phase==='ready'?'brand':'neutral'">{{ phases[service.phase] }}</span>
        <div class="line ml-auto">
          <Button v-if="service.phase==='fallback'" variant="outline" size="sm" @click="refresh('retry')">重试</Button>
          <Button v-if="['ready','sleeping'].includes(service.phase)" variant="outline" size="sm" @click="refresh('rebuild')">重建</Button>
          <Button variant="outline" size="sm" @click="$emit('manage',pid)">管理启停</Button>
        </div>
      </div>
      <p class="muted">本范围有效 {{ report.health.active }} 条 · 进程 {{ service.rss ? (service.rss / 1048576).toFixed(1)+' MB' : '未运行' }}
        · {{ service.updatedAt ? '更新于 '+new Date(service.updatedAt).toLocaleString() : '暂无更新时间' }}</p>
      <h5 class="divider">治理建议</h5>
      <p>重复 {{ report.health.duplicates }} 条 · 已过期 {{ report.health.expired }} 条 · 缺少核验依据 {{ report.health.unverified }} 条</p>
      <BotMemoryTidyDrawer v-if="!assistant" :key="pid" scope="project_fact" :owner-id="pid" @applied="recheck" />
      <p v-else class="muted">私用记忆按助手与工程隔离，请在助手的记忆管理中逐条核对。</p>
      <footer class="line muted"><ShieldCheck :size="14" />仅保留本机日汇总。治理建议经人工确认后生效。</footer>
    </template>
    <p v-else role="status" class="muted">正在核验当前范围…</p>
  </section>
</template>

<style scoped>
.memory-governance { display:grid; grid-template-columns:minmax(0,1fr); padding:14px; gap:12px; font-size:12px; container-type:inline-size; }
.line { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
h4,h5,summary { font-weight:600; color:var(--workbench-title); }
h4 { font-size:14px; }
h5 { font-size:13px; }
summary { cursor:pointer; }
.muted,dt,small { color:var(--workbench-muted,var(--muted-foreground)); }
.filters,.metrics,.health { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
.metrics,.health { background:var(--workbench-surface); border:1px solid var(--workbench-border); border-radius:10px; padding:12px; }
.health { grid-template-columns:repeat(5,minmax(0,1fr)); }
.metrics { grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; }
dd { color:var(--workbench-title); font-size:16px; font-weight:600; font-variant-numeric:tabular-nums; margin-top:2px; }
small { font-size:11px; font-weight:400; }
.divider { border-top:1px solid var(--workbench-border); padding-top:12px; }
li { line-height:2; }
@container (max-width:550px) {
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .filters { grid-template-columns:minmax(0,1fr); }
  .memory-governance :deep(button),summary { min-height:44px; }
}
</style>
