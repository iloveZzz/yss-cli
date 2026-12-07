<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Archive, Bot as BotIcon, ChevronRight, Copy, Folder, FolderInput, FolderPlus, Hash, ListTodo, MoreHorizontal, Pencil, Plus, Search, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import BotFeltAvatar from './BotFeltAvatar.vue'
import BotWorkspaceIcon from './BotWorkspaceIcon.vue'
import ChannelAvatar from './ChannelAvatar.vue'
import { objectLabel, profiles, roundIsActive, type Bot, type Channel, type Conversation, type ObjectKind, type Session, type SidebarFolder } from './model'
import type { DeliveryTask } from './overview'

const props = defineProps<{
  bots: Bot[]
  channels: Channel[]
  folders: SidebarFolder[]
  assignments: Record<string, string>
  sessions: Session[]
  botId: string
  channelId: string
  sessionId: string
  creationPending: boolean
  pendingFor: (current?: Conversation) => Conversation['pending']
  overviewActive?: boolean
  overviewTotal?: number | null
  engineeringTasks?: DeliveryTask[]
  activeEngineeringId?: string
  engineeringActive?: boolean
}>()
const emit = defineEmits<{
  openOverview: []
  selectEngineering: [id: string]
  create: [kind: 'bot' | 'channel' | 'folder']
  selectBot: [id: string]
  selectChannel: [id: string]
  toggleFolder: [id: string, open: boolean]
  renameFolder: [id: string]
  deleteFolder: [id: string]
  moveEntry: [id: string, name: string]
  createSession: []
  selectSession: [id: string]
  copyBot: [id: string]
  archiveObject: [kind: ObjectKind, id: string]
  openCreationReceipt: []
}>()

const search = shallowRef('')
const archived = shallowRef(false)
const showArchivedObjects = shallowRef(false)
watch(() => props.botId, () => { archived.value = false })
const query = computed(() => search.value.trim().toLowerCase())
const entries = computed(() => {
  const botRows = props.bots.filter(bot => !bot.archived).map(bot => ({
    id: bot.id, name: objectLabel(bot, props.bots), subtitle: bot.title || profiles[bot.profile].label,
    kind: 'bot' as const, profile: bot.profile, members: [] as Bot[], status: '',
  }))
  const channelRows = props.channels.filter(channel => !channel.archived).map(channel => {
    const members = channel.memberIds.flatMap(id => {
      const member = props.bots.find(bot => bot.id === id)
      return member ? [member] : []
    })
    const conversation = channel.conversations[0]
    const round = conversation?.rounds.find(roundIsActive)
    return {
      id: channel.id, name: objectLabel(channel, props.channels), subtitle: channel.title || members.length + ' 位成员',
      kind: 'channel' as const, profile: undefined, members,
      status: props.pendingFor(conversation) ? '待核对' : round?.status === 'waiting' ? '待答复' : round ? '运行中' : '',
    }
  })
  return [...channelRows, ...botRows].filter(row => (row.name + ' ' + row.subtitle).toLowerCase().includes(query.value))
})
const groups = computed(() => {
  const groups = [...props.folders, { id: '', name: '未分组', collapsed: false }]
  return groups.map(group => ({
    ...group, rows: entries.value.filter(row => (props.assignments[row.id] || '') === group.id),
  })).filter(group => group.rows.length || (group.id && !query.value))
})
const visibleSessions = computed(() => props.sessions.filter(session => session.archived === archived.value))
const currentProfile = computed(() => props.bots.find(bot => bot.id === props.botId)?.profile)
const activeId = computed(() => props.overviewActive || props.engineeringActive ? '' : (props.botId || props.channelId))
const archivedObjects = computed(() => [
  ...props.bots.filter(bot => bot.archived).map(bot => ({ id: bot.id, kind: 'bot' as const, name: objectLabel(bot, props.bots) })),
  ...props.channels.filter(channel => channel.archived).map(channel => ({ id: channel.id, kind: 'channel' as const, name: objectLabel(channel, props.channels) })),
].filter(object => object.name.toLowerCase().includes(query.value)))
const activeBotArchived = computed(() => props.bots.some(bot => bot.id === props.botId && bot.archived))
</script>

<template>
  <div class="bot-navigation pi-history">
    <div class="nav-heading pi-history-heading">
      <h2>助手与频道</h2>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button id="workspace-create" size="icon" class="pi-history-new" aria-label="新建" title="新建"><Plus /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="workspace-menu">
          <DropdownMenuItem @select="emit('create', 'bot')"><BotIcon />新建助手</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'channel')"><Hash />新建频道</DropdownMenuItem>
          <DropdownMenuItem @select="emit('create', 'folder')"><FolderPlus />新建文件夹</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <Button v-if="creationPending" id="resume-creation-receipt" type="button" variant="outline" size="sm"
      class="creation-receipt-return" @click="emit('openCreationReceipt')">核对新建结果</Button>
    <Button id="nav-open-overview" type="button" variant="ghost" class="overview-nav-button pi-session-title"
      aria-label="Bot 工作区" :data-selected="!!overviewActive" :aria-current="overviewActive ? 'page' : undefined"
      @click="emit('openOverview')">
      <BotWorkspaceIcon compact />
      <span class="row-copy"><strong>Bot 工作区</strong></span>
      <span v-if="overviewTotal !== undefined" class="overview-nav-badge" :data-unknown="overviewTotal === null">
        {{ overviewTotal === null ? '?' : overviewTotal }}
      </span>
    </Button>
    <div class="bot-search pi-history-search">
      <Search :size="15" aria-hidden="true" />
      <Input v-model="search" aria-label="搜索助手与频道" placeholder="搜索助手与频道" />
    </div>
    <div class="navigation-scroll">
      <nav aria-label="助手与频道列表" class="workspace-groups">
        <Collapsible v-for="group in groups" :key="group.id" class="workspace-group"
          :open="!group.collapsed || !!query" @update:open="group.id && !query && emit('toggleFolder', group.id, $event)">
          <div v-if="group.id" class="workspace-group-heading">
            <CollapsibleTrigger as-child>
              <Button variant="ghost" class="group-toggle" :disabled="!!query" :aria-label="group.name" :title="group.name">
                <ChevronRight class="folder-chevron" /><Folder /><span>{{ group.name }}</span>
              </Button>
            </CollapsibleTrigger>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button :id="'folder-menu-' + group.id" size="icon" variant="ghost" class="workspace-row-menu"
                  :aria-label="group.name + ' 文件夹操作'" :title="group.name + ' 文件夹操作'"><MoreHorizontal /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="workspace-menu">
                <DropdownMenuItem @select="emit('renameFolder', group.id)"><Pencil />重命名文件夹</DropdownMenuItem>
                <DropdownMenuItem class="destructive-item" @select="emit('deleteFolder', group.id)"><Trash2 />删除文件夹</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div v-else-if="folders.length" class="unfiled-heading">未分组</div>
          <CollapsibleContent>
            <ul class="pi-history-list" :aria-label="group.name">
              <li v-for="row in group.rows" :key="row.id" :data-selected="row.id === activeId">
                <Button variant="ghost" class="bot-row pi-session-title" :aria-label="row.name"
                  :aria-current="row.id === activeId ? 'true' : undefined"
                  @click="row.kind === 'channel' ? emit('selectChannel', row.id) : emit('selectBot', row.id)">
                  <ChannelAvatar v-if="row.kind === 'channel'" :members="row.members" :size="30" />
                  <BotFeltAvatar v-else :profile="row.profile" :size="30" />
                  <span class="pi-session-copy row-copy"><strong>{{ row.name }}</strong>
                    <small>{{ row.status || row.subtitle }}</small>
                  </span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger as-child>
                    <Button :id="'entry-menu-' + row.id" size="icon" variant="ghost" class="workspace-row-menu"
                      :aria-label="row.name + ' 分组操作'" :title="row.name + ' 分组操作'"><MoreHorizontal /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" class="workspace-menu">
                    <DropdownMenuItem @select="emit('moveEntry', row.id, row.name)"><FolderInput />移动到文件夹</DropdownMenuItem>
                    <DropdownMenuItem v-if="row.kind === 'bot'" @select="emit('copyBot', row.id)"><Copy />复用配置新建</DropdownMenuItem>
                    <DropdownMenuItem @select="emit('archiveObject', row.kind, row.id)"><Archive />{{ row.kind === 'bot' ? '归档助手' : '归档频道' }}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            </ul>
            <p v-if="!group.rows.length" class="pi-history-note">文件夹为空</p>
          </CollapsibleContent>
        </Collapsible>
        <p v-if="!entries.length && !archivedObjects.length" class="pi-history-note">{{ query ? '没有匹配的助手或频道' : '从新建助手开始' }}</p>
      </nav>

      <Collapsible v-if="archivedObjects.length" v-model:open="showArchivedObjects" class="workspace-archive-list">
        <CollapsibleTrigger as-child>
          <Button variant="ghost" class="group-toggle"><Archive />归档助手与频道 <span class="field-note">{{ archivedObjects.length }}</span></Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul class="pi-history-list">
            <li v-for="object in archivedObjects" :key="object.id">
              <Button variant="ghost" class="bot-row pi-session-title" :aria-current="object.id === activeId ? 'true' : undefined"
                @click="object.kind === 'bot' ? emit('selectBot', object.id) : emit('selectChannel', object.id)">
                <component :is="object.kind === 'bot' ? BotIcon : Hash" aria-hidden="true" />
                <span class="row-copy">{{ object.name }}</span>
              </Button>
            </li>
          </ul>
        </CollapsibleContent>
      </Collapsible>

      <div class="nav-heading pi-history-heading sessions-heading">
        <Button variant="ghost" class="overview-engineering-nav" @click="emit('selectEngineering', '')">
          <ListTodo aria-hidden="true" />工程任务
        </Button>
      </div>
      <template v-if="engineeringTasks?.length">
        <nav aria-label="工程任务列表">
          <ul class="pi-history-list">
            <li v-for="task in engineeringTasks" :key="task.id" :data-selected="task.id === activeEngineeringId">
              <Button variant="ghost" class="session-row pi-session-title"
                :aria-current="task.id === activeEngineeringId ? 'page' : undefined"
                @click="emit('selectEngineering', task.id)">
                <ListTodo :size="15" aria-hidden="true" />
                <span class="pi-history-folder-title">{{ task.title }}</span>
              </Button>
            </li>
          </ul>
        </nav>
      </template>

      <template v-if="botId && !overviewActive && !engineeringActive">
      <div class="nav-heading pi-history-heading sessions-heading">
        <h2>{{ archived ? '归档会话' : '会话' }}</h2>
        <div>
          <Button size="icon" variant="ghost" :aria-label="archived ? '返回会话列表' : '查看归档会话'"
            :aria-pressed="archived" :title="archived ? '返回会话列表' : '查看归档会话'" @click="archived = !archived"><Archive /></Button>
          <Button v-if="!activeBotArchived" size="icon" variant="ghost" aria-label="新建会话" title="新建会话"
            @click="archived = false; emit('createSession')"><Plus /></Button>
        </div>
      </div>
      <nav aria-label="当前 Bot 的会话">
        <ul class="pi-history-list">
          <li v-for="session in visibleSessions" :key="session.id" :data-selected="session.id === sessionId">
            <Button variant="ghost" class="session-row pi-session-title"
              :aria-current="session.id === sessionId ? 'true' : undefined" @click="emit('selectSession', session.id)">
              <BotFeltAvatar :profile="currentProfile" :size="22" />
              <span class="pi-history-folder-title">{{ session.title }}</span>
              <span v-if="pendingFor(session) || session.rounds.some(roundIsActive)" class="session-status">
                {{ pendingFor(session) ? '待核对' : session.rounds.some(round => round.status === 'waiting') ? '待答复' : '运行中' }}
              </span>
            </Button>
          </li>
        </ul>
        <p v-if="!visibleSessions.length" class="pi-history-note">{{ archived ? '暂无归档会话' : '暂无会话' }}</p>
      </nav>
      </template>
    </div>
  </div>
</template>
