<script setup lang="ts">
import { computed, nextTick, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { useMediaQuery, usePreferredReducedMotion } from '@vueuse/core'
import {
  AlertCircle, Archive, ArrowLeft, ArrowUp, AtSign, Check, ChevronDown, FlaskConical,
  FolderOpen, Inbox, LockKeyhole, MoreHorizontal, PanelLeft, Plus, Quote, RotateCcw, Settings2, Shield, Square, UserRound, X,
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
import BotWorkspaceIcon from './BotWorkspaceIcon.vue'
import BotFields from './BotFields.vue'
import BotOverview from './BotOverview.vue'
import ChannelAvatar from './ChannelAvatar.vue'
import ChannelFields from './ChannelFields.vue'
import EngineeringOrigin from './EngineeringOrigin.vue'
import WorkspaceNavigation from './WorkspaceNavigation.vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
import BotTaskSurface from './BotTaskSurface.vue'
import RoundHandoff from './RoundHandoff.vue'
import TaskAttention from './TaskAttention.vue'
import { useBotWorkspace } from './useBotWorkspace'
import { useBotOverview, type OriginAction, type OverviewDemoAction } from './useBotOverview'
import type { ConversationTarget, EngineeringTarget, OverviewRow, OverviewSection, OverviewTarget } from './overview'
import { folderSummary, permissionLimits, type AssistantChange, type AssistantDraft, type AssistantSection, type MemoryEntry } from './assistantSettings'
import { type AttentionItem } from './lifecycle'
import {
  engines, models, newBotConfig, newChannelConfig, objectLabel, profiles, roundIsActive, scenes, statusLabel,
  type BotConfig, type ChannelConfig, type Engine, type Grant, type ModelChoice, type ObjectKind, type Round, type Scene, type TaskReference,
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
const queryParams = new URLSearchParams(window.location.search)
const sceneParam = queryParams.get('scene')
const initialScene = scenes.find(item => item.id === sceneParam)?.id || 'overview'
const unknownScene = shallowRef(!!sceneParam && !scenes.some(item => item.id === sceneParam))
const workspace = useBotWorkspace(initialScene, initialScene === 'overview' && queryParams.get('entry') === 'shared')
const overview = useBotOverview(workspace)
const { filters: overviewFilters, triageOpen: overviewTriageOpen } = overview
const {
  scene, data, bot, channel, members, botSessions, channelConversation, session, recipient, runtime,
  project, pending, activeRun, visibleRounds, ready, permission, permissionText, canGrant, canSend, stopping,
  attention, readOnly, objectArchived, unavailableIds, referenceOK, checkingRuntime,
} = workspace

type MainView = 'overview' | 'conversation' | 'engineering'
const viewMode = shallowRef<MainView>(initialScene.startsWith('overview') ? 'overview' : 'conversation')
const engineeringTarget = shallowRef<EngineeringTarget | null>(null)
const originNotice = shallowRef('')
const missingConversation = shallowRef('')
let navigatingFromSheet = false
const overviewRef = useTemplateRef<InstanceType<typeof BotOverview>>('overviewRef')
const overviewReturn = reactive<{ section?: OverviewSection; rowId?: string; scroll?: number }>({})
const activeEngineeringTask = computed(() => engineeringTarget.value
  ? overview.tasks.value.find(item => item.id === engineeringTarget.value?.id) : undefined)

function initFromQuery() {
  if (unknownScene.value) return
  const view = queryParams.get('view')
  const id = queryParams.get('id')
  if (view === 'conversation' && id) {
    const state = queryParams.get('state')
    openOverviewTarget({
      kind: 'conversation', id, round: queryParams.get('round') ?? undefined,
      question: queryParams.get('question') ?? undefined,
      state: state === 'question' || state === 'receipt' || state === 'stop' || state === 'interrupted' ? state : undefined,
    }, undefined, false)
  } else if (view === 'engineering' && id !== null) {
    const tab = queryParams.get('tab')
    const validTab = tab === 'task' || tab === 'queue' || tab === 'spec' || tab === 'triage' ? tab : 'task'
    openOverviewTarget({ kind: 'engineering', id, candidate: queryParams.get('candidate') || undefined, view: validTab }, undefined, false)
  } else if (view === 'overview') viewMode.value = 'overview'
}

function hrefForOverview(target?: OverviewTarget) {
  const url = new URL(window.location.href)
  for (const key of ['view', 'id', 'round', 'question', 'state', 'candidate', 'tab']) url.searchParams.delete(key)
  url.searchParams.set('scene', scene.value)
  if (overview.otherEntry.value) url.searchParams.set('entry', 'shared')
  else url.searchParams.delete('entry')
  if (target?.kind === 'conversation') {
    url.searchParams.set('view', 'conversation')
    url.searchParams.set('id', target.id)
    if (target.round) url.searchParams.set('round', target.round)
    if (target.question) url.searchParams.set('question', target.question)
    if (target.state) url.searchParams.set('state', target.state)
  } else if (target?.kind === 'engineering') {
    url.searchParams.set('view', 'engineering')
    url.searchParams.set('id', target.id)
    url.searchParams.set('tab', target.view)
    if (target.candidate) url.searchParams.set('candidate', target.candidate)
  } else if (viewMode.value === 'overview') url.searchParams.set('view', 'overview')
  return url.href
}

function replaceLocation(target?: OverviewTarget) {
  try { history.replaceState(history.state, '', hrefForOverview(target)) }
  catch { /* File previews can restrict history updates. */ }
}

function simulateOverview(action: OverviewDemoAction) {
  overview.simulate(action)
  if (action === 'other-entry') replaceLocation()
}

function closeNavForLocation() {
  navigatingFromSheet = compactNav.value
  compactNav.value = false
  compactPanel.value = false
}

function openOverview(section?: OverviewSection, restore = true) {
  viewMode.value = 'overview'
  engineeringTarget.value = null
  originNotice.value = ''
  missingConversation.value = ''
  closeNavForLocation()
  replaceLocation()
  const position = restore && !section ? { ...overviewReturn } : {}
  Object.assign(overviewReturn, { section: undefined, rowId: undefined, scroll: undefined })
  nextTick(() => overviewRef.value?.focusPosition(section ?? position.section, position.rowId, position.scroll))
}

function focusOriginalConversation(target: ConversationTarget) {
  nextTick(() => {
    if (missingConversation.value) {
      document.getElementById('conversation-target-unavailable')?.focus()
      return
    }
    const round = target.round ? document.getElementById('visible-' + target.round) : undefined
    const pendingOriginal = target.state === 'receipt' && pending.value && pending.value.roundId === target.round
    const stoppingOriginal = target.state === 'stop' && target.round && stopping.has(target.round)
    const receipt = pendingOriginal ? document.getElementById('check-task-receipt')
      : stoppingOriginal ? document.getElementById('check-stop-receipt') : undefined
    const heading = target.state === 'question' ? round?.querySelector<HTMLElement>('[data-task-node="question_title"]') : undefined
    const destination = receipt ?? heading ?? round ?? document.getElementById('workspace-chat-title')
    destination?.scrollIntoView({ block: 'nearest' })
    destination?.focus({ preventScroll: true })
  })
}

function openOverviewTarget(target: OverviewTarget, row?: OverviewRow, write = true) {
  if (viewMode.value === 'overview') {
    overviewReturn.scroll = overviewRef.value?.readScroll()
    overviewReturn.section = row?.section
    overviewReturn.rowId = target.kind === 'engineering' && target.view === 'triage'
      ? (row?.id ?? target.id) + '-triage' : row?.id
  }
  originNotice.value = ''
  closeNavForLocation()
  if (target.kind === 'conversation') {
    workspace.openConversation(target.id)
    viewMode.value = 'conversation'
    engineeringTarget.value = null
    missingConversation.value = ''
    const original = session.value?.id === target.id
    const round = original ? session.value?.rounds.find(item => item.id === target.round) : undefined
    if (!original) missingConversation.value = '当前范围无法打开这条会话。可从工作区导航打开仍有权限的会话。'
    else if (target.round && (!round || (target.question && round.question?.id !== target.question))) {
      missingConversation.value = '这条链接所指的原问题或原轮次已不可访问。'
    }
    if (target.question && round?.question?.state === 'answered') overview.observeOriginalAnswer()
    focusOriginalConversation(target)
  } else {
    overview.observeCandidate(target)
    engineeringTarget.value = target
    viewMode.value = 'engineering'
    nextTick(() => document.getElementById('origin-title')?.focus())
  }
  if (write) replaceLocation(target)
}

function selectEngineeringTask(id: string) {
  const task = overview.tasks.value.find(item => item.id === id)
  const view = !id || task?.stage === 'recovery' ? 'queue' : task?.stage === 'candidate' ? 'spec' : 'task'
  openOverviewTarget({ kind: 'engineering', id, candidate: task?.current, view })
}

function applyOriginAction(target: EngineeringTarget, action: OriginAction) {
  originNotice.value = overview.apply(target, action)
}

function showSettingsInitially(scenario: Scene) {
  return scenario === 'channel' || scenario === 'channel-running' || scenario === 'assistant-settings' || scenario === 'lifecycle' || scenario === 'lifecycle-empty'
}
const settingsOpen = shallowRef(showSettingsInitially(scene.value))
const settingsSection = shallowRef<AssistantSection | ''>('')
const navVersion = shallowRef(0)
const recipientMenuOpen = shallowRef(false)
const channelName = computed(() => channel.value && objectLabel(channel.value, data.value.channels))
const recipientName = computed(() => recipient.value && objectLabel(recipient.value, data.value.bots))
const title = computed(() => {
  if (viewMode.value === 'overview') return 'Bot 工作区'
  if (viewMode.value === 'engineering') return '工程任务'
  return channelName.value || session.value?.title || 'Bot 工作区'
})
const subtitle = computed(() => {
  if (viewMode.value !== 'conversation') return ''
  return channel.value
    ? members.value.length + ' 位成员 · ' + (session.value?.archived ? '历史 · ' : '') + session.value?.title
    : (bot.value?.name || 'YSS 工作台') + (session.value?.archived ? ' · 已归档' : '')
})
const dockedNavigation = computed(() => !unknownScene.value && wideNavigation.value && historyOpen.value)
const dockedSettings = computed(() => !unknownScene.value && wideSettings.value && settingsOpen.value && viewMode.value === 'conversation' && !!data.value.selected.id)
const rightTitle = computed(() => channel.value ? '频道设置' : '助手设置')
const canStartNew = computed(() => {
  const current = channel.value?.conversations[0]
  return !!current && !channel.value?.archived && !current.pending && !current.rounds.some(roundIsActive)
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
  settingsSection.value = ''
  if (rightPane.value) rightPane.value.scrollTop = 0
}, { flush: 'post' })

function loadScene(next: Scene, restart = false) {
  if (restart) workspace.reset()
  else workspace.switchScene(next)
  overview.load(next, restart)
  viewMode.value = next.startsWith('overview') ? 'overview' : 'conversation'
  engineeringTarget.value = null
  originNotice.value = ''
  missingConversation.value = ''
  overviewReturn.section = undefined
  overviewReturn.rowId = undefined
  overviewReturn.scroll = undefined
  unknownScene.value = false
  compactNav.value = false
  compactPanel.value = false
  recipientMenuOpen.value = false
  settingsOpen.value = showSettingsInitially(next)
  historyOpen.value = true
  dialog.value = data.value.creation.view
  attentionOpen.value = false
  dialogError.value = ''
  for (const record of [botDrafts, channelDrafts, settingsErrors, assistantDrafts]) {
    for (const id of Object.keys(record)) delete record[id]
  }
  settingsSaved.value = ''
  readingPositions.clear()
  navVersion.value++
  replaceLocation()
  if (viewMode.value === 'overview') nextTick(() => overviewRef.value?.focusPosition())
}

function focusDraft() {
  nextTick(() => document.getElementById('pi-workspace-draft')?.focus())
}
const attentionOpen = shallowRef(false)
let attentionTarget: AttentionItem | undefined

function openAttentionItem(item: AttentionItem) {
  attentionTarget = item
  workspace.openConversation(item.conversationId)
  attentionOpen.value = false
}

function closeAttention(event: Event) {
  event.preventDefault()
  const item = attentionTarget
  attentionTarget = undefined
  const targetId = item?.state === 'receipt' ? 'check-task-receipt'
    : item?.state === 'stop' ? 'check-stop-receipt' : item?.roundId ? 'visible-' + item.roundId : 'open-attention'
  nextTick(() => {
    const target = document.getElementById(targetId)
    const heading = item?.state === 'question' ? target?.querySelector<HTMLElement>('[data-task-node="question_title"]') : undefined
    const destination = heading ?? target ?? document.getElementById('open-attention')
    destination?.focus()
  })
}

function openReference(reference: TaskReference) {
  if (reference.conversationId !== session.value?.id) return
  document.getElementById('visible-' + reference.roundId)?.focus()
}

function prepareReference(round: Round, kind: 'message' | 'result', followUp = false) {
  workspace.referenceRound(round, kind, followUp)
  focusDraft()
}

function prefill(text: string) {
  workspace.appendDraft(text)
  focusDraft()
}
function showConversationPage() {
  viewMode.value = 'conversation'
  engineeringTarget.value = null
  missingConversation.value = ''
  compactNav.value = false
  compactPanel.value = false
  recipientMenuOpen.value = false
  replaceLocation(session.value ? { kind: 'conversation', id: session.value.id } : undefined)
}
function pick(kind: 'bot' | 'channel', id: string) {
  workspace.pick(kind, id)
  showConversationPage()
}
function selectSession(id: string) {
  workspace.selectSession(id)
  showConversationPage()
}
function createSession() {
  workspace.createSession()
  showConversationPage()
  focusDraft()
}

let panelInvoker: HTMLElement | null = null
function showSettings(event: Event) {
  settingsSection.value = ''
  if (wideSettings.value) settingsOpen.value = !settingsOpen.value
  else {
    panelInvoker = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    compactPanel.value = true
  }
}
function openMemorySettings(event: Event) {
  settingsSection.value = 'memory'
  if (wideSettings.value) settingsOpen.value = true
  else {
    panelInvoker = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    compactPanel.value = true
  }
}
function openMemorySource(entry: MemoryEntry) {
  if (!entry.source) return
  const { sessionId, roundId } = entry.source
  workspace.selectSession(sessionId)
  const id = 'visible-' + roundId
  if (compactPanel.value) {
    panelInvoker = null
    nextTick(() => { panelInvoker = document.getElementById(id) })
    compactPanel.value = false
  }
  nextTick(() => {
    const origin = document.getElementById(id)
    origin?.scrollIntoView({ block: 'nearest' })
    origin?.focus()
  })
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
const assistantDrafts = reactive<Record<string, AssistantDraft>>({})
const assistantDraft = computed({
  get: () => assistantDrafts[data.value.selected.id] ?? {},
  set: value => { assistantDrafts[data.value.selected.id] = value },
})
const assistantSettings = computed(() => bot.value ? workspace.settingsFor(bot.value.id) : undefined)
const channelDrafts = reactive<Record<string, ChannelConfig>>({})
const settingsErrors = reactive<Record<string, string>>({})
const settingsSaved = shallowRef('')
const settingsProps = computed(() => {
  const id = data.value.selected.id
  return {
    bot: bot.value, channel: channel.value, bots: data.value.bots, members: members.value,
    botDraft: bot.value && !objectArchived.value ? botDrafts[id] ?? bot.value : undefined,
    channelDraft: channel.value && !objectArchived.value ? channelDrafts[id] ?? channel.value : undefined,
    error: settingsErrors[id] || '', saved: settingsSaved.value === id,
    canStartNew: canStartNew.value, viewedHistory: data.value.viewedHistory,
    assistantSettings: assistantSettings.value, projects: data.value.projects, currentProject: project.value, currentEngine: runtime.value?.engine,
    unavailableIds: unavailableIds.value,
    saveAssistant: saveAssistantSection,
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
function saveAssistantSection(change: AssistantChange) {
  const id = bot.value?.id
  if (!id) return '请打开要编辑的助手。'
  const error = workspace.saveAssistantSettings(id, change)
  if (!error && change.section === 'instructions' && botDrafts[id]) {
    botDrafts[id].instruction = change.value.trim()
  }
  return error
}
const settingsEvents = {
  updateBot: updateBotSettings, updateChannel: updateChannelSettings, save: saveSettings,
  newDialogue: showNewDialogue, history: readHistory, memorySource: openMemorySource,
}

type DialogKind = ObjectKind | 'folder' | 'move' | 'delete-folder' | 'new-dialogue' | 'scope' | 'grant' | 'rename' | 'archive'
const creation = computed(() => data.value.creation)
const dialog = shallowRef<DialogKind | null>(unknownScene.value ? null : creation.value.view)
const dialogError = shallowRef('')
const copySource = computed(() => data.value.bots.find(item => item.id === creation.value.copyId))
const copySettings = computed(() => copySource.value ? workspace.settingsFor(copySource.value.id) : undefined)
const copyFolderRows = computed(() => data.value.projects.flatMap(project => {
  const folder = copySettings.value?.folders[project.id]
  return folder && folder.mode !== 'project' ? [{ id: project.id, name: project.name, description: folderSummary(folder) }] : []
}))
const archiveTarget = shallowRef<{ kind: ObjectKind; id: string } | null>(null)
const archiveObject = computed(() => archiveTarget.value && (archiveTarget.value.kind === 'bot' ? data.value.bots : data.value.channels)
  .find(item => item.id === archiveTarget.value?.id))
const archiveImpact = computed(() => archiveTarget.value ? workspace.archiveImpact(archiveTarget.value.kind, archiveTarget.value.id) : undefined)
const activeMembers = computed(() => members.value.filter(item => !item.archived))
const editingName = shallowRef('')
const folderId = shallowRef('')
const moveForm = reactive({ entryId: '', entryName: '', target: 'unfiled' })
const stagedScope = reactive({ projectId: '', engine: 'Pi' as Engine, model: 'default' as ModelChoice })
const stagedProject = computed(() => data.value.projects.find(item => item.id === stagedScope.projectId))
const stagedAccess = computed(() => workspace.settingsForRun(stagedProject.value, stagedScope.engine))
const stagedSkills = computed(() => stagedAccess.value.skills.filter(item => item.enabled && !item.reason).map(item => item.name))
const unavailableSkills = computed(() => stagedAccess.value.skills.filter(item => item.enabled && item.reason))
const grantPreview = shallowRef<Grant | null>(null)
let restoreFocusTo: HTMLElement | null = null
let focusComposerOnClose = false
let mentionFromComposer = false

function openDialog(kind: DialogKind, invoker = document.activeElement) {
  restoreFocusTo = invoker instanceof HTMLElement ? invoker : null
  focusComposerOnClose = false
  dialogError.value = ''
  if (kind === 'bot' || kind === 'channel') {
    creation.value.view = creation.value.receipt?.kind ?? kind
    dialog.value = creation.value.view
  } else dialog.value = kind
}
function openFromNav(kind: DialogKind, invokerId: string) {
  const invoker = document.getElementById(compactNav.value ? 'nav-open' : invokerId)
  compactNav.value = false
  nextTick(() => openDialog(kind, invoker))
}
function showCreate(kind: ObjectKind | 'folder', fromNav = true) {
  folderId.value = ''
  editingName.value = ''
  if (fromNav) openFromNav(kind, 'workspace-create')
  else openDialog(kind)
}
function saveNewObject(kind: ObjectKind) {
  const error = workspace.submitCreation(kind)
  dialogError.value = error
  if (error) {
    nextTick(() => {
      const content = document.querySelector('[data-slot="dialog-content"][data-state="open"]')
      content?.querySelector<HTMLElement>('[aria-invalid="true"], [aria-label="搜索助手"]')?.focus()
    })
    return
  }
  syncCreationDialog()
  if (creation.value.receipt) nextTick(() => document.getElementById('check-creation-receipt')?.focus())
}
function syncCreationDialog() {
  dialog.value = creation.value.view
  if (!dialog.value) focusComposerOnClose = true
  else if (dialog.value === 'channel') nextTick(() => document.getElementById('create-assistant-in-channel')?.focus())
}
function checkCreation() {
  workspace.checkCreationReceipt()
  syncCreationDialog()
}
function closeDialog() {
  if (dialog.value !== 'bot' && dialog.value !== 'channel') {
    dialog.value = null
    return
  }
  const next = creation.value.fromChannel && !creation.value.receipt ? 'channel' : null
  if (next) creation.value.fromChannel = false
  creation.value.view = next
  dialog.value = next
  dialogError.value = ''
  if (next) nextTick(() => document.getElementById('create-assistant-in-channel')?.focus())
}
function discardCreation() {
  if (creation.value.receipt) return
  if (dialog.value === 'bot') {
    creation.value.bot = newBotConfig()
    creation.value.copyId = ''
  } else creation.value.channel = newChannelConfig()
  closeDialog()
}
function createChannelAssistant() {
  creation.value.fromChannel = true
  creation.value.view = 'bot'
  dialogError.value = ''
  dialog.value = 'bot'
  nextTick(() => document.querySelector<HTMLElement>('[data-slot="dialog-content"] input')?.focus())
}
function reuseBot(id: string) {
  const source = data.value.bots.find(item => item.id === id && !item.archived)
  if (!source) return
  const invoker = document.getElementById(compactNav.value ? 'nav-open' : 'entry-menu-' + id)
  compactNav.value = false
  nextTick(() => {
    openDialog('bot', invoker)
    if (creation.value.receipt) return
    if (JSON.stringify(creation.value.bot) !== JSON.stringify(newBotConfig())) {
      if (creation.value.copyId !== id) dialogError.value = '已有新建助手草稿。可继续填写，或放弃后复用其他配置。'
      return
    }
    const { name, title, profile, instruction, engine, model } = source
    creation.value.bot = { name: name + ' 副本', title, profile, instruction, engine, model }
    creation.value.copyId = id
  })
}
function previewArchive(kind: ObjectKind, id: string) {
  archiveTarget.value = { kind, id }
  if (compactNav.value) openFromNav('archive', 'entry-menu-' + id)
  else openDialog('archive', document.getElementById('entry-menu-' + id) ?? document.activeElement)
}
function confirmArchive() {
  const target = archiveTarget.value
  if (!target || !workspace.archiveObject(target.kind, target.id)) return
  dialog.value = null
}
function restoreSelected() {
  const { kind, id } = data.value.selected
  workspace.restoreObject(kind, id)
  nextTick(() => (document.getElementById('pi-workspace-draft') ?? document.getElementById('open-object-settings'))?.focus())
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
  creationPending: !!creation.value.receipt, pendingFor: workspace.pendingFor,
  overviewActive: viewMode.value === 'overview',
  overviewTotal: overview.total.value,
  engineeringTasks: overview.tasks.value,
  activeEngineeringId: viewMode.value === 'engineering' ? engineeringTarget.value?.id : undefined,
  engineeringActive: viewMode.value === 'engineering',
}))
const navEvents = {
  openOverview: () => openOverview(undefined, false),
  selectEngineering: selectEngineeringTask,
  create: showCreate, selectBot: (id: string) => pick('bot', id), selectChannel: (id: string) => pick('channel', id),
  createSession, selectSession, renameFolder: (id: string) => showFolder('folder', id),
  deleteFolder: (id: string) => showFolder('delete-folder', id), moveEntry: showMove,
  copyBot: reuseBot, archiveObject: previewArchive,
  openCreationReceipt: () => {
    const receipt = creation.value.receipt
    if (receipt) openFromNav(receipt.kind, 'resume-creation-receipt')
  },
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
  if (!session.value || objectArchived.value || activeRun.value || pending.value) return
  session.value.archived = !session.value.archived
  if (session.value.archived) session.value.grant = null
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
  if (dialog.value || navigatingFromSheet) event.preventDefault()
  navigatingFromSheet = false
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
initFromQuery()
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
            <BotWorkspaceIcon v-if="viewMode === 'overview'" />
            <BotFeltAvatar v-else-if="viewMode === 'engineering'" :profile="activeEngineeringTask?.profile" :size="35" />
            <ChannelAvatar v-else-if="channel" :members="members" :size="36" />
            <BotFeltAvatar v-else :profile="bot?.profile" :size="35" />
            <div class="pi-bar-copy">
              <h1 id="workspace-chat-title" tabindex="-1">{{ title }}</h1>
              <span v-if="subtitle">{{ subtitle }}</span>
            </div>
          </div>
          <Button v-if="viewMode === 'conversation' && overviewReturn.scroll !== undefined" id="return-overview"
            size="icon" variant="ghost" aria-label="返回总览" title="返回总览" @click="openOverview()">
            <ArrowLeft aria-hidden="true" />
          </Button>
          <Button v-if="!unknownScene && (scene.startsWith('overview') || viewMode !== 'conversation' || overviewReturn.scroll !== undefined)"
            id="overview-workspace-attention" size="sm" variant="ghost" class="overview-attention-trigger"
            :data-freshness="overview.read.value"
            :aria-label="overview.total.value === null ? '待处理数量未知'
              : '待处理 ' + overview.total.value + ' 项' + (overview.read.value === 'stale' ? '，待更新' : '')"
            @click="openOverview('attention')">
            <Inbox aria-hidden="true" /><span class="overview-attention-label">待处理</span>
            <span class="overview-inline-count" aria-hidden="true">{{ overview.total.value ?? '—' }}</span>
          </Button>
          <div v-if="viewMode === 'conversation' && (bot || channel) && !unknownScene" class="chat-actions">
            <TaskAttention v-if="!scene.startsWith('overview') && overviewReturn.scroll === undefined"
              v-model="attentionOpen" :items="attention" @open-item="openAttentionItem" @close-focus="closeAttention" />
            <Button id="open-object-settings" size="icon" variant="ghost" :aria-label="channel ? '频道设置' : '助手设置'"
              :aria-expanded="dockedSettings || compactPanel"
              :title="channel ? '频道设置' : '助手设置'" @click="showSettings"><Settings2 /></Button>
            <DropdownMenu v-if="bot && session && !objectArchived">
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
            <SheetContent class="pi-sheet result-sheet object-settings-sheet" @close-auto-focus="returnPanelFocus">
              <div class="pi-sheet-header">
                <SheetTitle>{{ rightTitle }}</SheetTitle>
                <SheetDescription class="sr-only">编辑当前选中对象的设置。</SheetDescription>
              </div>
              <div class="pi-sheet-body">
                <WorkspaceSettings :key="navVersion + '-' + data.selected.id" v-model:section="settingsSection" v-model:assistant-draft="assistantDraft"
                  v-bind="settingsProps" v-on="settingsEvents" />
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
        <BotOverview v-else-if="viewMode === 'overview'" ref="overviewRef"
          v-model:filters="overviewFilters" v-model:triage-open="overviewTriageOpen"
          :rows="overview.rows.value" :tasks="overview.tasks.value" :total="overview.total.value"
          :read="overview.read.value" :stale-source="overview.staleSource.value"
          :other-entry="overview.otherEntry.value" :notice="overview.demoNotice.value"
          :bots="data.bots" :projects="data.projects" :scene="scene" :href-for="hrefForOverview"
          @open="openOverviewTarget" @simulate="simulateOverview" @reset-filters="overview.resetFilters" />
        <EngineeringOrigin v-else-if="viewMode === 'engineering' && engineeringTarget"
          :target="engineeringTarget" :task="activeEngineeringTask" :tasks="overview.tasks.value" :read="overview.read.value"
          :other-entry="overview.otherEntry.value" :notice="originNotice" :href-for="hrefForOverview"
          @back="openOverview()" @switch-target="openOverviewTarget" @apply="applyOriginAction" />
        <div v-else-if="missingConversation" class="unknown-scene pi-transcript">
          <Alert id="conversation-target-unavailable" tabindex="-1">
            <AlertCircle /><AlertDescription>{{ missingConversation }}</AlertDescription>
          </Alert>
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
              <p v-if="channel">{{ channel.purpose || channel.title || '向默认助手发送消息，或输入 @ 选择成员。' }}</p>
              <p v-else>{{ bot?.instruction || '输入任务后开始。可以在运行设置选择已登记工程。' }}</p>
              <Button v-if="!readOnly && !session.draft && !pending" type="button" size="sm" variant="outline"
                @click="prefill('请先说明这项任务的目标、需要核对的信息和预期交付。')">采用首条任务示例</Button>
            </div>
            <div v-else class="message-flow pi-transcript">
              <article v-for="round in visibleRounds" :id="'visible-' + round.id" :key="round.id" tabindex="-1"
                class="round-card pi-turn pi-round" :aria-label="round.id"
                :data-live-turn="roundIsActive(round)">
                <div class="user-message conversation-user">
                  <div class="message-meta">
                    <Button v-if="!readOnly && !pending" class="message-quote" type="button" size="icon-xs"
                      variant="ghost" aria-label="引用消息" title="引用消息" @click="prepareReference(round, 'message')"><Quote /></Button>
                    <UserRound :size="14" aria-hidden="true" /><span>你</span><time v-if="round.time">{{ round.time }}</time>
                  </div>
                  <Button v-if="round.reference" type="button" size="sm" variant="ghost" class="reference-link"
                    @click="openReference(round.reference)"><Quote />来源 {{ round.reference.roundId }}</Button>
                  <p class="conversation-message-body">{{ round.prompt }}</p>
                </div>
                <div class="bot-message">
                  <BotFeltAvatar :profile="round.assistant?.profile ?? bot?.profile" :size="27" />
                  <div class="bot-message-content">
                    <div class="message-meta"><strong>{{ roundAssistantName(round) }}</strong><span v-if="round.status !== 'done' || round.delivery?.length" :data-status="round.status">
                      {{ stopping.has(round.id) ? '停止结果待核对' : statusLabel[round.status] }}
                    </span></div>
                    <div v-if="session.disconnected && round === visibleRounds.at(-1)" class="activity-line">
                      <AlertCircle :size="15" />已中断实时更新，等待补读。
                    </div>
                    <BotTaskSurface v-else :round="round" :conversation-id="session.id" :assistant-name="roundAssistantName(round)"
                      :allow-reply="!readOnly && !pending && activeRun?.id === round.id"
                      :stopping="stopping.has(round.id)" :show-failure-demo="scene === 'task-retry'"
                      @choose="workspace.chooseAnswer" @draft="workspace.draftAnswer" @submit="workspace.submitAnswer" />
                    <Button v-if="!objectArchived && assistantSettings?.memories.some(entry => entry.candidate && entry.source?.roundId === round.id)"
                      type="button" variant="outline" size="sm" class="memory-round-action" @click="openMemorySettings">查看记忆候选</Button>
                    <RoundHandoff v-if="!roundIsActive(round)" :round="round" :can-prepare="!readOnly && !pending"
                      @reference="prepareReference(round, 'result')" @follow-up="prepareReference(round, 'result', true)"
                      @reviewed="workspace.markReviewed(round)" />
                  </div>
                </div>
              </article>
            </div>
          </section>

          <div v-if="objectArchived" class="composer-zone pi-composer-wrap">
            <div v-if="session.draft" class="history-draft"><strong>原草稿</strong><p>{{ session.draft }}</p></div>
            <div class="composer-alert" role="status">
              <span>{{ channel ? '频道已归档' : '助手已归档' }}，可回看历史和原草稿。</span>
              <Button type="button" variant="outline" @click="restoreSelected">{{ channel ? '恢复频道' : '恢复助手' }}</Button>
            </div>
          </div>
          <div v-else-if="channel && session.archived" class="composer-zone pi-composer-wrap">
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
              <Button id="check-task-receipt" size="sm" variant="outline" @click="workspace.checkReceipt">核对回执</Button>
            </div>
            <div v-if="activeRun?.stopRequested && !pending" class="composer-alert" role="status">
              <span><AlertCircle :size="16" />停止结果待核对</span>
              <Button id="check-stop-receipt" size="sm" variant="outline" @click="workspace.checkStopReceipt">核对停止结果</Button>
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
              <span><AlertCircle :size="16" />{{ checkingRuntime ? '正在核对宿主，草稿可继续编辑。' : recipientName + ' 的 ' + runtime?.engine + ' 登录未就绪，草稿可继续编辑。' }}</span>
              <Button size="sm" variant="outline" :disabled="checkingRuntime" @click="workspace.recheckRuntime">重新核对宿主</Button>
            </div>
            <div v-if="channel && !recipient && !session.notice" class="composer-alert" role="status">
              <span>当前接手人不可用，可在频道设置核对默认助手，或手动选择在用成员。</span>
            </div>
            <div v-if="session.notice" class="composer-alert" role="status">{{ session.notice }}</div>
            <p v-if="activeRun?.status === 'waiting' && !pending && !activeRun.stopRequested" class="composer-waiting" role="status">
              请在上方的问题卡内答复。可在此准备下一轮草稿。
            </p>
            <form :aria-label="channel ? '发送频道任务' : '发送 Bot 任务'" @submit.prevent="send">
              <div v-if="session.reference" class="composer-reference">
                <Button v-if="referenceOK" type="button" variant="ghost" size="sm" class="reference-link"
                  @click="openReference(session.reference)"><Quote /><span>{{ session.reference.roundId }} · {{ session.reference.excerpt }}</span></Button>
                <span v-else class="field-error" role="alert">引用来源不可用。移除引用后可保留正文继续。</span>
                <Button size="icon-sm" variant="ghost" type="button" aria-label="移除引用" :disabled="!!pending"
                  @click="session.reference = undefined; focusDraft()"><X /></Button>
              </div>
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
                    <Button v-if="channel?.expectedDelivery && !pending" type="button" variant="ghost" size="sm"
                      @click="prefill('交付要求\n' + channel.expectedDelivery)">带入交付要求</Button>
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
                        <DropdownMenuItem v-for="member in activeMembers" :key="member.id" class="recipient-choice" @select="chooseRecipient(member.id)">
                          <BotFeltAvatar :profile="member.profile" :size="27" />
                          <span class="pi-session-copy"><strong>{{ objectLabel(member, data.bots) }}</strong>
                            <small v-if="channel.duties?.[member.id] || member.title">{{ channel.duties?.[member.id] || member.title }}</small>
                          </span>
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
            <WorkspaceSettings :key="navVersion + '-' + data.selected.id" v-model:section="settingsSection" v-model:assistant-draft="assistantDraft"
              v-bind="settingsProps" v-on="settingsEvents" />
          </aside>
        </Transition>
      </main>
    </div>

    <Dialog :open="!!dialog && dialog !== 'scope'" @update:open="!$event && closeDialog()">
      <DialogContent class="bot-dialog pi-sheet" @open-auto-focus="openFocus" @close-auto-focus="returnDialogFocus">
        <template v-if="dialog === 'bot' || dialog === 'channel'">
          <DialogHeader>
            <DialogTitle>{{ dialog === 'channel' ? '新建频道' : copySource ? '复用配置新建助手' : '新建助手' }}</DialogTitle>
            <DialogDescription v-if="dialog === 'channel'">选择成员和默认助手，可补充频道目标与职责。</DialogDescription>
            <DialogDescription v-else-if="creation.fromChannel">保存助手后返回当前频道草稿。</DialogDescription>
            <DialogDescription v-else>设定助手职责与默认宿主，保存后可准备第一项任务。</DialogDescription>
          </DialogHeader>
          <template v-if="creation.receipt">
            <Alert role="status">
              <AlertCircle /><AlertDescription>保存结果待核对。可核对原请求并继续草稿。</AlertDescription>
            </Alert>
            <DialogFooter>
              <Button type="button" variant="outline" @click="closeDialog">稍后处理</Button>
              <Button id="check-creation-receipt" type="button" @click="checkCreation">核对保存结果</Button>
            </DialogFooter>
          </template>
          <form v-else class="dialog-form" novalidate @submit.prevent="saveNewObject(dialog === 'channel' ? 'channel' : 'bot')">
            <template v-if="dialog === 'bot'">
              <div v-if="copySource && copySettings" class="dialog-summary copy-summary">
                <strong>配置来源 · {{ objectLabel(copySource, data.bots) }}</strong>
                <span>工程权限上限 · {{ permissionLimits[copySettings.permission] }}</span>
                <span v-for="entry in copyFolderRows" :key="entry.id">{{ entry.name }} · {{ entry.description }} · 待核对</span>
                <span>新助手从空会话开始，目录限制需在新助手中核对。</span>
              </div>
              <BotFields v-model="creation.bot" :error="dialogError" @change="dialogError = ''" />
            </template>
            <ChannelFields v-else v-model="creation.channel" creating :bots="data.bots" :error="dialogError" :unavailable-ids="unavailableIds"
              @change="dialogError = ''" @create-assistant="createChannelAssistant" />
            <DialogFooter class="creation-actions">
              <Button type="button" variant="ghost" class="discard-create" @click="discardCreation">放弃草稿</Button>
              <Button type="button" variant="outline" @click="closeDialog">{{ creation.fromChannel ? '返回频道草稿' : '取消' }}</Button>
              <Button type="submit">{{ dialog === 'channel' ? '创建' : '保存助手' }}</Button>
            </DialogFooter>
          </form>
        </template>

        <template v-else-if="dialog === 'archive' && archiveTarget && archiveObject && archiveImpact">
          <DialogHeader>
            <DialogTitle>{{ archiveTarget.kind === 'bot' ? '归档助手' : '归档频道' }}</DialogTitle>
            <DialogDescription>{{ archiveObject.name }} · 保留 {{ archiveImpact.owned.length }} 段会话和 {{ archiveImpact.drafts }} 份草稿，归档后可恢复。</DialogDescription>
          </DialogHeader>
          <div v-if="archiveImpact.defaults.length || archiveImpact.blocking.length" class="dialog-summary archive-blockers" role="status">
            <strong v-if="archiveImpact.defaults.length">先在这些频道更换默认助手</strong>
            <Button v-for="owner in archiveImpact.defaults" :key="owner.id" type="button" size="sm" variant="outline"
              @click="pick('channel', owner.id); dialog = null; settingsOpen = true; compactPanel = !wideSettings">{{ owner.name }} · 打开频道设置</Button>
            <strong v-if="archiveImpact.blocking.length">这些会话的轮次仍在处理</strong>
            <Button v-for="item in archiveImpact.blocking" :key="item.id" type="button" size="sm" variant="outline"
              @click="workspace.openConversation(item.id); dialog = null">{{ item.title }} · 查看原会话</Button>
          </div>
          <div v-else-if="archiveTarget.kind === 'bot' && archiveImpact.related.length" class="dialog-summary">
            <strong>仍有成员关系的频道</strong>
            <span v-for="owner in archiveImpact.related" :key="owner.id">{{ owner.name }}</span>
            <span>归档后保留原成员身份。有待发送点名或授权时，原草稿仍可取回。</span>
          </div>
          <DialogFooter>
            <Button id="safe-dialog-action" type="button" variant="outline" @click="closeDialog">取消</Button>
            <Button type="button" :disabled="!!archiveImpact.defaults.length || !!archiveImpact.blocking.length" @click="confirmArchive">确认归档</Button>
          </DialogFooter>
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
            <span><Shield :size="14" />{{ grantPreview.engine }} · {{ models[grantPreview.model] }}</span>
            <span class="assistant-path">允许编辑 · {{ grantPreview.foldersKey?.split('|').join('、') || '工程默认范围' }}</span>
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
              <span><Shield :size="14" />{{ stagedAccess.folders?.mode === 'none' ? '工程文件不可访问' : '默认工程只读' }}</span>
              <span>{{ permissionLimits[stagedAccess.settings.permission] }}</span>
              <span v-if="stagedAccess.folderReview" class="assistant-unavailable">复用的目录限制待核对，工程文件访问暂未开放。</span>
              <span v-else-if="stagedAccess.cannotEnforce" class="assistant-unavailable">示例宿主无法约束选定目录，已关闭工程文件访问。</span>
              <span v-else-if="stagedAccess.folders" class="assistant-path">{{ folderSummary(stagedAccess.folders) }}</span>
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
            <dl v-if="recipient" class="dialog-summary assistant-run-summary">
              <div><dt>角色指令</dt><dd>{{ recipient.profile !== 'none' ? profiles[recipient.profile].label + ' Profile' : '工作台基础规则' }}{{ recipient.instruction ? ' · 已补充角色指令' : '' }}{{ channel?.instruction ? ' · 频道指令' : '' }}</dd></div>
              <div><dt>本轮可用技能</dt><dd>{{ stagedSkills.join('、') || '无' }}</dd></div>
              <div v-if="unavailableSkills.length">
                <dt>已启用但本轮不可用</dt>
                <dd>
                  <ul><li v-for="skill in unavailableSkills" :key="skill.id">{{ skill.name }} · {{ skill.reason }}</li></ul>
                </dd>
              </div>
              <div><dt>助手记忆</dt><dd>{{ channel ? '频道不使用' : stagedAccess.settings.memoryEnabled ? stagedAccess.memories.length + ' 条可供使用' : '已暂停' }}</dd></div>
            </dl>
            <div class="settings-actions"><Button type="button" variant="outline" @click="dialog = null">取消</Button><Button type="submit">采用设置</Button></div>
          </form>
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>
