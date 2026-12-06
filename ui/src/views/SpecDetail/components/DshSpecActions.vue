<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, toRef, watch } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Button } from '@/components/ui/button'
import { apiRequest, errorMessage } from '@/services/workbench'

interface Receipt {
  id: string
  sessionId?: string | null
  host?: string | null
  status: string
  specDigest?: string
  checkout?: { branch: string | null; head: string }
  writes: { items: { eventId: number | string; path: string; before?: string; after?: string }[] }
}

const props = defineProps<{ specId: string; canContinue: boolean; actionsInToolbar: boolean }>()
const sending = ref(false)
const message = ref('')
const failed = ref(false)
const showHistory = ref(false)
const loadingHistory = ref(false)
const historyError = ref('')
const receipts = shallowRef<Receipt[]>([])
const lifetime = new AbortController()
onBeforeUnmount(() => lifetime.abort())

async function handoff(sessionId?: string) {
  if (sending.value || (!sessionId && !props.canContinue)) return
  sending.value = true
  failed.value = false
  message.value = ''
  try {
    await apiRequest('/api/dsh-view/handoff', { body: { specId: props.specId, sessionId }, signal: lifetime.signal })
    showHistory.value = false
    message.value = '已交给 DSH 核对工程与原生会话。'
  } catch (error) {
    failed.value = true
    message.value = errorMessage(error)
  } finally {
    sending.value = false
  }
}

async function readHistory(open = true) {
  if (open) showHistory.value = true
  if (loadingHistory.value) return
  loadingHistory.value = true
  historyError.value = ''
  try {
    const result = await apiRequest<{ items: Receipt[] }>('/api/dsh-view/runs', {
      body: { specId: props.specId }, signal: lifetime.signal
    })
    receipts.value = result.items
  } catch (error) {
    receipts.value = []
    historyError.value = errorMessage(error)
  } finally {
    loadingHistory.value = false
  }
}
watch(() => props.actionsInToolbar, (visible) => {
  if (visible) void readHistory(false)
}, { immediate: true })
defineExpose({
  specId: toRef(props, 'specId'),
  handoff, readHistory, sending, hasReceipts: () => receipts.value.length > 0 || !!historyError.value
})

const statuses: Record<string, string> = {
  completed: '已完成', stopped: '已停止', recoveryRequired: '结果待核对',
  generating: '生成建议中', proposed: '建议待确认', canceled: '已取消', failed: '失败',
  running: '进行中', queued: '排队中', interrupted: '已中断', waitingInput: '等待答复'
}
const sources: Record<string, string> = { 'dsh-desktop': 'DSH', 'yss-cli': '独立 CLI', dsh: 'DSH ACP', pi: 'Pi', grok: 'Grok' }

function originalDshSession(receipt: Receipt) {
  const sessionId = receipt.sessionId
  if (sessionId?.startsWith('yss-local-draft-' + props.specId + '-')) return sessionId
}
</script>

<template>
  <template v-if="!actionsInToolbar">
    <Button variant="outline" :disabled="sending || !canContinue" @click="handoff()">在 DSH 中继续</Button>
    <Button variant="outline" @click="readHistory()">执行回执</Button>
  </template>
  <span v-if="message" :role="failed ? 'alert' : 'status'">{{ message }}</span>
  <ModalDialog v-model="showHistory" title="执行回执" :busy="sending">
    <template #actions>
      <Button variant="ghost" :disabled="loadingHistory" @click="readHistory()">刷新回执</Button>
    </template>
    <p v-if="loadingHistory" role="status">正在读取原轮回执。</p>
    <p v-else-if="historyError" role="alert">{{ historyError }}</p>
    <p v-else-if="!receipts.length">此 Spec 暂无办理回执。</p>
    <details v-for="receipt in receipts" :key="receipt.id">
      <summary>{{ statuses[receipt.status] ?? receipt.status }} · <code>{{ receipt.id }}</code></summary>
      <p>来源 {{ receipt.host ? sources[receipt.host] ?? receipt.host : 'YSS 工作台' }}</p>
      <p v-if="receipt.sessionId">原会话 <code>{{ receipt.sessionId }}</code></p>
      <p v-if="receipt.specDigest">采用版本 <code>{{ receipt.specDigest }}</code></p>
      <p v-if="receipt.checkout">当时检出 {{ receipt.checkout.branch ?? '分离 HEAD' }} · <code>{{ receipt.checkout.head }}</code></p>
      <Button v-if="originalDshSession(receipt)" variant="outline" :disabled="sending"
        @click="handoff(originalDshSession(receipt))">打开原会话</Button>
      <p v-if="failed && message" role="alert">{{ message }}</p>
      <p v-if="!receipt.writes.items.length">该轮暂无写入回执。</p>
      <details v-for="write in receipt.writes.items" :key="write.eventId">
        <summary>文件 {{ write.path }} · 回执 {{ write.eventId }}</summary>
        <h3>写入前</h3><pre>{{ write.before }}</pre>
        <h3>写入后</h3><pre>{{ write.after }}</pre>
      </details>
    </details>
  </ModalDialog>
</template>
