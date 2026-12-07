<script setup lang="ts">
import { computed, reactive, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, CheckCircle2, CircleAlert, GitMerge, History, RotateCcw, ShieldAlert } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import BotFeltAvatar from './BotFeltAvatar.vue'
import {
  decisionLabels, evidenceDescriptions, missingEvidence, operationLabels, type Decision, type DeliveryTask,
  type EngineeringTarget, type EvidenceState, type OperationKind, type OperationOutcome, type OverviewRead,
} from './overview'
import type { OriginAction } from './useBotOverview'

const props = defineProps<{
  target: EngineeringTarget
  task?: DeliveryTask
  tasks: DeliveryTask[]
  hrefFor: (target: EngineeringTarget) => string
  read: OverviewRead
  otherEntry: boolean
  notice?: string
}>()

const emit = defineEmits<{
  back: []
  switchTarget: [target: EngineeringTarget]
  apply: [target: EngineeringTarget, action: OriginAction]
}>()

const mandateReply = shallowRef('')
const acceptNote = shallowRef('已核对三个样本验证回报与独立只读核对结果。')
const loseResponse = shallowRef(false)
const evidenceDrafts = reactive<Record<string, string>>({})

const requestedCandidateId = computed(() => props.target.candidate ?? props.task?.current)
const requestedHidden = computed(() => !!requestedCandidateId.value && props.task?.hiddenHistory === requestedCandidateId.value)
const candidate = computed(() => {
  if (!props.task || !requestedCandidateId.value || requestedHidden.value) return undefined
  return props.task.candidates.find(item => item.id === requestedCandidateId.value)
})
const currentCandidate = computed(() => props.task?.candidates.find(item => item.id === props.task?.current))
const isOldCandidate = computed(() => !!props.task && !!requestedCandidateId.value && !!props.task.current && requestedCandidateId.value !== props.task.current)
const missing = computed(() => candidate.value ? missingEvidence(candidate.value) : [])
const visibleRequest = computed(() => {
  const req = candidate.value?.request
  if (!req) return undefined
  if (props.otherEntry && req.outcome === 'unknown') return undefined
  return req
})
const ready = computed(() => props.read === 'ready')
const mayEdit = computed(() => ready.value && !!candidate.value && !isOldCandidate.value && !candidate.value.receipt
  && candidate.value.request?.outcome !== 'unknown')
const canPass = computed(() => mayEdit.value && !missing.value.length && !!acceptNote.value.trim())
const canReturn = computed(() => mayEdit.value && (!missing.value.length || candidate.value?.humanMayAmend) && !!acceptNote.value.trim())

watch(() => props.target, () => {
  mandateReply.value = ''
  acceptNote.value = visibleRequest.value?.note ?? ''
  loseResponse.value = false
  for (const key of Object.keys(evidenceDrafts)) delete evidenceDrafts[key]
}, { immediate: true })

watch(() => visibleRequest.value?.outcome, outcome => {
  if (outcome === 'failed') acceptNote.value = visibleRequest.value?.note ?? ''
})

function queueTarget(task: DeliveryTask): EngineeringTarget {
  return { kind: 'engineering', id: task.id, candidate: task.current, view: 'queue' }
}

const viewLabels: Record<EngineeringTarget['view'], string> = {
  task: '工程任务', queue: '工程队列', spec: '原 Spec 验收', triage: 'L0 分诊',
}

function run(action: OriginAction) {
  emit('apply', props.target, action)
}

function submitEvidence(id: string) {
  const artifact = evidenceDrafts[id]?.trim()
  if (artifact) run({ kind: 'evidence-add', id, artifact })
}

function submitAccept(decision: Decision) {
  run({ kind: 'accept', decision, note: acceptNote.value, loseResponse: loseResponse.value })
}

function openCurrentCandidate() {
  if (!props.task?.current) return
  emit('switchTarget', { kind: 'engineering', id: props.task.id, candidate: props.task.current, view: props.target.view })
}
</script>

<template>
  <div class="overview-scroll">
    <div class="origin-page">
      <div class="origin-topbar">
        <Button id="origin-back-overview" variant="ghost" size="sm" @click="emit('back')">
          <ArrowLeft aria-hidden="true" />返回总览
        </Button>
        <nav v-if="task" class="origin-tabs" aria-label="同一工程记录的入口">
          <Button v-for="(label, key) in viewLabels" v-show="(key !== 'spec' || task.current) && (key !== 'triage' || task.triage)"
            :key="key" size="sm" as="a" :href="hrefFor({ ...target, view: key })"
            :variant="target.view === key ? 'secondary' : 'ghost'" :aria-current="target.view === key ? 'page' : undefined"
            @click.exact.prevent="emit('switchTarget', { ...target, view: key })">{{ label }}</Button>
        </nav>
      </div>

      <template v-if="!target.id">
        <header class="overview-page-heading"><h2 id="origin-title" tabindex="-1">工程任务</h2></header>
        <p v-if="!tasks.length" class="overview-empty">当前没有可查看的工程任务。</p>
        <ul v-else class="overview-list">
          <li v-for="entry in tasks" :key="entry.id" class="overview-row overview-queue-row">
            <BotFeltAvatar :profile="entry.profile" :size="34" />
            <div>
              <h3>{{ entry.title }}</h3>
              <p>{{ entry.id }} · {{ entry.projectLabel }} · {{ entry.botLabel }}</p>
              <p v-if="entry.operation?.remaining && entry.stage === 'operation'">{{ entry.operation.remaining }}</p>
            </div>
            <Button as="a" :href="hrefFor(queueTarget(entry))" variant="outline" size="sm"
              @click.exact.prevent="emit('switchTarget', queueTarget(entry))">打开原队列<ArrowUpRight aria-hidden="true" /></Button>
          </li>
        </ul>
      </template>
      <Alert v-else-if="!task" id="origin-title" tabindex="-1" role="alert" class="overview-alert">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>无法读取这项工程记录</AlertTitle>
        <AlertDescription>当前范围无法读取这条记录。可从工程任务打开仍有权限的记录。</AlertDescription>
      </Alert>

      <template v-else>
        <header class="origin-header">
          <BotFeltAvatar :profile="task.profile" :size="40" />
          <div class="origin-header-copy">
            <div class="overview-row-eyebrow">
              <span>{{ task.id }}</span>
              <span>{{ task.projectLabel }}</span>
              <span>Spec · {{ task.spec }}</span>
              <span>{{ task.host }}</span>
            </div>
            <h2 id="origin-title" tabindex="-1">{{ task.title }}</h2>
            <p v-if="task.note">{{ task.note }}</p>
          </div>
        </header>

        <Alert v-if="read !== 'ready'" role="status" class="overview-alert">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>工作台数据待更新</AlertTitle>
          <AlertDescription>当前处于离线或读取异常状态，请返回总览重新读取后再提交办理。</AlertDescription>
        </Alert>

        <Alert v-if="isOldCandidate" role="status" class="overview-alert">
          <History aria-hidden="true" />
          <AlertTitle>版本已变化 · 当前生效候选为 {{ task.current }}</AlertTitle>
          <AlertDescription>
            <template v-if="requestedHidden">
              原卡片指向的冻结版已不在当前可见范围。可打开仍有权限的当前候选。
            </template>
            <template v-else>
              正在查看历史候选 {{ requestedCandidateId }}。需要办理当前版本时，请选择打开候选 {{ task.current }}。
            </template>
          </AlertDescription>
          <Button v-if="currentCandidate" size="sm" variant="outline" @click="openCurrentCandidate">
            查看当前候选 {{ task.current }}
          </Button>
        </Alert>

        <section v-if="target.view === 'triage'" class="origin-card">
          <h3><GitMerge :size="16" aria-hidden="true" />L0 只读分诊摘要</h3>
          <template v-if="task.triage">
            <p><strong>MR {{ task.triage.mergeRequest }}</strong> · {{ task.triage.title }}</p>
            <p>{{ task.triage.note }}</p>
            <p class="overview-muted">最近成功核对 {{ task.triage.checkedAt }}</p>
          </template>
          <p v-else class="overview-muted">当前工程任务暂无绑定的 MR 分诊记录。</p>
        </section>

        <section v-else-if="task.stage === 'mandate'" class="origin-card">
          <h3>Mandate M-{{ task.id.split('-').at(-1) }} · 挂起待答复</h3>
          <p>{{ task.note }}</p>
          <div class="origin-form">
            <Label for="mandate-reply-input">你的处理决定</Label>
            <Input id="mandate-reply-input" v-model="mandateReply" placeholder="例如：只核对失败行并保留原批次" />
            <div class="origin-actions">
              <Button size="sm" :disabled="!ready || !mandateReply.trim()" @click="run({ kind: 'mandate', reply: mandateReply })">
                提交 Mandate 答复
              </Button>
            </div>
          </div>
        </section>

        <section v-else-if="task.stage === 'recovery'" class="origin-card">
          <h3><ShieldAlert :size="16" aria-hidden="true" />重启与撤权核对（队列）</h3>
          <p>当前状态：<strong>{{ task.recovery === 'revoke' ? '旧进程封闭待核对（仍占用写入）' : task.recovery === 'paused' ? '重启后暂停' : '旧进程已封闭，满足恢复条件' }}</strong></p>
          <p>{{ task.note }}</p>
          <div class="origin-actions">
            <Button v-if="task.recovery !== 'closed'" :disabled="!ready" size="sm" variant="outline" @click="run({ kind: 'recover-check' })">
              <RotateCcw aria-hidden="true" />核对旧进程封闭状态
            </Button>
            <Button v-if="task.recovery === 'closed'" :disabled="!ready" size="sm" @click="run({ kind: 'recover' })">
              在原队列恢复任务
            </Button>
          </div>
        </section>

        <section v-else-if="task.operation" class="origin-card">
          <h3>{{ task.stage === 'operation' ? operationLabels[task.operation.kind] : '原请求回查结果' }}</h3>
          <p>原请求 <strong>{{ task.operation.id }}</strong> · 原轮次 <strong>{{ task.operation.round }}</strong></p>
          <p v-if="task.operation.remaining && task.stage === 'operation'">未核对子轮 · {{ task.operation.remaining }}</p>
          <p v-if="task.stage === 'operation'">原轮可能仍在写入时，继续保留本工程的写入占用。</p>
          <div v-if="ready" class="origin-controls-row">
            <Select :model-value="task.operation.kind" @update:model-value="run({ kind: 'operation-variant', variant: $event as OperationKind })">
              <SelectTrigger class="overview-filter" aria-label="切换操作类型"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="dispatch">逐轮派发受理待核对</SelectItem>
                <SelectItem value="stop">原轮停止待核对</SelectItem>
                <SelectItem value="cancel">父任务取消待核对</SelectItem>
              </SelectContent>
            </Select>
            <Select v-if="task.stage === 'operation'" :model-value="task.operation.outcome" @update:model-value="run({ kind: 'operation-outcome', outcome: $event as OperationOutcome })">
              <SelectTrigger class="overview-filter" aria-label="模拟服务端回执"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="unknown">服务端结果仍未知</SelectItem>
                <SelectItem value="confirmed">服务端已确认原操作</SelectItem>
                <SelectItem value="not-received">服务端确认未受理</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="task.stage === 'operation'" class="origin-actions">
            <Button size="sm" :disabled="!ready" @click="run({ kind: 'operation-check' })"><RotateCcw aria-hidden="true" />按原请求回查</Button>
          </div>
        </section>

        <section v-else-if="candidate" class="origin-card">
          <h3>候选 {{ candidate.id }} · 修订 {{ candidate.revision }} · Spec {{ candidate.specVersion }}</h3>
          <p class="overview-muted">冻结摘要 {{ candidate.digest }}</p>

          <div class="origin-evidence-list">
            <div v-for="item in candidate.evidence" :key="item.id" class="origin-evidence-item">
              <div>
                <strong>{{ item.label }}</strong>
                <p>{{ evidenceDescriptions[item.state] }}<template v-if="item.artifact"> · 凭证 {{ item.artifact }}</template></p>
              </div>
              <div v-if="mayEdit && target.view !== 'spec'" class="origin-actions">
                <template v-if="item.id === 'smoke' && item.state !== 'valid'">
                  <Select :model-value="item.state" @update:model-value="run({ kind: 'evidence-smoke', state: $event as EvidenceState })">
                    <SelectTrigger class="overview-filter" aria-label="演练凭证状态"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="previous">旧版凭证</SelectItem>
                      <SelectItem value="failed">验证失败</SelectItem>
                      <SelectItem value="not-run">尚未执行</SelectItem>
                      <SelectItem value="unverified">待核实</SelectItem>
                      <SelectItem value="missing">原件缺失</SelectItem>
                    </SelectContent>
                  </Select>
                </template>
                <template v-if="item.id === 'review' && ['running', 'failed'].includes(item.state)">
                  <Button size="sm" variant="outline" @click="run({ kind: 'evidence-review', state: 'valid' })">模拟核对通过</Button>
                  <Button size="sm" variant="outline" @click="run({ kind: 'evidence-review', state: 'failed' })">模拟核对失败</Button>
                </template>
                <template v-if="candidate.humanMayAmend && item.state !== 'valid' && item.state !== 'running'">
                  <Input v-model="evidenceDrafts[item.id]" :aria-label="item.label + '凭证原件标识'" class="origin-artifact-input" :placeholder="`${item.id}-${candidate.id}.json`" />
                  <Button size="sm" variant="outline" :disabled="!evidenceDrafts[item.id]?.trim()" @click="submitEvidence(item.id)">补录有效凭证</Button>
                </template>
              </div>
            </div>
          </div>

          <div v-if="mayEdit && target.view !== 'spec' && !candidate.humanMayAmend && missing.length" class="origin-actions">
            <Button size="sm" variant="outline" @click="run({ kind: 'evidence-open' })">模拟开放人工补录</Button>
          </div>

          <div v-if="candidate.receipt" class="origin-receipt">
            <CheckCircle2 :size="16" aria-hidden="true" />
            <div>
              <strong>生效验收回执 · {{ decisionLabels[candidate.receipt.decision] }}</strong>
              <p>请求 {{ candidate.receipt.request }} · 候选 {{ candidate.id }} · {{ candidate.receipt.time }} · {{ candidate.receipt.note }}</p>
              <p>Mandate 进度仍显示「待人工验收」。本候选按有效回执结案。</p>
            </div>
          </div>

          <div v-else-if="visibleRequest?.outcome === 'unknown'" class="origin-card-sub">
            <h4>验收结果待核对 · {{ visibleRequest.id }}</h4>
            <p>已提交决定：<strong>{{ decisionLabels[visibleRequest.decision] }}</strong> · {{ visibleRequest.note }}</p>
            <div class="origin-actions">
              <Button size="sm" variant="outline" :disabled="!ready" @click="run({ kind: 'accept-outcome', outcome: 'saved' })">模拟回执已落盘</Button>
              <Button size="sm" variant="outline" :disabled="!ready" @click="run({ kind: 'accept-outcome', outcome: 'failed' })">模拟确认写回失败</Button>
              <Button size="sm" :disabled="!ready" @click="run({ kind: 'accept-check' })"><RotateCcw aria-hidden="true" />核对原验收请求</Button>
            </div>
          </div>

          <div v-else-if="target.view === 'spec' && !isOldCandidate" class="origin-card-sub">
            <h4>原 Spec 人工验收区</h4>
            <p v-if="visibleRequest?.failure" class="field-error" role="status">
              {{ visibleRequest.id }} · 原决定 {{ decisionLabels[visibleRequest.decision] }} · {{ visibleRequest.failure }}
            </p>
            <p v-if="missing.length" class="overview-notice">该候选仍缺有效的必验依据，暂不可验收通过。</p>
            <p v-if="otherEntry && !visibleRequest && !mayEdit && !candidate.receipt" class="overview-notice">原办理范围正在核对。请回发起入口查看原请求。</p>
            <Label for="origin-accept-note">验收结论说明</Label>
            <Input id="origin-accept-note" v-model="acceptNote" :disabled="!mayEdit" maxlength="300"
              placeholder="记录通过依据或需要退回处理的问题" />
            <label class="origin-checkbox">
              <Checkbox v-model="loseResponse" :disabled="!mayEdit" />
              <span>模拟提交响应丢失</span>
            </label>
            <div class="origin-actions">
              <Button size="sm" :disabled="!canPass" @click="submitAccept('pass')">验收通过</Button>
              <Button size="sm" variant="outline" :disabled="!canReturn" @click="submitAccept('return')">验收退回</Button>
            </div>
          </div>
        </section>

        <section v-else-if="!requestedHidden" class="origin-card">
          <h3>当前进度</h3>
          <p>{{ task.mandateAnswer ? '已记录答复：' + task.mandateAnswer : task.note || '当前任务已结束。' }}</p>
        </section>

        <p v-if="notice" class="overview-notice" role="status">{{ notice }}</p>
      </template>
    </div>
  </div>
</template>
