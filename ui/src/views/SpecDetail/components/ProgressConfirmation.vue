<script setup lang="ts">
import { Alert } from '@/components/ui/alert'
import { computed, shallowRef, useId, watch } from 'vue'
import { Button } from '@/components/ui/button'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Textarea } from '@/components/ui/textarea'
import { useWorkbench } from '@/hooks/useWorkbench'
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import {
  dateLabel,
  decisionLabel,
  errorMessage,
  type ConfirmationInput,
  type ProgressSummary,
  type StageSummary
} from '@/services/workbench'
const props = withDefaults(defineProps<{
  specId: string
  progress: ProgressSummary
  stage: StageSummary
  canAct?: boolean
}>(), { canAct: true })
const emit = defineEmits<{ content: []; saved: [] }>()
const { snapshot, submit, saving } = useWorkbench()
const open = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const confirmed = shallowRef(0)
const awaitingRound = shallowRef<string>()
const input = shallowRef<ConfirmationInput>()
const reasonId = useId()
const reason = shallowRef('')
watch([() => props.progress.remoteIssue?.round, () => props.progress.remoteIssue?.pending],
  ([round, pending], [previousRound, wasPending]) => {
    if (awaitingRound.value && (round !== awaitingRound.value || (round === previousRound && wasPending && !pending))) {
      awaitingRound.value = undefined
      notice.value = ''
    }
  }
)
const title = computed(() => {
  if (props.stage.stage === 'spec') return '人工确认规格范围'
  return props.stage.stage === 'delivery' ? '人工确认最终交付' : '人工确认验收结果'
})
const canConfirm = computed(() => {
  const { stage, progress } = props
  return stage.confirmationRequired &&
    ['spec', 'verification', 'delivery'].includes(stage.stage) &&
    (stage.confirmation?.decision !== 'confirm' || stage.confirmation.origin === 'automatic') &&
    ['done', 'skipped'].includes(stage.progress) &&
    stage.validity === 'current' &&
    !!progress.goalVersion &&
    !progress.materialReview
})
const showContent = computed(() =>
  props.stage.confirmationRequired &&
  (props.stage.stage === 'spec' || props.progress.materialReview)
)
const canReject = computed(() => Boolean(props.progress.remoteIssue?.version &&
  props.progress.status !== 'canceled' && props.stage.applicable &&
  ['spec', 'verification', 'delivery'].includes(props.stage.stage) &&
  props.stage.confirmation?.decision !== 'reject'))
const dialogTitle = computed(() => input.value?.decision === 'reject' ? '人工退回' : title.value)
const verificationHint = computed(() => {
  const { stage, progress } = props
  if (!stage.confirmationRequired || stage.confirmation || progress.materialReview) return ''
  if (progress.autoConfirmableStages?.includes(stage.stage)) {
    return '当前证据已满足自动核实条件。'
  }
  if (stage.progress === 'done' || stage.progress === 'skipped') {
    return '需补充或核实当前阶段的证据。'
  }
  return ''
})
let revision = 0
function begin(decision: ConfirmationInput['decision'] = 'confirm') {
  const goalVersion = props.progress.goalVersion
  if (!props.canAct || !goalVersion || (decision === 'confirm' ? !canConfirm.value : !canReject.value)) return
  input.value = {
    specId: props.specId,
    goalVersion,
    stage: props.stage.stage,
    scope: props.progress.goal?.scope ?? '',
    evidenceDigest: props.progress.evidenceDigest,
    source: 'workbench:user-click',
    decision,
    expectedRemoteVersion: props.progress.remoteIssue?.version ?? undefined,
  }
  revision = snapshot.value?.revision ?? 0
  error.value = ''
  reason.value = ''
  open.value = true
}
async function confirm() {
  if (!input.value || !props.canAct || saving.value) return
  const goalVersion = input.value.goalVersion
  const rejecting = input.value.decision === 'reject'
  const round = props.progress.remoteIssue?.round
  error.value = ''
  try {
    const result = await submit({ kind: 'confirmProgress', input: { ...input.value, sharedReason: rejecting ? reason.value : undefined } }, revision)
    open.value = false
    if (props.progress.goalVersion !== goalVersion || props.progress.remoteIssue?.round !== round) {
      emit('saved')
      return
    }
    const remote = result.remoteIssue
    if (round && (remote?.summary?.round !== round || remote.summary.pending || remote.problem)) {
      awaitingRound.value = round
      notice.value = remote?.problem || '工单结果待核对，读回后显示共享状态。'
      confirmed.value = 0
      emit('saved')
      return
    }
    awaitingRound.value = undefined
    notice.value =
      rejecting ? '已读回工单退回决定。' : props.stage.stage === 'spec'
        ? '已记录当前目标规格范围确认。'
        : props.stage.stage === 'delivery'
          ? '已记录用户最终交付确认。'
          : '已记录用户验收确认。'
    confirmed.value++
    emit('saved')
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}
</script>
<template>
  <p v-if="stage.confirmation" class="confirmation-record">
    {{ decisionLabel(stage.confirmation) }}
    · {{ dateLabel(stage.confirmation.recordedAt) }} ·
    {{ stage.confirmation.source }}
  </p>
  <p v-if="notice" v-workbench-arrival="confirmed" role="status" class="confirmation-record">{{ notice }}</p>
  <div v-if="showContent || (canAct && (canConfirm || canReject)) || verificationHint" class="confirmation-actions">
    <Button
      v-if="showContent"
      type="button"
      variant="outline"
      @click="emit('content')"
    >
      {{ progress.materialReview ? '查看待核实材料' : '查看内容与业务确认' }}
    </Button>
    <Button
      v-if="canAct && canConfirm"
      type="button"
      variant="outline"
      :disabled="saving"
      @click="begin()"
    >
      {{ title }}
    </Button>
    <Button v-if="canAct && canReject" type="button" variant="outline" :disabled="saving" @click="begin('reject')">人工退回</Button>
    <span v-if="verificationHint" class="muted">{{ verificationHint }}</span>
  </div>
  <ModalDialog v-model="open" :title="dialogTitle" :busy="saving">
    <form class="form-stack" @submit.prevent="confirm">
      <p>{{ input?.scope }}</p>
      <p>此次确认将绑定当前目标版本和凭证组合，并记录本次用户点击。</p>
      <code class="confirmation-version">{{ input?.goalVersion }}</code>
      <template v-if="input?.decision === 'reject'">
        <label :for="reasonId" class="text-sm font-medium">工单共享原因</label>
        <Textarea :id="reasonId" v-model="reason" maxlength="400" required autofocus :disabled="saving" />
      </template>
      <Alert v-if="error" role="alert" class="notice error">
        {{ error }} 请关闭后重新核对当前依据。
      </Alert>
      <div class="form-actions">
        <Button
          type="button"
          variant="outline"
          :disabled="saving"
          @click="open = false"
        >
          取消
        </Button>
        <Button :disabled="saving || !canAct">
          <LoadingIndicator :active="saving" />
          {{ saving ? '正在提交…' : dialogTitle }}
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
<style scoped>
.confirmation-record {
  margin-top: 12px;
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.confirmation-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 16px;
  font-size: 12px;
}
.confirmation-version {
  font-size: 11px;
  overflow-wrap: anywhere;
}
</style>
