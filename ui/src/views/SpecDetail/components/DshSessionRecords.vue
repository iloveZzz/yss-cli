<script setup lang="ts">
import { ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiRequest, errorMessage } from '@/services/workbench'

interface Session {
  sessionId: string
  specDigest: string
  status: string
  mode: 'proposal' | 'readOnly' | 'edit'
  updatedAt: string
}
const labels: Record<string, string> = {
  generating: '生成中', proposed: '待确认', applying: '写入中', recoveryRequired: '待核对',
  completed: '已完成', failed: '失败', canceled: '已取消', stopped: '已停止',
}
const modes = { proposal: '修改建议', readOnly: '只读核对', edit: '文件写入' }
const props = defineProps<{ specId: string }>()
const opened = ref(false)
const busy = ref(false)
const notice = ref('')
const history = ref<{ items: Session[]; truncated: boolean }>()

async function show() {
  opened.value = true
  if (busy.value) return
  busy.value = true
  notice.value = ''
  history.value = undefined
  try {
    const query = new URLSearchParams({ specId: props.specId, summary: '1' })
    history.value = await apiRequest('/api/dsh-view/runs?' + query)
  } catch (cause) {
    notice.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
async function resume(sessionId: string) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    await apiRequest('/api/dsh-view/handoff', { body: { specId: props.specId, sessionId }, trackIntent: false })
    opened.value = false
  } catch (cause) {
    notice.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
defineExpose({ show })
</script>

<template>
  <Dialog v-model:open="opened">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>DSH 会话记录</DialogTitle>
        <DialogDescription>每个原生会话显示最近一条回执。打开原会话不会重新发送请求。</DialogDescription>
      </DialogHeader>
      <p v-if="notice" role="alert" class="text-destructive">{{ notice }}</p>
      <p v-if="busy" role="status">正在核对会话…</p>
      <p v-else-if="history && !history.items.length" class="text-sm text-muted-foreground">暂无核对或修改记录。可从“在 DSH 中核对”打开草稿。</p>
      <ul v-if="history?.items.length" class="max-h-[55vh] divide-y overflow-auto">
        <li v-for="record in history.items" :key="record.sessionId" class="flex items-center gap-3 py-2">
          <div class="min-w-0 grow text-sm">
            <p class="font-medium">{{ modes[record.mode] }} · {{ labels[record.status] || record.status }}</p>
            <p class="text-xs text-muted-foreground">
              {{ new Date(record.updatedAt).toLocaleString() }}
              · 版本 <code :title="record.specDigest">{{ record.specDigest?.slice(0, 10) }}</code>
            </p>
          </div>
          <Button size="sm" variant="outline" :disabled="busy" @click="resume(record.sessionId)">打开原会话</Button>
        </li>
      </ul>
      <p v-if="history?.truncated" class="text-xs text-muted-foreground">仅显示最近 20 条回执涉及的会话。</p>
    </DialogContent>
  </Dialog>
</template>
