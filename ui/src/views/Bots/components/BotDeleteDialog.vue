<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import type { Assistant, Channel, ConversationSummary } from '@/services/workbench-bots'

export type BotDeleteTarget =
  | { kind: 'assistant'; assistant: Assistant; name: string }
  | { kind: 'session'; session: ConversationSummary; name: string }
  | { kind: 'channel'; channel: Channel; name: string; version: number; forceRevision?: string }

const props = defineProps<{
  target?: BotDeleteTarget
  kindLabel: string
  operation: boolean
  deleteError: string
  needsReconnect: boolean
  reconnectMessage: string
  canCleanupDelegations?: boolean
}>()

const { displayed: deletion, release } = useDialogSnapshot(() => props.target && {
  target: props.target, kindLabel: props.kindLabel, needsReconnect: props.needsReconnect,
})
const cleanupDelegations = defineModel<boolean>('cleanupDelegations', { default: false })
const abandonPending = ref(false)
const forceRequired = computed(() => props.target?.kind === 'channel' && !!props.target.forceRevision)
watch(() => props.target, () => { abandonPending.value = false })

const emit = defineEmits<{
  close: []
  confirm: [abandonPending: boolean]
  returnFocus: [event: Event]
}>()
</script>

<template>
  <Dialog :open="!!target" @update:open="!$event && emit('close')">
    <DialogContent
      v-if="deletion"
      class="bot-dialog bot-dialog-compact"
      :show-close-button="false"
      @interact-outside.prevent
      @escape-key-down="event => { if (operation) event.preventDefault() }"
      @close-auto-focus="release(); emit('returnFocus', $event)"
    >
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span class="bot-dialog-icon" data-danger="true" aria-hidden="true"><Trash2 :size="16" /></span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">删除{{ deletion.kindLabel }}？</DialogTitle>
            <DialogDescription class="bot-dialog-description break-words">
              <template v-if="deletion.target.kind === 'session'">「{{ deletion.target.name }}」的消息、草稿和工作台执行记录将永久删除。关联的跨 Bot 委派调用树记录默认保留（标示来源已删除）。</template>
              <template v-else-if="deletion.target.kind === 'channel'">「{{ deletion.target.name }}」及其全部话题、草稿和工作台执行记录将永久删除。成员助手及其独立话题保留。</template>
              <template v-else>「{{ deletion.target.name }}」的设置、记忆、话题、草稿和话题执行记录将从工作台删除，无法恢复。频道历史仍可回看。</template>
              工程文件和本机宿主上下文文件保留。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div v-if="deletion.target.kind === 'session' && canCleanupDelegations" class="bot-dialog-body pb-0">
        <label class="flex items-start gap-2 rounded-md border border-border/80 bg-muted/30 p-2.5 text-xs">
          <Checkbox
            :model-value="cleanupDelegations"
            :disabled="operation"
            @update:model-value="cleanupDelegations = Boolean($event)"
          />
          <span class="leading-relaxed">
            同时永久清理该会话关联的整棵跨 Bot 委派记录及隔离会话（不可恢复）
          </span>
        </label>
      </div>
      <div v-if="deleteError || deletion.needsReconnect || forceRequired" class="bot-dialog-body grid gap-3">
        <p v-if="deleteError || deletion.needsReconnect" class="bot-notice" role="alert">{{ deleteError || reconnectMessage }}</p>
        <label v-if="forceRequired" class="flex cursor-pointer items-start gap-2 text-sm leading-5">
          <Checkbox v-model="abandonPending" class="mt-0.5" :disabled="operation" />
          <span>我确认放弃该频道的全部待办，删除后无法恢复</span>
        </label>
      </div>
      <DialogFooter class="bot-dialog-footer">
        <Button type="button" variant="outline" autofocus :disabled="operation" @click="emit('close')">取消</Button>
        <Button type="button" variant="destructive"
          :disabled="operation || deletion.needsReconnect || (forceRequired && !abandonPending)"
          @click="emit('confirm', abandonPending)">
          {{ operation ? '正在删除…' : forceRequired ? '强制删除频道' : '删除' + deletion.kindLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
