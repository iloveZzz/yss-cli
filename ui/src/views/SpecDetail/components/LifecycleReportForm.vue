<script setup lang="ts">
import { computed, ref, shallowRef, useId, useTemplateRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { errorMessage, lifecycleStages, loadLifecycle, roleLabels, stages, type Evidence, type GoalRecord, type ProgressReportInput, type ProjectVersion, type Stage } from '@/services/workbench'

const props = defineProps<{ specId: string; projectId: string; goal?: GoalRecord; specDigest: string | null; initialStage: Stage; disabled?: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const { submit, snapshot } = useWorkbench()
const trigger = useTemplateRef<InstanceType<typeof Button>>('trigger')
const uid = useId()
const open = ref(false)
const saving = ref(false)
const error = ref('')
const pinnedGoal = shallowRef<GoalRecord>()
const id = ref('')
const stage = ref('')
const stepId = ref('')
const participant = ref('spec')
const progress = ref('doing')
const summary = ref('')
const blocker = ref('')
const nextAction = ref('')
const evidence = ref('')
const acceptanceRef = ref('')
const acceptanceResult = ref('passed')
const replay = ref('')
const pinnedVersions = shallowRef<ProjectVersion[]>([])
const checkingAcceptance = computed(() => ['implementation', 'verification', 'delivery'].includes(stage.value))
const incompleteCheck = computed(() => checkingAcceptance.value && !!acceptanceRef.value.trim()
  && (!replay.value.trim() || !pinnedVersions.value.length))
const states = [
  { value: 'todo', label: '待办' }, { value: 'doing', label: '进行中' },
  { value: 'blocked', label: '阻塞' }, { value: 'done', label: '已完成' },
]
const choices = computed(() => {
  const goal = pinnedGoal.value
  if (!goal) return lifecycleStages.filter(stage => stage !== 'delivery').map(stage => ({ value: stage, label: stages[stage] }))
  const options = goal.stages.filter(entry => entry.applicable)
    .map(entry => ({ value: entry.stage, label: stages[entry.stage] }))
  if ((goal.target.kind === 'merged' || goal.target.kind === 'environment') &&
      !options.some(option => option.value === 'delivery')) {
    options.push({ value: 'delivery', label: stages.delivery })
  }
  return options
})
const participants = computed(() => [
  { value: 'spec', label: '主 Spec', role: 'spec' as const, projectId: undefined },
  ...(pinnedGoal.value?.participants ?? []).filter(entry => entry.role !== 'spec')
    .map(entry => ({ ...entry, value: entry.projectId + ':' + entry.role, label: entry.label + ' · ' + roleLabels[entry.role] })),
])
const selectedParticipant = computed(() => participants.value.find(entry => entry.value === participant.value))
const steps = computed(() => {
  const projectId = selectedParticipant.value?.projectId ?? props.projectId
  return pinnedGoal.value?.steps?.filter(step =>
    step.stage === stage.value && (step.projectId ?? props.projectId) === projectId
  ) ?? []
})
const stepChoices = computed(() => steps.value.map(step => ({ value: step.id, label: step.title })))
const selectedStep = computed(() => steps.value.find(step => step.id === stepId.value))
const missingStep = computed(() => progress.value === 'done' && steps.value.length > 1 && !selectedStep.value)
const changedGoal = computed(() => pinnedGoal.value && props.goal?.goalVersion !== pinnedGoal.value.goalVersion)
const pinnedDigest = shallowRef<string | null>(null)

function begin() {
  if (!id.value) {
    pinnedGoal.value = props.goal
    pinnedDigest.value = props.specDigest
    pinnedVersions.value = snapshot.value?.progress?.[props.specId]?.currentVersions ?? []
    stage.value = choices.value.some(choice => choice.value === props.initialStage)
      ? props.initialStage : (choices.value[0]?.value ?? '')
  }
  open.value = true
}
async function save() {
  if (!selectedParticipant.value || saving.value || missingStep.value || incompleteCheck.value || !stage.value || !summary.value.trim()) return
  saving.value = true
  error.value = ''
  try {
    if (!pinnedGoal.value) {
      if (!pinnedDigest.value) throw new Error('请先核对 Spec 来源')
      const started = await submit({ kind: 'beginLifecycleGoal', input: {
        specId: props.specId, specDigest: pinnedDigest.value, stage: stage.value as Stage,
      } }, snapshot.value?.revision)
      const goal = (await loadLifecycle(props.specId)).progress?.goal
      if (!goal || goal.goalVersion !== started.goalVersion) throw new Error('本轮目标已更新，请重新核对')
      pinnedGoal.value = goal
    }
    const goal = pinnedGoal.value
    const project = selectedParticipant.value
    if (!goal || !project) return
    const proof: Evidence[] = evidence.value.trim()
      ? [{ kind: 'document', label: '补充材料', reference: evidence.value.trim() }] : []
    const reference = checkingAcceptance.value ? acceptanceRef.value.trim() : ''
    if (reference) {
      proof.push({
        kind: 'acceptance', reference, label: summary.value.trim(), replay: replay.value.trim(),
        outcome: acceptanceResult.value === 'failed' ? 'failed' : 'passed',
      })
    }
    const input: ProgressReportInput = {
      id: id.value || crypto.randomUUID(), specId: props.specId, goalVersion: goal.goalVersion,
      specDigest: goal.specDigest, stage: stage.value as Stage, projectId: project.projectId,
      role: project.role, progress: progress.value as ProgressReportInput['progress'],
      validity: 'current',
      summary: summary.value.trim(), blocker: blocker.value.trim(), nextAction: nextAction.value.trim(),
      scopeRefs: selectedStep.value ? [`step:${selectedStep.value.id}`] : [],
      versions: reference ? pinnedVersions.value : [], evidence: proof,
    }
    id.value = input.id
    const result = await submit({ kind: 'reportProgress', input }, snapshot.value?.revision)
    if (result.remoteIssue?.problem) remoteFeedback.value = `本机已保存。远程工单待核对：${result.remoteIssue.problem}`
    else remoteFeedback.value = ''
    open.value = false
    id.value = ''
    summary.value = ''
    blocker.value = ''
    nextAction.value = ''
    evidence.value = ''
    acceptanceRef.value = ''
    replay.value = ''
    acceptanceResult.value = 'passed'
    progress.value = 'doing'
    participant.value = 'spec'
    stepId.value = ''
    emit('saved')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}
const remoteFeedback = ref('')
</script>

<template>
  <Button ref="trigger" type="button" size="sm" variant="outline" :disabled="disabled || saving" @click="begin">记录进展</Button>
  <p v-if="remoteFeedback" role="status" class="basis-full text-sm text-muted-foreground">{{ remoteFeedback }}</p>
  <ModalDialog v-model="open" title="记录阶段进展" :busy="saving" :focus-fallback="() => trigger?.$el">
    <form class="grid gap-3 p-4" @submit.prevent="save">
      <p v-if="!pinnedGoal" class="text-sm text-muted-foreground">保存进展时会开始本轮，交付终点可以稍后补充。</p>
      <p v-if="changedGoal" class="text-sm text-muted-foreground">当前目标已变化，本次报告将保留在打开表单时的原目标。</p>
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="grid gap-1.5">
          <label :for="`${uid}-stage`" class="text-sm font-medium">阶段</label>
          <SingleSelect :id="`${uid}-stage`" v-model="stage" :options="choices" :disabled="saving" required />
        </div>
        <div class="grid gap-1.5">
          <label :for="`${uid}-progress`" class="text-sm font-medium">进度</label>
          <SingleSelect :id="`${uid}-progress`" v-model="progress" :options="states" :disabled="saving" required />
        </div>
      </div>
      <div v-if="participants.length > 1" class="grid gap-1.5">
        <label :for="`${uid}-participant`" class="text-sm font-medium">参与工程</label>
        <SingleSelect :id="`${uid}-participant`" v-model="participant" :options="participants" :disabled="saving" required />
      </div>
      <div v-if="steps.length > 1" class="grid gap-1.5">
        <label :for="`${uid}-step`" class="text-sm font-medium">步骤</label>
        <SingleSelect :id="`${uid}-step`" :model-value="selectedStep?.id ?? ''" :options="stepChoices" :disabled="saving" :required="progress === 'done'" @update:model-value="stepId = $event" />
      </div>
      <div class="grid gap-1.5">
        <label :for="`${uid}-summary`" class="text-sm font-medium">进展摘要</label>
        <Textarea :id="`${uid}-summary`" v-model="summary" :disabled="saving" required autofocus />
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="grid gap-1.5">
          <label :for="`${uid}-blocker`" class="text-sm font-medium">阻塞原因</label>
          <Input :id="`${uid}-blocker`" v-model="blocker" :required="progress === 'blocked'" :disabled="saving" />
        </div>
        <div class="grid gap-1.5">
          <label :for="`${uid}-next`" class="text-sm font-medium">下一步</label>
          <Input :id="`${uid}-next`" v-model="nextAction" :disabled="saving" />
        </div>
      </div>
      <div class="grid gap-1.5">
        <label :for="`${uid}-evidence`" class="text-sm font-medium">材料引用（可选）</label>
        <Input :id="`${uid}-evidence`" v-model="evidence" :disabled="saving" placeholder="工程相对路径或网页链接" />
      </div>
      <details v-if="checkingAcceptance && pinnedGoal" class="grid gap-2 rounded-md border p-3">
        <summary class="text-sm font-medium">记录一项实测验收</summary>
        <div class="mt-2 grid gap-2">
          <label :for="`${uid}-acceptance`" class="text-sm">原验收引用</label>
          <Input :id="`${uid}-acceptance`" v-model="acceptanceRef" :disabled="saving" placeholder="例如 AC-02" />
          <template v-if="acceptanceRef.trim()">
            <label :for="`${uid}-result`" class="text-sm">实测结果</label>
            <SingleSelect :id="`${uid}-result`" v-model="acceptanceResult" :disabled="saving"
              :options="[{ value: 'passed', label: '通过' }, { value: 'failed', label: '失败' }]" />
            <label :for="`${uid}-replay`" class="text-sm">复验步骤</label>
            <Textarea :id="`${uid}-replay`" v-model="replay" :disabled="saving" :required="!!acceptanceRef.trim()" />
            <p class="text-sm text-muted-foreground">写入本次实际观察的结果。以下为打开表单时读取的候选，仅在与实测一致时采用。</p>
            <ul v-if="pinnedVersions.length" class="text-xs text-muted-foreground">
              <li v-for="version in pinnedVersions" :key="version.projectId">
                {{ snapshot?.projects.find((project) => project.record.id === version.projectId)?.record.name ?? version.projectId }}
                · <code :title="version.commit ?? undefined">{{ version.commit?.slice(0, 12) ?? '无提交' }}</code>
                <code v-if="version.workingTreeDigest" :title="version.workingTreeDigest"> · {{ version.workingTreeDigest.slice(0, 12) }}</code>
              </li>
            </ul>
            <p v-else class="text-sm text-muted-foreground">缺少工程候选，请刷新生命周期后重新打开。</p>
          </template>
        </div>
      </details>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p class="text-sm text-muted-foreground">保存到本机后，可在生命周期同步中预览发布。</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="saving" @click="open = false">取消</Button>
        <Button type="submit" :disabled="saving || missingStep || incompleteCheck || !summary.trim() || (progress === 'blocked' && !blocker.trim())">
          <LoadingIndicator :active="saving" />保存到本机
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
