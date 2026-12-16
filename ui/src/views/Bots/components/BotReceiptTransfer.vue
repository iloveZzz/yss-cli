<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { previewReceiptTransfer, type ChannelMatter, type MatterCommand, type ReceiptTransfer, type TransferPreview } from '@/services/workbench-matters'

const props = defineProps<{
  item: ChannelMatter
  receipt: ChannelMatter['receipts'][number]
  member: (id: string) => string
  submit: (command: MatterCommand) => Promise<ChannelMatter>
  live: boolean
  busy: boolean
}>()
const choices = [
  ['summary', '结果摘要'], ['files', '变更文件清单'], ['verification', '验证证据'], ['diff', '成果差异'],
] as const
const result = { pending: '待接收', unknown: '投递待核对', accepted: '已接收', processed: '已处理', aborted: '已中止' }
const eligible = computed(() => props.live && ['pending', 'unknown', 'accepted'].includes(props.receipt.status) &&
  (props.receipt.recipientBlocked || !!props.receipt.reason || props.receipt.status === 'unknown'))
const panel = shallowRef<TransferPreview>()
const recipient = ref('')
const parts = ref<ReceiptTransfer['parts']>(['summary'])
const error = ref('')
const loading = ref(false)
const version = ref(0)
const disabled = computed(() => props.busy || loading.value)
function reset() {
  recipient.value = ''
  parts.value = ['summary']
  panel.value = undefined
  error.value = ''
}
watch([recipient, () => parts.value.join(',')], () => {
  if (panel.value) panel.value = { recipients: panel.value.recipients }
  error.value = ''
})
async function preview() {
  const m = props.item
  loading.value = true
  error.value = ''
  try {
    version.value = m.version
    panel.value = await previewReceiptTransfer(m.conversationId, {
      matterId: m.id, batchId: props.receipt.batchId, parts: parts.value, recipientId: recipient.value || undefined,
    })
  } catch (cause) {
    error.value = errorMessage(cause)
    if (panel.value) panel.value = { recipients: panel.value.recipients }
  } finally { loading.value = false }
}
async function confirm() {
  const digest = panel.value?.digest
  if (!digest || version.value !== props.item.version || !recipient.value) return
  loading.value = true
  error.value = ''
  try {
    await props.submit({
      action: 'transferReceipt', requestId: crypto.randomUUID(), matterId: props.item.id, version: version.value,
      batchId: props.receipt.batchId, recipientId: recipient.value, parts: [...parts.value], digest,
    })
    reset()
  } catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
}
</script>

<template>
  <section v-if="receipt.transfers?.length || eligible" class="grid gap-2 rounded-md border p-2 text-xs" aria-label="回执转交">
    <div class="flex flex-wrap items-center gap-2">
      <strong>批次 {{ receipt.batchId.slice(0, 8) }} · 原接收人 {{ member(receipt.recipientId) }}</strong>
      <Button v-if="eligible && !panel" type="button" size="xs" variant="outline" :disabled="disabled" @click="preview">转交回执</Button>
    </div>
    <p v-if="receipt.reason" class="text-muted-foreground">{{ receipt.reason }}</p>
    <details v-for="entry in receipt.transfers" :key="entry.requestId">
      <summary>已转交 {{ member(entry.recipientId) }} · {{ result[entry.result] }}</summary>
      <p>{{ entry.authorizedBy }} · {{ new Date(entry.at).toLocaleString() }}</p>
      <p>{{ choices.filter(([key]) => entry.parts.includes(key)).map(([,label]) => label).join('、') }}</p>
      <p class="break-all">内容摘要 {{ entry.digest }}</p>
    </details>
    <template v-if="eligible && panel">
      <p>只发送下方核对过的材料。接收人仅能处理本批回执，不能读取会话历史、记忆或工程，也不能写入或派工。</p>
      <fieldset class="grid gap-1" :disabled="disabled">
        <legend class="mb-1 font-medium">选择接收人</legend>
        <p v-if="!panel.recipients.length">暂无符合条件的其他频道成员。</p>
        <label v-for="row in panel.recipients" :key="row.id" class="flex items-center gap-2">
          <input v-model="recipient" type="radio" :name="'transfer-' + receipt.batchId" :value="row.id" />
          <span class="break-all">{{ member(row.id) }} · {{ row.service }}</span>
        </label>
      </fieldset>
      <fieldset v-if="recipient" class="flex flex-wrap gap-2" :disabled="disabled">
        <legend class="mb-1 font-medium">选择共享材料</legend>
        <label v-for="[key,label] in choices" :key="key" class="flex items-center gap-1">
          <input v-model="parts" type="checkbox" :value="key" />{{ label }}
        </label>
      </fieldset>
      <pre v-if="panel.brief" class="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2">{{ panel.brief }}</pre>
      <p v-if="version !== item.version" role="status">原事项已有更新，请重新核对。</p>
      <div class="flex justify-end gap-2">
        <Button type="button" size="xs" variant="outline" :disabled="loading" @click="reset">取消</Button>
        <Button v-if="!panel.digest || version !== item.version" type="button" size="xs" :disabled="disabled || !recipient || !parts.length" @click="preview">核对共享材料</Button>
        <Button v-else type="button" size="xs" :disabled="disabled" @click="confirm">确认转交本批回执</Button>
      </div>
    </template>
    <p v-if="loading" role="status">正在核对回执…</p>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
  </section>
</template>
