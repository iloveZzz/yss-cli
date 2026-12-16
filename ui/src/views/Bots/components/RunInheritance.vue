<script setup lang="ts">
import type { RunChoices, RunField } from '@yss/protocol/contracts/bot-run-inheritance'
import { botPermissionLabels, type BotCatalog, type BotConversation, type BotRuntime } from '@/services/workbench-bots'
import { Button } from '@/components/ui/button'
import { computed } from 'vue'

const props = defineProps<{
  conversation: BotConversation
  projects: BotCatalog['projects']
  choices: RunChoices
  disabled: boolean
}>()
const emit = defineEmits<{ choose: [field: RunField, choice: 'follow' | 'keep'] }>()
const plan = computed(() => props.conversation.inheritance!)
const fields = computed(() => [...plan.value.pending, ...plan.value.overrides])
const labels: Record<RunField, string> = {
  project: '绑定项目', runtime: '宿主与模型', thinkingLevel: '思考强度', permission: '访问权限',
  sandboxMode: '安全沙箱', level: '桌面与浏览器控制', allowedNativeApps: '允许的应用',
  allowProjectPrototypePreview: '工程原型预览', browserProfileMode: '浏览器连接模式', browserProfileName: '浏览器档案',
}
function runtimeName(value?: BotRuntime | null) {
  return value ? [value.host, value.model?.provider, value.model?.id].filter(Boolean).join(' / ') : '未设置'
}
function summary(field: RunField, inherited: boolean) {
  const d = plan.value.defaults
  const c = props.conversation
  const gui = inherited ? d.guiControl : c.guiControl
  const runtime = inherited ? d.runtime : c.runtime
  switch (field) {
    case 'project': {
      const id = inherited ? d.project : c.checkout?.projectId ?? c.unavailableProject?.id
      return id ? props.projects.find(p => p.id === id)?.name ?? id : '独立范围'
    }
    case 'runtime': return runtimeName(runtime)
    case 'thinkingLevel': return runtime?.thinkingLevel ?? '默认'
    case 'permission': return botPermissionLabels[inherited ? d.permission : c.permission ?? d.permission]
    case 'sandboxMode': return (inherited ? d.sandboxMode : c.sandboxMode) === 'required' ? '开启' : '关闭'
    case 'level': return gui?.level ?? '关闭'
    case 'allowedNativeApps': return gui?.allowedNativeApps.map(a => a.label || a.appId).join('、') || '无'
    case 'allowProjectPrototypePreview': return gui?.allowProjectPrototypePreview ? '开启' : '关闭'
    case 'browserProfileName': return gui?.browserProfileName || '默认'
    case 'browserProfileMode': return gui?.browserProfileMode === 'attach_chrome' ? '本机 Chrome'
      : gui?.browserProfileMode === 'isolated_new' ? '每次全新无痕' : '持久化档案'
  }
}
</script>

<template>
  <section v-if="fields.length" class="grid gap-2 rounded-lg border bg-muted/30 p-3 text-xs" aria-label="话题设置来源">
    <p class="font-medium">{{ plan.pending.length ? '请逐项核对与助手设置的差异' : '本话题单独设置' }}</p>
    <div v-for="field in fields" :key="field" class="flex flex-wrap items-center gap-2">
      <div class="min-w-0 flex-1 basis-44 break-words">
        <strong>{{ labels[field] }}</strong>
        <div class="text-muted-foreground">本话题 · {{ summary(field, false) }}　助手 · {{ summary(field, true) }}</div>
      </div>
      <div class="flex gap-1" role="group" :aria-label="labels[field]">
        <Button v-for="choice in (['keep','follow'] as const)" :key="choice" type="button" size="sm"
          :disabled="disabled" :aria-pressed="choices[field] === choice"
          :variant="choices[field] === choice ? 'default' : 'outline'" class="h-7 px-2 text-xs"
          @click="emit('choose',field,choice)">
          {{ choice === 'keep' ? '保留本话题' : '跟随助手' }}
        </Button>
      </div>
    </div>
  </section>
</template>
