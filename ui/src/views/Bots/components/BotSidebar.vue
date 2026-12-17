<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, toRef, watch } from 'vue'
import { Bot, ChevronDown, Folder, FolderOpen, FolderPlus, Hash, List, Rows2, Users, Pin, CircleAlert, Plus, Search, Sparkles } from '@lucide/vue'
import { useStorage } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Assistant, BotCatalog, BotFolder, Channel } from '@/services/workbench-bots'
import { activityLabel, compactLabel, type AvatarActivity } from '../schemas/avatar-activity'
import { useSidebarExpressions } from '../hooks/useSidebarExpressions'
import type { ChannelActivity } from '@yss/protocol/contracts/bot-channel-activity.js'
import BotLiveAvatar from './BotLiveAvatar.vue'
import BotChannelCounts from './BotChannelCounts.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'

const props = defineProps<{
  channels?: ChannelActivity[]
  uncertain: boolean
  activity: ReadonlyMap<string, AvatarActivity>
  source: BotCatalog
  blocked: Set<string>
  seen: Record<string, number>
  owner?: string
  lastSeen: Record<string, string>
  pending: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{
  openSetupGuide: []
  pick: [id: string]; create: [kind: 'assistant' | 'channel' | 'folder']
  move: [id: string, name: string, folderId: string | null]
  moveDirect: [id: string, folderId: string | null]
  fold: [folder: BotFolder]; rename: [folder: BotFolder]; remove: [folder: BotFolder]; session: [ownerId: string]
  copy: [assistant: Assistant]; archive: [id: string, name: string, archived: boolean]
  deleteAssistant: [assistant: Assistant, trigger: EventTarget | null]
  deleteChannel: [channel: Channel, trigger: EventTarget | null]
}>()
type Entry = { kind: 'assistant'; value: Assistant } | { kind: 'channel'; value: Channel }
const compact = useStorage('yss.bot.compact', false)
const channelCounts = computed(() => new Map(props.channels?.map(row => [row.channelId,row])))
function hasCounts(id: string) {
  const row = channelCounts.value.get(id)
  return !!row && (props.uncertain || !!row.running.length || !!row.pending || row.checking)
}
const phases = useSidebarExpressions(toRef(props, 'activity'))
function statusText(id: string, short = false) {
  const phase = phases.value.get(id)
  return phase ? (short ? compactLabel : activityLabel)[phase] : ''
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
function pin(id: string) {
  pinned.value = pinned.value.includes(id) ? pinned.value.filter(key => key !== id) : [...pinned.value, id]
}
const inbox = computed(() => {
  const owners = new Map(props.source.conversations.filter(c => !c.archived).map(c => [c.id, c.ownerId]))
  const latest = new Map<string, NonNullable<BotCatalog['replies']>[number]>()
  const unread = new Map<string, string>()
  const unseen = new Set<string>()
  const active = new Set(entries.value.filter(e => !e.value.archived).map(e => e.value.id))
  for (const row of [...(props.source.replies ?? [])].sort((a, b) => a.eventId - b.eventId)) {
    const owner = owners.get(row.conversationId)
    if (!owner || !active.has(owner)) continue
    latest.set(owner, row)
    if ((props.seen[row.conversationId] ?? 0) < row.eventId) {
      unread.set(owner, row.conversationId)
      unseen.add(row.conversationId)
    }
  }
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
  return title === entry.value.settings.name || title === shortName(entry) ? '' : title
}
function entryCaption(entry: Entry) {
  const settings = entry.value.settings
  const duplicate = entries.value.some(item => item.value.id !== entry.value.id && item.value.settings.name === settings.name
    && item.value.settings.title === settings.title)
  return [settings.title === settings.name ? '' : settings.title, duplicate ? entry.value.id.slice(0, 8) : ''].filter(Boolean).join(' · ')
}
</script>

<template>
  <nav class="bot-navigation bot-catalog" :data-compact="compact" aria-label="助手与频道导航">
    <div class="bot-nav-head">
      <div class="bot-nav-search relative"><Search :size="13" class="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input v-model="query" size="mini" type="search" aria-label="搜索助手、频道或事项" placeholder="搜索助手、频道或事项" style="padding-left: 1.75rem;" /></div>
      <DropdownMenu v-if="!readOnly">
        <DropdownMenuTrigger as-child><Button size="icon" aria-label="新建"><Plus :size="16" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem @select="emit('openSetupGuide')"><Sparkles />用对话搭建</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'assistant')"><Bot />新建助手</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'channel')"><Hash />新建频道</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'folder')"><FolderPlus />新建文件夹</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div class="catalog-filters">
      <Button variant="ghost" :aria-pressed="!onlyUnread" @click="onlyUnread = false">全部</Button>
      <Button v-if="source.replies" variant="ghost" :aria-pressed="onlyUnread" @click="onlyUnread = true">未读 <small v-if="unreadTotal">{{ unreadTotal }}</small></Button>
      <Button variant="ghost" size="icon-sm" class="catalog-density ms-auto" :aria-pressed="compact" :title="compact ? '显示消息预览' : '切换紧凑列表'"
        :aria-label="compact ? '显示消息预览' : '切换紧凑列表'" @click="compact = !compact"><Rows2 v-if="compact" aria-hidden="true" /><List v-else aria-hidden="true" /></Button>
    </div>
    <div v-scroll-edges class="bot-entries scroll-fade-y">
      <div v-if="!filtering && favorites.length" class="catalog-favorites" aria-label="常用助手与频道">
        <Button v-for="entry in favorites" :key="entry.value.id" variant="ghost" :aria-pressed="entry.value.id === owner"
          :title="entry.value.settings.name" @click="launch(entry)">
          <span class="sr-only">打开常用 · {{ entry.value.settings.name }}</span>
          <template v-if="entry.kind === 'assistant'">
            <BotLiveAvatar :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="39"
              :selected="entry.value.id === owner" :phase="phases.get(entry.value.id)" />
            <span v-if="statusText(entry.value.id)" class="sr-only">{{ statusText(entry.value.id) }}</span>
          </template>
          <BotChannelAvatar v-else :members="source.catalog.assistants.filter(item => entry.value.settings.memberIds.includes(item.id))" :size="39" />
          <BotChannelCounts v-if="entry.kind === 'channel'" :row="channelCounts.get(entry.value.id)" :uncertain="uncertain" pinned />
          <span aria-hidden="true" class="w-full truncate">{{ shortName(entry) }}</span>
          <i v-if="inbox.unread.has(entry.value.id)" class="catalog-dot" aria-label="未读" />
        </Button>
      </div>
      <slot v-if="!onlyUnread" name="matters" :query="query" />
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
          <Button v-if="folder.id" size="sm" variant="ghost" class="bot-folder-toggle"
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
                  <div
                    class="bot-entry"
                    :data-active="entry.value.id === owner"
                    :data-draggable="(!readOnly && !pending) || undefined"
                    :data-dragging="draggingEntry?.id === entry.value.id || undefined"
                    :draggable="!readOnly && !pending"
                    @dragstart="onEntryDragStart(entry, $event)"
                    @dragend="onEntryDragEnd"
                  >
                    <Button type="button" variant="ghost" class="bot-entry-main" :aria-current="entry.value.id === owner ? 'location' : undefined"
                      :title="[entry.value.settings.name, entryCaption(entry)].filter(Boolean).join(' · ')" @click="launch(entry)">
                      <template v-if="entry.kind === 'assistant'">
                        <BotLiveAvatar :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="compact ? 30 : 42"
                          :selected="entry.value.id === owner" :phase="phases.get(entry.value.id)" />
                        <span v-if="!compact && inbox.latest.get(entry.value.id)?.preview && statusText(entry.value.id)" class="sr-only">{{ statusText(entry.value.id) }}</span>
                      </template>
                      <BotChannelAvatar v-else :members="source.catalog.assistants.filter(item => entry.value.settings.memberIds.includes(item.id))" :size="compact ? 30 : 42" />
                      <span class="catalog-copy">
                        <span class="catalog-line">
                          <strong class="truncate">{{ shortName(entry) }}</strong>
                          <BotChannelCounts v-if="entry.kind === 'channel' && hasCounts(entry.value.id)" :row="channelCounts.get(entry.value.id)" :compact="compact" :uncertain="uncertain" />
                          <span v-else-if="!compact && entry.kind === 'assistant' && role(entry)" class="catalog-role truncate">{{ role(entry) }}</span>
                          <span v-else-if="entry.kind === 'channel'" class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                            :aria-label="entry.value.settings.memberIds.length + ' 位成员'">
                            <Users class="size-3" aria-hidden="true" />{{ entry.value.settings.memberIds.length }}
                          </span>
                          <small v-if="compact && statusText(entry.value.id)" class="catalog-phase" :data-phase="phases.get(entry.value.id)">
                            {{ statusText(entry.value.id, true) }}
                          </small>
                          <CircleAlert v-if="blocked.has(entry.value.id)" class="text-destructive" aria-label="受阻" />
                          <time v-if="inbox.latest.has(entry.value.id)">{{ clock(inbox.latest.get(entry.value.id)?.at) }}</time>
                        </span>
                        <small v-if="!compact" class="block truncate"
                          :data-phase="!inbox.latest.get(entry.value.id)?.preview ? phases.get(entry.value.id) : undefined">
                          {{ inbox.latest.get(entry.value.id)?.preview || statusText(entry.value.id) || (source.replies ? '暂无消息' : '预览不可用') }}
                        </small>
                      </span>
                      <i v-if="inbox.unread.has(entry.value.id)" class="catalog-dot" aria-label="未读" />
                    </Button>
                    <div class="bot-entry-actions">
                      <DropdownMenu>
                        <DropdownMenuTrigger as-child>
                          <Button type="button" variant="ghost" size="icon-sm" class="bot-entry-action" :aria-label="entry.value.settings.name + ' 操作'">
                            <ChevronDown :size="15" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <div class="max-w-[230px] space-y-1 px-2 py-1.5 text-xs break-words">
                            <strong>{{ entry.value.settings.name }}</strong>
                            <p class="text-muted-foreground">{{ entryCaption(entry) }}</p>
                            <p v-if="entry.kind === 'assistant'" class="text-muted-foreground">{{ entry.value.settings.runtime.host }} · {{ entry.value.settings.runtime.model?.id || '默认模型' }}</p>
                          </div>
                          <DropdownMenuItem @select="pin(entry.value.id)"><Pin />{{ pinned.includes(entry.value.id) ? '取消常用' : '加入常用' }}</DropdownMenuItem>
                          <template v-if="!readOnly">
                            <DropdownMenuItem v-if="entry.kind === 'assistant'" @select="emit('session', entry.value.id)">新建话题</DropdownMenuItem>
                            <DropdownMenuItem v-if="entry.kind === 'assistant'" @select="emit('copy', entry.value)">复用配置新建</DropdownMenuItem>
                            <DropdownMenuItem @select="emit('move', entry.value.id, entry.value.settings.name, entry.value.folderId)">移动到文件夹</DropdownMenuItem>
                            <DropdownMenuItem @select="emit('archive', entry.value.id, entry.value.settings.name, false)">{{ entry.kind === 'assistant' ? '归档助手' : '归档频道' }}</DropdownMenuItem>
                          </template>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </div>
                <p v-if="!matching(folder.id).length && !filtering" class="bot-folder-empty">
                  {{ folder.id ? '拖入助手或频道到此文件夹' : '拖放到此处移出文件夹' }}
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </section>
      <section v-if="!filtering && entries.some(entry => entry.value.archived)" class="bot-folder">
        <Button type="button" variant="ghost" size="sm" :aria-expanded="showObjectsArchive" @click="showObjectsArchive = !showObjectsArchive">
          <ChevronDown :class="showObjectsArchive ? '' : '-rotate-90'" />已归档
        </Button>
        <div v-if="showObjectsArchive">
          <div v-for="entry in entries.filter(item => item.value.archived)" :key="entry.value.id">
            <div class="bot-entry" :data-active="entry.value.id === owner">
              <Button type="button" variant="ghost" size="sm" class="min-w-0 flex-1 justify-start" @click="launch(entry)">
                <span class="truncate">{{ entry.value.settings.name }}</span>
              </Button>
              <Button type="button" variant="ghost" size="sm" :disabled="pending"
                @click="emit('archive', entry.value.id, entry.value.settings.name, true)">恢复</Button>
              <Button v-if="entry.kind === 'assistant'" type="button" variant="ghost" size="sm" :disabled="pending"
                class="text-destructive hover:text-destructive" :aria-label="'删除助手 ' + entry.value.settings.name"
                @click="emit('deleteAssistant', entry.value, $event.currentTarget)">删除</Button>
              <Button v-else-if="source.capabilities?.deleteArchivedChannel" type="button" variant="ghost" size="sm" :disabled="pending"
                class="text-destructive hover:text-destructive" :aria-label="'删除频道 ' + entry.value.settings.name"
                @click="emit('deleteChannel', entry.value, $event.currentTarget)">删除</Button>
            </div>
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
