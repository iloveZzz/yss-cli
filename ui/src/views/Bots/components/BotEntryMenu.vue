<script setup lang="ts">
import { computed, nextTick, shallowRef } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import { Archive, Check, ListChecks, ChevronRight, Copy, Ellipsis, Folder, FolderInput, MessageSquarePlus, Pin, PinOff } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuPortal, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Assistant, BotFolder, Channel } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

defineOptions({ inheritAttrs: false })
export type Entry = { kind: 'assistant'; value: Assistant } | { kind: 'channel'; value: Channel }
export type EntryAction = 'pin' | 'session' | 'copy' | 'move' | 'archive' | 'select' | { folderId: string | null }

const props = defineProps<{
  entry: Entry
  assistants: Assistant[]
  folders: BotFolder[]
  pinned: boolean
  favorite?: boolean
  canSelect?: boolean
  pending: boolean
  readOnly?: boolean
  submenu: boolean
  caption: string
}>()
const emit = defineEmits<{ action: [action: EntryAction, trigger?: HTMLElement] }>()
const [DefineItems, Items] = createReusableTemplate<{ context: boolean }>()
const open = shallowRef<'context' | 'more'>()
const name = computed(() => props.entry.value.settings.name)
const members = computed(() => {
  const entry = props.entry
  return entry.kind === 'channel' ? props.assistants.filter(a => entry.value.settings.memberIds.includes(a.id)) : []
})
const destinations = computed(() => [...props.folders, { id: null, name: '未分组' }])
let trigger: HTMLElement | undefined
let touch = false
let handoff = false
let escape = false

function remember(event: Event) {
  const root = event.currentTarget as HTMLElement
  trigger = root.matches('button') ? root : root.querySelector<HTMLElement>('.bot-entry-main') ?? undefined
  if (event instanceof PointerEvent) touch = event.pointerType === 'touch' || event.pointerType === 'pen'
}
function keyboard(event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  touch = false
  remember(event)
  toggle('context', true)
}
function toggle(kind: 'context' | 'more', value: boolean) {
  if (value) {
    handoff = escape = false
    open.value = kind
  } else if (open.value === kind) open.value = undefined
}
function select(action: EntryAction) {
  if (action !== 'pin' && (props.readOnly || props.pending)) return
  handoff = action === 'select' || action === 'archive' || action === 'copy' || action === 'move' || action === 'session'
  emit('action', action, trigger)
}
function restore(event: Event) {
  if (handoff || open.value) event.preventDefault()
  else if (escape || document.activeElement?.closest('[role=menu]')) {
    event.preventDefault()
    void nextTick(() => trigger?.focus({ preventScroll: true }))
  }
}
</script>

<template>
  <DefineItems v-slot="{ context }">
    <div class="entry-identity">
      <BotAvatar v-if="entry.kind === 'assistant'" :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="30" />
      <BotChannelAvatar v-else :members="members" :size="30" />
      <div class="min-w-0">
        <strong :title="name" class="block truncate">{{ name }}</strong>
        <small v-if="caption" :title="caption" class="block truncate">{{ caption }}</small>
        <small v-if="entry.kind === 'assistant'" class="block truncate" :title="entry.value.settings.runtime.model?.id">
          {{ entry.value.settings.runtime.host }} · {{ entry.value.settings.runtime.model?.id || '默认模型' }}
        </small>
        <small v-else>{{ members.length }} 位成员</small>
      </div>
    </div>
    <div role="separator" />
    <component :is="context ? ContextMenuItem : DropdownMenuItem" @select="select('pin')">
      <PinOff v-if="pinned" /><Pin v-else />{{ pinned ? '取消常用' : '加入常用' }}
    </component>
    <template v-if="!readOnly">
      <template v-if="entry.kind === 'assistant'">
        <div role="separator" />
        <component :is="context ? ContextMenuItem : DropdownMenuItem" :disabled="pending" @select="select('session')"><MessageSquarePlus />新建话题</component>
        <component :is="context ? ContextMenuItem : DropdownMenuItem" :disabled="pending" @select="select('copy')"><Copy />复用配置新建</component>
      </template>
      <div role="separator" />
      <component :is="context ? ContextMenuSub : DropdownMenuSub" v-if="submenu && !touch">
        <component :is="context ? ContextMenuSubTrigger : DropdownMenuSubTrigger" :disabled="pending">
          <FolderInput />移动到文件夹<ChevronRight class="ms-auto" />
        </component>
        <component :is="context ? ContextMenuPortal : DropdownMenuPortal">
          <component :is="context ? ContextMenuSubContent : DropdownMenuSubContent" class="bot-entry-menu is-folders"
            data-slot="dropdown-menu-sub-content"
            :collision-padding="8" :side-offset="4" aria-label="选择目标文件夹">
            <component :is="context ? ContextMenuItem : DropdownMenuItem" v-for="folder in destinations"
              :key="folder.id ?? 'unfiled'" :disabled="pending || folder.id === entry.value.folderId"
              @select="select({ folderId: folder.id })">
              <Folder /><span class="truncate" :title="folder.name">{{ folder.name }}</span>
              <Check v-if="folder.id === entry.value.folderId" class="ms-auto" aria-label="当前位置" />
            </component>
          </component>
        </component>
      </component>
      <component :is="context ? ContextMenuItem : DropdownMenuItem" v-else :disabled="pending" @select="select('move')"><FolderInput />移动到文件夹</component>
      <div role="separator" />
      <component :is="context ? ContextMenuItem : DropdownMenuItem" v-if="canSelect && entry.kind === 'assistant'"
        :disabled="pending" @select="select('select')"><ListChecks />多选删除</component>
      <component :is="context ? ContextMenuItem : DropdownMenuItem" :disabled="pending" @select="select('archive')">
        <Archive />{{ entry.kind === 'assistant' ? '归档助手' : '归档频道' }}
      </component>
    </template>
  </DefineItems>

  <ContextMenu :open="open === 'context'" @update:open="toggle('context', $event)">
    <ContextMenuTrigger as="div" :as-child="favorite" v-bind="$attrs" :data-menu-open="open || undefined"
      @pointerdown.capture="remember" @contextmenu.capture="remember" @keydown="keyboard">
      <slot />
      <div v-if="!favorite" class="bot-entry-actions">
        <DropdownMenu :open="open === 'more'" @update:open="toggle('more', $event)">
          <DropdownMenuTrigger as-child>
            <Button type="button" variant="ghost" size="icon-sm" class="bot-entry-action" :aria-label="name + ' 操作'"
              @pointerdown="remember" @keydown="remember"><Ellipsis :size="16" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="bot-entry-menu" :aria-label="name + ' 操作'" align="end" :collision-padding="8"
            @escape-key-down="escape = true" @close-auto-focus="restore">
            <Items :context="false" />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </ContextMenuTrigger>
    <ContextMenuContent class="bot-entry-menu" :aria-label="name + ' 操作'" :collision-padding="8"
      @escape-key-down="escape = true" @close-auto-focus="restore">
      <Items :context="true" />
    </ContextMenuContent>
  </ContextMenu>
</template>

<style>
.bot-entry-menu[role=menu] {
  z-index: 60; width: min(220px, calc(100vw - 16px)); min-width: 0;
  max-height: min(var(--reka-popper-available-height, 100dvh), calc(100dvh - 16px)); overflow: hidden auto;
  overscroll-behavior: contain; padding: 6px; border-radius: 12px;
  background: var(--workbench-glass-popup, var(--brand-color-bg-elevated)); color: var(--brand-color-text);
  border: 1px solid var(--workbench-glass-edge, var(--yss-colors-border)); box-shadow: var(--workbench-glass-popup-shadow);
  backdrop-filter: blur(22px);
}
.bot-entry-menu.is-folders[role=menu] { width: min(188px, calc(100vw - 16px)); }
.bot-entry-menu .entry-identity { display:flex; align-items:center; gap:9px; padding:5px 7px 6px; line-height:18px; }
.bot-entry-menu .entry-identity strong { font-size:13px; font-weight:600; }
.bot-entry-menu .entry-identity small { font-size:12px; color:var(--brand-color-text-secondary); }
.bot-entry-menu [role=separator] { height:1px; background:var(--yss-colors-border); margin:4px 3px; }
.bot-entry-menu [role=menuitem] {
  display:flex; align-items:center; gap:9px; min-height:32px; padding:5px 9px; font-size:13px; line-height:18px;
  color:inherit; border-radius:6px; cursor:default; user-select:none; outline:none;
}
.bot-entry-menu [role=menuitem] svg { flex:none; width:16px; height:16px; color:var(--brand-color-text-secondary); }
.bot-entry-menu [role=menuitem]:is([data-highlighted],[data-state=open]) {
  background: color-mix(in srgb, var(--yss-color-primary-control) 10%, transparent); color:var(--brand-color-text);
}
.bot-entry-menu [role=menuitem][data-disabled] { opacity:.58; }
.bot-entry-menu [role=menuitem]:focus-visible { outline:1px solid var(--yss-color-primary-control); outline-offset:-1px; }
@media (prefers-reduced-motion:no-preference) {
  .bot-entry-menu [role=menuitem] { transition:background-color var(--workbench-motion-feedback) ease-out; }
}
@media (hover:none), (pointer:coarse) { .bot-entry-menu [role=menuitem] { min-height:44px; } }
@media (prefers-reduced-transparency:reduce), (prefers-contrast:more), (forced-colors:active) {
  .bot-entry-menu[role=menu] { background:var(--brand-color-bg-elevated); backdrop-filter:none; }
}
</style>
