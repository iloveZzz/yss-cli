<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, History, Pause, RefreshCw } from '@lucide/vue'
import { useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import {
  changeAutomation, readAutomation,
  type AutomationSnapshot, type Schedule,
} from '@/services/workbench-automation'

const props = defineProps<{ showHistory?: boolean; subscriptionId?: string }>()
const emit = defineEmits<{ leave: []; updated: [] }>()
const router = useRouter()
const tabs = { schedules: '定时计划', subscriptions: '只读订阅', grants: '自动化授权', history: '计划回执' }
const modes = { reminder: '提醒', read: '只读分析', verify: '受控验证', candidateWrite: '修改并验证候选' }
const repeats = { once: '单次', interval: '固定间隔', daily: '每天', weekly: '每周', cron: '五字段 Cron' }
const states = {
  active: '已启用', paused: '已暂停', completed: '已完成', stopped: '已停止', expired: '到期',
  revoked: '已撤权', exhausted: '额度用完', invalidated: '已失效', claimed: '已受理', running: '执行中',
  blocked: '已阻塞', unknown: '待核对', skipped: '已跳过',
}
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
function format(at: string, timeZone = zone) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(at))
}
const section = ref<keyof typeof tabs>(props.subscriptionId ? 'subscriptions' : props.showHistory ? 'history' : 'schedules')
const focus = ref('')
const data = shallowRef<AutomationSnapshot>({ schedules: [], grants: [], runs: [], sources: [] })
const busy = ref(false)
const problem = ref('')
const notice = ref('')
const pending = shallowRef<{ action: 'stop' | 'revoke'; plan: Schedule }>()
const current = (id: string) => data.value.schedules.find(p => p.id === id)
const active = (id: string) => data.value.runs.some(run => run.scheduleId === id && !run.endedAt)
const sourceFor = (plan: Schedule) => data.value.sources.find(row => row.kind === plan.source.kind && row.id === plan.source.id)
const matchingRuns = computed(() => data.value.runs.filter(run => !focus.value || run.scheduleId === focus.value))
const grantRows = computed(() => data.value.grants.filter(g => !focus.value || g.scheduleId === focus.value))

let timer: ReturnType<typeof setInterval> | undefined
let request: AbortController | undefined
function select(tab: keyof typeof tabs, id = '') {
  section.value = tab
  focus.value = id
  pending.value = undefined
  problem.value = notice.value = ''
}
watch(() => props.subscriptionId, id => { if (id) select('subscriptions') })
async function refresh() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  try {
    const snapshot = await readAutomation(controller.signal)
    if (!controller.signal.aborted) data.value = snapshot
  } catch (e) {
    if (!controller.signal.aborted) problem.value = errorMessage(e)
  }
}
onMounted(() => {
  void refresh()
  timer = setInterval(() => { if (!busy.value && !document.hidden) void refresh() }, 10_000)
})
onScopeDispose(() => { clearInterval(timer); request?.abort() })

async function act(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  problem.value = notice.value = ''
  try { await fn() } catch (e) { problem.value = errorMessage(e) }
  finally { busy.value = false }
}
function manage(plan: Schedule, action: 'pause' | 'revoke' | 'stop') {
  void act(async () => {
    await changeAutomation({ action, id: plan.id, version: plan.version })
    pending.value = undefined
    await refresh()
    emit('updated')
  })
}
function receipt(runId: string, action: 'read' | 'reconcile') {
  void act(async () => {
    await changeAutomation({ action, runId })
    await refresh()
    emit('updated')
  })
}
function origin(plan?: Schedule) {
  const source = plan && sourceFor(plan)
  if (!plan || plan.source.kind !== 'matter' || !source?.conversationId) {
    problem.value = '原频道当前不可访问。'
    return
  }
  emit('leave')
  void router.push({ name: 'workbench-bots', query: { conversation: source.conversationId, matter: plan.source.id } })
}
</script>

<template>
  <section class="automation mt-3 space-y-3 text-xs" aria-label="定时计划与自动化授权">
    <header class="flex flex-wrap items-center gap-1.5">
      <Button v-for="(label, key) in tabs" :key="key" size="sm" :variant="section === key ? 'secondary' : 'ghost'"
        :aria-pressed="section === key" @click="select(key)">{{ label }}</Button>
      <Button v-if="section !== 'subscriptions'" size="sm" class="ml-auto" variant="ghost" aria-label="刷新计划" :disabled="busy" @click="refresh"><RefreshCw /></Button>
    </header>
    <p v-if="problem" role="alert" class="text-destructive">{{ problem }}</p>
    <p v-if="notice" role="status" class="text-primary">{{ notice }}</p>
    <div v-if="pending" class="flex flex-wrap items-center gap-2 rounded-md border border-destructive/35 p-3">
      <span>确认{{ pending.action === 'stop' ? '永久停止计划' : '撤回授权' }}「{{ pending.plan.title }}」？在途执行也将收到停止请求。</span>
      <Button size="sm" variant="destructive" :disabled="busy" @click="manage(pending.plan, pending.action)">确认</Button>
      <Button size="sm" variant="ghost" @click="pending = undefined">取消</Button>
    </div>
    <slot v-if="section === 'subscriptions'" />
    <template v-else-if="section === 'schedules'">
      <p v-if="!data.schedules.length" class="py-5 text-muted-foreground">暂无历史定时计划。</p>
      <article v-for="plan in data.schedules" :key="plan.id" class="entry">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-[13px]">{{ plan.title }}</strong>
          <span class="bot-ui-pill">{{ states[plan.status] }}</span>
          <span class="text-muted-foreground">{{ modes[plan.mode] }} · {{ repeats[plan.timing.kind] }} · 规则第 {{ plan.ruleVersion ?? 1 }} 版</span>
        </div>
        <p class="text-muted-foreground">{{ plan.source.kind === 'matter' ? '频道事项' : '已退役的交付计划' }} · {{ plan.source.id }}</p>
        <p v-if="sourceFor(plan)?.delegationIds.length" class="text-muted-foreground">原委派 {{ sourceFor(plan)?.delegationIds.join('、') }}</p>
        <p v-if="plan.reason">{{ plan.reason }}</p>
        <p v-if="active(plan.id)" class="text-primary">执行尚未结束，待原任务回执核对。</p>
        <div class="flex flex-wrap items-center gap-1">
          <Button v-if="plan.source.kind === 'matter'" size="sm" variant="outline" @click="origin(plan)">前往原频道<ArrowUpRight /></Button>
          <Button v-if="plan.status === 'active'" size="sm" variant="outline" :disabled="busy" @click="manage(plan, 'pause')"><Pause />暂停</Button>
          <Button size="sm" variant="ghost" @click="select('history', plan.id)"><History />历史</Button>
          <Button v-if="plan.status !== 'stopped' && (plan.status !== 'completed' || active(plan.id))" size="sm" variant="ghost"
            class="text-destructive" @click="pending = { action: 'stop', plan }">停止</Button>
        </div>
      </article>
    </template>
    <template v-else-if="section === 'grants'">
      <p v-if="!grantRows.length" class="text-muted-foreground">暂无限时授权。</p>
      <article v-for="grant in grantRows" :key="grant.id" class="entry">
        <strong>{{ current(grant.scheduleId)?.title }} · 第 {{ grant.revision }} 版 · {{ states[grant.status] }}</strong>
        <p>{{ grant.summary }} · {{ format(grant.expiresAt) }} 到期</p>
        <p>累计 {{ grant.usedRounds }}/{{ grant.budget.maxRounds }} 轮 · {{ Math.ceil(grant.usedMs / 60_000) }}/{{ grant.budget.maxActiveDurationMs / 60_000 }} 分钟 · 连续阻塞 {{ grant.sameBlocks }}/{{ grant.budget.sameErrorThreshold }}</p>
        <p v-if="grant.reason">{{ grant.reason }}</p>
        <Button v-if="grant.status === 'active' && current(grant.scheduleId)" size="sm" variant="destructive"
          @click="pending = { action: 'revoke', plan: current(grant.scheduleId)! }">撤回授权并停止执行</Button>
      </article>
    </template>
    <template v-else>
      <Button v-if="focus" size="sm" variant="outline" @click="focus = ''">查看全部历史</Button>
      <p v-if="!matchingRuns.length" class="text-muted-foreground">暂无计划回执。</p>
      <article v-for="run in matchingRuns" :key="run.id" class="entry">
        <strong>{{ current(run.scheduleId)?.title }} · {{ states[run.status] }}</strong>
        <p class="text-muted-foreground">{{ format(run.dueAt) }} · 规则第 {{ run.scheduleVersion ?? 1 }} 版 · {{ run.grantRevision ? '授权第 ' + run.grantRevision + ' 版' : '提醒' }}
          <span v-if="run.firstMissedAt"> · 首次错过 {{ format(run.firstMissedAt) }}</span></p>
        <p class="whitespace-pre-wrap">{{ run.reason }}</p>
        <p v-if="run.linkedRunId" class="text-muted-foreground">沿用在途计划执行 {{ run.linkedRunId }}</p>
        <p v-if="run.refId" class="text-muted-foreground">原请求 {{ run.refId }}</p>
        <div class="flex flex-wrap gap-1">
          <Button v-if="current(run.scheduleId)?.source.kind === 'matter'" size="sm" variant="outline" @click="origin(current(run.scheduleId))">前往原频道<ArrowUpRight /></Button>
          <Button v-if="run.status === 'unknown'" size="sm" variant="outline" :disabled="busy" @click="receipt(run.id, 'reconcile')">重新核对</Button>
          <Button v-if="!run.read" size="sm" variant="ghost" :disabled="busy" @click="receipt(run.id, 'read')">标为已读</Button>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
.automation { overflow-wrap: anywhere; }
.entry { display: grid; gap: 6px; border-top: 1px solid var(--border); padding-block: 12px 2px; }
.entry > button { justify-self: start; }
</style>
