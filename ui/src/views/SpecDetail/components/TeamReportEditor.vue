<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { Button } from '@/components/ui/button'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { teamId, type Evidence, type Report, type TeamRound } from '@/services/workbench-team'

const props = defineProps<{ round: TeamRound; projectId: string; account?: string; busy: boolean; online: boolean; draft?: Report }>()
const emit = defineEmits<{ save: [value: Report, submit: boolean]; cancel: [] }>()
const basis = { roundId: props.round.id, goalVersion: props.round.goal.version, candidate: props.round.goal.value.candidate }
const steps = props.round.progress.steps.filter(step => !['ownershipPending', 'impactPending'].includes(step.state) &&
  (!step.assignee || !props.account || step.assignee === props.account))
const items = props.round.progress.items
const endpoint = props.round.goal.value.target
const endpointOriginalRequired = endpoint.kind === 'merge' || endpoint.kind === 'environment'
const endpointOriginalId = useId()
const endpointOriginId = useId()
let lastInput = ''
let operation = teamId()
const form = reactive({
  step: steps.find(step => step.id === props.draft?.step)?.id ?? steps[0]?.id ?? '',
  state: props.draft?.state ?? 'doing' as Report['state'], summary: props.draft?.summary ?? '', next: props.draft?.next ?? '', item: '',
  check: '', environment: '', observation: '', result: 'pass' as Evidence['result'], reference: '', original: '', origin: '',
  kind: 'actual' as Evidence['kind'], endpoint: false, endpointSource: '', endpointRef: endpoint.reference ?? '',
  endpointObservation: '', endpointOriginal: '', endpointOrigin: '', bindingId: '', observationOnly: false, failureIds: '',
})
const selected = computed(() => items.find(item => item.id === form.item))
const stepSelectOptions: SingleSelectOption[] = steps.map(step => ({ value: step.id, label: `${step.id} ${step.title}`.trim() }))
const stepStateOptions: SingleSelectOption[] = [
  { value: 'doing', label: '进行中' },
  { value: 'done', label: '已完成' },
  { value: 'blocked', label: '阻塞' },
]
const itemSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '一般阶段进展' },
  ...items
    .filter(item => item.step === form.step && !['ownershipPending', 'impactPending'].includes(item.state))
    .map(item => ({ value: item.id, label: item.id })),
])
const evidenceKindOptions: SingleSelectOption[] = [
  { value: 'actual', label: '实际验证' },
  { value: 'integration', label: '组合联调' },
  { value: 'environment', label: '指定环境' },
  { value: 'simulation', label: '模拟' },
  { value: 'ci', label: 'CI 结果' },
]
const resultOptions: SingleSelectOption[] = [
  { value: 'pass', label: '通过' },
  { value: 'fail', label: '失败' },
]
function onSelectStep(value: string) {
  form.step = value
  onSelectItem('')
}
function onSelectItem(value: string) {
  form.item = value
  const matched = items.find(item => item.id === value)
  form.kind = matched?.evidenceKind ?? 'actual'
  form.failureIds = ''
  form.environment = form.check = form.observation = form.reference = form.original = form.origin = ''
  form.result = 'pass'
}
function save(event: SubmitEvent) {
  const action: Report = {
    kind: 'report', operationId: '', projectId: props.projectId, ...basis, step: form.step,
    state: form.state, summary: form.summary, next: form.next || undefined,
    bindingId: form.bindingId || undefined, historicalObservation: form.observationOnly,
  }
  if (form.item) action.evidence = [{
    item: form.item, kind: form.kind, check: form.check, observation: form.observation, result: form.result,
    environment: form.environment || undefined, reference: form.reference, originalUrl: form.original || undefined, originProjectId: form.origin || undefined,
    resolves: form.result === 'pass' ? form.failureIds.split(/\s+/).filter(Boolean) : [],
  }]
  if (form.endpoint) action.endpoint = {
    kind: endpoint.kind, reference: form.endpointRef, observation: form.endpointObservation, source: form.endpointSource,
    originalUrl: form.endpointOriginal || undefined, originProjectId: form.endpointOrigin || undefined,
  }
  const current = JSON.stringify(action)
  if (lastInput && current !== lastInput) operation = teamId()
  lastInput = current
  action.operationId = operation
  emit('save', action, (event.submitter as HTMLButtonElement | null)?.value === 'send')
}
</script>

<template>
  <form class="grid gap-3 rounded-md border p-4 md:grid-cols-2" @submit.prevent="save">
    <p class="text-sm text-muted-foreground md:col-span-2">报告采用 {{ basis.goalVersion }} · 候选 {{ basis.candidate }}</p>
    <p v-if="draft" class="text-sm text-muted-foreground md:col-span-2">已带入原报告内容。请为此版本重新核对检查与凭证。</p>
    <div class="grid gap-1">
      <span class="text-xs text-muted-foreground">实际步骤（必填）</span>
      <SingleSelect
        :model-value="form.step"
        :options="stepSelectOptions"
        size="sm"
        aria-label="实际步骤"
        required
        class="w-full"
        @update:model-value="onSelectStep"
      />
    </div>
    <div class="grid gap-1">
      <span class="text-xs text-muted-foreground">步骤状态</span>
      <SingleSelect
        :model-value="form.state"
        :options="stepStateOptions"
        size="sm"
        aria-label="步骤状态"
        class="w-full"
        @update:model-value="value => { form.state = value as Report['state'] }"
      />
    </div>
    <label class="grid gap-1 md:col-span-2">实际结果或阻塞（必填）
      <textarea v-model="form.summary" required maxlength="4000" class="team-control" />
    </label>
    <label class="grid gap-1">下一步 <input v-model="form.next" maxlength="4000" class="team-control" /></label>
    <label class="grid gap-1">关联在途作业回执 <input v-model="form.bindingId" class="team-control" /></label>
    <label v-if="!round.active" class="flex items-center gap-2 md:col-span-2">
      <input v-model="form.observationOnly" type="checkbox" />归属暂缺，作为原轮待核对观察
    </label>
    <div class="grid gap-1 md:col-span-2">
      <span class="text-xs text-muted-foreground">对应条款</span>
      <SingleSelect
        :model-value="form.item"
        :options="itemSelectOptions"
        size="sm"
        aria-label="对应条款"
        class="w-full"
        @update:model-value="onSelectItem"
      />
    </div>
    <template v-if="form.item">
      <p class="text-sm text-muted-foreground md:col-span-2">{{ selected?.rule }}</p>
      <div class="grid gap-1">
        <span class="text-xs text-muted-foreground">凭证类型</span>
        <SingleSelect
          :model-value="form.kind"
          :options="evidenceKindOptions"
          size="sm"
          aria-label="凭证类型"
          class="w-full"
          @update:model-value="value => { form.kind = value as Evidence['kind'] }"
        />
      </div>
      <div class="grid gap-1">
        <span class="text-xs text-muted-foreground">观察结果</span>
        <SingleSelect
          :model-value="form.result"
          :options="resultOptions"
          size="sm"
          aria-label="观察结果"
          class="w-full"
          @update:model-value="value => { form.result = (value === 'fail' ? 'fail' : 'pass') }"
        />
      </div>
      <label class="grid gap-1">实测环境
        <input v-model.trim="form.environment" class="team-control" :placeholder="selected?.environment || (endpoint.kind === 'environment' ? endpoint.reference : '')" />
      </label>
      <label class="grid gap-1">实际检查（必填） <textarea v-model="form.check" required class="team-control" /></label>
      <label class="grid gap-1">观察细节（必填） <textarea v-model="form.observation" required class="team-control" /></label>
      <label class="grid gap-1">可核对的凭证出处（必填） <input v-model="form.reference" required class="team-control" /></label>
      <label class="grid gap-1">原件网址 <input v-model="form.original" type="url" class="team-control" /></label>
      <label class="grid gap-1">原件所属团队项目 ID <input v-model="form.origin" class="team-control" /></label>
      <div v-if="selected" class="grid gap-1 md:col-span-2">
        <p v-if="selected.decision?.input.decision === 'return'" class="text-destructive">
          退回 {{ selected.decision.id }} · {{ selected.decision.input.reason }}
        </p>
        <p v-for="failure in selected.evidence.filter(e => e.result === 'fail')" :key="failure.reportId">
          失败 {{ failure.reportId }} · {{ failure.check }} · {{ failure.observation }}
        </p>
        <label v-if="form.result === 'pass'" class="grid gap-1">已按原操作复验的退回决定或失败报告编号
          <input v-model="form.failureIds" placeholder="逐项核实后填写，多个编号用空格分隔" class="team-control" />
        </label>
      </div>
    </template>
    <label v-if="round.active && endpoint.kind !== 'pending'" class="flex items-center gap-2 md:col-span-2">
      <input v-model="form.endpoint" type="checkbox" />附上已达到约定终点的证据
    </label>
    <template v-if="form.endpoint">
      <label class="grid gap-1">实际终点（必填） <input v-model="form.endpointRef" required class="team-control" /></label>
      <label class="grid gap-1">核对出处（必填） <input v-model="form.endpointSource" required class="team-control" /></label>
      <label class="grid gap-1">实际交接或交付结果（必填） <input v-model="form.endpointObservation" required class="team-control" /></label>
      <div class="grid gap-1">
        <label :for="endpointOriginalId">终点原件网址{{ endpointOriginalRequired ? '（必填）' : '' }}</label>
        <input :id="endpointOriginalId" v-model="form.endpointOriginal" name="endpointOriginal" type="url"
          :required="endpointOriginalRequired" class="team-control" />
      </div>
      <div class="grid gap-1">
        <label :for="endpointOriginId">终点原件所属团队项目 ID</label>
        <input :id="endpointOriginId" v-model.trim="form.endpointOrigin" name="endpointOrigin" maxlength="100" class="team-control" />
      </div>
    </template>
    <div class="flex flex-wrap gap-2 md:col-span-2">
      <Button v-if="online" type="submit" value="send" :disabled="busy">核对并提交报告</Button>
      <Button type="submit" value="save" variant="outline" :disabled="busy">仅保存到本机</Button>
      <Button type="button" variant="ghost" @click="emit('cancel')">返回</Button>
    </div>
  </form>
</template>

