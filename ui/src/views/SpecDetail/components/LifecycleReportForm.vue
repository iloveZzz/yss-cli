<script setup lang="ts">
import { computed, ref, shallowRef, useId, useTemplateRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { errorMessage, roleLabels, stages, type GoalRecord, type ProgressReportInput, type Stage } from '@/services/workbench'

const props = defineProps<{ specId: string; projectId: string; goal: GoalRecord; initialStage: Stage; disabled?: boolean }>()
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
const states = [
  { value: 'todo', label: '待办' }, { value: 'doing', label: '进行中' },
  { value: 'blocked', label: '阻塞' }, { value: 'done', label: '已完成' },
]
const choices = computed(() => {
  const goal = pinnedGoal.value
  if (!goal) return []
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
const changedGoal = computed(() => pinnedGoal.value && props.goal.goalVersion !== pinnedGoal.value.goalVersion)

function begin() {
  pinnedGoal.value = props.goal
  stage.value = choices.value.some(choice => choice.value === props.initialStage)
    ? props.initialStage : (choices.value[0]?.value ?? '')
  open.value = true
}
async function save() {
  const goal = pinnedGoal.value
  const project = selectedParticipant.value
  if (!goal || !project || saving.value || missingStep.value || !stage.value || !summary.value.trim()) return
  const input: ProgressReportInput = {
    id: id.value || crypto.randomUUID(), specId: props.specId, goalVersion: goal.goalVersion,
    specDigest: goal.specDigest, stage: stage.value as Stage, projectId: project.projectId,
    role: project.role, progress: progress.value as ProgressReportInput['progress'],
    validity: 'current',
    summary: summary.value.trim(), blocker: blocker.value.trim(), nextAction: nextAction.value.trim(),
    scopeRefs: selectedStep.value ? [`step:${selectedStep.value.id}`] : [], versions: [], evidence: evidence.value.trim()
      ? [{ kind: 'document', label: '补充材料', reference: evidence.value.trim() }] : [],
  }
  id.value = input.id
  saving.value = true
  error.value = ''
  try {
    const result = await submit({ kind: 'reportProgress', input }, snapshot.value?.revision)
    if (result.remoteIssue?.problem) remoteFeedback.value = `本机已保存。远程工单待核对：${result.remoteIssue.problem}`
    else remoteFeedback.value = ''
    open.value = false
    id.value = ''
    summary.value = ''
    blocker.value = ''
    nextAction.value = ''
    evidence.value = ''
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
  <Button ref="trigger" type="button" variant="outline" :disabled="disabled || saving" @click="begin">记录进展</Button>
  <p v-if="remoteFeedback" role="status" class="basis-full text-sm text-muted-foreground">{{ remoteFeedback }}</p>
  <ModalDialog v-model="open" title="记录阶段进展" :busy="saving" :focus-fallback="() => trigger?.$el">
    <form class="grid gap-3 p-4" @submit.prevent="save">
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
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <p class="text-sm text-muted-foreground">保存到本机后，可在生命周期同步中预览发布。</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="saving" @click="open = false">取消</Button>
        <Button type="submit" :disabled="saving || missingStep || !summary.trim() || (progress === 'blocked' && !blocker.trim())">
          <LoadingIndicator :active="saving" />保存到本机
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
