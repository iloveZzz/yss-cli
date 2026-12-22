<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import {
  deliveryCommand, deliveryRequestId, getDeliveryEvidence, getDeliveryRound, prepareAcceptance,
  type AcceptanceDecision, type DeliveryView,
} from '@/services/workbench-delivery'

const props = defineProps<{ task: DeliveryView; requestId?: string | null }>()
const emit = defineEmits<{ refresh: []; done: [] }>()
const frozen = computed(() => props.task.frozen?.version)
const pending = computed(() => props.task.acceptanceRequests?.find(r => r.frozenId === frozen.value?.id &&
  (props.requestId ? r.requestId === props.requestId : r.state !== 'failed')))
const basis = computed(() => props.task.acceptanceBasis)
const ready = computed(() => !!basis.value && basis.value.missing.length === 0 &&
  (!basis.value.reviewRequired || basis.value.reviewClear))
const actionable = computed(() => !!frozen.value && props.task.scope?.revision === frozen.value.revision &&
  !props.task.blocked && !props.task.team && props.task.teamBinding?.mode !== 'teamBound' &&
  !props.task.trash && ['draft', 'review'].includes(props.task.status) &&
  !props.task.receipts?.some(r => r.frozen.id === frozen.value?.id) && (!props.requestId || !!pending.value))
const evidence = computed(() => props.task.evidence?.filter(e => e.current && e.frozenId === frozen.value?.id) ?? [])
const report = computed(() => props.task.rounds.findLast(r => r.readable && !r.withdrawn && r.role === 'review' &&
  r.job?.status === 'completed' && r.frozenId === frozen.value?.id))
const previousReview = computed(() => props.task.reviews?.findLast(r => r.frozenId === frozen.value?.id && r.reportExcerpt))
const reviewJob = computed(() => !pending.value && props.task.currentReport && basis.value?.reviewRequired &&
  !basis.value.reviewClear ? report.value?.job?.id ?? previousReview.value?.jobId : undefined)
const staged = shallowRef<AcceptanceDecision>()
const opinion = ref('')
const message = ref('')
const reportText = ref('')
const proof = ref('')
const busy = ref(false)
const reader = new AbortController()
onScopeDispose(() => reader.abort())

async function run(work: () => Promise<void>) {
  if (busy.value || !actionable.value) return
  busy.value = true
  message.value = ''
  try {
    await work()
  } catch (err) {
    if (!reader.signal.aborted) message.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}
function readEvidence(id: string) {
  proof.value = ''
  void run(async () => {
    const result = await getDeliveryEvidence(props.task.id, id, reader.signal)
    if (result.id === id && result.frozenId === frozen.value?.id &&
      result.basis.frozenDigest === frozen.value.digest) proof.value = result.text
  })
}
function readReview() {
  void run(async () => {
    if (report.value) {
      const data = await getDeliveryRound(props.task.id, report.value.id, reader.signal)
      if (data.job.id === reviewJob.value) reportText.value = data.messages.items.map(row => row.text).join('\n')
    } else reportText.value = previousReview.value?.reportExcerpt || ''
  })
}
function review(clear: boolean) {
  if (!reviewJob.value || !reportText.value || !opinion.value.trim()) return
  void run(async () => {
    await deliveryCommand(props.task.id, { action: 'review', jobId: reviewJob.value, frozenId: frozen.value?.id,
      clear, basis: opinion.value.trim(), version: props.task.version })
    emit('refresh')
  })
}
function stage(passed: boolean) {
  if (!frozen.value || !opinion.value.trim() || (passed && !ready.value)) return
  staged.value = { requestId: deliveryRequestId(), specId: props.task.source.specId, frozenId: frozen.value.id,
    passed, reason: opinion.value.trim() }
}
function decide(input: AcceptanceDecision) {
  const { requestId, specId, frozenId, passed, reason } = input
  if (frozenId !== frozen.value?.id || (passed && !ready.value)) return
  const { id, version } = props.task
  void run(async () => {
    const fields = { requestId, specId, frozenId, passed, reason }
    const result = await prepareAcceptance(id, fields)
    if (reader.signal.aborted) return
    if (result.state !== 'prepared' || props.task.version !== version || frozen.value?.id !== frozenId) {
      emit('refresh')
      return
    }
    await deliveryCommand(id, { action: 'decide', version, ...fields })
    emit('done')
  })
}
</script>

<template>
  <div class="grid min-w-0 gap-3">
    <p v-if="!actionable">待办已变化，请刷新总览。</p>
    <template v-else>
      <p class="text-xs text-muted-foreground">{{ task.source.title }} · 当前候选 {{ frozen?.digest.slice(0, 12) }}</p>
      <ul class="grid gap-1">
        <li v-for="item in task.scope?.items" :key="item.id">
          {{ item.id }} · {{ item.text }}
          <span class="text-muted-foreground">{{ basis?.missing.find(m => m.id === item.id)?.reason }}</span>
          <Button v-for="e in evidence.filter(row => row.input.itemId === item.id && row.basisAvailable)" :key="e.id"
            variant="link" size="sm" :disabled="busy" @click="readEvidence(e.id)">查看依据</Button>
        </li>
      </ul>
      <pre v-if="proof" class="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">{{ proof }}</pre>
      <template v-if="pending || staged">
        <p>{{ (pending || staged)?.passed ? '通过' : '退回' }} · {{ (pending || staged)?.reason }}</p>
        <Button v-if="pending && pending.state !== 'prepared'" :disabled="busy" @click="emit('refresh')">核对原请求</Button>
        <div v-else class="flex gap-2">
          <Button :disabled="busy || ((pending || staged)?.passed && !ready)" @click="decide((pending || staged)!)">确认提交验收意见</Button>
          <Button v-if="!pending" variant="outline" :disabled="busy" @click="staged = undefined">返回修改</Button>
        </div>
      </template>
      <template v-else>
        <Button v-if="reviewJob" variant="outline" :disabled="busy" @click="readReview">核对原复核报告</Button>
        <pre v-if="reportText" class="max-h-52 overflow-auto whitespace-pre-wrap text-xs">{{ reportText }}</pre>
        <label>{{ reviewJob ? '复核意见' : '验收意见' }}<textarea v-model="opinion" rows="3" maxlength="8192" class="mt-1 block w-full rounded border p-2" /></label>
        <div v-if="reviewJob" class="flex gap-2">
          <Button :disabled="busy || !reportText || !opinion.trim()" @click="review(true)">确认无阻塞</Button>
          <Button variant="outline" :disabled="busy || !reportText || !opinion.trim()" @click="review(false)">仍有阻塞</Button>
        </div>
        <div v-else class="flex gap-2">
          <Button :disabled="busy || !ready || !opinion.trim()" @click="stage(true)">通过验收</Button>
          <Button variant="outline" :disabled="busy || !opinion.trim()" @click="stage(false)">退回并记录意见</Button>
        </div>
      </template>
    </template>
    <p v-if="message" role="alert" class="text-destructive">{{ message }}</p>
    <Button v-if="message" :disabled="busy" variant="outline" @click="emit('refresh')">核对最新结果</Button>
  </div>
</template>
