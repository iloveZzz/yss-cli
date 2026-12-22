<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { apiRequest, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { getJob, type JobRecord } from '@/services/workbench-platform'
import type { BotOverviewItem } from '@/services/workbench-bots'
import {
  getMandateDetail, getUnifiedQueue, resolveMandateSuspension, revokeMandate, runQueueCommand, verifyQueueClosure,
  type StoredMandate, type StoredQueueItem,
} from '@/services/workbench-autonomy'
import { deliveryCommand, deliveryRequestId, getDelivery, reconcileDelivery, type DeliveryView } from '@/services/workbench-delivery'
import CrossRepositoryTasks from './CrossRepositoryTasks.vue'
import DeliveryReviews from './DeliveryReviews.vue'
import PendingAcceptance from './PendingAcceptance.vue'

const props = defineProps<{
  item?: BotOverviewItem
  recoveryId: string
  readOnly: boolean
  projects: { id: string; name: string }[]
}>()
const emit = defineEmits<{ refresh: []; done: [] }>()
const target = computed(() => props.item?.target.kind === 'engineering' ? props.item.target : undefined)
const busy = ref(false)
const failure = ref('')
const queue = shallowRef<StoredQueueItem>()
const mandate = shallowRef<StoredMandate>()
const task = shallowRef<DeliveryView>()
const recovery = shallowRef<JobRecord>()
const confirmed = ref(false)
const reason = ref('')
const requestId = deliveryRequestId()
const reader = new AbortController()
onScopeDispose(() => reader.abort())
const canRecover = computed(() => !!recovery.value && confirmed.value && !!reason.value.trim() && !dshWorkbenchView.value)
const legacy = computed(() => queue.value?.kind === 'botMandate' || queue.value?.ref.deliveryId || queue.value?.ref.mandateId)
const outstanding = computed(() => task.value?.rounds.filter(row => row.readable && !row.settledLocallyAt &&
  !row.withdrawn && (!target.value?.requestId || target.value.requestId === row.requestId)) ?? [])
const isDecision = computed(() => ['ready_accept', 'accept_pending'].includes(props.item?.stateCode ?? ''))

async function load() {
  const t = target.value
  const { signal } = reader
  if (props.readOnly || t?.source) return
  busy.value = true
  failure.value = ''
  try {
    if (props.recoveryId && !dshWorkbenchView.value) {
      const result = await getJob(props.recoveryId, signal)
      if (result.id !== props.recoveryId || result.status !== 'recoveryRequired') throw new Error('当前无需核对中断状态。')
      recovery.value = result
    } else if (t) {
      if (t.queueItemId) {
        const row = (await getUnifiedQueue(false, signal)).items.find(q => q.id === t.queueItemId)
        if (!row || (t.deliveryId && row.ref.deliveryId !== t.deliveryId) ||
          (t.mandateId && row.ref.mandateId !== t.mandateId)) throw new Error('队列归属已变化，请刷新总览。')
        queue.value = row
      }
      if (t.mandateId && !isDecision.value) {
        const result = await getMandateDetail(t.mandateId, signal)
        if (result.mandate.deliveryId !== t.deliveryId || result.mandate.id !== t.mandateId ||
          (queue.value && (result.mandate.queueItemId !== queue.value.id ||
          result.mandate.revisionNo !== queue.value.ref.mandateRevision))) throw new Error('原授权版本不一致。')
        mandate.value = result.mandate
      }
      if (t.deliveryId) {
        const result = await getDelivery(t.deliveryId, t.specId, signal)
        if (result.trash || result.id !== t.deliveryId || result.source.specId !== t.specId ||
          (isDecision.value && (!t.frozenId || result.frozen?.version.id !== t.frozenId))) throw new Error('待办版本已变化，请刷新总览。')
        task.value = result
        const job = outstanding.value.find(r => r.job?.status === 'recoveryRequired')?.job
        if (job && !dshWorkbenchView.value) {
          const result = await getJob(job.id, signal)
          if (result.status === 'recoveryRequired') recovery.value = result
        }
      }
    }
  } catch (error) {
    if (!signal.aborted) failure.value = errorMessage(error)
  } finally {
    busy.value = false
  }
}
onMounted(load)

async function submit(action: () => Promise<unknown>) {
  if (busy.value || props.readOnly) return
  busy.value = true
  failure.value = ''
  try {
    await action()
    if (!reader.signal.aborted) emit('done')
  } catch (error) {
    if (!reader.signal.aborted) {
      failure.value = errorMessage(error)
      emit('refresh')
    }
  } finally {
    busy.value = false
  }
}
function resolveRecovery() {
  const job = recovery.value
  if (!job || !canRecover.value) return
  void submit(() => apiRequest('/api/jobs/' + encodeURIComponent(job.id) + '/resolve-recovery', {
    body: { requestId, status: 'interrupted', reason: reason.value.trim(), confirmedNoActiveProcess: true },
    trackIntent: false, retryUncertain: false,
  }))
}
function handleQueue(action: 'verify' | 'resume' | 'terminate') {
  const item = queue.value
  if (!item || (action === 'resume' && legacy.value)) return
  void submit(() => action === 'verify' ? verifyQueueClosure(item.id, item.version)
    : runQueueCommand(item.id, { action, version: item.version }))
}
function handleMandate(action: 'revoke' | 'manual_handoff' | 'cancel') {
  const m = mandate.value
  if (!m) return
  void submit(() => action === 'revoke' ? revokeMandate(m.id, m.version)
    : resolveMandateSuspension(m.id, { action, version: m.version }))
}
function checkRound(id: string, stop: boolean) {
  const current = task.value
  if (current && outstanding.value.some(row => row.requestId === id)) {
    void submit(() => reconcileDelivery(current.id, id, stop))
  }
}
function cancelTask() {
  const current = task.value
  if (current?.status === 'canceling') void submit(() => deliveryCommand(current.id, { action: 'cancel', version: current.version }))
}
</script>

<template>
  <div class="grid min-w-0 gap-3 break-words text-sm">
    <p v-if="item?.description" class="text-muted-foreground">{{ item.description }}</p>
    <p v-if="failure" role="alert" class="text-destructive">{{ failure }}</p>
    <CrossRepositoryTasks v-else-if="target?.source?.kind === 'coordinator'" :focus-id="target.source.id" :projects="projects"
      :read-only="readOnly" @refresh-overview="emit('refresh')" />
    <DeliveryReviews v-else-if="target?.source?.kind === 'review'" :focus-id="target.source.id" :projects="projects"
      :spec-id="target.specId" :read-only="readOnly" @refresh-overview="emit('refresh')" />
    <p v-else-if="readOnly">当前只读，请在有权限的工作台核对。</p>
    <p v-else-if="busy" role="status">正在核对…</p>
    <template v-else-if="recovery">
      <p>{{ recovery.title }} · {{ recovery.error?.message }}</p>
      <label class="flex gap-2"><input v-model="confirmed" type="checkbox" />已核实相关进程全部退出</label>
      <label>核对依据<textarea v-model="reason" class="block w-full rounded border p-2" rows="2" /></label>
      <Button :disabled="!canRecover" @click="resolveRecovery">确认已中断</Button>
    </template>
    <PendingAcceptance v-else-if="isDecision && task" :task="task" :request-id="target?.requestId"
      @refresh="emit('refresh'); load()" @done="emit('done')" />
    <template v-else>
      <div v-if="queue" class="flex flex-wrap gap-2">
        <Button v-if="!queue.closureVerified && ['paused','revoking_paused','revoking'].includes(queue.status)"
          variant="outline" @click="handleQueue('verify')">核实进程已退出</Button>
        <template v-if="queue.closureVerified && ['paused','revoking_paused','queued'].includes(queue.status)">
          <Button v-if="!legacy && queue.status === 'paused'" @click="handleQueue('resume')">恢复排队</Button>
          <Button variant="outline" @click="handleQueue('terminate')">结束排队</Button>
        </template>
      </div>
      <div v-if="mandate" class="flex flex-wrap gap-2">
        <template v-if="mandate.status === 'suspended'">
          <Button @click="handleMandate('manual_handoff')">转人工接管</Button>
          <Button variant="outline" @click="handleMandate('cancel')">取消委托</Button>
        </template>
        <Button v-else-if="['running','auto_review'].includes(mandate.status)" variant="destructive" @click="handleMandate('revoke')">停止并撤销授权</Button>
      </div>
      <template v-for="row in outstanding" :key="row.requestId">
        <div class="flex flex-wrap gap-2">
          <Button variant="outline" @click="checkRound(row.requestId, false)">核对原请求</Button>
          <Button v-if="!row.stopRequested && row.job" variant="destructive" @click="checkRound(row.requestId, true)">停止本轮</Button>
        </div>
      </template>
      <Button v-if="task?.status === 'canceling'" @click="cancelTask">核对取消结果</Button>
    </template>
  </div>
</template>
