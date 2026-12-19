<script setup lang="ts">
import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { ArrowUpRight, Clock3, History, Pause, Play, Plus, RefreshCw, ShieldCheck } from '@lucide/vue'
import { useRouter } from 'vue-router'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage } from '@/services/workbench'
import {
  changeAutomation, previewSchedule, readAutomation, readAutomationScope,
  type AutomationMode, type AutomationScope, type AutomationSnapshot, type Schedule,
  type SchedulePlan, type ScheduleTiming,
} from '@/services/workbench-automation'

const props = defineProps<{ showHistory?: boolean; subscriptionId?: string }>()
const emit = defineEmits<{ leave: []; updated: [] }>()
const router = useRouter()
const tabs = { schedules: '定时计划', subscriptions: '只读订阅', grants: '自动化授权', history: '执行历史' }
const modes = { reminder: '提醒', read: '只读分析', verify: '受控验证', candidateWrite: '修改并验证候选' }
const repeats = { once: '单次', interval: '固定间隔', daily: '每天', weekly: '每周', cron: '五字段 Cron' }
const weekdays = ['日', '一', '二', '三', '四', '五', '六']
const states = {
  active: '已启用', paused: '已暂停', completed: '已完成', stopped: '已停止', expired: '到期',
  revoked: '已撤权', exhausted: '额度用完', invalidated: '已失效', claimed: '已受理', running: '执行中',
  blocked: '已阻塞', unknown: '待核对', skipped: '已跳过',
}
const options = (choices: Record<string, string>) => Object.entries(choices).map(([value, label]) => ({ value, label }))
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
function localDate(after: number) {
  const at = new Date(Date.now() + after)
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
function format(at: string, timeZone = zone) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(at))
}
const section = ref<keyof typeof tabs>(props.subscriptionId ? 'subscriptions' : props.showHistory ? 'history' : 'schedules')
const creating = ref(false)
const editing = shallowRef<Schedule>()
const focus = ref('')
const data = shallowRef<AutomationSnapshot>({ schedules: [], grants: [], runs: [], sources: [] })
const busy = ref(false)
const problem = ref('')
const notice = ref('')
const pending = shallowRef<{ action: 'stop' | 'revoke'; plan: Schedule }>()
const signing = shallowRef<{ plan: Schedule; scope: AutomationScope }>()
const limits = reactive({ rounds: 3, duration: 15, threshold: 2, timeout: 10, expires: '' })
const form = reactive({
  source: '', title: '', mode: 'reminder' as AutomationMode, instruction: '', checks: [] as string[],
  repeat: 'daily' as ScheduleTiming['kind'], at: localDate(30 * 60_000), minutes: 60, time: '09:00',
  zone, expression: '0 9 * * 1-5', weekdays: [1],
})
const sources = computed(() => data.value.sources.filter(row => !row.closed).map(row => ({
  value: row.kind + '/' + row.id, label: row.title, description: row.id,
  group: row.kind === 'matter' ? '频道事项' : '正式交付',
})))
const chosen = computed(() => data.value.sources.find(row => row.kind + '/' + row.id === form.source))
const controlled = computed(() => form.mode === 'verify' || form.mode === 'candidateWrite')
const timing = computed<ScheduleTiming>(() => {
  const kind = form.repeat
  const zone = form.zone.trim()
  if (kind === 'cron') return { kind, zone, expression: form.expression }
  if (kind === 'once') return { kind, zone, at: form.at }
  if (kind === 'interval') return { kind, zone, at: form.at, minutes: Number(form.minutes) }
  if (kind === 'weekly') return { kind, zone, time: form.time, weekdays: form.weekdays }
  return { kind, zone, time: form.time }
})
const preview = shallowRef<string[]>([])
const current = (id: string) => data.value.schedules.find(p => p.id === id)
const grantFor = (plan: Schedule) => data.value.grants.find(g => g.id === plan.grantId)
const active = (id: string) => data.value.runs.some(run => run.scheduleId === id && !run.endedAt)
const sourceFor = (plan: Schedule) => data.value.sources.find(row => row.kind === plan.source.kind && row.id === plan.source.id)
const matchingRuns = computed(() => data.value.runs.filter(run => !focus.value || run.scheduleId === focus.value))
const grantRows = computed(() => data.value.grants.filter(g => !focus.value || g.scheduleId === focus.value))
const max = computed(() => signing.value?.plan.source.kind === 'matter' ? { rounds: 12, time: 30, same: 2 } : { rounds: 24, time: 240, same: 10 })

let timer: ReturnType<typeof setInterval> | undefined
let request: AbortController | undefined
let requestId = ''
watch(form, () => { requestId = '' })
watch(timing, () => { preview.value = [] }, { deep: true })
watch([() => form.source, () => form.mode], () => { form.checks = [] })
function select(tab: keyof typeof tabs, id = '') {
  section.value = tab
  focus.value = id
  signing.value = pending.value = undefined
  creating.value = false
  editing.value = undefined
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
function check() {
  const input = JSON.stringify(timing.value)
  void act(async () => {
    const { dates } = await previewSchedule(timing.value)
    if (input === JSON.stringify(timing.value)) preview.value = dates
  })
}
function editTiming(plan: Schedule) {
  select('schedules')
  editing.value = plan
  const { kind, ...rule } = plan.timing
  Object.assign(form, rule, {repeat:kind})
  if ('at' in rule) form.at = rule.at.slice(0,16)
  preview.value = []
  creating.value = true
}
function create() {
  const existing = editing.value
  if (existing && preview.value.length) {
    return act(async () => {
      await changeAutomation({action:'reschedule', id:existing.id, version:existing.version, timing:timing.value})
      select('schedules')
      notice.value = '执行时间已更新。请核对下次执行时间并启用。'
      await refresh()
    })
  }
  if (existing) return
  const row = chosen.value
  if (!row || !preview.value.length) return
  const plan: SchedulePlan = {
    source: { kind: row.kind, id: row.id }, mode: form.mode,
    title: form.title.trim() || row.title.slice(0, 120), timing: timing.value,
    requiredVerifierIds: controlled.value ? form.checks : [], instruction: form.mode === 'read' ? form.instruction : '',
  }
  void act(async () => {
    requestId ||= crypto.randomUUID()
    await changeAutomation({ action: 'create', requestId, plan })
    requestId = ''
    select('schedules')
    notice.value = plan.mode === 'reminder' ? '提醒已启用。' : '计划已保存。核对授权后可单独启用。'
    await refresh()
  })
}
function authorize(plan: Schedule) {
  void act(async () => {
    const scope = await readAutomationScope(plan.id)
    select('grants', plan.id)
    const until = Math.max(Date.now(), Date.parse(plan.nextAt ?? '') || 0) + 3_600_000
    limits.expires = localDate(until - Date.now())
    signing.value = { plan, scope }
  })
}
function sign() {
  const draft = signing.value
  if (!draft) return
  void act(async () => {
    await changeAutomation({
      action: 'grant', id: draft.plan.id, version: draft.plan.version,
      bindingDigest: draft.scope.bindingDigest, expiresAt: new Date(limits.expires).toISOString(),
      budget: { maxRounds: Number(limits.rounds), maxActiveDurationMs: Number(limits.duration) * 60_000,
        sameErrorThreshold: Number(limits.threshold), verifierTimeoutMs: Number(limits.timeout) * 60_000 },
    })
    select('schedules')
    notice.value = '已授权。启用计划后生效。'
    await refresh()
  })
}
function manage(plan: Schedule, action: 'pause' | 'resume' | 'revoke' | 'stop' | 'run') {
  void act(async () => {
    await changeAutomation({ action, id: plan.id, version: plan.version })
    pending.value = undefined
    await refresh()
    emit('updated')
    if (action === 'run') select('history', plan.id)
  })
}
function receipt(runId: string, action: 'read' | 'reconcile') {
  void act(async () => {
    await changeAutomation({ action, runId })
    await refresh()
    emit('updated')
  })
}
function origin(plan?: Schedule, mandate = false) {
  const source = plan && sourceFor(plan)
  if (!plan || !source || (plan.source.kind === 'matter' && !source.conversationId)) {
    problem.value = '原任务不存在或当前不可访问，执行历史已保留。'
    return
  }
  emit('leave')
  if (plan.source.kind === 'matter') {
    void router.push({ name: 'workbench-bots', query: { conversation: source.conversationId, matter: plan.source.id } })
  } else {
    void router.push({ name: 'bot-deliveries', params: { deliveryId: plan.source.id },
      query: { from: 'bot-overview', record: mandate ? 'mandate' : undefined } })
  }
}
</script>

<template>
  <section class="automation mt-3 space-y-3 text-xs" aria-label="定时计划与自动化授权">
    <header class="flex flex-wrap items-center gap-1.5">
      <Button v-for="(label, key) in tabs" :key="key" size="sm" :variant="section === key ? 'secondary' : 'ghost'"
        :aria-pressed="section === key" @click="select(key)">{{ label }}</Button>
      <Button v-if="section !== 'subscriptions'" size="sm" class="ml-auto" variant="ghost" aria-label="刷新计划" :disabled="busy" @click="refresh"><RefreshCw /></Button>
      <Button v-if="!creating && section === 'schedules'" size="sm" @click="creating = true"><Plus />新建计划</Button>
    </header>
    <p v-if="problem" role="alert" class="text-destructive">{{ problem }}</p>
    <p v-if="notice" role="status" class="text-primary">{{ notice }}</p>
    <div v-if="pending" class="flex flex-wrap items-center gap-2 rounded-md border border-destructive/35 p-3">
      <span>确认{{ pending.action === 'stop' ? '永久停止计划' : '撤回授权' }}「{{ pending.plan.title }}」？在途执行也将收到停止请求。</span>
      <Button size="sm" variant="destructive" :disabled="busy" @click="manage(pending.plan, pending.action)">确认</Button>
      <Button size="sm" variant="ghost" @click="pending = undefined">取消</Button>
    </div>
    <form v-if="creating" class="bot-ui-surface grid grid-cols-2 gap-3 p-3" @submit.prevent="create">
      <h4 class="col-span-2 text-sm font-medium">{{ editing ? '调整执行时间 · ' + editing.title : '新建定时计划' }}</h4>
      <p v-if="editing" class="col-span-2 text-muted-foreground">保存后暂停计划，保留原任务、授权期限和累计用量。核对后可重新启用。</p>
      <template v-else>
      <p v-if="!sources.length" class="col-span-2">先在频道创建事项，或在正式交付中选择任务。</p>
      <label class="col-span-2">原任务
        <SingleSelect v-model="form.source" aria-label="原任务" size="sm" :options="sources" searchable placeholder="搜索事项、交付或任务 ID" />
      </label>
      <label>计划名称<Input v-model="form.title" maxlength="120" :placeholder="chosen?.title || '默认沿用任务标题'" size="sm" /></label>
      <label>执行动作<SingleSelect v-model="form.mode" size="sm" :options="options(modes)" aria-label="执行动作" /></label>
      <label v-if="form.mode === 'read'" class="col-span-2">只读分析关注点
        <Input v-model="form.instruction" maxlength="2000" size="sm" placeholder="只发送原任务摘要，不携带历史或工作目录，不调用工具" />
      </label>
      <fieldset v-if="controlled" class="col-span-2 flex flex-wrap gap-2">
        <legend class="mb-2">必跑验证项</legend>
        <span v-if="!chosen?.verifiers.length" class="text-muted-foreground">请先在原工程登记并启用验证项。</span>
        <label v-for="v in chosen?.verifiers" :key="v.project + '/' + v.id" class="choice">
          <input v-model="form.checks" type="checkbox" :value="v.id" />{{ v.name }} · {{ v.project.slice(0,8) }}
        </label>
      </fieldset>
      </template>
      <label>执行频率<SingleSelect v-model="form.repeat" size="sm" :options="options(repeats)" aria-label="执行频率" /></label>
      <label>时区<Input v-model="form.zone" size="sm" required placeholder="Asia/Shanghai" /></label>
      <label v-if="form.repeat === 'once' || form.repeat === 'interval'">首次执行<Input v-model="form.at" type="datetime-local" size="sm" required /></label>
      <label v-if="form.repeat === 'interval'">间隔分钟<Input v-model="form.minutes" min="5" max="525600" type="number" size="sm" required /></label>
      <label v-if="form.repeat === 'daily' || form.repeat === 'weekly'">执行时间<Input v-model="form.time" type="time" size="sm" required /></label>
      <label v-if="form.repeat === 'cron'" class="col-span-2">五字段 Cron<Input v-model="form.expression" size="sm" required placeholder="0 9 * * 1-5" /></label>
      <div v-if="form.repeat === 'weekly'" class="col-span-2 flex flex-wrap gap-3">
        <label v-for="(day, i) in weekdays" :key="day" class="choice"><input v-model="form.weekdays" type="checkbox" :value="i" />周{{ day }}</label>
      </div>
      <div class="col-span-2 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" :disabled="busy" @click="check"><Clock3 />预览执行时间</Button>
        <span v-if="preview.length" class="text-muted-foreground">{{ preview.map(date => format(date, form.zone.trim())).join(' · ') }}</span>
      </div>
      <p class="col-span-2 text-muted-foreground">本机服务需保持运行。错过的提醒会合并，只读分析只补最新一次，验证和修改将暂停。</p>
      <footer class="col-span-2 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" @click="select('schedules')">取消</Button>
        <Button type="submit" size="sm" :disabled="busy || !preview.length || (!editing && (!chosen || (controlled && !form.checks.length)))">
          {{ editing ? '保存并暂停' : form.mode === 'reminder' ? '创建并启用提醒' : '保存计划' }}
        </Button>
      </footer>
    </form>
    <slot v-if="section === 'subscriptions'" />
    <template v-else-if="section === 'schedules'">
      <p v-if="!data.schedules.length && !creating" class="py-5 text-muted-foreground">暂无定时计划。可为已有事项或交付安排提醒、分析或限时执行。</p>
      <article v-for="plan in data.schedules" :key="plan.id" class="entry">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-[13px]">{{ plan.title }}</strong>
          <span class="bot-ui-pill">{{ states[plan.status] }}</span>
          <span class="text-muted-foreground">{{ modes[plan.mode] }} · {{ repeats[plan.timing.kind] }} · 规则第 {{ plan.ruleVersion ?? 1 }} 版</span>
        </div>
        <p v-if="plan.nextAt && plan.status !== 'stopped'">下一次 {{ format(plan.nextAt, plan.timing.zone) }} · {{ plan.timing.zone }}</p>
        <p class="text-muted-foreground">{{ plan.source.kind === 'matter' ? '频道事项' : '正式交付' }} · {{ plan.source.id }}</p>
        <p v-if="sourceFor(plan)?.delegationIds.length" class="text-muted-foreground">原委派 {{ sourceFor(plan)?.delegationIds.join('、') }}</p>
        <p v-if="plan.reason">{{ plan.reason }}</p>
        <p v-if="active(plan.id)" class="text-primary">执行尚未结束，待原任务回执核对。</p>
        <div class="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="outline" @click="origin(plan)">原任务与确认<ArrowUpRight /></Button>
          <Button v-if="plan.mode !== 'reminder' && !['completed', 'stopped'].includes(plan.status) && grantFor(plan)?.status !== 'active'"
            size="sm" :disabled="busy || active(plan.id)" @click="authorize(plan)"><ShieldCheck />核对授权</Button>
          <Button v-if="plan.status === 'paused' && (plan.mode === 'reminder' || grantFor(plan)?.status === 'active')"
            size="sm" :disabled="busy" @click="manage(plan, 'resume')"><Play />启用</Button>
          <Button v-if="!creating && ['paused','active'].includes(plan.status)" size="sm" variant="outline" :disabled="busy || active(plan.id)"
            @click="editTiming(plan)">调整时间</Button>
          <Button v-if="plan.status === 'active'" size="sm" variant="outline" :disabled="busy" @click="manage(plan, 'pause')"><Pause />暂停</Button>
          <Button v-if="plan.status === 'active' && plan.timing.kind !== 'once'" size="sm" variant="ghost" :disabled="busy || active(plan.id)"
            @click="manage(plan, 'run')">执行一次</Button>
          <Button size="sm" variant="ghost" @click="select('history', plan.id)"><History />历史</Button>
          <Button v-if="plan.status !== 'stopped' && (plan.status !== 'completed' || active(plan.id))" size="sm" variant="ghost"
            class="text-destructive" @click="pending = { action: 'stop', plan }">停止</Button>
        </div>
      </article>
    </template>
    <template v-else-if="section === 'grants'">
      <form v-if="signing" class="bot-ui-surface grid grid-cols-2 gap-3 p-3" @submit.prevent="sign">
        <strong class="col-span-2">授权范围 · {{ signing.plan.title }}</strong>
        <p class="col-span-2">{{ signing.scope.target }} · {{ modes[signing.plan.mode] }}</p>
        <p class="col-span-2 whitespace-pre-wrap text-muted-foreground">{{ signing.scope.summary }}</p>
        <p v-if="signing.plan.instruction" class="col-span-2">关注点 {{ signing.plan.instruction }}</p>
        <p v-if="signing.scope.paths.length" class="col-span-2">{{ signing.plan.source.kind === 'matter' ? '原事项授权' : '原交付范围' }} {{ signing.scope.paths.join('、') }}</p>
        <p v-if="signing.plan.requiredVerifierIds.length" class="col-span-2">必跑验证项 {{ signing.plan.requiredVerifierIds.join('、') }}</p>
        <label class="col-span-2">授权到期时间 · {{ zone }}<Input v-model="limits.expires" type="datetime-local" required size="sm" /></label>
        <label>累计轮次<Input v-model="limits.rounds" type="number" min="1" :max="max.rounds" required size="sm" /></label>
        <label>累计执行分钟<Input v-model="limits.duration" type="number" min="1" :max="max.time" required size="sm" /></label>
        <label>连续同类阻塞上限<Input v-model="limits.threshold" type="number" min="1" :max="max.same" required size="sm" /></label>
        <label v-if="signing.plan.requiredVerifierIds.length">单次验证超时分钟<Input v-model="limits.timeout" type="number" min="1" max="30" required size="sm" /></label>
        <p class="col-span-2 text-muted-foreground">每次执行共用累计额度，认领到结束期间计时。到期或撤权会请求停止，验收和写回仍在原任务确认。</p>
        <footer class="col-span-2 flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" @click="select('schedules')">取消</Button>
          <Button type="submit" size="sm" :disabled="busy">确认限时授权</Button>
        </footer>
      </form>
      <p v-else-if="!grantRows.length" class="text-muted-foreground">暂无限时授权。请从定时计划核对执行人和范围。</p>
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
      <p v-if="!matchingRuns.length" class="text-muted-foreground">暂无执行记录。</p>
      <article v-for="run in matchingRuns" :key="run.id" class="entry">
        <strong>{{ current(run.scheduleId)?.title }} · {{ states[run.status] }}</strong>
        <p class="text-muted-foreground">{{ format(run.dueAt) }} · 规则第 {{ run.scheduleVersion ?? 1 }} 版 · {{ run.grantRevision ? '授权第 ' + run.grantRevision + ' 版' : '提醒' }}
          <span v-if="run.firstMissedAt"> · 首次错过 {{ format(run.firstMissedAt) }}</span></p>
        <p class="whitespace-pre-wrap">{{ run.reason }}</p>
        <p v-if="run.linkedRunId" class="text-muted-foreground">沿用在途计划执行 {{ run.linkedRunId }}</p>
        <p v-if="run.refId" class="text-muted-foreground">原执行记录 {{ run.refId }}</p>
        <div class="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" @click="origin(current(run.scheduleId), !!run.refId)">原任务与确认<ArrowUpRight /></Button>
          <Button v-if="run.status === 'unknown'" size="sm" variant="outline" :disabled="busy" @click="receipt(run.id, 'reconcile')">重新核对</Button>
          <Button v-if="!run.read" size="sm" variant="ghost" :disabled="busy" @click="receipt(run.id, 'read')">标为已读</Button>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
.automation { overflow-wrap: anywhere; }
.automation label { display: grid; align-content: start; gap: 5px; min-width: 0; }
.automation .choice { display: inline-flex; align-items: center; }
.entry { display: grid; gap: 6px; border-top: 1px solid var(--border); padding-block: 12px 2px; }
.entry > button { justify-self: start; }
</style>
