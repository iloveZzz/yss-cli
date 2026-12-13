<script setup lang="ts">
import { shallowRef } from 'vue'
import { Archive, ArrowUpRight, PencilLine, Pin, PinOff } from '@lucide/vue'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { ConversationSummary } from '@/services/workbench-bots'

const props = defineProps<{
  session?: ConversationSummary
  triggerId: string
  manageable: boolean
  blocked: boolean
}>()
const emit = defineEmits<{
  open: []
  pin: [session: ConversationSummary]
  rename: [session: ConversationSummary, trigger?: HTMLElement]
  archive: [session: ConversationSummary]
}>()

const open = shallowRef(false)
let restoreFocus = false

function trigger() {
  return document.getElementById(props.triggerId) ?? undefined
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
  event.preventDefault()
  open.value = true
}

function onClose(event: Event) {
  if (!restoreFocus) return
  restoreFocus = false
  event.preventDefault()
  trigger()?.focus({ preventScroll: true })
}
</script>

<template>
  <ContextMenu v-if="session" v-model:open="open">
    <ContextMenuTrigger as-child @keydown="onKeydown">
      <slot />
    </ContextMenuTrigger>
    <ContextMenuContent :aria-label="session.title + ' 话题操作'" :collision-padding="8"
      @escape-key-down="restoreFocus = true" @close-auto-focus="onClose">
      <ContextMenuItem @select="emit('open')">
        <ArrowUpRight aria-hidden="true" />打开话题
      </ContextMenuItem>
      <template v-if="manageable">
        <div role="separator" class="bg-border -mx-1 my-1 h-px" />
        <ContextMenuItem :disabled="blocked" @select="emit('pin', session)">
          <PinOff v-if="session.pinned" aria-hidden="true" /><Pin v-else aria-hidden="true" />
          {{ session.pinned ? '取消置顶' : '置顶话题' }}
        </ContextMenuItem>
        <ContextMenuItem :disabled="blocked" @select="emit('rename', session, trigger())">
          <PencilLine aria-hidden="true" />重命名话题
        </ContextMenuItem>
        <div role="separator" class="bg-border -mx-1 my-1 h-px" />
        <ContextMenuItem :disabled="blocked" @select="emit('archive', session)">
          <Archive aria-hidden="true" />归档话题
        </ContextMenuItem>
      </template>
    </ContextMenuContent>
  </ContextMenu>
  <slot v-else />
</template>
