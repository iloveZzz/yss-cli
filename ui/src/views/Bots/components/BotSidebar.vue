<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, shallowRef, toRef, watch } from 'vue'
import { Bot, ChevronDown, Folder, FolderOpen, FolderPlus, Hash, List, ListChecks, Rows2, Users, RotateCcw, Trash2, CircleAlert, Plus, Search, Layers } from '@lucide/vue'
import { useMediaQuery, useStorage } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Assistant, BotCatalog, BotFolder, Channel } from '@/services/workbench-bots'
import BotAssistantSelection from './BotAssistantSelection.vue'
import BotEntryMenu, { type Entry, type EntryAction } from './BotEntryMenu.vue'
import BotAvatar from './BotAvatar.vue'
import { activityLabel, compactLabel, type AvatarActivity } from '../schemas/avatar-activity'
import { useSidebarExpressions } from '../hooks/useSidebarExpressions'
import { BotLiveAvatar } from '@/features/appearance'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{
  activity: ReadonlyMap<string, AvatarActivity>
  uncertain?: boolean
  directAssistant?: string
  source: BotCatalog
  blocked: Set<string>
  seen: Record<string, number>
  owner?: string
  switchingOwner?: string
  intakeCount?: number
  channelInfo?: { createdAt: string; answer: string }
  lastSeen: Record<string, string>
  pending: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{
  openSetupGuide: []
  focusSetupGuide: []
  cleanup: [trigger: EventTarget | null, ids?: string[]]
  menuTrigger: [trigger?: HTMLElement]
  pick: [id: string]; create: [kind: 'assistant' | 'channel' | 'folder']
  move: [id: string, name: string, folderId: string | null]
  moveDirect: [id: string, folderId: string | null, trigger?: HTMLElement]
  fold: [folder: BotFolder]; rename: [folder: BotFolder]; remove: [folder: BotFolder]; session: [ownerId: string]
  copy: [assistant: Assistant]; archive: [id: string, name: string, archived: boolean]
  deleteAssistant: [assistant: Assistant, trigger: EventTarget | null]
  deleteChannel: [channel: Channel, trigger: EventTarget | null]
}>()
const selection = defineModel<string[]>('selection')
const canSelect = computed(() => !props.readOnly && props.source.capabilities?.deleteAssistants === true)
const selecting = computed(() => canSelect.value && !!selection.value)
const multiButton = shallowRef<HTMLButtonElement>()
const batchView = shallowRef<InstanceType<typeof BotAssistantSelection>>()
function startSelection(id?: string) {
  if (!canSelect.value || props.pending) return
  selection.value = id ? [id] : []
  void nextTick(() => batchView.value?.focus(id))
}
function cancelSelection() {
  selection.value = undefined
  void nextTick(() => multiButton.value?.focus())
}
watch(() => props.source.catalog.assistants, assistants => {
  if (!selection.value) return
  const current = new Set(assistants.filter(a => !a.archived).map(a => a.id))
  selection.value = current.size ? selection.value.filter(id => current.has(id)) : undefined
})
watch(canSelect, enabled => { if (!enabled) selection.value = undefined })
const submenu = useMediaQuery('(min-width: 960px) and (hover:hover) and (pointer:fine)')
const compact = useStorage('yss.bot.compact', false)
function failurePulse(id: string) {
  const item = props.activity.get(id)
  return item?.animate && id !== props.directAssistant ? item.version : undefined
}
const phases = useSidebarExpressions(toRef(props, 'activity'))
function statusText(id: string, short = false) {
  const phase = phases.value.get(id)
  const busy = props.activity.get(id)?.working && (phase === 'waiting' || phase === 'approval' || phase === 'failed')
  return phase ? (short ? compactLabel : activityLabel)[phase] + (busy ? ' · 执行中' : '') : ''
}
const pinned = useStorage<string[]>('yss.bot.favorites', [])
const onlyUnread = shallowRef(false)
watch(() => props.source.replies, replies => { if (!replies) onlyUnread.value = false })
const query = shallowRef('')
const filtering = computed(() => onlyUnread.value || !!query.value.trim())
const showObjectsArchive = shallowRef(false)
const draggingEntry = shallowRef<{ id: string; name: string; folderId: string | null } | null>(null)
const dragOverFolderId = shallowRef<string | null>(null)
let autoExpandTimer: ReturnType<typeof setTimeout> | undefined
let autoExpandTarget: string | null = null

function clearAutoExpand() {
  if (autoExpandTimer) {
    clearTimeout(autoExpandTimer)
    autoExpandTimer = undefined
  }
  autoExpandTarget = null
}

onBeforeUnmount(() => clearAutoExpand())

function canDropIntoFolder(folderId: string): boolean {
  if (!draggingEntry.value || props.readOnly || props.pending) return false
  const targetFolderId = folderId || null
  return draggingEntry.value.folderId !== targetFolderId
}

function onEntryDragStart(entry: Entry, event: DragEvent) {
  if (props.readOnly || props.pending) {
    event.preventDefault()
    return
  }
  draggingEntry.value = {
    id: entry.value.id,
    name: entry.value.settings.name,
    folderId: entry.value.folderId,
  }
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', entry.value.id)
  }
}

function onEntryDragEnd() {
  clearAutoExpand()
  draggingEntry.value = null
  dragOverFolderId.value = null
}

function onFolderDragOver(folder: BotFolder, event: DragEvent) {
  if (!canDropIntoFolder(folder.id)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverFolderId.value = folder.id
  if (folder.id && folder.collapsed && autoExpandTarget !== folder.id) {
    clearAutoExpand()
    autoExpandTarget = folder.id
    autoExpandTimer = setTimeout(() => {
      autoExpandTimer = undefined
      if (dragOverFolderId.value === folder.id && folder.collapsed) {
        emit('fold', folder)
      }
    }, 420)
  }
}

function onFolderDragLeave(folderId: string, event: DragEvent) {
  const current = event.currentTarget
  const related = event.relatedTarget
  if (current instanceof HTMLElement && related instanceof Node && current.contains(related)) return
  if (dragOverFolderId.value === folderId) {
    dragOverFolderId.value = null
    clearAutoExpand()
  }
}

function onFolderDrop(folderId: string, event: DragEvent) {
  event.preventDefault()
  const dragged = draggingEntry.value
  clearAutoExpand()
  dragOverFolderId.value = null
  draggingEntry.value = null
  if (!dragged || props.readOnly || props.pending) return
  const targetFolderId = folderId || null
  if (dragged.folderId === targetFolderId) return
  emit('moveDirect', dragged.id, targetFolderId)
}

function showFolderSection(folder: BotFolder): boolean {
  if (folder.id) return !filtering.value || matching(folder.id).length > 0
  if (matching('').length > 0) return true
  return Boolean(draggingEntry.value && draggingEntry.value.folderId !== null)
}
const entries = computed<Entry[]>(() => [
  ...props.source.catalog.assistants.map(value => ({ kind: 'assistant' as const, value })),
  ...props.source.catalog.channels.map(value => ({ kind: 'channel' as const, value }))
])
const groups = computed(() => [...props.source.catalog.folders, { id: '', name: '未分组', collapsed: false }])
const favorites = computed(() => pinned.value.flatMap(id => entries.value.filter(e => !e.value.archived && e.value.id === id)))
function pin(id: string, folderId: string | null, trigger?: HTMLElement) {
  const nav = trigger?.closest('.catalog-favorites')?.closest('nav')
  pinned.value = pinned.value.includes(id) ? pinned.value.filter(key => key !== id) : [...pinned.value, id]
  if (!nav) return
  // The favorite button disappears when unpinned.
  void nextTick(() => {
    const row = nav.querySelector<HTMLElement>('[data-entry-id="' + CSS.escape(id) + '"]')
    const folder = folderId && nav.querySelector<HTMLElement>('[data-folder-id="' + CSS.escape(folderId) + '"]')
    const target = row || folder || nav.querySelector<HTMLElement>('.bot-nav-search input')
    target?.focus({ preventScroll: true })
  })
}
const archived = computed(() => entries.value.filter(e => e.value.archived))
function entryAction(entry: Entry, action: EntryAction, trigger?: HTMLElement) {
  const { id, settings, folderId } = entry.value
  if (entry.value.archived) return
  if (action === 'pin') return pin(id, folderId, trigger)
  if (props.readOnly || props.pending) return
  if (typeof action === 'object') {
    if (folderId !== action.folderId) emit('moveDirect', id, action.folderId, trigger)
    return
  }
  if (action === 'select' && entry.kind === 'assistant') return startSelection(id)
  if (action === 'session' && entry.kind === 'assistant') return emit('session', id)
  emit('menuTrigger', trigger)
  if (action === 'copy' && entry.kind === 'assistant') emit('copy', entry.value)
  if (action === 'move') emit('move', id, settings.name, folderId)
  if (action === 'archive') emit('archive', id, settings.name, false)
}
let openingGuide = false
function openGuide() {
  openingGuide = true
  emit('openSetupGuide')
}
function onCreateMenuClose(event: Event) {
  if (!openingGuide) return
  openingGuide = false
  event.preventDefault()
  emit('focusSetupGuide')
}
const inbox = computed(() => {
  const owners = new Map(props.source.conversations.filter(c => !c.archived).map(c => [c.id, c.ownerId]))
  const latest = new Map<string, { preview: string; at: string }>()
  const unread = new Map<string, string>()
  const unseen = new Set<string>()
  const channels = new Map(props.source.catalog.channels.map(channel => [channel.id, channel]))
  const active = new Set(entries.value.filter(e => !e.value.archived).map(e => e.value.id))
  for (const row of [...(props.source.replies ?? [])].sort((a, b) => a.eventId - b.eventId)) {
    const owner = owners.get(row.conversationId)
    if (!owner || !active.has(owner)) continue
    latest.set(owner, row)
    // Decision prompts keep their own counters. Quiet delivery never suppresses the conversation preview.
    const channel = channels.get(owner)
    if (channel?.settings.notificationMode === 'quiet' || channel?.notificationChangedAt && row.at <= channel.notificationChangedAt) continue
    if ((props.seen[row.conversationId] ?? 0) < row.eventId) {
      unread.set(owner, row.conversationId)
      unseen.add(row.conversationId)
    }
  }
  // This preview comes from the already authorized topic only. A local
  // answer has no job/event and must never create an unread notification.
  const info = props.channelInfo
  if (info && props.owner && info.createdAt > (latest.get(props.owner)?.at ?? ''))
    latest.set(props.owner, { at: info.createdAt, preview: info.answer.split('\n')[0] ?? '频道信息' })
  return { latest, unread, total: unseen.size }
})
const unreadTotal = computed(() => inbox.value.total)
function matching(id: string) {
  const term = query.value.trim().toLocaleLowerCase()
  const folder = groups.value.find(group => group.id === id)
  return entries.value.filter(entry => !entry.value.archived && (entry.value.folderId ?? '') === id &&
    (!onlyUnread.value || inbox.value.unread.has(entry.value.id)) &&
    [entry.value.settings.name, entry.value.settings.title, folder?.name].join(' ').toLocaleLowerCase().includes(term))
}
const assistantGroups = computed(() => groups.value.map(folder => ({
  id: folder.id, name: folder.name,
  assistants: matching(folder.id).flatMap(entry => entry.kind === 'assistant' ? [entry.value] : []),
})).filter(group => group.assistants.length))

function launch(entry: Entry) {
  const owned = props.source.conversations.filter(row => row.ownerId === entry.value.id)
  const last = props.lastSeen[entry.value.id]
  const id = entry.kind === 'channel' ? entry.value.currentId : (onlyUnread.value ? inbox.value.unread.get(entry.value.id) : undefined)
    ?? owned.find(row => row.id === last && !row.archived)?.id ?? owned.find(row => !row.archived)?.id ?? owned[0]?.id
  if (id) emit('pick', id)
}
function clock(at?: string) {
  if (!at) return ''
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString()
    ? date.toTimeString().slice(0,5) : (date.getMonth() + 1) + '/' + date.getDate()
}
function shortName(entry: Entry) {
  const name = entry.value.settings.name
  if (entry.kind === 'channel') return name
  const short = name.replace(/需求与规格助手$|研发助手$|助手$/u,'').trim()
  return !short || entries.value.some(e => e.value.id !== entry.value.id && e.value.settings.name === short) ? name : short
}
function role(entry: Entry) {
  const title = entry.value.settings.title?.split(/[·，、|]/)[0]?.trim()
  // The preview already shows the full name, including any role suffix.
  return title && !entry.value.settings.name.includes(title) ? title : ''
}
function entryCaption(entry: Entry) {
  const settings = entry.value.settings
  const duplicate = entries.value.some(item => item.value.id !== entry.value.id && item.value.settings.name === settings.name
    && item.value.settings.title === settings.title)
  return [settings.title === settings.name ? '' : settings.title, duplicate ? entry.value.id.slice(0, 8) : ''].filter(Boolean).join(' · ')
}
function plainPreview(value = '') {
  return (value.split(/\x60{3}/)[0]!.trim() || (value.includes('\x60\x60\x60') ? '查看文档与代码' : '')).replace(/^\s*(?:#{1,6}|>|[-+*])\s+/gm, '').replace(/[*\x60~]{2,}|\x60/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim()
}
</script>

<template>
  <nav class="bot-navigation bot-catalog" :data-compact="compact" aria-label="助手与频道导航"
    @keydown.esc="event => { if (selecting && !query) { event.stopPropagation(); cancelSelection() } }">
    <div class="bot-nav-head">
      <div class="bot-nav-search relative"><Search :size="13" class="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input v-model="query" size="mini" type="search" :aria-label="selecting ? '筛选助手' : '搜索助手或频道'"
        :placeholder="selecting ? '搜索助手或文件夹' : '搜索助手或频道'" style="padding-left: 1.75rem;" /></div>
      <Button v-if="selecting" variant="ghost" size="sm" @click="cancelSelection">取消</Button>
      <DropdownMenu v-else-if="!readOnly">
        <DropdownMenuTrigger as-child>
          <Button type="button" size="icon-sm" variant="ghost" class="bot-header-action" aria-label="新建" title="新建">
            <Plus aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" @close-auto-focus="onCreateMenuClose">
          <DropdownMenuItem @select="openGuide"><Layers />从模板创建</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'assistant')"><Bot />新建助手</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'channel')"><Hash />新建频道</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'folder')"><FolderPlus />新建文件夹</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <BotAssistantSelection v-if="selecting && selection" ref="batchView" v-model="selection"
      :groups="assistantGroups" :pending="pending" :filtered="filtering" :unread="onlyUnread"
      @clear-filter="query = ''; onlyUnread = false" @review="trigger => emit('cleanup', trigger, selection)" />
    <div v-else class="catalog-filters">
      <Button variant="ghost" :aria-pressed="!onlyUnread" @click="onlyUnread = false">全部</Button>
      <Button v-if="source.replies" variant="ghost" :aria-pressed="onlyUnread" @click="onlyUnread = true">未读 <small v-if="unreadTotal">{{ unreadTotal }}</small></Button>
      <div class="ms-auto" />
      <button v-if="canSelect && source.catalog.assistants.some(a => !a.archived)" ref="multiButton"
        class="bot-select-start" type="button" aria-label="多选助手" title="多选助手，批量删除" :disabled="pending"
        @click="startSelection()"><ListChecks :size="15" aria-hidden="true" /><span>多选</span></button>
      <Button variant="ghost" size="icon-sm" class="catalog-density" :aria-pressed="compact" :title="compact ? '显示消息预览' : '切换紧凑列表'"
        :aria-label="compact ? '显示消息预览' : '切换紧凑列表'" @click="compact = !compact"><Rows2 v-if="compact" aria-hidden="true" /><List v-else aria-hidden="true" /></Button>
    </div>
    <div v-if="!selecting" v-scroll-edges class="bot-entries scroll-fade-y">
      <div v-if="!filtering && favorites.length" class="catalog-favorites" aria-label="常用助手与频道">
        <BotEntryMenu v-for="entry in favorites" :key="entry.value.id" :entry="entry" favorite pinned
          :assistants="source.catalog.assistants" :folders="source.catalog.folders" :submenu="submenu" :can-select="canSelect"
          :read-only="readOnly" :pending="pending" :caption="entryCaption(entry)"
          @action="(action, trigger) => entryAction(entry, action, trigger)">
          <Button variant="ghost" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" :aria-pressed="entry.value.id === (switchingOwner ?? owner)"
            :aria-busy="entry.value.id === switchingOwner || undefined"
            :title="entry.value.settings.name" @click="launch(entry)">
            <span class="sr-only">打开常用 · {{ entry.value.settings.name }}</span>
            <template v-if="entry.kind === 'assistant'">
              <BotLiveAvatar :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="39"
                :state="phases.get(entry.value.id)" :idle-face="entry.value.settings.idleFace" :uncertain="uncertain"
                :unread="inbox.unread.has(entry.value.id)" />
              <span v-if="statusText(entry.value.id)" class="sr-only">{{ statusText(entry.value.id) }}</span>
            </template>
            <BotChannelAvatar v-else :members="source.catalog.assistants.filter(item => entry.value.settings.memberIds.includes(item.id))" :size="39" />
            <span aria-hidden="true" class="w-full truncate">{{ shortName(entry) }}</span>
            <span v-if="inbox.unread.has(entry.value.id)" :class="entry.kind === 'channel' ? 'catalog-dot' : 'sr-only'"><span class="sr-only">未读</span></span>
          </Button>
        </BotEntryMenu>
      </div>
      <section
        v-for="folder in groups"
        v-show="showFolderSection(folder)"
        :key="folder.id"
        class="bot-folder"
        :data-named="Boolean(folder.id) || undefined"
        :data-drop-target="dragOverFolderId === folder.id || undefined"
        :data-drop-ready="(Boolean(draggingEntry) && canDropIntoFolder(folder.id)) || undefined"
        @dragover="onFolderDragOver(folder, $event)"
        @dragleave="onFolderDragLeave(folder.id, $event)"
        @drop="onFolderDrop(folder.id, $event)"
      >
        <header class="bot-folder-heading">
          <Button v-if="folder.id" size="sm" variant="ghost" class="bot-folder-toggle" :data-folder-id="folder.id"
            :title="folder.name + ' · ' + matching(folder.id).length + ' 项'" :aria-label="folder.name + ' · ' + matching(folder.id).length + ' 项'" :aria-expanded="!folder.collapsed || filtering"
            @click="!filtering && emit('fold', folder)">
            <ChevronDown :size="14" class="bot-folder-chevron" :class="folder.collapsed && !filtering ? '-rotate-90' : ''" aria-hidden="true" />
            <span class="bot-folder-name truncate">{{ folder.name }}</span>
            <span class="bot-folder-count tabular-nums">{{ matching(folder.id).length }}</span>
          </Button>
          <span v-else class="bot-unfiled-heading">
            <span>{{ folder.name }}</span>
            <span v-if="matching('').length" class="bot-folder-count tabular-nums">{{ matching('').length }}</span>
          </span>
          <span v-if="dragOverFolderId === folder.id" class="bot-folder-drop-hint">
            {{ folder.id ? '松开移入' : '移出到未分组' }}
          </span>
          <DropdownMenu v-if="folder.id && !readOnly">
            <DropdownMenuTrigger as-child>
              <Button type="button" size="icon-sm" variant="ghost" class="bot-folder-action" :aria-label="folder.name + ' 文件夹操作'">
                <Folder v-if="folder.collapsed && !filtering" :size="16" /><FolderOpen v-else :size="16" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @select="emit('rename', folder)">重命名</DropdownMenuItem>
              <DropdownMenuItem @select="emit('remove', folder)">删除文件夹</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        <Transition name="bot-fold">
          <div v-if="!folder.collapsed || filtering" class="bot-fold">
            <div class="bot-fold-clip">
              <div :class="folder.id ? 'bot-folder-children' : 'bot-folder-unfiled-list'">
                <div v-for="entry in matching(folder.id)" :key="entry.value.id">
                  <BotEntryMenu
                    class="bot-entry" :entry="entry" :assistants="source.catalog.assistants" :folders="source.catalog.folders"
                    :submenu="submenu" :can-select="canSelect" :read-only="readOnly" :pending="pending" :caption="entryCaption(entry)"
                    :pinned="pinned.includes(entry.value.id)" @action="(action, trigger) => entryAction(entry, action, trigger)"
                    :data-active="entry.value.id === (switchingOwner ?? owner)"
                    :aria-busy="entry.value.id === switchingOwner || undefined"
                    :data-draggable="(!readOnly && !pending) || undefined"
                    :data-dragging="draggingEntry?.id === entry.value.id || undefined"
                    :draggable="!readOnly && !pending"
                    @dragstart="onEntryDragStart(entry, $event)"
                    @dragend="onEntryDragEnd"
                  >
                    <Button type="button" variant="ghost" class="bot-entry-main" :data-entry-id="entry.value.id" aria-haspopup="menu" aria-keyshortcuts="Shift+F10" :aria-current="entry.value.id === owner ? 'location' : undefined"
                      :title="[entry.value.settings.name, entryCaption(entry)].filter(Boolean).join(' · ')" @click="launch(entry)">
                      <span class="catalog-portrait">
                        <BotLiveAvatar v-if="entry.kind === 'assistant'" :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="compact ? 30 : 32" :pulse="failurePulse(entry.value.id)"
                          :state="phases.get(entry.value.id)" :idle-face="entry.value.settings.idleFace" :uncertain="uncertain"
                          :unread="inbox.unread.has(entry.value.id)" />
                        <BotChannelAvatar v-else :members="source.catalog.assistants.filter(item => entry.value.settings.memberIds.includes(item.id))" :size="compact ? 30 : 32" />
                      </span>
                      <span class="catalog-copy">
                        <span class="catalog-line">
                          <strong class="truncate">{{ compact ? shortName(entry) : entry.value.settings.name }}</strong>
                          <span v-if="!compact && entry.kind === 'assistant' && role(entry)" class="catalog-role truncate">{{ role(entry) }}</span>
                          <span v-else-if="entry.kind === 'channel'" class="catalog-members inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                            :aria-label="entry.value.settings.memberIds.length + ' 位成员'">
                            <Users class="size-3" aria-hidden="true" />{{ entry.value.settings.memberIds.length }}
                          </span>
                          <small v-if="entry.kind === 'channel' && owner === entry.value.id && intakeCount" class="catalog-phase">待处理 {{ intakeCount }}</small>
                          <small v-if="compact && statusText(entry.value.id)" class="catalog-phase" :data-phase="phases.get(entry.value.id)">
                            {{ statusText(entry.value.id, true) }}
                          </small>
                          <CircleAlert v-if="blocked.has(entry.value.id)" class="text-destructive" aria-label="受阻" />
                          <time v-if="inbox.latest.has(entry.value.id)">{{ clock(inbox.latest.get(entry.value.id)?.at) }}</time>
                        </span>
                        <small v-if="!compact" class="block truncate"
                          :data-phase="phases.get(entry.value.id)">
                          {{ statusText(entry.value.id) || plainPreview(inbox.latest.get(entry.value.id)?.preview) || (owner === entry.value.id && intakeCount ? '有问题待继续' : source.replies ? '暂无消息' : '预览不可用') }}
                        </small>
                      </span>
                      <span v-if="inbox.unread.has(entry.value.id)" :class="entry.kind === 'channel' ? 'catalog-dot' : 'sr-only'"><span class="sr-only">未读</span></span>
                    </Button>
                  </BotEntryMenu>
                </div>
                <p v-if="!matching(folder.id).length && !filtering" class="bot-folder-empty">
                  {{ folder.id ? '拖入助手或频道到此文件夹' : '拖放到此处移出文件夹' }}
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </section>
      <section v-if="!filtering && archived.length" class="bot-folder bot-archive">
        <header class="archive-heading">
          <Button type="button" variant="ghost" size="sm" class="archive-toggle" :aria-expanded="showObjectsArchive" @click="showObjectsArchive = !showObjectsArchive">
            <ChevronDown :class="{ '-rotate-90': !showObjectsArchive }" />已归档 <span>{{ archived.length }}</span>
          </Button>
          <Button v-if="!readOnly && source.capabilities?.deleteArchivedObjects" type="button" variant="ghost"
            class="archive-cleanup" aria-label="清理已归档" :disabled="pending" @click="emit('cleanup', $event.currentTarget)">
            <Trash2 />清理
          </Button>
        </header>
        <div v-if="showObjectsArchive">
          <div v-for="entry in archived" :key="entry.value.id" class="bot-entry archive-row" :data-active="entry.value.id === owner">
            <Button type="button" variant="ghost" size="sm" class="archive-name" :title="entry.value.settings.name" @click="launch(entry)">
              <BotAvatar v-if="entry.kind === 'assistant'" :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="22" />
              <Hash v-else aria-label="频道" />
              <span class="truncate">{{ entry.value.settings.name }}</span>
            </Button>
            <template v-if="!readOnly">
              <Button type="button" variant="ghost" size="sm" class="archive-op" :disabled="pending"
                :aria-label="'恢复 ' + entry.value.settings.name" title="恢复"
                @click="emit('archive', entry.value.id, entry.value.settings.name, true)"><RotateCcw /><span>恢复</span></Button>
              <Button v-if="entry.kind === 'assistant' || source.capabilities?.deleteArchivedChannel" type="button" variant="ghost"
                size="sm" class="archive-op archive-delete" :disabled="pending" title="删除"
                :aria-label="(entry.kind === 'assistant' ? '删除助手 ' : '删除频道 ') + entry.value.settings.name"
                @click="entry.kind === 'assistant' ? emit('deleteAssistant', entry.value, $event.currentTarget) : emit('deleteChannel', entry.value, $event.currentTarget)">
                <Trash2 /><span>删除</span>
              </Button>
            </template>
          </div>
        </div>
      </section>
      <p v-if="filtering && !groups.some(group => matching(group.id).length)" class="catalog-empty muted px-3 py-3">
        {{ onlyUnread && !query.trim() ? '没有未读消息' : '没有匹配的结果' }}
        <Button variant="link" @click="query = ''; onlyUnread = false">清除筛选</Button>
      </p>
    </div>
  </nav>
</template>

<style scoped>
.bot-select-start {
  display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: 12px;
  border-radius: 6px; cursor: pointer;
}
.bot-select-start:hover { background: var(--accent); }
.bot-select-start:disabled { cursor: default; opacity: .5; }
@container bot-catalog (max-width: 252px) {
  .bot-select-start span { display: none; }
  .bot-catalog .catalog-filters { gap: 2px; margin-inline: 6px; }
}
</style>
