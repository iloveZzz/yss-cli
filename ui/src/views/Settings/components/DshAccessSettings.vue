<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { apiRequest, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { ensureNodeSession, nodeSession } from '@/services/workbench-session-info'

const busy = shallowRef(false)
const error = shallowRef('')
const access = computed(() => nodeSession.value?.dshAccess)
const enabled = computed(() => dshWorkbenchView.value ? !dshReadOnlyView.value : !!access.value?.enabled)
useEventListener(window, 'focus', () => {
  if (!busy.value && !dshWorkbenchView.value) void ensureNodeSession(true)
})
async function setAccess(value: boolean) {
  if (busy.value || dshWorkbenchView.value || !access.value?.supported) return
  busy.value = true
  error.value = ''
  try {
    const reply = await apiRequest<{ enabled: boolean }>('/api/settings/dsh-access', {
      method: 'POST', body: { enabled: value }, trackIntent: false,
    })
    if (nodeSession.value) nodeSession.value = { ...nodeSession.value, dshAccess: { enabled: reply.enabled, supported: true } }
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Card v-if="dshWorkbenchView || access" class="platform-section gap-2 p-4 shadow-none">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-semibold">DSH 插件访问</h2>
      <Badge variant="outline">{{ enabled ? '已授权' : '仅查阅' }}</Badge>
      <Button v-if="!dshWorkbenchView && access?.supported" size="sm" class="ms-auto"
        :variant="enabled ? 'outline' : 'default'" :disabled="busy" @click="setAccess(!enabled)">
        {{ enabled ? '撤销授权' : '授权本次运行' }}
      </Button>
    </div>
    <p v-if="dshWorkbenchView" class="text-sm text-muted-foreground">
      任务仅使用 DeepSeek Harness。{{ enabled ? '可发起助手任务，修改建议需核对差异后确认。' : '如需发起任务，请在 YSS 桌面「本机设置 → 本机与诊断」授权，然后重新连接。' }}
    </p>
    <p v-else-if="!access?.supported" class="text-sm text-muted-foreground">当前平台仅支持查阅。</p>
    <div v-else class="space-y-1 text-sm text-muted-foreground">
      <p>授权后，本机连接此服务的 YSS 插件可管理工程、发起 DSH 任务和提交修改。原生会话中的修改建议须经确认才会写入。</p>
      <p>授权变更后请在 DSH 中重新连接。重启服务后恢复仅查阅，已受理的任务可在执行记录中停止。</p>
    </div>
    <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
  </Card>
</template>
