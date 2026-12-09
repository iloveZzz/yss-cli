<script setup lang="ts">
import { shallowRef } from 'vue'
import { Archive, PencilLine, Pin, PinOff, RotateCcw, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { ConversationSummary } from '@/services/workbench-bots'

defineProps<{
  session: ConversationSummary
  current: boolean
  pending: boolean
  ownerArchived?: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{
  pick: [id: string]
  pin: [session: ConversationSummary]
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
      <div class="bot-session-row"
        :data-active="current || undefined"
        :data-pinned="(session.pinned && !session.archived) || undefined"
        :data-menu-open="open || undefined">
        <Button type="button" variant="ghost" size="sm" class="bot-session-main"
          :aria-current="current ? 'page' : undefined" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" :aria-expanded="open"
          :title="session.title" @click="emit('pick', session.id)" @pointerdown="rememberTrigger" @contextmenu="rememberTrigger"
          @keydown="openWithKeyboard">
          <span class="truncate">{{ session.title }}</span>
          <small v-if="session.archived" class="bot-session-archived-tag">已归档</small>
        </Button>
        <div v-if="!ownerArchived && !readOnly" class="bot-session-actions">
          <button v-if="!session.archived" type="button" class="bot-session-icon-btn"
            :data-pinned="session.pinned || undefined"
            :disabled="pending"
            :aria-label="session.pinned ? '取消置顶话题' : '置顶话题'"
            :aria-pressed="Boolean(session.pinned)"
            :title="session.pinned ? '取消置顶' : '置顶话题'"
            @click.stop="emit('pin', session)">
            <Pin :size="13" aria-hidden="true" />
          </button>
          <button type="button" class="bot-session-icon-btn"
            :disabled="pending"
            :aria-label="session.archived ? '恢复话题' : '归档话题'"
            :title="session.archived ? '恢复话题' : '归档话题'"
            @click.stop="emit('archive', session)">
            <RotateCcw v-if="session.archived" :size="13" aria-hidden="true" />
            <Archive v-else :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>
    </ContextMenuTrigger>
    <ContextMenuContent :aria-label="session.title + ' 话题操作'"
      @escape-key-down="restoreFocus = true" @close-auto-focus="restoreTrigger">
      <ContextMenuItem v-if="!ownerArchived && !session.archived && !readOnly" :disabled="pending" @select="emit('pin', session)">
        <PinOff v-if="session.pinned" aria-hidden="true" /><Pin v-else aria-hidden="true" />
        {{ session.pinned ? '取消置顶' : '置顶话题' }}
      </ContextMenuItem>
      <ContextMenuItem v-if="!ownerArchived && !session.archived && !readOnly" :disabled="pending" @select="emit('rename', session, trigger)">
        <PencilLine aria-hidden="true" />重命名话题
      </ContextMenuItem>
      <ContextMenuItem v-if="!ownerArchived && !readOnly" :disabled="pending" @select="emit('archive', session)">
        <RotateCcw v-if="session.archived" aria-hidden="true" /><Archive v-else aria-hidden="true" />
        {{ session.archived ? '恢复话题' : '归档话题' }}
      </ContextMenuItem>
      <ContextMenuItem v-if="session.archived && !readOnly" variant="destructive" @select="emit('remove', session, trigger)">
        <Trash2 aria-hidden="true" />删除话题
      </ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
</template>
