<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Assistant, Channel, ConversationSummary } from '@/services/workbench-bots'

export type BotDeleteTarget =
  | { kind: 'assistant'; assistant: Assistant; name: string }
  | { kind: 'session'; session: ConversationSummary; name: string }
  | { kind: 'channel'; channel: Channel; name: string; version: number }

defineProps<{
  target?: BotDeleteTarget
  kindLabel: string
  operation: boolean
  deleteError: string
  needsReconnect: boolean
  reconnectMessage: string
  canCleanupDelegations?: boolean
}>()

const cleanupDelegations = defineModel<boolean>('cleanupDelegations', { default: false })

const emit = defineEmits<{
  close: []
  confirm: []
  returnFocus: [event: Event]
}>()
</script>

<template>
  <Dialog :open="!!target" @update:open="!$event && emit('close')">
    <DialogContent
      v-if="target"
      class="bot-dialog bot-dialog-compact"
      :show-close-button="false"
      @interact-outside.prevent
      @escape-key-down="event => { if (operation) event.preventDefault() }"
      @close-auto-focus="emit('returnFocus', $event)"
    >
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span class="bot-dialog-icon" data-danger="true" aria-hidden="true"><Trash2 :size="16" /></span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">删除{{ kindLabel }}？</DialogTitle>
            <DialogDescription class="bot-dialog-description break-words">
              <template v-if="target.kind === 'session'">「{{ target.name }}」的消息、草稿和工作台执行记录将永久删除。关联的跨 Bot 委派调用树记录默认保留（标示来源已删除）。</template>
              <template v-else-if="target.kind === 'channel'">「{{ target.name }}」及其全部话题、草稿和工作台执行记录将永久删除。成员助手及其独立话题保留。</template>
              <template v-else>「{{ target.name }}」的设置、记忆、话题、草稿和话题执行记录将从工作台删除，无法恢复。频道历史仍可回看。</template>
              工程文件和本机宿主上下文文件保留。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div v-if="target.kind === 'session' && canCleanupDelegations" class="bot-dialog-body pb-0">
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
      <div v-if="deleteError || needsReconnect" class="bot-dialog-body">
        <p class="bot-notice" role="alert">{{ deleteError || reconnectMessage }}</p>
      </div>
      <DialogFooter class="bot-dialog-footer">
        <Button type="button" variant="outline" autofocus :disabled="operation" @click="emit('close')">取消</Button>
        <Button type="button" variant="destructive" :disabled="operation || needsReconnect" @click="emit('confirm')">
          {{ operation ? '正在删除…' : '删除' + kindLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
