<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { teamId, type Evidence, type Report, type TeamRound } from '@/services/workbench-team'

const props = defineProps<{ round: TeamRound; projectId: string; account?: string; busy: boolean; online: boolean; draft?: Report }>()
const emit = defineEmits<{ save: [value: Report, submit: boolean]; cancel: [] }>()
const basis = { roundId: props.round.id, goalVersion: props.round.goal.version, candidate: props.round.goal.value.candidate }
const steps = props.round.progress.steps.filter(step => step.state !== 'ownershipPending' &&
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
  check: '', observation: '', result: 'pass' as Evidence['result'], reference: '', original: '', origin: '',
  kind: 'actual' as Evidence['kind'], endpoint: false, endpointSource: '', endpointRef: endpoint.reference ?? '',
  endpointObservation: '', endpointOriginal: '', endpointOrigin: '', bindingId: '', observationOnly: false, failureIds: '',
})
const selected = computed(() => items.find(item => item.id === form.item))
function save(event: SubmitEvent) {
  const action: Report = {
    kind: 'report', operationId: '', projectId: props.projectId, ...basis, step: form.step,
    state: form.state, summary: form.summary, next: form.next || undefined,
    bindingId: form.bindingId || undefined, historicalObservation: form.observationOnly,
  }
  if (form.item) action.evidence = [{
    item: form.item, kind: form.kind, check: form.check, observation: form.observation, result: form.result,
    reference: form.reference, originalUrl: form.original || undefined, originProjectId: form.origin || undefined,
    resolves: form.failureIds.split(/\s+/).filter(Boolean),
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
    <label class="grid gap-1">实际步骤（必填）
      <select v-model="form.step" required class="team-control" @change="form.item = ''">
        <option v-for="step in steps" :key="step.id" :value="step.id">{{ step.id }} {{ step.title }}</option>
      </select>
    </label>
    <label class="grid gap-1">步骤状态 <select v-model="form.state" class="team-control">
      <option value="doing">进行中</option><option value="done">已完成</option><option value="blocked">阻塞</option>
    </select></label>
    <label class="grid gap-1 md:col-span-2">实际结果或阻塞（必填）
      <textarea v-model="form.summary" required maxlength="4000" class="team-control" />
    </label>
    <label class="grid gap-1">下一步 <input v-model="form.next" maxlength="4000" class="team-control" /></label>
    <label class="grid gap-1">关联在途作业回执 <input v-model="form.bindingId" class="team-control" /></label>
    <label v-if="!round.active" class="flex items-center gap-2 md:col-span-2">
      <input v-model="form.observationOnly" type="checkbox" />归属暂缺，作为原轮待核对观察
    </label>
    <label class="grid gap-1 md:col-span-2">对应条款
      <select v-model="form.item" class="team-control" @change="form.kind = selected?.evidenceKind ?? 'actual'">
        <option value="">一般阶段进展</option>
        <option v-for="item in items.filter(item => item.step === form.step && item.state !== 'ownershipPending')" :key="item.id">{{ item.id }}</option>
      </select>
    </label>
    <template v-if="form.item">
      <p class="text-sm text-muted-foreground md:col-span-2">{{ selected?.rule }}</p>
      <label class="grid gap-1">凭证类型 <select v-model="form.kind" class="team-control">
        <option value="actual">实际验证</option><option value="integration">组合联调</option>
        <option value="environment">指定环境</option><option value="simulation">模拟</option><option value="ci">CI 结果</option>
      </select></label>
      <label class="grid gap-1">观察结果 <select v-model="form.result" class="team-control">
        <option value="pass">通过</option><option value="fail">失败</option>
      </select></label>
      <label class="grid gap-1">实际检查（必填） <textarea v-model="form.check" required class="team-control" /></label>
      <label class="grid gap-1">观察细节（必填） <textarea v-model="form.observation" required class="team-control" /></label>
      <label class="grid gap-1">可核对的凭证出处（必填） <input v-model="form.reference" required class="team-control" /></label>
      <label class="grid gap-1">原件网址 <input v-model="form.original" type="url" class="team-control" /></label>
      <label class="grid gap-1">原件所属团队项目 ID <input v-model="form.origin" class="team-control" /></label>
      <label class="grid gap-1">复验对应的失败报告编号 <input v-model="form.failureIds" class="team-control" /></label>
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

