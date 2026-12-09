<script setup lang="ts">
import { shallowRef } from 'vue'
import { Archive, PencilLine, RotateCcw, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { ConversationSummary } from '@/services/workbench-bots'

defineProps<{
  session: ConversationSummary
  current: boolean
  pending: boolean
  ownerArchived?: boolean
}>()
const emit = defineEmits<{
  pick: [id: string]
  rename: [session: ConversationSummary, trigger: HTMLElement | undefined]
  archive: [session: ConversationSummary]
  remove: [session: ConversationSummary, trigger: HTMLElement | undefined]
}>()
const open = shallowRef(false)
let trigger: HTMLElement | undefined
let restoreFocus = false

function rememberTrigger(event: Event) {
  if (event.currentTarget instanceof HTMLElement) trigger = event.currentTarget
}

function restoreTrigger(event: Event) {
  if (!restoreFocus) return
  restoreFocus = false
  event.preventDefault()
  trigger?.focus({ preventScroll: true })
}

function openWithKeyboard(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  rememberTrigger(event)
  open.value = true
}
</script>

<template>
  <ContextMenu v-model:open="open">
    <ContextMenuTrigger as-child>
      <Button type="button" variant="ghost" size="sm" class="bot-session"
        :aria-current="current ? 'page' : undefined" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" :aria-expanded="open"
        :title="session.title" @click="emit('pick', session.id)" @pointerdown="rememberTrigger" @contextmenu="rememberTrigger"
        @keydown="openWithKeyboard">
        <span class="truncate">{{ session.title }}</span><small v-if="session.archived" class="ml-auto">已归档</small>
      </Button>
    </ContextMenuTrigger>
    <ContextMenuContent :aria-label="session.title + ' 会话操作'"
      @escape-key-down="restoreFocus = true" @close-auto-focus="restoreTrigger">
      <ContextMenuItem v-if="!ownerArchived && !session.archived" :disabled="pending" @select="emit('rename', session, trigger)">
        <PencilLine aria-hidden="true" />重命名会话
      </ContextMenuItem>
      <ContextMenuItem v-if="!ownerArchived" :disabled="pending" @select="emit('archive', session)">
        <RotateCcw v-if="session.archived" aria-hidden="true" /><Archive v-else aria-hidden="true" />
        {{ session.archived ? '恢复会话' : '归档会话' }}
      </ContextMenuItem>
      <ContextMenuItem v-if="session.archived" variant="destructive" @select="emit('remove', session, trigger)">
        <Trash2 aria-hidden="true" />删除会话
      </ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
</template>
