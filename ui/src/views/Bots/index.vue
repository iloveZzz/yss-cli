<script setup lang="ts">
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { computed, nextTick, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useIntervalFn, useMediaQuery, useResizeObserver } from '@vueuse/core'
import { ArrowLeft, ArrowUp, AtSign, Bell, ChevronDown, ClipboardCheck, Folder, FolderInput, LayoutGrid, LockKeyhole, MessageSquarePlus, PanelLeft, PencilLine, Plus, RotateCcw, Settings2, Square, Trash2 } from '@lucide/vue'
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
import { errorMessage } from '@/services/workbench'
import { agentHostLabels, type PiModel } from '@/services/workbench-platform'
import {
  assistantLabel, botProfiles, defaultBotHost, dismissBotAttention, getBotArchiveImpact, getBotAttention,
  getBotCheckout, getBotConfiguration, getBotOverview, getBotRuntime, readPendingAcceptanceDecisions,
  removePendingAcceptanceDecision, type Assistant, type AssistantSettings, type BotArchiveImpact,
  type BotAttentionItem, type BotCheckout, type BotConfiguration, type BotDirectoryScope, type BotFolder,
  type BotOverviewItem, type BotOverviewSection, type BotOverviewSnapshot, type BotOverviewTarget,
  type BotReference, type BotRound, type BotRuntime, type BotRuntimeStatus, type ChannelSettings
} from '@/services/workbench-bots'
import { useBots } from './hooks/useBots'
import { useBotCreation } from './hooks/useBotCreation'
import AssistantFields from './components/AssistantFields.vue'
import AssistantConfiguration from './components/AssistantConfiguration.vue'
import type { PreferenceDraft, PreferenceSection } from './components/AssistantPreferences.vue'
import ChannelFields from './components/ChannelFields.vue'
import BotSidebar from './components/BotSidebar.vue'
import BotOverviewPanel, { type OverviewFilters } from './components/BotOverviewPanel.vue'
import BotRuntimeFields from './components/BotRuntimeFields.vue'
import BotAvatar from './components/BotAvatar.vue'
import BotChannelAvatar from './components/BotChannelAvatar.vue'
import BotRoundCard from './components/BotRoundCard.vue'
import '@/views/PiWorkspace/workspace.css'
import './workspace.css'

const route = useRoute()
const router = useRouter()
const state = useBots()
const { catalog, selected, view, editor, active, profileOwner, channelOwner, recipient, runtime, hasReceipt, inFlight, operation, errors, catalogError, lastSeen } = state
const isOverview = computed(() => !selected.value)
const overviewRef = useTemplateRef<InstanceType<typeof BotOverviewPanel>>('overviewRef')
const overviewSnapshot = shallowRef<BotOverviewSnapshot>()
const overviewLoading = shallowRef(false)
const overviewError = shallowRef('')
const overviewStale = computed(() => Boolean(overviewError.value && overviewSnapshot.value))
const overviewFilters = reactive<OverviewFilters>({ bot: 'all', project: 'all', kind: 'all' })
const overviewReturn = reactive<{ section?: BotOverviewSection; rowId?: string; scroll?: number }>({})
let overviewRead = 0
const conv = computed(() => view.value?.conversation)
const canChange = computed(() => !!conv.value && !conv.value.archived && !active.value && !hasReceipt.value && !inFlight.has(selected.value))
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
const assistantSection = shallowRef<'' | 'basic' | 'instruction' | PreferenceSection>('')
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
const deleteTarget = shallowRef<Assistant>()
const deleteError = shallowRef('')
const deletedName = shallowRef('')
let deleteTrigger: HTMLElement | undefined
const attentionItems = shallowRef<BotAttentionItem[]>([])
const attentionOpen = shallowRef(false)
const attentionError = shallowRef('')
let attentionRead = 0
const folderName = shallowRef('')
const folder = shallowRef<BotFolder>()
const moveTarget = shallowRef<{ id: string; name: string }>()
const moveFolder = shallowRef('')
const sessionTitle = shallowRef('')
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
const titles: Record<FormKind, string> = {
  assistant: '新建助手', channel: '新建频道', folder: '文件夹', 'delete-folder': '删除文件夹',
  move: '移动到文件夹', rename: '重命名会话', 'new-dialogue': '开始新对话', grant: '允许本轮编辑', archive: '归档与恢复'
}
const formDescriptions: Partial<Record<FormKind, string>> = {
  rename: '修改当前会话在侧边栏和顶部显示的标题。',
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
const members = computed(() => catalog.value?.catalog.assistants.filter(item => channelOwner.value?.settings.memberIds.includes(item.id)) ?? [])
const headerTitle = computed(() => isOverview.value ? 'Bot 总览' : ((channelOwner.value ?? profileOwner.value)?.settings.name ?? 'Bot 工作区'))
const headerSubtitle = computed(() => {
  if (isOverview.value) {
    if (overviewTotalAttention.value === null) return '待办数未知'
    return `全部待办 ${overviewTotalAttention.value} 项` + (overviewStale.value ? ' · 待更新' : '')
  }
  const conversation = conv.value
  if (!conversation) return ''
  return [
    channelOwner.value ? `${members.value.length} 位成员` : '',
    conversation.archived ? '历史' : '',
    conversation.title
  ].filter(Boolean).join(' · ')
})
const histories = computed(() => catalog.value?.conversations.filter(item => item.ownerId === conv.value?.ownerId && item.archived) ?? [])
const runtimeHost = computed(() => runtime.value?.host ?? defaultBotHost)
const runtimeLabel = computed(() => agentHostLabels[runtimeHost.value])
const effectiveModel = computed(() => runtime.value?.model)
const runtimeModelLabel = computed(() => effectiveModel.value?.id ?? availability.value?.model?.id ?? '默认模型')
const settingTitle = computed(() => (channelOwner.value ? '频道设置' : '助手设置') + ' · ' + (channelOwner.value ?? profileOwner.value)?.settings.name)

watch(selected, () => { roundLimit.value = 16; settingsNotice.value = ''; navOpen.value = false; assistantSection.value = ''; deliveryOpen.value = false; sourceMessage.value = undefined })
watch([wideNav, wideSettings], ([nav, settings]) => {
  if (nav) navOpen.value = false
  if (!settings && !conv.value) settingsOpen.value = false
})
watch([profileOwner, channelOwner], ([bot, channel]) => {
  if (bot && !assistantDrafts[bot.id]) {
    assistantDrafts[bot.id] = { ...bot.settings, runtime: { ...bot.settings.runtime } }
    preferenceDrafts[bot.id] = {}
  }
  if (channel && !channelDrafts[channel.id]) {
    channelDrafts[channel.id] = { ...channel.settings, memberIds: [...channel.settings.memberIds], memberDuties: { ...channel.settings.memberDuties } }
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
watch([selected, () => view.value?.rounds.at(-1)?.id], () => {
  followLatest = true
  scrolledAway.value = false
  unseenUpdates.value = 0
  void nextTick(scrollToLatest)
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
    assistantForm.value = { ...bot.settings, name: bot.settings.name + ' 副本', runtime: { ...bot.settings.runtime } }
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
  if (archived) return
  try {
    const impact = await getBotArchiveImpact(id)
    if (form.value === 'archive' && archiveTarget.value?.id === id) {
      const pending = Object.entries(state.pendingReceipts()).filter(([conversation, receipt]) =>
        receipt.assistantId === id || catalog.value?.conversations.some(row => row.id === conversation && row.ownerId === id))
      archiveImpact.value = { ...impact, conversations: [...new Set([...impact.conversations, ...pending.map(([conversation]) => conversation)])] }
    }
  } catch (cause) {
    if (form.value === 'archive' && archiveTarget.value?.id === id) formError.value = errorMessage(cause)
  }
}
function requestDeleteAssistant(bot: Assistant, trigger: EventTarget | null) {
  if (!bot.archived || operation.value) return
  deleteTrigger = trigger instanceof HTMLElement ? trigger : undefined
  deleteError.value = ''
  deletedName.value = ''
  navOpen.value = false
  deleteTarget.value = bot
}
function closeDeleteAssistant() {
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
async function confirmDeleteAssistant() {
  const bot = deleteTarget.value
  if (!bot || operation.value) return
  deleteError.value = ''
  if (!await state.changeCatalog({ action: 'deleteArchivedAssistant', id: bot.id })) {
    deleteError.value = catalogError.value || '无法删除助手，请重试。'
    return
  }
  delete assistantDrafts[bot.id]
  delete instructionDrafts[bot.id]
  delete preferenceDrafts[bot.id]
  deletedName.value = bot.settings.name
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
async function commitForm() {
  let ok = false
  const choice = form.value
  switch (choice) {
    case 'assistant':
    case 'channel':
      if (catalog.value) {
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
    case 'rename': ok = await state.changeConversation({ action: 'saveConversation', title: sessionTitle.value, archived: false }); break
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
  else formError.value = errors[selected.value] || catalogError.value || '无法保存，请核对当前记录。'
}
async function saveSettings() {
  const bot = profileOwner.value
  const channel = channelOwner.value
  settingsNotice.value = ''
  const result = channel && channelDrafts[channel.id] ? await state.changeCatalog({ action: 'saveChannel', id: channel.id, settings: channelDrafts[channel.id] })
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
const attention = computed(() => {
  const rows = [...attentionItems.value]
  for (const [id, receipt] of Object.entries(state.pendingReceipts())) {
    if (rows.some(row => row.requestId === receipt.requestId)) continue
    const conversation = catalog.value?.conversations.find(row => row.id === id)
    const owner = catalog.value?.catalog.assistants.find(row => row.id === conversation?.ownerId)
      ?? catalog.value?.catalog.channels.find(row => row.id === conversation?.ownerId)
    rows.unshift({ conversationId: id, owner: owner?.settings.name ?? null, assistant: null,
      prompt: conversation?.title ?? '受理回执', jobId: null, requestId: receipt.requestId, state: 'receipt' })
  }
  for (const [id, job] of Object.entries(state.stopRequests)) {
    const existing = rows.findIndex(row => row.jobId === job)
    if (existing >= 0) {
      rows[existing] = { ...rows[existing]!, state: 'stop' }
      continue
    }
    const conversation = catalog.value?.conversations.find(row => row.id === id)
    rows.unshift({ conversationId: id, owner: conversation?.title ?? null, assistant: null,
      prompt: '停止回执', jobId: job, requestId: job, state: 'stop' })
  }
  return rows
})
const attentionLabel = { answer: '待你答复', stop: '停止结果待核对', receipt: '受理结果待核对', interrupted: '中断待处理' }
async function refreshAttention() {
  if (!catalog.value || document.visibilityState === 'hidden') return
  const sequence = ++attentionRead
  try {
    const rows = await getBotAttention()
    if (sequence === attentionRead) { attentionItems.value = rows; attentionError.value = '' }
  } catch (cause) {
    if (sequence === attentionRead) attentionError.value = errorMessage(cause)
  }
}
const overviewItems = computed<BotOverviewItem[]>(() => {
  const snap = overviewSnapshot.value
  if (!snap) return []
  const rows: BotOverviewItem[] = snap.items.map(item => ({ ...item }))

  // 合并本入口留存的未知受理请求（FR-33 / AC-58）
  for (const [convId, receipt] of Object.entries(state.pendingReceipts())) {
    if (rows.some(row => row.target.kind === 'conversation' && row.target.requestId === receipt.requestId)) continue
    const conversation = catalog.value?.conversations.find(row => row.id === convId)
    const ownerBot = catalog.value?.catalog.assistants.find(row => row.id === (receipt.assistantId || conversation?.ownerId))
    const ownerChannel = catalog.value?.catalog.channels.find(row => row.id === conversation?.ownerId)
    rows.unshift({
      id: `local:receipt:${convId}:${receipt.requestId}`,
      section: 'attention',
      kind: ownerChannel ? 'channel' : 'conversation',
      stateCode: 'receipt',
      stateLabel: '受理待核对',
      tone: 'attention',
      title: conversation?.title || '本轮任务受理回执',
      description: '仅在本入口留存的受理请求，点击回到原会话核对回执。',
      context: `原请求 ${receipt.requestId}`,
      botId: ownerBot?.id ?? null,
      botName: ownerBot?.settings.name ?? '接手助手',
      botProfile: ownerBot?.settings.profile ?? null,
      ownerId: conversation?.ownerId ?? null,
      ownerName: ownerChannel?.settings.name ?? null,
      projectId: null,
      projectName: null,
      host: '宿主待核对',
      updatedAt: snap.generatedAt,
      sortTime: snap.generatedAt,
      actionLabel: '核对原请求',
      target: { kind: 'conversation', conversationId: convId, roundId: null, jobId: null, requestId: receipt.requestId, state: 'receipt' },
      triage: null,
      localOnly: true,
    })
  }

  // 合并本入口留存的未知验收提交（FR-35 / AC-64）
  const pendingDecisions = readPendingAcceptanceDecisions()
  for (const pending of Object.values(pendingDecisions)) {
    const settled = rows.some(row =>
      row.section === 'recent'
      && row.target.kind === 'engineering'
      && row.target.deliveryId === pending.deliveryId
      && row.target.frozenId === pending.frozenId
      && (row.stateCode === 'passed' || row.stateCode === 'returned'),
    )
    if (settled) {
      removePendingAcceptanceDecision(pending.deliveryId, pending.requestId)
      continue
    }
    const existingIndex = rows.findIndex(row =>
      row.target.kind === 'engineering'
      && row.target.deliveryId === pending.deliveryId
      && row.target.frozenId === pending.frozenId,
    )
    const pendingOverlay: Partial<BotOverviewItem> = {
      section: 'attention',
      stateCode: 'accept_pending',
      stateLabel: '验收结果待核对',
      tone: 'attention',
      description: `已提交「${pending.passed ? '通过' : '退回'}」决定，等待核对原验收回执（${pending.requestId}）。`,
      actionLabel: '核对验收结果',
      localOnly: true,
    }
    if (existingIndex >= 0) {
      const currentRow = rows[existingIndex]!
      rows[existingIndex] = {
        ...currentRow,
        ...pendingOverlay,
        target: currentRow.target.kind === 'engineering'
          ? { ...currentRow.target, view: 'spec', requestId: pending.requestId }
          : currentRow.target,
      }
    } else {
      rows.unshift({
        id: `local:accept:${pending.deliveryId}:${pending.frozenId}`,
        section: 'attention',
        kind: 'engineering',
        stateCode: 'accept_pending',
        stateLabel: '验收结果待核对',
        tone: 'attention',
        title: `工程任务 ${pending.deliveryId.slice(0, 8)}`,
        description: pendingOverlay.description!,
        context: `冻结候选 ${pending.frozenId.slice(0, 12)}`,
        botId: null,
        botName: '工程交付',
        botProfile: 'backend',
        ownerId: null,
        ownerName: null,
        projectId: null,
        projectName: null,
        host: '工作台',
        updatedAt: pending.createdAt,
        sortTime: pending.createdAt,
        actionLabel: '核对验收结果',
        target: {
          kind: 'engineering',
          deliveryId: pending.deliveryId,
          specId: pending.specId,
          frozenId: pending.frozenId,
          mandateId: null,
          queueItemId: null,
          requestId: pending.requestId,
          view: 'spec',
        },
        triage: null,
        localOnly: true,
      })
    }
  }
  return rows
})

const overviewTotalAttention = computed<number | null>(() => {
  if (!overviewSnapshot.value) return null
  return overviewItems.value.filter(item => item.section === 'attention').length
})

async function refreshOverview() {
  if (document.visibilityState === 'hidden') return
  const sequence = ++overviewRead
  overviewLoading.value = true
  try {
    const data = await getBotOverview()
    if (sequence === overviewRead) {
      overviewSnapshot.value = data
      overviewError.value = ''
    }
  } catch (cause) {
    if (sequence === overviewRead) overviewError.value = errorMessage(cause)
  } finally {
    if (sequence === overviewRead) overviewLoading.value = false
  }
}

function resetOverviewFilters() {
  overviewFilters.bot = 'all'
  overviewFilters.project = 'all'
  overviewFilters.kind = 'all'
}

async function goOverview(section?: BotOverviewSection) {
  navOpen.value = false
  settingsOpen.value = false
  if (!isOverview.value) {
    await state.openOverview(section)
  }
  void refreshOverview()
  await nextTick()
  overviewRef.value?.focusPosition(
    section ?? overviewReturn.section,
    section ? undefined : overviewReturn.rowId,
    section ? undefined : overviewReturn.scroll,
  )
}

async function openOverviewTarget(target: BotOverviewTarget, row?: BotOverviewItem) {
  if (isOverview.value) {
    overviewReturn.scroll = overviewRef.value?.readScroll()
    overviewReturn.section = row?.section
    overviewReturn.rowId = row?.id
  }
  if (target.kind === 'conversation') {
    if (target.state === 'receipt' && target.requestId && !state.pendingReceipts()[target.conversationId]) {
      state.rememberReceipt(target.conversationId, { requestId: target.requestId })
    }
    await openSource(target.conversationId, target.roundId)
    return
  }
  if (target.view === 'spec' && target.specId) {
    await router.push({
      path: `/specs/${encodeURIComponent(target.specId)}`,
      query: {
        tab: 'delivery',
        delivery: target.deliveryId,
        ...(target.frozenId ? { frozen: target.frozenId } : {}),
        ...(target.requestId ? { request: target.requestId } : {}),
      },
    })
    return
  }
  await router.push({
    name: 'bot-deliveries',
    params: target.deliveryId ? { deliveryId: target.deliveryId } : undefined,
    query: {
      section: target.view,
      ...(target.frozenId ? { frozen: target.frozenId } : {}),
      ...(target.mandateId ? { mandate: target.mandateId } : {}),
      ...(target.queueItemId ? { queue: target.queueItemId } : {}),
    },
  })
}

watch([selected, attentionOpen, () => active.value?.status], () => {
  void refreshAttention()
  void refreshOverview()
}, { immediate: true })
watch(() => route.query.section, section => {
  if (isOverview.value && (section === 'attention' || section === 'running' || section === 'recent')) {
    void nextTick(() => overviewRef.value?.focusPosition(section))
  }
}, { immediate: true })
useIntervalFn(() => {
  void refreshAttention()
  void refreshOverview()
}, 6000)
async function visitAttention(row: BotAttentionItem) {
  attentionOpen.value = false
  if (row.state === 'receipt' && !state.pendingReceipts()[row.conversationId]) {
    state.rememberReceipt(row.conversationId, { requestId: row.requestId })
  }
  await openSource(row.conversationId, row.jobId)
}
async function dismissAttention(id: string) {
  try { await dismissBotAttention(id); await refreshAttention() }
  catch (cause) { attentionError.value = errorMessage(cause) }
}
const referenceTitle = computed(() => {
  const reference = editor.value?.reference
  if (!reference) return ''
  const old = view.value?.rounds.find(row => row.id === reference.roundId)
  if (!old) return '引用来源待核对'
  return (reference.kind === 'user' ? '你的消息' : old.bot.assistantName + (reference.kind === 'message' ? ' 的消息' : ' 的结论')) + ' · ' + old.id.slice(0, 8)
})
function addReference(reference: BotReference) {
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
async function prepareFollowup(job: BotRound, remaining: string[], retry: boolean) {
  if (conv.value?.archived || conv.value?.id !== job.bot.conversationId) return
  if (conv.value.grant && !await state.changeConversation({ action: 'revokeEdit' })) return
  if (conv.value?.id !== job.bot.conversationId) return
  const next = retry ? '再次核对原任务：' + job.bot.prompt
    : '继续核对原轮的未完成事项。' + (remaining.length ? '\n' + remaining.map(value => '- ' + value).join('\n') : '')
  const prompt = '先只读核对原轮证据和当前状态。涉及已写入或归属不明的改动，先确认结果，再决定是否重新授权。\n' + next
  const text = editor.value?.text.trim() ? editor.value.text + '\n\n' + prompt : prompt
  state.changeTaskDetails({ text, reference: { kind: 'conclusion', roundId: job.id }, expectedDelivery: remaining })
  document.getElementById('bot-draft')?.focus()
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
function send() {
  if (!availability.value?.available || !canChange.value) return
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
  if (profileOwner.value && !profileOwner.value.archived && conv.value)
    return [{ id: 'new-conversation', label: '新建会话', primary: true, focusContent: true, run: newBotConversation }]
  if (catalog.value && !selected.value && !view.value)
    return [{ id: 'new-assistant', label: '新建助手', primary: true, focusContent: true, run: () => newEntry('assistant') }]
  return []
})
</script>

<template>
  <div class="pi-workspace bot-workbench" :data-history="wideNav"
    :data-settings="wideSettings && settingsOpen && !!conv && !(profileOwner?.archived || channelOwner?.archived)">
    <BotSidebar v-if="catalog && wideNav" :source="catalog" :owner="isOverview ? undefined : conv?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation"
      :overview-active="isOverview" :overview-total="overviewTotalAttention"
      @open-overview="goOverview()"
      @pick="state.choose" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder" @copy="copyAssistant" @archive="archiveObject"
      @delete-assistant="requestDeleteAssistant"
      @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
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
          <span v-if="isOverview" class="bot-overview-bar-icon"><LayoutGrid :size="18" aria-hidden="true" /></span>
          <BotChannelAvatar v-else-if="channelOwner" :members="members" :size="34" />
          <BotAvatar v-else :profile="profileOwner?.settings.profile" :size="34" />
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
        <DropdownMenu v-if="profileOwner && !profileOwner.archived && conv">
          <DropdownMenuTrigger as-child>
            <Button type="button" size="sm" variant="ghost" aria-label="会话操作">会话<ChevronDown aria-hidden="true" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem v-if="!pageActionsInToolbar" @select="newBotConversation"><Plus />新建会话</DropdownMenuItem>
            <DropdownMenuItem :disabled="!canChange" @select="sessionTitle = conv.title; showForm('rename')">重命名会话</DropdownMenuItem>
            <DropdownMenuItem :disabled="!!active || hasReceipt" @select="state.changeConversation({ action: 'saveConversation', title: conv.title, archived: !conv.archived })">
              {{ conv.archived ? '恢复会话' : '归档会话' }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button v-if="conv && !(profileOwner?.archived || channelOwner?.archived)" type="button" size="icon" variant="ghost"
          :aria-label="channelOwner ? '频道设置' : '助手设置'" :title="channelOwner ? '频道设置' : '助手设置'" :aria-expanded="settingsOpen"
          @click="settingsOpen = !settingsOpen"><Settings2 aria-hidden="true" /></Button>
        <Button v-if="profileOwner?.archived" type="button" size="sm" variant="outline"
          @click="archiveObject(profileOwner.id, profileOwner.settings.name, true)"><RotateCcw aria-hidden="true" /><span>恢复助手</span></Button>
        <Button v-if="channelOwner?.archived" type="button" size="sm" variant="outline"
          @click="archiveObject(channelOwner.id, channelOwner.settings.name, true)"><RotateCcw aria-hidden="true" /><span>恢复频道</span></Button>
      </div>
    </header>
    <section class="pi-stage bot-stage">
      <p v-if="deletedName" class="muted px-3 py-2 text-sm" role="status">已删除助手「{{ deletedName }}」。</p>
      <div v-if="catalogError" class="bot-notice" role="alert">{{ catalogError }} <Button size="sm" variant="ghost" @click="state.refreshCatalog()">重新加载</Button></div>
      <LoadingSkeleton v-if="!catalog && !catalogError" variant="text" :rows="4" label="正在读取助手与频道" class="m-8" />
      <div v-else-if="selected && !view" class="bot-start">
        <p v-if="errors[selected]" role="alert">{{ errors[selected] }}</p>
        <Button v-if="errors[selected]" variant="outline" @click="state.open(selected)">重试读取</Button>
        <LoadingSkeleton v-else variant="text" :rows="3" label="正在读取会话" />
      </div>
      <BotOverviewPanel v-else-if="catalog && isOverview" ref="overviewRef"
        v-model:filters="overviewFilters"
        :items="overviewItems"
        :triage-only="overviewSnapshot?.triageOnly ?? []"
        :total-attention="overviewTotalAttention"
        :bots="overviewSnapshot?.bots ?? []"
        :projects="overviewSnapshot?.projects ?? []"
        :loading="overviewLoading"
        :error="overviewError"
        :stale="overviewStale"
        :last-read-at="overviewSnapshot?.generatedAt ?? ''"
        @open="openOverviewTarget"
        @refresh="refreshOverview"
        @reset-filters="resetOverviewFilters" />
      <div v-else-if="catalog && !view" class="bot-start">
        <BotAvatar :size="70" /><h2>创建你的第一个助手</h2>
        <p class="muted">设置职责后即可发起独立会话，或把助手组成频道。</p>
        <Button v-if="!pageActionsInToolbar" @click="newEntry('assistant')"><Plus />新建助手</Button>
      </div>
      <template v-else-if="view && conv">
        <div class="bot-conversation-shell">
          <div ref="messageArea" v-scroll-edges class="bot-conversation scroll-fade-y" :aria-label="channelOwner ? '频道消息' : '助手消息'" @scroll.passive="rememberScroll">
            <div v-if="!view.rounds.length" class="bot-start">
              <BotChannelAvatar v-if="channelOwner" :members="members" :size="65" />
              <BotAvatar v-else :profile="profileOwner?.settings.profile" :size="65" />
              <h2>{{ channelOwner ? '开始频道对话' : '与 ' + (profileOwner?.settings.name ?? '助手') + ' 对话' }}</h2>
              <p class="muted">{{ channelOwner?.settings.title || profileOwner?.settings.title || '请输入要处理的任务。' }}</p>
              <Button v-if="profileOwner && !conv.archived && !editor?.text" type="button" variant="outline" size="sm"
                @click="state.changeDraft('目标：梳理待处理事项\n预期交付：列出结论、依据和待确认问题')">采用首条任务示例</Button>
            </div>
            <div v-else :key="conv.id" ref="messageList" class="bot-messages">
              <Button v-if="view.rounds.length > roundLimit" size="sm" variant="outline" @click="loadEarlier">查看更早任务（还有 {{ view.rounds.length - roundLimit }} 轮）</Button>
              <BotRoundCard v-for="job in view.rounds.slice(-roundLimit)" :key="job.id" :job="job" :archived="conv.archived"
                :stop-pending="state.stopRequests[conv.id] === job.id"
                :source-message="sourceMessage?.roundId === job.id ? sourceMessage : undefined"
                :memory-candidate="!channelOwner ? effectiveConfiguration?.options.memories.find(row => row.roundId === job.id && row.state === 'candidate')?.text : undefined"
                @review-memory="reviewMemory" @quote="addReference" @source="openReference" @continue="prepareFollowup"
                @updated="state.updateRound" />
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
              @click="state.changeConversation({ action: 'saveConversation', title: conv.title, archived: false })">恢复会话</Button>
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
          <p v-if="hasReceipt" class="bot-notice" role="status">受理结果待核对。<Button size="sm" variant="outline" :disabled="inFlight.has(selected)" @click="state.verifyReceipt()">核对回执</Button></p>
          <p v-if="state.stopRequests[conv.id]" class="bot-notice" role="status">停止结果待核对。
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
          <InputGroup class="bot-input">
            <InputGroupTextarea id="bot-draft" :model-value="editor?.text ?? ''" aria-label="本轮任务" rows="2" maxlength="32000"
              placeholder="向助手发送任务…" @update:model-value="state.changeDraft(String($event))" @keydown="composerKey" />
            <InputGroupAddon align="block-end" class="bot-composer-tools">
              <Button size="sm" type="button" variant="ghost" aria-label="运行设置" @click="showScope"><Settings2 /></Button>
              <Button size="sm" type="button" variant="ghost" :aria-expanded="deliveryOpen" @click="deliveryOpen = !deliveryOpen">交付要求</Button>
              <Button v-if="channelOwner?.settings.expectedDelivery" size="sm" type="button" variant="ghost" @click="bringDelivery">带入交付要求</Button>
              <span class="muted min-w-0 truncate text-xs">{{ conv.checkout ? conv.checkout.name + ' · ' + (conv.grant ? '本轮编辑待发送' : effectiveConfiguration?.scope.reason ? '访问关闭' : '只读') : '独立范围' }}</span>
              <div class="ml-auto flex min-w-0 flex-wrap items-center gap-1">
                <DropdownMenu v-if="channelOwner" v-model:open="mentionOpen">
                  <DropdownMenuTrigger as-child><Button size="sm" type="button" variant="ghost" aria-label="选择接手助手"><AtSign />{{ recipient?.settings.name ?? '选择助手' }}</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem @select="selectAssistant(null)">使用频道默认助手</DropdownMenuItem>
                    <DropdownMenuItem v-for="member in members.filter(item => !item.archived)" :key="member.id" @select="selectAssistant(member.id)">
                      <BotAvatar :profile="member.settings.profile" :size="19" />{{ assistantLabel(member, members) }}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button v-if="active" size="icon" type="button" variant="outline" aria-label="停止运行"
                  :disabled="active.status === 'stopping' || inFlight.has(selected)" @click="state.stop()"><Square /></Button>
                <Button v-else size="icon" type="button" aria-label="发送任务"
                  :disabled="!editor?.text.trim() || editor.reviewDraft || !recipient || !availability?.available || !canChange" @click="send"><ArrowUp /></Button>
              </div>
            </InputGroupAddon>
          </InputGroup>
          <p class="muted mt-1 text-xs">{{ availability ? runtimeLabel + ' · ACP · ' + runtimeModelLabel : '正在核对 ' + runtimeLabel }}<span v-if="channelOwner"> · @ 选择成员</span></p>
        </div>
      </template>
    </section>

    <component :is="wideSettings ? 'aside' : Sheet" v-if="conv && catalog && (profileOwner || channelOwner) && (!wideSettings || settingsOpen)
      && !(profileOwner?.archived || channelOwner?.archived)"
      :open="settingsOpen" :class="wideSettings && settingsOpen ? 'bot-settings' : undefined"
      @update:open="settingsOpen = $event">
      <component :is="wideSettings ? 'div' : SheetContent" v-if="!wideSettings || settingsOpen" v-scroll-edges class="bot-settings-body scroll-fade-y">
        <component :is="wideSettings ? 'h2' : SheetTitle" class="bot-settings-title">{{ settingTitle }}</component>
        <SheetDescription v-if="!wideSettings" class="sr-only">维护选中的助手或频道</SheetDescription>
        <AssistantConfiguration v-if="profileOwner && assistantDrafts[profileOwner.id]" :bot="profileOwner"
          v-model:section="assistantSection" v-model:draft="instructionDrafts[profileOwner.id]" :busy="operation"
          :notice="settingsNotice" :configuration="effectiveConfiguration" :configuration-error="configurationError"
          :projects="catalog.projects" :current-project="conv?.checkout?.projectId"
          v-model:preferences="preferenceDrafts[profileOwner.id]!" @save-instruction="saveInstruction"
          @changed="refreshConfiguration" @source="openSource">
          <form class="bot-settings-form" @submit.prevent="saveSettings">
            <AssistantFields v-model="assistantDrafts[profileOwner.id]!" basics-only />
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
        <div v-if="channelOwner" class="bot-settings-history">
          <Button variant="outline" :disabled="!canChange" @click="showForm('new-dialogue')">开始新对话</Button>
          <h3 v-if="histories.length">历史对话</h3>
          <Button v-for="item in histories" :key="item.id" variant="ghost" class="justify-start" @click="readConversation(item.id)">{{ item.title }}</Button>
        </div>
      </component>
    </component>
  </div>

  <Sheet v-if="catalog" v-model:open="navOpen">
    <SheetContent side="left" class="bot-nav-sheet"><SheetTitle class="sr-only">助手与频道</SheetTitle>
      <SheetDescription class="sr-only">选择助手、频道或会话</SheetDescription>
      <BotSidebar :source="catalog" :owner="isOverview ? undefined : conv?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation"
        :overview-active="isOverview" :overview-total="overviewTotalAttention"
        @open-overview="goOverview()"
        @pick="id => { state.choose(id); navOpen = false }" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder"
        @copy="copyAssistant" @archive="archiveObject" @delete-assistant="requestDeleteAssistant"
        @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
        @session="state.changeCatalog({ action: 'newConversation', ownerId: $event })" />
    </SheetContent>
  </Sheet>

  <Dialog :open="!!deleteTarget" @update:open="!$event && closeDeleteAssistant()">
    <DialogContent v-if="deleteTarget" class="bot-dialog bot-dialog-compact" :show-close-button="false" @interact-outside.prevent
      @escape-key-down="event => { if (operation) event.preventDefault() }" @close-auto-focus="returnDeleteFocus">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span class="bot-dialog-icon" data-danger="true" aria-hidden="true"><Trash2 :size="16" /></span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">删除助手？</DialogTitle>
            <DialogDescription class="bot-dialog-description break-words">
              「{{ deleteTarget.settings.name }}」的设置、记忆、单聊、草稿和单聊执行记录将从工作台删除，无法恢复。
              频道历史仍可回看，工程文件和本机宿主会话文件保留。
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div v-if="deleteError" class="bot-dialog-body">
        <p class="bot-notice" role="alert">{{ deleteError }}</p>
      </div>
      <DialogFooter class="bot-dialog-footer">
        <Button type="button" variant="outline" autofocus :disabled="operation" @click="closeDeleteAssistant">取消</Button>
        <Button type="button" variant="destructive" :disabled="operation" @click="confirmDeleteAssistant">
          {{ operation ? '正在删除…' : '删除助手' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog :open="!!form" @update:open="!$event && closeForm()">
    <DialogContent v-if="form" :class="['bot-dialog', compactForm && 'bot-dialog-compact']" @open-auto-focus="focusGrantCancel">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span v-if="formIcons[form]" class="bot-dialog-icon" :data-danger="form === 'delete-folder' || undefined" aria-hidden="true">
            <component :is="formIcons[form]" :size="16" />
          </span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">{{ form === 'assistant' && creationSource ? '复用配置新建助手' : titles[form] }}</DialogTitle>
            <DialogDescription v-if="formDescriptions[form]" class="bot-dialog-description">{{ formDescriptions[form] }}</DialogDescription>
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
          <AssistantFields v-model="assistantForm" />
        </template>
        <ChannelFields v-else-if="form === 'channel'" v-model="channelForm" :assistants="catalog?.catalog.assistants ?? []" creating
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
              <Button v-for="id in archiveImpact.conversations" :key="id" variant="outline" size="sm" type="button"
                @click="form = undefined; openSource(id)">查看未结束任务 · {{ catalog?.conversations.find(row => row.id === id)?.title }}</Button>
            </template>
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

  <Sheet v-model:open="attentionOpen">
    <SheetContent class="bot-scope-sheet">
      <SheetTitle>待处理</SheetTitle>
      <SheetDescription>从原会话继续答复或核对任务结果。</SheetDescription>
      <div class="grid gap-2 px-4 pb-5">
        <p v-if="attentionError" role="status" class="bot-notice">{{ attentionError }}</p>
        <p v-if="!attention.length" class="muted">暂无待处理任务。</p>
        <div v-for="item in attention" :key="item.requestId" class="bot-preference-card">
          <Button type="button" variant="ghost" class="h-auto flex-col items-start whitespace-normal text-left" @click="visitAttention(item)">
            <strong>{{ item.owner || 'Bot 会话' }} · {{ attentionLabel[item.state] }}</strong>
            <span>{{ item.prompt }}</span><small v-if="item.assistant" class="muted">{{ item.assistant }}</small>
          </Button>
          <Button v-if="item.state === 'interrupted' && item.jobId && item.conversationId === selected" size="sm" variant="outline" type="button"
            @click="dismissAttention(item.jobId)">标记已核对</Button>
        </div>
      </div>
    </SheetContent>
  </Sheet>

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
