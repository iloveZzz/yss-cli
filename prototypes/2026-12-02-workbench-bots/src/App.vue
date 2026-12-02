<script setup lang="ts">
import { computed, nextTick, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { useMediaQuery, usePreferredReducedMotion } from '@vueuse/core'
import {
  AlertCircle, ArrowLeft, ArrowUp, AtSign, Check, ChevronDown, FlaskConical,
  FolderOpen, LockKeyhole, MoreHorizontal, PanelLeft, Plus, RotateCcw, Settings2, Shield, Square, UserRound,
} from '@lucide/vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useGlassHighlight } from '@/hooks/useGlassHighlight'
import BotFeltAvatar from './BotFeltAvatar.vue'
import BotFields from './BotFields.vue'
import ChannelAvatar from './ChannelAvatar.vue'
import ChannelFields from './ChannelFields.vue'
import WorkspaceNavigation from './WorkspaceNavigation.vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
import BotTaskSurface from './BotTaskSurface.vue'
import { useBotWorkspace } from './useBotWorkspace'
import {
  engines, models, objectLabel, roundIsActive, scenes, statusLabel, type BotConfig, type ChannelConfig, type Engine, type Grant, type ModelChoice, type Round, type Scene,
} from './model'

const wideNavigation = useMediaQuery('(min-width: 960px)')
const wideSettings = useMediaQuery('(min-width: 1280px)')
const compactNav = shallowRef(false)
const compactPanel = shallowRef(false)
const historyOpen = shallowRef(true)
watch(wideNavigation, wide => { if (wide) compactNav.value = false })
watch(wideSettings, wide => { if (wide) compactPanel.value = false })
const preferredMotion = usePreferredReducedMotion()
const staticGlass = useMediaQuery('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
const { moveGlassHighlight, clearGlassHighlight } = useGlassHighlight(
  () => preferredMotion.value === 'no-preference' && !staticGlass.value,
)
watch([preferredMotion, staticGlass], clearGlassHighlight)
const sceneParam = new URLSearchParams(window.location.search).get('scene')
const initialScene = scenes.find(item => item.id === sceneParam)?.id || 'sample'
const unknownScene = shallowRef(!!sceneParam && !scenes.some(item => item.id === sceneParam))
const workspace = useBotWorkspace(initialScene)
const {
  scene, data, bot, channel, members, botSessions, channelConversation, session, recipient, runtime,
  project, pending, activeRun, visibleRounds, ready, permission, permissionText, canGrant, canSend, stopping,
} = workspace

const settingsOpen = shallowRef(scene.value === 'channel' || scene.value === 'channel-running')
const navVersion = shallowRef(0)
const recipientMenuOpen = shallowRef(false)
const channelName = computed(() => channel.value && objectLabel(channel.value, data.value.channels))
const recipientName = computed(() => recipient.value && objectLabel(recipient.value, data.value.bots))
const title = computed(() => channelName.value || session.value?.title || 'Bot 工作区')
const subtitle = computed(() => channel.value
  ? members.value.length + ' 位成员 · ' + (session.value?.archived ? '历史 · ' : '') + session.value?.title
  : (bot.value?.name || 'YSS 工作台') + (session.value?.archived ? ' · 已归档' : ''))
const dockedNavigation = computed(() => !unknownScene.value && wideNavigation.value && historyOpen.value)
const dockedSettings = computed(() => !unknownScene.value && wideSettings.value && settingsOpen.value && !!data.value.selected.id)
const rightTitle = computed(() => channel.value ? '频道设置' : '助手设置')
const canStartNew = computed(() => {
  const current = channel.value?.conversations[0]
  return !!current && !current.pending && !current.rounds.some(roundIsActive)
})

const messageScroll = useTemplateRef<HTMLElement>('messageScroll')
const rightPane = useTemplateRef<HTMLElement>('rightPane')
const readingPositions = new Map<string, { top: number; following: boolean }>()
const lastRound = computed(() => visibleRounds.value.at(-1))

function trackReading() {
  const area = messageScroll.value
  if (!area || !session.value) return
  readingPositions.set(session.value.id, {
    top: area.scrollTop,
    following: area.scrollHeight - area.clientHeight - area.scrollTop <= 24,
  })
}

watch([
  messageScroll, () => session.value?.id, () => lastRound.value?.id, () => lastRound.value?.answer,
  () => lastRound.value?.status, () => session.value?.disconnected, navVersion,
], ([area, id], [previousArea, previousId]) => {
  if (!area || !id) return
  const position = readingPositions.get(id)
  if (!position || position.following) area.scrollTop = area.scrollHeight
  else if (area !== previousArea || id !== previousId) area.scrollTop = position.top
}, { flush: 'post' })

watch([navVersion, () => data.value.selected.id], () => {
  if (rightPane.value) rightPane.value.scrollTop = 0
}, { flush: 'post' })

function loadScene(next: Scene, restart = false) {
  if (restart) workspace.reset()
  else workspace.switchScene(next)
  unknownScene.value = false
  compactNav.value = false
  compactPanel.value = false
  recipientMenuOpen.value = false
  settingsOpen.value = next === 'channel' || next === 'channel-running'
  historyOpen.value = true
  dialog.value = null
  for (const record of [botDrafts, channelDrafts, settingsErrors]) {
    for (const id of Object.keys(record)) delete record[id]
  }
  settingsSaved.value = ''
  readingPositions.clear()
  navVersion.value++
  const url = new URL(window.location.href)
  url.searchParams.set('scene', next)
  try { history.replaceState(history.state, '', url) } catch { /* File previews may block URL changes. */ }
}

function focusDraft() {
  nextTick(() => document.getElementById('pi-workspace-draft')?.focus())
}
function pick(kind: 'bot' | 'channel', id: string) {
  workspace.pick(kind, id)
  compactNav.value = false
  compactPanel.value = false
  recipientMenuOpen.value = false
}
function selectSession(id: string) {
  workspace.selectSession(id)
  compactNav.value = false
}
function createSession() {
  workspace.createSession()
  compactNav.value = false
  focusDraft()
}

let panelInvoker: HTMLElement | null = null
function showSettings(event: Event) {
  if (wideSettings.value) settingsOpen.value = !settingsOpen.value
  else {
    panelInvoker = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    compactPanel.value = true
  }
}
function returnPanelFocus(event: Event) {
  event.preventDefault()
  if (!panelInvoker?.isConnected) panelInvoker = document.getElementById('open-object-settings')
  panelInvoker?.focus()
}
function readHistory(id: string) {
  workspace.readHistory(id)
  if (compactPanel.value) {
    compactPanel.value = false
    nextTick(() => { panelInvoker = document.getElementById('return-current-dialogue') })
  }
}
function returnToCurrent() {
  if (channel.value) workspace.pick('channel', channel.value.id)
  focusDraft()
}

const botDrafts = reactive<Record<string, BotConfig>>({})
const channelDrafts = reactive<Record<string, ChannelConfig>>({})
const settingsErrors = reactive<Record<string, string>>({})
const settingsSaved = shallowRef('')
const settingsProps = computed(() => {
  const id = data.value.selected.id
  return {
    bot: bot.value, channel: channel.value, bots: data.value.bots, members: members.value,
    botDraft: bot.value ? botDrafts[id] ?? bot.value : undefined,
    channelDraft: channel.value ? channelDrafts[id] ?? channel.value : undefined,
    error: settingsErrors[id] || '', saved: settingsSaved.value === id,
    canStartNew: canStartNew.value, viewedHistory: data.value.viewedHistory,
  }
})
function updateBotSettings(config: BotConfig) {
  const id = bot.value?.id
  if (!id) return
  botDrafts[id] = config
  settingsErrors[id] = ''
  settingsSaved.value = ''
}
function updateChannelSettings(config: ChannelConfig) {
  const id = channel.value?.id
  if (!id) return
  channelDrafts[id] = config
  settingsErrors[id] = ''
  settingsSaved.value = ''
}
function saveSettings() {
  const id = data.value.selected.id
  const { botDraft, channelDraft } = settingsProps.value
  const error = channelDraft ? workspace.saveChannel(channelDraft, id) : botDraft ? workspace.saveBot(botDraft, id) : ''
  settingsErrors[id] = error
  if (!error) {
    delete botDrafts[id]
    delete channelDrafts[id]
    settingsSaved.value = id
  }
}
const settingsEvents = {
  updateBot: updateBotSettings, updateChannel: updateChannelSettings, save: saveSettings,
  newDialogue: showNewDialogue, history: readHistory,
}

type DialogKind = 'bot' | 'channel' | 'folder' | 'move' | 'delete-folder' | 'new-dialogue' | 'scope' | 'grant' | 'rename'
const dialog = shallowRef<DialogKind | null>(null)
const dialogError = shallowRef('')
const botForm = shallowRef<BotConfig>({ name: '', title: '', profile: 'none', instruction: '', engine: 'Pi', model: 'default' })
const channelForm = shallowRef<ChannelConfig>({ name: '', title: '', instruction: '', memberIds: [], defaultBotId: '' })
const editingName = shallowRef('')
const folderId = shallowRef('')
const moveForm = reactive({ entryId: '', entryName: '', target: 'unfiled' })
const stagedScope = reactive({ projectId: '', engine: 'Pi' as Engine, model: 'default' as ModelChoice })
const stagedProject = computed(() => data.value.projects.find(item => item.id === stagedScope.projectId))
const grantPreview = shallowRef<Grant | null>(null)
let restoreFocusTo: HTMLElement | null = null
let focusComposerOnClose = false
let mentionFromComposer = false

function openDialog(kind: DialogKind, invoker = document.activeElement) {
  restoreFocusTo = invoker instanceof HTMLElement ? invoker : null
  focusComposerOnClose = false
  dialogError.value = ''
  dialog.value = kind
}
function openFromNav(kind: DialogKind, invokerId: string) {
  const invoker = document.getElementById(compactNav.value ? 'nav-open' : invokerId)
  compactNav.value = false
  nextTick(() => openDialog(kind, invoker))
}
function showCreate(kind: 'bot' | 'channel' | 'folder', fromNav = true) {
  botForm.value = { name: '', title: '', profile: 'none', instruction: '', engine: 'Pi', model: 'default' }
  channelForm.value = { name: '', title: '', instruction: '', memberIds: [], defaultBotId: '' }
  folderId.value = ''
  editingName.value = ''
  if (fromNav) openFromNav(kind, 'workspace-create')
  else openDialog(kind)
}
function saveNewObject(kind: 'bot' | 'channel') {
  const error = kind === 'bot' ? workspace.saveBot(botForm.value) : workspace.saveChannel(channelForm.value)
  dialogError.value = error
  if (error) {
    nextTick(() => {
      const content = document.querySelector('[data-slot="dialog-content"][data-state="open"]')
      content?.querySelector<HTMLElement>('[aria-invalid="true"], [aria-label="搜索助手"]')?.focus()
    })
    return
  }
  focusComposerOnClose = true
  dialog.value = null
}
function showFolder(kind: 'folder' | 'delete-folder', id: string) {
  const target = data.value.folders.find(item => item.id === id)
  if (!target) return
  folderId.value = id
  editingName.value = target.name
  openFromNav(kind, 'folder-menu-' + id)
}
function saveFolder() {
  dialogError.value = workspace.saveFolder(editingName.value, folderId.value || undefined)
  if (!dialogError.value) dialog.value = null
}
function deleteFolder() {
  workspace.removeFolder(folderId.value)
  dialog.value = null
}
function showMove(id: string, name: string) {
  Object.assign(moveForm, { entryId: id, entryName: name, target: data.value.assignments[id] || 'unfiled' })
  openFromNav('move', 'entry-menu-' + id)
}
function moveEntry() {
  workspace.moveEntry(moveForm.entryId, moveForm.target === 'unfiled' ? '' : moveForm.target)
  dialog.value = null
}
const navProps = computed(() => ({
  bots: data.value.bots, channels: data.value.channels, folders: data.value.folders, assignments: data.value.assignments,
  sessions: botSessions.value, botId: bot.value?.id || '', channelId: channel.value?.id || '', sessionId: session.value?.id || '',
}))
const navEvents = {
  create: showCreate, selectBot: (id: string) => pick('bot', id), selectChannel: (id: string) => pick('channel', id),
  createSession, selectSession, renameFolder: (id: string) => showFolder('folder', id),
  deleteFolder: (id: string) => showFolder('delete-folder', id), moveEntry: showMove,
  toggleFolder: (id: string, open: boolean) => {
    const target = data.value.folders.find(item => item.id === id)
    if (target) target.collapsed = !open
  },
}

function showScope() {
  if (!session.value) return
  stagedScope.projectId = session.value.projectId
  stagedScope.engine = runtime.value?.engine ?? 'Pi'
  stagedScope.model = runtime.value?.model ?? 'default'
  openDialog('scope')
}
function applyScope() {
  workspace.applyScope(stagedScope)
  dialog.value = null
}
function previewGrant() {
  if (!canGrant.value) return
  grantPreview.value = workspace.grantBasis()
  if (grantPreview.value) openDialog('grant')
}
function acceptGrant() {
  if (grantPreview.value) workspace.acceptGrant(grantPreview.value)
  dialog.value = null
}
function showRename() {
  editingName.value = session.value?.title || ''
  openDialog('rename', document.getElementById('session-menu'))
}
function renameSession() {
  if (!session.value || !editingName.value.trim()) return
  session.value.title = editingName.value.trim()
  dialog.value = null
}
function changeArchive() {
  if (!session.value || activeRun.value || pending.value) return
  session.value.archived = !session.value.archived
}
function showNewDialogue() {
  if (canStartNew.value) openDialog('new-dialogue')
}
function startNewDialogue() {
  if (!workspace.startNewDialogue()) return
  focusComposerOnClose = !compactPanel.value
  dialog.value = null
}
function openFocus(event: Event) {
  const target = document.getElementById('safe-dialog-action')
  if (!target) return
  event.preventDefault()
  target.focus()
}
function returnDialogFocus(event: Event) {
  event.preventDefault()
  let target = focusComposerOnClose ? document.getElementById('pi-workspace-draft') : restoreFocusTo
  if (target?.id && !target.isConnected) target = document.getElementById(target.id)
  const fallback = document.getElementById('workspace-create') || document.getElementById('nav-open')
    || document.getElementById('pi-workspace-draft')
  if (target?.isConnected && target !== document.body) target.focus()
  else fallback?.focus()
}
function returnNavFocus(event: Event) {
  if (dialog.value) event.preventDefault()
}

function send() {
  const id = workspace.send()
  if (!id) return
  if (session.value) readingPositions.delete(session.value.id)
}
function roundAssistantName(round: Round) {
  const assistant = round.assistant
  if (!assistant) return bot.value?.name
  const currentLabel = objectLabel(assistant, data.value.bots)
  return currentLabel !== assistant.name ? currentLabel : assistant.label || assistant.name
}
function chooseRecipient(id: string) {
  workspace.selectRecipient(id)
  mentionFromComposer = true
}
function closeRecipientMenu(event: Event) {
  if (!mentionFromComposer) return
  event.preventDefault()
  mentionFromComposer = false
  focusDraft()
}
function onComposerKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const field = event.target
  if (event.key === '@' && channelConversation.value && !pending.value) {
    if (field instanceof HTMLTextAreaElement && (field.selectionStart === 0 || /\s/u.test(field.value.charAt(field.selectionStart - 1)))) {
      event.preventDefault()
      mentionFromComposer = true
      recipientMenuOpen.value = true
    }
    return
  }
  if (event.key !== 'Enter' || event.shiftKey) return
  event.preventDefault()
  send()
}
</script>

<template>
  <div class="app-shell" @pointermove.passive="moveGlassHighlight" @pointerleave="clearGlassHighlight">
    <div class="bot-shell pi-workspace" :data-history="dockedNavigation" :data-inline-summary="dockedSettings"
      :data-object-settings="dockedSettings">
      <Transition name="pi-panel">
        <aside v-if="dockedNavigation" class="left-pane pi-history-pane" aria-label="助手与频道导航">
          <WorkspaceNavigation :key="navVersion" v-bind="navProps" v-on="navEvents" />
        </aside>
      </Transition>

      <main class="chat pi-stage workbench-view">
        <header class="chat-head pi-bar">
          <Button v-if="wideNavigation && !unknownScene" size="icon" variant="ghost" :aria-expanded="historyOpen"
            aria-label="切换助手与频道列表" title="助手与频道" @click="historyOpen = !historyOpen"><PanelLeft /></Button>
          <Sheet v-if="!wideNavigation && !unknownScene" v-model:open="compactNav">
            <SheetTrigger as-child>
              <Button id="nav-open" size="icon" variant="ghost" aria-label="打开助手与频道列表"><PanelLeft /></Button>
            </SheetTrigger>
            <SheetContent side="left" class="nav-sheet pi-sheet pi-history-sheet" @close-auto-focus="returnNavFocus">
              <SheetTitle class="sr-only">助手与频道</SheetTitle>
              <SheetDescription class="sr-only">查找助手、频道或切换会话。</SheetDescription>
              <WorkspaceNavigation :key="navVersion" v-bind="navProps" v-on="navEvents" />
            </SheetContent>
          </Sheet>

          <div class="chat-title pi-bar-identity">
            <ChannelAvatar v-if="channel" :members="members" :size="36" />
            <BotFeltAvatar v-else :profile="bot?.profile" :size="35" />
            <div class="pi-bar-copy">
              <h1>{{ title }}</h1>
              <span>{{ subtitle }}</span>
            </div>
          </div>
          <div v-if="(bot || channel) && !unknownScene" class="chat-actions">
            <Button id="open-object-settings" size="icon" variant="ghost" :aria-label="channel ? '频道设置' : '助手设置'"
              :aria-expanded="dockedSettings || compactPanel"
              :title="channel ? '频道设置' : '助手设置'" @click="showSettings"><Settings2 /></Button>
            <DropdownMenu v-if="bot && session">
              <DropdownMenuTrigger as-child>
                <Button id="session-menu" size="icon" variant="ghost" aria-label="会话操作" title="会话操作"><MoreHorizontal /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem @select="showRename">重命名会话</DropdownMenuItem>
                <DropdownMenuItem :disabled="!!activeRun || !!pending" @select="changeArchive">
                  {{ session.archived ? '恢复会话' : '归档会话' }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <Sheet v-if="!wideSettings && (bot || channel) && !unknownScene" v-model:open="compactPanel">
            <SheetContent class="pi-sheet result-sheet" @close-auto-focus="returnPanelFocus">
              <div class="pi-sheet-header">
                <SheetTitle>{{ rightTitle }}</SheetTitle>
                <SheetDescription class="sr-only">编辑当前选中对象的设置。</SheetDescription>
              </div>
              <div class="pi-sheet-body">
                <WorkspaceSettings :key="navVersion + '-' + data.selected.id" v-bind="settingsProps" v-on="settingsEvents" />
              </div>
            </SheetContent>
          </Sheet>
          <div class="prototype-controls">
            <Select :model-value="scene" @update:model-value="loadScene($event as Scene)">
              <SelectTrigger class="scene-select" aria-label="演练场景">
                <FlaskConical :size="14" aria-hidden="true" /><SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="item in scenes" :key="item.id" :value="item.id">{{ item.label }}</SelectItem>
              </SelectContent>
            </Select>
            <Button size="icon" variant="ghost" aria-label="重置演练" title="重置演练" @click="loadScene(scene, true)"><RotateCcw /></Button>
          </div>
        </header>

        <div v-if="unknownScene" class="unknown-scene pi-transcript">
          <Alert role="alert"><AlertCircle /><AlertDescription>找不到指定的演练场景。请选择上方已有场景。</AlertDescription></Alert>
        </div>
        <div v-else-if="!bot && !channel" class="workspace-empty pi-transcript pi-new-session">
          <span class="pi-welcome-icon"><BotFeltAvatar :size="57" /></span>
          <h2>创建你的第一位助手</h2>
          <p>为助手设定职责，之后可单聊或把它加入频道。</p>
          <Button @click="showCreate('bot', false)"><Plus />新建助手</Button>
        </div>
        <div v-else-if="!session" class="workspace-empty pi-transcript pi-new-session">
          <span class="pi-welcome-icon"><BotFeltAvatar :profile="bot?.profile" :size="57" /></span>
          <h2>与 {{ bot?.name }} 开启会话</h2>
          <Button @click="createSession"><Plus />新建会话</Button>
        </div>
        <template v-else>
          <section :key="session.id" ref="messageScroll" class="message-scroll pi-conversation" :aria-label="channel ? '频道消息' : '会话消息'"
            @scroll.passive="trackReading">
            <div v-if="!visibleRounds.length" class="chat-start pi-transcript pi-new-session">
              <span class="pi-welcome-icon">
                <ChannelAvatar v-if="channel" :members="members" :size="56" />
                <BotFeltAvatar v-else :profile="bot?.profile" :size="57" />
              </span>
              <h2>{{ channel ? '开始频道对话' : '与 ' + bot?.name + ' 对话' }}</h2>
              <p v-if="channel">{{ channel.title || '向默认助手发送消息，或输入 @ 选择成员。' }}</p>
              <p v-else>{{ bot?.instruction || '输入任务后开始。可以在运行设置选择已登记工程。' }}</p>
            </div>
            <div v-else class="message-flow pi-transcript">
              <article v-for="round in visibleRounds" :key="round.id" class="round-card pi-turn pi-round" :aria-label="round.id"
                :data-live-turn="roundIsActive(round)">
                <div class="user-message conversation-user">
                  <div class="message-meta"><UserRound :size="14" aria-hidden="true" /><span>你</span><time v-if="round.time">{{ round.time }}</time></div>
                  <p class="conversation-message-body">{{ round.prompt }}</p>
                </div>
                <div class="bot-message">
                  <BotFeltAvatar :profile="round.assistant?.profile ?? bot?.profile" :size="27" />
                  <div class="bot-message-content">
                    <div class="message-meta"><strong>{{ roundAssistantName(round) }}</strong><span v-if="round.status !== 'done'" :data-status="round.status">
                      {{ stopping.has(round.id) ? '停止结果待核对' : statusLabel[round.status] }}
                    </span></div>
                    <div v-if="session.disconnected && round === visibleRounds.at(-1)" class="activity-line">
                      <AlertCircle :size="15" />已中断实时更新，等待补读。
                    </div>
                    <BotTaskSurface v-else :round="round" :conversation-id="session.id" :assistant-name="roundAssistantName(round)"
                      :allow-reply="!session.archived && !pending && activeRun?.id === round.id"
                      :stopping="stopping.has(round.id)" :show-failure-demo="scene === 'task-retry'"
                      @choose="workspace.chooseAnswer" @draft="workspace.draftAnswer" @submit="workspace.submitAnswer" />
                  </div>
                </div>
              </article>
            </div>
          </section>

          <div v-if="channel && session.archived" class="composer-zone pi-composer-wrap">
            <div v-if="session.draft" class="history-draft"><strong>原对话草稿</strong><p>{{ session.draft }}</p></div>
            <div class="composer-alert" role="status">
              <span>正在查看历史对话</span>
              <Button id="return-current-dialogue" type="button" variant="outline" @click="returnToCurrent"><ArrowLeft />返回当前对话</Button>
            </div>
          </div>
          <div v-else-if="session.archived" class="composer-zone pi-composer-wrap">
            <div class="composer-alert" role="status">当前会话已归档，可以回看或恢复。<Button variant="outline" @click="changeArchive">恢复会话</Button></div>
          </div>
          <div v-else class="composer-zone pi-composer-wrap">
            <div v-if="pending" class="composer-alert" role="status">
              <span><AlertCircle :size="16" />受理结果待核对</span>
              <Button size="sm" variant="outline" @click="workspace.checkReceipt">核对回执</Button>
            </div>
            <div v-if="session.disconnected" class="composer-alert" role="status">
              <span><AlertCircle :size="16" />实时连接已中断</span>
              <Button size="sm" variant="outline" @click="session.disconnected = false">补读原轮次</Button>
            </div>
            <div v-if="session.unavailable" class="composer-alert" role="status">
              <span><AlertCircle :size="16" />原生续接不可用</span>
              <Button v-if="channel" size="sm" variant="outline" @click="showNewDialogue">开始新对话</Button>
              <Button v-else size="sm" variant="outline" @click="createSession">新建会话</Button>
            </div>
            <div v-if="!ready && recipient" class="composer-alert" role="status">
              <span><AlertCircle :size="16" />{{ recipientName }} 的 {{ runtime?.engine }} 登录未就绪，草稿可继续编辑。</span>
            </div>
            <div v-if="session.notice" class="composer-alert" role="status">{{ session.notice }}</div>
            <p v-if="activeRun?.status === 'waiting' && !pending" class="composer-waiting" role="status">
              请在上方的问题卡内答复。可在此准备下一轮草稿。
            </p>
            <form :aria-label="channel ? '发送频道任务' : '发送 Bot 任务'" @submit.prevent="send">
              <InputGroup class="composer pi-composer" data-glass-surface>
                <InputGroupTextarea id="pi-workspace-draft" v-model="session.draft" aria-label="本轮任务" rows="2" :disabled="!!pending"
                  :placeholder="activeRun ? '准备下一轮任务' : channel ? '发消息，输入 @ 选择成员' : '给 ' + bot?.name + ' 发一项任务'"
                  @keydown="onComposerKey" />
                <InputGroupAddon align="block-end" class="composer-actions pi-composer-tools">
                  <div class="composer-settings">
                    <Button type="button" variant="ghost" :disabled="!!activeRun || !!pending"
                      class="scope-trigger" aria-label="运行设置" @click="showScope">
                      <FolderOpen aria-hidden="true" /><span>{{ project?.name || '独立会话' }}</span><ChevronDown aria-hidden="true" />
                    </Button>
                    <span class="permission" :data-permission="permission"><Shield :size="13" aria-hidden="true" />{{ permissionText }}</span>
                    <Button v-if="canGrant && !session.grant" type="button" variant="ghost" size="sm" @click="previewGrant">
                      <LockKeyhole />申请本轮编辑
                    </Button>
                    <Button v-if="session.grant" type="button" variant="ghost" size="sm" @click="session.grant = null">撤回授权</Button>
                  </div>
                  <div class="composer-submit">
                    <span v-if="runtime" class="engine pi-model-button">{{ runtime.engine }} · {{ models[runtime.model] }}</span>
                    <DropdownMenu v-if="channel" v-model:open="recipientMenuOpen" :modal="false">
                      <DropdownMenuTrigger as-child>
                        <Button type="button" variant="ghost" size="sm" class="recipient-trigger"
                          aria-label="选择接手助手" :disabled="!!pending">
                          <AtSign /><span :title="recipientName">{{ recipientName || '重新选择' }}</span>
                          <small v-if="recipient">{{ channelConversation?.recipientId ? '点名' : '默认' }}</small>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="top" align="end" class="workspace-menu recipient-menu" @close-auto-focus="closeRecipientMenu">
                        <DropdownMenuItem @select="chooseRecipient('')">
                          <AtSign />使用默认助手<Check v-if="recipient && !channelConversation?.recipientId" class="menu-check" />
                        </DropdownMenuItem>
                        <DropdownMenuItem v-for="member in members" :key="member.id" class="recipient-choice" @select="chooseRecipient(member.id)">
                          <BotFeltAvatar :profile="member.profile" :size="27" />
                          <span class="pi-session-copy"><strong>{{ objectLabel(member, data.bots) }}</strong><small v-if="member.title">{{ member.title }}</small></span>
                          <Check v-if="member.id === recipient?.id && channelConversation?.recipientId" class="menu-check" />
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <Button v-if="activeRun && !pending" type="button" size="icon" class="pi-send"
                      :disabled="stopping.has(activeRun.id)" aria-label="停止运行" title="停止运行" @click="workspace.stop"><Square /></Button>
                    <Button v-else type="submit" size="icon" class="pi-send" :disabled="!canSend" aria-label="发送任务" title="发送任务"><ArrowUp /></Button>
                  </div>
                </InputGroupAddon>
              </InputGroup>
            </form>
            <div class="composer-hint"><span>{{ channel ? '@ 选择成员 · ' : '' }}Enter 发送 · Shift + Enter 换行</span><span>演练数据</span></div>
          </div>
        </template>
        <Transition name="pi-panel">
          <aside v-if="dockedSettings" ref="rightPane" class="right-pane pi-summary" :aria-label="rightTitle">
            <div class="right-heading"><h2>{{ rightTitle }}</h2></div>
            <WorkspaceSettings :key="navVersion + '-' + data.selected.id" v-bind="settingsProps" v-on="settingsEvents" />
          </aside>
        </Transition>
      </main>
    </div>

    <Dialog :open="!!dialog && dialog !== 'scope'" @update:open="!$event && (dialog = null)">
      <DialogContent class="bot-dialog pi-sheet" @open-auto-focus="openFocus" @close-auto-focus="returnDialogFocus">
        <template v-if="dialog === 'bot'">
          <DialogHeader>
            <DialogTitle>新建助手</DialogTitle>
            <DialogDescription>选择角色和运行默认值，保存后开始单聊。</DialogDescription>
          </DialogHeader>
          <form class="dialog-form" novalidate @submit.prevent="saveNewObject('bot')">
            <BotFields v-model="botForm" :error="dialogError" @change="dialogError = ''" />
            <DialogFooter><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">保存助手</Button></DialogFooter>
          </form>
        </template>

        <template v-else-if="dialog === 'channel'">
          <DialogHeader>
            <DialogTitle>新建频道</DialogTitle>
            <DialogDescription>选择一起讨论的助手，并指定一位默认接手。</DialogDescription>
          </DialogHeader>
          <form class="dialog-form" novalidate @submit.prevent="saveNewObject('channel')">
            <ChannelFields v-model="channelForm" creating :bots="data.bots" :error="dialogError" @change="dialogError = ''" />
            <DialogFooter><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">创建</Button></DialogFooter>
          </form>
        </template>

        <template v-else-if="dialog === 'folder'">
          <DialogHeader>
            <DialogTitle>{{ folderId ? '重命名文件夹' : '新建文件夹' }}</DialogTitle>
            <DialogDescription>用左栏文件夹一起整理助手和频道。</DialogDescription>
          </DialogHeader>
          <form class="dialog-form" novalidate @submit.prevent="saveFolder">
            <div class="field">
              <Label for="folder-name">文件夹名称</Label>
              <Input id="folder-name" v-model="editingName" maxlength="60" placeholder="例如 开发团队"
                :aria-invalid="!!dialogError" :aria-describedby="dialogError ? 'folder-error' : undefined" @input="dialogError = ''" />
              <p v-if="dialogError" id="folder-error" class="field-error" role="alert">{{ dialogError }}</p>
            </div>
            <DialogFooter><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">保存文件夹</Button></DialogFooter>
          </form>
        </template>

        <template v-else-if="dialog === 'move'">
          <DialogHeader>
            <DialogTitle>移动到文件夹</DialogTitle>
            <DialogDescription>{{ moveForm.entryName }}</DialogDescription>
          </DialogHeader>
          <form class="dialog-form" @submit.prevent="moveEntry">
            <div class="field">
              <Label for="move-target">目标文件夹</Label>
              <Select v-model="moveForm.target">
                <SelectTrigger id="move-target" class="field-select"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unfiled">未分组</SelectItem>
                  <SelectItem v-for="folder in data.folders" :key="folder.id" :value="folder.id">{{ folder.name }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DialogFooter><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">移动</Button></DialogFooter>
          </form>
        </template>

        <template v-else-if="dialog === 'delete-folder'">
          <DialogHeader>
            <DialogTitle>删除文件夹</DialogTitle>
            <DialogDescription>删除「{{ editingName }}」后，其中的助手和频道会回到「未分组」。</DialogDescription>
          </DialogHeader>
          <DialogFooter><Button id="safe-dialog-action" variant="outline" @click="dialog = null">取消</Button><Button variant="destructive" @click="deleteFolder">删除文件夹</Button></DialogFooter>
        </template>

        <template v-else-if="dialog === 'new-dialogue'">
          <DialogHeader>
            <DialogTitle>开始新对话</DialogTitle>
            <DialogDescription>当前消息和草稿可在历史中回看。新对话从空上下文和独立范围开始。</DialogDescription>
          </DialogHeader>
          <DialogFooter><Button id="safe-dialog-action" variant="outline" @click="dialog = null">取消</Button><Button @click="startNewDialogue">开始新对话</Button></DialogFooter>
        </template>

        <template v-else-if="dialog === 'grant'">
          <DialogHeader>
            <DialogTitle>允许本轮编辑</DialogTitle>
            <DialogDescription>确认后可在下一次显式发送中直接修改下列检出的受控文件。授权只用于该轮。</DialogDescription>
          </DialogHeader>
          <div v-if="grantPreview" class="dialog-summary">
            <strong>{{ recipientName }} · {{ channelName ? channelName + ' · ' : '' }}{{ session?.title }}</strong>
            <span>{{ project?.name }}</span>
            <span class="mono">{{ grantPreview.root }}</span>
            <span class="mono">{{ grantPreview.branch }} · {{ grantPreview.revision }}</span>
            <span><Shield :size="14" />{{ grantPreview.engine }} · {{ models[grantPreview.model] }} · 当前工程文件</span>
          </div>
          <DialogFooter>
            <Button id="safe-dialog-action" variant="outline" @click="dialog = null">继续只读</Button>
            <Button @click="acceptGrant">允许本轮编辑</Button>
          </DialogFooter>
        </template>

        <template v-else-if="dialog === 'rename'">
          <DialogHeader><DialogTitle>重命名会话</DialogTitle><DialogDescription>更新标题后可沿原记录回看。</DialogDescription></DialogHeader>
          <form class="dialog-form" @submit.prevent="renameSession">
            <div class="field"><Label for="session-title">会话标题</Label><Input id="session-title" v-model="editingName" maxlength="72" /></div>
            <DialogFooter><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit" :disabled="!editingName.trim()">保存标题</Button></DialogFooter>
          </form>
        </template>
      </DialogContent>
    </Dialog>
    <Sheet :open="dialog === 'scope'" @update:open="!$event && (dialog = null)">
      <SheetContent class="pi-sheet bot-settings-sheet" @close-auto-focus="returnDialogFocus">
        <div class="pi-sheet-header">
          <SheetTitle>运行设置</SheetTitle>
          <SheetDescription>{{ channel
            ? '关联工程在首次受理后固定。换工程时请开始新对话。'
            : '工程、宿主与模型随会话使用。换工程时可在同一助手下新建会话。' }}</SheetDescription>
        </div>
        <div class="pi-sheet-body bot-settings-body">
          <form class="dialog-form" @submit.prevent="applyScope">
            <div class="field">
              <Label for="scope-project">关联工程</Label>
              <Select :model-value="stagedScope.projectId || 'private'" :disabled="!!session?.rounds.length"
                @update:model-value="stagedScope.projectId = $event === 'private' ? '' : String($event)">
                <SelectTrigger id="scope-project" class="field-select"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">{{ channel ? '独立范围 · 频道对话' : '独立会话 · Bot 私有范围' }}</SelectItem>
                  <SelectItem v-for="entry in data.projects" :key="entry.id" :value="entry.id">{{ entry.name }}</SelectItem>
                </SelectContent>
              </Select>
              <p v-if="session?.rounds.length" class="field-note">本段已受理过任务，关联工程已固定。</p>
            </div>
            <div v-if="stagedProject" class="dialog-summary">
              <strong>{{ stagedProject.name }}</strong>
              <span class="mono">{{ stagedProject.root }}</span>
              <span class="mono">{{ stagedProject.branch }} · {{ stagedProject.revision }}</span>
              <span><Shield :size="14" />默认工程只读</span>
            </div>
            <template v-if="runtime">
              <div class="field">
                <Label for="scope-engine">运行宿主</Label>
                <Select v-model="stagedScope.engine" :disabled="!!channel || !!session?.rounds.length">
                  <SelectTrigger id="scope-engine" class="field-select"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem v-for="engine in engines" :key="engine" :value="engine">{{ engine }}</SelectItem></SelectContent>
                </Select>
                <p v-if="channel" class="field-note">使用接手助手 {{ recipientName }} 的默认运行设置。</p>
                <p v-if="stagedScope.engine === 'DeepSeek Harness'" class="field-note">此运行宿主提供只读分析。</p>
              </div>
              <div class="field">
                <Label for="scope-model">运行模型</Label>
                <Select v-model="stagedScope.model" :disabled="!!channel || !!session?.rounds.length">
                  <SelectTrigger id="scope-model" class="field-select"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem v-for="(label, value) in models" :key="value" :value="value">{{ label }}</SelectItem></SelectContent>
                </Select>
              </div>
            </template>
            <p v-else class="field-note">请重新选择接手助手，再核对运行宿主和模型。</p>
            <div class="settings-actions"><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">采用设置</Button></div>
          </form>
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>
