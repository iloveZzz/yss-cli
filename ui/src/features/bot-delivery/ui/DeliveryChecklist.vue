<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronRight, CircleAlert, CircleCheck, Clock3, FileText, LoaderCircle } from '@lucide/vue'
import { useVisibleSelection } from '@/hooks/useVisibleSelection'
import { Button } from '@/components/ui/button'
import { getVerifierCredential } from '@/services/workbench-autonomy'
import { errorMessage } from '@/services/workbench'
import { deliveryPurposes, type DeliveryView } from '@/services/workbench-delivery'
import { acceptanceRow, suggestedRepair, type RepairItem } from './delivery-acceptance'

const props = defineProps<{
  task: DeliveryView
  busy: boolean
  active: boolean
  available: boolean
  canRevise: boolean
  previewing: boolean
  canPass: boolean
}>()
const emit = defineEmits<{
  start: [items?: string[]]
  repair: [items: RepairItem[]]
  stop: [requestId: string]
  round: [id: string]
  recover: [requestId: string]
  record: [item?: string]
  evidence: [id: string]
  observe: [item: string, environment: string, observation: string, passed: boolean]
  review: []
  revise: []
  verifyExisting: []
}>()
const scope = computed(() => props.task.scope!)
const purpose = computed(() => scope.value.draft.purpose)
const analyze = computed(() => purpose.value === 'analyze')
const rounds = computed(() => props.task.rounds.filter(r => r.revision === scope.value.revision && !r.withdrawn))
const last = computed(() => rounds.value.findLast(r => r.job))
const pending = computed(() => rounds.value.findLast(r => !r.job && r.readable))
const running = computed(() => rounds.value.findLast(r => r.job && ['preparing', 'running', 'stopping'].includes(r.job.status)))
const onVersion = computed(() => rounds.value.filter(r => r.job && r.frozenId === props.task.frozen?.version.id))
const lastCheck = computed(() => onVersion.value.findLast(r => r.inspect))
type Filter = 'all' | 'pending' | 'issue' | 'experience' | 'test'
const filter = shallowRef<Filter>('all')
const expanded = shallowRef('')
const report = useTemplateRef('report')
const interactive = computed(() => props.available && !props.active && !props.previewing)
const selected = ref<string[]>([])
const observations = reactive(new Map<string, { environment: string; text: string; outcome: string }>())
const recording = shallowRef('')
const observation = computed(() => observations.get(recording.value))
const logs = ref<Record<string, string>>({})
const logErrors = ref<Record<string, string>>({})
async function openLog(event: Event, id: string) {
  if (!(event.target as HTMLDetailsElement).open || logs.value[id]) return
  delete logErrors.value[id]
  try {
    const result = await getVerifierCredential(id)
    logs.value[id] = result.logText || '命令没有输出。'
  } catch (error) {
    logErrors.value[id] = errorMessage(error)
  }
}
const rows = computed(() => scope.value.items.map(item => {
  const ac = acceptanceRow(item)
  const evidence = (props.task.evidence ?? []).filter(row => row.current && row.input.itemId === item.id)
  const failed = evidence.findLast(row => row.effectiveOutcome === 'failed')
  const proof = evidence.findLast(row => row.effectiveOutcome === 'passed')
  const missing = props.task.acceptanceBasis?.missing.find(row => row.id === ac.id)
  const checked = onVersion.value.findLast(r => r.inspect?.includes(item.id))
  const finding = checked?.findings?.find(row => row.item === ac.id)
  const passed = !!proof && !!props.task.acceptanceBasis && !missing && !failed
  const issue = !!failed || (!passed && finding?.result === 'issue')
  const needsExperience = !passed && ac.experience && !evidence.some(row =>
    row.basisKind === 'manualObservation' && row.effectiveOutcome === 'passed')
  // For mixed requirements, count only the next missing step. Keep both forms accessible.
  const experience = !passed && !issue && (missing?.reason === '待体验' ||
    (needsExperience && !/客观实测/.test(ac.text) && finding?.result !== 'blocked'))
  const group = passed ? 'proven' : issue ? 'issue' : experience ? 'experience' : 'test'
  const label = failed ? '实测失败' : passed ? '凭证齐全' : issue ? '待复现' : experience ? '待体验' :
    finding?.result === 'blocked' ? '受阻' : missing?.reason === '待客观实测' ? '待实测' :
      missing && missing.reason !== '尚未执行' ? missing.reason : checked ? '待实测' : '未执行'
  return { ...ac, evidence, finding, passed, failed, needsExperience, experience, issue, label, group }
}))
const proven = computed(() => rows.value.filter(r => r.passed).length)
const failures = computed(() => rows.value.filter(r => r.failed).length)
const filters = computed(() => {
  const groups: { id: Filter; label: string; count: number }[] = [
    { id: 'all', label: '全部', count: rows.value.length },
    { id: 'pending', label: '未完成', count: rows.value.length - proven.value },
    { id: 'issue', label: '有问题', count: rows.value.filter(r => r.issue).length },
    { id: 'experience', label: '待体验', count: rows.value.filter(r => r.experience).length },
    { id: 'test', label: '待实测', count: rows.value.filter(r => r.group === 'test').length },
  ]
  return groups.filter(group => group.id === 'all' || group.id === filter.value || group.count)
})
const visible = computed(() => rows.value.filter(r => filter.value === 'all' ||
  (filter.value === 'pending' ? !r.passed : r.group === filter.value)))
const { all, partial, toggle, disabled } = useVisibleSelection(selected, () => visible.value.map(row => row.id))
const hasResults = computed(() => !!props.task.frozen && (!!onVersion.value.length || rows.value.some(r => r.evidence.length)))
const chosen = computed(() => rows.value.filter(row => selected.value.includes(row.id)))
const hidden = computed(() => chosen.value.filter(row => !visible.value.includes(row)).length)
const targets = computed(() => chosen.value.length ? chosen.value : visible.value)
const fixable = computed(() => targets.value.filter(row => row.issue))
const needsReview = computed(() => props.task.acceptanceBasis?.reviewRequired && !props.task.acceptanceBasis.reviewClear)
const canRepair = computed(() => interactive.value && (purpose.value !== 'verify' || props.canRevise))
const allowRepair = computed(() => canRepair.value && fixable.value.length > 0)
const retryLabel = computed(() => {
  if (!hasResults.value) return '开始验收'
  if (chosen.value.length) return '复验所选'
  return filter.value === 'all' ? '全部复验' : '复验筛选结果'
})
const stage = computed(() => {
  if (props.task.status === 'canceling') return '正在取消任务'
  if (props.task.status === 'stopPending') return '正在停止执行'
  if (props.active) return running.value?.job?.startedAt ? '正在执行' : '已提交，等待 Bot 接收'
  if (props.task.status === 'passed') return '人工验收已通过'
  if (props.task.status === 'returned') return '已退回'
  if (props.task.status === 'canceled') return '已取消'
  if (props.previewing) return '等待确认派发'
  if (last.value?.job?.status === 'recoveryRequired') return '执行结果待核对'
  if (last.value?.job?.status === 'failed') return '执行中断'
  if (analyze.value) return last.value?.job?.status === 'completed' ? '分析已结束' : '准备分析'
  if (!hasResults.value) return pending.value ? '预览尚未发送' : props.task.frozen ? '等待验收' : '准备执行'
  if (failures.value) return '验收报告 · ' + failures.value + ' 项实测失败'
  if (props.canPass) return '凭证已齐，等待人工验收'
  if (proven.value === rows.value.length && needsReview.value) return '等待独立核对'
  return '验收报告'
})
const firstAction = computed(() => analyze.value ? '开始分析' : purpose.value === 'fix' ? '预览修复'
  : purpose.value === 'verify' ? '开始验收' : '预览实现')
watch(() => props.task.frozen?.version.id, () => {
  selected.value = []
  logs.value = {}
  logErrors.value = {}
  observations.clear()
  recording.value = ''
  expanded.value = ''
  filter.value = 'all'
})
watch(filter, () => {
  if (report.value) report.value.scrollTop = 0
})
watch(() => props.task.evidence?.length, () => {
  const draft = observation.value
  const entry = rows.value.find(row => row.id === recording.value)?.evidence.at(-1)
  if (draft && entry?.basisKind === 'manualObservation' && entry.input.observation === draft.text.trim()
      && entry.input.environment === draft.environment.trim() && entry.input.outcome === (draft.outcome === 'pass' ? 'passed' : 'failed')) {
    observations.delete(recording.value)
    recording.value = ''
  }
})
async function recordExperience(id: string) {
  if (recording.value === id) {
    recording.value = ''
    return
  }
  if (!observations.has(id)) observations.set(id, { environment: '', text: '', outcome: '' })
  recording.value = id
  expanded.value = ''
  await nextTick()
  const form = report.value?.querySelector<HTMLFormElement>('.observation')
  form?.scrollIntoView({ block: 'nearest' })
  form?.querySelector('input')?.focus({ preventScroll: true })
}
function toggleDetail(id: string) {
  expanded.value = expanded.value === id ? '' : id
}
function repairItems(items: typeof rows.value): RepairItem[] {
  return items.map(row => {
    const actual = row.failed?.input
    const detail = actual ? [actual.method, actual.environment, actual.observation].join(' · ') : '待复现的 Bot 疑点 · ' + row.finding?.observation
    return { id: row.id, detail }
  })
}
function repair(items: typeof rows.value) {
  if (canRepair.value && items.length) emit('repair', repairItems(items))
}
const checkLabels: Record<string, string> = { passed: '命令成功', failed: '命令失败', timeout: '验证超时', runner_error: '命令未完成', side_effect_blocked: '存在越界改动' }
</script>

<template>
  <section class="delivery-section checklist" aria-label="任务进度与验收报告">
    <div class="delivery-heading report-heading">
      <div>
        <h3 id="delivery-progress-heading" tabindex="-1" role="status"><LoaderCircle v-if="active" class="running-icon" aria-hidden="true" />{{ stage }}</h3>
        <small>{{ purpose ? deliveryPurposes[purpose] : '工程任务' }} · {{ scope.implement.checkout.name }}
          · <code>{{ (task.frozen?.baseline ?? scope.implement.checkout.head ?? scope.implement.base).slice(0, 12) }}</code>
          · {{ rows.length }} 项{{ task.frozen?.baselineOnly ? ' · 只读' : '' }}</small>
      </div>
      <div class="inline-actions">
        <template v-if="active">
          <Button v-if="running?.job && !running.stopRequested && task.status !== 'canceling'" variant="outline" size="sm" :disabled="busy"
            @click="emit('stop', running.requestId)">停止执行</Button>
        </template>
        <template v-else-if="interactive">
          <Button v-if="pending && !hasResults" size="sm" :disabled="busy" @click="emit('recover', pending.requestId)">继续预览</Button>
          <Button v-else-if="!purpose && !task.frozen && canRevise" size="sm" :disabled="busy" @click="emit('verifyExisting')">验收已提交版本</Button>
          <Button v-else-if="!task.frozen || analyze" size="sm" :disabled="busy" @click="emit('start')">{{ firstAction }}</Button>
          <Button v-else-if="canPass" size="sm" :disabled="busy" @click="emit('record')">{{ task.teamBinding?.mode === 'teamBound' ? '提交团队报告' : '人工验收' }}</Button>
          <Button v-else-if="allowRepair" size="sm" :disabled="busy" @click="repair(fixable)">
            {{ scope.draft.repairAfterCheck ? '确认修复范围' : '修复问题' }} · {{ fixable.length }} 项
          </Button>
          <Button v-else-if="needsReview && !task.currentReport && hasResults" size="sm" :disabled="busy" @click="emit('review')">预览独立核对</Button>
          <Button v-else-if="needsReview && task.currentReport" size="sm" :disabled="busy" @click="emit('record')">核对审查意见</Button>
          <Button v-if="task.frozen && !analyze" size="sm" :variant="(!hasResults || (chosen.length && !allowRepair && !canPass && !needsReview)) ? 'default' : 'outline'" :disabled="busy || !targets.length || !!task.candidate?.missing"
            @click="emit('start', targets.map(row => row.id))">
            {{ retryLabel }} · {{ targets.length }} 项
          </Button>
        </template>
        <Button v-else-if="task.status === 'returned' && canRevise" size="sm" :disabled="busy" @click="emit('revise')">核对新修订</Button>
        <Button v-if="last?.readable && !previewing" variant="ghost" size="sm" @click="emit('round', last.id)">
          <FileText aria-hidden="true" />
          <template v-if="analyze || active">{{ analyze ? '查看分析报告' : '查看进度' }}</template>
          <span v-else><span class="report-prefix">查看 Bot </span>回报</span>
        </Button>
      </div>
    </div>
    <p v-if="last?.job?.error && !active" class="notice error">{{ last.job.error.message }}</p>
    <template v-if="!analyze && task.frozen && !previewing && (!active || proven || failures)">
      <div class="completion">
        <span>凭证齐全 <b>{{ proven }} / {{ rows.length }}</b></span>
        <progress :max="rows.length || 1" :value="proven" aria-label="凭证齐全的验收项" />
      </div>
      <div v-if="lastCheck?.checks?.length" class="check-output">
        <details v-for="check in lastCheck.checks" :key="check.credentialId" class="delivery-fold" @toggle="openLog($event, check.credentialId)">
          <summary>{{ check.name }} · {{ checkLabels[check.status] || check.status }} · 逐项实测 {{ check.covered }} 项</summary>
          <p v-if="logErrors[check.credentialId]" role="alert">{{ logErrors[check.credentialId] }}。请收起后重新展开。</p>
          <pre v-else>{{ logs[check.credentialId] ?? '正在读取原始输出…' }}</pre>
        </details>
      </div>
      <p v-else-if="hasResults && !active && proven < rows.length" class="muted">Bot 核对仅提供线索。未取得实测凭证的项目，请补充验证记录。</p>
      <details v-if="scope.draft.repairAfterCheck && allowRepair" class="delivery-fold" open>
        <summary>修复建议 · 确认后才可编辑</summary>
        <pre>{{ suggestedRepair(repairItems(fixable)) }}</pre>
      </details>
      <div class="report-filters" role="group" aria-label="筛选验收结果">
        <button v-for="option in filters" :key="option.id" type="button"
          :aria-pressed="filter === option.id" @click="filter = option.id">
          {{ option.label }} <span>{{ option.count }}</span>
        </button>
      </div>
      <div v-if="interactive" class="selection-bar">
        <label><input type="checkbox" :checked="all" :indeterminate="partial" :disabled="disabled || busy" @change="toggle" />
          {{ filter === 'all' ? '全选' : '全选筛选结果' }}</label>
        <span v-if="chosen.length" role="status">已选 {{ chosen.length }} 项{{ hidden ? '，含筛选外 ' + hidden + ' 项' : '' }}</span>
        <Button v-if="chosen.length" variant="ghost" size="sm" :disabled="busy" @click="selected = []">清空选择</Button>
        <small v-else>勾选后可单独复验</small>
      </div>
      <div ref="report" class="report workbench-scroll" :class="{ interactive }">
        <article v-for="row in visible" :key="row.id" class="result" :class="{ chosen: interactive && selected.includes(row.id) }">
          <label v-if="interactive" class="result-check">
            <input v-model="selected" type="checkbox" :value="row.id" :disabled="busy" :aria-label="'选择复验 ' + row.id" />
          </label>
          <button type="button" class="result-title" :aria-expanded="expanded === row.id" @click="toggleDetail(row.id)">
            <ChevronRight class="delivery-chevron" />
            <b>{{ row.id }}</b>
            <span>{{ row.title }}
              <small v-if="row.issue && (row.failed?.input.observation || row.finding?.observation)" class="issue-reason">
                {{ row.failed?.input.observation || row.finding?.observation }}
              </small>
            </span>
          </button>
          <strong :class="['result-status', row.group]">
            <CircleCheck v-if="row.passed" /><CircleAlert v-else-if="row.issue" /><Clock3 v-else />{{ row.label }}
          </strong>
          <div class="result-action">
            <Button v-if="row.issue && canRepair" size="sm" variant="ghost" :disabled="busy" @click="repair([row])">修复此项</Button>
            <Button v-else-if="interactive && !row.passed && !row.failed" size="sm" variant="ghost" :disabled="busy"
              :aria-expanded="row.experience ? recording === row.id : undefined"
              @click="row.experience ? recordExperience(row.id) : emit('record', row.id)">
              {{ row.experience ? recording === row.id ? '收起' : '记录体验' : '补充凭证' }}
            </Button>
            <Button v-else size="sm" variant="ghost" :aria-expanded="expanded === row.id" @click="toggleDetail(row.id)">
              {{ expanded === row.id ? '收起' : row.passed ? '查看凭证' : '查看详情' }}
            </Button>
          </div>
          <div v-if="expanded === row.id" class="result-detail">
            <p v-if="row.finding">Bot 核对 · {{ row.finding.observation }}</p>
            <div v-for="ev in row.evidence" :key="ev.id" class="evidence-entry">
              <p>{{ ev.input.method }} · {{ ev.input.environment }} · {{ ev.input.observation }}</p>
              <Button v-if="ev.basisAvailable && ev.basisKind" size="sm" variant="outline" :disabled="busy"
                @click="emit('evidence', ev.id)">查看原始依据</Button>
            </div>
            <p v-if="row.failed" class="muted">同一版本的失败记录会保留，修复后请在新版本复验。</p>
            <p v-else-if="row.needsExperience" class="muted">本项含体验要求，请在实际环境操作并记录结果。</p>
            <Button v-if="interactive && row.needsExperience && !row.experience && !row.failed" size="sm" variant="outline"
              :disabled="busy" @click="recordExperience(row.id)">记录体验</Button>
            <details class="delivery-fold"><summary>原验收要求</summary><p>{{ row.text }}</p></details>
          </div>
          <form v-if="interactive && recording === row.id && observation" class="delivery-form observation"
            @submit.prevent="emit('observe', row.id, observation.environment.trim(), observation.text.trim(), observation.outcome === 'pass')">
            <label>体验环境<input v-model="observation.environment" placeholder="例如 macOS · Chrome" required maxlength="2048" /></label>
            <label>实际操作与结果<textarea v-model="observation.text" rows="2" maxlength="8192" placeholder="描述操作步骤及看到的结果" required /></label>
            <div class="delivery-modes">
              <label><input v-model="observation.outcome" type="radio" name="outcome" value="pass" required />符合预期</label>
              <label><input v-model="observation.outcome" type="radio" name="outcome" value="fail" required />发现问题</label>
              <Button v-if="!row.experience" type="button" size="sm" variant="ghost" :disabled="busy" @click="recording = ''">收起</Button>
              <Button type="submit" size="sm" :disabled="busy || !observation.text.trim() || !observation.environment.trim() || !observation.outcome">保存体验记录</Button>
            </div>
          </form>
        </article>
        <div v-if="!visible.length" class="report-empty" role="status">
          当前筛选下没有验收项。
          <Button variant="outline" size="sm" @click="filter = 'all'">显示全部</Button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.checklist {
  container: checklist / inline-size;
  grid-template-columns: minmax(0, 1fr);
  background: var(--brand-color-bg-container);
  padding: 16px;
  gap: 10px;
  border-radius: 12px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.report-heading h3 { display: flex; align-items: center; gap: 6px; font-size: 16px; margin: 0 0 3px; }
.report-heading small { display: block; }
.running-icon { width: 16px; height: 16px; color: var(--yss-color-primary-control); }
@media (prefers-reduced-motion: no-preference) {
  .running-icon { animation: rotate 1.2s linear infinite; }
  @keyframes rotate { to { transform: rotate(360deg); } }
}
.completion { display: flex; gap: 12px; align-items: center; font-size: 12px; }
.completion b { font-weight: 600; margin-left: 4px; }
.completion progress { flex: 1; min-width: 0; appearance: none; border: 0; border-radius: 6px; overflow: hidden; height: 5px; background: var(--brand-color-fill-secondary); }
.completion progress::-webkit-progress-bar { background: var(--brand-color-fill-secondary); }
.completion progress::-webkit-progress-value { background: var(--ap-good); border-radius: 6px; }
.completion progress::-moz-progress-bar { background: var(--ap-good); border-radius: 6px; }
.checklist .delivery-fold > summary { font-weight: 450; font-size: 12px; color: var(--brand-color-text-secondary); border: none; padding-block: 3px; }
.report-filters, .selection-bar, .selection-bar label, .report-empty { display: flex; flex-wrap: wrap; align-items: center; }
.report-filters { gap: 4px; padding-top: 4px; border-top: 1px solid var(--yss-colors-border); }
.report-filters button { display: inline-flex; gap: 5px; align-items: center; padding: 5px 10px; border-radius: 6px; font-size: 13px; font-weight: 500; }
.report-filters button:hover, .result:hover { background: var(--brand-color-fill-secondary); }
.report-filters button[aria-pressed=true], .result.chosen { background: var(--yss-colors-primary-bg); }
.report-filters button[aria-pressed=true] { color: var(--yss-color-primary-control); font-weight: 600; }
.report-filters span { font-size: 12px; font-variant-numeric: tabular-nums; }
.selection-bar { gap: 4px 12px; margin-block: -6px; min-height: 32px; font-size: 12px; }
.selection-bar label { gap: 8px; padding-inline: 8px 0; min-height: 30px; }
.selection-bar button, .result-action button { color: var(--yss-color-primary-control); }
.report { min-width: 0; max-height: clamp(300px, 55dvh, 620px); overflow-y: auto; scrollbar-width: thin; }
.report-empty { gap: 8px; justify-content: center; padding-block: 16px; }
.result {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 98px 84px;
  grid-template-areas: "title status action";
  align-items: center;
  min-width: 0;
  border-top: 1px solid var(--yss-colors-border);
}
.interactive .result { grid-template-columns: 32px minmax(0, 1fr) 98px 84px; grid-template-areas: "check title status action"; }
.result-check { grid-area: check; display: flex; padding-left: 8px; align-items: center; align-self: stretch; }
.result-title {
  grid-area: title;
  display: grid;
  align-items: center;
  grid-template-columns: 16px minmax(74px, 11%) minmax(0, 1fr);
  text-align: left;
  min-width: 0;
  padding: 8px 12px 8px 2px;
  min-height: 39px;
  gap: 4px 8px;
  font-size: 13px;
  white-space: normal;
}
.result-title b { font-weight: 550; }
.result-title:hover b { color: var(--yss-color-primary-control); }
.result-title:focus-visible, .report-filters button:focus-visible { outline-offset: -2px; }
.result-title .issue-reason { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--ap-bad); margin-top: 3px; }
.result-status { grid-area: status; display: flex; gap: 6px; align-items: center; font-size: 12px; font-weight: 550; color: var(--brand-color-text-secondary); }
.result-status svg { width: 15px; height: 15px; flex: none; }
.result-status.issue { color: var(--ap-bad); }
.result-status.proven { color: var(--ap-good); }
.result-status.experience { color: var(--ap-wait); }
.result-action { grid-area: action; justify-self: end; }
.result-detail, .observation { grid-column: 1/-1; padding: 4px 12px 8px 32px; }
.evidence-entry { display: flex; align-items: center; gap: 4px 12px; flex-wrap: wrap; margin-bottom: 6px; }
.result-detail p { white-space: pre-wrap; margin-bottom: 6px; }
.result .observation { padding: 12px; border: none; background: var(--brand-color-fill-secondary); border-radius: 6px; margin-bottom: 8px; }
.observation .delivery-modes button:first-of-type { margin-left: auto; }
@container checklist (max-width: 620px) {
  .result { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "title title" "status action"; padding-block: 4px; }
  .interactive .result { grid-template-columns: 32px minmax(0, 1fr) auto; grid-template-areas: "check title title" ". status action"; }
  .result-title { grid-template-columns: 16px minmax(0, 1fr); padding: 6px 6px 0 0; }
  .result-title > span { grid-column: 1/-1; }
  .result-check { align-items: start; padding-top: 8px; }
  .report { max-height: none; }
  .result-action button { min-height: 36px; }
  .report-filters { gap: 2px; }
  .report-filters button { padding: 5px 7px; font-size: 12px; }
  .report-heading .inline-actions { gap: 6px; }
  .selection-bar label { min-height: 40px; }
  .result-detail { padding-left: 8px; }
}
@container checklist (max-width: 410px) {
  .report-heading .inline-actions { gap: 4px; }
  .report-heading .inline-actions button { padding-inline: 7px; }
  .report-prefix { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .report-filters button { flex: 1; gap: 0; flex-direction: column-reverse; padding: 4px 2px; }
  .report-filters span { font-size: 14px; font-weight: 600; }
}
@container delivery (max-width: 460px) {
  .checklist { padding: 12px; }
}
</style>
