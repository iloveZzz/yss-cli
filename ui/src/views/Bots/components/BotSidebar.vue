<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Bot, ChevronDown, Folder, FolderPlus, Hash, LayoutGrid, ListTodo, MoreHorizontal, Plus, Search, Sparkles } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Assistant, BotCatalog, BotFolder, Channel, ConversationSummary } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import BotChannelAvatar from './BotChannelAvatar.vue'
import BotSessionRow from './BotSessionRow.vue'

const props = defineProps<{
  source: BotCatalog
  owner?: string
  conversation?: string
  lastSeen: Record<string, string>
  pending: boolean
  sessionBlocked: (id: string) => boolean
  overviewActive?: boolean
  overviewTotal?: number | null
  readOnly?: boolean
}>()
const emit = defineEmits<{
  openOverview: []
  openSetupGuide: []
  pick: [id: string]; create: [kind: 'assistant' | 'channel' | 'folder']; move: [id: string, name: string, folderId: string | null]
  fold: [folder: BotFolder]; rename: [folder: BotFolder]; remove: [folder: BotFolder]; session: [ownerId: string]
  copy: [assistant: Assistant]; archive: [id: string, name: string, archived: boolean]
  renameSession: [item: ConversationSummary, trigger: HTMLElement | undefined]; archiveSession: [item: ConversationSummary]
  deleteSession: [item: ConversationSummary, trigger: HTMLElement | undefined]
  deleteAssistant: [assistant: Assistant, trigger: EventTarget | null]
  deleteChannel: [channel: Channel, trigger: EventTarget | null]
}>()
type Entry = { kind: 'assistant'; value: Assistant } | { kind: 'channel'; value: Channel }
const query = shallowRef('')
const archiveOwner = shallowRef<string>()
const showArchive = computed(() => !!props.owner && archiveOwner.value === props.owner)
const showObjectsArchive = shallowRef(false)
const entries = computed<Entry[]>(() => [
  ...props.source.catalog.assistants.map(value => ({ kind: 'assistant' as const, value })),
  ...props.source.catalog.channels.map(value => ({ kind: 'channel' as const, value }))
])
const groups = computed(() => [...props.source.catalog.folders, { id: '', name: '未分组', collapsed: false }])
function matching(id: string) {
  const term = query.value.trim().toLocaleLowerCase()
  return entries.value.filter(entry => !entry.value.archived && (entry.value.folderId ?? '') === id &&
    (entry.value.settings.name + ' ' + entry.value.settings.title).toLocaleLowerCase().includes(term))
}
function launch(entry: Entry) {
  const owned = props.source.conversations.filter(row => row.ownerId === entry.value.id)
  const last = props.lastSeen[entry.value.id]
  const id = entry.kind === 'channel' ? entry.value.currentId : owned.find(row => row.id === last && !row.archived)?.id
    ?? owned.find(row => !row.archived)?.id ?? owned[0]?.id
  if (id) emit('pick', id)
}
function conversations(owner: string) {
  return props.source.conversations.filter(row => row.ownerId === owner && (!row.archived || showArchive.value))
}
function entryCaption(entry: Entry) {
  const settings = entry.value.settings
  const duplicate = entries.value.some(item => item.value.id !== entry.value.id && item.value.settings.name === settings.name
    && item.value.settings.title === settings.title)
  return [settings.title, duplicate ? entry.value.id.slice(0, 8) : ''].filter(Boolean).join(' · ')
}
</script>

<template>
  <nav class="bot-navigation" aria-label="助手与频道导航">
    <div class="bot-nav-head"><h2>助手与频道</h2>
      <DropdownMenu>
        <DropdownMenuTrigger as-child><Button size="icon" aria-label="新建"><Plus :size="16" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem v-if="!readOnly" @select="emit('openSetupGuide')"><Sparkles />用对话搭建</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'assistant')"><Bot />新建助手</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'channel')"><Hash />新建频道</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'folder')"><FolderPlus />新建文件夹</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div class="bot-nav-primary">
      <Button id="bot-nav-overview" type="button" variant="ghost" class="bot-entry-main bot-nav-overview"
        :data-active="!!overviewActive" :aria-current="overviewActive ? 'page' : undefined"
        @click="emit('openOverview')">
        <LayoutGrid :size="16" aria-hidden="true" />
        <span class="min-w-0 flex-1 text-left"><strong>总览</strong></span>
        <span v-if="overviewTotal !== undefined" class="bot-nav-badge tabular-nums" :data-unknown="overviewTotal === null">
          {{ overviewTotal === null ? '?' : overviewTotal }}
        </span>
      </Button>
      <Button variant="ghost" class="bot-entry-main bot-nav-deliveries" as-child>
        <RouterLink :to="{ name: 'bot-deliveries' }">
          <ListTodo :size="16" aria-hidden="true" />
          <span class="min-w-0 flex-1 text-left">工程任务</span>
        </RouterLink>
      </Button>
    </div>
    <div class="bot-nav-search relative"><Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2" aria-hidden="true" />
      <Input v-model="query" type="search" aria-label="搜索助手与频道" placeholder="搜索助手与频道" class="pl-8" /></div>
    <div v-scroll-edges class="bot-entries scroll-fade-y">
      <section v-for="folder in groups" v-show="folder.id ? !query.trim() || matching(folder.id).length : matching('').length" :key="folder.id" class="bot-folder">
        <header class="bot-folder-heading">
          <Button v-if="folder.id" size="sm" variant="ghost" :aria-expanded="!folder.collapsed || !!query.trim()"
            @click="!query.trim() && emit('fold', folder)">
            <ChevronDown :class="folder.collapsed && !query.trim() ? '-rotate-90' : ''" /><Folder />{{ folder.name }}
          </Button>
          <span v-else class="muted">{{ folder.name }}</span>
          <DropdownMenu v-if="folder.id">
            <DropdownMenuTrigger as-child><Button type="button" size="icon-sm" variant="ghost" :aria-label="folder.name + ' 文件夹操作'"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @select="emit('rename', folder)">重命名</DropdownMenuItem>
              <DropdownMenuItem @select="emit('remove', folder)">删除文件夹</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        <div v-if="!folder.collapsed || query.trim()">
          <div v-for="entry in matching(folder.id)" :key="entry.value.id">
            <div class="bot-entry" :data-active="entry.value.id === owner">
              <Button type="button" variant="ghost" class="bot-entry-main" :aria-current="entry.value.id === owner ? 'location' : undefined" @click="launch(entry)">
                <BotAvatar v-if="entry.kind === 'assistant'" :avatar="entry.value.settings.avatar" :identity="entry.value.id" :size="31" />
                <BotChannelAvatar v-else :members="source.catalog.assistants.filter(item => entry.value.settings.memberIds.includes(item.id))" :size="31" />
                <span class="min-w-0 text-left"><strong class="block truncate">{{ entry.value.settings.name }}</strong>
                  <small v-if="entryCaption(entry)" class="muted block truncate">{{ entryCaption(entry) }}</small></span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger as-child><Button type="button" variant="ghost" size="icon-sm" class="bot-entry-action" :aria-label="entry.value.settings.name + ' 操作'"><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem v-if="entry.kind === 'assistant'" @select="emit('session', entry.value.id)">新建会话</DropdownMenuItem>
                  <DropdownMenuItem v-if="entry.kind === 'assistant'" @select="emit('copy', entry.value)">复用配置新建</DropdownMenuItem>
                  <DropdownMenuItem @select="emit('move', entry.value.id, entry.value.settings.name, entry.value.folderId)">移动到文件夹</DropdownMenuItem>
                  <DropdownMenuItem @select="emit('archive', entry.value.id, entry.value.settings.name, false)">{{ entry.kind === 'assistant' ? '归档助手' : '归档频道' }}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div v-if="entry.kind === 'assistant' && entry.value.id === owner" class="bot-session-list">
              <BotSessionRow v-for="item in conversations(entry.value.id)" :key="item.id" :session="item"
                :current="item.id === conversation" :pending="pending || sessionBlocked(item.id)"
                @pick="emit('pick', $event)" @rename="(session, trigger) => emit('renameSession', session, trigger)" @archive="emit('archiveSession', $event)"
                @remove="(session, trigger) => emit('deleteSession', session, trigger)" />
              <Button v-if="source.conversations.some(item => item.ownerId === entry.value.id && item.archived)"
                variant="ghost" size="sm" :aria-expanded="showArchive" @click="archiveOwner = showArchive ? undefined : entry.value.id">{{ showArchive ? '隐藏归档' : '显示归档' }}</Button>
            </div>
          </div>
        </div>
      </section>
      <section v-if="entries.some(entry => entry.value.archived)" class="bot-folder">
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
            <div v-if="entry.value.id === owner" class="bot-session-list">
              <template v-for="row in source.conversations.filter(item => item.ownerId === entry.value.id)" :key="row.id">
                <BotSessionRow v-if="entry.kind === 'assistant' && row.archived" :session="row" owner-archived
                  :current="row.id === conversation" :pending="pending"
                  @pick="emit('pick', $event)" @remove="(session, trigger) => emit('deleteSession', session, trigger)" />
                <Button v-else type="button" variant="ghost" size="sm" class="bot-session"
                  :aria-current="row.id === conversation ? 'page' : undefined" @click="emit('pick', row.id)">{{ row.title }}</Button>
              </template>
            </div>
          </div>
        </div>
      </section>
      <p v-if="query.trim() && !groups.some(group => matching(group.id).length)" class="muted px-3 py-3">没有匹配的助手或频道</p>
    </div>
  </nav>
</template>
