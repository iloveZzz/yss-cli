<script setup lang="ts">
import { vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { computed, nextTick, onScopeDispose, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useEventListener, useMediaQuery, useResizeObserver } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { ArrowLeft, ArrowUp, AtSign, Bell, ChevronDown, ClipboardCheck, Folder, FolderInput, Gauge, GitBranch, History, LayoutGrid, LockKeyhole, MessageSquarePlus, PanelLeft, PencilLine, Plus, RotateCcw, Settings2, ShieldAlert, Sparkles, Square, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { ApiError, dshReadOnlyView, errorMessage, expired } from '@/services/workbench'
import { agentHostLabels, type PiModel } from '@/services/workbench-platform'
import {
  assistantLabel, botProfiles, chooseBotAvatar, isBotAvatar, defaultBotHost, dismissBotAttention,
  generateConversationHandoff, getBotArchiveImpact, getBotCheckout, getBotConfiguration, getBotOverview,
  getBotRuntime, runMemoryDistill, stopMemoryDistill,
  type AppliedSetupEntity, type Assistant, type AssistantSettings, type BotArchiveImpact, type BotAvatarChoice,
  type BotCheckout, type BotConfiguration, type BotDirectoryScope, type BotDistillRunItem, type BotFolder,
  type ConversationSummary, type BotOverviewItem, type BotOverviewSection, type BotOverviewTarget,
  type BotQuestion, type BotReference, type BotRound, type BotRuntime, type BotRuntimeStatus, type Channel, type ChannelSettings
} from '@/services/workbench-bots'
import { useBots } from './hooks/useBots'
import { useBotCreation } from './hooks/useBotCreation'
import AssistantFields from './components/AssistantFields.vue'
import AssistantConfiguration, { type AssistantSettingSection } from './components/AssistantConfiguration.vue'
import type { PreferenceDraft } from './components/AssistantPreferences.vue'
import ChannelFields from './components/ChannelFields.vue'
import BotSidebar from './components/BotSidebar.vue'
import BotOverviewPanel from './components/BotOverviewPanel.vue'
import BotSetupGuidePanel from './components/BotSetupGuidePanel.vue'
import BotSetupProposalCard from './components/BotSetupProposalCard.vue'
import BotStructuredInputCard from './components/BotStructuredInputCard.vue'
import BotConfigHistoryPanel from './components/BotConfigHistoryPanel.vue'
import {
  consumePendingOverviewPosition, lastBotOverview, overviewDestination, overviewOrigin, rememberOverviewPosition,
  returnToBotOverview, type OverviewFilters, type OverviewPosition,
} from './overview-navigation'
import BotRuntimeFields from './components/BotRuntimeFields.vue'
import BotAvatar from './components/BotAvatar.vue'
import BotChannelAvatar from './components/BotChannelAvatar.vue'
import BotWorkspaceIcon from '@/components/BotWorkspaceIcon.vue'
import BotRoundCard from './components/BotRoundCard.vue'
import BotQueuedNotesBar from './components/BotQueuedNotesBar.vue'
import BotHandoffPanel from './components/BotHandoffPanel.vue'
import '@/views/PiWorkspace/workspace.css'
import './workspace.css'

const route = useRoute()
const router = useRouter()
const state = useBots()
const { catalog, selected, view, editor, active, profileOwner, channelOwner, recipient, runtime, hasReceipt, pendingRequestId,
  inFlight, operation, errors, catalogError, lastSeen, avatarError } = state
const assistantsById = computed(() => new Map(catalog.value?.catalog.assistants.map(bot => [bot.id, bot])))
const occupiedAvatars = computed(() => catalog.value?.catalog.assistants.flatMap(bot =>
  !bot.archived && isBotAvatar(bot.settings.avatar) ? [bot.settings.avatar] : []) ?? [])
const isOverview = computed(() => !selected.value)
const overviewRef = useTemplateRef<InstanceType<typeof BotOverviewPanel>>('overviewRef')
const overviewSnapshot = lastBotOverview
const overviewLoading = shallowRef(false)
const overviewError = shallowRef('')
const overviewStale = computed(() => Boolean(overviewError.value && overviewSnapshot.value))
const overviewFilters = shallowRef<OverviewFilters>({ bot: 'all', project: 'all', kind: 'all' })
const triageOpen = shallowRef(false)
let overviewRead: Promise<void> | undefined
let overviewReader: AbortController | undefined
const conv = computed(() => view.value?.conversation)
const selectedSummary = computed(() => conv.value ?? catalog.value?.conversations.find(item => item.id === selected.value))
const selectedOwner = computed(() => {
  const ownerId = selectedSummary.value?.ownerId
  const items = catalog.value?.catalog
  return {
    assistant: items?.assistants.find(item => item.id === ownerId),
    channel: items?.channels.find(item => item.id === ownerId),
  }
})
const canChange = computed(() => !!conv.value && !conv.value.archived && !operation.value && !state.sessionBlocked(selected.value))
const wideNav = useMediaQuery('(min-width: 960px)')
const wideSettings = useMediaQuery('(min-width: 1280px)')
const navOpen = shallowRef(false)
const settingsOpen = shallowRef(false)
const deliveryOpen = shallowRef(false)
const sourceMessage = shallowRef<{ roundId: string; messageId: number }>()
const scopeOpen = shallowRef(false)
const mentionOpen = shallowRef(false)
const editorPanel = useTemplateRef<HTMLElement>('messageArea')
const messageList = useTemplateRef<HTMLElement>('messageList')
let followLatest = true
const scrolledAway = shallowRef(false)
const unseenUpdates = shallowRef(0)
const roundLimit = shallowRef(16)
const conversationPositions = new Map<string, { scroll: number; limit: number }>()
const routeReceipt = computed(() => typeof route.query.receipt === 'string' ? route.query.receipt : '')
const routeRound = computed(() => route.query.round || (routeReceipt.value
  ? view.value?.rounds.find(row => row.requestId === routeReceipt.value)?.id : undefined))
const routeQuestion = computed(() => typeof route.query.question === 'string' ? route.query.question : undefined)
const availability = shallowRef<BotRuntimeStatus>()
const readinessError = shallowRef('')
const refreshRuntime = shallowRef(0)
const checkBusy = shallowRef(false)
const stagedScope = shallowRef<BotCheckout>()
const scopeError = shallowRef('')
const scopeProject = shallowRef('')
const scopeRuntime = shallowRef<BotRuntime>()
const assistantDrafts = reactive<Record<string, AssistantSettings>>({})
const instructionDrafts = reactive<Record<string, { baseline: string; text: string }>>({})
const assistantSection = shallowRef<AssistantSettingSection>('')
const setupGuideOpen = shallowRef(false)
const hasActiveAssistants = computed(() => Boolean(catalog.value?.catalog.assistants.some(a => !a.archived)))

function openSetupGuide() {
  if (dshReadOnlyView.value) return
  setupGuideOpen.value = true
  navOpen.value = false
}

async function openAppliedSetupEntity(entity: AppliedSetupEntity) {
  await state.refreshCatalog()
  setupGuideOpen.value = false
  if (entity.conversationId) {
    state.choose(entity.conversationId)
  }
}

async function handleConversationCardChanged() {
  await state.refreshCatalog()
  if (selected.value) await state.open(selected.value)
}
const preferenceDrafts = reactive<Record<string, PreferenceDraft>>({})
const effectiveConfiguration = shallowRef<BotConfiguration>()
const configurationError = shallowRef('')
const configurationRevision = shallowRef(0)
const canRequestEdit = computed(() => effectiveConfiguration.value?.options.permission === 'requestEdit'
  && !effectiveConfiguration.value.scope.reason)
const channelDrafts = reactive<Record<string, ChannelSettings>>({})
const creation = useBotCreation()
const { assistantForm, channelForm, active: creationKind, receipt: creationReceipt, nested: nestedCreation,
  busy: creationBusy, error: creationError, sourceId: creationSource } = creation
const copyPreview = shallowRef<BotConfiguration>()
const copyError = shallowRef('')
const copyRefresh = shallowRef(0)
const archiveTarget = shallowRef<{ id: string; name: string; archived: boolean }>()
const archiveImpact = shallowRef<BotArchiveImpact>()
const deleteTarget = shallowRef<
  | { kind: 'assistant'; assistant: Assistant; name: string }
  | { kind: 'session'; session: ConversationSummary; name: string }
  | { kind: 'channel'; channel: Channel; name: string; version: number }
>()
const deleteError = shallowRef('')
const deleteNeedsReconnect = computed(() => {
  if (deleteTarget.value?.kind === 'session') return catalog.value?.capabilities?.deleteArchivedConversation !== true
  if (deleteTarget.value?.kind === 'channel') return catalog.value?.capabilities?.deleteArchivedChannel !== true
  return false
})
const deleteKindLabel = computed(() => deleteTarget.value?.kind === 'session' ? '会话'
  : deleteTarget.value?.kind === 'channel' ? '频道' : '助手')
const deleteReconnectMessage = '当前连接的工作台服务版本较旧。请结束旧服务，再从桌面重新打开工作台。'
const deleteNotice = shallowRef('')
let deleteTrigger: HTMLElement | undefined
const folderName = shallowRef('')
const folder = shallowRef<BotFolder>()
const moveTarget = shallowRef<{ id: string; name: string }>()
const moveFolder = shallowRef('')
const sessionTitle = shallowRef('')
const renameTarget = shallowRef<ConversationSummary>()
let renameTrigger: HTMLElement | undefined
const sessionActionError = shallowRef('')
const formError = shallowRef('')
const settingsNotice = shallowRef('')
const editBasis = shallowRef<{
  conversationId: string
  checkout: BotCheckout
  assistantId: string
  name: string
  runtimeLabel: string
  basis: { assistantVersion: number; runtime: BotRuntime; model: PiModel | null; folderScope: BotDirectoryScope }
}>()
type FormKind = 'assistant' | 'channel' | 'folder' | 'delete-folder' | 'move' | 'rename' | 'new-dialogue' | 'grant' | 'archive'
const form = shallowRef<FormKind | undefined>(creationKind.value)
watch(creationKind, kind => { if (kind || form.value === 'assistant' || form.value === 'channel') form.value = kind })
watch([creationKind, catalog], ([kind, source]) => {
  if (kind !== 'assistant' || !source || creationReceipt.value || isBotAvatar(assistantForm.value.avatar)) return
  const origin = creationSource.value ? assistantsById.value.get(creationSource.value)?.settings.avatar : undefined
  assistantForm.value.avatar = chooseBotAvatar(occupiedAvatars.value, String(Math.random()), origin)
}, { immediate: true })
const titles: Record<FormKind, string> = {
  assistant: '新建助手', channel: '新建频道', folder: '文件夹', 'delete-folder': '删除文件夹',
  move: '移动到文件夹', rename: '重命名会话', 'new-dialogue': '开始新对话', grant: '允许本轮编辑', archive: '归档与恢复'
}
const formDescriptions: Partial<Record<FormKind, string>> = {
  folder: '用于归类助手与频道，便于按项目或主题管理。',
  move: '选择要将当前项归入的文件夹。',
  grant: '明确授权后，可在下一次发送时直接修改下列检出中的受控文件。'
}
const compactForm = computed(() => !!form.value && ['rename', 'folder', 'delete-folder', 'move', 'new-dialogue'].includes(form.value))
const formIcons: Partial<Record<FormKind, unknown>> = {
  rename: PencilLine,
  folder: Folder,
  'delete-folder': Trash2,
  move: FolderInput,
  'new-dialogue': MessageSquarePlus,
  grant: LockKeyhole
}
const members = computed(() => {
  const ids = selectedOwner.value.channel?.settings.memberIds
  return ids ? catalog.value?.catalog.assistants.filter(item => ids.includes(item.id)) ?? [] : []
})
const headerTitle = computed(() => isOverview.value ? 'Bot 总览'
  : ((selectedOwner.value.channel ?? selectedOwner.value.assistant)?.settings.name ?? 'Bot 工作区'))
const headerSubtitle = computed(() => {
  if (isOverview.value) {
    if (overviewTotalAttention.value === null) return '待办数未知'
    return `全部待办 ${overviewTotalAttention.value} 项` + (overviewStale.value ? ' · 待更新' : '')
  }
  const conversation = selectedSummary.value
  if (!conversation) return ''
  return [
    selectedOwner.value.channel ? `${members.value.length} 位成员` : '',
    conversation.archived ? '历史' : '',
    conversation.title
  ].filter(Boolean).join(' · ')
})
const histories = computed(() => catalog.value?.conversations.filter(item => item.ownerId === conv.value?.ownerId && item.archived) ?? [])
const runtimeHost = computed(() => runtime.value?.host ?? defaultBotHost)
const runtimeLabel = computed(() => agentHostLabels[runtimeHost.value])
const effectiveModel = computed(() => runtime.value?.model)
const runtimeModelLabel = computed(() => effectiveModel.value?.id ?? availability.value?.model?.id ?? '默认模型')
const settingsOwner = computed(() => {
  const owner = selectedOwner.value.channel ?? selectedOwner.value.assistant
  return owner && !owner.archived ? owner : undefined
})
const settingTitle = computed(() => (selectedOwner.value.channel ? '频道设置' : '助手设置') + ' · ' + settingsOwner.value?.settings.name)

watch(selected, (id) => {
  roundLimit.value = conversationPositions.get(id)?.limit ?? 16
  settingsNotice.value = ''
  sessionActionError.value = ''
  navOpen.value = false
  assistantSection.value = ''
  deliveryOpen.value = false
  sourceMessage.value = undefined
}, { immediate: true })
watch([wideNav, wideSettings], ([nav, settings]) => {
  if (nav) navOpen.value = false
  if (!settings && !settingsOwner.value) settingsOpen.value = false
})
watch([profileOwner, channelOwner], ([bot, channel]) => {
  if (bot && !assistantDrafts[bot.id]) {
    assistantDrafts[bot.id] = { ...bot.settings, runtime: { ...bot.settings.runtime } }
    preferenceDrafts[bot.id] = {}
  }
  if (channel && !channelDrafts[channel.id]) {
    channelDrafts[channel.id] = {
      ...channel.settings,
      recentWorkEnabled: channel.settings.recentWorkEnabled !== false,
      memberIds: [...channel.settings.memberIds],
      memberDuties: { ...channel.settings.memberDuties },
    }
  }
}, { immediate: true })
watch([() => recipient.value?.id, () => recipient.value?.version, () => conv.value?.checkout?.projectId,
  () => !!channelOwner.value, () => view.value?.rounds.at(-1)?.status, configurationRevision], ([assistant, , project, channel], _, cleanup) => {
  effectiveConfiguration.value = undefined
  configurationError.value = ''
  if (!assistant) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  void getBotConfiguration(assistant, project, undefined, controller.signal, channel)
    .then(value => { if (!controller.signal.aborted) effectiveConfiguration.value = value })
    .catch(cause => { if (!controller.signal.aborted) configurationError.value = errorMessage(cause) })
}, { immediate: true })
watch([runtimeHost, () => effectiveModel.value?.provider, () => effectiveModel.value?.id,
  () => !!recipient.value && !!conv.value && !conv.value.archived, refreshRuntime], ([host, , , enabled, attempt], _, cleanup) => {
  availability.value = undefined
  readinessError.value = ''
  if (!enabled) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  void getBotRuntime({ host, model: effectiveModel.value ?? null }, controller.signal, attempt > 0).then(result => {
    if (!controller.signal.aborted) availability.value = result
  }).catch(cause => {
    if (!controller.signal.aborted) readinessError.value = errorMessage(cause)
  })
}, { immediate: true })
function scrollToLatest() {
  if (editorPanel.value) editorPanel.value.scrollTop = editorPanel.value.scrollHeight
  followLatest = true
  scrolledAway.value = false
  unseenUpdates.value = 0
}
function rememberScroll() {
  const panel = editorPanel.value
  if (!panel) return
  const atBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 100
  if (selected.value && selected.value === conv.value?.id) {
    if (atBottom) conversationPositions.delete(selected.value)
    else conversationPositions.set(selected.value, { scroll: panel.scrollTop, limit: roundLimit.value })
  }
  followLatest = atBottom
  scrolledAway.value = !atBottom && panel.scrollHeight > panel.clientHeight + 40
  if (atBottom) unseenUpdates.value = 0
}
async function loadEarlier() {
  const panel = editorPanel.value
  if (!panel) return
  followLatest = false
  scrolledAway.value = true
  const previousHeight = panel.scrollHeight
  const previousTop = panel.scrollTop
  roundLimit.value += 16
  await nextTick()
  panel.scrollTop = previousTop + panel.scrollHeight - previousHeight
}
useResizeObserver(messageList, () => {
  if (followLatest) scrollToLatest()
  else if (scrolledAway.value) unseenUpdates.value++
})
watch([() => conv.value?.id, routeRound, routeReceipt], async ([id, round, receipt]) => {
  if (!id) return
  if (typeof round === 'string') {
    const rounds = view.value?.rounds ?? []
    const index = rounds.findIndex(row => row.id === round)
    if (index >= 0) roundLimit.value = Math.max(roundLimit.value, rounds.length - index)
  }
  const saved = conversationPositions.get(id)
  followLatest = !round && !receipt && !saved
  unseenUpdates.value = 0
  await nextTick()
  if (id !== conv.value?.id) return
  if (typeof round === 'string') {
    const card = document.getElementById('bot-round-' + round)
    const status = card?.querySelector<HTMLElement>('[data-bot-round-result]')
    const locator = route.query.record === 'stop' ? document.getElementById('bot-origin-stop') ?? status
      : route.query.record === 'interrupted' ? status : card
    const target = locator ?? document.getElementById('bot-origin-unavailable')
    if (!routeQuestion.value || !card?.contains(document.activeElement)) {
      target?.scrollIntoView({ block: 'center' })
      target?.focus({ preventScroll: true })
    }
  } else if (receipt) {
    document.getElementById('bot-origin-receipt')?.focus()
  } else if (saved && editorPanel.value) {
    editorPanel.value.scrollTop = saved.scroll
    scrolledAway.value = true
  } else scrollToLatest()
})

function showForm(kind: FormKind) {
  formError.value = ''
  form.value = kind
}
function newEntry(kind: 'assistant' | 'channel' | 'folder') {
  navOpen.value = false
  formError.value = ''
  if (kind !== 'folder') {
    creation.open(kind)
    form.value = creationKind.value
  } else {
    folder.value = undefined
    folderName.value = ''
    showForm('folder')
  }
}
function closeForm() {
  if (form.value === 'assistant' || form.value === 'channel') {
    creation.close()
    form.value = creationKind.value
    if (form.value === 'channel') void nextTick(() => document.getElementById('bot-create-channel-assistant')?.focus())
  } else form.value = undefined
}
function copyAssistant(bot: Assistant) {
  if (!creationReceipt.value) {
    creationSource.value = bot.id
    assistantForm.value = { ...bot.settings, name: bot.settings.name + ' 副本', runtime: { ...bot.settings.runtime },
      avatar: chooseBotAvatar(occupiedAvatars.value, String(Math.random()), bot.settings.avatar) }
  }
  newEntry('assistant')
}
watch([creationSource, copyRefresh], ([id], _, cleanup) => {
  copyPreview.value = undefined
  copyError.value = ''
  if (!id) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  void getBotConfiguration(id, undefined, undefined, controller.signal)
    .then(data => { if (!controller.signal.aborted) copyPreview.value = data })
    .catch(cause => { if (!controller.signal.aborted) copyError.value = errorMessage(cause) })
}, { immediate: true })
async function created(result: Awaited<ReturnType<typeof creation.save>>) {
  await state.refreshCatalog()
  form.value = creationKind.value
  if (!result) return
  if (result.returnToChannel) {
    const owner = catalog.value?.conversations.find(row => row.id === result.selectedId)?.ownerId
    if (owner) {
      channelForm.value.memberIds = [...new Set([...channelForm.value.memberIds, owner])]
      channelForm.value.defaultAssistantId ||= owner
    }
    await nextTick()
    document.getElementById('bot-create-channel-assistant')?.focus()
  } else await state.choose(result.selectedId)
}
async function archiveObject(id: string, name: string, archived: boolean) {
  if (selected.value && !conv.value?.archived && !await state.saveDraft(selected.value)) return
  archiveTarget.value = { id, name, archived }
  archiveImpact.value = undefined
  navOpen.value = false
  showForm('archive')
  if (!archived) await refreshArchiveImpact()
}
let archiveImpactRequest = 0
async function refreshArchiveImpact() {
  const target = archiveTarget.value
  if (!target || target.archived || form.value !== 'archive') return
  const request = ++archiveImpactRequest
  const { id } = target
  const current = () => request === archiveImpactRequest && form.value === 'archive' && archiveTarget.value === target
  archiveImpact.value = undefined
  formError.value = ''
  try {
    const impact = await getBotArchiveImpact(id)
    if (current()) {
      const pending = Object.entries(state.pendingReceipts()).filter(([conversation, receipt]) =>
        receipt.assistantId === id || catalog.value?.conversations.some(row => row.id === conversation && row.ownerId === id))
      archiveImpact.value = { ...impact, conversations: [...new Set([...impact.conversations, ...pending.map(([conversation]) => conversation)])] }
    }
  } catch (cause) {
    if (current()) formError.value = errorMessage(cause)
  }
}
function requestDeleteAssistant(bot: Assistant, trigger: EventTarget | null) {
  if (!bot.archived || operation.value) return
  deleteTrigger = trigger instanceof HTMLElement ? trigger : undefined
  deleteError.value = ''
  deleteNotice.value = ''
  navOpen.value = false
  deleteTarget.value = { kind: 'assistant', assistant: bot, name: bot.settings.name }
}
function requestDeleteChannel(channel: Channel, trigger: EventTarget | null) {
  if (!channel.archived || operation.value || !catalog.value) return
  deleteTrigger = trigger instanceof HTMLElement ? trigger : undefined
  deleteError.value = ''
  deleteNotice.value = ''
  navOpen.value = false
  deleteTarget.value = { kind: 'channel', channel, name: channel.settings.name, version: catalog.value.catalog.version }
}
function requestDeleteSession(session: ConversationSummary, trigger?: HTMLElement) {
  if (!session.archived || operation.value) return
  deleteTrigger = trigger ?? document.getElementById('bot-conversation-actions') ?? undefined
  deleteError.value = ''
  deleteNotice.value = ''
  navOpen.value = false
  deleteTarget.value = { kind: 'session', session, name: session.title }
}
function closeDeleteDialog() {
  if (!operation.value) deleteTarget.value = undefined
}
function returnDeleteFocus(event: Event) {
  event.preventDefault()
  const trigger = deleteTrigger
  deleteTrigger = undefined
  const fallback = wideNav.value ? document.querySelector<HTMLElement>('.bot-nav-head button[aria-label="新建"]')
    : document.getElementById('bot-open-navigation')
  const target = trigger?.getClientRects().length ? trigger : fallback
  target?.focus()
}
async function confirmDelete() {
  const target = deleteTarget.value
  if (!target || operation.value || deleteNeedsReconnect.value) return
  deleteError.value = ''
  if (target.kind === 'session' && state.sessionBlocked(target.session.id)) {
    deleteError.value = '这段会话仍有待处理任务，请处理后再删除。'
    return
  }
  if (target.kind === 'channel' && catalog.value?.conversations.some(row =>
    row.ownerId === target.channel.id && state.sessionBlocked(row.id))) {
    deleteError.value = '这个频道仍有待处理任务，请处理后再删除。'
    return
  }
  const command = target.kind === 'assistant'
    ? { action: 'deleteArchivedAssistant', id: target.assistant.id }
    : target.kind === 'channel'
      ? { action: 'deleteArchivedChannel', id: target.channel.id, version: target.version }
      : { action: 'deleteArchivedConversation', id: target.session.id, conversationVersion: target.session.version }
  if (!await state.changeCatalog(command, cause => {
    if (target.kind !== 'assistant' && cause instanceof ApiError && cause.status === 501) {
      deleteError.value = deleteReconnectMessage
    } else {
      deleteError.value = errorMessage(cause)
      if (target.kind === 'channel' && target.version !== catalog.value?.catalog.version) {
        deleteError.value += ' 请关闭弹窗后重新确认。'
      }
    }
  })) return
  if (target.kind === 'assistant') {
    delete assistantDrafts[target.assistant.id]
    delete instructionDrafts[target.assistant.id]
    delete preferenceDrafts[target.assistant.id]
  }
  if (target.kind === 'channel') delete channelDrafts[target.channel.id]
  deleteNotice.value = '已删除' + deleteKindLabel.value + '「' + target.name + '」。'
  deleteTarget.value = undefined
}
function move(id: string, name: string, folderId: string | null) {
  moveTarget.value = { id, name }
  moveFolder.value = folderId ?? ''
  navOpen.value = false
  showForm('move')
}
function renameFolder(value: BotFolder) {
  folder.value = value
  folderName.value = value.name
  navOpen.value = false
  showForm('folder')
}
function deleteFolder(value: BotFolder) {
  folder.value = value
  navOpen.value = false
  showForm('delete-folder')
}
function renameSession(item: ConversationSummary, trigger?: HTMLElement) {
  renameTrigger = trigger ?? document.getElementById('bot-conversation-actions') ?? undefined
  renameTarget.value = item
  sessionTitle.value = item.title
  sessionActionError.value = ''
  navOpen.value = false
  showForm('rename')
}
function returnRenameFocus(event: Event) {
  if (!renameTrigger) return
  event.preventDefault()
  const target = renameTrigger.getClientRects().length ? renameTrigger : document.getElementById('bot-open-navigation')
  renameTrigger = undefined
  target?.focus({ preventScroll: true })
}
async function toggleSessionArchive(item: ConversationSummary) {
  sessionActionError.value = ''
  if (!await state.saveConversation(item.id, !item.archived)) {
    sessionActionError.value = '「' + item.title + '」' + (errors[item.id] || '暂时无法更新，请重试。')
  }
}
function channelValidation(settings: ChannelSettings) {
  if (!settings.name.trim()) return '请输入频道名称。'
  if (!settings.memberIds.length) return '请至少选择一位助手。'
  const assistants = catalog.value?.catalog.assistants ?? []
  if (settings.memberIds.some(id => !assistants.some(bot => bot.id === id))) return '请先移除已不可用的成员。'
  if (!settings.memberIds.includes(settings.defaultAssistantId) ||
    !assistants.some(bot => bot.id === settings.defaultAssistantId && !bot.archived)) {
    return '请选择一位在用成员作为默认接手助手。'
  }
  return ''
}
async function commitForm() {
  let ok = false
  const choice = form.value
  switch (choice) {
    case 'assistant':
    case 'channel':
      if (catalog.value) {
        formError.value = choice === 'channel' ? channelValidation(channelForm.value) : ''
        if (formError.value) return
        const result = await creation.save(catalog.value.catalog.version, copyPreview.value?.options.revision)
        if (!result && !creationReceipt.value && creationSource.value) copyRefresh.value++
        await created(result)
      }
      return
    case 'archive':
      if (!archiveTarget.value) return
      ok = await state.changeCatalog({ action: 'setObjectArchived', id: archiveTarget.value.id, archived: !archiveTarget.value.archived })
      break
    case 'folder': ok = await state.changeCatalog({ action: 'saveFolder', id: folder.value?.id, name: folderName.value }); break
    case 'delete-folder': ok = await state.changeCatalog({ action: 'deleteFolder', id: folder.value?.id }); break
    case 'move': ok = await state.changeCatalog({ action: 'move', id: moveTarget.value?.id, folderId: moveFolder.value || null }); break
    case 'rename':
      if (!renameTarget.value) return
      ok = await state.saveConversation(renameTarget.value.id, false, sessionTitle.value)
      break
    case 'new-dialogue':
      if (conv.value && !await state.saveDraft(conv.value.id)) break
      ok = await state.changeCatalog({ action: 'newConversation', ownerId: conv.value?.ownerId })
      break
    case 'grant':
      if (!editBasis.value || editBasis.value.conversationId !== selected.value) break
      ok = await state.changeConversation({
        action: 'grantEdit', checkout: editBasis.value.checkout.digest, assistantId: editBasis.value.assistantId,
        basis: editBasis.value.basis
      })
      break
  }
  if (form.value !== choice) return
  if (ok) form.value = undefined
  else formError.value = errors[choice === 'rename' ? renameTarget.value?.id ?? '' : selected.value] || catalogError.value || '无法保存，请核对当前记录。'
}
async function saveAssistantAvatar(avatar: BotAvatarChoice) {
  const bot = profileOwner.value
  if (!bot || bot.archived) return false
  return state.saveAssistantAvatar(bot.id, avatar)
}

async function saveSettings() {
  const bot = profileOwner.value
  const channel = channelOwner.value
  const channelDraft = channel && channelDrafts[channel.id]
  settingsNotice.value = channelDraft ? channelValidation(channelDraft) : ''
  if (settingsNotice.value) return
  const result = channel && channelDraft ? await state.changeCatalog({ action: 'saveChannel', id: channel.id, settings: channelDraft })
    : bot && assistantDrafts[bot.id] ? await state.changeCatalog({ action: 'saveAssistant', id: bot.id,
      settings: assistantDrafts[bot.id], preserveInstruction: true }) : false
  if ((channelOwner.value?.id ?? profileOwner.value?.id) === (channel?.id ?? bot?.id)) {
    settingsNotice.value = result ? '设置已保存' : catalogError.value || '无法保存设置。'
  }
}
async function saveInstruction(expectedInstruction: string, instruction: string) {
  const bot = profileOwner.value
  if (!bot) return
  settingsNotice.value = ''
  const saved = await state.changeCatalog({ action: 'saveAssistantInstruction', id: bot.id, expectedInstruction, instruction })
  if (saved) delete instructionDrafts[bot.id]
  if (profileOwner.value?.id === bot.id) settingsNotice.value = saved ? '指令已保存' : catalogError.value || '无法保存指令。'
}
async function refreshConfiguration() {
  const previous = conv.value
  configurationRevision.value++
  if (selected.value) await state.open(selected.value)
  if (previous?.grant && conv.value?.id === previous.id && !conv.value.grant) {
    errors[previous.id] = '范围已更新，原编辑授权失效。任务草稿已保留。'
  }
}
async function openSource(conversation: string, round?: string | null) {
  settingsOpen.value = false
  await state.choose(conversation)
  await state.open(conversation)
  if (!round) return
  const rounds = view.value?.rounds ?? []
  const index = rounds.findIndex(row => row.id === round)
  if (index >= 0) roundLimit.value = Math.max(roundLimit.value, rounds.length - index)
  await nextTick()
  const card = document.getElementById('bot-round-' + round)
  const target = card?.querySelector<HTMLElement>('.bot-question [data-bot-question]') ?? card
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
function reviewMemory() {
  assistantSection.value = 'memory'
  settingsOpen.value = true
}
const overviewItems = computed<BotOverviewItem[]>(() => {
  const snapshot = overviewSnapshot.value
  if (!snapshot) return []
  const rows = [...snapshot.items]
  const names = new Map(snapshot.projects.map(project => [project.id, project.name]))

  for (const [conversationId, receipt] of Object.entries(state.pendingReceipts())) {
    if (rows.some(row => row.target.kind === 'conversation' && row.target.conversationId === conversationId
      && row.target.requestId === receipt.requestId)) continue
    const conversation = catalog.value?.conversations.find(row => row.id === conversationId)
    if (!conversation || (receipt.projectId && !names.has(receipt.projectId))) continue
    const assistant = snapshot.bots.find(row => row.id === (receipt.assistantId || conversation.ownerId))
    const channel = catalog.value?.catalog.channels.find(row => row.id === conversation.ownerId)
    const recordedAt = receipt.createdAt ?? conversation.createdAt ?? snapshot.generatedAt
    rows.push({
      id: `local:receipt:${conversationId}:${receipt.requestId}`, section: 'attention',
      kind: channel ? 'channel' : 'conversation', stateCode: 'receipt', stateLabel: '受理待核对', tone: 'attention',
      title: conversation.title || '本轮任务受理回执', description: '回到原会话核对该次受理请求。',
      context: `原请求 ${receipt.requestId}`,
      botId: assistant?.id ?? null, botName: assistant?.name ?? '接手助手', botProfile: assistant?.profile ?? null,
      ownerId: conversation.ownerId, ownerName: channel?.settings.name ?? null,
      projectId: receipt.projectId ?? null, projectName: names.get(receipt.projectId ?? '') ?? null,
      host: '宿主待核对', updatedAt: recordedAt, sortTime: recordedAt, actionLabel: '核对原请求',
      target: { kind: 'conversation', conversationId, roundId: null, jobId: null, requestId: receipt.requestId, state: 'receipt' },
      triage: null, localOnly: true,
    })
  }
  for (const [id, jobId] of Object.entries(state.stopRequests)) {
    const index = rows.findIndex(row => row.target.kind === 'conversation'
      && row.target.conversationId === id && row.target.jobId === jobId && row.section !== 'recent')
    const row = rows[index]
    if (row?.target.kind !== 'conversation' || (row.section === 'attention' && row.stateCode !== 'answer')) continue
    rows[index] = {
      ...row, section: 'attention', stateCode: 'stop', stateLabel: '停止待核对', tone: 'attention',
      description: '请从原轮核对停止结果。', actionLabel: '查看停止记录',
      target: { ...row.target, state: 'stop', questionId: undefined }, localOnly: true,
    }
  }
  const attention = rows.filter(row => row.section === 'attention').sort((a, b) =>
    String(a.sortTime ?? a.updatedAt ?? '').localeCompare(String(b.sortTime ?? b.updatedAt ?? '')),
  )
  return [...attention, ...rows.filter(row => row.section !== 'attention')]
})
const overviewTotalAttention = computed(() => overviewSnapshot.value
  ? overviewItems.value.filter(item => item.section === 'attention').length : null)
const focusedRoundMissing = computed(() => !!routeRound.value && !!view.value
  && !view.value.rounds.some(row => row.id === routeRound.value))
const interruptedAttention = computed(() => new Set(overviewItems.value.flatMap(row =>
  row.stateCode === 'interrupted' && row.target.kind === 'conversation' ? [row.target.jobId] : [])))

function refreshOverview(force = false): Promise<void> {
  if (overviewRead) return overviewRead
  if (expired.value || (!force && document.visibilityState === 'hidden')) return Promise.resolve()
  const reader = new AbortController()
  const signal = AbortSignal.any([reader.signal, AbortSignal.timeout(5000)])
  overviewReader = reader
  overviewLoading.value = true
  overviewRead = getBotOverview(signal).then(async data => {
    if (reader.signal.aborted) return
    overviewSnapshot.value = data
    overviewError.value = ''
    await state.reconcileOverviewReceipts(data, signal)
  }).catch(cause => {
    if (reader.signal.aborted) return
    if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
      overviewSnapshot.value = undefined
      resetOverviewFilters()
      triageOpen.value = false
    }
    overviewError.value = cause instanceof DOMException && cause.name === 'TimeoutError'
      ? 'Bot 记录读取超时' : 'Bot 会话与工程记录：' + errorMessage(cause)
  }).finally(() => {
    if (overviewReader === reader) clearOverviewRead()
  })
  return overviewRead
}

function clearOverviewRead() {
  overviewReader?.abort()
  overviewReader = undefined
  overviewRead = undefined
  overviewLoading.value = false
}

function resetOverviewFilters() {
  overviewFilters.value = { bot: 'all', project: 'all', kind: 'all' }
}

async function focusOverview() {
  if (!isOverview.value) return
  const path = route.fullPath
  const position = window.history.state?.position
  const saved = (window.history.state?.botOverview as OverviewPosition | undefined) ?? consumePendingOverviewPosition()
  if (saved) {
    overviewFilters.value = saved.filters
    triageOpen.value = saved.triageOpen
  }
  const query = route.query.section
  const section = query === 'attention' || query === 'running' || query === 'recent' ? query : undefined
  await refreshOverview(true)
  await nextTick()
  if (expired.value || route.fullPath !== path || window.history.state?.position !== position || !overviewRef.value) return
  if (saved) {
    window.history.replaceState({ ...window.history.state, botOverview: undefined }, '')
    overviewRef.value?.focusPosition(saved.section, saved.trigger, saved.scroll)
  } else if (section) overviewRef.value?.focusPosition(section)
}

function goOverview(section?: BotOverviewSection) {
  navOpen.value = false
  settingsOpen.value = false
  if (!section && route.query.from === overviewOrigin) {
    if (selected.value) void state.saveDraft(selected.value)
    returnToBotOverview(router)
    return
  }
  if (!isOverview.value) void state.openOverview(section)
  else if (section) overviewRef.value?.focusPosition(section)
}

async function openOverviewTarget(target: BotOverviewTarget, trigger: string, section?: BotOverviewSection) {
  const saved: OverviewPosition = {
    filters: { ...overviewFilters.value }, scroll: overviewRef.value?.readScroll() ?? 0,
    section, trigger, triageOpen: triageOpen.value,
  }
  window.history.replaceState({ ...window.history.state, botOverview: saved }, '')
  rememberOverviewPosition(saved)
  await router.push(overviewDestination(target))
}

watch([isOverview, () => route.query.section], () => {
  if (isOverview.value) void focusOverview()
}, { immediate: true, flush: 'post' })
watch(() => active.value?.status, () => { void refreshOverview() })
watch(expired, value => {
  if (value) {
    clearOverviewRead()
    resetOverviewFilters()
    triageOpen.value = false
  } else if (isOverview.value) void refreshOverview()
}, { flush: 'sync' })
onScopeDispose(clearOverviewRead)
useEventListener(window, 'online', () => { void refreshOverview(); void state.refreshCatalog() })
useEventListener(document, 'visibilitychange', () => { if (!document.hidden) void refreshOverview() })
useRealtimeTopic(['bots:overview', 'queue', 'directory'], () => { void refreshOverview() })

async function dismissAttention(id: string) {
  try { await dismissBotAttention(id); await refreshOverview() }
  catch (cause) { if (selected.value) errors[selected.value] = errorMessage(cause) }
}
const referenceTitle = computed(() => {
  const reference = editor.value?.reference
  if (!reference) return ''
  const old = view.value?.rounds.find(row => row.id === reference.roundId)
  if (!old) return '引用来源待核对'
  return (reference.kind === 'user' ? '你的消息' : old.bot.assistantName + (reference.kind === 'message' ? ' 的消息' : ' 的原轮记录')) + ' · ' + old.id.slice(0, 8)
})
function addReference(reference: BotReference) {
  if (isInvalidatedSession.value) return
  state.changeTaskDetails({ reference })
  document.getElementById('bot-draft')?.focus()
}
async function openReference(reference: BotReference) {
  await openSource(selected.value, reference.roundId)
  if (reference.kind === 'user') return
  if (reference.kind === 'message') {
    sourceMessage.value = { roundId: reference.roundId, messageId: reference.messageId }
    return
  }
  const target = document.getElementById('bot-conclusion-' + reference.roundId)
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
async function prepareReadOnlyDraft(job: BotRound, prompt: string, expectedDelivery?: string[]) {
  const id = job.bot.conversationId
  if (conv.value?.id !== id || conv.value.archived || isInvalidatedSession.value || !editor.value) return false
  const safety = job.bot.edit === false
    ? '请按当前范围只读处理。'
    : '先只读核对原轮的文件变更和当前检出。已有或归属不明的改动需先确认，再决定是否重新授权。'
  const task = safety + '\n' + prompt
  const merge = () => editor.value?.text.trim() ? editor.value.text + '\n\n' + task : task
  const tooLong = () => { errors[id] = '合并后的续办草稿超过长度限制，请先缩短底部草稿。'; return false }
  if (merge().length > 32000) return tooLong()
  if (conv.value.grant && !await state.changeConversation({ action: 'revokeEdit' })) return false
  if (conv.value?.id !== id || conv.value.archived || conv.value.grant || !editor.value) return false
  const text = merge()
  if (text.length > 32000) return tooLong()
  state.changeTaskDetails({
    text,
    reference: { kind: 'conclusion', roundId: job.id },
    expectedDelivery: editor.value.text.trim() ? undefined : expectedDelivery,
  })
  errors[id] = ''
  await nextTick()
  if (conv.value?.id === id) document.getElementById('bot-draft')?.focus()
  return true
}
async function prepareFollowup(job: BotRound, remaining: string[], retry: boolean) {
  const next = retry ? '再次核对原任务：' + job.bot.prompt
    : '继续核对原轮的未完成事项。' + (remaining.length ? '\n' + remaining.map(value => '- ' + value).join('\n') : '')
  await prepareReadOnlyDraft(job, next, remaining)
}
function prepareQuestionContinuation(job: BotRound, question: BotQuestion, answer: string) {
  const prompt = `依据原轮记录和这次补充答复，继续处理原任务。\n原问题：${question.prompt}\n补充答复：${answer}`
  return prepareReadOnlyDraft(job, prompt, job.bot.expectedDelivery)
}
function bringDelivery() {
  const lines = channelOwner.value?.settings.expectedDelivery.trim().split('\n').filter(Boolean) ?? []
  state.changeTaskDetails({ expectedDelivery: lines })
  deliveryOpen.value = true
  void nextTick(() => document.getElementById('bot-expected-delivery')?.focus())
}
function showScope() {
  scopeProject.value = conv.value?.checkout?.projectId ?? ''
  stagedScope.value = conv.value?.checkout ?? undefined
  scopeRuntime.value = conv.value?.runtime ? { ...conv.value.runtime } : undefined
  scopeError.value = ''
  scopeOpen.value = true
}
watch([scopeProject, scopeOpen], ([id, open], _, cleanup) => {
  stagedScope.value = undefined
  scopeError.value = ''
  checkBusy.value = false
  if (!id || !open) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  checkBusy.value = true
  void getBotCheckout(id, controller.signal).then(data => {
    if (!controller.signal.aborted) stagedScope.value = data
  }).catch(cause => {
    if (!controller.signal.aborted) scopeError.value = errorMessage(cause)
  }).finally(() => { if (!controller.signal.aborted) checkBusy.value = false })
})
async function saveScope() {
  if (!conv.value || !canChange.value || (scopeProject.value && !stagedScope.value)) return
  const original = conv.value
  const draftRuntime = scopeRuntime.value
  if (original.checkout?.digest !== stagedScope.value?.digest) {
    const saved = await state.changeConversation({ action: 'setCheckout', projectId: scopeProject.value || null, checkout: stagedScope.value?.digest ?? null })
    if (!saved || original.id !== selected.value) return
  }
  if (draftRuntime && !view.value?.rounds.length && JSON.stringify(original.runtime) !== JSON.stringify(draftRuntime)) {
    if (!await state.changeConversation({ action: 'setRuntime', runtime: draftRuntime })) return
  }
  scopeOpen.value = false
}
async function prepareGrant() {
  const original = conv.value
  const checkout = original?.checkout
  if (!canChange.value || !canRequestEdit.value || !recipient.value || !original || !checkout || !runtime.value || !availability.value?.available) return
  const bot = recipient.value
  const basis = { assistantVersion: bot.version, runtime: { ...runtime.value }, model: availability.value.model ?? effectiveModel.value ?? null }
  const checkedRuntime = runtimeLabel.value + ' · ' + runtimeModelLabel.value
  try {
    const [current, configuration] = await Promise.all([getBotCheckout(checkout.projectId),
      getBotConfiguration(bot.id, checkout.projectId, undefined, undefined, !!channelOwner.value)])
    if (conv.value?.id !== original.id) return
    if (recipient.value?.id !== bot.id || recipient.value.version !== bot.version ||
      JSON.stringify(runtime.value) !== JSON.stringify(basis.runtime)) {
      errors[original.id] = '接手助手或宿主设置已变化，请重新核对。'
      return
    }
    if (current.digest !== checkout.digest) {
      errors[original.id] = '工程检出已变化，请在运行设置重新核对。'
      return
    }
    if (configuration.options.permission === 'readOnly' || configuration.scope.reason) {
      errors[original.id] = configuration.scope.reason ?? '助手的工程权限上限为仅只读。'
      return
    }
    editBasis.value = { conversationId: original.id, checkout: current, assistantId: bot.id, name: bot.settings.name,
      runtimeLabel: checkedRuntime, basis: { ...basis, folderScope: configuration.scope } }
    scopeOpen.value = false
    showForm('grant')
  } catch (cause) { errors[original.id] = errorMessage(cause) }
}
function selectAssistant(id: string | null) {
  state.changeDraft(editor.value?.text ?? '', id, true)
  mentionOpen.value = false
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}
const contextSession = computed(() => view.value?.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
const contextUsage = computed(() => contextSession.value?.contextUsage ?? null)
const contextUsageLabel = computed(() => {
  const u = contextUsage.value
  if (!u) return null
  if (u.warningLevel === 'unknown' || u.ratio === null || u.used === null || u.size === null) {
    return '窗口占用未知（单次最新调用）'
  }
  const pct = Math.round(u.ratio * 100)
  return `上下文占用 ${pct}%（${u.used.toLocaleString('zh-CN')} / ${u.size.toLocaleString('zh-CN')} tokens）`
})
const handoffBusy = shallowRef(false)
const distillBusy = shallowRef(false)
const distillRun = shallowRef<BotDistillRunItem | null>(null)
const distillNotice = shallowRef('')
const distillError = shallowRef('')

async function handleGenerateHandoff() {
  if (!conv.value || handoffBusy.value || active.value || isInvalidatedSession.value || dshReadOnlyView.value) return
  handoffBusy.value = true
  errors[conv.value.id] = ''
  try {
    await generateConversationHandoff(conv.value.id)
    await state.open(conv.value.id)
  } catch (cause) {
    errors[conv.value.id] = errorMessage(cause)
  } finally {
    handoffBusy.value = false
  }
}

async function handleLearnDistill() {
  if (!conv.value || distillBusy.value || active.value || isInvalidatedSession.value || dshReadOnlyView.value) return
  distillBusy.value = true
  distillError.value = ''
  distillNotice.value = ''
  try {
    const res = await runMemoryDistill('conversation', conv.value.id)
    distillRun.value = res.run
    distillNotice.value = res.run.notice || `已完成经验蒸馏：生成 ${res.run.generatedCount} 条待确认候选（跳重 ${res.run.skippedDuplicateCount} / 过滤活体态 ${res.run.skippedLiveStateCount} / 拦截密钥 ${res.run.blockedSecretCount}）。`
    void refreshOverview()
    refreshConfiguration()
  } catch (cause) {
    distillError.value = errorMessage(cause)
  } finally {
    distillBusy.value = false
  }
}

async function handleStopDistill() {
  if (!distillRun.value || !distillBusy.value) return
  try {
    const res = await stopMemoryDistill(distillRun.value.id)
    distillRun.value = res.run
    distillNotice.value = res.stalledNotice || '已停止本次蒸馏任务。'
  } catch (cause) {
    distillError.value = errorMessage(cause)
  }
}

async function openFreshConversationForOwner() {
  const owner = selectedOwner.value.channel ?? selectedOwner.value.assistant
  if (!owner || owner.archived) return
  if (selectedOwner.value.channel) {
    showForm('new-dialogue')
    return
  }
  await state.changeCatalog({ action: 'newConversation', ownerId: owner.id })
}

async function handleHandoffOpened(newConvId: string) {
  await state.refreshCatalog()
  await state.choose(newConvId)
}

function send() {
  const raw = editor.value?.text.trim() ?? ''
  // FR-06.1: Intercept `/learn` explicitly WITHOUT mutating draft, WITHOUT consuming edit grant, WITHOUT sending chat round!
  if (raw === '/learn' && conv.value && !conv.value.archived && !dshReadOnlyView.value) {
    void handleLearnDistill()
    return
  }
  if (!availability.value?.available || !canChange.value || isInvalidatedSession.value) return
  void state.send()
}
function composerKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === '@' && channelOwner.value && event.target instanceof HTMLTextAreaElement) {
    const at = event.target.selectionStart
    if (at === 0 || /\s/u.test(event.target.value[at - 1] ?? '')) {
      event.preventDefault()
      mentionOpen.value = true
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
}
function readConversation(id: string) {
  state.choose(id)
  if (!wideSettings.value) settingsOpen.value = false
}
function focusGrantCancel(event: Event) {
  if (form.value !== 'grant') return
  event.preventDefault()
  document.getElementById('bot-grant-cancel')?.focus()
}
function newBotConversation() {
  const owner = profileOwner.value
  if (!owner || owner.archived || !conv.value) return
  return state.changeCatalog({ action: 'newConversation', ownerId: owner.id })
}
const pageActionsInToolbar = useDshPageActions(() => {
  if (dshReadOnlyView.value) return []
  if (profileOwner.value && !profileOwner.value.archived && conv.value)
    return [{ id: 'new-conversation', label: '新建会话', primary: true, focusContent: true, run: newBotConversation }]
  if (catalog.value && !selected.value && !view.value)
    return [{ id: 'new-assistant', label: '新建助手', primary: true, focusContent: true, run: () => newEntry('assistant') }]
  return []
})
</script>

<template>
  <div class="pi-workspace bot-workbench" :data-history="wideNav"
    :data-settings="wideSettings && settingsOpen && !!settingsOwner">
    <BotSidebar v-if="catalog && wideNav" :source="catalog" :owner="selectedSummary?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation" :session-blocked="state.sessionBlocked"
      :overview-active="isOverview && !setupGuideOpen" :overview-total="overviewTotalAttention" :read-only="dshReadOnlyView"
      @open-overview="setupGuideOpen = false; goOverview()"
      @open-setup-guide="openSetupGuide"
      @pick="id => { setupGuideOpen = false; state.choose(id) }" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder" @copy="copyAssistant" @archive="archiveObject"
      @delete-assistant="requestDeleteAssistant" @delete-channel="requestDeleteChannel"
      @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
      @rename-session="renameSession" @archive-session="toggleSessionArchive" @delete-session="requestDeleteSession"
      @session="state.changeCatalog({ action: 'newConversation', ownerId: $event })" />
    <header class="pi-bar bot-top">
      <div class="bot-top-leading">
        <Button variant="ghost" size="icon" as-child>
          <RouterLink to="/workbench" aria-label="返回工作台" title="返回工作台"><ArrowLeft aria-hidden="true" /></RouterLink>
        </Button>
        <Button v-if="!wideNav" id="bot-open-navigation" type="button" size="icon" variant="ghost"
          aria-label="打开助手与频道" title="打开助手与频道" :aria-expanded="navOpen" aria-haspopup="dialog"
          @click="navOpen = true"><PanelLeft aria-hidden="true" /></Button>
        <div class="pi-bar-identity">
          <BotWorkspaceIcon v-if="isOverview" />
          <BotChannelAvatar v-else-if="selectedOwner.channel" :members="members" :size="34" />
          <BotAvatar v-else :avatar="selectedOwner.assistant?.settings.avatar" :identity="selectedOwner.assistant?.id" :size="34" />
          <div class="pi-bar-copy">
            <h1 :title="headerTitle">{{ headerTitle }}</h1>
            <span v-if="headerSubtitle" class="truncate" :title="headerSubtitle">{{ headerSubtitle }}</span>
          </div>
        </div>
      </div>
      <div v-if="catalog || creationReceipt" class="bot-top-actions">
        <Button v-if="!isOverview" type="button" variant="ghost" size="sm" @click="goOverview()">
          <LayoutGrid :size="15" aria-hidden="true" /><span>总览</span>
        </Button>
        <Button variant="outline" size="sm" as-child>
          <RouterLink :to="{ name: 'bot-deliveries' }">工程任务</RouterLink>
        </Button>
        <Button v-if="creationReceipt" type="button" variant="ghost" size="sm" @click="newEntry(creationReceipt.kind)">
          <ClipboardCheck aria-hidden="true" /><span>核对新建结果</span>
        </Button>
        <Button v-if="catalog" type="button" :size="overviewTotalAttention !== 0 ? 'sm' : 'icon'" variant="ghost"
          :aria-label="overviewTotalAttention === null ? '待处理数量未知' : '待处理 ' + overviewTotalAttention + ' 项'" title="待处理"
          @click="goOverview('attention')">
          <Bell aria-hidden="true" /><small v-if="overviewTotalAttention === null || overviewTotalAttention > 0" aria-hidden="true" class="tabular-nums">{{ overviewTotalAttention === null ? '?' : overviewTotalAttention }}</small>
        </Button>
        <DropdownMenu v-if="selectedOwner.assistant && !selectedOwner.assistant.archived && selectedSummary">
          <DropdownMenuTrigger as-child>
            <Button id="bot-conversation-actions" type="button" size="sm" variant="ghost" aria-label="会话操作" :disabled="!conv">会话<ChevronDown aria-hidden="true" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent v-if="conv" align="end">
            <DropdownMenuItem v-if="!pageActionsInToolbar" @select="newBotConversation"><Plus />新建会话</DropdownMenuItem>
            <DropdownMenuItem :disabled="!canChange" @select="renameSession(conv)">重命名会话</DropdownMenuItem>
            <DropdownMenuItem :disabled="operation || state.sessionBlocked(conv.id)" @select="toggleSessionArchive(conv)">
              {{ conv.archived ? '恢复会话' : '归档会话' }}
            </DropdownMenuItem>
            <DropdownMenuItem v-if="conv.archived" variant="destructive" :disabled="operation"
              @select="requestDeleteSession(conv)"><Trash2 aria-hidden="true" />删除会话</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button v-if="settingsOwner" type="button" size="icon" variant="ghost"
          :aria-label="selectedOwner.channel ? '频道设置' : '助手设置'" :title="selectedOwner.channel ? '频道设置' : '助手设置'" :aria-expanded="settingsOpen"
          @click="settingsOpen = !settingsOpen"><Settings2 aria-hidden="true" /></Button>
        <Button v-if="profileOwner?.archived" type="button" size="sm" variant="outline"
          @click="archiveObject(profileOwner.id, profileOwner.settings.name, true)"><RotateCcw aria-hidden="true" /><span>恢复助手</span></Button>
        <Button v-if="channelOwner?.archived" type="button" size="sm" variant="outline"
          @click="archiveObject(channelOwner.id, channelOwner.settings.name, true)"><RotateCcw aria-hidden="true" /><span>恢复频道</span></Button>
      </div>
    </header>
    <section v-workbench-arrival="conv?.id || (isOverview && overviewSnapshot ? 'overview' : undefined)" class="pi-stage bot-stage"
      :aria-busy="!!selected && !view && !errors[selected] && !catalogError">
      <p v-if="deleteNotice" class="muted px-3 py-2 text-sm" role="status">{{ deleteNotice }}</p>
      <div v-if="catalogError" class="bot-notice" role="alert">{{ catalogError }} <Button size="sm" variant="ghost" @click="state.refreshCatalog()">重新加载</Button></div>
      <p v-if="sessionActionError" class="bot-notice" role="alert">{{ sessionActionError }}</p>
      <BotSetupGuidePanel
        v-if="setupGuideOpen && !dshReadOnlyView"
        @close="setupGuideOpen = false"
        @catalog-changed="state.refreshCatalog(); refreshOverview()"
        @open-entity="openAppliedSetupEntity"
      />
      <div v-else-if="selected && !view" class="bot-session-pending">
        <p v-if="errors[selected]" role="alert">{{ errors[selected] }}</p>
        <Button v-if="errors[selected]" variant="outline" @click="state.open(selected)">重试读取</Button>
        <LoadingSkeleton v-else :key="selected" variant="text" :rows="3" label="正在读取会话" show-status />
      </div>
      <div v-else-if="isOverview && catalog && !hasActiveAssistants && !overviewItems.length" class="bot-start">
        <BotAvatar :size="70" />
        <h2>开始搭建你的第一组助手与频道</h2>
        <p class="muted">直接用自然语言描述职责与分工，系统只读盘点并生成可微调的提案卡；也可手工填表新建。</p>
        <div class="mt-2 flex flex-wrap justify-center gap-2">
          <Button v-if="!dshReadOnlyView" type="button" @click="openSetupGuide">
            <Sparkles :size="15" aria-hidden="true" /><span>用对话搭建</span>
          </Button>
          <Button v-if="!pageActionsInToolbar && !dshReadOnlyView" type="button" variant="outline" @click="newEntry('assistant')">
            <Plus :size="15" aria-hidden="true" /><span>手工填表新建</span>
          </Button>
        </div>
      </div>
      <BotOverviewPanel v-else-if="isOverview" ref="overviewRef"
        v-model:filters="overviewFilters" v-model:triage-open="triageOpen"
        :items="overviewItems"
        :triage-only="overviewSnapshot?.triageOnly ?? []"
        :restart-paused-watchers="overviewSnapshot?.restartPausedWatchers"
        :pending-proposals="overviewSnapshot?.pendingProposals"
        :read-only="dshReadOnlyView"
        :total-attention="overviewTotalAttention"
        :bots="overviewSnapshot?.bots ?? []" :assistants="assistantsById"
        :projects="overviewSnapshot?.projects ?? []"
        :loading="overviewLoading"
        :error="overviewError"
        :stale="overviewStale"
        :last-read-at="overviewSnapshot?.generatedAt ?? ''"
        @open="openOverviewTarget"
        @refresh="refreshOverview(true)"
        @reset-filters="resetOverviewFilters" />
      <div v-else-if="catalog && !view" class="bot-start">
        <BotAvatar :size="70" /><h2>创建你的第一个助手</h2>
        <p class="muted">设置职责后即可发起独立会话，或把助手组成频道。</p>
        <div class="mt-2 flex flex-wrap justify-center gap-2">
          <Button v-if="!dshReadOnlyView" type="button" @click="openSetupGuide"><Sparkles :size="15" aria-hidden="true" />用对话搭建</Button>
          <Button v-if="!pageActionsInToolbar && !dshReadOnlyView" type="button" variant="outline" @click="newEntry('assistant')"><Plus />手工填表新建</Button>
        </div>
      </div>
      <template v-else-if="view && conv">
        <p v-if="focusedRoundMissing" id="bot-origin-unavailable" class="bot-notice" tabindex="-1" role="status">原轮次已不可读取，可在当前会话核对其他记录。</p>

        <!-- FR-02.3 Category B Invalidation Banner -->
        <Transition name="bot-panel-reveal" appear>
          <div
            v-if="isInvalidatedSession"
            class="bot-ui-surface mx-4 mt-2.5 flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
            data-tone="danger"
            data-glass-surface
            data-a2ui-surface="category-b-banner"
            role="alert"
          >
            <div class="flex items-start gap-2.5 min-w-0 flex-1">
              <span class="bot-ui-icon-badge mt-0.5" data-tone="danger">
                <ShieldAlert :size="14" aria-hidden="true" />
              </span>
              <div class="min-w-0 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <strong class="text-[12.5px] font-semibold text-[#a12229]">当前会话上下文已失效（类别 B 安全封闭）</strong>
                  <span class="bot-ui-pill" data-tone="danger">
                    <span class="bot-ui-dot" aria-hidden="true" />
                    旧轮续办与交接已冻结
                  </span>
                </div>
                <p class="text-[#7f2d32] leading-relaxed">
                  {{ contextSession?.invalidatedReason || '发生敏感撤回、已读技能停用或权限变更，请新建干净会话继续（原轮准备续办与交接已禁用）。' }}
                </p>
              </div>
            </div>
            <Button
              v-if="!dshReadOnlyView && !conv.archived"
              type="button"
              size="sm"
              class="bg-[#3e6ae1] text-white hover:bg-[#345cc9] shrink-0"
              @click="openFreshConversationForOwner"
            >
              <MessageSquarePlus :size="13" aria-hidden="true" />
              <span>新建干净会话</span>
            </Button>
          </div>
        </Transition>

        <!-- FR-03.1 Context Occupancy & Handoff Provenance Bar -->
        <Transition name="bot-panel-reveal" appear>
          <div
            v-if="!conv.archived && (contextUsageLabel || conv.handoffSource || (view.rounds.length > 0 && !isInvalidatedSession && !dshReadOnlyView))"
            class="bot-context-strip"
            :data-level="contextUsage?.warningLevel ?? 'none'"
            data-glass-surface
            data-openui-surface="context-strip"
          >
            <div class="flex flex-wrap items-center gap-2.5 min-w-0 flex-1">
              <div v-if="contextUsageLabel" class="flex flex-wrap items-center gap-2 min-w-0">
                <span
                  class="bot-ui-icon-badge"
                  :data-tone="contextUsage?.warningLevel === 'warn90' ? 'danger' : contextUsage?.warningLevel === 'warn75' ? 'warn' : 'brand'"
                >
                  <Gauge :size="14" aria-hidden="true" />
                </span>
                <div class="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    class="bot-ui-pill"
                    :data-tone="contextUsage?.warningLevel === 'warn90' ? 'danger' : contextUsage?.warningLevel === 'warn75' ? 'warn' : 'neutral'"
                  >
                    <span class="bot-ui-dot" aria-hidden="true" />
                    {{ contextUsageLabel }}
                    <template v-if="contextUsage?.warningLevel === 'warn90'"> · 强烈建议生成交接摘要</template>
                    <template v-else-if="contextUsage?.warningLevel === 'warn75'"> · 建议择机生成交接摘要</template>
                  </span>
                  <div
                    v-if="contextUsage && contextUsage.ratio !== null"
                    class="bot-ui-meter w-24 shrink-0"
                    :title="`最新单次调用上下文窗口占比 ${Math.round(contextUsage.ratio * 100)}%`"
                  >
                    <div
                      class="bot-ui-meter-fill"
                      :data-tone="contextUsage.warningLevel === 'warn90' ? 'danger' : contextUsage.warningLevel === 'warn75' ? 'warn' : 'brand'"
                      :style="{ width: `${Math.min(100, Math.max(4, Math.round(contextUsage.ratio * 100)))}%` }"
                    />
                  </div>
                </div>
              </div>

              <div v-if="conv.handoffSource" class="flex flex-wrap items-center gap-1.5 min-w-0">
                <span class="bot-ui-pill" :data-tone="conv.handoffSource.sourceDeleted ? 'neutral' : 'brand'">
                  <History v-if="conv.handoffSource.sourceDeleted" :size="12" aria-hidden="true" />
                  <GitBranch v-else :size="12" aria-hidden="true" />
                  <span>交接来源：</span>
                  <template v-if="conv.handoffSource.sourceDeleted">
                    <span>{{ conv.handoffSource.tombstoneLabel || '原交接会话已删除' }}</span>
                  </template>
                  <Button
                    v-else
                    type="button"
                    variant="link"
                    size="sm"
                    class="h-auto min-h-0 p-0 text-[11px] font-semibold text-[#2f55be]"
                    @click="state.choose(conv.handoffSource.conversationId)"
                  >
                    {{ conv.handoffSource.title }}
                  </Button>
                </span>
              </div>
            </div>

            <div v-if="!dshReadOnlyView && view.rounds.length > 0 && !isInvalidatedSession" class="flex flex-wrap items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                :variant="contextUsage?.warningLevel === 'warn90' ? 'default' : 'outline'"
                :class="contextUsage?.warningLevel === 'warn90' ? 'bg-[#3e6ae1] text-white hover:bg-[#345cc9]' : ''"
                :disabled="handoffBusy || Boolean(active) || view.handoffDraft?.status === 'handoffDrafting'"
                @click="handleGenerateHandoff"
              >
                <GitBranch :size="13" aria-hidden="true" />
                <span>{{ handoffBusy || view.handoffDraft?.status === 'handoffDrafting' ? '正在提取交接摘要…' : '生成交接摘要' }}</span>
              </Button>
            </div>
          </div>
        </Transition>

        <!-- FR-03.2 Structured 6-Section Handoff Panel -->
        <BotHandoffPanel
          v-if="view.handoffDraft"
          :conversation-id="conv.id"
          :draft="view.handoffDraft"
          :invalidated-needs-fresh="isInvalidatedSession"
          :read-only="dshReadOnlyView || conv.archived"
          @updated="state.open(conv.id)"
          @opened-new-conversation="handleHandoffOpened"
          @create-fresh-conversation="openFreshConversationForOwner"
        />

        <!-- FR-06 /learn Distillation Feedback Banner -->
        <div
          v-if="distillError || distillNotice"
          class="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs"
          :class="distillError ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-muted/40 text-foreground'"
          role="status"
        >
          <span>{{ distillError || distillNotice }}</span>
          <div class="flex gap-1.5">
            <Button v-if="distillError && !distillBusy" type="button" size="sm" variant="outline" @click="handleLearnDistill">重试蒸馏</Button>
            <Button type="button" size="sm" variant="ghost" @click="distillError = ''; distillNotice = ''">关闭</Button>
          </div>
        </div>

        <div
          v-if="!channelOwner && !conv.archived && view.firstRunShapingState === 'eligible'"
          class="mx-4 mt-2 rounded-md border border-primary/35 bg-primary/5 px-3 py-2 text-xs text-foreground"
          role="status"
        >
          尚未填写角色指令——直接发第一个真实任务，我先只读完成一小块工作，再为你整理可一键保存的角色指令提案。
        </div>
        <div class="bot-conversation-shell">
          <div ref="messageArea" v-scroll-edges class="bot-conversation scroll-fade-y" :aria-label="channelOwner ? '频道消息' : '助手消息'" @scroll.passive="rememberScroll">
            <div v-if="!view.rounds.length && !(view.setupProposals?.length)" class="bot-start">
              <BotChannelAvatar v-if="channelOwner" :members="members" :size="65" />
              <BotAvatar v-else :avatar="profileOwner?.settings.avatar" :identity="profileOwner?.id" :size="65" />
              <h2>{{ channelOwner ? '开始频道对话' : '与 ' + (profileOwner?.settings.name ?? '助手') + ' 对话' }}</h2>
              <p class="muted">{{ channelOwner?.settings.title || profileOwner?.settings.title || '请输入要处理的任务。' }}</p>
              <Button v-if="profileOwner && !conv.archived && !editor?.text" type="button" variant="outline" size="sm"
                @click="state.changeDraft('目标：梳理待处理事项\n预期交付：列出结论、依据和待确认问题')">采用首条任务示例</Button>
            </div>
            <div v-else :key="conv.id" ref="messageList" class="bot-messages">
              <Button v-if="view.rounds.length > roundLimit" size="sm" variant="outline" @click="loadEarlier">查看更早任务（还有 {{ view.rounds.length - roundLimit }} 轮）</Button>
              <template v-for="job in view.rounds.slice(-roundLimit)" :key="job.id">
                <BotRoundCard :job="job" :archived="conv.archived || isInvalidatedSession"
                  :avatar="assistantsById.get(job.bot.assistantId)?.settings.avatar"
                  :stop-pending="state.stopRequests[conv.id] === job.id"
                  :focus-question="routeRound === job.id ? routeQuestion : undefined"
                  :needs-review="interruptedAttention.has(job.id)" @reviewed="dismissAttention(job.id)"
                  :source-message="sourceMessage?.roundId === job.id ? sourceMessage : undefined"
                  :memory-candidate="!channelOwner ? effectiveConfiguration?.options.memories.find(row => row.roundId === job.id && row.state === 'candidate')?.text : undefined"
                  :prepare-question-continuation="isInvalidatedSession ? undefined : prepareQuestionContinuation"
                  @review-memory="reviewMemory" @quote="addReference" @source="openReference" @continue="prepareFollowup"
                  @updated="state.updateRound" />
                <BotStructuredInputCard
                  v-for="card in (view.structuredInputs ?? []).filter(c => c.jobId === job.id)"
                  :key="card.id"
                  :card="card"
                  :read-only="dshReadOnlyView || conv.archived"
                  @changed="handleConversationCardChanged"
                />
                <BotSetupProposalCard
                  v-for="prop in (view.setupProposals ?? []).filter(p => p.jobId === job.id)"
                  :key="prop.id"
                  :proposal="prop"
                  :read-only="dshReadOnlyView"
                  @changed="handleConversationCardChanged"
                  @open-entity="openAppliedSetupEntity"
                  @fill-draft="text => state.changeDraft(text)"
                />
              </template>
              <BotStructuredInputCard
                v-for="card in (view.structuredInputs ?? []).filter(c => !view!.rounds.some(r => r.id === c.jobId))"
                :key="card.id"
                :card="card"
                :read-only="dshReadOnlyView || conv.archived"
                @changed="handleConversationCardChanged"
              />
              <BotSetupProposalCard
                v-for="prop in (view.setupProposals ?? []).filter(p => !view!.rounds.some(r => r.id === p.jobId))"
                :key="prop.id"
                :proposal="prop"
                :read-only="dshReadOnlyView"
                @changed="handleConversationCardChanged"
                @open-entity="openAppliedSetupEntity"
                @fill-draft="text => state.changeDraft(text)"
              />
              <p v-for="rc in (view.setupReceipts ?? [])" :key="rc.id" class="my-1 rounded bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
                {{ rc.text }}
              </p>
            </div>
          </div>
          <Transition name="workbench-feedback">
            <Button v-if="scrolledAway && view.rounds.length" type="button" size="sm" variant="outline" class="bot-latest-pill" @click="scrollToLatest">
              {{ unseenUpdates > 0 ? '有新动态 · 回到最新 ↓' : '回到最新 ↓' }}
            </Button>
          </Transition>
        </div>
        <div v-if="conv.archived" class="bot-composer">
          <p v-if="conv.draft.text" class="whitespace-pre-wrap break-words"><strong>原对话草稿</strong><br>{{ conv.draft.text }}</p>
          <div class="flex flex-wrap items-center justify-between gap-2"><span class="muted">正在查看历史对话</span>
            <DropdownMenu v-if="channelOwner && histories.length">
              <DropdownMenuTrigger as-child><Button type="button" size="sm" variant="outline">历史对话</Button></DropdownMenuTrigger>
              <DropdownMenuContent><DropdownMenuItem v-for="item in histories" :key="item.id" @select="readConversation(item.id)">{{ item.title }}</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
            <Button v-if="channelOwner && channelOwner.currentId !== conv.id" variant="outline" @click="state.choose(channelOwner.currentId)">返回当前对话</Button>
            <Button v-else-if="profileOwner && !profileOwner.archived" variant="outline"
              :disabled="operation || state.sessionBlocked(conv.id)" @click="toggleSessionArchive(conv)">恢复会话</Button>
          </div>
        </div>
        <div v-else class="bot-composer">
          <div v-if="editor?.reviewDraft" class="bot-notice" role="status">
            工作台已保存其他版本。这里保留了本机草稿，请核对后保存。
            <Button size="sm" variant="outline" type="button" @click="state.saveDraft(conv.id, true)">保存本机草稿</Button>
          </div>
          <div v-else-if="errors[conv.id]" class="bot-notice" role="status">{{ errors[conv.id] }}
            <Button v-if="errors[conv.id]?.startsWith('草稿待保存')" size="sm" variant="ghost" @click="state.saveDraft(conv.id)">重试保存</Button>
          </div>
          <p v-if="routeReceipt && !routeRound && routeReceipt !== pendingRequestId" id="bot-origin-receipt" class="bot-notice" role="status" tabindex="-1">此入口未找到原请求的受理记录。</p>
          <p v-if="hasReceipt" :id="!routeReceipt || routeReceipt === pendingRequestId ? 'bot-origin-receipt' : undefined"
            class="bot-notice" role="status" tabindex="-1">本入口待核对 · 受理结果待核对。<Button size="sm" variant="outline" :disabled="inFlight.has(selected)" @click="state.verifyReceipt()">核对回执</Button></p>
          <p v-if="state.stopRequests[conv.id]" id="bot-origin-stop" class="bot-notice" role="status" tabindex="-1">停止结果待核对。
            <Button size="sm" variant="outline" :disabled="inFlight.has(selected)" @click="state.verifyStop()">核对停止状态</Button>
          </p>
          <p v-if="active?.status === 'waitingInput'" class="muted mb-1 text-xs">本轮正在等待答复。可在原问题卡提交，底部可准备下一轮。</p>
          <p v-else-if="availability?.available === false || readinessError" class="bot-notice" role="status">
            {{ availability?.message || readinessError || runtimeLabel + ' 尚未就绪' }}
            <Button size="sm" variant="ghost" @click="refreshRuntime++">重新检测</Button>
          </p>
          <p v-if="channelOwner && !recipient" class="bot-notice" role="status">请重新选择点名助手。原草稿已保留。</p>
          <div v-if="editor?.reference" class="bot-reference">
            <Button variant="link" size="sm" type="button" @click="openReference(editor.reference)">引用 · {{ referenceTitle }}</Button>
            <Button variant="ghost" size="sm" type="button" @click="state.changeTaskDetails({ reference: null })">移除引用</Button>
          </div>
          <div v-if="deliveryOpen" class="bot-fields">
            <Label for="bot-expected-delivery">预期交付，每行一项</Label>
            <Textarea id="bot-expected-delivery" :model-value="editor?.expectedDelivery?.join('\n') ?? ''" rows="2"
              maxlength="4000" @update:model-value="state.changeTaskDetails({ expectedDelivery: String($event).split('\n') })" />
          </div>
          <BotQueuedNotesBar
            v-if="!channelOwner"
            target-kind="conversation"
            :target-id="conv.id"
            :active="Boolean(active)"
            :read-only="dshReadOnlyView"
            @changed="state.open(conv.id)"
          />
          <InputGroup class="bot-input">
            <InputGroupTextarea id="bot-draft" :model-value="editor?.text ?? ''" aria-label="本轮任务" rows="2" maxlength="32000"
              :disabled="isInvalidatedSession"
              :placeholder="isInvalidatedSession ? '当前会话已触发类别 B 封闭，请点击上方「新建干净会话」继续…' : '向助手发送任务…'" @update:model-value="state.changeDraft(String($event))" @keydown="composerKey" />
            <InputGroupAddon align="block-end" class="bot-composer-tools">
              <div class="bot-composer-options">
                <Button size="sm" type="button" variant="ghost" aria-label="运行设置" title="运行设置" @click="showScope"><Settings2 /></Button>
                <Button size="sm" type="button" variant="ghost" :aria-expanded="deliveryOpen" @click="deliveryOpen = !deliveryOpen">交付要求</Button>
                <Button v-if="channelOwner?.settings.expectedDelivery" size="sm" type="button" variant="ghost" @click="bringDelivery">带入交付要求</Button>
                <Button
                  v-if="!dshReadOnlyView && view.rounds.length > 0 && !isInvalidatedSession"
                  size="sm"
                  type="button"
                  variant="ghost"
                  :disabled="distillBusy || Boolean(active)"
                  title="以零工具只读模式提炼长期偏好或项目事实候选（支持输入 /learn）"
                  @click="handleLearnDistill"
                >
                  <Sparkles :size="13" aria-hidden="true" />
                  <span>{{ distillBusy ? '正在提炼…' : '提炼记忆/事实' }}</span>
                </Button>
                <Button v-if="distillBusy && distillRun" size="sm" type="button" variant="destructive" @click="handleStopDistill">停止蒸馏</Button>
                <span class="muted min-w-0 truncate text-xs">{{ conv.checkout ? conv.checkout.name + ' · ' + (conv.grant ? '本轮编辑待发送' : effectiveConfiguration?.scope.reason ? '访问关闭' : '只读') : '独立范围' }}</span>
              </div>
              <div class="bot-composer-actions">
                <DropdownMenu v-if="channelOwner" v-model:open="mentionOpen">
                  <DropdownMenuTrigger as-child><Button size="sm" type="button" variant="ghost" aria-label="选择接手助手"><AtSign />{{ recipient?.settings.name ?? '选择助手' }}</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem @select="selectAssistant(null)">使用频道默认助手</DropdownMenuItem>
                    <DropdownMenuItem v-for="member in members.filter(item => !item.archived)" :key="member.id" @select="selectAssistant(member.id)">
                      <BotAvatar :avatar="member.settings.avatar" :identity="member.id" :size="19" />{{ assistantLabel(member, members) }}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button v-if="active" size="icon" type="button" variant="outline" aria-label="停止运行"
                  :disabled="active.status === 'stopping' || inFlight.has(selected)" @click="state.stop()"><Square /></Button>
                <Button v-else size="icon" type="button" aria-label="发送任务"
                  :disabled="isInvalidatedSession || !editor?.text.trim() || editor.reviewDraft || !recipient || !availability?.available || !canChange" @click="send"><ArrowUp /></Button>
              </div>
            </InputGroupAddon>
          </InputGroup>
          <p class="bot-composer-runtime muted">{{ availability ? runtimeLabel + ' · ACP · ' + runtimeModelLabel : '正在核对 ' + runtimeLabel }}</p>
        </div>
      </template>
    </section>

    <component :is="wideSettings ? 'aside' : Sheet" v-if="catalog && settingsOwner && (!wideSettings || settingsOpen)"
      :open="settingsOpen" :class="wideSettings && settingsOpen ? 'bot-settings' : undefined"
      @update:open="settingsOpen = $event">
      <component :is="wideSettings ? 'div' : SheetContent" v-if="!wideSettings || settingsOpen" v-scroll-edges class="bot-settings-body scroll-fade-y">
        <component :is="wideSettings ? 'h2' : SheetTitle" class="bot-settings-title">{{ settingTitle }}</component>
        <SheetDescription v-if="!wideSettings" class="sr-only">维护选中的助手或频道</SheetDescription>
        <LoadingSkeleton v-if="!conv && !errors[selected]" :key="selected" variant="form" label="正在读取会话设置" />
        <AssistantConfiguration v-else-if="profileOwner && assistantDrafts[profileOwner.id]" :bot="profileOwner"
          v-model:section="assistantSection" v-model:draft="instructionDrafts[profileOwner.id]" :busy="operation"
          :notice="settingsNotice" :configuration="effectiveConfiguration" :configuration-error="configurationError"
          :projects="catalog.projects" :current-project="conv?.checkout?.projectId" :read-only="dshReadOnlyView"
          v-model:preferences="preferenceDrafts[profileOwner.id]!" @save-instruction="saveInstruction"
          @changed="refreshConfiguration(); state.refreshCatalog()" @source="openSource">
          <form class="bot-settings-form" @submit.prevent="saveSettings">
            <AssistantFields v-model="assistantDrafts[profileOwner.id]!" basics-only :occupied="occupiedAvatars"
              :avatar="profileOwner.settings.avatar ?? chooseBotAvatar([], profileOwner.id)" :save-avatar="saveAssistantAvatar"
              :avatar-error="avatarError" :pending="operation" />
            <p v-if="settingsNotice" role="status" class="muted">{{ settingsNotice }}</p>
            <div class="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" :disabled="operation" @click="assistantDrafts[profileOwner.id] = { ...profileOwner.settings, runtime: { ...profileOwner.settings.runtime } }">取消修改</Button>
              <Button type="submit" :disabled="operation">保存基础设置</Button>
            </div>
          </form>
        </AssistantConfiguration>
        <form v-else-if="channelOwner && channelDrafts[channelOwner.id]" class="bot-settings-form" @submit.prevent="saveSettings">
          <ChannelFields v-model="channelDrafts[channelOwner.id]!" :assistants="catalog.catalog.assistants" />
          <p v-if="settingsNotice" role="status" class="muted">{{ settingsNotice }}</p>
          <Button type="submit" :disabled="operation">保存设置</Button>
        </form>
        <div v-if="channelOwner" class="bot-settings-history space-y-4">
          <Button variant="outline" :disabled="!canChange" @click="showForm('new-dialogue')">开始新对话</Button>
          <div v-if="histories.length" class="space-y-1">
            <h3>历史对话</h3>
            <Button v-for="item in histories" :key="item.id" variant="ghost" class="justify-start" @click="readConversation(item.id)">{{ item.title }}</Button>
          </div>
          <div class="border-t border-border pt-3">
            <BotConfigHistoryPanel target-kind="channels" :target-id="channelOwner.id" :read-only="dshReadOnlyView"
              @restored="state.refreshCatalog()" />
          </div>
        </div>
      </component>
    </component>
  </div>

  <Sheet v-if="catalog" v-model:open="navOpen">
    <SheetContent side="left" class="bot-nav-sheet"><SheetTitle class="sr-only">助手与频道</SheetTitle>
      <SheetDescription class="sr-only">选择助手、频道或会话</SheetDescription>
      <BotSidebar :source="catalog" :owner="selectedSummary?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation" :session-blocked="state.sessionBlocked"
        :overview-active="isOverview && !setupGuideOpen" :overview-total="overviewTotalAttention" :read-only="dshReadOnlyView"
        @open-overview="setupGuideOpen = false; goOverview()"
        @open-setup-guide="openSetupGuide"
        @pick="id => { setupGuideOpen = false; state.choose(id); navOpen = false }" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder"
        @copy="copyAssistant" @archive="archiveObject" @delete-assistant="requestDeleteAssistant" @delete-channel="requestDeleteChannel"
        @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
        @rename-session="renameSession" @archive-session="toggleSessionArchive" @delete-session="requestDeleteSession"
        @session="state.changeCatalog({ action: 'newConversation', ownerId: $event })" />
    </SheetContent>
  </Sheet>

  <Dialog :open="!!deleteTarget" @update:open="!$event && closeDeleteDialog()">
    <DialogContent v-if="deleteTarget" class="bot-dialog bot-dialog-compact" :show-close-button="false" @interact-outside.prevent
      @escape-key-down="event => { if (operation) event.preventDefault() }" @close-auto-focus="returnDeleteFocus">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span class="bot-dialog-icon" data-danger="true" aria-hidden="true"><Trash2 :size="16" /></span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">删除{{ deleteKindLabel }}？</DialogTitle>
            <DialogDescription class="bot-dialog-description break-words">
              <template v-if="deleteTarget.kind === 'session'">「{{ deleteTarget.name }}」的消息、草稿和工作台执行记录将永久删除。</template>
              <template v-else-if="deleteTarget.kind === 'channel'">「{{ deleteTarget.name }}」及其全部对话、草稿和工作台执行记录将永久删除。成员助手及其单聊保留。</template>
              <template v-else>「{{ deleteTarget.name }}」的设置、记忆、单聊、草稿和单聊执行记录将从工作台删除，无法恢复。频道历史仍可回看。</template>
              工程文件和本机宿主会话文件保留。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div v-if="deleteError || deleteNeedsReconnect" class="bot-dialog-body">
        <p class="bot-notice" role="alert">{{ deleteError || deleteReconnectMessage }}</p>
      </div>
      <DialogFooter class="bot-dialog-footer">
        <Button type="button" variant="outline" autofocus :disabled="operation" @click="closeDeleteDialog">取消</Button>
        <Button type="button" variant="destructive" :disabled="operation || deleteNeedsReconnect" @click="confirmDelete">
          {{ operation ? '正在删除…' : '删除' + deleteKindLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog :open="!!form" @update:open="!$event && closeForm()">
    <DialogContent v-if="form" :class="['bot-dialog', compactForm && 'bot-dialog-compact', form === 'channel' && 'bot-channel-dialog']" @open-auto-focus="focusGrantCancel" @close-auto-focus="returnRenameFocus">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span v-if="formIcons[form]" class="bot-dialog-icon" :data-danger="form === 'delete-folder' || undefined" aria-hidden="true">
            <component :is="formIcons[form]" :size="16" />
          </span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">{{ form === 'assistant' && creationSource ? '复用配置新建助手' : titles[form] }}</DialogTitle>
            <DialogDescription v-if="form === 'rename'" class="bot-dialog-description">修改「{{ renameTarget?.title }}」的标题。</DialogDescription>
            <DialogDescription v-else-if="formDescriptions[form]" class="bot-dialog-description">{{ formDescriptions[form] }}</DialogDescription>
            <DialogDescription v-else class="sr-only">保存本次配置</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <form class="bot-dialog-form" @submit.prevent="commitForm">
        <div class="bot-dialog-body">
        <p v-if="(form === 'assistant' || form === 'channel') && creationReceipt" role="status">
          {{ creationBusy ? '正在保存…' : '新建结果待核对。可以核对同一次请求或稍后处理。' }}
        </p>
        <template v-else-if="form === 'assistant'">
          <div v-if="creationSource" class="bot-scope-facts">
            <p>{{ catalog?.catalog.assistants.find(bot => bot.id === creationSource)?.settings.name }} · {{ copyError || (copyPreview ? '核对复用配置' : '正在读取配置…') }}</p>
            <p v-if="copyPreview">{{ copyPreview.options.permission === 'readOnly' ? '仅只读' : '可申请本轮编辑' }} · {{ copyPreview.skills.filter(skill => skill.enabled).map(skill => skill.name).join('、') || '暂未发现技能' }}</p>
            <template v-if="copyPreview && Object.keys(copyPreview.options.folders).length">
              <p>复制的目录限制需重新核对后生效。</p>
              <p v-for="(rule, project) in copyPreview.options.folders" :key="project" class="break-all">
                {{ catalog?.projects.find(row => row.id === project)?.name ?? project }} ·
                {{ rule.mode === 'blocked' ? '禁止访问' : Object.keys(rule.directories).join('、') || '工程默认范围' }}
              </p>
            </template>
          </div>
          <AssistantFields v-model="assistantForm" :occupied="occupiedAvatars"
            :pending="creationBusy || !!creationReceipt" />
        </template>
        <ChannelFields v-else-if="form === 'channel'" v-model="channelForm" :assistants="catalog?.catalog.assistants ?? []" :loading="!catalog" creating
          @new-assistant="creation.open('assistant', true)" />
        <template v-else-if="form === 'archive' && archiveTarget">
          <p v-if="archiveTarget.archived">恢复「{{ archiveTarget.name }}」。历史与草稿保留，新任务按当前成员和权限发送。</p>
          <template v-else>
            <p>归档「{{ archiveTarget.name }}」后，历史与草稿可从归档列表回看。待发送的编辑授权会失效。</p>
            <p v-if="!archiveImpact && !formError" role="status">正在核对影响范围…</p>
            <template v-if="archiveImpact">
              <p v-if="archiveImpact.channels.length">涉及频道 · {{ archiveImpact.channels.map(([, name]) => name).join('、') }}</p>
              <p v-if="archiveImpact.defaultFor.length" class="bot-notice">请先替换以下频道的默认助手。</p>
              <Button v-for="[id, name] in archiveImpact.defaultFor" :key="id" variant="outline" size="sm" type="button"
                @click="form = undefined; readConversation(catalog?.catalog.channels.find(row => row.id === id)?.currentId || ''); settingsOpen = true">{{ name }} · 打开频道</Button>
              <p v-if="archiveImpact.conversations.length" class="bot-notice">有任务尚未结束或受理结果待核对。请打开原对话，处理后再归档。</p>
              <Button v-for="id in archiveImpact.conversations" :key="id" variant="outline" size="sm" type="button"
                @click="form = undefined; openSource(id)">查看原对话 · {{ catalog?.conversations.find(row => row.id === id)?.title || '任务会话' }}</Button>
            </template>
            <Button v-if="formError || archiveImpact?.conversations.length || archiveImpact?.defaultFor.length"
              type="button" variant="ghost" size="sm" @click="refreshArchiveImpact">重新核对</Button>
          </template>
        </template>
        <Field v-else-if="form === 'folder'" class="gap-2">
          <FieldLabel for="bot-folder-name">文件夹名称</FieldLabel>
          <Input id="bot-folder-name" v-model="folderName" maxlength="120" placeholder="输入文件夹名称" required />
        </Field>
        <p v-else-if="form === 'delete-folder'" class="text-sm text-muted-foreground leading-relaxed">删除「{{ folder?.name }}」后，助手和频道会回到未分组。</p>
        <Field v-else-if="form === 'move'" class="gap-2">
          <FieldLabel>目标文件夹</FieldLabel>
          <Select :model-value="moveFolder || 'unfiled'" @update:model-value="moveFolder = $event === 'unfiled' ? '' : String($event)">
            <SelectTrigger :aria-label="'移动 ' + moveTarget?.name" class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="unfiled">未分组</SelectItem>
              <SelectItem v-for="entry in catalog?.catalog.folders" :key="entry.id" :value="entry.id">{{ entry.name }}</SelectItem></SelectContent>
          </Select>
        </Field>
        <Field v-else-if="form === 'rename'" class="gap-2">
          <FieldLabel for="bot-session-title">会话标题</FieldLabel>
          <Input id="bot-session-title" v-model="sessionTitle" maxlength="120" placeholder="输入新的会话标题" required />
        </Field>
        <p v-else-if="form === 'new-dialogue'" class="text-sm text-muted-foreground leading-relaxed">当前消息、追踪和草稿会移入只读历史。新对话从独立范围开始。</p>
        <dl v-else-if="form === 'grant' && editBasis" class="bot-scope-facts">
          <dt>接手助手</dt><dd>{{ editBasis.name }}</dd>
          <dt>宿主与模型</dt><dd>{{ editBasis.runtimeLabel }}</dd>
          <dt>会话</dt><dd>{{ channelOwner?.settings.name ? channelOwner.settings.name + ' · ' : '' }}{{ conv?.title }}</dd>
          <dt>工程路径</dt><dd>{{ editBasis.checkout.path }}</dd>
          <dt>分支及版本</dt><dd>{{ editBasis.checkout.branch ?? '分离 HEAD' }} · {{ editBasis.checkout.head }}</dd>
          <dt>允许编辑的目录</dt><dd>{{ Object.keys(editBasis.basis.folderScope.directories).join('、') || '工程默认范围' }}</dd>
        </dl>
        <p v-if="formError || ((form === 'assistant' || form === 'channel') && creationError)" class="bot-notice" role="alert">{{ formError || creationError }}</p>
        </div>
        <DialogFooter class="bot-dialog-footer">
          <Button v-if="(form === 'assistant' || form === 'channel') && !creationReceipt" type="button" variant="ghost" :disabled="creationBusy"
            @click="creation.close(true)">放弃草稿</Button>
          <Button :id="form === 'grant' ? 'bot-grant-cancel' : undefined" type="button" variant="outline" :disabled="creationBusy" @click="closeForm">
            {{ form === 'grant' ? '继续只读' : form === 'assistant' && nestedCreation ? '返回频道草稿' : (form === 'assistant' || form === 'channel') && creationReceipt ? '稍后处理' : '取消' }}
          </Button>
          <Button v-if="(form === 'assistant' || form === 'channel') && creationReceipt" type="button" :disabled="creationBusy"
            @click="async () => created(await creation.check())">核对保存结果</Button>
          <Button v-else type="submit" :disabled="operation || creationBusy || (form === 'assistant' && !!creationSource && !copyPreview)
            || (form === 'archive' && !archiveTarget?.archived && (!archiveImpact || !!archiveImpact.defaultFor.length || !!archiveImpact.conversations.length))">
            {{ form === 'grant' ? '允许本轮编辑' : form === 'delete-folder' ? '删除文件夹' : form === 'new-dialogue' ? '开始新对话'
              : form === 'archive' ? (archiveTarget?.archived ? '恢复' : '归档') : '保存' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <Sheet v-model:open="scopeOpen">
    <SheetContent class="bot-scope-sheet">
      <SheetTitle>运行设置</SheetTitle>
      <SheetDescription>核对本会话的工程、检出、模型和本轮权限。</SheetDescription>
      <div v-if="conv" class="grid gap-4 px-4 pb-5">
        <Select :model-value="scopeProject || 'private'" :disabled="!!view?.rounds.length || !canChange"
          @update:model-value="scopeProject = $event === 'private' ? '' : String($event)">
          <SelectTrigger aria-label="关联工程" class="w-full"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="private">独立范围</SelectItem>
            <SelectItem v-for="project in catalog?.projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="checkBusy" role="status" class="muted">正在核对工程…</p>
        <p v-if="scopeError || errors[selected]" class="bot-notice" role="alert">{{ scopeError || errors[selected] }}</p>
        <dl v-if="stagedScope" class="bot-scope-facts"><dt>工程路径</dt><dd>{{ stagedScope.path }}</dd>
          <dt>分支及版本</dt><dd>{{ stagedScope.branch ?? '分离 HEAD' }} · {{ stagedScope.head }}</dd>
        </dl>
        <BotRuntimeFields v-if="scopeRuntime && !view?.rounds.length" v-model="scopeRuntime" host-label="本会话宿主" model-label="本会话模型" :disabled="!canChange" />
        <p v-else class="muted">{{ runtimeLabel }} · ACP · {{ runtimeModelLabel }}</p>
        <dl v-if="recipient && effectiveConfiguration" class="bot-scope-facts">
          <dt>接手助手</dt><dd>{{ recipient.settings.name }}</dd>
          <dt>指令来源</dt><dd>{{ botProfiles[recipient.settings.profile].label }} Profile{{ recipient.settings.instruction ? ' · 角色指令' : '' }}{{ channelOwner?.settings.instruction ? ' · 频道指令' : '' }}</dd>
          <dt>记忆</dt><dd>{{ channelOwner ? '频道不使用私有记忆' : effectiveConfiguration.options.memoryEnabled
            ? '已启用 · ' + effectiveConfiguration.options.memories.filter(row => row.state === 'saved').length + ' 条' : '已暂停' }}</dd>
          <dt>可用技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && skill.available).map(skill => skill.name).join('、') || '暂无' }}</dd>
          <template v-if="effectiveConfiguration.skills.some(skill => skill.enabled && !skill.available)">
            <dt>待核对技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && !skill.available).map(skill => skill.name + ' · ' + skill.reason).join('、') }}</dd>
          </template>
          <template v-if="conv.checkout">
            <dt>目录范围</dt><dd>{{ effectiveConfiguration.scope.reason || Object.keys(effectiveConfiguration.scope.directories).join('、') || '工程默认范围' }}</dd>
          </template>
        </dl>
        <p v-else-if="configurationError" class="bot-notice" role="status">{{ configurationError }}</p>
        <p class="muted">{{ conv.grant ? '本轮编辑待发送' : conv.checkout ? effectiveConfiguration?.scope.reason || '只读' : '独立范围' }}</p>
        <Button :disabled="!canChange || checkBusy || (!!scopeProject && !stagedScope) || operation" @click="saveScope">采用设置</Button>
        <Button v-if="conv.grant" type="button" variant="outline" :disabled="!canChange" @click="state.changeConversation({ action: 'revokeEdit' })">撤回本轮编辑</Button>
        <Button v-else-if="conv.checkout && canRequestEdit" type="button" variant="outline" :disabled="!canChange || !availability?.available" @click="prepareGrant">
          <LockKeyhole />申请本轮编辑
        </Button>
        <p v-else-if="conv.checkout && effectiveConfiguration?.options.permission === 'readOnly'" class="muted">接手助手的工程权限上限为仅只读。</p>
      </div>
    </SheetContent>
  </Sheet>
</template>
