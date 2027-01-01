<script setup lang="ts">
import { CurrentVerification, taskBoardLocation } from '@/features/acceptance-board'
import type { BoardRound } from '@/services/acceptance-board'
import { useChannelProgress } from './hooks/useChannelProgress'
import { boardQuestionKey } from './hooks/boardQuestion'
import VerificationShortcut from './components/VerificationShortcut.vue'
import DraftRecoveryNotice from './components/DraftRecoveryNotice.vue'
import BoardContext, { type BoardTrip } from './components/BoardContext.vue'
import ChannelHistoryShare from './components/ChannelHistoryShare.vue'
import type { RunChoices } from '@yss/protocol/contracts/bot-run-inheritance'
import { layoutRect } from '@/lib/layout-geometry'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { topicPreviewOnly } from '../../../../workbench-node/src/protocol/contracts/bot-matter-control'
import { useWorkbenchFeedback, vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import { useBotPaneMotion } from './hooks/useBotPaneMotion'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { usableChoice } from './schemas/workspace-access'
import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useDshPageActions } from '@/hooks/useDshPageActions'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, reactive, shallowRef, toRaw, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { layoutWidth as windowWidth, scale } from '@/features/appearance'
import { createReusableTemplate, until, useEventListener, useOnline } from '@vueuse/core'
import { SplitterGroup, SplitterPanel, SplitterResizeHandle } from 'reka-ui'
import { preferenceError, retryPreferences, sendKey, useComposerPreferences } from '@/services/composer-preferences'
import { Check, Clock3, Zap, SquareArrowOutUpRight, ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, Hash, Layers, ClipboardCheck, CornerDownRight, Ellipsis, Folder, FolderInput, Folders, GitBranch, Globe, Keyboard, LayoutDashboard, LayoutPanelTop, ListChecks, Loader2, MessageSquarePlus, PanelLeft, PanelLeftClose, BookOpen, CalendarClock, PencilLine, Plus, RotateCcw, Save, Settings2, ShieldCheck, Sparkles, Square, Trash2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import ControlTooltip from '@/components/ControlTooltip.vue'
import HelpTip from '@/components/HelpTip.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import ProjectOpenMenu from '@/components/ProjectOpenMenu.vue'
import { apiRequest, ApiError, dshReadOnlyView, dshTargetedView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { classifyPiNotReady, type PiSandboxMode } from '@/services/workbench-pi'
import { botModelLabel, compactModelLabel } from './components/bot-runtime-label'
import { terminalJob, agentHostLabels, answerJob, isExecutableAgentHost, type PiModel } from '@/services/workbench-platform'
import { getDesktopBrowserBridge } from '@/services/desktop-browser'
import {
  botPermissionLabels, channelPermission, conversationPermission, chooseBotAvatar, isBotAvatar, defaultBotHost,
  getBotArchiveImpact, getBotCheckout, getBotConfiguration, getBotConversation, getBotHomeWorkspace,
  getBotRuntime, composerReferenceLabel,
  type AppliedSetupEntity, type Assistant, type AssistantSettings, type BotArchiveImpact, type BotAvatarChoice,
  type BotCheckout, type BotConfiguration, type BotHomeWorkspace, type BotPermission, type BotFolder,
  type ConversationSummary,
  type BotQuestion, type BotReference, type BotRound, type BotRuntime, type BotRuntimeStatus, type Channel, type ChannelIntake, type ChannelSettings
} from '@/services/workbench-bots'
import { useTurnSupplement } from './hooks/useTurnSupplement'
import { useComposerReview } from './hooks/useComposerReview'
import { appendDeduplicatedDraftSegment, MAX_DRAFT_BYTES, useVisualDraftFill } from './hooks/useVisualDraftFill'
import { deliveryRequirements, runSettingsKey, useBots } from './hooks/useBots'
import { activeMemory, memoryDraft } from './schemas/memory'
import { ignoreReference, memoryActionsKey } from './hooks/memoryActions'
import { matchesOverview } from './schemas/overview-filter'
import { useBotLayout, botPaneLimits } from './hooks/useBotLayout'
import { useBotVisualization, type CanvasPaneHandle, type DiagramPaneHandle } from './hooks/useBotVisualization'
import { assistantVisualHostKey, loadBotCanvasPane, loadBotDiagramViewerPane, useSmoothAutoScroll } from '@/features/assistant-conversation'
import CreationProjectStatus from './components/CreationProjectStatus.vue'
import { useCreationProjects } from './hooks/useCreationProjects'
import { useBotCreation } from './hooks/useBotCreation'
import { useBackgroundDelegations } from './hooks/useBackgroundDelegations'
import { useBotOverviewState } from './hooks/useBotOverviewState'
import AssistantFields from './components/AssistantFields.vue'
import ChannelMemberSkills from './components/ChannelMemberSkills.vue'
import ChannelHomeSetup from './components/ChannelHomeSetup.vue'
import type { AssistantSettingSection } from './components/AssistantConfiguration.vue'
import { lazyPanel } from './lazyPanel'
import { useMemoryDistill } from '@/hooks/useMemoryDistill'
import type { PreferenceDraft } from './components/AssistantPreferences.vue'
import ChannelRoutingSettings from './components/ChannelRoutingSettings.vue'
import ChannelFields from './components/ChannelFields.vue'
import { channelIssue, newChannelEditor, showChannelError, suggestChannelMembers, useChannelEditor } from './hooks/useChannelEditor'
import BotChannelMembers from './components/BotChannelMembers.vue'
import BotSidebar from './components/BotSidebar.vue'
import BotConversationLoading from './components/BotConversationLoading.vue'
import { standardInitialization } from '@yss/protocol/contracts/bot-initialization.js'
import { nameOf } from './schemas/channel-member'
import type { ChannelSkillNeed } from './hooks/useChannelRoster'
import BotChatHistoryDialog from './components/BotChatHistoryDialog.vue'
import BotTopicTabs from './components/BotTopicTabs.vue'
import BotPersonalMarks from './components/BotPersonalMarks.vue'
import BotOverviewPanel from './components/BotOverviewPanel.vue'
import BotReminders from './components/BotReminders.vue'
import BotSetupProposalCard from './components/BotSetupProposalCard.vue'
import BotStructuredInputCard from './components/BotStructuredInputCard.vue'
import type { BotStructuredInputCard as InputCard } from '@/services/workbench-bots'
import { skillInteractionSchema, type SkillValues } from '@yss/protocol/bot-skill-interaction'
import SkillCard from './components/skill/SkillCard.vue'
const SkillPane = defineAsyncComponent(() => import('./components/skill/SkillPane.vue'))
import BotHandoffSummary from './components/BotHandoffSummary.vue'
import BotHandoffPanel from './components/BotHandoffPanel.vue'
import BotContextBanners from './components/BotContextBanners.vue'
import BotContextStatus from './components/BotContextStatus.vue'
import { useBotContext } from './hooks/useBotContext'
import BotQuickModelMenu from './components/BotQuickModelMenu.vue'
import BotScopeDialog from './components/BotScopeDialog.vue'
import BotDirectBar from './components/BotDirectBar.vue'
import BotDirectMessage from './components/BotDirectMessage.vue'
import { directRetry, supportsDirect, useDirectRequests } from './hooks/useDirectRequests'
import type { DirectRequest } from '@yss/protocol/contracts/bot-direct.js'
import { assistantLabel, botProfiles, botSendScope } from '@/services/workbench-bots'
import BotRuntimeFields from './components/BotRuntimeFields.vue'
import {
  defaultConversationGuiControl,
  guiControlLevelShortLabels,
  guiControlLevelRank,
  type ConversationGuiControlConfig,
} from '@/services/workbench-cua'
import type { ArchiveItem, ArchiveTarget } from '@yss/protocol/contracts/bot-archive-cleanup'
import BotArchiveCleanupDialog from './components/BotArchiveCleanupDialog.vue'
import BotDeleteDialog, { type BotDeleteTarget } from './components/BotDeleteDialog.vue'
import BotAvatar from './components/BotAvatar.vue'
import BotRoundHeading from './components/BotRoundHeading.vue'
import BotRunStatus from './components/BotRunStatus.vue'
import { useAvatarActivity } from './hooks/useAvatarActivity'
import { BotLiveAvatar } from '@/features/appearance'
import { activityLabel } from './schemas/avatar-activity'
import type { Face } from '@yss/protocol/bot-interactions'
import { addActivity, type AvatarActivity } from './schemas/avatar-activity'
import BotChannelAvatar from './components/BotChannelAvatar.vue'
import BotWorkspaceIcon from '@/components/BotWorkspaceIcon.vue'
import BotGuiPermissionGuideCard from './components/BotGuiPermissionGuideCard.vue'
import BotWindow from './components/BotWindow.vue'
import { Checkbox } from '@/components/ui/checkbox'
import ConsultationStatus from './components/ConsultationStatus.vue'
import { plainChannelDraft, type ChannelAnswer } from '@yss/protocol/contracts/bot-channel-info'
import ChannelInfoAnswer from './components/ChannelInfoAnswer.vue'
import BotRoundCard from './components/BotRoundCard.vue'
import BotHistoryRail from './components/BotHistoryRail.vue'
import BotBranchHistory from './components/BotBranchHistory.vue'
import {
  BOT_MAX_USER_IMAGES_PER_TURN,
  BOT_MAX_USER_IMAGE_BYTES,
  deleteBotDraftImage,
  uploadBotDraftImage,
  userMediaAssetUrl,
  type UserImageAttachment,
} from '@/services/workbench-media'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import BotComposerImageTray, { type ComposerPendingImage } from './components/BotComposerImageTray.vue'
import BotComposerInput from './components/BotComposerInput.vue'
import { BotQueuedNotesBar } from '@/features/bot-delivery'
import BotDelegationActiveBar from './components/BotDelegationActiveBar.vue'
import BotDelegationCard from './components/BotDelegationCard.vue'
import BotDelegationTreeDrawer from './components/BotDelegationTreeDrawer.vue'
import {
  cancelAllConversationDelegations,
  getConversationDelegations,
  type ConversationDelegationsResponse,
} from '@/services/workbench-delegation'
import { PiInstallWizardDialog } from '@/features/pi-runtime'
// eslint-disable-next-line no-restricted-imports -- 存量基线豁免：views/PiWorkspace/workspace.css 含活跃未提交改动，待合并后下沉至 src/styles/
import '@/views/PiWorkspace/workspace.css'
import './workspace.css'
import './experience.css'
import './channel-workspace.css'
import './conversation.css'
import BotReadingSettings from './components/BotReadingSettings.vue'
import { useTurnIntent } from './hooks/useTurnIntent'
import { reading } from './hooks/useBotReading'

const AssistantConfiguration = lazyPanel('助手设置', () => import('./components/AssistantConfiguration.vue'))
const BotSetupGuidePanel = lazyPanel('创建向导', () => import('./components/BotSetupGuidePanel.vue'), closeSetupGuide)
const BotCanvasPane = defineAsyncComponent(loadBotCanvasPane)
const BotDiagramViewerPane = defineAsyncComponent(loadBotDiagramViewerPane)
const BotEmbeddedBrowserPane = defineAsyncComponent(() => import('./components/BotEmbeddedBrowserPane.vue'))

import { changeContext } from '@/services/memory-context'
import type { ContextMode } from '@/services/workbench-bots'
const MemoryCenter = defineAsyncComponent(() => import('./components/MemoryCenter.vue'))
const route = useRoute()
const memoryPage = computed(() => route.name === 'memory-context')
async function switchContext(mode: ContextMode | 'exit' | 'fresh', discard: boolean) {
  const topic = conv.value, record = editor.value
  if (!topic || !record || state.sessionBlocked(topic.id) || topic.id !== selected.value || channelOwner.value ||
      dshWorkbenchView.value || dshReadOnlyView.value) throw new Error('请先核实当前单聊和任务回执。')
  if (!await state.saveDraft(topic.id) || record !== editor.value || record.saved !== record.changes)
    throw new Error('请先核对草稿，原模式未变。')
  const {selectedId} = await changeContext(topic.id, topic.version, record.version, mode, discard)
  if (mode === 'exit') state.discardTemporaryDraft(topic.id)
  await state.refreshCatalog()
  if (selected.value !== topic.id) return
  if (selectedId !== topic.id) await router.replace({path:'/memory-context',query:{conversation:selectedId,tab:'上下文',origin:route.query.origin || topic.id}})
  await state.open(selectedId)
}
const router = useRouter()
const boardSetupOrigin = window.history.state?.boardChannelSetup ? window.history.state.position - 1 : undefined
function returnFromSetup() {
  if (boardSetupOrigin !== undefined) router.go(boardSetupOrigin - window.history.state.position)
}
interface ReadingPosition {
  scroll: number
  limit: number
  messageId?: string
  row?: { id: string; top: number }
}
const conversationPositions = new Map<string, ReadingPosition>()
const state = useBots(id => {
  const saved = conversationPositions.get(id)
  return saved?.messageId ?? saved?.row?.id
})
const { conversationReadError, switchingTo } = state
const { selectedHomeId } = useWorkbenchHomes()
const { catalog, selected, view, editor, hasTask, active, profileOwner, channelOwner, recipient, runtime, hasReceipt, pendingRequestId,
  inFlight, operation, errors, catalogError, lastSeen, optimisticRounds, avatarError } = state
const { infoQuery, approveWrites, writeSummary, callableMembers, channelRoster, intent, channelProject, effectiveChannelProject, recipientUnassigned, draftKey, inputPending, canSend, selectedRecipients, invalidRecipients,
  routeChanged, submissionBlocked, dispatchRoute, selector, opinionSource, sharedAnswers } = state
const coordinatorUnsupported = computed(() => !!recipient.value && !catalog.value?.channelRuntimes?.some(rt =>
  rt.host === recipient.value?.settings.runtime.host && rt.coordinate && rt.delegate))
const optimisticRound = computed(() => (selected.value ? optimisticRounds[selected.value] : undefined))
// 发送预览和服务端轮次共用一次延迟，交接时保留已经出现的提示行。
const liveHintReady = useDelayedBusy(() => Boolean(optimisticRound.value || active.value), () => 180)
const { selectedContext, onContext, inspectContextJob } = useBotContext(view, () => ({
  memberId: recipient.value?.id,
  explicit: !channelOwner.value || selectedRecipients.value.length === 1,
  channel: !!channelOwner.value,
  runtime: runtime.value,
  project: channelOwner.value ? effectiveChannelProject.value : view.value?.conversation.checkout?.projectId,
  pending: optimisticRound.value?.assistantId,
  readOnly: dshReadOnlyView.value,
}))
const composerPulse = shallowRef(false)
let composerPulseTimer: ReturnType<typeof setTimeout> | undefined
function pulseComposer() {
  if (composerPulseTimer) clearTimeout(composerPulseTimer)
  composerPulse.value = false
  void nextTick(() => {
    composerPulse.value = true
    composerPulseTimer = setTimeout(() => { composerPulse.value = false }, 680)
  })
}
const starterCases = computed<Array<{ title: string; prompt: string; expectedOutcome?: string; recipientIds?: string[] }>>(() => {
  const c = conv.value
  if (!c) return []
  if (c.suggestedCases?.length) return c.suggestedCases
  if (c.suggestedPrompts?.length) {
    return c.suggestedPrompts.map((prompt, index) => ({
      title: `推荐案例 ${index + 1}`,
      prompt,
    }))
  }
  return []
})
function applyStarterCase(prompt: string, recipientIds?: string[]) {
  if (!conv.value || conv.value.archived || dshReadOnlyView.value) return
  if (recipientIds?.length && channelOwner.value) state.chooseRecipients(recipientIds, prompt)
  else state.changeDraft(prompt)
  pulseComposer()
}
const assistantsById = computed(() => new Map(catalog.value?.catalog.assistants.map(bot => [bot.id, bot])))
const occupiedAvatars = computed(() => catalog.value?.catalog.assistants.flatMap(bot =>
  !bot.archived && isBotAvatar(bot.settings.avatar) ? [bot.settings.avatar] : []) ?? [])
const overviewRef = useTemplateRef<InstanceType<typeof BotOverviewPanel>>('overviewRef')
const wideNav = computed(() => windowWidth.value >= 960)
const wideSettings = computed(() => windowWidth.value >= 1280)
const { layout, saveWidth, resetWidth, setNavCollapsed, setSettingsCollapsed } = useBotLayout(windowWidth)
const navOpen = shallowRef(false)
// Keep this object stable: Reka re-registers the handle when its margins change.
const splitterMargins = { fine: 6, coarse: 15 }
const splitterDragging = shallowRef(false)
const resettingWidth = shallowRef(false)
let resetTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(resetTimer))
const navPanelRef = useTemplateRef<InstanceType<typeof SplitterPanel>>('navPanelRef')
const settingsPanelRef = useTemplateRef<InstanceType<typeof SplitterPanel>>('settingsPanelRef')
const canvasPanelRef = useTemplateRef<InstanceType<typeof SplitterPanel>>('canvasPanelRef')
const canvasPaneRef = useTemplateRef<CanvasPaneHandle>('canvasPaneRef')
const diagramPaneRef = useTemplateRef<DiagramPaneHandle>('diagramPaneRef')
const visualPaneShellRef = useTemplateRef<HTMLElement>('visualPaneShellRef')
const [DefineHomeTrigger, ReuseHomeTrigger] = createReusableTemplate()
const homeSetup = useTemplateRef<InstanceType<typeof ChannelHomeSetup>>('homeSetup')
const [DefineSettingsTitle, ReuseSettingsTitle] = createReusableTemplate()
const [DefineSettingsActions, ReuseSettingsActions] = createReusableTemplate()
const [DefineSettingsBody, ReuseSettingsBody] = createReusableTemplate()
// Keep the 740px board plus its padding and the 1px splitter when possible.
const navCollapseBelow = shallowRef<number>()
const navCollapsed = computed(() => layout.value.navManual ? layout.value.navCollapsed
  : windowWidth.value < (navCollapseBelow.value ?? layout.value.navWidth + 781))
const showDesktopNav = computed(() => Boolean(catalog.value && wideNav.value && !navCollapsed.value))

const settingsHasUnsavedChanges = computed(() => {
  const bot = profileOwner.value
  if (bot) {
    const draft = assistantDrafts[bot.id]
    if (draft && JSON.stringify(draft) !== JSON.stringify(bot.settings)) return true
    const inst = instructionDrafts[bot.id]
    if (inst && inst.text !== inst.baseline) return true
  }
  const channel = channelOwner.value
  if (channel) {
    const draft = channelDrafts[channel.id]
    if (draft) {
      if (JSON.stringify(draft) !== channelDraftBase.get(channel.id)?.saved) return true
    }
  }
  return false
})

const canWriteVisualSession = computed(() => Boolean(
  conv.value
  && !conv.value.archived
  && !isInvalidatedSession.value
  && !isStalled.value
  && !dshReadOnlyView.value,
))

const canFillVisualDraft = computed(() => Boolean(
  canWriteVisualSession.value
  && !hasReceipt.value
  && !inFlight.has(selected.value)
  && !editor.value?.reviewDraft,
))

const visualReadOnlyReason = computed<string | null>(() => {
  if (dshReadOnlyView.value) return 'DSH 只读查阅入口，画布仅支持本地浏览、源码与差异查看。'
  if (isStalled.value) return '工作台服务处于停滞态（只读），已暂停草稿回填与新轮派发。'
  if (isInvalidatedSession.value) return '当前会话上下文已失效，历史画布仅供只读查看，请新建干净话题继续。'
  if (conv.value?.archived) return '已归档会话仅供只读查看，不可回填草稿。'
  if (hasReceipt.value || inFlight.has(selected.value)) return '本轮发送回执待核实，暂不可执行草稿回填；核实完成后自动恢复。'
  if (editor.value?.reviewDraft) return '当前存在未决草稿保存冲突，请先处理冲突后再回填。'
  return null
})

const visualConnectionWarning = computed<string | null>(() => {
  if (!selected.value) return null
  const err = errors[selected.value]
  if (!err || err.startsWith('草稿待保存')) return null
  return `连接提示：${err}（当前保留已加载画布快照供本地只读浏览）`
})

const hasSettingsOwner = computed(() => Boolean(catalog.value && settingsOwner.value))

const visualization = useBotVisualization({
  selected,
  view,
  wideSettings,
  canWriteSession: canWriteVisualSession,
  settingsHasUnsavedChanges,
  hasSettingsOwner,
  channelSettingsVisible: () => !!channelOwner.value && allowSettings.value,
  getLayoutSettingsCollapsed: () => layout.value.settingsCollapsed,
  setLayoutSettingsCollapsed: setSettingsCollapsed,
  getCanvasPane: () => canvasPaneRef.value ?? null,
  getDiagramPane: () => diagramPaneRef.value ?? null,
  isFocusInsideVisualPane: () => {
    const activeEl = document.activeElement
    if (!activeEl) return false
    if (visualPaneShellRef.value?.contains(activeEl)) return true
    return activeEl.tagName === 'IFRAME'
  },
})

const {
  rightPaneMode,
  settingsOpen,
  visualFullscreen,
  diagramTarget,
  modeBeforeDiagram,
  newVersionToast,
  allSnapshots: conversationCanvases,
  latestVersionByLogical,
  validLogicalCanvasCount,
  activeLogicalId: activeCanvasLogicalId,
  activeVersion: activeCanvasVersion,
  unreadLogicalIds: unreadCanvasLogicalIds,
  hasUnreadCanvasUpdates,
  showDesktopVisualPane,
  showMobileVisualDrawer,
  toggleSettingsPane,
  toggleCanvasFromTopbar,
  selectCanvas,
  closeCanvas,
  closeDiagram,
  openBrowserPane,
  closeBrowserPane,
  toggleBrowserPane,
  resetBrowserManualSuppression,
  toggleFullscreen: toggleVisualFullscreen,
  dismissToast: dismissCanvasToast,
} = visualization

provide(assistantVisualHostKey, visualization.visualHost)

function restorePaneFocus(event: Event, id: string) {
  if (id === 'bot-open-navigation' && setupGuideOpen.value) {
    event.preventDefault()
    focusSetupGuide()
    return
  }
  const trigger = document.getElementById(id)
  if (!trigger || document.querySelector('[role="dialog"][data-state="open"]')) return
  event.preventDefault()
  trigger.focus({ preventScroll: true })
}
function toggleNavPane() {
  if (wideNav.value) {
    setNavCollapsed(!navCollapsed.value)
  } else {
    navOpen.value = true
  }
}

// Reka owns the live flex sizes. Only commit user changes, never intermediate
// resize callbacks or automatic adjustments when another pane opens.
const panels = { nav: navPanelRef, settings: settingsPanelRef, canvas: canvasPanelRef }
type Pane = keyof typeof panels
function commitWidth(pane: Pane) {
  const width = panels[pane].value?.getSize()
  if (width == null || !Number.isFinite(width) || Math.round(width) === layout.value[`${pane}Width`]) return
  saveWidth(pane, width)
  // A wider navigation must not hide itself. Only a narrower window can hide it.
  if (pane === 'nav') navCollapseBelow.value = Math.min(windowWidth.value, layout.value.navWidth + 781)
}

function splitterEvents(pane: Pane) {
  return {
    dragging(active: boolean) {
      splitterDragging.value = active
      resettingWidth.value = false
      if (!active) commitWidth(pane)
    },
    // A dynamically mounted handle may miss Reka's keydown listener.
    // Respect handled events and keep the same 1% step as the group.
    keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || (pane !== 'nav' && pane !== 'settings')) return
      const panel = panels[pane].value
      if (!panel || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const towardStart = event.key === 'ArrowLeft' || event.key === 'Home'
      const grow = pane === 'nav' ? !towardStart : towardStart
      const { min, max } = botPaneLimits[pane]
      const step = Math.round(windowWidth.value / 100)
      const toLimit = event.shiftKey || event.key === 'Home' || event.key === 'End'
      panel.resize(toLimit ? (grow ? max : min) : panel.getSize() + (grow ? step : -step))
    },
    keyup(event: KeyboardEvent) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) commitWidth(pane)
    },
    dblclick() {
      resetWidth(pane)
      if (pane === 'nav') navCollapseBelow.value = undefined
      clearTimeout(resetTimer)
      resettingWidth.value = true
      resetTimer = setTimeout(() => { resettingWidth.value = false }, 180)
      panels[pane].value?.resize(layout.value[`${pane}Width`])
    },
  }
}
// Reka recalculates from mount-time defaults whenever a sibling is added or
// removed. Restore the surviving pane without overwriting its saved preference.
watch([navPanelRef, settingsPanelRef, canvasPanelRef], async (current, previous) => {
  await nextTick()
  for (const pane of Object.keys(panels) as Pane[]) {
    const panel = panels[pane].value
    if (panel && current.includes(panel) && previous.includes(panel)) {
      const width = layout.value[`${pane}Width`]
      if (Math.abs(panel.getSize() - width) >= 1) panel.resize(width)
    }
  }
}, { flush: 'post' })

// Reka keeps pixel sizes on resize. Apply the new defaults or pinned widths
// after its ResizeObserver has settled, including changes in workbench zoom.
watch(windowWidth, (_, __, cleanup) => {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (splitterDragging.value) return
      for (const pane of ['nav', 'settings'] as const) {
        const panel = panels[pane].value
        const width = layout.value[`${pane}Width`]
        if (panel && Math.abs(panel.getSize() - width) >= 1) panel.resize(width)
      }
    })
  })
  cleanup(() => cancelAnimationFrame(frame))
}, { flush: 'post' })

const navEvents = splitterEvents('nav')
const settingsEvents = splitterEvents('settings')
const canvasEvents = splitterEvents('canvas')

const overviewSection = shallowRef<'automation' | 'knowledge' | 'notes'>()
const {
  isOverview,
  overviewSnapshot,
  overviewLoading,
  overviewError,
  overviewStale,
  overviewFilters,
  overviewItems,
  attentionItems,
  reminderItems,
  overviewTotalAttention,
  overviewSessions,
  busyOverviewSessions,
  recentTab,
  refreshDirectoryAndOverview,
  clearOverviewRead,
  resetOverviewFilters,
  refreshOverview,
  refreshChangedOverview,
  focusOverview,
  goOverview,
  openOverviewTarget,
  rememberLocation,
  openOverviewWork,
  openOverviewBoard,
  openAssistantBoard,
  dismissAttention,
} = useBotOverviewState({
  catalog,
  selected,
  active,
  errors,
  stopRequests: state.stopRequests,
  overviewRef,
  pendingReceipts: () => state.pendingReceipts(),
  saveDraft: id => state.saveDraft(id),
  openOverview: section => state.openOverview(section),
  refreshCatalog: () => state.refreshCatalog(),
  reconcileOverviewReceipts: (snapshot, signal) => state.reconcileOverviewReceipts(snapshot, signal),
  onNavigate: () => {
    navOpen.value = false
    overviewSection.value = undefined
    if (!wideSettings.value) settingsOpen.value = false
  },
})
watch([() => route.query.watcher, isOverview], ([watcher, overview]) => {
  if (overview && typeof watcher === 'string' && watcher) overviewSection.value = 'automation'
}, { immediate: true, flush: 'post' })
// 路径仅用于辨认同名工程，仍以总览返回的可见工程为准。
const overviewProjects = computed(() => {
  const projects = overviewSnapshot.value?.projects ?? []
  if (dshReadOnlyView.value) return projects
  const paths = new Map(catalog.value?.projects.map(project => [project.id, project.rootPath]))
  return projects.map(project => ({ ...project, rootPath: paths.get(project.id) }))
})
const conv = computed(() => view.value?.conversation)
const unreviewedRounds = computed(() => new Set(view.value?.unreviewedRoundIds))

async function reviewInterruptedRound(jobId: string) {
  const id = selected.value
  if (!id || dshReadOnlyView.value || !await dismissAttention(jobId)) return
  if (id === selected.value) await state.open(id)
}
const nextAttention = computed(() => attentionItems.value.find(item =>
  matchesOverview(overviewFilters.value, item)
  && (item.kind === 'collaboration' ? item.collaboration.conversationId !== selected.value :
    item.target.kind !== 'conversation' || item.target.conversationId !== selected.value)))
const canContinueOverview = computed(() => !!conv.value && !setupGuideOpen.value && !overviewStale.value &&
  !inputPending.value && active.value?.status !== 'waitingInput' && active.value?.status !== 'stopping' &&
  !!overviewSnapshot.value && !conv.value.archived && !operation.value &&
  (route.query.from === 'bot-overview' || !!nextAttention.value))

async function openNextAttention() {
  if (!canContinueOverview.value) return
  const id = selected.value
  const item = nextAttention.value
  if (!item) return goOverview()
  if (editor.value && !dshReadOnlyView.value && !await state.saveDraft(id)) return
  if (id !== selected.value || nextAttention.value?.id !== item.id || !canContinueOverview.value) return
  if (item.kind === 'collaboration') {
    await router.push({ name: 'workbench-bots', query: { collaboration: item.collaboration.id } })
    return
  }
  await openOverviewTarget(item.target, 'bot-overview-row-' + item.id, 'attention')
}

useEventListener(document, 'keydown', event => {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.code !== 'KeyJ' ||
      !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !canContinueOverview.value ||
      document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]') ||
      !(event.target instanceof HTMLElement) || event.target.isContentEditable ||
      event.target.closest('input,textarea,select,[role="textbox"],[role="combobox"],.monaco-editor,.cm-editor,.xterm')) return
  if (!editorPanel.value?.querySelector('.next-task')) return
  event.preventDefault()
  void openNextAttention()
})
const conversationReady = computed(() => !!conv.value && conv.value.id === selected.value && !expired.value)
const selectedSummary = computed(() => conversationReady.value ? conv.value : catalog.value?.conversations.find(item => item.id === selected.value))
const switchingOwner = computed(() => switchingTo.value
  ? catalog.value?.conversations.find(item => item.id === switchingTo.value)?.ownerId : undefined)
const switchLabel = computed(() => {
  const owner = switchingOwner.value
  const items = catalog.value?.catalog
  const target = items?.assistants.find(item => item.id === owner) ?? items?.channels.find(item => item.id === owner)
  return target ? '正在切换到' + target.settings.name : '正在切换话题'
})
const selectedOwner = computed(() => {
  const ownerId = selectedSummary.value?.ownerId
  const items = catalog.value?.catalog
  return {
    assistant: items?.assistants.find(item => item.id === ownerId),
    channel: items?.channels.find(item => item.id === ownerId),
  }
})
const conversationStage = useTemplateRef<HTMLElement>('conversationStage')
const conversationLoadingLayout = computed(() => {
  if (catalog.value?.replies?.some(reply => reply.conversationId === selected.value)) return 'history'
  return selectedOwner.value.channel ? 'channel' : 'assistant'
})
function retryConversation() {
  conversationStage.value?.focus({ preventScroll: true })
  void state.open(selected.value)
}
const canEditMaterials = computed(() => !!conv.value && !conv.value.archived && !operation.value && !inFlight.has(selected.value) &&
  !hasReceipt.value && !dshReadOnlyView.value && !isInvalidatedSession.value && !optimisticRound.value &&
  (!channelOwner.value || channelRoster.canManage && !channelRoster.summaryOnly))
const dshHistoryOnly = computed(() => dshWorkbenchView.value && !!conv.value?.runtime && !isExecutableAgentHost(conv.value.runtime.host))
const canChange = computed(() => !dshHistoryOnly.value && !!conv.value && !conv.value.archived && !operation.value && !state.sessionBlocked(selected.value))
const queueDrafts = reactive<Record<string, string>>({})
function rememberQueueDraft(id: string, value: string) {
  if (value) queueDrafts[id] = value
  else delete queueDrafts[id]
}
watch(expired, value => { if (value) for (const key of Object.keys(queueDrafts)) delete queueDrafts[key] })
const deliveryOpen = shallowRef(false)
function toggleDelivery() {
  deliveryOpen.value = !deliveryOpen.value
  if (deliveryOpen.value) void nextTick(() => document.getElementById('bot-expected-delivery')?.focus())
}
function revealTurnSummary(event: FocusEvent) {
  if (!(event.target instanceof HTMLElement) || event.target.id !== 'bot-draft') return
  const options = event.target.closest('.bot-live-composer')?.querySelector<HTMLElement>('.bot-draft-options')
  if (options && options.querySelector('.bot-turn-summary')) options.scrollTop = options.scrollHeight
}
const sourceMessage = shallowRef<{ roundId: string; messageId: number }>()
const scopeOpen = shallowRef(false)
const editorPanel = useTemplateRef<HTMLElement>('messageArea')
const messageList = useTemplateRef<HTMLElement>('messageList')
const roundLimit = shallowRef(16)
const roundWindow = useTemplateRef<{ topFor: (id: string) => number | undefined }>('roundWindow')
const jumpRound = shallowRef<string>()
const historyRounds = computed(() => view.value?.rounds.slice(-roundLimit.value) ?? [])
const directSource = computed(() => conversationReady.value && profileOwner.value && view.value && supportsDirect(view.value)
  ? selected.value : '')
const { items: directItems,
  readError: directReadError, refresh: refreshDirect } = useDirectRequests(directSource, state.initialDirect)
type TimelineEntry = BotRound | ChannelAnswer | DirectRequest
const timeline = computed<TimelineEntry[]>(() => {
  const items = historyRounds.value
  if (directSource.value && directItems.value.length) {
    const first = (view.value?.rounds.length ?? 0) > items.length ? items[0]?.createdAt : undefined
    return [...items, ...directItems.value.filter(item => !first || item.createdAt >= first)]
      .sort((a,b) => a.createdAt.localeCompare(b.createdAt))
  }
  const answers = view.value?.channelAnswers
  if (!answers?.length || !channelOwner.value || !channelRoster.canManage || isInvalidatedSession.value) return items
  const earliest = (view.value?.rounds.length ?? 0) > items.length ? items[0]?.createdAt : undefined
  return [...items, ...answers.filter(answer => !earliest || answer.createdAt >= earliest)]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
})
const canSuggestChannelQuery = computed(() => !!editor.value && !editor.value.text && !editor.value.reviewDraft &&
  plainChannelDraft(editor.value) && !active.value && !inputPending.value && !channelProject.value &&
  !hasReceipt.value && canChange.value && canSend.value && !dshReadOnlyView.value)
function suggestChannelQuery(prompt: string) {
  if (canSuggestChannelQuery.value) applyStarterCase(prompt)
}
const sidebarChannelInfo = computed(() => {
  if (!channelRoster.canManage || selected.value !== view.value?.conversation.id) return
  const last = timeline.value.at(-1)
  return last && 'topics' in last ? last : undefined
})
function keepRound(job: TimelineEntry) {
  if ('topics' in job || 'pending' in job) return job === timeline.value.at(-1)
  return hasIntake(job.id) || !terminalJob(job.status) || job.id === routeRound.value || job.id === sourceMessage.value?.roundId ||
    job.id === skillCard.value?.jobId || job.id === view.value?.rounds.at(-1)?.id ||
    inputsByRound.value.get(job.id)?.some(c => ['pending', 'deliveryFailed', 'submitting'].includes(c.status)) === true
}
function estimateRound(job: TimelineEntry, width: number) {
  if ('pending' in job) return 180 + Math.ceil(job.prompt.length / Math.max(20, width / 14)) * 22
  if ('topics' in job) return 142 + job.answer.split('\n').length * 24
  return 260 + Math.ceil((job.bot.prompt?.length ?? 0) / Math.max(20, width / 14)) * 22
}
const historyFeedback = useWorkbenchFeedback()
const autoScroll = useSmoothAutoScroll(editorPanel, messageList, {
  rearmThresholdPx: 8,
  jumpPillThresholdPx: 96,
  showJumpDebounceMs: 150,
  hasLiveUpdates: () => Boolean(active.value),
  instantResize: splitterDragging,
  interactionSelector: '[data-bot-card], .bot-question, .approval-card, .process-group, .bot-reply-progress, .bot-answer-toggle',
  onScrollSettled: ({ atBottom, scrollTop }) => {
    if (selected.value && selected.value === conv.value?.id) {
      if (atBottom) conversationPositions.delete(selected.value)
      else conversationPositions.set(selected.value, { scroll: scrollTop, limit: roundLimit.value })
    }
  },
})
const scrolledAway = autoScroll.showJumpToLatest
const unseenUpdates = autoScroll.unseenUpdates
const latestLabel = computed(() => unseenUpdates.value > 0 ? '有新动态 · 回到最新' : '回到最新')
const mobileVersionWarning=shallowRef('')
provide(boardQuestionKey, shallowRef())
const boardTrip = shallowRef<BoardTrip>()
const mobileBoardTools = shallowRef<HTMLElement | null>(null)
const routeReceipt = computed(() => typeof route.query.receipt === 'string' ? route.query.receipt : '')
const routeRound = computed(() => route.query.round || (routeReceipt.value
  ? view.value?.rounds.find(row => row.requestId === routeReceipt.value)?.id : undefined))
// Returning from a channel task restores its focused link or open record.
// Keep the round visible without replaying the original route's trace dialog.
const returningToChannelTask = computed(() => {
  const saved = window.history.state?.channelTask
  return saved?.path === route.fullPath && saved.conversation === conv.value?.id && saved.owner === conv.value?.ownerId
})
const routeQuestion = computed(() => typeof route.query.question === 'string' ? route.query.question : undefined)
const availability = shallowRef<BotRuntimeStatus>()
const readinessError = shallowRef('')
const refreshRuntime = shallowRef(0)
const checkBusy = shallowRef(false)
const stagedScope = shallowRef<BotCheckout>()
const scopeError = shallowRef('')
const scopeProject = shallowRef('')
const scopeRuntime = shallowRef<BotRuntime>()
const scopePermission = shallowRef<BotPermission | null>(null)
const scopeSandboxMode = shallowRef<PiSandboxMode>('off')
const scopeGuiControl = shallowRef<ConversationGuiControlConfig>(defaultConversationGuiControl())
const scopeFocusModel = shallowRef(false)
const piWizardOpen = shallowRef(false)
const isStalled = computed(() => channelRoster.stalled)
const canManagePi = computed(() => !dshWorkbenchView.value && !isStalled.value)
const canRefreshRuntime = computed(() => !dshReadOnlyView.value && !isStalled.value)
const piNotReadyKind = computed(() =>
  !dshWorkbenchView.value && runtimeHost.value === 'pi' && availability.value?.available === false
    ? classifyPiNotReady(availability.value)
    : 'other'
)
const scopeConfiguration = shallowRef<BotConfiguration>()
const scopeConfigBusy = shallowRef(false)
const scopeRecipient = shallowRef<{ id: string; version: number; optionsRevision: number }>()
const scopeConfigError = shallowRef('')
const scopeVersion = shallowRef<number>()
let scopeBaseline = ''
let scopePermissionVersion: number | undefined
let scopeTrigger: HTMLElement | undefined
let scopeConversationId: string | undefined
const scopeRefresh = shallowRef(0)
const assistantDrafts = reactive<Record<string, AssistantSettings>>({})
const instructionDrafts = reactive<Record<string, { baseline: string; text: string }>>({})
const assistantSection = shallowRef<AssistantSettingSection>('')
const setupGuideOpen = shallowRef(false)
watch(selected, (id, prev) => {
  if (id && id !== prev) setupGuideOpen.value = false
})
const hasActiveAssistants = computed(() => Boolean(catalog.value?.catalog.assistants.some(a => !a.archived)))

let setupFromMenu = false
function focusSetupGuide() {
  const stage = conversationStage.value
  if (!setupGuideOpen.value || !stage) return
  const current = document.activeElement
  if (current !== document.body && current !== stage && !current?.matches('#bot-open-navigation, .bot-nav-head button[aria-label="新建"]')) return
  const back = stage.querySelector<HTMLElement>('[data-setup-back]')
  ;(back ?? stage).focus({ preventScroll: true })
}
function openSetupGuide(event?: MouseEvent) {
  if (dshReadOnlyView.value) return
  setupFromMenu = !event
  setupGuideOpen.value = true
  navOpen.value = false
  void nextTick(focusSetupGuide)
}
async function closeSetupGuide() {
  setupGuideOpen.value = false
  await nextTick()
  const trigger = setupFromMenu
    ? document.querySelector<HTMLElement>('.bot-nav-head button[aria-label="新建"]')
    : conversationStage.value?.querySelector<HTMLElement>('[data-setup-launch]')
  const fallback = document.getElementById('bot-open-navigation')
  ;(trigger?.getClientRects().length ? trigger : fallback)?.focus({ preventScroll: true })
}

async function openAppliedSetupEntity(entity: AppliedSetupEntity) {
  await state.refreshCatalog()
  void refreshOverview()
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
const skillProjectId = computed(() => {
  if (!channelOwner.value) return conv.value?.checkout?.projectId
  return effectiveChannelProject.value === 'no_project' ? undefined : effectiveChannelProject.value
})
const configurationKey = computed(() => {
  if (!conversationReady.value || !recipient.value) return ''
  return JSON.stringify([selected.value, selectedHomeId.value, dshWorkbenchView.value, dshReadOnlyView.value,
    recipient.value.id, recipient.value.version, skillProjectId.value, channelOwner.value?.id, channelOwner.value?.version])
})
const configurationRead = shallowRef<{ key: string; status: 'reading' | 'ready' | 'failed'; data?: BotConfiguration; error?: string }>()
const currentConfigurationRead = computed(() => configurationRead.value?.key === configurationKey.value ? configurationRead.value : undefined)
const settingsConfiguration = computed(() => currentConfigurationRead.value?.data)
const effectiveConfiguration = computed(() => currentConfigurationRead.value?.status === 'ready' ? settingsConfiguration.value : undefined)
const configurationError = computed(() => currentConfigurationRead.value?.error ?? '')
const configurationPending = computed(() => !!configurationKey.value && !configurationError.value && !effectiveConfiguration.value)
const configurationRevision = shallowRef(0)
const skillPickerRevision = shallowRef(0)
const needsProject = computed(() => {
  if (homeWorkspace.value?.homeCount) return false
  const conversation = conv.value
  if (conversation?.unavailableProject) return true
  const checkout = conversation?.checkout
  return checkout ? !catalog.value?.projects.some(project => project.id === checkout.projectId)
    : false
})
const homeWorkspace = shallowRef<BotHomeWorkspace | null>(null)
const homeWorkspaceError = shallowRef('')
const checkingWorkspace = shallowRef(false)
watch([() => conv.value?.id, () => conv.value?.version, () => active.value?.status, selectedHomeId, scopeOpen, configurationRevision, scopeRefresh],
  ([id], [previousId], cleanup) => {
    if (id !== previousId) homeWorkspace.value = null
    homeWorkspaceError.value = ''
    checkingWorkspace.value = false
    if (!id || dshReadOnlyView.value || channelOwner.value) {
      homeWorkspace.value = null
      return
    }
    checkingWorkspace.value = true
    const controller = new AbortController()
    cleanup(() => controller.abort())
    void getBotHomeWorkspace(id, selectedHomeId.value, controller.signal).then(workspace => {
      if (!controller.signal.aborted) homeWorkspace.value = workspace
    }).catch(cause => {
      if (!controller.signal.aborted) {
        homeWorkspace.value = null
        homeWorkspaceError.value = errorMessage(cause)
      }
    }).finally(() => { if (!controller.signal.aborted) checkingWorkspace.value = false })
  }, { immediate: true })
const unknownChannelLimit = computed(() => !!channelOwner.value && !!conv.value?.permission &&
  conv.value.permission !== 'fullAccess' && !conv.value.channelPermissionSource)
const channelReadOnlyReason = computed(() => {
  const settings = channelOwner.value?.settings
  if (!settings) return ''
  if (recipientUnassigned.value) return '工程未分配 · 只读'
  if (topicPreviewOnly(editor.value?.text ?? '')) return '话题预览 · 只读'
  const bot = recipient.value
  if (effectiveChannelProject.value === 'no_project') return '仅本次材料 · 只读'
  const assignment = channelRoster.capabilities.find(m => m.assistantId === bot?.id)
  if (channelProject.value && effectiveChannelProject.value !== assignment?.projectId) return '临时工程只读'
  return ''
})
const channelScopeLabel = computed(() => {
  if (recipientUnassigned.value) return '工程未分配 · 仅本次材料，只读'
  if (effectiveChannelProject.value === 'no_project') return '仅本次材料 · 只读'
  const project = catalog.value?.projects.find(p => p.id === effectiveChannelProject.value)
  if (!project) return '工程已失效，请核对'
  const access = channelReadOnlyReason.value || (effectiveConfiguration.value?.scope.reason
    ? '访问关闭' : botPermissionLabels[activeContinuationPermission()])
  return '本次工程 · ' + project.name + ' · ' + access
})
const accessSummary = computed(() => {
  if (channelOwner.value) {
    const project = catalog.value?.projects.find(p => p.id === effectiveChannelProject.value)?.name ?? conv.value?.checkout?.name
    const mode = conversationPermission(conv.value?.permission, channelPermission(channelOwner.value.settings))
    return [project || '仅材料', conv.value?.permission ? '本话题' : '跟随频道', botPermissionLabels[mode]].join(' · ')
  }
  if (homeWorkspace.value?.homeCount === 1) {
    const workspace = homeWorkspace.value
    const home = workspace.homes[0]!
    const available = home.members.flatMap(member => member.choices.filter(usableChoice))
    const count = available.length
    const unavailable = home.members.length - count
    const limited = available.some(choice => choice.permission !== workspace.permission || choice.scope === 'selected')
    const permission = limited ? '按工程授权' : botPermissionLabels[workspace.permission]
    if (workspace.homeUnavailable) return '仅 ' + home.name + ' · ' + (count ? permission : '访问关闭') + ' · Home 待核对'
    return [home.localOnly ? home.name : home.name + ' Home', count + ' 个工程',
      unavailable ? unavailable + ' 个待核对' : null, count ? permission : null].filter(Boolean).join(' · ')
  }
  if (homeWorkspace.value?.homeCount) return 'Home 待选择'
  if (homeWorkspaceError.value) return 'Home 范围待核对'

  if (conv.value?.unavailableProject) return conv.value.unavailableProject.name + ' · 项目不可用'
  if (!conv.value?.checkout) return channelOwner.value ? '仅本次材料 · 只读' : '独立只读讨论'
  if (needsProject.value) return conv.value.checkout.name + ' · 项目不可用'
  const limit = effectiveConfiguration.value && activeContinuationPermission()
  return conv.value.checkout.name + ' · ' + (limit === 'readOnly' ? '只读' : limit ? botPermissionLabels[limit] : '待核对')
})
const { editorFor, resetEditor, creationEditor, restore: restoreChannelField } = useChannelEditor(wideSettings)
const channelDrafts = reactive<Record<string, ChannelSettings>>({})
const channelProjectDialog = shallowRef(false)
const topicAtProjectEdit = new Map<string, string>()
const projectBasis = computed(() => JSON.stringify([conv.value?.id, conv.value?.checkout?.identity, conv.value?.checkout?.projectId,
  conv.value?.unavailableProject, channelOwner.value?.topicProjectId]))
watch(() => channelOwner.value && channelDrafts[channelOwner.value.id]?.mainProjectId, project => {
  const owner = channelOwner.value?.id
  if (!owner) return
  if (project === undefined) topicAtProjectEdit.delete(owner)
  else if (!topicAtProjectEdit.has(owner)) topicAtProjectEdit.set(owner, projectBasis.value)
}, { flush: 'sync' })
const channelProjectLock = computed(() => {
  if (!channelRoster.canManage || conv.value?.archived || conv.value?.id !== channelOwner.value?.currentId) return '请在当前可管理的话题中调整项目。'
  if (conv.value?.checkout && view.value?.rounds.length) return '话题已有任务，换项目请新建话题。'
  return ''
})
const channelDraftBase = reactive(new Map<string, { version: number; saved: string }>())
const staleChannelDraft = computed(() => {
  const channel = channelOwner.value
  return channel && channelDraftBase.get(channel.id)?.version !== (channel.version ?? 0)
})
function channelSnapshot(channel: Channel) {
  const settings = structuredClone(toRaw(channel.settings))
  const draft = { ...settings, recentWorkEnabled: settings.recentWorkEnabled !== false, memberDuties: { ...settings.memberDuties } }
  channelDraftBase.set(channel.id, { version: channel.version ?? 0, saved: JSON.stringify(draft) })
  return draft
}
function loadChannelDraft(channel: Channel) {
  channelDrafts[channel.id] = channelSnapshot(channel)
  topicAtProjectEdit.delete(channel.id)
  resetEditor(channel.id)
  settingsNotice.value = ''
}
const creation = useBotCreation()
const { assistantForm, channelForm, active: creationKind, receipt: creationReceipt, nested: nestedCreation,
  busy: creationBusy, error: creationError, sourceId: creationSource, profilePreview, previewError: profilePreviewError } = creation
const copyPreview = shallowRef<BotConfiguration>()
const copyError = shallowRef('')
const copyRefresh = shallowRef(0)
const archiveTarget = shallowRef<{ id: string; name: string; archived: boolean }>()
const archiveImpact = shallowRef<BotArchiveImpact>()
const deleteTarget = shallowRef<BotDeleteTarget>()
const deleteCleanupDelegations = shallowRef(false)
const deleteError = shallowRef('')
const deleteNeedsReconnect = computed(() => {
  if (deleteTarget.value?.kind === 'session') return catalog.value?.capabilities?.deleteArchivedConversation !== true
  if (deleteTarget.value?.kind === 'channel') return catalog.value?.capabilities?.deleteArchivedChannel !== true
  return false
})
const deleteKindLabel = computed(() => deleteTarget.value?.kind === 'session' ? '话题'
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
let formTrigger: HTMLElement | undefined
const cleanupOpen = shallowRef(false)
const assistantSelection = shallowRef<string[]>()
const cleanupIds = shallowRef<string[]>()
const sessionActionError = shallowRef('')
const formError = shallowRef('')
const settingsNotice = shallowRef('')
type FormKind = 'assistant' | 'channel' | 'folder' | 'delete-folder' | 'move' | 'rename' | 'new-dialogue' | 'archive'
const form = shallowRef<FormKind | undefined>(creationKind.value)
const channelProjects = useCreationProjects(() => form.value !== 'channel' ? [] :
  [{ id: channelForm.value.mainProjectId, label: '主工程' }, ...channelForm.value.memberIds.map(member => ({
    id: channelForm.value.memberProjects?.[member],
    label: catalog.value?.catalog.assistants.find(item => item.id === member)?.settings.name ?? '频道成员',
  }))], () => JSON.stringify(channelForm.value), { confirmGit: true })
watch(creationKind, kind => { if (kind || form.value === 'assistant' || form.value === 'channel') form.value = kind })
watch([creationKind, catalog], ([kind, source]) => {
  if (kind !== 'assistant' || !source || creationReceipt.value || isBotAvatar(assistantForm.value.avatar)) return
  const origin = creationSource.value ? assistantsById.value.get(creationSource.value)?.settings.avatar : undefined
  assistantForm.value.avatar = chooseBotAvatar(occupiedAvatars.value, String(Math.random()), origin)
}, { immediate: true })
const titles: Record<FormKind, string> = {
  assistant: '新建助手', channel: '新建频道', folder: '文件夹', 'delete-folder': '删除文件夹',
  move: '移动到文件夹', rename: '重命名话题', 'new-dialogue': '新建话题', archive: '归档与恢复'
}
const formDescriptions: Partial<Record<FormKind, string>> = {
  folder: '用于归类助手与频道，便于按项目或主题管理。',
  move: '选择要将当前项归入的文件夹。',
}
const { displayed: shownForm, release: releaseForm } = useDialogSnapshot(() => form.value)
const compactForm = computed(() => !!shownForm.value && ['rename', 'folder', 'delete-folder', 'move', 'new-dialogue'].includes(shownForm.value))
const formIcons: Partial<Record<FormKind, unknown>> = {
  rename: PencilLine,
  folder: Folder,
  'delete-folder': Trash2,
  move: FolderInput,
  'new-dialogue': MessageSquarePlus,
}
const members = computed(() => {
  const ids = selectedOwner.value.channel?.settings.memberIds
  return ids ? catalog.value?.catalog.assistants.filter(item => ids.includes(item.id)) ?? [] : []
})
const roster = computed(() => {
  const settings = channelOwner.value?.settings
  if (!settings) return []
  return settings.memberIds.map(id => {
    const bot = assistantsById.value.get(id)
    const capability = channelRoster.capabilities.find(m => m.assistantId === id)
    const project = settings.memberProjects?.[id]
    const unassigned = settings.unassignedMemberIds?.includes(id)
    const peers = members.value
    const title = bot?.settings.title !== bot?.settings.name ? bot?.settings.title : ''
    const coordinator = (settings.coordinatorId ?? settings.defaultAssistantId) === id
    return {
      permission: capability?.blocked || (unassigned || !capability ? '只读' : botPermissionLabels[capability.permission]),
      project: unassigned ? '未分配' : capability?.projectName ||
        (project ? catalog.value?.projects.find(p => p.id === project)?.name || '工程不可用' :
          capability?.projectSource === 'materials' ? '仅材料' : channelProjectLabel.value),
      unavailable: !bot || bot.archived || !!capability?.blocked,
      id, name: bot ? (peers.some(p => p.id !== bot.id && p.settings.name === bot.settings.name)
        ? assistantLabel(bot, peers) : bot.settings.name) : '成员不可用', avatar: bot?.settings.avatar,
      duty: settings.memberDuties?.[id] || title || (bot && botProfiles[bot.settings.profile]?.description) || '频道成员',
      answers: settings.defaultAssistantId === id,
      coordinator, dedicated: coordinator && settings.coordinationOnlyIds?.includes(id),
    }
  })
})
const channelMain = computed(() => {
  const channel = channelOwner.value
  const topic = conv.value
  if (!channel || !topic || topic.archived || topic.unavailableProject || channel.currentId !== topic.id) return
  const id = topic.checkout?.projectId ?? channel.topicProjectId ?? channel.creationProjectId
  return id && catalog.value?.projects.find(project => project.id === id) || undefined
})
const reuseChannelMain = shallowRef(false)
const newTopicSource = shallowRef<{ id: string; version: number; mainId?: string }>()
const channelProjectLabel = computed(() => conv.value?.checkout?.projectId
  ? catalog.value?.projects.find(project => project.id === conv.value?.checkout?.projectId)?.name ?? '工程待核对'
  : channelMain.value ? channelMain.value.name + ' · 话题未绑定' : '暂未绑定工程')
const composerAssistants = computed(() => channelOwner.value
  ? members.value.filter(item => !item.archived)
  : (catalog.value?.catalog.assistants ?? []).filter(item => !item.archived && item.id !== profileOwner.value?.id))
const headerTitle = computed(() => isOverview.value ? 'Bot 总览'
  : ((selectedOwner.value.channel ?? selectedOwner.value.assistant)?.settings.name ?? 'Bot 工作区'))
const overviewTooltip = computed(() => {
  const total = overviewTotalAttention.value
  if (total === null) return '总览，待办数未知'
  return total ? `总览，待办 ${total} 项` : '总览'
})
const ownerConversations = computed(() => {
  const ownerId = selectedSummary.value?.ownerId
  if (!ownerId || !catalog.value) return []
  return catalog.value.conversations.filter(item => item.ownerId === ownerId)
})
const headerSubtitle = computed(() => {
  if (isOverview.value) {
    if (overviewTotalAttention.value === null) return '待办数未知'
    return `总览待办 ${overviewTotalAttention.value} 项` + (overviewStale.value ? ' · 待更新' : '')
  }
  const conversation = selectedSummary.value
  if (!conversation) return ''
  if (selectedOwner.value.channel) {
    return [
      `${members.value.length} 位成员`,
      conversation.archived ? '正在查看历史话题' : '',
    ].filter(Boolean).join(' · ')
  }
  const roleTitle = selectedOwner.value.assistant?.settings.title ?? ''
  return [roleTitle, conversation.archived ? '已归档话题' : ''].filter(Boolean).join(' · ')
})
const histories = computed(() => catalog.value?.conversations.filter(item => item.ownerId === conv.value?.ownerId && item.archived) ?? [])
const runtimeHost = computed(() => runtime.value?.host ?? defaultBotHost())
const runtimeLabel = computed(() => agentHostLabels[runtimeHost.value])
const effectiveModel = computed(() => runtime.value?.model)
const needsExplicitModel = computed(() => !dshWorkbenchView.value && (!channelOwner.value || !!recipient.value) && runtimeHost.value === 'pi' && !effectiveModel.value)
const runtimeState = computed(() => {
  if (dshReadOnlyView.value) return { state: 'readonly', label: '只读会话' }
  if (readinessError.value) return { state: 'error', label: '核对失败' }
  if (!availability.value) return { state: 'checking', label: '核对中' }
  if (!availability.value.available) return { state: 'error', label: '宿主不可用' }
  if (needsExplicitModel.value) return { state: 'warning', label: '待选模型' }
  return { state: 'ready', label: '已就绪' }
})
const runtimeModelLabel = computed(() => {
  if (runtimeHost.value === 'dsh' && !effectiveModel.value) return availability.value?.model?.id ?? '默认模型'
  return runtime.value ? botModelLabel(runtime.value) : '未选择模型'
})

// --- Multimodal Draft Images (Paste / Drag / Picker 3-in-1 + Pre-Dispatch Vision Guard) ---
const imageFileInput = useTemplateRef<HTMLInputElement>('imageFileInput')
const pendingImagesByConv = reactive<Record<string, ComposerPendingImage[]>>({})
const localPreviewUrls = reactive<Record<string, string>>({})
const imageUploadNotice = shallowRef('')
const dragDepth = shallowRef(0)
const isDraggingImages = computed(() => dragDepth.value > 0)

const ALLOWED_UPLOAD_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'])
const ALLOWED_UPLOAD_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i

const currentReadyImages = computed<UserImageAttachment[]>(() => editor.value?.images ?? [])
const currentPendingImages = computed<ComposerPendingImage[]>(() =>
  selected.value ? (pendingImagesByConv[draftKey.value] ?? []) : [],
)
const hasPendingUploads = computed(() =>
  currentPendingImages.value.some(item => item.status === 'uploading'),
)
const hasFailedUploads = computed(() =>
  currentPendingImages.value.some(item => item.status === 'error'),
)
const totalDraftImageCount = computed(() =>
  currentReadyImages.value.length + currentPendingImages.value.length,
)

const effectiveModelVision = computed<'supported' | 'text_only' | 'unknown'>(() => {
  const model = availability.value?.model ?? effectiveModel.value
  if (!model) return 'unknown'
  if (model.vision === 'supported' || model.vision === 'text_only' || model.vision === 'unknown') {
    return model.vision
  }
  if (Array.isArray(model.input)) {
    return model.input.includes('image') ? 'supported' : 'text_only'
  }
  return 'unknown'
})

const hostSupportsUserImages = computed(() => {
  if (dshWorkbenchView.value || runtimeHost.value !== 'pi') return false
  if (availability.value?.supportsUserImages === false) return false
  return true
})

const imageDispatchBlock = computed<null | {
  kind: 'host_unsupported' | 'model_text_only'
  message: string
}>(() => {
  if (totalDraftImageCount.value === 0) return null
  if (!hostSupportsUserImages.value) {
    return {
      kind: 'host_unsupported',
      message: availability.value?.userImagesBlockedReason
        || `当前宿主（${runtimeLabel.value}）暂不支持用户图片输入，已保留草稿与图片。`,
    }
  }
  if (availability.value?.available && !needsExplicitModel.value && effectiveModelVision.value === 'text_only') {
    return {
      kind: 'model_text_only',
      message: `当前模型（${runtimeModelLabel.value}）不支持图片输入，已保留草稿与图片。`,
    }
  }
  return null
})

const visionCapabilityBadge = computed<{ label: string; tone: 'supported' | 'text_only' | 'unknown' } | null>(() => {
  if (!availability.value?.available || needsExplicitModel.value || !hostSupportsUserImages.value) return null
  if (effectiveModelVision.value === 'supported') return { label: '支持视觉', tone: 'supported' }
  if (effectiveModelVision.value === 'text_only') return { label: '仅文本', tone: 'text_only' }
  return { label: '视觉未标注', tone: 'unknown' }
})

const inheritedLegacyScope = computed(() => !!conv.value?.runtime && !isExecutableAgentHost(conv.value.runtime.host) &&
  Boolean(conv.value.branchSource || conv.value.branchHistory?.length || conv.value.handoffSource || conv.value.handoffSummary))
const canSwitchVisionModelInCurrentConv = computed(() => !inheritedLegacyScope.value &&
  !channelOwner.value && (!view.value?.rounds.length || (conv.value?.runtime?.host === 'pi' && !conv.value.runtime.model)),
)

function ensurePendingList(convId: string): ComposerPendingImage[] {
  if (!pendingImagesByConv[convId]) pendingImagesByConv[convId] = []
  return pendingImagesByConv[convId]!
}

function revokePreviewUrl(url?: string) {
  if (url && url.startsWith('blob:')) {
    try { URL.revokeObjectURL(url) } catch { /* ignore */ }
  }
}

function triggerImagePicker() {
  if (!canEditMaterials.value || dshReadOnlyView.value || isInvalidatedSession.value || Boolean(optimisticRound.value)) return
  imageFileInput.value?.click()
}

function onImageFilePicked(event: Event) {
  const input = event.target as HTMLInputElement | null
  const files = input?.files ? Array.from(input.files) : []
  if (input) input.value = ''
  if (files.length) void handleAddImageFiles(files)
}

function isSupportedImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase()
  if (mime === 'image/svg+xml' || /\.svg$/i.test(file.name)) return false
  if (ALLOWED_UPLOAD_MIME_SET.has(mime)) return true
  return !mime && ALLOWED_UPLOAD_EXT_RE.test(file.name)
}

async function uploadPendingEntry(convId: string, entry: ComposerPendingImage) {
  const key = draftKey.value
  const sourceMatterId = ''
  entry.status = 'uploading'
  entry.error = undefined
  try {
    const attachment = await uploadBotDraftImage(convId, entry.file)
    const list = pendingImagesByConv[key]
    if (list) {
      const idx = list.findIndex(item => item.localId === entry.localId)
      if (idx === -1) {
        // User already removed while uploading; delete orphan immediately.
        void deleteBotDraftImage(convId, attachment.mediaId).catch(() => {})
        revokePreviewUrl(entry.previewUrl)
        return
      }
      list.splice(idx, 1)
    }
    localPreviewUrls[attachment.mediaId] = entry.previewUrl
    state.appendDraftImage(convId, attachment, BOT_MAX_USER_IMAGES_PER_TURN, sourceMatterId)
  } catch (cause) {
    entry.status = 'error'
    entry.error = errorMessage(cause)
  }
}

async function handleAddImageFiles(files: File[]) {
  const convId = selected.value
  if (!convId || !conv.value || conv.value.archived || hasReceipt.value || dshReadOnlyView.value || isInvalidatedSession.value || !canEditMaterials.value) {
    return
  }
  if (dshWorkbenchView.value) {
    imageUploadNotice.value = '当前 DSH 助手仅支持文本，图片未上传。'
    return
  }
  imageUploadNotice.value = ''
  const pendingList = ensurePendingList(draftKey.value)
  const existingCount = (editor.value?.images?.length ?? 0) + pendingList.length
  let remainingSlots = BOT_MAX_USER_IMAGES_PER_TURN - existingCount
  const rejectedMessages: string[] = []

  for (const file of files) {
    if (!isSupportedImageFile(file)) {
      const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)
      rejectedMessages.push(
        isSvg
          ? `已忽略 ${file.name}：不支持上传 SVG，可放入工作区后通过相对路径引用。`
          : `已忽略 ${file.name || '不支持的文件'}：仅支持 PNG、JPEG、WebP、GIF 图片。`,
      )
      continue
    }
    if (file.size <= 0) {
      rejectedMessages.push(`已忽略 ${file.name || '空图片'}：文件内容为空。`)
      continue
    }
    if (file.size > BOT_MAX_USER_IMAGE_BYTES) {
      rejectedMessages.push(`已忽略 ${file.name}：单张图片超过 10 MiB 上限。`)
      continue
    }
    if (remainingSlots <= 0) {
      rejectedMessages.push(`单轮最多附带 ${BOT_MAX_USER_IMAGES_PER_TURN} 张图片，超出部分已忽略。`)
      break
    }
    remainingSlots -= 1
    const localId = crypto.randomUUID()
    const previewUrl = URL.createObjectURL(file)
    const entry: ComposerPendingImage = reactive({
      localId,
      file,
      fileName: file.name || `image-${Date.now()}.png`,
      mime: file.type || 'image/png',
      bytes: file.size,
      previewUrl,
      status: 'uploading',
    })
    pendingList.push(entry)
    void uploadPendingEntry(convId, entry)
  }

  if (rejectedMessages.length) {
    imageUploadNotice.value = rejectedMessages[0]!
  }
}

function handleRemoveReadyImage(mediaId: string) {
  if (hasReceipt.value) return
  const convId = selected.value
  if (!convId || !editor.value) return
  const next = (editor.value.images ?? []).filter(item => item.mediaId !== mediaId)
  state.changeTaskDetails({ images: next })
  revokePreviewUrl(localPreviewUrls[mediaId])
  delete localPreviewUrls[mediaId]
  void deleteBotDraftImage(convId, mediaId).catch(() => {})
}

function handleRemovePendingImage(localId: string) {
  const convId = selected.value
  if (!convId) return
  const list = pendingImagesByConv[draftKey.value]
  if (!list) return
  const idx = list.findIndex(item => item.localId === localId)
  if (idx >= 0) {
    const [removed] = list.splice(idx, 1)
    if (removed) revokePreviewUrl(removed.previewUrl)
  }
}

function handleRetryPendingImage(localId: string) {
  const convId = selected.value
  if (!convId) return
  const entry = pendingImagesByConv[draftKey.value]?.find(item => item.localId === localId)
  if (entry && entry.status === 'error') {
    void uploadPendingEntry(convId, entry)
  }
}

function clearAllDraftImages() {
  const convId = selected.value
  if (!convId) return
  const ready = [...(editor.value?.images ?? [])]
  const pending = [...(pendingImagesByConv[draftKey.value] ?? [])]
  if (pendingImagesByConv[draftKey.value]) pendingImagesByConv[draftKey.value] = []
  for (const item of pending) revokePreviewUrl(item.previewUrl)
  for (const img of ready) {
    revokePreviewUrl(localPreviewUrls[img.mediaId])
    delete localPreviewUrls[img.mediaId]
    void deleteBotDraftImage(convId, img.mediaId).catch(() => {})
  }
  if (editor.value && ready.length) {
    state.changeTaskDetails({ images: [] })
  }
  imageUploadNotice.value = ''
}

function onComposerDragEnter(event: DragEvent) {
  if (!event.dataTransfer?.types?.includes('Files')) return
  if (!canEditMaterials.value || dshWorkbenchView.value || isInvalidatedSession.value) return
  event.preventDefault()
  dragDepth.value += 1
}

function onComposerDragOver(event: DragEvent) {
  if (!event.dataTransfer?.types?.includes('Files')) return
  if (!canEditMaterials.value || dshWorkbenchView.value || isInvalidatedSession.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onComposerDragLeave(event: DragEvent) {
  if (!event.dataTransfer?.types?.includes('Files')) return
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onComposerDrop(event: DragEvent) {
  dragDepth.value = 0
  if (!event.dataTransfer?.files?.length) return
  event.preventDefault()
  void handleAddImageFiles(Array.from(event.dataTransfer.files))
}

onBeforeUnmount(() => {
  for (const url of Object.values(localPreviewUrls)) revokePreviewUrl(url)
  for (const list of Object.values(pendingImagesByConv)) {
    for (const item of list) revokePreviewUrl(item.previewUrl)
  }
})
const settingsOwner = computed(() => {
  const owner = selectedOwner.value.channel ?? selectedOwner.value.assistant
  return owner && !owner.archived ? owner : undefined
})
const topbarReady = shallowRef(false)
const quickModelBusy = shallowRef(false)
const quickModelError = shallowRef('')
const boundBotProject = computed(() => {
  const checkout = conv.value?.checkout
  if (checkout?.path) return { name: checkout.name, rootPath: checkout.path }
  const projects = catalog.value?.projects ?? []
  const boundId = effectiveConfiguration.value?.options.projectBinding?.projectId
  if (boundId) {
    const found = projects.find(project => project.id === boundId)
    if (found?.rootPath) return { name: found.name, rootPath: found.rootPath }
  }
  return undefined
})
async function handleQuickModelSelect(nextModel: PiModel | null) {
  const bot = profileOwner.value
  if (!bot || bot.archived || dshReadOnlyView.value || quickModelBusy.value) return
  quickModelBusy.value = true
  quickModelError.value = ''
  try {
    const nextSettings: AssistantSettings = {
      ...bot.settings,
      runtime: { host: bot.settings.runtime.host, model: nextModel },
    }
    const ok = await state.changeCatalog({
      action: 'saveAssistant',
      id: bot.id,
      settings: nextSettings,
      preserveInstruction: true,
    })
    if (ok) {
      if (assistantDrafts[bot.id]) {
        assistantDrafts[bot.id] = {
          ...assistantDrafts[bot.id]!,
          runtime: { host: assistantDrafts[bot.id]!.runtime.host, model: nextModel },
        }
      }
    } else {
      quickModelError.value = catalogError.value || '无法保存模型设置。'
    }
  } finally {
    quickModelBusy.value = false
  }
}
function openBasicModelSettings() {
  assistantSection.value = 'basic'
  if (rightPaneMode.value !== 'settings') toggleSettingsPane(true)
}
onMounted(() => {
  topbarReady.value = Boolean(document.getElementById('workbench-topbar-center'))
})
const settingsAssistant = computed(() => {
  const bot = selectedOwner.value.assistant
  return bot && !bot.archived && !expired.value ? bot : undefined
})
const settingsLabel = computed(() => selectedOwner.value.channel ? '频道设置' : '助手设置')
const settingTitle = computed(() => settingsOwner.value ? settingsLabel.value + ' · ' + settingsOwner.value.settings.name : '话题设置')
const settingsPaneAvailable = computed(() => hasSettingsOwner.value || (!!selected.value && !selectedSummary.value && !expired.value))

watch(selected, (id) => {
  roundLimit.value = conversationPositions.get(id)?.limit ?? 16
  settingsNotice.value = ''
  channelProjectDialog.value = false
  sessionActionError.value = ''
  navOpen.value = false
  assistantSection.value = ''
  deliveryOpen.value = false
  sourceMessage.value = undefined
  jumpRound.value = undefined
}, { immediate: true })
watch(wideNav, (nav) => {
  if (nav) navOpen.value = false
})
watch([settingsAssistant, channelOwner], ([bot, channel]) => {
  if (bot && !assistantDrafts[bot.id]) {
    assistantDrafts[bot.id] = { ...bot.settings, runtime: { ...bot.settings.runtime } }
    preferenceDrafts[bot.id] = {}
  }
  if (!channel) return
  const draft = channelDrafts[channel.id]
  const prior = channelDraftBase.get(channel.id)
  if (!draft || (prior?.version !== (channel.version ?? 0) && prior?.saved === JSON.stringify(draft)))
    loadChannelDraft(channel)
}, { immediate: true })
// Watch primitive values. A shallow ref in this source array would force a
// reload on every draft save that replaces view without changing the last status.
watch([configurationKey, () => view.value?.rounds.at(-1)?.status, () => configurationRevision.value, () => skillPickerRevision.value], ([key], _, cleanup) => {
  const assistant = recipient.value?.id
  if (!key || !assistant) {
    configurationRead.value = undefined
    return
  }
  const project = skillProjectId.value
  const channel = channelOwner.value?.id
  const previous = currentConfigurationRead.value?.data
  configurationRead.value = { key, status: 'reading', data: previous }
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const current = () => !controller.signal.aborted && configurationKey.value === key
  void getBotConfiguration(assistant, project, undefined, controller.signal, !!channel, true, channel)
    .then(data => { if (current()) configurationRead.value = { key, status: 'ready', data } })
    .catch(cause => {
      if (!current()) return
      const unavailable = cause instanceof ApiError && [401, 403, 404, 410].includes(cause.status)
      configurationRead.value = { key, status: 'failed', data: unavailable ? undefined : previous, error: errorMessage(cause) }
      if (unavailable) assistantSection.value = ''
    })
}, { immediate: true })
let checkingRecipient: Promise<void> | undefined
watch([runtimeHost, () => effectiveModel.value?.provider, () => effectiveModel.value?.id,
  () => !dshReadOnlyView.value && !!recipient.value && !!conv.value && !conv.value.archived, () => refreshRuntime.value], ([host, provider, model, enabled, attempt], _, cleanup) => {
  availability.value = undefined
  readinessError.value = ''
  checkingRecipient = undefined
  if (!enabled) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  checkingRecipient = getBotRuntime({ host, model: provider !== undefined && model !== undefined ? { provider, id: model } : null }, controller.signal, attempt > 0).then(result => {
    if (!controller.signal.aborted) availability.value = result
  }).catch(cause => {
    if (!controller.signal.aborted) readinessError.value = errorMessage(cause)
  })
}, { immediate: true })
function returnToLatest(event: MouseEvent) {
  scrollToLatest()
  if (event.detail === 0) void nextTick(() => document.getElementById('bot-draft')?.focus({ preventScroll: true }))
}
function scrollToLatest(instant = false) {
  jumpRound.value = undefined
  autoScroll.scrollToLatest({ instant })
}
const loadingHistory = shallowRef(false)
async function loadEarlier() {
  const list = messageList.value
  if (!list || loadingHistory.value) return
  const first = list.querySelector<HTMLElement>('.bot-round')
  if (first) autoScroll.pin(first)
  const target = Math.min(view.value?.rounds.length ?? 0, roundLimit.value + 16)
  loadingHistory.value = true
  try {
    while (list === messageList.value && roundLimit.value < target) {
      await new Promise(requestAnimationFrame)
      if (list !== messageList.value) break
      roundLimit.value = Math.min(target, roundLimit.value + 2)
    }
  } finally {
    loadingHistory.value = false
  }
}
function messageOffset(panel: HTMLElement, card: HTMLElement, top = 16) {
  return Math.max(0, panel.scrollTop + layoutRect(card).top - layoutRect(panel).top - top)
}
function timelineRows(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLElement>(':scope > .bot-window > [data-window-id]'))
}
// Anchor the visible paragraph inside a long, virtualized round when type reflows.
watch(reading, async () => {
  const panel = editorPanel.value
  const list = messageList.value
  if (!panel || !list || autoScroll.following.value) return
  const top = layoutRect(panel).top
  const row = timelineRows(list).find(node => layoutRect(node).bottom > top)
  if (!row) return
  const anchor = Array.from(row.querySelectorAll<HTMLElement>('.bot-user, .bot-round-meta, .source-markdown :is(p,li,h1,h2,h3,tr,pre), .bot-round-footer'))
    .find(node => layoutRect(node).bottom > top) ?? row
  const offset = layoutRect(anchor).top
  await nextTick()
  if (panel === editorPanel.value && list.contains(anchor) && !autoScroll.following.value)
    panel.scrollTop += layoutRect(anchor).top - offset
})
// Capture once, while the departing DOM is still mounted. Earlier virtual
// rows may have different heights by the time this conversation is reopened.
watch(selected, (_, previous) => {
  const saved = conversationPositions.get(previous)
  const panel = editorPanel.value
  const list = messageList.value
  if (!saved || saved.messageId || !panel || !list || autoScroll.following.value) return
  const top = layoutRect(panel).top
  const row = timelineRows(list).find(node => layoutRect(node).bottom > top)
  if (row?.dataset.windowId) saved.row = { id: row.dataset.windowId, top: layoutRect(row).top - top }
}, { flush: 'sync' })
async function jumpToMessage(id: string) {
  const panel = editorPanel.value
  const conversation = conv.value?.id
  const rounds = view.value?.rounds ?? []
  const index = rounds.findIndex(row => row.id === id)
  if (!panel || !conversation || index < 0) return
  autoScroll.setFollowing(false)
  jumpRound.value = id
  roundLimit.value = Math.max(roundLimit.value, rounds.length - index)
  await nextTick()
  const card = document.getElementById('bot-round-' + id)
  if (!card || !panel.contains(card) || conversation !== conv.value?.id) return
  const offset = messageOffset(panel, card)
  if (offset >= panel.scrollHeight - panel.clientHeight - 1) scrollToLatest(true)
  else {
    autoScroll.detachToPosition(offset)
    autoScroll.pin(card)
    conversationPositions.set(conversation, { scroll: panel.scrollTop, limit: roundLimit.value, messageId: id })
  }
  historyFeedback.reveal(card.querySelector('.bot-user p'), card.querySelector('.bot-user'))
}
watch([() => conv.value?.id, routeRound, routeReceipt], async ([id, round, receipt], _, cleanup) => {
  let cancelled = false
  let observed: ResizeObserver | undefined
  const controller = new AbortController()
  function cancelRestore() {
    cancelled = true
    observed?.disconnect()
    controller.abort()
  }
  cleanup(cancelRestore)
  if (!id) return
  if (typeof round === 'string') {
    const rounds = view.value?.rounds ?? []
    const index = rounds.findIndex(row => row.id === round)
    if (index >= 0) roundLimit.value = Math.max(roundLimit.value, rounds.length - index)
  }
  const saved = conversationPositions.get(id)
  jumpRound.value = typeof round === 'string' ? round : saved?.messageId ?? saved?.row?.id
  autoScroll.setFollowing(!round && !receipt && !saved)
  autoScroll.resetUnseen()
  await nextTick()
  if (cancelled || id !== conv.value?.id) return
  if (typeof round === 'string') {
    const card = document.getElementById('bot-round-' + round)
    if(card && route.query.resultVersion && !dshWorkbenchView.value) {
      void apiRequest('/api/bots/'+encodeURIComponent(id)+'/rounds/'+encodeURIComponent(round)+'/opened', {
        body:{version:route.query.resultVersion,project:route.query.project||'',matter:route.query.matter||''},
      }).catch(()=>{ mobileVersionWarning.value='原话题或成果版本已变化，请核对最新记录。' })
    }
    const status = card?.querySelector<HTMLElement>('[data-bot-round-result]')
    const locator = route.query.record === 'stop' ? document.getElementById('bot-origin-stop') ?? status
      : route.query.record === 'interrupted' ? status : card
    const target = locator ?? document.getElementById('bot-origin-unavailable')
    if (!returningToChannelTask.value && (!routeQuestion.value || !card?.contains(document.activeElement))) {
      target?.scrollIntoView({ block: 'center' })
      target?.focus({ preventScroll: true })
    }
  } else if (receipt) {
    document.getElementById('bot-origin-receipt')?.focus()
  } else if (saved && !cancelled) {
    const panel = editorPanel.value
    const list = messageList.value
    if (!panel || !list) return
    // Earlier replies finish rendering asynchronously. Keep the chosen message
    // in place until the reader interacts with the history rail or the viewport.
    const anchor = saved.messageId ? document.getElementById('bot-round-' + saved.messageId)
      : saved.row && timelineRows(list).find(node => node.dataset.windowId === saved.row?.id)
    const restore = () => {
      if (cancelled || autoScroll.following.value) return cancelRestore()
      if (anchor && list.contains(anchor)) {
        const offset = messageOffset(panel, anchor, saved.row?.top)
        if (Math.abs(panel.scrollTop - offset) > 1) autoScroll.detachToPosition(offset)
        return
      }
      autoScroll.detachToPosition(saved.scroll)
      if (panel.scrollHeight - panel.clientHeight >= saved.scroll - 1) cancelRestore()
    }
    const shell = panel.parentElement ?? panel
    for (const name of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
      shell.addEventListener(name, cancelRestore, { passive: true, signal: controller.signal })
    }
    observed = new ResizeObserver(restore)
    observed.observe(list)
    restore()
  } else if (!cancelled) scrollToLatest(true)
})

function showForm(kind: FormKind) {
  if (kind === 'new-dialogue') {
    const current = conv.value
    newTopicSource.value = current && { id: current.id, version: current.version, mainId: channelMain.value?.id }
    reuseChannelMain.value = !!channelMain.value && channelRoster.canManage && !dshWorkbenchView.value
  }
  formError.value = ''
  form.value = kind
}
function newEntry(kind: 'assistant' | 'channel' | 'folder', trigger?: EventTarget | null) {
  const navTrigger = document.getElementById('bot-open-navigation')
  formTrigger = (navOpen.value ? navTrigger
    : trigger instanceof HTMLElement ? trigger
      : document.querySelector<HTMLElement>('.bot-nav-head button[aria-label="新建"]') ?? navTrigger) ?? undefined
  navOpen.value = false
  formError.value = ''
  if (kind !== 'folder') {
    if (kind === 'channel' && catalog.value && !creationReceipt.value && !channelForm.value.name &&
        !channelForm.value.memberIds.length && !channelForm.value.defaultAssistantId) {
      const ids = suggestChannelMembers(catalog.value)
      channelForm.value.memberIds = ids
      channelForm.value.defaultAssistantId = ids[0] ?? ''
      if (catalog.value.projects.length === 1) channelForm.value.mainProjectId = catalog.value.projects[0]!.id
    }
    if (kind === 'channel') {
      Object.assign(creationEditor, newChannelEditor(), { confirmedMembers: [...channelForm.value.memberIds] })
    }
    creation.open(kind)
    form.value = creationKind.value
  } else {
    folder.value = undefined
    folderName.value = ''
    showForm('folder')
  }
}
// Task setup may suggest a channel, but must never replace an existing creation draft.
const setupProject = boardSetupOrigin !== undefined ? window.history.state?.boardCollaborationProject : undefined
if (typeof setupProject === 'string') {
  let offered = false
  watch(catalog, source => {
    if (!source || offered) return
    offered = true
    const project = source.projects.find(p => p.id === setupProject)
    const draft = channelForm.value
    if (!project || creationReceipt.value || creationKind.value || form.value) return
    // Reopen a saved setup for this project without replacing its members or instructions.
    if (draft.mainProjectId === project.id && draft.name) return newEntry('channel')
    if (draft.name || draft.title || draft.instruction ||
        draft.purpose || draft.expectedDelivery || draft.memberIds.length || draft.defaultAssistantId || draft.mainProjectId ||
        draft.memberProjects || draft.coordinatorId || draft.routing || Object.keys(draft.memberDuties).length ||
        !draft.recentWorkEnabled || draft.notificationMode !== 'normal' || draft.memberProjectDefault !== 'channel') return
    newEntry('channel')
    Object.assign(draft, {
      name:(project.name + ' · 交付与验收').slice(0,60), mainProjectId:project.id,
      purpose:window.history.state?.boardVerificationOnly
        ? '仅按已授权范围核查现有实现和测试，记录验收依据，不修改工程。'
        : '核查已有实现，按授权在隔离工作区修复，由独立成员验收。',
      expectedDelivery:'逐条返回受测版本、预期结果、实际观察、证据与未覆盖项。',
    })
  }, { immediate:true })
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
  newEntry('assistant', formTrigger)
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
  if (selected.value && !conv.value?.archived && !await state.saveDraft(selected.value)) {
    formTrigger?.focus({ preventScroll: true })
    formTrigger = undefined
    return
  }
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
function requestCleanup(trigger: EventTarget | null, ids?: string[]) {
  const capability = ids ? 'deleteAssistants' : 'deleteArchivedObjects'
  if (operation.value || dshWorkbenchView.value || !catalog.value?.capabilities?.[capability]) return
  cleanupIds.value = ids?.slice()
  deleteTrigger = trigger instanceof HTMLElement ? trigger : undefined
  deleteNotice.value = ''
  if (!ids) navOpen.value = false
  cleanupOpen.value = true
}
function discardOwnerDrafts(removed: ArchiveTarget[]) {
  const ids = new Set<string>()
  for (const item of removed) {
    if (item.kind === 'channel') {
      delete channelDrafts[item.id]
      channelDraftBase.delete(item.id)
      topicAtProjectEdit.delete(item.id)
      resetEditor(item.id)
    }
    else {
      ids.add(item.id)
      delete assistantDrafts[item.id]
      delete instructionDrafts[item.id]
      delete preferenceDrafts[item.id]
    }
  }
  for (const draft of Object.values(channelDrafts)) {
    draft.memberIds = draft.memberIds.filter(id => !ids.has(id))
    draft.unassignedMemberIds = draft.unassignedMemberIds?.filter(id => !ids.has(id))
    draft.coordinationOnlyIds = draft.coordinationOnlyIds?.filter(id => !ids.has(id))
    if (ids.has(draft.defaultAssistantId)) draft.defaultAssistantId = ''
    if (draft.coordinatorId && ids.has(draft.coordinatorId)) draft.coordinatorId = ''
    for (const id of ids) {
      delete draft.memberDuties[id]
      if (draft.memberProjects) delete draft.memberProjects[id]
    }
  }
}
async function executeCleanup(version: number, targets: ArchiveItem[]) {
  const result = await state.executeCleanup(version, targets, cleanupIds.value)
  if (cleanupIds.value) assistantSelection.value = undefined
  discardOwnerDrafts(result.deleted)
  for (const id of result.deletedConversationIds) delete queueDrafts[id]
  void refreshChangedOverview()
  return result
}
const moveNotice = shallowRef('')
let moveTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(moveTimer))
async function moveDirect(id: string, folderId: string | null, trigger?: HTMLElement) {
  const name = catalog.value?.catalog.folders.find(f => f.id === folderId)?.name ?? '未分组'
  if (!await state.changeCatalog({ action: 'move', id, folderId })) return
  moveNotice.value = '已移动到「' + name + '」'
  clearTimeout(moveTimer)
  moveTimer = setTimeout(() => { moveNotice.value = '' }, 2400)
  await nextTick()
  if (!trigger || (document.activeElement !== document.body && document.activeElement !== trigger)) return
  const fallback = document.querySelector<HTMLElement>('.bot-nav-search input')
  const target = trigger.getClientRects().length ? trigger
    : document.querySelector<HTMLElement>('[data-entry-id="' + CSS.escape(id) + '"]')
      ?? (folderId && document.querySelector<HTMLElement>('[data-folder-id="' + CSS.escape(folderId) + '"]'))
  ;(target || fallback)?.focus({ preventScroll: true })
}
function rememberMenuTrigger(trigger?: HTMLElement) {
  formTrigger = trigger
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
async function requestDeleteSession(session: ConversationSummary) {
  if (!session.archived || operation.value) return
  sessionActionError.value = ''
  deleteNotice.value = ''
  if (catalog.value?.capabilities?.deleteArchivedConversation !== true) {
    sessionActionError.value = deleteReconnectMessage
    return
  }
  if (state.sessionBlocked(session.id)) {
    sessionActionError.value = '该话题仍有待处理任务，请处理后再删除。'
    return
  }
  await state.changeCatalog(
    {
      action: 'deleteArchivedConversation',
      id: session.id,
      conversationVersion: session.version,
    },
    cause => {
      if (cause instanceof ApiError && cause.status === 501) {
        sessionActionError.value = deleteReconnectMessage
      } else {
        sessionActionError.value = errorMessage(cause)
      }
    },
  )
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
  target?.focus({ preventScroll: true })
}
async function confirmDelete(abandonPending: boolean) {
  const target = deleteTarget.value
  if (!target || operation.value || deleteNeedsReconnect.value) return
  deleteError.value = ''
  if (target.kind === 'session' && state.sessionBlocked(target.session.id)) {
    deleteError.value = '该话题仍有待处理任务，请处理后再删除。'
    return
  }
  const canForce = !dshWorkbenchView.value && catalog.value?.capabilities?.forceDeleteArchivedChannel === true
  let pendingSend = false
  if (target.kind === 'channel') {
    const owned = catalog.value?.conversations.filter(row => row.ownerId === target.channel.id) ?? []
    if (owned.some(row => state.inFlight.has(row.id))) {
      deleteError.value = '频道消息正在发送，请稍后重试。'
      return
    }
    pendingSend = owned.some(row => state.sessionBlocked(row.id))
    if ((pendingSend || target.forceRevision) && !canForce) {
      deleteError.value = '请在最新的本机工作台核对并处理频道待办。'
      return
    }
    if (target.forceRevision && !abandonPending) return
  }
  const command = target.kind === 'assistant'
    ? { action: 'deleteArchivedAssistant', id: target.assistant.id }
    : target.kind === 'channel'
      ? { action: 'deleteArchivedChannel', id: target.channel.id, version: target.version,
          ...(pendingSend ? { pendingSend } : {}), forceRevision: target.forceRevision }
      : {
          action: 'deleteArchivedConversation',
          id: target.session.id,
          conversationVersion: target.session.version,
          ...(deleteCleanupDelegations.value ? { cleanupDelegations: true } : {}),
        }
  if (!await state.changeCatalog(command, cause => {
    if (target.kind !== 'assistant' && cause instanceof ApiError && cause.status === 501) {
      deleteError.value = deleteReconnectMessage
    } else {
      deleteError.value = errorMessage(cause)
      if (target.kind === 'channel' && target.version !== catalog.value?.catalog.version) {
        deleteError.value += ' 请关闭弹窗后重新确认。'
      } else if (target.kind === 'channel' && canForce && cause instanceof ApiError &&
          cause.status === 409 && cause.context.reason === 'channelPending' && typeof cause.context.forceRevision === 'string') {
        deleteTarget.value = { ...target, forceRevision: cause.context.forceRevision }
      }
    }
  })) return
  if (target.kind !== 'session') discardOwnerDrafts([{ kind: target.kind, id: command.id }])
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
  formTrigger = trigger ?? document.getElementById('bot-open-navigation') ?? undefined
  renameTarget.value = item
  sessionTitle.value = item.title
  sessionActionError.value = ''
  navOpen.value = false
  showForm('rename')
}
function returnFormFocus(event: Event) {
  releaseForm()
  if (!formTrigger) return
  event.preventDefault()
  const target = formTrigger.getClientRects().length ? formTrigger
    : document.querySelector<HTMLElement>('.bot-nav-search input') ?? document.getElementById('bot-open-navigation')
  formTrigger = undefined
  target?.focus({ preventScroll: true })
}
async function toggleSessionPin(item: ConversationSummary) {
  sessionActionError.value = ''
  if (!await state.saveConversation(item, item.archived, undefined, !item.pinned)) {
    sessionActionError.value = '「' + item.title + '」' + (errors[item.id] || '暂时无法更新，请重试。')
  }
  void refreshChangedOverview()
}

const checkingArchive = shallowRef(false)
const pendingTopicArchive = shallowRef<{ session: ConversationSummary; count: number }>()
const { displayed: archivePreview, release: releaseArchive } = useDialogSnapshot(() => pendingTopicArchive.value)

function overviewSessionBlocked(id: string) {
  return operation.value || checkingArchive.value || state.sessionBlocked(id) || busyOverviewSessions.value.has(id)
}

async function requestTopicArchive(session: ConversationSummary) {
  if (session.archived || dshReadOnlyView.value || overviewSessionBlocked(session.id)) return
  sessionActionError.value = ''
  checkingArchive.value = true
  try {
    // Check the entire topic, including interrupted rounds outside the current project filter.
    const detail = await getBotConversation(session.id)
    if (!isOverview.value || dshReadOnlyView.value) return
    if (detail.conversation.archived || (detail.conversation.version ?? 0) !== session.version) {
      throw new Error('话题已变更，请重新选择。')
    }
    const count = detail.unreviewedRoundIds?.length ?? detail.rounds.filter(round =>
      ['interrupted', 'recoveryRequired'].includes(round.status)).length
    if (count) pendingTopicArchive.value = { session, count }
    else await toggleSessionArchive(session)
  } catch (cause) {
    sessionActionError.value = errorMessage(cause)
    void refreshDirectoryAndOverview()
  } finally {
    checkingArchive.value = false
  }
}

function confirmTopicArchive() {
  const target = pendingTopicArchive.value
  pendingTopicArchive.value = undefined
  if (!target || !isOverview.value || dshReadOnlyView.value) return
  void toggleSessionArchive(target.session)
}
const branchBusy = shallowRef(false)
async function handleBranchTopic(roundId: string) {
  if (!conv.value || branchBusy.value || operation.value) return
  sessionActionError.value = ''
  branchBusy.value = true
  try {
    const nextId = await state.branchConversation(conv.value.id, roundId)
    if (!nextId) {
      sessionActionError.value = errors[conv.value.id] || '分支到新话题失败，请重试。'
      return
    }
    await nextTick()
    document.getElementById('bot-draft')?.focus()
  } finally {
    branchBusy.value = false
  }
}
async function toggleSessionArchive(item: ConversationSummary) {
  sessionActionError.value = ''
  if (!await state.saveConversation(item, !item.archived)) {
    sessionActionError.value = '「' + item.title + '」' + (errors[item.id] || '暂时无法更新，请重试。')
  }
  void refreshChangedOverview()
}
function assistantValidation(settings: AssistantSettings) {
  if (!settings.name.trim()) return '请输入助手名称。'
  if (dshWorkbenchView.value && settings.runtime.host !== 'dsh') return '请为助手选择 DeepSeek Harness。'
  if (settings.runtime.host === 'pi' && !settings.runtime.model) return '请为 Pi 助手手动选择一个模型。'
  return ''
}
function channelValidation(settings: ChannelSettings) {
  return channelIssue(settings, catalog.value?.catalog.assistants ?? [])
}
async function commitForm() {
  let ok = false
  const choice = form.value
  switch (choice) {
    case 'assistant':
    case 'channel':
      if (catalog.value) {
        if (choice === 'channel') {
          const issue = channelValidation(channelForm.value)
          showChannelError(creationEditor, issue, true)
          if (issue) return
        } else {
          formError.value = assistantValidation(assistantForm.value)
          if (formError.value) return
        }
        const result = await creation.save(catalog.value.catalog.version, copyPreview.value?.options.revision, choice === 'channel' ? channelProjects : undefined)
        if (!result && !creationReceipt.value && creationSource.value) copyRefresh.value++
        await created(result)
        if (choice === 'channel' && form.value === 'channel' && !creationReceipt.value && creationError.value)
          showChannelError(creationEditor, creationError.value, true)
      }
      return
    case 'archive':
      if (!archiveTarget.value) return
      ok = await state.changeCatalog({ action: 'setObjectArchived', id: archiveTarget.value.id, archived: !archiveTarget.value.archived })
      if (ok) void refreshChangedOverview()
      break
    case 'folder': ok = await state.changeCatalog({ action: 'saveFolder', id: folder.value?.id, name: folderName.value }); break
    case 'delete-folder': ok = await state.changeCatalog({ action: 'deleteFolder', id: folder.value?.id }); break
    case 'move': ok = await state.changeCatalog({ action: 'move', id: moveTarget.value?.id, folderId: moveFolder.value || null }); break
    case 'rename':
      if (!renameTarget.value) return
      ok = await state.saveConversation(renameTarget.value, false, sessionTitle.value)
      void refreshChangedOverview()
      break
    case 'new-dialogue':
      if (!channelRoster.canCoordinate) return
      {
        const source = newTopicSource.value
        if (!source || !await state.saveDraft(source.id)) break
        const current = conv.value
        if (current?.id !== source.id || current.version !== source.version || current.archived ||
            source.mainId !== channelMain.value?.id || channelOwner.value?.currentId !== source.id) {
          formError.value = '主工程或话题已变化，请重新核对。'
          return
        }
        ok = await state.changeCatalog({ action: 'newConversation', ownerId: current.ownerId,
          previousId: source.id, previousVersion: source.version,
          reuseProjectId: reuseChannelMain.value ? source.mainId : undefined })
      }
      break

  }
  if (form.value !== choice) return
  if (ok) form.value = undefined
  else formError.value = errors[choice === 'rename' ? renameTarget.value?.id ?? '' : selected.value] || catalogError.value || '无法保存，请核对当前记录。'
}
async function saveAssistantAvatar(avatar: BotAvatarChoice, idleFace?: Face | null) {
  const bot = profileOwner.value
  if (!bot || bot.archived) return false
  const ok = await state.saveAssistantAvatar(bot.id, avatar, idleFace)
  const draft = assistantDrafts[bot.id]
  if (ok && draft) {
    draft.avatar = avatar
    if (idleFace !== undefined) draft.idleFace = idleFace ?? undefined
  }
  return ok
}

const repairTarget = computed(() => {
  const current = conv.value
  if (!current || current.id !== selected.value || current.ownerId !== profileOwner.value?.id ||
      profileOwner.value.archived || channelOwner.value || current.archived || current.delegationIsolated ||
      current.branchSource || current.handoffSource || dshReadOnlyView.value || !needsExplicitModel.value ||
      !current.runtime || view.value?.rounds.length !== 0 || optimisticRound.value || state.sessionBlocked(current.id)) return
  return { id: current.id, version: current.version }
})
const repairReady = computed(() => {
  const choice = profileOwner.value && assistantDrafts[profileOwner.value.id]?.runtime
  return !!choice && isExecutableAgentHost(choice.host) && (choice.host === 'dsh' || !!choice.model)
})

async function saveSettings(applyToCurrent = false) {
  const repairConversation = applyToCurrent ? repairTarget.value : undefined
  if (applyToCurrent && (!repairConversation || !repairReady.value || !canChange.value)) return
  const bot = profileOwner.value
  const channel = channelOwner.value
  const channelDraft = channel && channelDrafts[channel.id]
  const assistantDraft = bot && assistantDrafts[bot.id]
  if (channel && channelDraft) {
    if (dshReadOnlyView.value || operation.value || conv.value?.archived || !channelRoster.canManage) return
    settingsNotice.value = ''
    const issue = channelValidation(channelDraft) || (channelDraft.mainProjectId !== undefined &&
      (channelProjectLock.value || topicAtProjectEdit.get(channel.id) !== projectBasis.value) ? '项目或话题已更新，请先核对当前绑定。' : '')
    showChannelError(editorFor(channel.id), issue)
    if (issue) return
  }
  settingsNotice.value = assistantDraft ? assistantValidation(assistantDraft) : ''
  if (settingsNotice.value) return
  if (channel && channelDraft && staleChannelDraft.value) {
    settingsNotice.value = '频道已在其他窗口更新。已保留编辑内容，请对照新设置后重新编辑。'
    return
  }
  const projectTopic = channelDraft?.mainProjectId !== undefined && conv.value ? {
    id: conv.value.id, version: conv.value.version,
    rootPath: catalog.value?.projects.find(p => p.id === channelDraft.mainProjectId)?.rootPath,
  } : undefined
  let channelError = ''
  const result = channel && channelDraft ? await state.changeCatalog({
    action: 'saveChannel', id: channel.id, settings: channelDraft, projectTopic,
  }, cause => { channelError = errorMessage(cause) })
    : bot && assistantDrafts[bot.id] ? await state.changeCatalog({ action: 'saveAssistant', id: bot.id,
      settings: assistantDrafts[bot.id], preserveInstruction: true, repairConversation }) : false
  if (channel && channelDraft) {
    const saved = catalog.value?.catalog.channels.find(row => row.id === channel.id)
    if (result && saved && (saved.version ?? 0) > (channel.version ?? 0)) {
      if (channelOwner.value?.id === channel.id) loadChannelDraft(saved)
      else { channelDrafts[channel.id] = channelSnapshot(saved); resetEditor(channel.id) }
    } else if (channelOwner.value?.id === channel.id) {
      if (result) settingsNotice.value = '已提交，当前设置仍待刷新核对。'
      else showChannelError(editorFor(channel.id), channelError || '无法保存设置。')
      return
    }
  }
  if ((channelOwner.value?.id ?? profileOwner.value?.id) === (channel?.id ?? bot?.id) &&
      (!repairConversation || selected.value === repairConversation.id)) {
    settingsNotice.value = result
      ? repairConversation ? '设置已保存，当前对话已采用所选 Agent 和模型。' : '设置已保存'
      : catalogError.value || '无法保存设置。'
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
const memberSkillsOpen = shallowRef(false)
const missingSkills = shallowRef<ChannelSkillNeed[]>()
const homeBindingsDirty = computed(() => {
  const channel = channelOwner.value
  const draft = channel && channelDrafts[channel.id]
  if (!channel || !draft) return false
  const binding = (s: ChannelSettings) => JSON.stringify([s.memberIds, s.memberProjects ?? {}, s.memberProjectDefault, s.unassignedMemberIds ?? [],
    s.memberDuties, s.coordinatorId, s.defaultAssistantId])
  return draft.mainProjectId !== undefined || binding(draft) !== binding(channel.settings)
})
const previewResume = computed(() => {
  const job = view.value?.rounds.at(-1)
  const draft = editor.value
  if (!job || topicPreviewOnly(job.bot.prompt ?? '') || active.value || !channelOwner.value || !channelRoster.canManage || !draft || draft.text.trim()
      || draft.images?.length || draft.composerReferences?.length || draft.reference || draft.newMatter
      || selectedRecipients.value.some(id => id !== job.bot.assistantId) || !job.bot.checkout?.projectId
      || job.bot.matterId || conv.value?.archived || conv.value?.grant
      || !['spec','frontend','test'].includes(job.bot.assistantProfile)) return
  return /浏览器|原型|实测|预览|prototype_file|cua_browser_prepare/i.test(job.bot.prompt ?? '') ? job : undefined
})
function openChannelSkills(needs?: ChannelSkillNeed[]) {
  if (!channelOwner.value || dshWorkbenchView.value) return
  missingSkills.value = needs
  memberSkillsOpen.value = true
}
async function afterMemberSkills(resumeId?: string) {
  const topic = selected.value
  await state.refreshCatalog()
  if (selected.value !== topic) return
  await refreshConfiguration()
  await channelRoster.refresh()
  const job = view.value?.rounds.at(-1)
  if (!resumeId || resumeId !== previewResume.value?.id || job?.id !== resumeId || selected.value !== topic) return
  const text = '仅续办原轮的本地原型浏览器验证。先核对目标版本，用 cua_browser_prepare 的 prototype_file 打开，不传 url。按页面实际操作记录通过、失败、受阻或未测。不得修改工程文件。原请求供定位原型和验收范围用。\n' + job.bot.prompt
  state.changeTaskDetails({ text, reference: { kind: 'conclusion', roundId: job.id }, expectedDelivery: job.bot.expectedDelivery })
  state.chooseRecipients([job.bot.assistantId], text)
  await nextTick()
  if (selected.value === topic && editor.value?.text === text && canSend.value && !active.value
      && recipient.value?.id === job.bot.assistantId && effectiveChannelProject.value === job.bot.checkout?.projectId
      && !job.bot.matterId) send()
}
async function afterHomeSetup(topic: string) {
  const owner = channelOwner.value?.id
  if (!owner) return
  await state.refreshCatalog()
  const saved = catalog.value?.catalog.channels.find(item => item.id === owner)?.settings
  const draft = channelDrafts[owner]
  if (saved && draft) {
    draft.memberProjects = { ...saved.memberProjects }
    draft.memberProjectDefault = saved.memberProjectDefault
    draft.unassignedMemberIds = saved.unassignedMemberIds?.slice()
  }
  if (topic) await openSource(topic)
  await refreshConfiguration()
  if (channelOwner.value?.id === owner) openChannelSkills()
}
watch(selected, () => { memberSkillsOpen.value = false })
async function refreshConfiguration() {
  configurationRevision.value++
  if (selected.value) await state.open(selected.value)
}
async function openSource(conversation: string, round?: string | null) {
  if (!wideSettings.value) settingsOpen.value = false
  await state.choose(conversation)
  await state.open(conversation)
  if (!round) return
  const rounds = view.value?.rounds ?? []
  jumpRound.value = round
  const index = rounds.findIndex(row => row.id === round)
  if (index >= 0) roundLimit.value = Math.max(roundLimit.value, rounds.length - index)
  await nextTick()
  const card = document.getElementById('bot-round-' + round)
  const target = card?.querySelector<HTMLElement>('.bot-question [data-bot-question]') ?? card
  target?.scrollIntoView({ block: 'center' })
  target?.focus({ preventScroll: true })
}
const focusedRoundMissing = computed(() => !!routeRound.value && !!view.value
  && !view.value.rounds.some(row => row.id === routeRound.value))

watch(isOverview, (overview) => {
  if (!overview) overviewSection.value = undefined
})
watch([isOverview, () => route.query.section], () => {
  if (isOverview.value) void focusOverview()
  else void refreshOverview()
}, { immediate: true, flush: 'post' })
watch(() => active.value?.status, () => { void refreshOverview() })
watch(expired, value => {
  if (value) {
    if (catalog.value) catalog.value = { ...catalog.value, replies: undefined }
    clearOverviewRead()
    resetOverviewFilters()
  } else if (isOverview.value) void refreshOverview()
}, { flush: 'sync' })
const referenceDetails = computed(() => {
  const reference = editor.value?.reference
  if (!reference) return null
  const old = view.value?.rounds.find(row => row.id === reference.roundId)
  if (!old) {
    return {
      kindLabel: '引用',
      sourceLabel: '引用来源待核对',
      roundTag: reference.roundId.slice(0, 8),
      preview: '',
    }
  }
  const kindLabel = reference.kind === 'user' ? '引用消息'
    : reference.kind === 'message' ? '引用答复' : '引用原轮'
  const sourceLabel = reference.kind === 'user' ? '你的消息'
    : old.bot.assistantName + (reference.kind === 'message' ? ' 的消息' : ' 的原轮记录')
  const rawPreview = (old.bot.prompt || '').replace(/\s+/g, ' ').trim()
  const imgCount = old.bot.images?.length ?? 0
  const preview = rawPreview
    ? (rawPreview.length > 96 ? rawPreview.slice(0, 96) + '…' : rawPreview)
    : (imgCount > 0 ? `[原轮附带 ${imgCount} 张图片]` : '')
  return {
    kindLabel,
    sourceLabel,
    excluded: !!channelOwner.value?.settings.routing?.enabled && !old.bot.matterId &&
      (intent.value.independent || recipient.value && recipient.value.id !== old.bot.assistantId) && !opinionSource.value,
    roundTag: old.id.slice(0, 8),
    preview,
  }
})
function addReference(reference: BotReference) {
  if (isInvalidatedSession.value) return
  state.changeTaskDetails({ reference })
  pulseComposer()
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
function activeContinuationPermission(): BotPermission {
  if (homeWorkspace.value?.homeCount) return homeWorkspace.value.permission
  if (channelOwner.value) {
    return conversationPermission(conv.value?.permission, channelPermission(channelOwner.value.settings))
  }
  if (conv.value?.checkout && effectiveConfiguration.value && !effectiveConfiguration.value.scope.reason) {
    return conversationPermission(conv.value.permission, effectiveConfiguration.value.options.permission)
  }
  return 'readOnly'
}
const turn = useTurnIntent(state, activeContinuationPermission, channelReadOnlyReason, () => {
  pulseComposer()
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}, jumpToMessage)
const { panel: turnPanel, brief: shortDraft, choices: linkedChoices, summary: turnSummary } = turn
function prepareLabel(job: BotRound) {
  const choices = turn.action(job)
  if (!choices.length || dshReadOnlyView.value || hasIntake(job.id) || isInvalidatedSession.value) return
  return choices.every(item => item.failed) ? '重试未完成部分' : '准备写入'
}
const retryPicker = shallowRef<BotRuntime>()
const canPickRetryModel = computed(() => !dshWorkbenchView.value && !!state.retryKey.value && runtime.value?.host === 'pi' && !routeChanged.value)
watch(state.retryKey, () => { retryPicker.value = undefined }, { flush: 'sync' })
function openRetryPicker() {
  if (canPickRetryModel.value && runtime.value) retryPicker.value = { ...runtime.value }
}
function failedChannelRequest(job: BotRound) {
  return job.status === 'failed' && !!channelOwner.value?.settings.routing?.enabled &&
    !job.bot.matterId && !job.bot.delegation && !job.bot.consultation && !job.bot.verificationSource &&
    !!job.bot.routingScope && !!job.bot.prompt?.trim()
}
async function prepareContinuationDraft(job: BotRound, prompt: string, expectedDelivery?: string[]) {
  const id = job.bot.conversationId
  if (conv.value?.id !== id || conv.value.archived || isInvalidatedSession.value || !editor.value) return false
  const mode = activeContinuationPermission()
  const guidance = mode === 'fullAccess'
    ? (job.bot.edit
        ? '请先核对原轮改动与当前工作区状态（保留无关用户改动），直接按当前完全访问权限继续推进并落实修改。'
        : '请按当前完全访问权限直接继续推进并落实所需修改与验证。')
    : mode === 'requestEdit'
      ? '请核对原轮结果与当前工作区状态，继续推进未完成事项；涉及首次写入时按「先询问」流程发起确认。'
      : '请按当前只读范围核对原轮结果与当前检出（不修改工程文件）。'
  const original = failedChannelRequest(job) ? job.bot.retryOf ?? job.id : undefined
  const task = original ? prompt : guidance + '\n' + prompt
  const merge = () => editor.value?.text.trim() ? editor.value.text + '\n\n' + task : task
  const tooLong = () => { errors[id] = '合并后的续办草稿超过长度限制，请先缩短底部草稿。'; return false }
  const exceedsLimit = (value: string) => value.length > 32_000 || new TextEncoder().encode(value).byteLength > MAX_DRAFT_BYTES
  if (exceedsLimit(merge())) return tooLong()
  if (conv.value.grant && !await state.changeConversation({ action: 'revokeEdit' })) return false
  if (conv.value?.id !== id || conv.value.archived || conv.value.grant || !editor.value) return false
  const text = merge()
  if (exceedsLimit(text)) return tooLong()
  const refs = [...editor.value.composerReferences ?? []]
  if (!channelOwner.value && !['completed', 'succeeded'].includes(job.status)) {
    for (const item of job.bot.composerReferences ?? []) {
      if (item.kind !== 'ignore_memory' || refs.some(r => r.kind === item.kind && r.id === item.id)) continue
      refs.push({ kind: item.kind, id: item.id, name: item.name, revision: item.revision })
    }
    if (refs.length > 20) {
      errors[id] = '原轮忽略项与当前引用合计超过 20 项，请先整理草稿后再重试。'
      return false
    }
  }
  state.changeTaskDetails({
    text, composerReferences: refs,
    reference: original ? { kind: 'user', roundId: original } : { kind: 'conclusion', roundId: job.id },
    expectedDelivery: editor.value.text.trim() ? undefined : expectedDelivery,
  })
  if (original && !selectedRecipients.value.length) state.chooseRecipients([job.bot.assistantId], text)
  errors[id] = ''
  pulseComposer()
  await nextTick()
  if (conv.value?.id === id) document.getElementById('bot-draft')?.focus()
  return true
}
function channelAction(job: BotRound) {
  const bot = job.bot
  if (!channelOwner.value || bot.matterId || bot.consultation || bot.delegation ||
      bot.verificationSource || !bot.prompt?.trim()) return
  if (view.value?.continuationHeads?.[job.id]) return '查看续办记录'
  if (hasReceipt.value || unreviewedRounds.value.has(job.id) || job.status === 'recoveryRequired' ||
      bot.gitPending || bot.gitPushPending) return '核对回执'
  if (['completed', 'succeeded'].includes(job.status)) return '查看结果'
  if (job.status === 'failed') return '重试未完成部分'
  return ['interrupted', 'canceled', 'cancelled', 'stopped'].includes(job.status) ? '继续处理' : '查看进度'
}
async function continueChannel(job: BotRound, cardId?: string) {
  if (conv.value?.id !== job.bot.conversationId || isInvalidatedSession.value || dshReadOnlyView.value) return
  if (hasReceipt.value) { await state.verifyReceipt(); return }
  const head = view.value?.continuationHeads?.[job.id]
  if (head) return jumpToMessage(head)
  if (channelAction(job) === '核对回执') {
    await state.open(job.bot.conversationId)
    intakeNotice.value = '请查看原轮追踪和工程差异。结果未核实前不会再次执行。'
    return jumpToMessage(job.id)
  }
  const existing = await continueRound(job.id, cardId)
  if (existing) await jumpToMessage(existing)
}
async function prepareFollowup(job: BotRound, remaining: string[], retry: boolean, changeModel = false) {
  if (retry && stoppedDirect.value?.id === job.id) return retryDirectReply()
  if (!changeModel && channelAction(job)) return continueChannel(job)
  if (failedChannelRequest(job)) {
    const original = job.bot.retryOf ?? job.id
    const prepared = editor.value?.reference?.kind === 'user' && editor.value.reference.roundId === original && hasTask.value
    if (!prepared && changeModel && (hasTask.value || editor.value?.reference || selectedRecipients.value.length || editor.value?.intakeId)) {
      intakeNotice.value = '请先处理底部草稿，当前任务和草稿均已保留。'
      return
    }
    if (!prepared && !await prepareContinuationDraft(job, retry ? '再次尝试原任务。' : '继续处理原任务。', remaining)) return
    // A restored draft may have been rendered before the first member list arrived.
    if (prepared && !editor.value?.reviewedRoute?.members.length && intent.value.retryRound === original)
      state.reviewRoute()
    if (intent.value.retryRound !== original || routeChanged.value) {
      errors[job.bot.conversationId] = '请核对原任务的接手人、工程和接收范围，再发送续办草稿。'
    } else if (changeModel) openRetryPicker()
    return
  }
  const mode = activeContinuationPermission()
  const promptText = job.bot.prompt?.trim()
    || (job.bot.images?.length ? `[原轮附带 ${job.bot.images.length} 张图片]` : '')
  const next = retry
    ? (mode === 'readOnly' ? '再次核对原任务：' : '重新继续处理原任务：') + promptText
    : (mode === 'readOnly' ? '继续核对原轮的未完成事项。' : '继续完成原轮的未完成事项。')
      + (remaining.length ? '\n' + remaining.map(value => '- ' + value).join('\n') : '')
  await prepareContinuationDraft(job, next, remaining)
}
async function prepareQuestionContinuation(job: BotRound, question: BotQuestion, answer: string) {
  if (channelAction(job)) {
    const supplement = question.prompt + '\n' + answer
    if (channelAction(job) === '核对回执') { await continueChannel(job); return false }
    await continueRound(job.id, undefined, supplement)
    return intakeItems.value.some(item => item.origin?.sourceRoundId === job.id &&
      item.draft.continuation?.supplements?.includes(supplement))
  }
  const prompt = `依据原轮记录和这次补充答复，继续处理原任务。\n原问题：${question.prompt}\n补充答复：${answer}`
  return prepareContinuationDraft(job, prompt, job.bot.expectedDelivery)
}
const deliveryItems = computed(() => deliveryRequirements(editor.value?.expectedDelivery))
const deliveryTemplate = computed(() => channelOwner.value?.settings.expectedDelivery.trim() ?? '')
const mergedDelivery = computed(() => deliveryRequirements([
  ...deliveryItems.value, ...deliveryTemplate.value.split('\n'),
]))
const deliveryTemplateError = computed(() => {
  const items = mergedDelivery.value
  if (items.length > 30) return '合并后超过 30 项，请精简要求或频道模板。'
  if (items.some(line => line.length > 200)) return '每项最多 200 字，请精简要求或频道模板。'
  if (items.join('\n').length > 4000) return '合并后超过 4000 字，请精简要求或频道模板。'
  return ''
})
function applyDelivery(items: string[]) {
  state.changeTaskDetails({ expectedDelivery: items })
  void nextTick(() => document.getElementById('bot-expected-delivery')?.focus())
}
function showScope(event: Event, focusModel = false) {
  const current = conv.value
  if (!current) return
  scopeTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  scopeConversationId = current.id
  scopeFocusModel.value = focusModel
  scopeProject.value = current.checkout?.projectId ?? current.unavailableProject?.id ?? ''
  stagedScope.value = current.checkout ?? undefined
  scopeRuntime.value = current.runtime ? { ...current.runtime } : undefined
  scopePermission.value = current.permission ?? null
  scopeSandboxMode.value = current.sandboxMode === 'required' ? 'required' : 'off'
  scopeGuiControl.value = {
    ...effectiveSessionGui.value,
    allowedNativeApps: effectiveSessionGui.value.allowedNativeApps.map(app => ({ ...app })),
  }
  const plan = current.inheritance
  scopeRecipient.value = plan ? { id: current.ownerId, version: plan.assistantVersion, optionsRevision: plan.optionsRevision } : undefined
  scopePermissionVersion = channelOwner.value ? channelOwner.value.version ?? 0 : plan?.optionsRevision
  scopeVersion.value = current.version
  scopeBaseline = runSettingsKey(current)
  scopeError.value = ''
  errors[current.id] = ''
  scopeOpen.value = true
}
function bindChannelMain(event: MouseEvent) {
  if (conv.value?.checkout || !canChange.value) return
  showScope(event)
  scopeProject.value = channelMain.value?.id ?? ''
  scopePermission.value = conv.value?.permission ?? null
}
function closeScopeFocus(event: Event) {
  if (scopeConversationId !== selected.value) return
  const target = scopeTrigger?.isConnected ? scopeTrigger : document.getElementById('bot-run-settings-trigger')
  if (!target) return
  event.preventDefault()
  target.focus()
}
watch(selected, () => {
  scopeOpen.value = false
  scopeConversationId = undefined
  scopeVersion.value = undefined
  scopeBaseline = ''
})
watch([scopeProject, scopeOpen, scopeRefresh], ([id, open], _, cleanup) => {
  if (!open) return
  stagedScope.value = undefined
  scopeError.value = ''
  checkBusy.value = false
  if (!id) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  checkBusy.value = true
  void getBotCheckout(id, controller.signal).then(data => {
    if (!controller.signal.aborted) stagedScope.value = data
  }).catch(cause => {
    if (!controller.signal.aborted) scopeError.value = errorMessage(cause)
  }).finally(() => { if (!controller.signal.aborted) checkBusy.value = false })
})
watch([scopeProject, scopeOpen, recipient, configurationRevision, scopeRefresh, skillProjectId], ([id, open, bot], _, cleanup) => {
  if (!open) return
  scopeConfiguration.value = undefined
  scopeConfigError.value = ''
  scopeConfigBusy.value = false
  if (!bot) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  scopeConfigBusy.value = true
  const project = channelOwner.value && id === conv.value?.checkout?.projectId ? skillProjectId.value : id
  void getBotConfiguration(bot.id, project || undefined, undefined, controller.signal, !!channelOwner.value, false, channelOwner.value?.id)
    .then(data => { if (!controller.signal.aborted) scopeConfiguration.value = data })
    .catch(cause => { if (!controller.signal.aborted) scopeConfigError.value = errorMessage(cause) })
    .finally(() => { if (!controller.signal.aborted) scopeConfigBusy.value = false })
})
async function recheckScope() {
  const id = selected.value
  await state.open(id)
  if (selected.value !== id || !conv.value || errors[id]) return
  if (runSettingsKey(conv.value) !== scopeBaseline) {
    scopeError.value = '话题或助手设置已变化，请关闭并重新打开运行设置。'
    return
  }
  scopeVersion.value = conv.value.version
  scopeRefresh.value++
}
async function saveScope(choices: RunChoices, confirmSwitch: boolean, permissionOnly = false) {
  const projectId = scopeProject.value || null
  const checkoutIdentity = projectId && stagedScope.value?.projectId === projectId ? stagedScope.value.identity : null
  const expectedPermissionVersion = scopePermission.value == null ? scopePermissionVersion : undefined
  if (permissionOnly) {
    if (!conv.value || conv.value.archived || dshReadOnlyView.value || selected.value !== scopeConversationId || conv.value.id !== selected.value) return
    const saved = await state.changeConversation({ action: 'setRunSettings', permissionOnly: true, expectedPermissionVersion,
      version: scopeVersion.value, projectId: null, checkout: null, permission: scopePermission.value })
    if (saved && selected.value === scopeConversationId) scopeOpen.value = false
    return
  }
  if (!conv.value || !canChange.value || conv.value.id !== scopeConversationId || selected.value !== scopeConversationId) return
  if (projectId) {
    if (!checkoutIdentity || checkBusy.value || scopeConfigBusy.value ||
      (recipient.value && (!scopeConfiguration.value || scopeConfigError.value))) return
  } else if (channelOwner.value) return
  const original = conv.value
  const draftRuntime = scopeRuntime.value
  const canUpdateRuntime = Boolean(draftRuntime && (original.inheritance || (!inheritedLegacyScope.value && (!view.value?.rounds.length || (original.runtime?.host === 'pi' && !original.runtime.model)))))
  if (canUpdateRuntime && draftRuntime && draftRuntime.host !== 'dsh' && !draftRuntime.model) return
  const saved = await state.changeConversation({
    action: 'setRunSettings', expectedPermissionVersion,
    version: runSettingsKey(original) === scopeBaseline ? original.version : scopeVersion.value,
    ...(scopeRecipient.value && !dshWorkbenchView.value
      ? { expectedRecipient: scopeRecipient.value, choices, confirmSwitch }
      : {}),
    projectId,
    checkout: checkoutIdentity,
    permission: scopePermission.value,
    sandboxMode: scopeSandboxMode.value,
    ...(JSON.stringify(effectiveSessionGui.value) !== JSON.stringify(scopeGuiControl.value)
      ? { guiControl: scopeGuiControl.value }
      : {}),
    ...(canUpdateRuntime && draftRuntime && JSON.stringify(original.runtime) !== JSON.stringify(draftRuntime)
      ? { runtime: draftRuntime } : {}),
  })
  if (saved && original.id === selected.value) scopeOpen.value = false
}
const guiPermissionRefreshSignal = shallowRef(0)
const effectiveSessionGui = computed<ConversationGuiControlConfig>(() => {
  const assistant = effectiveConfiguration.value?.options.guiControl
  const saved = conv.value?.guiControl
  if (!assistant || !saved) return saved ?? defaultConversationGuiControl(assistant)
  const allowedApps = new Set(assistant.allowedNativeApps.map(app => app.appId.toLowerCase()))
  const revoked = saved.browserProfileMode === 'attach_chrome' && !assistant.allowAttachChrome && assistant.browserProfileMode !== 'attach_chrome'
  return {
    ...saved,
    level: guiControlLevelRank(saved.level) > guiControlLevelRank(assistant.maxLevel) ? assistant.maxLevel : saved.level,
    allowedNativeApps: saved.allowedNativeApps.filter(app => allowedApps.has(app.appId.toLowerCase())),
    allowProjectPrototypePreview: saved.allowProjectPrototypePreview && assistant.allowProjectPrototypePreview,
    browserProfileMode: revoked ? 'isolated_named' as const : (saved.browserProfileMode ?? assistant.browserProfileMode),
    browserProfileName: revoked ? assistant.browserProfileName : saved.browserProfileName,
  }
})
const effectiveConvGuiLevel = computed(() => effectiveSessionGui.value.level)
const effectiveConvBrowserMode = computed(() => effectiveSessionGui.value.browserProfileMode ?? 'isolated_named')
const canBypassCuaDriverForConv = computed(() => {
  const gui = effectiveSessionGui.value
  return gui.level === 'G2' && gui.browserProfileMode !== 'attach_chrome' && !gui.recordVideo && !gui.allowedNativeApps.length
})
const effectiveBlockedSites = computed(() => effectiveConfiguration.value?.options.guiControl?.blockedSites ?? [])
const activeHandoffRound = computed(() => {
  const rounds = view.value?.rounds ?? []
  for (let i = rounds.length - 1; i >= 0; i--) {
    const r = rounds[i]
    if (r.status === 'waitingInput' && r.bot.guiApproval?.kind === 'human_browser_handoff') {
      const st = r.bot.guiApproval.status
      if (st === 'pending' || st === 'checking') return r
    }
  }
  return null
})
const embeddedHandoffBusy = shallowRef(false)
async function decideEmbeddedHandoff(choice: 'allow' | 'deny') {
  const round = activeHandoffRound.value
  const pending = round?.bot.guiApproval
  if (!round || !pending || pending.status !== 'pending' || embeddedHandoffBusy.value || dshWorkbenchView.value || isStalled.value) return
  embeddedHandoffBusy.value = true
  try {
    const updatedJob = await answerJob(round.id, pending.id, choice)
    if (updatedJob && typeof updatedJob === 'object') {
      state.updateRound(updatedJob as unknown as BotRound)
    }
    if (conv.value) void state.open(conv.value.id)
  } finally {
    embeddedHandoffBusy.value = false
  }
}
let embeddedBridgeUnsubs: Array<() => void> = []
onMounted(() => {
  const bridge = getDesktopBrowserBridge()
  if (!bridge) return
  embeddedBridgeUnsubs = [
    bridge.onAutoOpenRequested(({ conversationId, reason }) => {
      if (conversationId !== selected.value) return
      openBrowserPane(reason === 'prepare' || reason === 'handoff')
    }),
    bridge.onEscapePressed(() => {
      if (rightPaneMode.value === 'browser' && visualFullscreen.value) {
        toggleVisualFullscreen()
      }
    }),
  ]
})
onBeforeUnmount(() => {
  for (const off of embeddedBridgeUnsubs) off()
  embeddedBridgeUnsubs = []
})
watch(
  () => (selected.value ? errors[selected.value] : ''),
  (msg) => {
    if (msg && /(?:桌面控制|系统权限|辅助功能|屏幕录制|cua-driver|GUI_RUNTIME_NOT_READY)/i.test(msg)) {
      guiPermissionRefreshSignal.value += 1
    }
  },
)

async function downgradeConversationGuiToG0() {
  const current = conv.value
  if (!current || dshWorkbenchView.value || active.value) return
  const nextGui = {
    ...(current.guiControl ?? defaultConversationGuiControl()),
    level: 'G0' as const,
    recordTrace: false,
    recordVideo: false,
  }
  await state.changeConversation({
    action: 'setRunSettings',
    version: current.version,
    projectId: current.checkout?.projectId ?? null,
    checkout: current.checkout?.identity ?? null,
    permission: current.permission ?? null,
    sandboxMode: current.sandboxMode ?? 'off',
    guiControl: nextGui,
  })
}

const contextSession = computed(() => view.value?.contextSession ?? null)
const isInvalidatedSession = computed(() => contextSession.value?.invalidatedNeedsFresh === true)
const referenceConversationId = computed(() => {
  const current = conv.value
  if (!current || current.contextMode === 'temporary' || current.archived || current.delegationIsolated || channelOwner.value || dshWorkbenchView.value || dshReadOnlyView.value || isInvalidatedSession.value) return
  return current.id
})
const usableMemories = computed(() => {
  const options = effectiveConfiguration.value?.options
  const project = conv.value?.checkout?.projectId
  if (!referenceConversationId.value || !options?.memoryEnabled) return []
  return options.memories.filter(row => activeMemory(row) && (conv.value?.contextMode !== 'lean' || row.pinned !== false) && (row.scope === 'assistant'
    ? !project || (row.category !== 'decision' && row.category !== 'fact')
    : row.scope === 'project' && row.projectId === project))
})
const staleExclusion = computed(() => !!referenceConversationId.value && !!effectiveConfiguration.value?.options &&
  editor.value?.composerReferences?.some(ref => ref.kind === 'ignore_memory' &&
    !usableMemories.value.some(m => m.id === ref.id && (m.revision ?? 1) === ref.revision)))
function ignored(id: string) {
  return !!editor.value?.composerReferences?.some(item => item.kind === 'ignore_memory' && item.id === id)
}
function canIgnore(conversationId: string, id: string) {
  return referenceConversationId.value === conversationId && !hasReceipt.value && !optimisticRound.value
    && !!editor.value && (editor.value.composerReferences?.length ?? 0) < 20
    && usableMemories.value.some(item => item.id === id)
}
provide(memoryActionsKey, {
  ignored, canIgnore,
  current: (conversationId, id, revision) => referenceConversationId.value === conversationId
    ? usableMemories.value.find(row => row.id === id && row.revision === revision) : undefined,
  openSource: (cid, round) => { void openSource(cid, round) },
  manage(id) {
    const owner = profileOwner.value
    const options = effectiveConfiguration.value?.options
    const row = usableMemories.value.find(item => item.id === id)
    if (!owner || !options || !row) return
    const draft = preferenceDrafts[owner.id] ??= {}
    draft.memory ??= memoryDraft(options, row)
    assistantSection.value = 'memory'
    if (rightPaneMode.value !== 'settings') toggleSettingsPane(true)
  },
  ignore(conversationId, id) {
    const row = usableMemories.value.find(item => item.id === id)
    if (!row || !canIgnore(conversationId, id) || ignored(id)) return
    state.changeTaskDetails({ composerReferences: [...(editor.value?.composerReferences ?? []), ignoreReference(row)] })
  },
})
const handoffBusy = shallowRef(false)
const { distillBusy, distillRun, distillNotice, distillError, startDistill, stopDistill, clearDistill } =
  useMemoryDistill('conversation', () => conv.value?.id, () => {
    void refreshOverview()
    void refreshConfiguration()
  })

const handoffOpen = shallowRef(false)
const inputOptionsOpen = shallowRef(false)
watch(selected, () => { handoffOpen.value = inputOptionsOpen.value = false })
const handoffFactsOnly = shallowRef(false)
function handleGenerateHandoff(factsOnly = false) {
  if (!conv.value || conv.value.contextMode === 'temporary' || isInvalidatedSession.value || dshReadOnlyView.value) return
  if ((active.value || hasReceipt.value) && !handoffBusy.value && !view.value?.handoffDraft) return
  handoffFactsOnly.value = factsOnly === true
  handoffOpen.value = true
}

async function handleLearnDistill() {
  if (!conv.value || conv.value.contextMode === 'temporary' || distillBusy.value || active.value || isInvalidatedSession.value || dshReadOnlyView.value) return
  inputOptionsOpen.value = false
  await startDistill()
}

async function openFreshConversationForOwner() {
  const owner = selectedOwner.value.channel ?? selectedOwner.value.assistant
  if (!owner || owner.archived) return
  if (selectedOwner.value.channel) {
    showForm('new-dialogue')
    return
  }
  if (conv.value && needsProject.value && !isInvalidatedSession.value && !await state.saveDraft(conv.value.id)) return
  await state.changeCatalog({ action: 'newConversation', ownerId: owner.id })
}

async function handleHandoffOpened(newConvId: string) {
  await state.refreshCatalog()
  await state.choose(newConvId)
}

function unavailableChannelTarget() {
  return needsProject.value ? '需要核对当前工程。' : needsExplicitModel.value ? '成员缺少可用模型。' :
    imageDispatchBlock.value?.message || (!recipient.value || readinessError.value || availability.value?.available === false ? '成员或服务暂不可用。' : '')
}
const intakeNotice = shallowRef('')
const intakeItems = computed(() => view.value?.intakes ?? [])
async function continueRound(roundId: string, cardId?: string, supplement?: string) {
  const id = selected.value
  const data = await state.moveIntake({ operation: 'continue', roundId, cardId, intakeVersion: view.value?.intakeVersion })
  if (!data || selected.value !== id) return
  const next = data.intakes?.find(i => i.id === data.continued?.intakeId)
  if (!next) return data.continued?.roundId
  if (supplement && next.kind === 'ready') {
    await state.moveIntake({ operation: 'supplement', target: next.id, revision: next.revision, answer: supplement })
  }
  if (selected.value !== id) return
  const latest = view.value?.intakes?.find(i => i.id === next.id)
  if (latest && !hasTask.value) await restoreInput(latest)
}
async function restoreInput(item: ChannelIntake) {
  if (hasTask.value || hasReceipt.value || editor.value?.reference || selectedRecipients.value.length) {
    intakeNotice.value = '请先处理当前草稿。未发消息仍保留在原话题。'
    return
  }
  const data = await state.moveIntake({ operation: 'resume', target: item.id, revision: item.revision })
  if (data) await nextTick(() => document.getElementById('bot-draft')?.focus())
}
async function dispatchResolved() {
  const key = draftKey.value
  const revision = editor.value?.changes
  const target = recipient.value
  const request = composerReview.capture()
  await checkingRecipient
  if (draftKey.value !== key || revision !== editor.value?.changes) return
  if (!request.stillCurrent() || recipient.value?.id !== target?.id || submissionBlocked.value) {
    intakeNotice.value = '接手条件已变化，原问题已保留，请核对后再发送。'
    return
  }
  const unavailable = unavailableChannelTarget()
  if (!availability.value?.available || unavailable) {
    intakeNotice.value = (unavailable || '助手暂不可用。') + '原问题已保留。'
    return
  }
  sendConfirmed(true)
}
function hasIntake(id: string) { return pendingIntakes.value.some(item => item.origin?.sourceRoundId === id) }
function skillContinuationBlocked(job: BotRound) {
  if (hasIntake(job.id)) return true
  if (!channelAction(job)) return false
  const bot = job.bot
  return !canEditIntake.value || view.value?.intakeVersion === undefined || receiving.value ||
    !!bot.fromQueuedNote || !!bot.delegationWakeup || ('delivery' in bot && !!bot.delivery) ||
    (bot.contextStart ?? '') !== (conv.value?.contextStart ?? '')
}
const pendingIntakes = computed(() => intakeItems.value.filter(item => item.initializationStatus !== 'completed'))
const { receiving } = state
const canEditIntake = computed(() => !!conv.value && !conv.value.archived && !operation.value &&
  !inFlight.has(selected.value) && !isInvalidatedSession.value && !dshReadOnlyView.value && !isStalled.value && channelRoster.canManage)
const linkedQuestion = shallowRef<ChannelIntake>()
watch(selected, () => { linkedQuestion.value = undefined }, { flush: 'sync' })
function linkQuestion(item?: ChannelIntake) {
  linkedQuestion.value = item
  focusMainDraft()
}
const canSupplementQuestion = computed(() => {
  const item = linkedQuestion.value
  const draft = editor.value
  return !!item && !!draft && canEditIntake.value && !submissionBlocked.value && !receiving.value && !hasReceipt.value &&
    !draft.reviewDraft && !!draft.text.trim() && !draft.images?.length && !draft.composerReferences?.length &&
    !draft.reference && !draft.recipientIds.length && !draft.expectedDelivery?.length && !draft.intakeId &&
    !hasPendingUploads.value && !hasFailedUploads.value &&
    pendingIntakes.value.some(n => n.id === item.id && n.revision === item.revision)
})
const checkingChannel = shallowRef(false)
function focusMainDraft() {
  void nextTick(() => document.getElementById('bot-draft')?.focus({ preventScroll: true }))
}
useComposerPreferences()
async function openComposerSettings() {
  const id = selected.value
  if (id && editor.value?.changes !== editor.value?.saved && !await state.saveDraft(id)) return
  if (id === selected.value) void router.push({ path: '/settings', query: { section: 'composer', fromBot: id } })
}
watch([selected, editor], () => {
  if (route.query.focusInput === '1' && editor.value && selected.value) {
    focusMainDraft()
    void router.replace({ query: { ...route.query, focusInput: undefined } })
  }
}, { flush: 'post', immediate: true })
const removedRoundIds = computed(() => new Set(view.value?.retainedTraces?.map(row => row.id)))
const blockingRound = computed(() => active.value?.id ?? view.value?.rounds.find(r =>
  r.status === 'recoveryRequired' || r.bot.gitPending || r.bot.gitPushPending || unreviewedRounds.value.has(r.id))?.id)
async function locateBlockingRound(roundId: string) {
  const owner = selected.value
  await jumpToMessage(roundId)
  if (selected.value !== owner) return
  const node = document.getElementById('bot-round-' + roundId)
  const status = node?.querySelector<HTMLElement>('[data-bot-round-result]')
  status?.scrollIntoView({ block: 'nearest' })
  ;(status ?? node)?.focus({ preventScroll: true })
}
function onChatHistoryChanged() {
  if (directSource.value) void refreshDirect()
  const position = conversationPositions.get(selected.value)
  const anchor = position?.messageId ?? position?.row?.id
  if (!view.value?.rounds.length || anchor && removedRoundIds.value.has(anchor)) conversationPositions.delete(selected.value)
  if (jumpRound.value && removedRoundIds.value.has(jumpRound.value)) jumpRound.value = undefined
  if (sourceMessage.value && removedRoundIds.value.has(sourceMessage.value.roundId)) sourceMessage.value = undefined
  if ((typeof routeRound.value === 'string' && removedRoundIds.value.has(routeRound.value)) ||
      (routeReceipt.value && !routeRound.value && routeReceipt.value !== pendingRequestId.value)) {
    void router.replace({ query: { ...route.query, round: undefined, question: undefined, record: undefined, receipt: undefined } })
  }
  void refreshChangedOverview()
}
const chatHistory = useTemplateRef<InstanceType<typeof BotChatHistoryDialog>>('chatHistory')
const canCleanChat = computed(() => Boolean(view.value?.historyRevision && conv.value && conv.value.id === selected.value &&
  !conv.value.archived && !isInvalidatedSession.value && !dshWorkbenchView.value && !dshReadOnlyView.value &&
  (!channelOwner.value || channelRoster.canManage)))
const clearChatReason = computed(() => {
  if (hasReceipt.value || receiving.value) return '有任务尚未确认受理，请先核对回执。'
  if (active.value?.status === 'waitingInput') return '还有问题等待答复，请先处理。'
  if (state.sessionBlocked(selected.value) || optimisticRound.value) return '任务尚未结束，请等待执行完成后再清空。'
  if (view.value?.rounds.some(r => r.status === 'recoveryRequired' || r.bot.gitPending || r.bot.gitPushPending))
    return '还有文件恢复或 Git 操作未处理完成。'
  if (unreviewedRounds.value.size) return '还有待核实的执行结果，请先核对原轮回执。'
  if (view.value?.handoffDraft?.status === 'handoffDrafting') return '还有协作交接未完成，请处理后再清空。'
  if (directItems.value.some(item => item.pending)) return '还有待处理的单聊消息，请先处理。'
  if (pendingIntakes.value.length || queuedNotesBar.value?.empty === false) return '还有排队或待处理的消息，请先处理。'
  return ''
})
const queuedNotesBar = useTemplateRef<InstanceType<typeof BotQueuedNotesBar>>('queuedNotesBar')
const supplementation = reactive(useTurnSupplement(
  state,
  () => !conv.value || !!conv.value.archived || !!operation.value || isInvalidatedSession.value ||
    isStalled.value || receiving.value || inFlight.has(selected.value) || hasFailedUploads.value ||
    hasPendingUploads.value || !!optimisticRound.value || !!(directSource.value && directOffline.value),
  () => { void queuedNotesBar.value?.load() },
  () => !!linkedQuestion.value,
))

const composerReview = useComposerReview(state, supplementation, linkedQuestion, turn, selectedHomeId)
const { review: routeReview } = composerReview
const channelProgress = reactive(useChannelProgress(state, () => !route.query.team && !linkedQuestion.value &&
  !supplementation.running && !turn.choices.value.length && composerReview.destination.value.kind === 'turn'))
const canSubmitProgress = computed(() => canSend.value && canChange.value && !switchingTo.value && !hasReceipt.value &&
  !isInvalidatedSession.value && !hasPendingUploads.value && !hasFailedUploads.value && !editor.value?.reviewDraft &&
  !receiving.value && !staleExclusion.value && !supplementation.blocksSend && !supplementation.busy &&
  !(settingsVisible.value && settingsHasUnsavedChanges.value))
async function sendToSpec(choice?:typeof channelProgress.choices[number]) {
  if (!canSubmitProgress.value) return
  const draft = composerReview.capture()
  await channelProgress.dispatch(() => draft.stillCurrent() && canSubmitProgress.value,choice)
}
const canAppendVisualDraft = computed(() => canFillVisualDraft.value && !expired.value && !!editor.value &&
  conv.value?.id === selected.value && !switchingTo.value && !operation.value && !receiving.value &&
  !supplementation.busy && !supplementation.checking && !optimisticRound.value &&
  (!channelOwner.value || !channelOwner.value.archived && channelRoster.canCoordinate && !channelRoster.summaryOnly))
const { visualDraftNotice, canvasNotice, showVisualDraftNotice, appendAssistantUiToDraft, handleCanvasFillDraft } =
  useVisualDraftFill(state, composerReview, visualization, canvasPaneRef, canAppendVisualDraft,
    visualReadOnlyReason, pulseComposer, () => supplementation.once)

async function send() {
  if (submissionBlocked.value || switchingTo.value || expired.value || conv.value?.id !== selected.value) return
  if (staleExclusion.value) {
    errors[selected.value] = '原忽略项已变化，请在记忆与上下文核对新版或移除。草稿已保留。'
    return
  }
  if (supplementation.busy || supplementation.blocksSend) return
  const { kind } = composerReview.destination.value
  if (kind === 'linked') {
    const linked = linkedQuestion.value
    if (!linked || !canSupplementQuestion.value) return
    const request = composerReview.capture()
    const stillCurrent = () => request.stillCurrent() && linkedQuestion.value === linked && canEditIntake.value && !hasReceipt.value
    const result = await state.moveIntake({ operation: 'supplement', target: linked.id,
      revision: linked.revision, answer: editor.value!.text.trim(), fromComposer: true }, stillCurrent)
    if (result && linkedQuestion.value === linked) linkQuestion()
    return
  }
  if (kind === 'guide') {
    if (supplementation.running) await supplementation.send()
    return
  }
  if (checkingChannel.value || channelProgress.pending) return
  if (directSource.value && directOffline.value) return
  // The editor can mount before the channel roster. Honor an early Enter only
  // while this exact draft is still visible and the initial read succeeds.
  if (channelOwner.value && hasTask.value && channelRoster.loading && !channelRoster.canCoordinate) {
    const key = draftKey.value
    const draft = editor.value
    const changes = draft?.changes
    checkingChannel.value = true
    try {
      await until(() => !channelRoster.loading || channelRoster.canCoordinate || draftKey.value !== key ||
        editor.value !== draft || editor.value?.changes !== changes).toBe(true, { timeout: 5000 })
      await nextTick()
      if (draftKey.value !== key || editor.value !== draft || editor.value?.changes !== changes) return
      if (!channelRoster.canCoordinate || submissionBlocked.value || active.value || linkedQuestion.value) {
        intakeNotice.value = '频道状态待核对，草稿已保留。请核对后发送。'
        return
      }
    } finally { checkingChannel.value = false }
  }
  if (channelProgress.command) {
    await sendToSpec()
    return
  }
  sendConfirmed()
}
function sendConfirmed(resumed = false) {
  if (submissionBlocked.value || switchingTo.value || active.value || linkedQuestion.value || expired.value ||
      dshReadOnlyView.value || isStalled.value || conv.value?.id !== selected.value) return
  const { kind } = composerReview.destination.value
  // FR-06.1: Intercept `/learn` explicitly WITHOUT mutating draft, WITHOUT consuming edit grant, WITHOUT sending chat round!
  if (kind === 'learn' && conv.value && !conv.value.archived) {
    if (totalDraftImageCount.value > 0) {
      imageUploadNotice.value = '/learn 仅用于只读经验蒸馏，不支持附带图片；请先移除图片后再执行，或直接发送图文任务。'
      return
    }
    void handleLearnDistill()
    return
  }
  if (hasPendingUploads.value || hasFailedUploads.value) {
    imageUploadNotice.value = hasPendingUploads.value
      ? '图片仍在上传中，请等待上传完成后再发送。'
      : '存在上传失败的图片，请重试或移除后再发送。'
    return
  }
  if (receiving.value || !hasTask.value || editor.value?.reviewDraft || hasReceipt.value) return
  if (kind === 'info') {
    if (!resumed && canChange.value && !isInvalidatedSession.value && canSend.value) {
      autoScroll.setFollowing(true)
      void state.send().then(() => nextTick(() => scrollToLatest(false)))
    }
    return
  }
  const policy = turn.beforeSend()
  if (policy === false) return
  if (!resumed && channelOwner.value && !availability.value && recipient.value && checkingRecipient && !readinessError.value) {
    void dispatchResolved()
    return
  }
  if (imageDispatchBlock.value) return
  if (!availability.value?.available || !canChange.value || isInvalidatedSession.value || needsProject.value || needsExplicitModel.value) return
  if (selected.value) resetBrowserManualSuppression(selected.value)
  if (!distillBusy.value) clearDistill()
  void state.send(checkingWorkspace.value || homeWorkspaceError.value ? undefined : homeWorkspace.value, policy, turn.rejected)
  autoScroll.setFollowing(true)
  void nextTick(() => scrollToLatest(false))
}
async function sendTraceFixTurn(text: string): Promise<boolean> {
  const convId = selected.value
  const currentEditor = editor.value
  if (!convId || !currentEditor || !canFillVisualDraft.value) {
    showVisualDraftNotice(visualReadOnlyReason.value || '当前会话状态不可发起修复轮次。')
    return false
  }
  const clean = text.trim()
  if (!clean) return false
  state.changeDraft(clean, currentEditor.assistantId, false)
  void state.send(checkingWorkspace.value || homeWorkspaceError.value ? undefined : homeWorkspace.value)
  autoScroll.setFollowing(true)
  void nextTick(() => scrollToLatest(false))
  return true
}

const convDelegations = shallowRef<ConversationDelegationsResponse | null>(null)
const avatarOnline = useOnline()
const directOffline = computed(() => isStalled.value || !avatarOnline.value || !!directReadError.value || !!conversationReadError.value)
const stoppedDirect = computed(() => {
  const round = view.value?.rounds.at(-1)
  if (directSource.value && round && timeline.value.at(-1)?.id === round.id &&
      ['canceled', 'cancelled', 'stopped'].includes(round.status) && round.bot.prompt && !round.bot.reference &&
      !round.bot.images?.length && !round.bot.composerReferences?.length && !round.bot.gitPending && !round.bot.gitPushPending &&
      round.bot.contextStart === conv.value?.contextStart) return round
  return undefined
})
function restoreDirectText(item: DirectRequest) {
  if (!directSource.value || !directItems.value.includes(item) || !editor.value || !canChange.value) return
  if (hasTask.value || editor.value.text || editor.value.reviewDraft || editor.value.reference || editor.value.expectedDelivery?.length ||
      editor.value.composerReferences?.length || hasReceipt.value || inFlight.has(selected.value)) {
    errors[selected.value] = '输入区已有内容或正在处理其他请求。请先处理后再编辑原文。'
    return
  }
  errors[selected.value] = ''
  state.changeDraft(item.prompt)
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}
async function retryDirectReply() {
  const id = directSource.value
  const previous = stoppedDirect.value
  if (!id || !previous || !conv.value || !canChange.value || directOffline.value || hasReceipt.value || checkingWorkspace.value) return
  inFlight.add(id)
  errors[id] = ''
  let failure = ''
  try {
    await directRetry(id, previous.id, conv.value.version, botSendScope(homeWorkspace.value, selectedHomeId.value))
  } catch (cause) { failure = errorMessage(cause) }
  finally {
    if (id === directSource.value) await state.open(id)
    if (failure) errors[id] = failure
    inFlight.delete(id)
  }
}
async function openDirectProgress(request: DirectRequest) {
  const id = directSource.value
  if (!id || directOffline.value) return
  const link = (await refreshDirect())?.find(item => item.id === request.id)?.link
  if (!link || directSource.value !== id || !await state.saveDraft(id) || directSource.value !== id) return
  await openChannelTopic(link.conversationId)
}
function checkDirectService() {
  refreshRuntime.value++
  void refreshDirect()
  if (directSource.value) void state.open(directSource.value)
}
const delegationStatusFresh = shallowRef(false)
const roundActivity = reactive(new Map<string, AvatarActivity>())
function updateRoundActivity(id: string, activity?: AvatarActivity) {
  if (activity) roundActivity.set(id, activity)
  else roundActivity.delete(id)
}
const avatarEnabled = computed(() => avatarOnline.value && !expired.value && !dshTargetedView.value && Boolean(catalog.value))
const { apply: addRoundFacts, failures, seen: markFailureSeen, fresh: avatarFresh } =
  useAvatarActivity(avatarEnabled, selected, () => [overviewSnapshot.value?.revision, active.value?.id,
    view.value?.rounds.at(-1)?.status, roundActivity.size].join('/'))
const backgroundDelegations = useBackgroundDelegations(selected, avatarEnabled, computed(() => overviewSnapshot.value?.revision))
// Preserve a live round across card disposal until a post-navigation overview arrives.
const departingRounds = shallowRef(new Map<string, string>())
watch(selected, (_, previous) => {
  const departing = new Map(departingRounds.value)
  if (conv.value?.id === previous) {
    for (const job of view.value?.rounds ?? []) {
      const phase = roundActivity.get(job.id)?.phase
      if (!job.bot.matterId && (phase === 'running' || phase === 'thinking')) departing.set(job.id, job.bot.assistantId)
    }
  }
  departingRounds.value = departing
  if (departing.size) void refreshChangedOverview().finally(() => {
    if (departingRounds.value === departing) departingRounds.value = new Map()
  })
}, { flush: 'sync' })
const backgroundRounds = computed(() => (overviewSnapshot.value?.items ?? []).flatMap(item => {
  const target = item.target
  if (!item.botId || target.kind !== 'conversation' || !target.jobId || item.stateCode !== 'running') return []
  if (target.conversationId === selected.value && conv.value?.id === selected.value
    && (active.value?.id !== target.jobId || active.value.status !== 'running' || liveHintReady.value || isInvalidatedSession.value)) return []
  return [{ id: target.jobId, assistantId: item.botId, matterRound: target.matterRound }]
}))
// Realtime invalidation is primary. Reconcile only while a background job may still be running.
watch(() => avatarEnabled.value && backgroundRounds.value.length > 0, (busy, _, cleanup) => {
  if (!busy) return
  const timer = setInterval(() => { void refreshOverview() }, 5000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
const seenReplies = state.seenReplies
const blockedBots = computed(() => new Set((overviewSnapshot.value?.items ?? []).flatMap(item =>
  item.botId && item.section === 'attention' && ['blocked', 'recoveryRequired', 'interrupted'].includes(item.stateCode) ? [item.botId] : [])))
const selectedReply = computed(() => catalog.value?.replies?.find(r => r.conversationId === selected.value))
const directUnread = computed(() => !!selectedReply.value &&
  selectedReply.value.eventId > (seenReplies.value[selected.value] ?? 0))
const directActivity = computed(() => {
  if (!profileOwner.value || !selected.value || conv.value?.id !== selected.value) return
  const map = new Map<string, AvatarActivity>()
  const owner = profileOwner.value.id
  addRoundFacts(map, selected.value)
  const current = active.value
  if (current) {
    const phase = current.status === 'waitingApproval' ? 'approval' : current.status === 'waitingInput' ? 'waiting'
      : current.status === 'running' ? 'running' : ['queued', 'preparing'].includes(current.status) ? 'queued' : 'checking'
    const fact = map.get(owner)
    const observed = roundActivity.get(current.id)
    const detailed = observed && ['thinking', 'checking', 'running'].includes(observed.phase)
    if (fact?.id !== current.id || (detailed && (fact.phase === 'thinking' || fact.phase === 'running'))) {
      if (fact?.id === current.id) map.delete(owner)
      addActivity(map, owner, observed ?? { id: current.id, phase })
    }
  }
  return map.get(owner)
})
const compactSleeping = shallowRef(false)
const directLabel = computed(() => directActivity.value ? activityLabel[directActivity.value.phase] : '')
function rememberReply(jobId: string) {
  const reply = selectedReply.value
  if (!reply || reply.jobId !== jobId || conv.value?.id !== reply.conversationId || expired.value || document.hidden) return
  seenReplies.value[reply.conversationId] = reply.eventId
}
watch([() => active.value?.id, () => backgroundRounds.value.map(r => r.id).sort().join(',')], (now, prev) => {
  if ((prev[0] && !now[0]) || (prev[1] && prev[1] !== now[1])) void state.refreshCatalog()
})
const sidebarActivity = computed<Map<string, AvatarActivity>>((previous) => {
  const activities = new Map<string, AvatarActivity>()
  addRoundFacts(activities)
  if (!avatarEnabled.value) return activities
  function add(assistantId: string, activity: AvatarActivity) {
    addActivity(activities, assistantId, activity)
  }
  if (!overviewStale.value) {
    for (const item of overviewSnapshot.value?.items ?? []) {
      const { botId, target, stateCode } = item
      if (!botId || target.kind !== 'conversation' || !target.jobId) continue
      if (target.conversationId === selected.value && conv.value?.id === selected.value) continue
      const id = target.jobId
      if (stateCode === 'answer') add(botId, { id, phase: 'waiting' })
      else if (item.section === 'attention' && (stateCode === 'interrupted' || stateCode === 'recoveryRequired')) add(botId, { id, phase: 'blocked' })
      else if (previous?.get(botId)?.id === id) {
        if (stateCode === 'completed' || stateCode === 'succeeded') add(botId, { id, phase: 'completed' })
      }
    }
    for (const [id, assistantId] of departingRounds.value) add(assistantId, { id, phase: 'running' })
    for (const { id, assistantId, matterRound } of backgroundRounds.value) {
      if (!matterRound) add(assistantId, { id, phase: 'running' })
    }
  }
  for (const task of backgroundDelegations.value) {
    if ((task.matterRound) || (task.root === selected.value && task.root === convDelegations.value?.conversationId)
      || (task.conversation && task.conversation === conv.value?.id)) continue
    add(task.assistantId, { id: task.id, phase: 'running' })
  }
  if (conv.value?.id !== selected.value || conv.value?.archived || isInvalidatedSession.value) return activities
  if (delegationStatusFresh.value && convDelegations.value?.conversationId === selected.value) {
    for (const { task, maskedUnauthorized, calleeArchived } of visibleDelegations.value) {
      if (maskedUnauthorized || calleeArchived || (task.matterId)) continue
      if (task.status === 'running' || task.status === 'completed') {
        add(task.calleeAssistantId, { id: task.id, phase: task.status })
      }
    }
  }
  for (const job of view.value?.rounds ?? []) {
    if (job.bot.matterId) continue
    const activity = roundActivity.get(job.id)
    if (activity) add(job.bot.assistantId, activity)
  }
  return activities
})
const delegationTraceOpen = shallowRef(false)
const delegationTraceId = shallowRef<string | null>(null)
const delegationFocusId = shallowRef<string | null>(null)
const stopDelegationDialogOpen = shallowRef(false)
const stopTarget = shallowRef<{ conversation: string; round: string }>()
watch([selected, () => active.value?.id], () => {
  stopDelegationDialogOpen.value = false
  stopTarget.value = undefined
}, { flush: 'sync' })
let delegationPollTimer: ReturnType<typeof setInterval> | undefined
let delegationWakeupSyncTimer: ReturnType<typeof setTimeout> | undefined
let delegationFetchCtrl: AbortController | null = null
let delegationFetchCid: string | null = null

async function refreshConversationDelegations(conversationId?: string, options?: { fromPoll?: boolean }) {
  const cid = conversationId ?? selected.value
  if (!cid) {
    delegationFetchCtrl?.abort()
    delegationFetchCtrl = null
    delegationFetchCid = null
    convDelegations.value = null
    return
  }
  if (options?.fromPoll && delegationFetchCtrl && delegationFetchCid === cid) {
    return
  }
  delegationFetchCtrl?.abort()
  const ctrl = new AbortController()
  delegationFetchCtrl = ctrl
  delegationFetchCid = cid
  const prevSameConv = convDelegations.value?.conversationId === cid ? convDelegations.value : null
  if (!prevSameConv) convDelegations.value = null
  const prevActive = prevSameConv?.summary.activeCount ?? 0
  const prevCompleted = prevSameConv?.items.filter(i => i.task.status === 'completed').length ?? 0
  try {
    const res = await getConversationDelegations(cid, ctrl.signal)
    if (!ctrl.signal.aborted && selected.value === cid) {
      convDelegations.value = res
      delegationStatusFresh.value = true
      if (channelOwner.value && prevSameConv) void channelRoster.invalidate()
      const nextCompleted = res.items.filter(i => i.task.status === 'completed').length
      const settledProgress = (prevActive > 0 && res.summary.activeCount < prevActive) || nextCompleted > prevCompleted
      if (settledProgress) {
        void state.open(cid)
        if (delegationWakeupSyncTimer) clearTimeout(delegationWakeupSyncTimer)
        delegationWakeupSyncTimer = setTimeout(() => {
          if (selected.value === cid) {
            void state.open(cid)
            void refreshConversationDelegations(cid)
          }
        }, 900)
      }
    }
  } catch {
    // Keep the last report, but do not animate unverified work.
    if (!ctrl.signal.aborted && selected.value === cid) delegationStatusFresh.value = false
  } finally {
    if (delegationFetchCtrl === ctrl) {
      delegationFetchCtrl = null
      delegationFetchCid = null
    }
  }
}

watch(
  () => [selected.value, view.value?.rounds.length ?? 0, active.value?.status ?? ''] as const,
  ([cid]) => {
    void refreshConversationDelegations(cid)
  },
  { immediate: true },
)

watch(
  () => (convDelegations.value?.summary.activeCount ?? 0) > 0,
  (hasActive) => {
    if (delegationPollTimer) {
      clearInterval(delegationPollTimer)
      delegationPollTimer = undefined
    }
    if (hasActive) {
      delegationPollTimer = setInterval(() => {
        if (selected.value) void refreshConversationDelegations(selected.value, { fromPoll: true })
      }, 2500)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  delegationFetchCtrl?.abort()
  if (delegationPollTimer) clearInterval(delegationPollTimer)
  if (delegationWakeupSyncTimer) clearTimeout(delegationWakeupSyncTimer)
})

function openDelegationTrace(traceId: string, focusId?: string) {
  delegationTraceId.value = traceId
  delegationFocusId.value = focusId ?? null
  delegationTraceOpen.value = true
}

function openDelegationConversation(conversationId: string, trigger?: string) {
  setupGuideOpen.value = false
  if (isOverview.value) {
    rememberLocation(trigger ?? 'bot-board-more')
    void router.push({ name: 'workbench-bots', query: { conversation: conversationId, from: 'bot-overview' } })
    return
  }
  state.choose(conversationId)
}

function openCollaborationWork(round: BoardRound) {
  if (expired.value || dshWorkbenchView.value || dshReadOnlyView.value) return
  if (isOverview.value) {
    const trigger = 'bot-overview-row-collaboration:' + delegationFocusId.value
    rememberLocation(document.getElementById(trigger) ? trigger : 'bot-board-more')
  }
  delegationTraceOpen.value = false
  void router.push(taskBoardLocation(round))
}

function refreshCollaboration() {
  if (isOverview.value) overviewRef.value?.refreshHistory()
  else void refreshConversationDelegations()
  void refreshChangedOverview()
}

function handleStopButtonClick() {
  if (!active.value || active.value.bot.conversationId !== selected.value || dshReadOnlyView.value) return
  if (convDelegations.value?.conversationId === selected.value && convDelegations.value.summary.activeCount > 0) {
    stopTarget.value = { conversation: selected.value, round: active.value.id }
    stopDelegationDialogOpen.value = true
    return
  }
  void state.stop()
}

async function confirmStop(includeChildren: boolean) {
  const target = stopTarget.value
  stopTarget.value = undefined
  if (!target || target.conversation !== selected.value || target.round !== active.value?.id || dshReadOnlyView.value) return
  if (!includeChildren) return state.stop()
  const cid = target.conversation
  // Capture the parent before waiting on children. A topic switch must never redirect or lose the stop.
  const stopping = state.stop()
  try {
    await cancelAllConversationDelegations(cid, '停止主轮次和本对话全部子任务')
  } catch (cause) {
    errors[cid] = '部分子任务可能仍在执行，请核对委派状态。' + errorMessage(cause)
  } finally { await stopping }
  if (cid === selected.value) void refreshConversationDelegations(cid)
}

function readConversation(id: string) {
  state.choose(id)
  if (!wideSettings.value) settingsOpen.value = false
}

async function openReminderSource(to: RouteLocationRaw) {
  const target = router.resolve(to)
  if (target.fullPath !== route.fullPath) {
    const leavesConversation = target.name !== 'workbench-bots' || target.query.conversation !== selected.value
    if (leavesConversation && editor.value && !conv.value?.archived && !dshReadOnlyView.value && !await state.saveDraft(selected.value)) return false
    if (await router.push(to)) return false
  }
  setupGuideOpen.value = false
  navOpen.value = false
  if (!wideSettings.value) settingsOpen.value = false
  return true
}
function newBotConversation() {
  const owner = profileOwner.value
  if (!owner || owner.archived || !conv.value) return
  return state.changeCatalog({ action: 'newConversation', ownerId: owner.id })
}
const skillCards = computed(() => view.value?.structuredInputs ?? [])
const supportedSkillIds = computed(() => new Set(skillCards.value
  .filter(c => c.cardType === 'form' && c.interaction && skillInteractionSchema.safeParse(c.interaction).success)
  .map(c => c.id)))
function byRound<T>(items: readonly T[], round: (item: T) => string | undefined | null) {
  const index = new Map<string, T[]>()
  for (const item of items) {
    const key = round(item) ?? ''
    const group = index.get(key)
    if (group) group.push(item)
    else index.set(key, [item])
  }
  return index
}
const roundIds = computed(() => new Set(view.value?.rounds.map(job => job.id)))
const inputsByRound = computed(() => byRound(skillCards.value, card => card.jobId))
const skillsByRound = computed(() => byRound(skillCards.value.filter(card => supportedSkillIds.value.has(card.id)), card => card.jobId))
const formsByRound = computed(() => byRound(skillCards.value.filter(card => !supportedSkillIds.value.has(card.id)), card => card.jobId))
const orphanForms = computed(() => skillCards.value.filter(card => !card.interaction && !roundIds.value.has(card.jobId)))
const proposalsByRound = computed(() => byRound(view.value?.setupProposals ?? [], p => roundIds.value.has(p.jobId) ? p.jobId : ''))
const visibleDelegations = computed(() => (convDelegations.value?.items ?? []).filter(d =>
  !d.task.parentJobId || !removedRoundIds.value.has(d.task.parentJobId)))
const delegationsByRound = computed(() => byRound(visibleDelegations.value, d => {
  const id = d.task.parentJobId
  return id && roundIds.value.has(id) ? id : ''
}))
const canvasesByRound = computed(() => byRound(conversationCanvases.value.filter(c => !c.inheritedFromBranch), c => c.roundId))
const noInputs: InputCard[] = []
function updateStructuredInputs(conversationId: string, cards: InputCard[]) {
  if (selected.value !== conversationId || view.value?.conversation.id !== conversationId) return
  view.value = { ...view.value, structuredInputs: cards.filter(c => !removedRoundIds.value.has(c.jobId)) }
}
// Let readers start at the first question of a tall form. Leave readers who
// scrolled up in place and keep normal tail-follow for shorter cards.
watch([() => conv.value?.id, skillCards], ([id, cards], [previousId, previous]) => {
  const panel = editorPanel.value
  if (!panel || !id || id !== previousId || !autoScroll.following.value) return
  const known = new Set(previous.map(card => card.id))
  const pending = cards.findLast(card => card.status === 'pending' && !known.has(card.id))
  if (!pending) return
  const target = document.getElementById((supportedSkillIds.value.has(pending.id) ? 'skill-' : 'structured-input-') + pending.id)
  if (target && panel.contains(target) && target.offsetHeight > panel.clientHeight) {
    autoScroll.detachToPosition(messageOffset(panel, target))
  }
}, { flush: 'post' })
const skillId = shallowRef('')
const skillTab = shallowRef<'impact' | 'history' | 'trial'>('impact')
const skillValues = shallowRef<SkillValues>({})
const skillCard = computed(() => skillCards.value.find(c => c.id === skillId.value && c.conversationId === selected.value && supportedSkillIds.value.has(c.id)))
const skillJob = computed(() => view.value?.rounds.find(r => r.id === skillCard.value?.jobId))
function inspectSkill(id: string, values: SkillValues, tab?: typeof skillTab.value) {
  if (!tab && skillId.value !== id) return
  if (!skillCards.value.some(c => c.id === id && c.conversationId === selected.value && c.interaction && !c.textOnly)) return
  if (tab && settingsHasUnsavedChanges.value && settingsOpen.value) {
    showVisualDraftNotice('请先保存或取消当前设置。')
    return
  }
  skillValues.value = { ...values }
  if (!tab) return
  skillId.value = id
  skillTab.value = tab
  rightPaneMode.value = 'skill'
  visualFullscreen.value = false
  if (!wideSettings.value) void nextTick(() => visualPaneShellRef.value?.querySelector('button')?.focus())
}
async function revealInput(id: string, question?: string) {
  const list = messageList.value
  const node = document.getElementById((supportedSkillIds.value.has(id) ? 'skill-' : 'structured-input-') + id)
  if (!node || !list?.contains(node)) return
  autoScroll.setFollowing(false)
  node.querySelector<HTMLButtonElement>('[data-card-toggle][aria-expanded="false"]')?.click()
  await nextTick()
  if (list !== messageList.value || !node.isConnected) return
  const field = question && document.getElementById('skill-' + id + '-' + question)
  const target = field && node.contains(field) ? field : node
  target.scrollIntoView({ block: question ? 'nearest' : 'start', behavior: 'instant' })
  target.focus({ preventScroll: true })
  autoScroll.pin(target)
}
function leaveSkillPane(question?: string) {
  const id = skillId.value
  if (!wideSettings.value || !question) rightPaneMode.value = 'closed'
  visualFullscreen.value = false
  void nextTick(() => revealInput(id, question))
}
function draftApplicationTarget(job: BotRound) {
  if (!channelOwner.value) return { projectId: conv.value?.checkout?.projectId, project: conv.value?.checkout?.name,
    canWrite: !!conv.value?.checkout && activeContinuationPermission() !== 'readOnly' }
  const member = channelRoster.capabilities.find(m => m.assistantId === job.bot.assistantId)
  const source = job.bot.checkout
  const canWrite = !!source && !!member && !member.blocked && member.permission !== 'readOnly' &&
    member.projectId === source.projectId && !job.bot.matterId && !job.bot.consultation && !job.bot.delegation &&
    !!conv.value?.checkout
  return { projectId: source?.projectId, project: source?.name, canWrite }
}
function fillSkillDraft(card: InputCard, text: string) {
  if (selected.value !== card.conversationId || !editor.value || !canFillVisualDraft.value ||
    card.matterId) {
    showVisualDraftNotice('旧版频道草稿已保留，请在当前话题重新说明需求。')
    return
  }
  if (text.startsWith('申请应用话题草稿（') && editor.value.text.trim() && editor.value.text.trim() !== text) {
    showVisualDraftNotice('应用申请需单独发送，原输入已保留。请先保存或处理输入框中的内容。')
    return
  }
  const next = appendDeduplicatedDraftSegment(editor.value.text, text)
  if (new TextEncoder().encode(next.next).byteLength > MAX_DRAFT_BYTES) {
    showVisualDraftNotice('合并后超过草稿上限，已保留原草稿。')
    return
  }
  if (channelOwner.value && text.startsWith('申请应用话题草稿（')) {
    const origin = view.value?.rounds.find(job => job.id === card.jobId)
    if (!origin || !draftApplicationTarget(origin).canWrite || channelProject.value ||
        selectedRecipients.value.some(id => id !== origin.bot.assistantId)) {
      showVisualDraftNotice('请取消临时工程或移除其他接收人，由原助手在原工程申请应用。')
      return
    }
    state.chooseRecipients([origin.bot.assistantId], next.next)
  } else if (!next.duplicate) state.changeDraft(next.next, editor.value.assistantId, false)
  if (rightPaneMode.value === 'skill' && !wideSettings.value) leaveSkillPane()
  showVisualDraftNotice('已加入草稿，请核对后发送。')
  pulseComposer()
}
watch(selected, () => {
  if (rightPaneMode.value === 'skill') rightPaneMode.value = 'closed'
  skillId.value = ''
  skillValues.value = {}
})
watch(skillCard, current => {
  if (rightPaneMode.value === 'skill' && !current) rightPaneMode.value = 'closed'
})
useEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && !visualFullscreen.value && rightPaneMode.value === 'skill' &&
    !document.querySelector('[role="alertdialog"],[role="dialog"]:not(.bot-visual-mobile-drawer)')) leaveSkillPane()
})
const navMounted = useBotPaneMotion('bot-nav-pane', showDesktopNav, () => wideNav.value && !!catalog.value, splitterDragging)
const explicitSettings = shallowRef(false)
const allowSettings = computed(() => !channelOwner.value || explicitSettings.value)
const showSettingsPane = computed(() =>
  wideSettings.value && settingsOpen.value && settingsPaneAvailable.value && allowSettings.value && !showDesktopVisualPane.value,
)
const settingsVisible = computed(() => wideSettings.value ? showSettingsPane.value : settingsOpen.value && settingsPaneAvailable.value)
const settingsMounted = useBotPaneMotion('bot-settings-pane', showSettingsPane,
  () => wideSettings.value && allowSettings.value && settingsPaneAvailable.value && !showDesktopVisualPane.value, splitterDragging)
// Keep the browser alive through its exit, but release the shared slot immediately on a mode switch.
const browserOpen = computed(() => rightPaneMode.value === 'browser' && !!conv.value)
const canSlideBrowser = () => !!conv.value && (browserOpen.value || rightPaneMode.value === 'closed')
const desktopBrowserMounted = useBotPaneMotion('bot-canvas-pane', computed(() => wideSettings.value && browserOpen.value),
  () => wideSettings.value && canSlideBrowser(), splitterDragging)
const { displayed: visualDrawer, release: releaseVisualDrawer } = useDialogSnapshot(() => showMobileVisualDrawer.value
  ? { mode: rightPaneMode.value, conversationId: selected.value, diagram: diagramTarget.value }
  : undefined)
const currentVisualDrawer = computed(() => !expired.value && visualDrawer.value?.conversationId === selected.value
  ? visualDrawer.value : undefined)
const visualDrawerTitle = computed(() => {
  switch (currentVisualDrawer.value?.mode) {
    case 'skill': return '技能分析'
    case 'canvas': return '离线沙箱预览画布'
    case 'browser': return '工作台内置受控浏览器'
    default: return '图表与图解大图检视'
  }
})
function closeVisualDrawer() {
  if (!showMobileVisualDrawer.value) return
  switch (rightPaneMode.value) {
    case 'skill': leaveSkillPane(); break
    case 'canvas': closeCanvas(true); break
    case 'diagram': closeDiagram(); break
    case 'browser': closeBrowserPane(true); break
  }
}
function finishVisualDrawer(event: Event) {
  event.preventDefault()
  if (showMobileVisualDrawer.value) return
  const browser = currentVisualDrawer.value?.mode === 'browser'
  releaseVisualDrawer()
  if (browser && document.activeElement === document.body) {
    document.getElementById('bot-open-embedded-browser')?.focus({ preventScroll: true })
  }
}
let channelSettingsOrigin: HTMLElement | null = null
function restoreSettingsFocus(event?: Event) {
  if (document.querySelector('[role="dialog"][data-state="open"]')) return
  const opener = channelOwner.value && channelSettingsOrigin?.isConnected && channelSettingsOrigin.getClientRects().length
    ? channelSettingsOrigin : document.getElementById('bot-open-settings')
  channelSettingsOrigin = null
  event?.preventDefault()
  opener?.focus({ preventScroll: true })
  if (document.activeElement !== opener) document.getElementById('bot-draft')?.focus({ preventScroll: true })
}
function closeSettings() {
  toggleSettingsPane(false)
  if (wideSettings.value) restoreSettingsFocus()
}
watch(wideNav, wide => { if (wide) navOpen.value = false })
const transfer = shallowRef<{ text?: string; recipientIds?: string[]; target: string }>()
watch(draftKey, (id, previous) => {
  channelSettingsOrigin = null
  // Keep the desktop splitter in place across conversations. On first entry
  // a channel can hide the default settings pane without changing the saved
  // preference. Carry that closed state forward as well.
  const keepLayout = !!id && !!previous && wideSettings.value && settingsOpen.value
  explicitSettings.value = keepLayout && !!settingsPanelRef.value
  if (keepLayout && !settingsPanelRef.value) rightPaneMode.value = 'closed'
  imageUploadNotice.value = ''
  if (transfer.value && transfer.value.target !== selected.value) transfer.value = undefined
})
watch([transfer, selected, conversationReady, () => channelRoster.canCoordinate, editor], ([draft, id, ready, canCoordinate]) => {
  if (!draft || draft.target !== id || !ready || !canCoordinate || !editor.value || conv.value?.id !== id) return
  transfer.value = undefined
  if (channelOwner.value?.currentId !== id || hasReceipt.value || conv.value.archived) return
  const current = editor.value
  if (current.text || current.images?.length || current.composerReferences?.length ||
      selectedRecipients.value.length || current.reviewDraft || current.expectedDelivery?.length || current.reference) {
    channelRoster.notice = '当前话题已有草稿。请处理后再从历史带入，原文仍在原话题。'
    return
  }
  state.chooseRecipients(draft.recipientIds ?? [], draft.text)
  channelRoster.notice = invalidRecipients.value.length
    ? '历史接收人已失效，请移除后核对发送对象。附件保留在原话题。'
    : '已带入历史草稿。请核对接收人和工程后发送。附件保留在原话题。'
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}, { flush: 'post' })
function openSkillSettings() {
  if (channelOwner.value || dshReadOnlyView.value) return
  toggleSettingsPane(true)
  assistantSection.value = 'skills'
}
const memberDialog = useTemplateRef<InstanceType<typeof BotChannelMembers>>('memberDialog')
async function editChannelMember(id: string) {
  const channel = channelOwner.value
  if (!channel || !channelRoster.canManage || !canChange.value || channelRoster.summaryOnly) return
  showChannelSettings()
  if (!id || !channel.settings.memberIds.includes(id)) return
  Object.assign(editorFor(channel.id), { query: '', details: id, extra: id })
  await nextTick()
  if (channelOwner.value?.id === channel.id)
    document.getElementById('edit-channel-details-' + id)?.focus()
}
function showChannelSettings(event?: Event) {
  channelSettingsOrigin = event?.currentTarget instanceof HTMLButtonElement
    ? event.currentTarget : event ? document.querySelector<HTMLButtonElement>('[aria-label="更多频道操作"]') : null
  explicitSettings.value = true
  toggleSettingsPane(true)
}
function closeSettingsOnEscape(event: KeyboardEvent) {
  if ((!channelOwner.value && !settingsAssistant.value) || event.defaultPrevented || event.isComposing ||
    document.querySelector('[role="dialog"][data-state="open"]:not(.bot-settings-sheet), [role="alertdialog"][data-state="open"], [role="listbox"], [role="menu"], [data-slot="popover-content"][data-state="open"]')) return
  event.preventDefault()
  event.stopPropagation()
  if (settingsAssistant.value && assistantSection.value) assistantSection.value = ''
  else closeSettings()
}
function toggleChannelSettings() {
  if (channelOwner.value && !allowSettings.value) return showChannelSettings()
  channelSettingsOrigin = null
  toggleSettingsPane()
}
async function openChannelTopic(conversationId: string) {
  if (isOverview.value && (delegationTraceOpen.value || route.query.collaboration || route.query.overviewTab === 'delegations')) {
    delegationTraceOpen.value = false
    openDelegationConversation(conversationId)
    return
  }
  navOpen.value = false
  setupGuideOpen.value = false
  if (form.value === 'new-dialogue') closeForm()
  await state.choose(conversationId)
}
async function newSidebarTopic(ownerId: string) {
  if (dshReadOnlyView.value || operation.value) return
  if (editor.value && !conv.value?.archived && !await state.saveDraft(selected.value)) return
  if (await state.changeCatalog({ action: 'newConversation', ownerId })) navOpen.value = false
}
function selectChannel(id: string) {
  setupGuideOpen.value = navOpen.value = false
  if (id !== switchingTo.value) void state.choose(id)
}
function transferDraft() {
  const target = channelOwner.value?.currentId
  if (!target || !editor.value || dshReadOnlyView.value || !conv.value?.archived) return
  transfer.value = { text: editor.value.text, recipientIds: [...selectedRecipients.value], target }
  void openChannelTopic(target)
}
const pageActionsInToolbar = useDshPageActions(() => {
  if (dshReadOnlyView.value) return []
  if (profileOwner.value && !profileOwner.value.archived && conv.value)
    return [{ id: 'new-conversation', label: '新建话题', primary: true, focusContent: true, run: newBotConversation }]
  if (catalog.value && !selected.value && !view.value)
    return [{ id: 'new-assistant', label: '新建助手', primary: true, focusContent: true, run: () => newEntry('assistant') }]
  return []
})
</script>

<template>
  <DefineHomeTrigger>
    <Button type="button" variant="outline" size="sm" @click="homeSetup?.show()">
      <Folders class="size-4" />创建或接入三仓
    </Button>
  </DefineHomeTrigger>
  <DefineSettingsTitle>
    <span v-if="selectedOwner.channel && settingsOwner" class="sr-only">{{ settingTitle }}</span>
    <template v-else>
      <BotAvatar :identity="settingsAssistant?.id" :avatar="settingsAssistant?.settings.avatar" :size="30" />
      <span class="grid min-w-0" :title="settingTitle">
        <span class="bot-settings-caption">{{ settingsOwner ? settingsLabel : '话题设置' }}</span>
        <span class="truncate">{{ settingsOwner?.settings.name ?? '当前话题' }}</span>
      </span>
    </template>
  </DefineSettingsTitle>
  <DefineSettingsActions>
    <div v-if="conv && channelOwner && channelDrafts[channelOwner.id] && catalog && !dshReadOnlyView"
      class="bot-settings-actions">
      <template v-if="!dshWorkbenchView && !conv.archived">
        <ControlTooltip label="检查与补齐成员技能">
          <Button type="button" variant="ghost" size="icon-sm" class="bot-header-action" aria-label="检查与补齐成员技能" @click="openChannelSkills()">
            <ClipboardCheck aria-hidden="true" />
          </Button>
        </ControlTooltip>
        <ControlTooltip v-if="channelRoster.canManage" label="查看项目范围">
          <Button type="button" variant="ghost" size="icon-sm" class="bot-header-action" aria-label="查看项目范围" @click="channelProjectDialog = true">
            <Folders aria-hidden="true" />
          </Button>
        </ControlTooltip>
      </template>
      <ControlTooltip label="保存设置">
        <Button type="submit" variant="ghost" size="icon-sm" form="bot-channel-settings-form" aria-label="保存设置"
          class="bot-header-action" :data-dirty="settingsHasUnsavedChanges || undefined"
          :disabled="operation || staleChannelDraft || !channelRoster.canManage || conv.archived">
          <Save aria-hidden="true" />
        </Button>
      </ControlTooltip>
    </div>
  </DefineSettingsActions>
  <DefineSettingsBody>
    <AssistantConfiguration v-if="settingsAssistant && assistantDrafts[settingsAssistant.id] && catalog" :key="settingsAssistant.id" :bot="settingsAssistant"
      :assistants="catalog.catalog.assistants"
      v-model:section="assistantSection" v-model:draft="instructionDrafts[settingsAssistant.id]" :busy="operation"
      :conversation-ready="conversationReady" :configuration-pending="configurationPending"
      :notice="settingsNotice" :configuration="settingsConfiguration" :configuration-error="configurationError"
      :projects="catalog.projects" :current-project="conv?.checkout?.projectId" :read-only="dshReadOnlyView"
      v-model:preferences="preferenceDrafts[settingsAssistant.id]!" @save-instruction="saveInstruction" @retry-configuration="configurationRevision++"
      @changed="refreshConfiguration(); state.refreshCatalog()" @source="openSource">
      <template #activity>
        <Button v-if="!dshWorkbenchView && !settingsAssistant.archived" type="button" variant="ghost"
          class="bot-setting-entry" data-setting="activity" :disabled="!!operation || !conversationReady"
          @click="openAssistantBoard(settingsAssistant.id)">
          <span class="bot-setting-icon"><LayoutDashboard /></span>运行看板
          <span class="muted ms-auto">{{ settingsAssistant.settings.name }}</span>
          <ArrowUpRight />
        </Button>
      </template>
      <form class="bot-settings-form" @submit.prevent="saveSettings()">
        <AssistantFields v-model="assistantDrafts[settingsAssistant.id]!" basics-only :occupied="occupiedAvatars.filter(item => item !== settingsAssistant?.settings.avatar)"
          :avatar="settingsAssistant.settings.avatar ?? chooseBotAvatar([], settingsAssistant.id)" :save-avatar="saveAssistantAvatar" :idle-face="settingsAssistant.settings.idleFace"
          :avatar-error="avatarError" :pending="operation" />
        <p v-if="repairTarget" class="muted">当前对话尚未选择模型。可将上面的 Agent 和模型同时用于当前对话，草稿会保留。</p>
        <p v-if="settingsNotice" role="status" class="muted">{{ settingsNotice }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" :disabled="operation" @click="assistantDrafts[settingsAssistant.id] = { ...settingsAssistant.settings, runtime: { ...settingsAssistant.settings.runtime } }">取消修改</Button>
          <Button type="submit" :variant="repairTarget ? 'outline' : 'default'" :disabled="operation">{{ repairTarget ? '仅保存助手设置' : '保存基础设置' }}</Button>
          <Button v-if="repairTarget" type="button" :disabled="!canChange || !repairReady" @click="saveSettings(true)">保存并应用到当前对话</Button>
        </div>
      </form>
    </AssistantConfiguration>
    <div v-else-if="channelOwner && channelDrafts[channelOwner.id] && catalog" :key="channelOwner.id" class="bot-channel-settings">
      <div v-if="staleChannelDraft || settingsNotice" class="bot-channel-settings-feedback">
        <template v-if="staleChannelDraft">
          <p role="alert" class="muted text-xs">频道已有新版本。当前修改已保留，保存前请核对新版。</p>
          <Button type="button" size="sm" variant="outline" :disabled="operation" @click="loadChannelDraft(channelOwner)">放弃本地修改并载入新版</Button>
        </template>
        <p v-else role="status" class="muted text-xs">{{ settingsNotice }}</p>
      </div>
      <div v-scroll-edges class="bot-channel-scroll scroll-fade-y">
        <form id="bot-channel-settings-form" novalidate @submit.prevent="saveSettings()">
          <ChannelFields :key="channelOwner.id" v-model="channelDrafts[channelOwner.id]!" :editor="editorFor(channelOwner.id)"
            :saved="channelOwner.settings" :capabilities="channelRoster.capabilities" :channel-runtimes="catalog.channelRuntimes"
            :projects="catalog.projects" :assistants="catalog.catalog.assistants" :project="conv?.checkout?.projectId"
            :project-lock="channelProjectLock"
            :disabled="operation || !channelRoster.canManage || dshReadOnlyView || conv?.archived" />
          <details v-if="channelRoster.canManage && !conv?.archived" class="mt-3 border-t pt-3 text-xs">
            <summary class="cursor-pointer font-medium">按职责选择成员</summary>
            <ChannelRoutingSettings v-model="channelDrafts[channelOwner.id]!" :key="channelOwner.id" :saved="channelOwner.settings"
              :assistants="catalog.catalog.assistants" :capabilities="channelRoster.capabilities" />
          </details>
        </form>
      </div>
      <footer v-if="!staleChannelDraft && settingsHasUnsavedChanges" class="flex flex-wrap items-center justify-between gap-1 border-t pt-2 text-xs">
        <span class="muted">修改尚未保存</span>
        <Button type="button" variant="ghost" size="sm" class="text-destructive" :disabled="operation" @click="loadChannelDraft(channelOwner)">放弃修改</Button>
      </footer>
    </div>
    <LoadingSkeleton v-else-if="!conversationReady && !conversationReadError" :key="selected" variant="form" label="正在读取话题设置" />
    <div v-if="!conversationReady && conversationReadError" class="bot-settings-read-error">
      <p role="status">{{ conversationReadError }}</p>
      <Button type="button" variant="outline" size="sm" @click="state.open(selected)">重试读取</Button>
    </div>
  </DefineSettingsBody>

  <Teleport v-if="topbarReady && !memoryPage" to="#workbench-topbar-left-extra">
    <Button
      id="bot-open-navigation"
      :data-active="(wideNav ? !navCollapsed : navOpen) || undefined"
      type="button"
      size="icon-sm"
      variant="ghost"
      class="bot-topbar-icon-btn topbar-no-drag"
      :aria-label="wideNav ? (navCollapsed ? '展开左侧菜单' : '收起左侧菜单') : '打开助手与频道'"
      :title="wideNav ? (navCollapsed ? '展开左侧菜单' : '收起左侧菜单') : '打开助手与频道'"
      :aria-expanded="wideNav ? !navCollapsed : navOpen"
      :aria-haspopup="wideNav ? undefined : 'dialog'"
      @click="toggleNavPane"
    >
      <PanelLeftClose v-if="wideNav && !navCollapsed" :size="15" aria-hidden="true" />
      <PanelLeft v-else :size="15" aria-hidden="true" />
    </Button>
    <template v-if="catalog">
      <ControlTooltip :label="overviewTooltip">
        <Button
          id="bot-nav-overview"
          type="button"
          size="icon-sm"
          variant="ghost"
          class="bot-topbar-icon-btn topbar-no-drag relative"
          aria-label="总览"
          :data-active="(isOverview && !setupGuideOpen) || undefined"
          :aria-current="isOverview && !setupGuideOpen ? 'page' : undefined"
          @click="setupGuideOpen = false; goOverview()"
        >
          <LayoutDashboard :size="15" aria-hidden="true" />
          <small v-if="overviewTotalAttention !== 0" class="bot-nav-badge" :data-unknown="overviewTotalAttention === null" aria-hidden="true">
            {{ overviewTotalAttention === null ? '?' : overviewTotalAttention > 99 ? '99+' : overviewTotalAttention }}
          </small>
        </Button>
      </ControlTooltip>
    </template>
  </Teleport>

  <Teleport v-if="topbarReady && !memoryPage" to="#workbench-topbar-center">
    <div class="bot-topbar-center-wrap">
      <BotTopicTabs
        v-if="catalog && !isOverview && !setupGuideOpen && (selectedOwner.assistant || selectedOwner.channel)"
        class="bot-topic-bar-inline bot-topic-bar-topbar"
        :sessions="ownerConversations"
        :current-id="selected"
        :is-channel="Boolean(selectedOwner.channel)"
        :owner-id="(selectedOwner.channel ?? selectedOwner.assistant)?.id"
        :avatar="selectedOwner.assistant?.settings.avatar"
        :channel-members="members"
        :owner-archived="Boolean((selectedOwner.channel ?? selectedOwner.assistant)?.archived)"
        :pending="operation"
        :read-only="dshReadOnlyView"
        :session-blocked="state.sessionBlocked"
        :cleanable="canCleanChat" :has-traces="!!view?.retainedTraces?.length"
        @clear-history="chatHistory?.clear()" @show-traces="chatHistory?.showTraces()"
        @pick="selectChannel"
        @create="selectedOwner.channel ? showForm('new-dialogue') : newBotConversation()"
        @pin="toggleSessionPin"
        @rename="renameSession"
        @archive="toggleSessionArchive"
        @remove="requestDeleteSession"
      />
      <div v-else class="bot-topbar-identity">
        <BotWorkspaceIcon v-if="isOverview" class="bot-topbar-identity-icon" />
        <BotChannelAvatar v-else-if="selectedOwner.channel" :members="members" :size="20" />
        <BotAvatar v-else-if="selectedOwner.assistant" :avatar="selectedOwner.assistant.settings.avatar" :identity="selectedOwner.assistant.id" :size="20" />
        <span class="bot-topbar-identity-title truncate" :title="headerTitle">{{ headerTitle }}</span>
        <span v-if="headerSubtitle" class="bot-topbar-identity-sub truncate" :title="headerSubtitle">{{ headerSubtitle }}</span>
      </div>
    </div>
  </Teleport>

  <Teleport v-if="topbarReady && !memoryPage" to="#workbench-topbar-right">
    <div v-if="catalog || creationReceipt" class="bot-topbar-right-wrap" :inert="!!switchingTo">
      <Button v-if="boardSetupOrigin !== undefined" variant="outline" size="sm" @click="returnFromSetup">返回配置前的工作</Button>
      <BotReadingSettings v-if="view && !isOverview" />
      <ProjectOpenMenu
        v-if="boundBotProject"
        :project-name="boundBotProject.name"
        :directory="boundBotProject.rootPath"
        compact
        align="end"
      />
      <BotQuickModelMenu
        v-if="profileOwner && !isOverview && !setupGuideOpen && !dshHistoryOnly"
        :runtime="profileOwner.settings.runtime"
        :busy="quickModelBusy || operation"
        :read-only="dshReadOnlyView"
        :archived="profileOwner.archived"
        :save-error="quickModelError"
        @select-model="handleQuickModelSelect"
        @open-settings="openBasicModelSettings"
      />
      <div class="bot-topbar-status" aria-label="状态与提醒" role="group">
        <RouterLink v-if="conv && !channelOwner && !conv.delegationIsolated && !dshWorkbenchView && !dshReadOnlyView" class="text-xs whitespace-nowrap topbar-no-drag"
          :to="{path:'/memory-context',query:{conversation:conv.id,tab:'上下文'}}" title="下一轮使用的上下文"><span :class="{ 'sr-only': windowWidth < 420 && scale !== 100 }">下一轮 · </span>{{ conv.contextMode === 'lean' ? '精简' : conv.contextMode === 'temporary' ? '临时' : '自动' }}</RouterLink>
        <BotContextStatus
          v-if="view && !isOverview"
          :key="view.conversation.id"
          :view="view"
          :read-only="dshReadOnlyView"
          :has-active-round="Boolean(active)"
          :handoff-busy="handoffBusy"
          :handoff-blocker="hasReceipt ? '请先核实原请求回执。' : ''"
          :context="selectedContext"
          @inspect-job="inspectContextJob"
          :member-id="recipient?.id"
          :member-name="channelOwner ? recipient?.settings.name : undefined"
          :member-host="runtime?.host"
          :member-model="runtime?.model"
          @choose-conversation="readConversation"
          @generate-handoff="handleGenerateHandoff"
        />
        <BotReminders
          v-if="catalog"
          :items="reminderItems"
          :total="overviewSnapshot ? reminderItems.length : null"
          :loading="overviewLoading"
          :error="overviewError"
          :stale="overviewStale"
          :read-only="dshReadOnlyView"
          :refresh="() => refreshOverview(true)"
          :refresh-after-change="refreshChangedOverview"
          :navigate="openReminderSource"
        />
      </div>
      <Button
        v-if="creationReceipt"
        type="button"
        variant="ghost"
        size="sm"
        class="bot-topbar-action-pill topbar-no-drag"
        @click="newEntry(creationReceipt.kind, $event.currentTarget)"
      >
        <ClipboardCheck :size="13" aria-hidden="true" /><span>核对结果</span>
      </Button>
      <Button
        v-if="view && !isOverview"
        type="button"
        size="sm"
        :variant="rightPaneMode === 'browser' ? 'secondary' : 'ghost'"
        class="bot-topbar-action-pill topbar-no-drag"
        :data-active="rightPaneMode === 'browser' || undefined"
        :aria-pressed="rightPaneMode === 'browser'"
        id="bot-open-embedded-browser" aria-label="打开或收起内置受控浏览器" title="打开或收起内置受控浏览器"
        @click="toggleBrowserPane()"
      >
        <Globe :size="13" aria-hidden="true" />
        <span class="bot-browser-label">浏览器</span>
        <span
          v-if="activeHandoffRound && rightPaneMode !== 'browser'"
          class="bot-top-canvas-dot"
          aria-label="等待人工接管"
        />
      </Button>
      <div
        v-if="view && !isOverview && validLogicalCanvasCount > 0 && settingsOwner"
        class="bot-topbar-pane-segment topbar-no-drag"
        role="group"
        aria-label="右侧面板切换"
      >
        <button
          type="button"
          class="bot-topbar-seg-btn tabular-nums"
          :data-active="rightPaneMode === 'canvas' || undefined"
          :aria-pressed="rightPaneMode === 'canvas'"
          title="切换画布面板"
          @click="(event: MouseEvent) => toggleCanvasFromTopbar(event.currentTarget as HTMLElement | null)"
        >
          <LayoutPanelTop :size="13" aria-hidden="true" />
          <span class="bot-topbar-seg-label">画布</span>
          <span class="bot-topbar-seg-count">{{ validLogicalCanvasCount }}</span>
          <span v-if="hasUnreadCanvasUpdates && rightPaneMode !== 'canvas'" class="bot-top-canvas-dot" aria-label="有新版画布" />
        </button>
        <button
          type="button"
          class="bot-topbar-seg-btn"
          :data-active="allowSettings && rightPaneMode === 'settings' || undefined"
          :aria-pressed="allowSettings && rightPaneMode === 'settings'"
          :title="selectedOwner.channel ? '频道设置' : '助手设置'"
          id="bot-open-settings" @click="toggleChannelSettings"
        >
          <Settings2 :size="13" aria-hidden="true" />
          <span class="bot-topbar-seg-label">设置</span>
        </button>
      </div>
      <template v-else>
        <Button
          v-if="view && !isOverview && validLogicalCanvasCount > 0"
          type="button"
          size="sm"
          :variant="rightPaneMode === 'canvas' ? 'secondary' : 'ghost'"
          class="bot-topbar-action-pill topbar-no-drag tabular-nums"
          :aria-expanded="rightPaneMode === 'canvas'"
          @click="(event: MouseEvent) => toggleCanvasFromTopbar(event.currentTarget as HTMLElement | null)"
        >
          <LayoutPanelTop :size="13" aria-hidden="true" />
          <span>画布 {{ validLogicalCanvasCount }}</span>
          <span v-if="hasUnreadCanvasUpdates && rightPaneMode !== 'canvas'" class="bot-top-canvas-dot" aria-label="有新版画布" />
        </Button>
        <Button
          v-if="settingsOwner"
          type="button"
          size="icon-sm"
          variant="ghost"
          class="bot-topbar-icon-btn topbar-no-drag"
          :data-active="allowSettings && rightPaneMode === 'settings' || undefined"
          :aria-label="selectedOwner.channel ? '频道设置' : '助手设置'"
          :title="selectedOwner.channel ? '频道设置' : '助手设置'"
          :aria-expanded="settingsVisible"
          id="bot-open-settings" @click="toggleChannelSettings"
        >
          <Settings2 :size="15" aria-hidden="true" />
        </Button>
        <template v-else-if="isOverview && catalog">
          <Button size="icon-sm" variant="ghost" class="bot-topbar-icon-btn topbar-no-drag"
            aria-label="自动化" title="定时计划与只读订阅" aria-haspopup="dialog" :aria-expanded="overviewSection === 'automation'"
            @click="overviewSection = 'automation'"><CalendarClock :size="15" aria-hidden="true" /></Button>
          <Button size="icon-sm" variant="ghost" class="bot-topbar-icon-btn topbar-no-drag"
            aria-label="知识与记忆" title="知识与记忆" aria-haspopup="dialog" :aria-expanded="overviewSection === 'knowledge'"
            @click="overviewSection = 'knowledge'"><BookOpen :size="15" aria-hidden="true" /></Button>
        </template>
      </template>
      <Button
        v-if="profileOwner?.archived"
        type="button"
        size="sm"
        variant="outline"
        class="bot-topbar-action-pill topbar-no-drag"
        @click="archiveObject(profileOwner.id, profileOwner.settings.name, true)"
      >
        <RotateCcw :size="13" aria-hidden="true" /><span>恢复助手</span>
      </Button>
      <Button
        v-if="channelOwner?.archived"
        type="button"
        size="sm"
        variant="outline"
        class="bot-topbar-action-pill topbar-no-drag"
        @click="archiveObject(channelOwner.id, channelOwner.settings.name, true)"
      >
        <RotateCcw :size="13" aria-hidden="true" /><span>恢复频道</span>
      </Button>
    </div>
  </Teleport>

  <template v-if="memoryPage">
    <Teleport v-if="topbarReady" to="#workbench-topbar-center"><strong class="text-xs">记忆与上下文</strong></Teleport>
    <p v-if="dshReadOnlyView || dshWorkbenchView" class="p-6">请在本机工作台查看记忆与上下文。</p>
    <MemoryCenter v-else-if="catalog" :catalog="catalog" :view="view" :draft="editor"
      :can-send="canSend && canChange && hasTask && !hasPendingUploads && !hasFailedUploads && !editor?.reviewDraft &&
        !needsProject && !needsExplicitModel && !imageDispatchBlock && !!recipient && !!availability?.available && !receiving"
      :blocked="!!active || hasReceipt || !!optimisticRound || operation || !!switchingTo"
      :topic-pending="!!switchingTo || (!!selected && !conversationReady && !conversationReadError)"
      :message="errors[selected] || conversationReadError" :switch-mode="switchContext" :distilling="distillBusy"
      :distill-message="distillError || distillNotice" @refresh="refreshConfiguration" @draft="state.changeDraft"
      @references="state.changeTaskDetails({composerReferences:$event})" @handoff="handleGenerateHandoff" @send="send" @distill="handleLearnDistill" />
    <p v-else-if="catalogError" role="alert" class="p-6">{{ catalogError }}</p>
    <LoadingSkeleton v-else class="p-6" variant="detail" label="正在读取助手" />
    <BotHandoffPanel v-if="handoffOpen && view && conv && !dshReadOnlyView && !channelOwner" :key="conv.id"
      v-model:open="handoffOpen" :facts-only="handoffFactsOnly" :view="view" :target-id="recipient?.id"
      :limited="!!runtime && !isExecutableAgentHost(runtime.host)" :active="!!active || hasReceipt" :save-draft="state.saveDraft"
      @busy="handoffBusy=$event" @updated="state.updateHandoff" @opened-new-conversation="handleHandoffOpened" />
  </template>
  <div v-else ref="workspaceRoot"  :data-reading="reading" class="pi-workspace bot-workbench" :data-history="showDesktopNav"
    :data-settings="showSettingsPane" :data-dragging="splitterDragging || undefined" :data-resetting="resettingWidth || undefined">
    <SplitterGroup class="bot-splitter-group" direction="horizontal" :keyboard-resize-by="1">
      <template v-if="navMounted && catalog && wideNav">
        <SplitterPanel ref="navPanelRef" id="bot-nav-pane" :order="1" class="bot-pane bot-pane-nav" :inert="!showDesktopNav" size-unit="px"
          :default-size="layout.navWidth" :min-size="botPaneLimits.nav.min" :max-size="botPaneLimits.nav.max">
          <BotSidebar v-model:selection="assistantSelection" :channel-info="sidebarChannelInfo" :intake-count="pendingIntakes.length" :seen="seenReplies" :blocked="blockedBots" :activity="sidebarActivity" :uncertain="!avatarFresh || isStalled" :direct-assistant="directSource || dshWorkbenchView ? profileOwner?.id : undefined" :source="catalog" :owner="selectedSummary?.ownerId" :last-seen="lastSeen" :pending="operation"
            :switching-owner="switchingOwner" :read-only="dshReadOnlyView"
            @open-setup-guide="openSetupGuide" @focus-setup-guide="focusSetupGuide"
            @pick="selectChannel" @create="newEntry" @move="move"
            @move-direct="moveDirect" @cleanup="requestCleanup" @menu-trigger="rememberMenuTrigger"
            @rename="renameFolder" @remove="deleteFolder" @copy="copyAssistant" @archive="archiveObject"
            @delete-assistant="requestDeleteAssistant" @delete-channel="requestDeleteChannel"
            @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
            @session="newSidebarTopic">
        </BotSidebar>
        </SplitterPanel>
        <SplitterResizeHandle class="bot-splitter" :hit-area-margins="splitterMargins" aria-label="调整话题管理区宽度" title="拖动调整宽度，双击恢复默认"
          v-on="navEvents" />
      </template>

      <SplitterPanel id="bot-main-pane" :order="2" class="bot-pane bot-pane-main relative" :min-size="35">
        <LoadingIndicator v-if="switchingTo" active placement="overlay" class="z-10" :label="switchLabel" :delay="160" />
        <section ref="conversationStage" tabindex="-1" :inert="!!switchingTo" :aria-busy="!!switchingTo"
          v-workbench-arrival="isOverview && overviewSnapshot ? 'overview' : undefined" class="pi-stage bot-stage">
      <p v-if="moveNotice" class="bot-move-notice" role="status">{{ moveNotice }}</p>
      <p v-if="deleteNotice" class="muted px-3 py-2 text-sm" role="status">{{ deleteNotice }}</p>
      <div v-if="catalogError" class="bot-notice" role="alert">{{ catalogError }} <Button size="sm" variant="ghost" @click="state.refreshCatalog()">重新加载</Button></div>
      <p v-if="sessionActionError" class="bot-notice" role="alert">{{ sessionActionError }}</p>
      <div v-if="visualDraftNotice" class="bot-notice" role="status">{{ visualDraftNotice }}</div>
      <div v-if="newVersionToast" class="bot-canvas-toast" role="status">
        <span class="truncate">《<MarkdownReading mode="summary" :source="newVersionToast.title" />》已更新至 <strong class="tabular-nums">v{{ newVersionToast.version }}</strong></span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="h-6 px-2 text-xs"
          @click="visualization.openCanvas({ logicalId: newVersionToast.logicalId, version: newVersionToast.version })"
        >
          查看
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="忽略提示" @click="dismissCanvasToast">
          <X :size="13" aria-hidden="true" />
        </Button>
      </div>
      <BotSetupGuidePanel
        v-if="setupGuideOpen && !dshReadOnlyView"
        @vue:mounted="focusSetupGuide"
        @close="closeSetupGuide"
        @catalog-changed="state.refreshCatalog(); refreshOverview()"
        @open-entity="openAppliedSetupEntity"
      />
      <div v-else-if="selected && !conversationReady" class="bot-conversation-shell">
        <div v-if="conversationReadError" class="bot-start">
          <p role="alert">{{ conversationReadError }}</p>
          <Button variant="outline" @click="retryConversation">重试读取</Button>
        </div>
        <BotConversationLoading v-else-if="!expired" :key="selected" :layout="conversationLoadingLayout"
          :show-composer="!selectedSummary?.archived && !dshReadOnlyView" />
      </div>
      <div v-else-if="isOverview && catalog && !hasActiveAssistants && !overviewItems.length && !overviewSection &&
        !route.query.collaboration && !route.query.worktrees && route.query.overviewTab !== 'delegations'" class="bot-start">
        <BotAvatar :size="70" />
        <h2>{{ dshReadOnlyView ? '暂无可查阅的助手' : '开始搭建你的第一组助手与频道' }}</h2>
        <p v-if="dshReadOnlyView" class="muted">请在 YSS 工作台「本机设置 → 本机与诊断」授权 DSH 后重新连接，即可新建助手。</p>
        <p v-else class="muted">选择内置模板创建助手或协作频道，也可以手工填写职责与分工。</p>
        <div class="mt-2 flex flex-wrap justify-center gap-2">
          <Button v-if="!dshReadOnlyView" type="button" data-setup-launch @click="openSetupGuide">
            <Layers :size="15" aria-hidden="true" /><span>从模板创建</span>
          </Button>
          <Button v-if="!pageActionsInToolbar && !dshReadOnlyView" type="button" variant="outline" @click="newEntry('assistant', $event.currentTarget)">
            <Plus :size="15" aria-hidden="true" /><span>手工填表新建</span>
          </Button>
          <Button variant="ghost" @click="router.replace({ query: { collaboration: 'history' } })">协作记录</Button>
        </div>
      </div>
      <BotOverviewPanel v-else-if="isOverview" ref="overviewRef"
        v-model:filters="overviewFilters"
        v-model:section="overviewSection"
        v-model:recent-tab="recentTab"
        :items="overviewItems"
        :collaborations-unavailable="overviewSnapshot?.collaborationsUnavailable"
        :sessions="overviewSessions" :session-blocked="overviewSessionBlocked"
        @pin="toggleSessionPin" @rename="renameSession" @archive="requestTopicArchive"
        :archived-recent="overviewSnapshot?.archivedRecent ?? []"
        :restart-paused-watchers="overviewSnapshot?.restartPausedWatchers"
        :pending-proposals="overviewSnapshot?.pendingProposals"
        :read-only="dshReadOnlyView"
        :total-attention="overviewTotalAttention"
        :bots="overviewSnapshot?.bots ?? []" :assistants="assistantsById"
        :projects="overviewProjects"
        :loading="overviewLoading"
        :error="overviewError"
        :stale="overviewStale"
        :last-read-at="overviewSnapshot?.generatedAt ?? ''"
        @open="openOverviewTarget" @work="openOverviewWork" @board="openOverviewBoard"
        @open-delegation-trace="openDelegationTrace"
        @open-delegation-conversation="openDelegationConversation"
        :stalled="isStalled"
        @open-matter="openChannelTopic"
        @refresh="refreshDirectoryAndOverview(); channelRoster.refresh()"
        @reset-filters="resetOverviewFilters">
        <template #marks>
          <BotPersonalMarks v-if="!dshWorkbenchView"/>
        </template>
      </BotOverviewPanel>
      <div v-else-if="catalog && !view" class="bot-start">
        <BotAvatar :size="70" /><h2>创建你的第一个助手</h2>
        <p class="muted">设置职责后即可发起独立话题，或把助手组成频道。</p>
        <div class="mt-2 flex flex-wrap justify-center gap-2">
          <Button v-if="!dshReadOnlyView" type="button" data-setup-launch @click="openSetupGuide"><Layers :size="15" aria-hidden="true" />从模板创建</Button>
          <Button v-if="!pageActionsInToolbar && !dshReadOnlyView" type="button" variant="outline" @click="newEntry('assistant', $event.currentTarget)"><Plus />手工填表新建</Button>
        </div>
      </div>
      <div v-else-if="view && conv" :key="conv.id" class="contents">
        <template v-if="channelOwner">
          <header class="matter-channel-bar">
            <Button id="matter-channel" class="bot-header-action" type="button" size="sm" variant="ghost" :title="channelOwner.settings.name" @click="memberDialog?.show('list')">
              <Hash aria-hidden="true" /><span class="truncate">{{ channelOwner.settings.name }}</span>
            </Button>
            <div v-if="!channelRoster.summaryOnly" class="channel-identity">
              <Button v-if="!conv.checkout && !conv.archived && !conv.unavailableProject && channelRoster.canManage && !dshWorkbenchView" type="button"
                variant="outline" size="sm" class="bot-header-action channel-bind-main" :disabled="!canChange"
                :aria-label="'绑定主工程' + (channelMain ? ' ' + channelMain.name : '')"
                :title="'当前话题仅使用材料，点击核对并绑定主工程 ' + (channelMain?.name ?? '')" @click="bindChannelMain">
                <Folders aria-hidden="true" /><span class="truncate">绑定 {{ channelMain?.name ?? '主工程' }}</span>
              </Button>
              <span v-else class="channel-project truncate" :title="channelProjectLabel">{{ channelProjectLabel }}</span>
              <button type="button" class="bot-header-action channel-roster" aria-label="频道成员与设置" :title="roster.length + ' 位成员'" @click="showChannelSettings">
                <BotAvatar v-for="m in roster.slice(0,3)" :key="m.id" :identity="m.id" :avatar="m.avatar" :size="22" />
                <small v-if="roster.length > 3">+{{ roster.length - 3 }}</small>
              </button>
              <BotChannelMembers :key="conv.id" ref="memberDialog" :members="roster" :channel="channelOwner.settings.name"
                :channel-id="channelOwner.id" :can-inspect="channelRoster.canManage"
                :editable="channelRoster.canManage && canChange" @edit="editChannelMember" />
            </div>
            <span class="flex-1" aria-hidden="true" />
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button type="button" size="icon-sm" variant="ghost" class="bot-header-action" aria-label="更多频道操作" title="更多频道操作">
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="max-w-[min(320px,88vw)]">
                <template v-if="!channelRoster.summaryOnly">
                  <p class="px-2 py-1 text-xs text-muted-foreground break-all">{{ channelProjectLabel }} · {{ roster.length }} 位成员</p>
                  <DropdownMenuItem @select="memberDialog?.show('list')">查看成员</DropdownMenuItem>
                  <DropdownMenuItem v-if="channelRoster.canManage" @select="memberDialog?.show('history')">配置历史</DropdownMenuItem>
                  <DropdownMenuItem @select="showChannelSettings"><Settings2 />频道设置</DropdownMenuItem>
                  <DropdownMenuItem v-if="canCleanChat && view?.retainedTraces?.length" @select="chatHistory?.showTraces()">查看保留的执行追踪</DropdownMenuItem>
                  <DropdownMenuItem v-if="canCleanChat" variant="destructive" :disabled="operation" @select="chatHistory?.clear()">
                    <Trash2 />清空当前话题聊天记录
                  </DropdownMenuItem>
                </template>
                <DropdownMenuItem :disabled="channelRoster.loading" @select="channelRoster.refresh(); refreshConversationDelegations(conv.id)">
                  <RotateCcw />刷新频道
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </header>
          <p v-if="channelRoster.readError" role="alert" class="bot-notice">{{ channelRoster.readError }} <Button variant="outline" @click="channelRoster.refresh()">重新读取</Button></p>
          <p v-if="channelRoster.notice" role="status" class="bot-notice">{{ channelRoster.notice }}</p>
          <p v-if="isStalled" role="status" class="bot-notice">工作台服务停滞，暂停新工作。已有任务仍可按权限停止。</p>
        </template>
        <template v-else-if="directSource && profileOwner">
          <BotDirectBar :activity="directActivity" :unread="directUnread" :uncertain="!avatarFresh"
            :key="directSource" :assistant="profileOwner" :scope="accessSummary"
            :offline="directOffline" :unavailable="!!readinessError || availability?.available === false"
            :readiness="runtimeState.label" :active="active" :stopped="!!stoppedDirect"
            :stopping="active?.status === 'stopping' || !!state.stopRequests[conv.id]"
            :service="[runtimeLabel, runtimeModelLabel, directReadError || conversationReadError || readinessError || availability?.message ||
              (directOffline ? '服务中断' : runtimeState.label)].filter(Boolean).join(' · ')"
            :busy="inFlight.has(selected) || hasReceipt"
            @scope="showScope" @check="checkDirectService" @retry="retryDirectReply"
            @stop="handleStopButtonClick" />
        </template>
        <header v-else-if="dshWorkbenchView && profileOwner && !conv.delegationIsolated"
          class="matter-channel-bar flex min-w-0 items-center gap-2 px-3 text-xs" aria-label="助手状态">
          <BotLiveAvatar :avatar="profileOwner.settings.avatar" :identity="profileOwner.id" :size="26"
            :idle-face="profileOwner.settings.idleFace" scene="direct" @sleeping="compactSleeping = $event" :state="directActivity?.phase" :unread="directUnread"
            :pulse="directActivity?.animate ? directActivity.version : undefined" :uncertain="!avatarFresh || directOffline" />
          <strong class="truncate">{{ profileOwner.settings.name }}</strong>
          <span role="status" class="shrink-0 text-muted-foreground">{{ directOffline || !avatarFresh ? '状态待核对' : directLabel || (compactSleeping ? '休眠中' : '空闲') }}</span>
        </header>
        <p v-if="focusedRoundMissing" id="bot-origin-unavailable" class="bot-notice" tabindex="-1" role="status">原轮次已不可读取，可在当前话题核对其他记录。</p>

        <div
          v-if="conv.delegationIsolated || convDelegations?.isolatedTask"
          class="mx-auto mt-1.5 flex w-[var(--bot-width)] flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#3e6ae1]/25 bg-[#edf2ff]/70 px-3 py-1.5 text-xs dark:border-primary/30 dark:bg-primary/10"
          role="region"
          aria-label="隔离委派会话信息"
        >
          <div class="flex flex-wrap items-center gap-1.5 min-w-0">
            <span class="inline-flex size-5 items-center justify-center rounded-md bg-white/85 text-[#3e6ae1] dark:bg-primary/20 dark:text-primary" aria-hidden="true">
              <GitBranch :size="12" />
            </span>
            <strong class="text-[12px] text-[#1e429f] dark:text-foreground">隔离委派会话</strong>
            <template v-if="convDelegations?.isolatedTask">
              <span class="text-[11.5px] text-[#1e429f]/80 dark:text-muted-foreground">
                来自 {{ convDelegations.isolatedTask.task.callerAssistantNameSnapshot }} · 深度 {{ convDelegations.isolatedTask.task.hopDepth }}
              </span>
              <span v-if="convDelegations.isolatedTask.task.sourceTombstone" class="text-[11.5px] text-muted-foreground">
                · 原主会话已删除（{{ convDelegations.isolatedTask.task.sourceTombstone.title }}）
              </span>
            </template>
          </div>
          <div class="flex flex-wrap items-center gap-1 shrink-0">
            <Button
              v-if="convDelegations?.isolatedTask && !convDelegations.isolatedTask.task.sourceTombstone"
              type="button"
              size="sm"
              variant="outline"
              class="h-6 bg-white/80 px-2 text-[11px] dark:bg-transparent"
              @click="openDelegationConversation(convDelegations.isolatedTask.task.rootConversationId)"
            >
              返回主会话
            </Button>
            <Button
              v-if="convDelegations?.isolatedTask && !dshReadOnlyView"
              type="button"
              size="sm"
              variant="ghost"
              class="h-6 px-2 text-[11px]"
              @click="openDelegationTrace(convDelegations.isolatedTask.task.traceId, convDelegations.isolatedTask.task.id)"
            >
              调用树
            </Button>
          </div>
        </div>

        <BotContextBanners
          :view="view"
          :is-channel="Boolean(channelOwner)"
          :runtime="runtime"
          :read-only="dshReadOnlyView"
          :distill-busy="distillBusy"
          :distill-error="distillError"
          :distill-notice="distillNotice"
          @switch-runtime="showScope($event, true)"
          @open-fresh-conversation="openFreshConversationForOwner"
          @retry-distill="handleLearnDistill"
          @clear-distill-banner="clearDistill"
        />
        <BotHandoffPanel
          v-if="!dshReadOnlyView"
          :key="conv.id"
          v-model:open="handoffOpen"
          :facts-only="handoffFactsOnly"
          :view="view"
          :limited="!!runtime && !isExecutableAgentHost(runtime.host)"
          :target-id="recipient?.id"
          :active="!!active || hasReceipt"
          :save-draft="state.saveDraft"
          @busy="handoffBusy = $event"
          @updated="state.updateHandoff"
          @opened-new-conversation="handleHandoffOpened"
        />
        <BoardContext v-if="!dshReadOnlyView && channelOwner && !channelOwner.archived" v-model:trip="boardTrip" :mobile-tools="mobileBoardTools" :archived="conv.archived" :conversation="conv.id" :owner="conv.ownerId"
          :rounds="view.rounds" :draft="editor?.text??''" :pane="settingsOpen && !settingsVisible ? 'closed' : rightPaneMode"
          :unsaved="settingsVisible && settingsHasUnsavedChanges" :busy="!!active || hasReceipt || !editor"
          @draft="(ids,text)=>state.chooseRecipients(ids,text)" @save="async done=>{if(conv && (conv.archived || await state.saveDraft(conv.id))) done()}"/>
        <div class="bot-conversation-shell">
          <div ref="messageArea" v-scroll-edges class="bot-conversation scroll-fade-y" :aria-label="channelOwner ? '频道消息' : '助手消息'">
            <BotHandoffSummary
              v-if="conv.handoffSource && conv.handoffSummary && !isInvalidatedSession && !timeline.length && !intakeItems.length && !optimisticRound"
              :conversation="conv" introduction @choose-conversation="readConversation"
            />
            <div v-else-if="!timeline.length && !intakeItems.length && !(view.setupProposals?.length) && !(conv.branchHistory?.length) && !optimisticRound" class="bot-start" :class="{ 'channel-start': channelOwner }" :style="starterCases.length ? 'max-width: 620px' : undefined">
              <template v-if="!channelOwner">
                <BotAvatar :avatar="profileOwner?.settings.avatar" :identity="profileOwner?.id" :size="60" />
                <h2>与 {{ profileOwner?.settings.name ?? '助手' }} 开启新话题</h2>
              </template>
              <p v-if="channelOwner || profileOwner?.settings.title !== profileOwner?.settings.name" class="muted text-xs">
                {{ channelOwner ? channelOwner.settings.title || '直接说出目标。需要协作时由协调员按技能调用成员。' : profileOwner?.settings.title || '独立对话上下文，共享记忆、技能与工作区' }}
              </p>
              <details v-if="channelOwner && !channelRoster.summaryOnly" :key="conv.id" class="channel-roster">
                <summary>成员与职责 · {{ roster.length }}</summary>
                <ul>
                  <li v-for="m in roster" :key="m.id">
                    <BotAvatar :avatar="m.avatar" :identity="m.id" :size="26" />
                    <div><strong>{{ m.name }}</strong>
                      <span v-if="m.answers">默认答复</span><span v-if="m.coordinator">{{ m.dedicated ? '专职协调' : '兼任协调' }}</span>
                      <p :title="m.duty">{{ m.duty }}</p>
                    </div>
                  </li>
                </ul>
              </details>
              <span v-else-if="channelOwner && channelRoster.initializing" class="channel-roster invisible" aria-hidden="true">成员与职责</span>
              <div v-if="starterCases.length && !conv.archived && !dshReadOnlyView && !dshHistoryOnly" class="mt-2 w-full space-y-2 text-left">
                <div class="flex items-center justify-center gap-1 text-[11px] text-muted-foreground">
                  <span>典型起步案例</span>
                  <HelpTip text="点击「填入」带入底部输入框，可按当前工程或任务补充细节后发送；悬停「?」查看完整提示词与预期产出。" label="查看案例说明" />
                </div>
                <div class="grid gap-2 sm:grid-cols-2">
                  <div
                    v-for="(item, idx) in starterCases"
                    :key="idx"
                    class="flex flex-col justify-between gap-1.5 rounded-lg border border-border/80 bg-card/85 px-3 py-2 transition-colors hover:border-primary/40"
                  >
                    <div class="flex items-center justify-between gap-1.5">
                      <div class="flex min-w-0 items-center gap-1">
                        <span class="truncate text-xs font-semibold text-foreground">{{ item.title }}</span>
                        <HelpTip
                          mode="popover"
                          :title="item.title"
                          :text="item.prompt"
                          :meta="item.expectedOutcome ? `预期产出：${item.expectedOutcome}` : undefined"
                          :label="`查看案例 ${item.title} 详情`"
                        />
                      </div>
                      <Button type="button" variant="outline" size="xs" class="shrink-0" @click="applyStarterCase(item.prompt, item.recipientIds)">
                        填入
                      </Button>
                    </div>
                    <p class="m-0 line-clamp-1 text-[11px] text-muted-foreground">{{ item.prompt }}</p>
                  </div>
                </div>
              </div>
              <Button v-else-if="profileOwner && !conv.archived && !editor?.text && !dshReadOnlyView && !dshHistoryOnly" type="button" variant="outline" size="xs"
                @click="applyStarterCase('目标：梳理待处理事项\n预期交付：列出结论、依据和待确认问题')">采用首条任务示例</Button>
            </div>
            <div v-else :key="conv.id" ref="messageList" class="bot-messages">
              <BotBranchHistory
                v-if="conv.branchSource && conv.branchHistory?.length"
                :conversation-id="conv.id"
                :source="conv.branchSource"
                :turns="conv.branchHistory"
                @open-source="(conversationId, roundId) => openSource(conversationId, roundId)"
              />
              <div v-for="item in pendingIntakes" :key="item.id" class="bot-notice">
                <span class="truncate">未发送 · {{ item.draft.text }}</span>
                <Button v-if="!item.origin && ['clarify','scaffold'].includes(item.kind)" size="xs" variant="outline"
                  :disabled="!canEditIntake || receiving" @click="linkQuestion(item)">补充原消息</Button>
                <Button size="xs" variant="outline" :disabled="!canEditIntake || receiving" @click="restoreInput(item)">放回输入框</Button>
              </div>
              <Button v-if="view.rounds.length > roundLimit"  size="sm" variant="outline" :disabled="loadingHistory" @click="loadEarlier">查看更早任务（还有 {{ view.rounds.length - roundLimit }} 轮）</Button>
              <BotWindow v-if="timeline.length" v-slot="{ item: job }" ref="roundWindow" :items="timeline" :scope="conv.id" :gap="12"
                :identity="job => job.id" :version="job => 'topics' in job ? job.createdAt : job.updatedAt" :estimate="estimateRound" :keep="keepRound" :target="jumpRound">
                <ChannelInfoAnswer v-if="'topics' in job" :item="job"
                  :suggest="job.id === timeline.at(-1)?.id && canSuggestChannelQuery" @draft="suggestChannelQuery"
                  :review-home="job.id === timeline.at(-1)?.id && !!homeSetup && !active && canChange &&
                    job.channelVersion === (channelOwner?.version ?? 0) && !homeBindingsDirty"
                  @home="homeSetup?.show(job.homeDraft)" />
                <template v-else-if="'pending' in job">
                  <BotDirectMessage v-if="directSource && profileOwner" :item="job" :assistant="profileOwner" :offline="directOffline"
                    @progress="openDirectProgress" @restore="restoreDirectText" />
                </template>
                <template v-else>
                <ConsultationStatus v-if="job.bot.consultation?.root === job.id" :root="job" :rounds="view.rounds" :members="members"
                  :allow-retry="channelRoster.canManage && !active && !hasReceipt && canChange && !isInvalidatedSession"
                  @refresh="state.open(conv.id)" />
                <BotRoundCard :job="job" :failure-version="avatarFresh ? failures.get(job.id) : undefined" @failure-seen="markFailureSeen" :unread-event-id="selectedReply?.jobId === job.id && selectedReply.eventId > (seenReplies[selectedReply.conversationId] ?? 0) ? selectedReply.eventId : undefined"
                  :inspect-trace="!returningToChannelTask && route.query.record === 'trace' && !!route.query.board && route.query.conversation === conv.id && route.query.round === job.id"
                  @read="rememberReply" @activity="updateRoundActivity" :live-hint-ready="liveHintReady && active?.id === job.id"
                  :show-next="canContinueOverview && view.rounds.at(-1)?.id === job.id"
                  :next-title="nextAttention?.kind === 'collaboration' ? nextAttention.collaboration.title : nextAttention?.title" @next="openNextAttention" :archived="conv.archived || isInvalidatedSession || dshHistoryOnly"
                  :avatar="assistantsById.get(job.bot.assistantId)?.settings.avatar"
                  :has-inline-request="hasIntake(job.id)" :channel-action="channelAction(job)"
                  :prepare-action="prepareLabel(job)" @prepare="turn.prepare(turn.action(job))"
                  :channel-action-disabled="receiving || !!optimisticRound || !canEditIntake || view.intakeVersion === undefined && !hasReceipt"
                  :unsupported-continuation="view.intakeVersion === undefined && channelRoster.canManage"
                  :can-change-retry-model="failedChannelRequest(job) && !standardInitialization(job.bot.prompt) && !job.bot.images?.length && !job.bot.composerReferences?.length && job.bot.runtime.host === 'pi' && channelRoster.canManage && !dshWorkbenchView"
                  :stop-pending="state.stopRequests[conv.id] === job.id"
                  :focus-question="routeRound === job.id ? routeQuestion : undefined"
                  :allow-removal="canCleanChat && !operation && job.status !== 'recoveryRequired' && !job.bot.gitPending && !job.bot.gitPushPending" @remove-round="chatHistory?.remove($event)"
                  :needs-review="!dshReadOnlyView && unreviewedRounds.has(job.id)" @reviewed="reviewInterruptedRound(job.id)"
                  :source-message="sourceMessage?.roundId === job.id ? sourceMessage : undefined"
                  :can-branch="conv.contextMode !== 'temporary' && !channelOwner && !dshReadOnlyView && !isInvalidatedSession"
                  :branch-busy="branchBusy || operation"
                  :is-latest-round="view.rounds[view.rounds.length - 1]?.id === job.id"
                  :stalled="isStalled"
                  :can-fill-assistant-ui="canAppendVisualDraft"
                  :append-assistant-ui="text => appendAssistantUiToDraft(job.id, text)"
                  :send-trace-fix-turn="sendTraceFixTurn"
                  :structured-inputs="inputsByRound.get(job.id) ?? noInputs"
                  :is-following="() => autoScroll.following.value" @locate-input="revealInput" @pin-history="autoScroll.pin"
                  :round-canvases="canvasesByRound.get(job.id)"
                  :latest-version-by-logical="latestVersionByLogical"
                  :prepare-question-continuation="isInvalidatedSession ? undefined : prepareQuestionContinuation"
                  @quote="addReference" @source="openReference" @continue="prepareFollowup"
                  @branch="handleBranchTopic"
                  @context="onContext"
                  @open-embedded-browser="openBrowserPane(false)"
                  @structured-inputs-updated="updateStructuredInputs"
                  @updated="state.updateRound" />
                <ChannelHistoryShare v-if="channelOwner && channelRoster.canManage && canChange && !isInvalidatedSession && !conv.archived &&
                  job.bot.routingScope && !job.bot.topicAudience && !job.bot.matterId && !job.bot.consultation && job.status !== 'running'"
                  :job="job" :members="members" />
                <details v-if="view.continuationHistory?.some(h => h.rootRoundId === job.id)" class="mx-auto max-w-3xl px-3 text-xs text-muted-foreground">
                  <summary class="cursor-pointer">历史处理记录（{{ view.continuationHistory.filter(h => h.rootRoundId === job.id).length }} 条）</summary>
                  <p v-for="h in view.continuationHistory.filter(h => h.rootRoundId === job.id)" :key="h.id + ':' + h.revision" class="my-2 whitespace-pre-wrap break-words">{{ h.createdAt }} · {{ h.status || h.reason }} {{ h.text }} {{ h.supplements?.join('\n') }}</p>
                </details>
                <Button v-if="previewResume?.id === job.id && !dshWorkbenchView && !channelRoster.summaryOnly &&
                    !channelRoster.capabilities.some(m => m.assistantId === job.bot.assistantId && m.tools.preview)"
                  type="button" variant="outline" size="sm" class="my-1" @click="openChannelSkills()">检查原型预览授权</Button>
                <SkillCard v-for="card in skillsByRound.get(job.id)" :key="card.id + ':' + card.revision"
                  :can-stop-waiting="canEditIntake && active?.id === job.id && job.status === 'waitingInput' && !state.stopRequests[conv.id]"
                  :channel-continuation="!!channelAction(job)" :continuation-blocked="skillContinuationBlocked(job)" @continue="continueChannel(job, card.id)"
                  :card="card" :cards="skillCards" :read-only="!canWriteVisualSession"
                  v-bind="draftApplicationTarget(job)" :can-revise="!active && !isStalled"
                  @inspect="inspectSkill" @changed="handleConversationCardChanged" @draft="text => fillSkillDraft(card,text)" />
                <BotStructuredInputCard collapsible
                  v-for="card in formsByRound.get(job.id)"
                  :id="'structured-input-' + card.id"
                  :key="card.id + ':' + card.revision"
                  :card="card"
                  :read-only="dshReadOnlyView || conv.archived"
                  @changed="handleConversationCardChanged"
                />
                <BotSetupProposalCard
                  v-for="prop in proposalsByRound.get(job.id)"
                  :key="prop.id"
                  :proposal="prop"
                  :read-only="dshReadOnlyView"
                  @changed="handleConversationCardChanged"
                  @open-entity="openAppliedSetupEntity"
                  @fill-draft="text => state.changeDraft(text)"
                />
                <BotDelegationCard :stalled="isStalled" @open-matter="openChannelTopic"
                  v-if="delegationsByRound.has(job.id)"
                  :items="delegationsByRound.get(job.id)!"
                  :assistants="assistantsById"
                  :read-only="dshReadOnlyView"
                  @open-trace="openDelegationTrace"
                  @open-conversation="openDelegationConversation"
                  @changed="refreshConversationDelegations(conv.id)"
                />
                </template>
              </BotWindow>
              <BotDelegationCard :stalled="isStalled" @open-matter="openChannelTopic"
                v-if="delegationsByRound.has('')"
                :items="delegationsByRound.get('')!"
                :assistants="assistantsById"
                :read-only="dshReadOnlyView"
                @open-trace="openDelegationTrace"
                @open-conversation="openDelegationConversation"
                @changed="refreshConversationDelegations(conv.id)"
              />
              <BotStructuredInputCard collapsible
                v-for="card in orphanForms" :id="'structured-input-' + card.id"
                :key="card.id + ':' + card.revision"
                :card="card"
                :read-only="dshReadOnlyView || conv.archived"
                @changed="handleConversationCardChanged"
              />
              <BotSetupProposalCard
                v-for="prop in proposalsByRound.get('')"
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
              <article v-if="optimisticRound" class="bot-round bot-round-optimistic" aria-live="polite">
                <div class="bot-user">
                  <div class="min-w-0">
                    <div v-if="optimisticRound.images?.length" class="bot-user-images"
                      :data-count="Math.min(6, optimisticRound.images.length)" aria-label="已附带图片">
                      <AuthenticatedMediaImage
                        v-for="img in optimisticRound.images"
                        :key="img.mediaId"
                        :url="userMediaAssetUrl(conv.id, img.mediaId)"
                        :alt="img.name"
                        :download-name="img.name"
                      />
                    </div>
                    <p v-if="optimisticRound.prompt">{{ optimisticRound.prompt }}</p>
                    <div v-if="optimisticRound.references.length" class="flex flex-wrap gap-1.5 px-3 py-1 text-xs" aria-label="本轮引用">
                      <span v-for="ref in optimisticRound.references" :key="ref.kind + ':' + ref.id"
                        class="max-w-full rounded-md border px-1.5 py-0.5 break-all">
                        {{ composerReferenceLabel(ref) }}
                      </span>
                    </div>
                  </div>
                  <!-- Reserve the same space as the copy, source and quote actions after acceptance. -->
                  <div class="bot-user-actions" aria-hidden="true">
                    <span v-if="optimisticRound.prompt.trim() || optimisticRound.references.length" />
                    <span v-if="optimisticRound.reference" />
                    <span />
                  </div>
                </div>
                <section class="bot-round-assistant">
                  <BotRoundHeading :identity="optimisticRound.assistantId" :name="optimisticRound.assistantName"
                    :avatar="optimisticRound.avatar" running>
                    <span class="muted" role="status"><BotRunStatus sending /></span>
                  </BotRoundHeading>
                </section>
              </article>
            </div>
          </div>
          <BotHistoryRail v-if="editorPanel && messageList && view.rounds.length" :key="conv.id"
            :rounds="view.rounds" :top-for="id => roundWindow?.topFor(id)" :viewport="editorPanel" :list="messageList"
            :dsh-read-only="dshReadOnlyView" @jump="jumpToMessage" />
          <Transition name="workbench-feedback">
            <Button v-if="scrolledAway && view.rounds.length" type="button" size="icon-sm" variant="outline"
              class="bot-latest-pill" :aria-label="latestLabel" :title="latestLabel" @click="returnToLatest">
              <ArrowDown aria-hidden="true" />
              <span v-if="unseenUpdates > 0" class="bot-latest-dot" aria-hidden="true" />
            </Button>
          </Transition>
        </div>
        <div v-if="dshHistoryOnly" class="bot-composer flex items-center justify-between gap-2 text-sm">
          <span class="text-muted-foreground">{{ runtimeLabel }} · 历史只读</span>
          <Button v-if="!dshReadOnlyView" variant="outline" size="sm" @click="newEntry('assistant', $event.currentTarget)">新建 DSH 助手</Button>
        </div>
        <div v-else-if="conv.archived" class="bot-composer">
          <p v-if="errors[conv.id] && !sessionActionError" class="bot-notice" role="alert">{{ errors[conv.id] }}</p>
          <details v-if="!dshReadOnlyView && editor && (hasTask || selectedRecipients.length)" class="max-h-[32dvh] overflow-auto text-[13px]">
            <summary class="cursor-pointer">原话题草稿 · 查看未发草稿</summary>
            <p class="whitespace-pre-wrap break-words">{{ editor.text }}</p>
            <p v-if="selectedRecipients.length">原接收人 · {{ selectedRecipients.map(id => nameOf(id, members)).join('、') }}</p>
            <p v-if="editor.images?.length">{{ editor.images.map(file => file.name).join('、') }} · 附件保留在原会话</p>
            <Button v-if="channelOwner && channelOwner.currentId !== conv.id && !channelOwner.archived" variant="outline" size="sm" @click="transferDraft">带入当前频道</Button>
          </details>
          <div class="flex flex-wrap items-center justify-between gap-2"><span class="muted">正在查看历史话题</span>
            <DropdownMenu v-if="channelOwner && histories.length">
              <DropdownMenuTrigger as-child><Button type="button" size="sm" variant="outline">历史话题</Button></DropdownMenuTrigger>
              <DropdownMenuContent><DropdownMenuItem v-for="item in histories" :key="item.id" @select="readConversation(item.id)">{{ item.title }}</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
            <Button v-if="channelOwner && channelOwner.currentId !== conv.id" variant="outline" @click="state.choose(channelOwner.currentId)">返回当前话题</Button>
            <Button v-else-if="profileOwner && !profileOwner.archived && !dshReadOnlyView" variant="outline"
              :disabled="operation || state.sessionBlocked(conv.id)" @click="toggleSessionArchive(conv)">恢复话题</Button>
          </div>
        </div>
        <div v-else class="bot-composer bot-live-composer">
          <div class="bot-draft-options" role="group" aria-label="任务选项与发送预览">
          <DraftRecoveryNotice v-if="editor && !dshReadOnlyView" :key="draftKey" :copies="editor.copies"
            :current-origin="state.currentDraftOrigin.value" :changed-origin="state.reviewOriginChanged.value"
            :server="editor.reviewAgainst" :reviewing="editor.reviewDraft" :cache-failed="editor.cacheFailed"
            :busy="!!editor.saving || hasReceipt || inFlight.has(selected) || receiving || hasPendingUploads || hasFailedUploads || supplementation.busy"
            @choose="state.chooseDraftCopy" @save="state.saveDraft(conv.id, true)" @refresh="state.open(conv.id)" />
          <div v-if="errors[conv.id]" class="bot-notice" role="status">{{ errors[conv.id] }}
            <Button v-if="errors[conv.id]?.startsWith('草稿待保存')" size="sm" variant="ghost" @click="state.saveDraft(conv.id)">重试保存</Button>
          </div>
          <p v-if="mobileVersionWarning" class="bot-notice" role="status">{{mobileVersionWarning}}</p>
          <p v-if="routeReceipt && !routeRound && routeReceipt !== pendingRequestId" id="bot-origin-receipt" class="bot-notice" role="status" tabindex="-1">此入口未找到原请求的受理记录。</p>
          <p v-if="hasReceipt && !inFlight.has(selected)" :id="!routeReceipt || routeReceipt === pendingRequestId ? 'bot-origin-receipt' : undefined"
            class="bot-notice" role="status" tabindex="-1">
            <template v-if="pendingRequestId && state.withdrawableRequest.value === pendingRequestId">
              暂未查到记录，草稿和图片仍锁定。可继续核对，或撤回尚未受理的请求。已受理的任务不受影响。
              <Button v-if="channelRoster.canManage" size="sm" variant="outline" @click="state.verifyReceipt(true)">撤回未受理请求</Button>
            </template>
            <template v-else>上次发送结果待核对。</template>
            <Button size="sm" variant="outline" @click="state.verifyReceipt()">核对回执</Button>
          </p>
          <p v-if="state.stopRequests[conv.id]" id="bot-origin-stop" class="bot-notice" role="status" tabindex="-1">停止结果待核对。
            <Button size="sm" variant="outline" :disabled="inFlight.has(selected)" @click="state.verifyStop()">核对停止状态</Button>
          </p>
          <p v-if="inputPending" class="draft-tip" role="status">{{ channelOwner ? '正在核对发送结果，草稿会保留。' : '正在核对原轮结果。可继续编辑草稿，核对后再发送。' }}</p>
          <p v-else-if="active?.status === 'waitingInput'" class="draft-tip">下一轮草稿 · 本轮请在上方卡片答复或审批</p>
          <div v-else-if="!infoQuery && (availability?.available === false || readinessError)" class="bot-notice space-y-1.5" role="status">
            <p>
              {{ availability?.message || readinessError || runtimeLabel + ' 尚未就绪' }}
            </p>
            <p v-if="piNotReadyKind === 'missing_or_incompatible' && !canManagePi" class="text-xs text-muted-foreground">
              请在本机桌面或本机浏览器工作台安装 / 升级 Pi（或待服务恢复后操作）。
            </p>
            <p v-else-if="piNotReadyKind === 'credentials'" class="text-xs text-muted-foreground">
              请在本机终端运行 <code>pi</code> 并执行 <code>/login</code> 完成登录，然后点击「重新核对凭证」。
            </p>
            <div class="flex flex-wrap items-center gap-1.5">
              <Button
                v-if="piNotReadyKind === 'missing_or_incompatible' && canManagePi"
                size="sm"
                type="button"
                @click="piWizardOpen = true"
              >
                安装 / 升级 Pi
              </Button>
              <Button
                v-if="canRefreshRuntime"
                size="sm"
                variant="ghost"
                type="button"
                @click="refreshRuntime++"
              >
                {{ piNotReadyKind === 'credentials' ? '重新核对凭证' : '重新检测' }}
              </Button>
            </div>
          </div>
          <BotGuiPermissionGuideCard
            v-if="effectiveConvGuiLevel !== 'G0' && !isInvalidatedSession"
            :key="'gui:' + conv.id"
            :gui-level="effectiveConvGuiLevel"
            :embedded-browser-bypass="canBypassCuaDriverForConv"
            :has-active-round="Boolean(active)"
            :has-draft-text="Boolean(editor?.text?.trim())"
            :operation-busy="operation"
            :stalled="isStalled"
            :refresh-trigger="guiPermissionRefreshSignal"
            :driver-missing-trigger="state.driverMissingSignal.value"
            @downgrade-g0="downgradeConversationGuiToG0"
            @retry-send="send"
          />
          <p v-if="channelOwner && !infoQuery && (!recipient || (intent.mode === 'coordinate' && coordinatorUnsupported))" class="bot-notice" role="status">
            {{ coordinatorUnsupported ? '协调成员的运行时不支持协调，请更换。' : '请核对接收人或协调成员。原草稿已保留。' }}
            <Button v-if="!dshReadOnlyView" size="sm" variant="outline" @click="showChannelSettings">频道设置</Button>
          </p>
          <div v-if="conv.inheritance?.pending.length && !isInvalidatedSession && !active" class="bot-notice" role="status">
            <span>本话题与助手设置有差异，请在发送前核对。</span>
            <Button type="button" size="sm" variant="outline" :disabled="!canChange" @click="showScope">核对运行设置</Button>
          </div>
          <div v-else-if="!infoQuery && needsProject && !isInvalidatedSession && !dshReadOnlyView" class="bot-notice" role="status">
            <span v-if="conv.inheritance">请重新选择可用项目，或切换为独立范围。</span>
            <span v-else-if="view.rounds.length">当前话题没有可用项目。请新建话题并绑定项目后发送。原历史和草稿已保留。</span>
            <span v-else-if="!catalog?.projects.length">请先在工作台登记本机工程，再绑定并发送任务。</span>
            <span v-else>发送前请绑定项目。</span>
            <Button v-if="view.rounds.length && !conv.inheritance" type="button" size="sm" variant="ghost" :disabled="!canChange || !!active"
              @click="openFreshConversationForOwner">新建话题</Button>
            <Button v-else-if="!catalog?.projects.length" type="button" size="sm" variant="ghost"
              @click="openReminderSource('/workbench')">前往工作台</Button>
            <Button v-else type="button" size="sm" variant="ghost" aria-haspopup="dialog" @click="showScope">绑定项目</Button>
          </div>
          <Transition name="bot-ref-slide">
            <div v-if="deliveryOpen" class="bot-delivery-panel">
              <div class="bot-delivery-panel-head flex-wrap">
                <Label for="bot-expected-delivery" class="bot-delivery-panel-title">
                  <ListChecks :size="14" aria-hidden="true" />
                  <span>交付要求（每行一项）</span>
                </Label>
                <div class="ms-auto flex items-center gap-1">
                  <Button v-if="deliveryTemplate" type="button" size="xs" variant="ghost" class="text-primary"
                    :disabled="!!deliveryTemplateError" @click="applyDelivery(mergedDelivery)">使用频道模板</Button>
                  <Button type="button" size="xs" variant="ghost" class="text-muted-foreground"
                    :disabled="!editor?.expectedDelivery?.join('\n')" @click="applyDelivery([])">清空</Button>
                  <button type="button" class="bot-delivery-panel-close" aria-label="收起交付要求" @click="deliveryOpen = false">
                    <X :size="13" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p v-if="deliveryTemplate && deliveryTemplateError" role="status" class="text-xs text-destructive">{{ deliveryTemplateError }}</p>
              <Textarea id="bot-expected-delivery" :model-value="editor?.expectedDelivery?.join('\n') ?? ''" rows="2"
                maxlength="4000" placeholder="例如：输出接口变更清单&#10;附带核心回归用例"
                @update:model-value="state.changeTaskDetails({ expectedDelivery: String($event).split('\n') })" />
            </div>
          </Transition>
          <div v-if="supplementation.checking && !supplementation.busy && !dshReadOnlyView" class="flex items-center gap-2 text-xs" role="status">
            <span class="min-w-0 truncate" :title="supplementation.checking.request.text">送达待核对 · {{ supplementation.checking.request.text }}</span>
            <Button size="sm" type="button" variant="outline" :disabled="supplementation.busy" @click="supplementation.send(true)">核对原请求</Button>
          </div>
          <p v-if="preferenceError" class="text-xs text-destructive" role="alert">{{ preferenceError }} <Button size="sm" variant="outline" @click="retryPreferences">重试</Button></p>
          <p v-if="supplementation.notice || (!linkedQuestion && supplementation.running && !supplementation.blocksSend && supplementation.hint)"
            class="break-all text-xs text-muted-foreground" role="status">{{ supplementation.notice || supplementation.hint }}</p>
          <div v-if="linkedQuestion" class="flex flex-wrap items-center gap-2 text-xs">
            <span class="min-w-0 flex-1 truncate">补充原消息 · {{ linkedQuestion.draft.text }}</span>
            <Button size="xs" variant="ghost" @click="linkQuestion()">取消关联</Button>
            <span v-if="hasTask && !canSupplementQuestion" class="basis-full">请核对原消息，只能补充文字。取消关联可另发完整请求。</span>
          </div>
          <Dialog :open="!!supplementation.confirmation" @update:open="!$event && (supplementation.confirmation = undefined)">
            <DialogContent @close-auto-focus.prevent="focusMainDraft">
              <DialogHeader>
                <DialogTitle>中止当前任务并发送？</DialogTitle>
                <DialogDescription>已完成的操作不会回滚。确认原任务停止后，才会向 {{ supplementation.confirmation?.recipient }} 发送新任务。</DialogDescription>
              </DialogHeader>
              <div class="max-h-[40vh] space-y-2 overflow-auto whitespace-pre-wrap break-words text-sm">
                <p>当前任务 · {{ supplementation.confirmation?.prompt }}</p>
                <p>新任务 · {{ supplementation.confirmation?.text }}</p>
                <p v-if="supplementation.confirmation?.waiting" class="text-destructive">中止后，原问题或写入申请将失效。</p>
              </div>
              <DialogFooter>
                <Button variant="outline" @click="supplementation.confirmation = undefined">取消</Button>
                <Button variant="destructive" :disabled="supplementation.disabled || !!linkedQuestion" @click="supplementation.send(false, true)">确认中止并发送</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <BotQueuedNotesBar ref="queuedNotesBar"
            :key="'notes:' + conv.id"
            :initial-draft="queueDrafts[conv.id]"
            @draft="rememberQueueDraft"
            :guidance-job="supplementation.running ? active?.id : undefined"
            :steerable="active?.turnInput === 'ready' && !inputPending && !supplementation.checking"
            :original-prompt="active?.bot.prompt"
            :active-assistant-id="active?.bot.assistantId"
            :independent="!!active?.bot.consultation"
            :channel-members="channelOwner ? composerAssistants : undefined"
            :route-queue="channelOwner ? state.routeQueue : undefined"
            :waiting="active?.status === 'waitingInput'"
            :channel="Boolean(channelOwner)"
            :recipient="recipient && runtime ? { assistantId: recipient.id, expectedRuntime: runtime, expectedDefaultId: channelOwner && !editor?.assistantId ? channelOwner.settings.defaultAssistantId : undefined } : undefined"
            :recipient-label="recipient ? recipient.settings.name + ' · ' + runtimeLabel + ' · ' + runtimeModelLabel : undefined"
            target-kind="conversation"
            :target-id="conv.id"
            :active="Boolean(active)"
            :read-only="dshReadOnlyView || !!(dshWorkbenchView && (!catalog?.capabilities?.dshQueue || runtimeHost !== 'dsh')) || !!conv.archived || isInvalidatedSession || !!(channelOwner && (!channelRoster.canManage || channelRoster.summaryOnly))"
            :project-unavailable="needsProject"
            @changed="state.open(conv.id)"
          />
          <BotDelegationActiveBar :key="'delegation:' + conv.id" :stalled="isStalled"
            :conversation-id="conv.id"
            :data="convDelegations"
            :read-only="dshReadOnlyView"
            v-model:stop-dialog-open="stopDelegationDialogOpen"
            @open-trace="openDelegationTrace"
            @open-conversation="openDelegationConversation"
            @stop-parent-only="confirmStop(false)"
            @stop-parent-and-children="confirmStop(true)"
            @changed="refreshConversationDelegations(conv.id)"
          />
          <div v-if="imageUploadNotice" class="bot-notice" role="status">
            <span>{{ imageUploadNotice }}</span>
            <Button size="sm" variant="ghost" type="button" @click="imageUploadNotice = ''">忽略</Button>
          </div>
          <div v-if="imageDispatchBlock && !isInvalidatedSession && !dshReadOnlyView" class="bot-notice bot-vision-block" role="alert">
            <span>{{ imageDispatchBlock.message }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <Button
                v-if="canSwitchVisionModelInCurrentConv"
                size="sm"
                variant="outline"
                type="button"
                @click="showScope($event, true)"
              >
                {{ imageDispatchBlock.kind === 'host_unsupported' ? '切换运行设置' : '切换视觉模型' }}
              </Button>
              <Button v-else-if="channelOwner" size="sm" variant="ghost" type="button" @click="showChannelSettings">查看成员配置</Button>
              <template v-else>
                <Button size="sm" variant="outline" type="button" :disabled="operation || Boolean(active)" @click="openFreshConversationForOwner">新建视觉话题</Button>
                <Button v-if="conv.contextMode !== 'temporary' && view.rounds.length > 0" size="sm" variant="ghost" type="button" :disabled="(!!active || hasReceipt) && !handoffBusy && !view.handoffDraft" @click="handleGenerateHandoff()">整理交接</Button>
              </template>
              <Button size="sm" variant="ghost" type="button" @click="clearAllDraftImages">移除全部图片</Button>
            </div>
          </div>
          <p v-else-if="totalDraftImageCount > 0 && availability?.available && !needsExplicitModel && hostSupportsUserImages && effectiveModelVision === 'unknown'" class="muted mb-1 text-xs" role="status">
            当前模型未标注视觉能力；发送后若底层模型拒收图片，将自动保留文本与图片草稿。
          </p>
          <div v-if="submissionBlocked && !invalidRecipients.length && (!channelOwner || !channelRoster.summaryOnly)" class="bot-notice" role="alert">
            <div class="min-w-0 flex-1">
              <strong>{{ routeReview.restored ? '请核对恢复草稿的发送范围' : '发送范围已变化，原稿已保留' }}</strong>
              <ul class="mt-1 max-h-28 overflow-auto text-xs break-words">
                <li v-for="change in routeReview.changes" :key="change">{{ change }}</li>
              </ul>
            </div>
            <Button type="button" size="sm" variant="outline"
              :disabled="routeReview.ambiguous || !!channelOwner && !channelRoster.canCoordinate || hasReceipt || !!optimisticRound || !!editor?.reviewDraft || dshReadOnlyView"
              @click="routeReview.confirm">已核对</Button>
          </div>
          <fieldset v-if="opinionSource && !channelRoster.summaryOnly" class="rounded-md border px-3 py-2 text-xs" :disabled="inputPending">
            <legend class="px-1">分享给 {{ recipient?.settings.name }} · {{ selector?.service }}</legend>
            <p class="truncate text-muted-foreground">原问题「{{ opinionSource.prompt }}」 · 只分享勾选的答复文字，不附原图</p>
            <div class="mt-1.5 flex flex-wrap gap-3">
              <label v-for="entry in opinionSource.entries" :key="entry.id" class="flex items-center gap-1.5">
                <Checkbox :model-value="sharedAnswers.includes(entry.roundId)" :disabled="!entry.roundId || inputPending"
                  @update:model-value="state.toggleOpinion(entry.roundId)" />
                {{ entry.name }}{{ entry.roundId ? '' : '（暂不可分享）' }}
              </label>
            </div>
          </fieldset>
          <CurrentVerification v-if="channelOwner && conv && !route.query.team && !conv.archived && !conv.grant &&
            conv.contextMode!=='temporary' && channelRoster.canManage && channelRoster.canCoordinate && !channelRoster.summaryOnly"
            :channel="channelOwner.id" :conversation="conv.id" />
          <div v-if="channelProgress.note" role="status" class="flex flex-wrap items-center gap-2 px-2 pb-1 text-xs">
            <span>{{ channelProgress.note }}</span>
            <Button v-for="choice in channelProgress.choices" :key="choice.id" class="h-auto max-w-full whitespace-normal break-all"
              variant="outline" type="button" size="sm" :disabled="!canSubmitProgress || channelProgress.pending" @click="sendToSpec(choice)">
              {{choice.title}} · {{choice.name}} · {{choice.version.slice(0,12)}} · {{choice.id.slice(0,8)}}
            </Button>
            <RouterLink v-if="channelProgress.specId" class="text-primary underline" :to="{path:'/tasks',query:{view:'scope',project:channelProgress.project},state:{progressSpec:channelProgress.specId}}">需求与验收</RouterLink>
            <Button size="xs" variant="ghost" type="button" @click="channelProgress.note='';channelProgress.choices=[]">关闭</Button>
          </div>
          <div v-if="channelProgress.command" class="px-2 pb-1 text-xs text-muted-foreground">
            {{conv?.checkout?.name}} · {{channelProgress.command.control ? '沿用原委托' : channelProgress.command.verificationOnly ? '仅验收，不修改代码' : '按频道权限研发与验收'}} · 进度记入任务
          </div>
          <VerificationShortcut v-else-if="conv && !conv.archived && !dshReadOnlyView && !linkedQuestion && !route.query.team && editor?.text"
            :key="conv.id" :draft="editor.text" :disabled="!!active || hasReceipt || inputPending || (settingsVisible && settingsHasUnsavedChanges)" />
          <div v-if="channelOwner && catalog && conv && editor?.text && intent.homeSetup && channelRoster.canManage && !dshWorkbenchView" class="px-2 pb-1">
            <span v-if="homeBindingsDirty" class="text-xs text-muted-foreground">接入 Home 前请先保存岗位和工程修改。</span>
            <ReuseHomeTrigger v-else />
          </div>
          <div v-if="channelOwner && editor?.text && intent.needsCapability && channelRoster.canManage" class="px-2 pb-1 text-xs text-muted-foreground">
            <span v-if="intent.warning" class="me-2 warning-text">{{ intent.warning }}</span>
            <Button type="button" variant="link" size="sm" class="h-auto px-0" @click="openChannelSkills()">检查成员能力与授权</Button>
          </div>
          <div v-if="unknownChannelLimit && !conv.archived && canChange && conv.checkout" class="flex items-center gap-2 px-2 text-xs text-muted-foreground">
            本话题沿用旧权限，来源待确认。
            <Button size="sm" variant="link" @click="showScope">核对权限</Button>
          </div>
          <p v-if="intakeNotice" role="status" class="draft-tip">{{ intakeNotice }}</p>
          <div v-if="channelOwner && editor && channelRoster.initializing" class="flex px-2 pb-1 text-xs text-muted-foreground">
            <LoadingIndicator active class="h-6" label="正在读取频道成员" :delay="160" />
          </div>
          <div v-else-if="!channelProgress.command && channelOwner && editor && !channelRoster.summaryOnly && (selectedRecipients.length || (hasTask && (dispatchRoute || intent.mode === 'coordinate')))"
            class="flex flex-wrap items-center gap-1 px-2 pb-1 text-xs">
            <Button v-for="id in selectedRecipients" :key="id" type="button" size="xs" variant="outline"
              :disabled="inputPending || hasReceipt || !!optimisticRound" :aria-label="'移除接收人 ' + state.memberName(id)"
              @click="state.chooseRecipients(selectedRecipients.filter(other => other !== id))">
              {{ state.memberName(id) }} <X />
            </Button>
            <span v-if="hasTask && dispatchRoute && (!selectedRecipients.length || intent.mode !== 'direct')" class="text-muted-foreground break-all">{{ dispatchRoute.destination }}</span>
            <button v-if="hasTask && intent.mode === 'coordinate'" type="button" class="max-w-full truncate text-muted-foreground hover:underline"
              :title="callableMembers.map(state.memberName).join('、')" @click="memberDialog?.show('list')">
              {{ callableMembers.length ? '可调用 ' + callableMembers.map(state.memberName).join('、') : '当前没有可调用成员' }}
            </button>
          </div>
          <div v-if="channelOwner && recipient && !intent.independent && editor?.text && !channelRoster.summaryOnly" class="bot-turn-routing flex flex-wrap items-center gap-2 px-2 pb-1 text-xs text-muted-foreground">
            <span v-if="active || intent.mode === 'coordinate'">{{ channelScopeLabel }}</span>
            <label v-if="writeSummary && !editor.prepared && !editor.previewOnly && !shortDraft && !active && !optimisticRound" class="flex min-w-0 cursor-pointer items-center gap-1.5 text-foreground">
              <Checkbox v-model="approveWrites" :disabled="inputPending || hasReceipt" aria-label="本次允许写入" />
              <span class="break-words">本次允许{{ writeSummary }}</span>
            </label>
            <select v-if="conv.checkout && !recipientUnassigned && intent.mode !== 'coordinate'" v-model="channelProject"
              aria-label="本次接手工程" class="max-w-60 rounded border bg-background px-2 py-1" :disabled="hasReceipt || !!optimisticRound">
              <option value="">按频道和助手设置</option>
              <option value="no_project">本次仅用材料</option>
              <option v-for="p in catalog?.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div v-if="editor && !optimisticRound && !infoQuery && !active && (hasTask || selectedRecipients.length || channelProject)" class="bot-turn-summary" role="status">
            <span v-if="!channelOwner">{{ recipient?.settings.name }}</span>
            <span v-if="intent.mode !== 'coordinate' || !channelOwner">{{ dispatchRoute?.project || turn.projectName.value }}</span>
            <strong>{{ turnSummary }}</strong>
            <Button v-if="editor.previewOnly" type="button" size="xs" variant="ghost" @click="turn.changePreview(false)">退出只读预览</Button>
            <Button v-else-if="shortDraft && turn.linked.value.length" type="button" size="xs" variant="ghost" @click="editor.detached = !editor.detached">
              {{ editor.detached ? '恢复关联' : '改为新问题' }}
            </Button>
            <Button v-if="editor.prepared" type="button" size="xs" variant="ghost" @click="editor.prepared = undefined; state.changeDraft(editor.text)">解除目标关联</Button>
          </div>
          </div>
          <InputGroup
            class="bot-input"
            @focusin="revealTurnSummary"
            :data-has-reference="Boolean(editor?.reference && !optimisticRound) || undefined"
            :data-dragging-files="isDraggingImages || undefined"
            :data-pulse="composerPulse || undefined"
            @dragenter="onComposerDragEnter"
            @dragover="onComposerDragOver"
            @dragleave="onComposerDragLeave"
            @drop="onComposerDrop"
          >
            <div v-if="isDraggingImages" class="bot-drop-overlay" aria-hidden="true">
              <span>松开鼠标添加图片（最多 {{ BOT_MAX_USER_IMAGES_PER_TURN }} 张，支持 PNG / JPEG / WebP / GIF）</span>
            </div>
            <div class="bot-draft-media">
            <Transition name="bot-ref-slide">
              <div v-if="editor?.reference && referenceDetails && !optimisticRound" class="bot-reference" role="region" aria-label="当前引用">
                <button type="button" class="bot-reference-main" title="点击定位到引用的原轮记录" @click="openReference(editor.reference)">
                  <span class="bot-reference-icon" aria-hidden="true">
                    <CornerDownRight :size="14" />
                  </span>
                  <span class="bot-reference-body">
                    <span class="bot-reference-head">
                      <span class="bot-reference-badge">{{ referenceDetails.kindLabel }}</span>
                      <strong class="bot-reference-source">{{ referenceDetails.sourceLabel }}</strong>
                      <code class="bot-reference-id">{{ referenceDetails.roundTag }}</code>
                      <span class="bot-reference-jump">
                        <span>定位原轮</span>
                        <ArrowUpRight :size="12" aria-hidden="true" />
                      </span>
                    </span>
                    <span v-if="referenceDetails.excluded" class="bot-reference-preview">接收人已变化，原引用仅供定位，不转交答复或图片。</span>
                    <span v-else-if="referenceDetails.preview" class="bot-reference-preview">
                      {{ referenceDetails.preview }}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  class="bot-reference-remove"
                  aria-label="移除引用"
                  title="移除引用"
                  @click="state.changeTaskDetails({ reference: null })"
                >
                  <X :size="14" aria-hidden="true" />
                </button>
              </div>
            </Transition>
            <BotComposerImageTray
              v-if="!optimisticRound && (currentReadyImages.length || currentPendingImages.length)"
              :conversation-id="conv.id"
              :ready-images="currentReadyImages"
              :pending-images="currentPendingImages"
              :local-previews="localPreviewUrls"
              :disabled="!canEditMaterials"
              @remove-ready="handleRemoveReadyImage"
              @remove-pending="handleRemovePendingImage"
              @retry-pending="handleRetryPendingImage"
            />
            </div>
            <RouterLink v-if="editor?.composerReferences?.some(r => r.kind === 'ignore_memory') && !optimisticRound"
              class="px-2 text-xs text-muted-foreground underline" :to="{path:'/memory-context',query:{conversation:conv.id,tab:'上下文'}}">
              {{ staleExclusion ? '原忽略项已变化，请核对新版或移除后再发送。' : '本轮有忽略项，将重建上下文并跳过自动历史恢复与简报。核对或移除' }}
            </RouterLink>
            <BotComposerInput :key="draftKey" :action-label="channelProgress.command ? channelProgress.label : linkedQuestion && !supplementation.control ? '补充原消息' : supplementation.running ? supplementation.label : undefined" :next-round="!!active || inputPending" :text="optimisticRound ? '' : (editor?.text ?? '')" :references="optimisticRound ? [] : (editor?.composerReferences ?? [])"
              :conversation-id="referenceConversationId" :project-id="conv.checkout?.projectId" :memories="usableMemories"
              :assistants="conv.contextMode === 'temporary' ? [] : composerAssistants" :skills="settingsConfiguration?.composerSkills ?? []" :channel="!!channelOwner"
              :skills-loading="configurationPending" :skills-error="configurationError"
              :disabled="receiving || !!conv.archived || !!(channelOwner && (hasReceipt || channelRoster.summaryOnly)) || isInvalidatedSession || dshReadOnlyView || Boolean(optimisticRound)"
              :placeholder="isInvalidatedSession ? '当前话题已触发类别 B 封闭，请点击上方「新建干净话题」继续…' : (optimisticRound ? '正在发送，请稍候…' : active?.status === 'waitingInput' || inputPending ? '准备下一轮任务，当前答复请在上方提交…' : supplementation.running ? (supplementation.queue ? '排队，等待确认发送…' : '补充给 ' + active?.bot.assistantName + '…') : channelOwner ? '发送消息，$ 选择技能…' : referenceConversationId ? '发送任务，@ 引用历史或忽略记忆，$ 选择技能…' : dshWorkbenchView ? '向 DSH 助手发送任务，$ 选择技能…' : '向助手发送任务，可粘贴或拖入图片…')"
              @text="state.changeDraft($event)" @references="(text, composerReferences) => state.changeTaskDetails({ text, composerReferences })"
              @skills-open="skillPickerRevision++" :manage-skills="!channelOwner && !dshReadOnlyView" @manage-skills="openSkillSettings"
              @paste-files="handleAddImageFiles" @send="send" />
            <input
              ref="imageFileInput"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              @change="onImageFilePicked"
            />
            <InputGroupAddon align="block-end" class="bot-composer-tools">
              <div class="bot-composer-options">
                <Button
                  v-if="!dshWorkbenchView"
                  size="sm"
                  type="button"
                  variant="ghost"
                  class="bot-tool-btn bot-image-add-btn"
                  aria-label="添加图片"
                  :title="`添加图片（最多 ${BOT_MAX_USER_IMAGES_PER_TURN} 张，支持粘贴与拖拽）`"
                  :disabled="!canEditMaterials || totalDraftImageCount >= BOT_MAX_USER_IMAGES_PER_TURN"
                  @click="triggerImagePicker"
                >
                  <Plus :size="15" aria-hidden="true" />
                </Button>
                <Button size="sm" type="button" variant="ghost" class="bot-tool-btn" title="交付要求" :data-active="deliveryOpen || undefined" :aria-expanded="deliveryOpen" @click="toggleDelivery">
                  <ListChecks :size="13" aria-hidden="true" />
                  <span class="sr-only">交付要求</span>
                  <span v-if="deliveryItems.length" class="rounded bg-muted px-1 text-xs tabular-nums">{{ deliveryItems.length }}</span>
                </Button>
                <Popover v-model:open="inputOptionsOpen">
                  <PopoverTrigger as-child>
                    <Button variant="ghost" size="sm" class="bot-tool-btn" type="button" aria-label="输入快捷键与更多操作" title="输入快捷键与更多操作">
                      <Keyboard aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="center" class="w-52 p-3 text-xs" aria-label="输入快捷键与更多操作">
                    <dl class="grid grid-cols-2 gap-y-2">
                      <dt>发送</dt><dd class="text-right"><kbd>Enter</kbd></dd>
                      <dt>换行</dt><dd class="text-right"><kbd>Shift+Enter</kbd></dd>
                      <template v-if="!channelOwner">
                        <dt>引用与记忆</dt><dd class="text-right"><kbd>@</kbd></dd>
                      </template>
                      <dt>选择技能</dt><dd class="text-right"><kbd>$</kbd></dd>
                    </dl>
                    <Button v-if="conv.contextMode !== 'temporary' && !dshReadOnlyView && view.rounds.length && !isInvalidatedSession" size="sm" type="button" variant="ghost"
                      class="mt-2 w-full justify-between" :disabled="distillBusy || Boolean(active)" @click="handleLearnDistill">
                      <Sparkles aria-hidden="true" />提炼记忆 · 调用模型<kbd>/learn</kbd>
                    </Button>
                  </PopoverContent>
                </Popover>
                <span v-if="distillBusy" role="status" class="text-xs text-muted-foreground">正在提炼…</span>
                <Button v-if="distillBusy && distillRun" size="sm" type="button" variant="destructive" @click="stopDistill">停止提炼</Button>
                <button v-if="!directSource" id="bot-run-settings-trigger" type="button" class="bot-scope-pill" aria-haspopup="dialog"
                  :aria-label="'运行设置 · ' + accessSummary" :title="'运行设置 · ' + accessSummary" @click="showScope">
                  <ShieldCheck :size="14" aria-hidden="true" />
                  <span class="min-w-0 text-start whitespace-normal wrap-anywhere">{{ accessSummary }}</span>
                  <ChevronDown :size="12" aria-hidden="true" />
                </button>
              </div>
              <div class="bot-composer-actions">
                <template v-if="active && !conv.archived && !dshReadOnlyView && (!channelOwner || channelRoster.canManage && !channelRoster.summaryOnly)">
                  <Button v-if="linkedQuestion && !supplementation.control" size="sm" :disabled="!canSupplementQuestion" @click="send">补充原消息</Button>
                  <div v-else-if="supplementation.running" class="bot-running-send">
                    <Button variant="ghost" size="sm" type="button" class="min-w-0" :disabled="supplementation.disabled" @click="send">
                      <Loader2 v-if="supplementation.busy" :size="14" class="motion-safe:animate-spin" />
                      <span class="max-w-[min(12rem,32vw)] truncate" :title="supplementation.label">{{ supplementation.label }}</span>
                    </Button>
                    <DropdownMenu v-if="!dshWorkbenchView">
                      <DropdownMenuTrigger as-child>
                        <Button type="button" size="sm" variant="ghost" class="mode-trigger"
                          :disabled="supplementation.busy || supplementation.blocksSend" aria-label="运行中发送方式"><ChevronDown :size="14" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" side="top">
                        <DropdownMenuItem @select="supplementation.setMode('queue')"><Clock3 />排队发送<Check v-if="supplementation.queue" class="ml-auto" /></DropdownMenuItem>
                        <DropdownMenuItem :disabled="supplementation.queueOnly || supplementation.control" @select="supplementation.setMode('steer')"><Zap />立即追加<Check v-if="!supplementation.queue && !supplementation.interrupt" class="ml-auto" /></DropdownMenuItem>
                        <template v-if="!active.bot.consultation && !supplementation.control && !supplementation.multiple">
                          <DropdownMenuSeparator />
                          <DropdownMenuItem class="text-destructive" @select="supplementation.setMode('interrupt')">
                            <SquareArrowOutUpRight />中止当前任务并发送<Check v-if="supplementation.interrupt" class="ml-auto" />
                          </DropdownMenuItem>
                        </template>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem @select="openComposerSettings"><Settings2 />输入与发送设置</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <Button size="icon" type="button" variant="outline" class="bot-send-btn bot-stop-btn" aria-label="停止运行"
                    :disabled="active.status === 'stopping' || inFlight.has(selected)" @click="handleStopButtonClick"><Square :size="14" /></Button>
                </template>
                <Button v-else-if="linkedQuestion" size="sm" :disabled="!canSupplementQuestion" @click="send">补充原消息</Button>
                <Button v-else-if="optimisticRound" size="icon" type="button" class="bot-send-btn" aria-label="正在发送" disabled>
                  <Loader2 :size="15" class="animate-spin" aria-hidden="true" />
                </Button>
                <Button v-else-if="checkingChannel" size="icon" type="button" class="bot-send-btn" aria-label="正在核对频道" disabled>
                  <Loader2 :size="15" class="motion-safe:animate-spin" />
                </Button>
                <Button v-else-if="channelProgress.command || channelProgress.pending" type="button" size="sm"
                  :disabled="channelProgress.pending || !canSubmitProgress" @click="send">
                  <Loader2 v-if="channelProgress.pending" :size="15" class="animate-spin" />
                  {{channelProgress.pending ? '正在接手' : channelProgress.label}}
                </Button>
                <Button v-else-if="infoQuery" type="button" size="icon" class="bot-send-btn" aria-label="查询频道信息" title="查询频道信息"
                  :disabled="!canSend || !canChange || !channelRoster.canManage || isInvalidatedSession || hasPendingUploads || hasFailedUploads || editor?.reviewDraft || receiving"
                  @click="send"><ArrowUp :size="16" /></Button>
                <Button v-else size="icon" type="button" class="bot-send-btn" :aria-label="linkedChoices.length ? '准备写入' : needsExplicitModel ? '请先选择模型' : (imageDispatchBlock ? '当前不可发送图片' : '发送任务')"
                  :title="linkedChoices.length ? '准备写入' : needsExplicitModel ? '此宿主不默认选择模型，请点击下方选择模型后再发送' : (imageDispatchBlock?.message || '发送任务')"
                  :disabled="staleExclusion || supplementation.blocksSend || supplementation.busy || !canSend || hasReceipt || isInvalidatedSession || hasPendingUploads || hasFailedUploads || !hasTask || editor?.reviewDraft || !canChange || (needsProject || needsExplicitModel || Boolean(imageDispatchBlock) || !recipient || (!availability?.available && !(channelOwner && !availability)))" @click="send"><ArrowUp :size="16" /></Button>
              </div>
            </InputGroupAddon>
          </InputGroup>
          <div class="bot-composer-runtime">
            <span v-if="infoQuery" class="bot-runtime-status">本机只读查询 · 不调用模型</span>
            <span v-else-if="dshReadOnlyView" class="bot-runtime-status">只读会话 · 不检测运行状态</span>
            <span v-else class="bot-runtime-status">
              <span
                class="bot-runtime-dot"
                :data-state="runtimeState.state" :title="runtimeState.label"
                role="img" :aria-label="runtimeState.label"
              />
              <span v-if="availability" class="bot-runtime-label">
                <span v-if="runtimeState.state === 'error'" class="text-destructive">{{ runtimeState.label }}</span>
                <span>{{ runtimeLabel }} · {{ !isExecutableAgentHost(runtimeHost) ? (dshWorkbenchView ? '历史只读' : '已下线') : runtimeHost === 'dsh' ? 'ACP' : (conv.sandboxMode === 'required' ? '安全沙箱' : '直跑') }}</span>
                <span class="bot-runtime-sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  class="bot-runtime-model-btn"
                  :data-unset="needsExplicitModel || undefined"
                  :aria-label="(canPickRetryModel ? '更换本次续办模型 · ' : '本会话模型 · ') + runtimeModelLabel"
                  :disabled="!canChange || dshReadOnlyView"
                  :title="needsExplicitModel ? '此宿主不默认选择模型，点击选择模型' : runtimeModelLabel + ' · 点击查看或切换模型'"
                  @click="canPickRetryModel ? openRetryPicker() : showScope($event, true)"
                >
                  <span v-if="canPickRetryModel">更换模型</span>
                  <span class="min-w-0 truncate">{{ needsExplicitModel ? '选择模型' : runtime && effectiveModel ? compactModelLabel(runtime) : runtimeModelLabel }}</span>
                  <ChevronDown v-if="canChange && !dshReadOnlyView" :size="12" aria-hidden="true" />
                </button>
                <span v-if="visionCapabilityBadge" class="bot-vision-pill" :data-tone="visionCapabilityBadge.tone">
                  {{ visionCapabilityBadge.label }}
                </span>
                <template v-if="isExecutableAgentHost(runtimeHost) && effectiveConvGuiLevel !== 'G0'">
                  <span class="bot-runtime-sep" aria-hidden="true">·</span>
                  <span>{{ guiControlLevelShortLabels[effectiveConvGuiLevel] }}</span>
                </template>
              </span>
              <span v-else-if="readinessError" class="bot-runtime-label text-destructive">{{ runtimeLabel }} 核对失败</span>
              <span v-else-if="channelOwner && !recipient" class="bot-runtime-label">{{ intent.pending ? '发送时判断去向' : '确定接手人后显示运行设置' }}</span>
              <span v-else class="bot-runtime-label">正在核对 {{ runtimeLabel }}</span>
            </span>
            <label v-if="!linkedQuestion && supplementation.allowOnce && queuedNotesBar?.empty && !pendingIntakes.length" class="inline-flex items-center gap-1.5 text-xs">
              <Checkbox v-model="supplementation.once" />本轮成功后，仅此条自动继续一次
            </label>
            <Button v-if="!dshWorkbenchView && !dshReadOnlyView" class="bot-send-key" variant="ghost" size="sm"
              aria-label="打开输入与发送设置" @click="openComposerSettings">{{ sendKey }} 发送</Button>
          </div>
        </div>
      </div>
    </section>
      </SplitterPanel>

      <template v-if="settingsMounted && wideSettings && settingsPaneAvailable && !showDesktopVisualPane">
        <SplitterResizeHandle class="bot-splitter" :hit-area-margins="splitterMargins" aria-label="调整助手设置区宽度" title="拖动调整宽度，双击恢复默认"
          v-on="settingsEvents" />
        <SplitterPanel ref="settingsPanelRef" id="bot-settings-pane" key="desktop-settings" :inert="!showSettingsPane || !!switchingTo" :order="3" class="bot-pane bot-pane-settings" size-unit="px"
          :default-size="layout.settingsWidth" :min-size="botPaneLimits.settings.min" :max-size="botPaneLimits.settings.max">
          <aside class="bot-settings" :aria-label="settingTitle" @keydown.esc="closeSettingsOnEscape">
            <header class="bot-settings-header">
              <h2 class="bot-settings-title flex min-w-0 flex-1 items-center gap-2"><ReuseSettingsTitle /></h2>
              <ReuseSettingsActions />
              <Button type="button" size="icon-sm" variant="ghost" class="bot-header-action" aria-label="收起设置区" title="收起设置区"
                @click="closeSettings">
                <X aria-hidden="true" />
              </Button>
            </header>
            <div v-scroll-edges class="bot-settings-body scroll-fade-y">
              <ReuseSettingsBody />
            </div>
          </aside>
        </SplitterPanel>
      </template>

      <template v-else-if="showDesktopVisualPane || desktopBrowserMounted">
        <SplitterResizeHandle class="bot-splitter" :hit-area-margins="splitterMargins" aria-label="调整可视化画布区宽度" title="拖动调整宽度，双击恢复默认"
          v-on="canvasEvents" />
        <SplitterPanel ref="canvasPanelRef" id="bot-canvas-pane" key="desktop-visual" :inert="!showDesktopVisualPane || !!switchingTo" :order="3" class="bot-pane bot-pane-canvas" size-unit="px"
          :default-size="layout.canvasWidth" :min-size="botPaneLimits.canvas.min" :max-size="botPaneLimits.canvas.max">
          <div ref="visualPaneShellRef" class="bot-visual-pane-shell">
            <SkillPane v-if="rightPaneMode === 'skill' && skillCard && skillJob" :key="skillCard.id"
              :cards="skillCards" :card="skillCard" :values="skillValues" :tab="skillTab"
              :assistant="skillJob.bot.assistantName" :assistant-id="skillJob.bot.assistantId"
              :fullscreen="visualFullscreen" @expand="toggleVisualFullscreen" :allow-feedback="canFillVisualDraft" @draft="text => skillCard && fillSkillDraft(skillCard,text)" @back="leaveSkillPane" />
            <BotCanvasPane
              v-else-if="rightPaneMode === 'canvas' && conv"
              ref="canvasPaneRef"
              :conversation-id="conv.id"
              :snapshots="conversationCanvases"
              :active-logical-id="activeCanvasLogicalId"
              :active-version="activeCanvasVersion"
              :unread-logical-ids="unreadCanvasLogicalIds"
              :can-fill-draft="canAppendVisualDraft" :fill-notice="canvasNotice"
              :read-only-reason="visualReadOnlyReason"
              :connection-warning="visualConnectionWarning"
              :fullscreen="visualFullscreen"
              :is-channel="Boolean(channelOwner)"
              @select-canvas="selectCanvas"
              @toggle-fullscreen="toggleVisualFullscreen"
              @close="closeCanvas(true)"
              @fill-draft="handleCanvasFillDraft"
            />
            <BotDiagramViewerPane
              v-else-if="rightPaneMode === 'diagram' && diagramTarget"
              ref="diagramPaneRef"
              :target="diagramTarget"
              :fullscreen="visualFullscreen"
              :return-label="modeBeforeDiagram === 'canvas' ? '返回画布' : (modeBeforeDiagram === 'browser' ? '返回浏览器' : '关闭')"
              @toggle-fullscreen="toggleVisualFullscreen"
              @close="closeDiagram"
            />
            <BotEmbeddedBrowserPane
              v-else-if="desktopBrowserMounted && conv"
              :conversation-id="conv.id"
              :fullscreen="visualFullscreen"
              :splitter-dragging="splitterDragging"
              :gui-level="effectiveConvGuiLevel"
              :browser-mode="effectiveConvBrowserMode"
              :blocked-sites="effectiveBlockedSites"
              :is-channel="Boolean(channelOwner)"
              :active-handoff-approval="activeHandoffRound?.bot.guiApproval ?? null"
              :active-round-job-id="active?.id ?? null"
              :busy="embeddedHandoffBusy"
              :stalled="isStalled"
              @toggle-fullscreen="toggleVisualFullscreen"
              @close="closeBrowserPane(true)"
              @handoff-decide="decideEmbeddedHandoff"
            />
          </div>
        </SplitterPanel>
      </template>
    </SplitterGroup>
  </div>

  <!-- Non-wide (< 1280px) fullscreen drawer for Canvas, Diagram Viewer & Embedded Browser (FR-05.3 / AC-08) -->
  <Sheet v-if="!wideSettings" :open="showMobileVisualDrawer" @update:open="!$event && closeVisualDrawer()">
    <SheetContent id="bot-visual-drawer" :show-close-button="false"
      class="bot-visual-mobile-drawer inset-0 h-full w-full max-w-none gap-0 border-0 sm:max-w-none"
      @escape-key-down="event => { if (rightPaneMode === 'canvas' && canvasPaneRef?.closeOpenMenu()) event.preventDefault() }"
      @close-auto-focus="finishVisualDrawer">
      <SheetTitle class="sr-only">{{ visualDrawerTitle }}</SheetTitle>
      <SheetDescription class="sr-only">当前话题的可视化内容</SheetDescription>
      <div v-if="currentVisualDrawer?.mode === 'canvas' || currentVisualDrawer?.mode === 'skill'"
        ref="mobileBoardTools" class="shrink-0 border-b px-3 py-1 empty:hidden" />
      <div ref="visualPaneShellRef" class="bot-visual-pane-shell">
        <SkillPane v-if="currentVisualDrawer?.mode === 'skill' && skillCard && skillJob" :key="skillCard.id"
          :cards="skillCards" :card="skillCard" :values="skillValues" :tab="skillTab"
          :assistant="skillJob.bot.assistantName" :assistant-id="skillJob.bot.assistantId"
          :fullscreen="visualFullscreen" @expand="toggleVisualFullscreen" :allow-feedback="canFillVisualDraft" @draft="text => skillCard && fillSkillDraft(skillCard,text)" @back="leaveSkillPane" />
        <BotCanvasPane
          v-else-if="currentVisualDrawer?.mode === 'canvas' && conv"
          ref="canvasPaneRef"
          :conversation-id="conv.id"
          :snapshots="conversationCanvases"
          :active-logical-id="activeCanvasLogicalId"
          :active-version="activeCanvasVersion"
          :unread-logical-ids="unreadCanvasLogicalIds"
          :can-fill-draft="canAppendVisualDraft" :fill-notice="canvasNotice"
          :read-only-reason="visualReadOnlyReason"
          :connection-warning="visualConnectionWarning"
          :fullscreen="false"
          drawer-mode
          :is-channel="Boolean(channelOwner)"
          @select-canvas="selectCanvas"
          @close="closeCanvas(true)"
          @fill-draft="handleCanvasFillDraft"
        />
        <BotDiagramViewerPane
          v-else-if="currentVisualDrawer?.mode === 'diagram' && currentVisualDrawer.diagram"
          ref="diagramPaneRef"
          :target="currentVisualDrawer.diagram"
          :fullscreen="false"
          drawer-mode
          :return-label="modeBeforeDiagram === 'canvas' ? '返回画布' : (modeBeforeDiagram === 'browser' ? '返回浏览器' : '返回对话')"
          @close="closeDiagram"
        />
        <BotEmbeddedBrowserPane
          v-else-if="currentVisualDrawer?.mode === 'browser' && conv"
          :conversation-id="conv.id"
          :fullscreen="false"
          drawer-mode
          :splitter-dragging="splitterDragging"
          :gui-level="effectiveConvGuiLevel"
          :browser-mode="effectiveConvBrowserMode"
          :blocked-sites="effectiveBlockedSites"
          :is-channel="Boolean(channelOwner)"
          :active-handoff-approval="activeHandoffRound?.bot.guiApproval ?? null"
          :active-round-job-id="active?.id ?? null"
          :busy="embeddedHandoffBusy"
          :stalled="isStalled"
          @close="closeBrowserPane(true)"
          @handoff-decide="decideEmbeddedHandoff"
        />
      </div>
    </SheetContent>
  </Sheet>

  <Sheet v-if="catalog && !wideSettings" :open="settingsOpen && settingsPaneAvailable" @update:open="toggleSettingsPane($event)">
    <SheetContent class="bot-settings-sheet" :show-close-button="false" :class="channelOwner && 'w-[min(410px,100vw)] sm:max-w-[410px]'"
      @open-auto-focus="restoreChannelField" @keydown.esc="closeSettingsOnEscape"
      @close-auto-focus="wideSettings && channelOwner ? $event.preventDefault() : restoreSettingsFocus($event)">
      <header class="bot-settings-header">
        <SheetTitle class="bot-settings-title flex min-w-0 flex-1 items-center gap-2"><ReuseSettingsTitle /></SheetTitle>
        <ReuseSettingsActions />
        <SheetClose as-child>
          <Button type="button" size="icon-sm" variant="ghost" class="bot-header-action" aria-label="关闭设置区" title="关闭设置区">
            <X aria-hidden="true" />
          </Button>
        </SheetClose>
      </header>
      <SheetDescription class="sr-only">维护选中的助手或频道</SheetDescription>
      <div v-scroll-edges class="bot-settings-body scroll-fade-y"><ReuseSettingsBody /></div>
    </SheetContent>
  </Sheet>

  <Dialog :open="!!turnPanel" @update:open="open => { if (!open) turn.cancel() }">
    <DialogContent v-if="turnPanel" class="h-[340px] max-h-[82dvh] content-start overflow-auto sm:max-w-lg">
      <template v-if="turnPanel.kind === 'choose'">
        <DialogTitle>选择待写入目标</DialogTitle>
        <DialogDescription>本次只准备所选文件，核对草稿后再发送。</DialogDescription>
        <Button v-for="item in turnPanel.choices" :key="item.id + item.path" variant="outline"
          class="h-auto justify-start whitespace-normal wrap-anywhere py-3 text-left" @click="turn.choose(item, shortDraft)">
          {{ turn.describe(item) }}
        </Button>
      </template>
      <template v-else-if="turnPanel.kind === 'merge'">
        <DialogTitle>追加到现有草稿</DialogTitle>
        <DialogDescription>保留原文、附件和引用。接手人及工程将按以下目标设置。</DialogDescription>
        <strong class="wrap-anywhere text-sm">{{ turn.describe(turnPanel.choice) }}</strong>
        <p class="wrap-anywhere text-sm">{{ turnPanel.text }}</p>
      </template>
      <template v-else>
        <DialogTitle>未发送，草稿已保留</DialogTitle>
        <DialogDescription>{{ turnPanel.reason }}</DialogDescription>
      </template>
      <DialogFooter>
        <Button variant="outline" @click="turn.cancel()">取消</Button>
        <Button v-if="turnPanel.kind === 'merge'" @click="turn.apply(turnPanel.choice)">确认追加</Button>
        <template v-else-if="turnPanel.kind === 'blocked'">
          <Button v-if="turnPanel.round" @click="turn.locate(turnPanel.round)">核对原操作</Button>
          <Button v-else @click="turn.changePreview(true)">改为只读预览</Button>
        </template>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog v-if="channelOwner && channelRoster.canManage" v-model:open="channelProjectDialog">
    <DialogContent class="flex max-h-[85dvh] flex-col sm:max-w-md">
      <DialogHeader>
        <DialogTitle>项目范围</DialogTitle>
        <DialogDescription>{{ channelOwner.settings.name }} · 当前生效设置</DialogDescription>
      </DialogHeader>
      <div class="grid min-h-0 gap-2 overflow-auto text-sm [overflow-wrap:anywhere]">
        <strong>{{ channelProjectLabel }}</strong>
        <p v-if="conv?.checkout" class="text-muted-foreground">{{ conv.checkout.path }}</p>
        <p v-for="item in roster" :key="item.id">{{ item.name }} · {{ item.project }}</p>
        <p class="text-xs text-muted-foreground">成员和工程绑定不授予本次写入权限。</p>
        <p v-if="homeBindingsDirty" class="text-xs text-muted-foreground">保存岗位和工程修改后可创建或接入三仓。</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" @click="channelProjectDialog = false">返回设置</Button>
        <Button v-if="!dshWorkbenchView" type="button" :disabled="homeBindingsDirty" @click="homeSetup?.show()">创建或接入三仓</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <!-- The settings pane and sheet replace one another on resize. Keep the active draft outside both. -->
  <ChannelHomeSetup v-if="catalog && channelOwner && conv && channelRoster.canManage && !homeBindingsDirty && !dshWorkbenchView"
    ref="homeSetup" :projects="catalog.projects" :channel-id="channelOwner.id" :conversation-id="conv.id" @applied="afterHomeSetup" />

  <Sheet v-if="catalog" v-model:open="navOpen">
    <SheetContent side="left" class="bot-nav-sheet" @close-auto-focus="restorePaneFocus($event, 'bot-open-navigation')"><SheetTitle class="sr-only">助手与频道</SheetTitle>
      <SheetDescription class="sr-only">选择助手、频道或话题</SheetDescription>
      <BotSidebar v-model:selection="assistantSelection" :channel-info="sidebarChannelInfo" :intake-count="pendingIntakes.length" :seen="seenReplies" :blocked="blockedBots" :activity="sidebarActivity" :uncertain="!avatarFresh || isStalled" :direct-assistant="directSource || dshWorkbenchView ? profileOwner?.id : undefined" :source="catalog" :owner="selectedSummary?.ownerId" :last-seen="lastSeen" :pending="operation"
        :switching-owner="switchingOwner" :read-only="dshReadOnlyView"
        @open-setup-guide="openSetupGuide" @focus-setup-guide="focusSetupGuide"
        @pick="selectChannel" @create="newEntry" @move="move"
        @move-direct="moveDirect" @cleanup="requestCleanup" @menu-trigger="rememberMenuTrigger"
        @rename="renameFolder" @remove="deleteFolder"
        @copy="copyAssistant" @archive="archiveObject" @delete-assistant="requestDeleteAssistant" @delete-channel="requestDeleteChannel"
        @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
        @session="newSidebarTopic">
        </BotSidebar>
    </SheetContent>
  </Sheet>

  <Dialog :open="!!retryPicker" @update:open="open => { if (!open) retryPicker = undefined }">
    <DialogContent v-if="retryPicker" class="h-[380px] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>更换本次续办模型</DialogTitle>
        <DialogDescription>仅本轮生效，助手的默认模型保持不变。发送时会带上原任务文字和当前草稿，原图需重新添加。</DialogDescription>
      </DialogHeader>
      <BotRuntimeFields v-model="retryPicker" class="content-start overflow-auto overscroll-contain" host-label="运行宿主" model-label="续办模型" lock-host />
      <DialogFooter>
        <Button type="button" variant="outline" @click="retryPicker = undefined">取消</Button>
        <Button type="button" :disabled="!canPickRetryModel || !retryPicker.model"
          @click="state.chooseRetryModel(retryPicker.model); retryPicker = undefined">采用模型</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <ChannelMemberSkills v-if="channelOwner && conv && !dshWorkbenchView" :key="conv.id"
    v-model="memberSkillsOpen" :needs="missingSkills" :channel-id="channelOwner.id" :conversation-id="conv.id"
    :resume-id="previewResume?.id" :resume-member="previewResume?.bot.assistantId" :resume-project="previewResume?.bot.checkout?.projectId" @applied="afterMemberSkills" />
  <Dialog :open="!!pendingTopicArchive" @update:open="!$event && (pendingTopicArchive = undefined)">
    <DialogContent v-if="archivePreview" @close-auto-focus="releaseArchive" class="bot-dialog bot-dialog-compact">
      <DialogHeader>
        <DialogTitle>归档话题「{{ archivePreview.session.title }}」？</DialogTitle>
        <DialogDescription>
          此话题还有 {{ archivePreview.count }} 条中断记录待核对。归档后，整个话题的卡片将从总览移除。
          你仍可在已归档话题中逐条核对，恢复话题后未核对的记录会重新显示。
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" @click="pendingTopicArchive = undefined">取消</Button>
        <Button :disabled="operation || dshReadOnlyView" @click="confirmTopicArchive">确认归档话题</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <BotArchiveCleanupDialog v-if="cleanupOpen" :active-assistants="!!cleanupIds"
    :preview="() => state.previewCleanup(cleanupIds)" :execute="executeCleanup"
    @close="cleanupOpen = false; cleanupIds = undefined" @return-focus="returnDeleteFocus" />
  <BotChatHistoryDialog v-if="canCleanChat && view" ref="chatHistory" :key="view.conversation.id"
    :view="view" :clear-reason="clearChatReason" :blocking-round="blockingRound" :submit="state.cleanChat"
    @locate="locateBlockingRound" @changed="onChatHistoryChanged" />
  <BotDeleteDialog
    v-model:cleanup-delegations="deleteCleanupDelegations"
    :target="deleteTarget"
    :kind-label="deleteKindLabel"
    :operation="operation"
    :delete-error="deleteError"
    :needs-reconnect="deleteNeedsReconnect"
    :reconnect-message="deleteReconnectMessage"
    :can-cleanup-delegations="!dshWorkbenchView"
    @close="closeDeleteDialog"
    @confirm="confirmDelete"
    @return-focus="returnDeleteFocus"
  />

  <BotDelegationTreeDrawer :stalled="isStalled" :read-only="dshReadOnlyView" @open-matter="openChannelTopic"
    v-model:open="delegationTraceOpen"
    :trace-id="delegationTraceId"
    :focus-delegation-id="delegationFocusId"
    :assistants="assistantsById"
    @open-conversation="openDelegationConversation"
    @work="openCollaborationWork"
    @changed="refreshCollaboration"
  />

  <Dialog :open="!!form" @update:open="!$event && closeForm()">
    <DialogContent v-if="shownForm" class="bot-dialog"
      :class="{
        'bot-dialog-compact': compactForm,
        'bot-channel-dialog': shownForm === 'channel' || (shownForm === 'assistant' && nestedCreation),
        'bot-form-dialog': shownForm === 'assistant' || shownForm === 'channel' || (shownForm === 'archive' && !archiveTarget?.archived),
        'bot-archive-dialog': shownForm === 'archive',
      }"
      @close-auto-focus="returnFormFocus">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span v-if="formIcons[shownForm]" class="bot-dialog-icon" :data-danger="shownForm === 'delete-folder' || undefined" aria-hidden="true">
            <component :is="formIcons[shownForm]" :size="16" />
          </span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">{{ shownForm === 'assistant' && creationSource ? '复用配置新建助手' : titles[shownForm] }}</DialogTitle>
            <DialogDescription v-if="shownForm === 'rename'" class="bot-dialog-description">修改「{{ renameTarget?.title }}」的标题。</DialogDescription>
            <DialogDescription v-else-if="formDescriptions[shownForm]" class="bot-dialog-description">{{ formDescriptions[shownForm] }}</DialogDescription>
            <DialogDescription v-else class="sr-only">保存本次配置</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <form class="bot-dialog-form" :novalidate="shownForm === 'channel'" @submit.prevent="commitForm">
        <div :key="shownForm" class="bot-dialog-body">
        <p v-if="(shownForm === 'assistant' || shownForm === 'channel') && creationReceipt" role="status">
          {{ creationBusy ? channelProjects.label('正在保存…') : '新建结果待核对。可以核对同一次请求或稍后处理。' }}
        </p>
        <template v-else-if="shownForm === 'assistant'">
          <div v-if="creationSource" class="bot-scope-facts">
            <p>{{ catalog?.catalog.assistants.find(bot => bot.id === creationSource)?.settings.name }} · {{ copyError || (copyPreview ? '核对复用配置' : '正在读取配置…') }}</p>
            <p v-if="copyPreview">{{ botPermissionLabels[copyPreview.options.permission] }} · {{ copyPreview.skills.filter(skill => skill.assigned).map(skill => skill.name).join('、') || '暂未发现技能' }}</p>
            <template v-if="copyPreview && Object.keys(copyPreview.options.folders).length">
              <p>复制的目录限制需重新核对后生效。</p>
              <p v-for="(rule, project) in copyPreview.options.folders" :key="project" class="break-all">
                {{ catalog?.projects.find(row => row.id === project)?.name ?? project }} ·
                {{ rule.mode === 'related' ? '本工程及关联工程' : rule.mode === 'project' ? '仅本工程' : rule.mode === 'blocked' ? '禁止访问' : rule.mode === 'selected' ? Object.keys(rule.directories).join('、') || '未选定目录' : '工程默认范围（原设置）' }}
              </p>
            </template>
          </div>
          <AssistantFields v-model="assistantForm" draft-tools :occupied="occupiedAvatars"
            :pending="creationBusy || !!creationReceipt" />
          <div v-if="!creationSource && assistantForm.profile !== 'custom'" class="bot-scope-facts">
            <details v-if="profilePreview">
              <summary class="cursor-pointer">初始技能 {{ profilePreview.items.length }} 项 · 未绑定工程</summary>
              <p v-for="item in profilePreview.items" :key="item.name" class="break-all">
                {{ item.name }} · {{ item.id ? 'CLI 内置 · ' + item.fingerprint?.slice(0,8) + (item.manualOnly ? ' · 仅手动' : ' · 自动') : '待指定' }}
              </p>
            </details>
            <p v-else-if="profilePreviewError">{{ profilePreviewError }} <Button type="button" size="sm" variant="link" @click="creation.refreshProfile">重试</Button></p>
            <p v-else>正在核对初始技能…</p>
          </div>
          <p v-if="!creationSource" class="muted text-xs">
            默认「完全访问」。绑定工程后，允许目录内的普通文件可直接读写，无需确认。
          </p>
        </template>
        <ChannelFields v-else-if="shownForm === 'channel'" v-model="channelForm" :editor="creationEditor" :channel-runtimes="catalog?.channelRuntimes" :projects="catalog?.projects" :assistants="catalog?.catalog.assistants ?? []" :loading="!catalog" creating
          @new-assistant="creation.open('assistant', true)" />
        <template v-else-if="shownForm === 'archive' && archiveTarget">
          <p v-if="archiveTarget.archived">恢复「{{ archiveTarget.name }}」。历史与草稿保留，新任务按当前成员和权限发送。</p>
          <template v-else>
            <p>归档「{{ archiveTarget.name }}」后，历史与草稿可从归档列表回看。待发送的编辑授权会失效。</p>
            <p v-if="!archiveImpact && !formError" role="status">正在核对影响范围…</p>
            <template v-if="archiveImpact">
              <p v-if="archiveImpact.channels.length">涉及频道 · {{ archiveImpact.channels.map(([, name]) => name).join('、') }}</p>
              <p v-if="archiveImpact.defaultFor.length" class="bot-notice">请先替换以下频道的默认助手。</p>
              <Button v-for="[id, name] in archiveImpact.defaultFor" :key="id" variant="outline" size="sm" type="button"
                @click="form = undefined; readConversation(catalog?.catalog.channels.find(row => row.id === id)?.currentId || ''); settingsOpen = true">{{ name }} · 打开频道</Button>
              <p v-if="archiveImpact.conversations.length" class="bot-notice">有任务尚未结束或受理结果待核对。请打开原话题，处理后再归档。</p>
              <Button v-for="id in archiveImpact.conversations" :key="id" variant="outline" size="sm" type="button"
                @click="form = undefined; openSource(id)">查看原话题 · {{ catalog?.conversations.find(row => row.id === id)?.title || '任务话题' }}</Button>
            </template>
            <Button v-if="formError || archiveImpact?.conversations.length || archiveImpact?.defaultFor.length"
              type="button" variant="ghost" size="sm" @click="refreshArchiveImpact">重新核对</Button>
          </template>
        </template>
        <Field v-else-if="shownForm === 'folder'" class="gap-2">
          <FieldLabel for="bot-folder-name">文件夹名称</FieldLabel>
          <Input id="bot-folder-name" v-model="folderName" maxlength="120" placeholder="输入文件夹名称" required />
        </Field>
        <p v-else-if="shownForm === 'delete-folder'" class="text-sm text-muted-foreground leading-relaxed">删除「{{ folder?.name }}」后，助手和频道会回到未分组。</p>
        <Field v-else-if="shownForm === 'move'" class="gap-2">
          <FieldLabel>目标文件夹</FieldLabel>
          <Select :model-value="moveFolder || 'unfiled'" @update:model-value="moveFolder = $event === 'unfiled' ? '' : String($event)">
            <SelectTrigger :aria-label="'移动 ' + moveTarget?.name" class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="unfiled">未分组</SelectItem>
              <SelectItem v-for="entry in catalog?.catalog.folders" :key="entry.id" :value="entry.id">{{ entry.name }}</SelectItem></SelectContent>
          </Select>
        </Field>
        <Field v-else-if="shownForm === 'rename'" class="gap-2">
          <FieldLabel for="bot-session-title">话题标题</FieldLabel>
          <Input id="bot-session-title" v-model="sessionTitle" maxlength="120" placeholder="输入新的话题标题" required />
        </Field>
        <div v-else-if="shownForm === 'new-dialogue'" class="grid gap-3 text-sm">
          <p class="text-muted-foreground">当前消息、追踪和草稿会移入只读历史。</p>
          <label v-if="channelMain && channelRoster.canManage && !dshWorkbenchView" class="flex items-center gap-2">
            <Checkbox v-model="reuseChannelMain" :disabled="operation" />
            <span class="break-all">沿用主工程 {{ channelMain.name }}</span>
          </label>
          <p class="text-xs leading-relaxed text-muted-foreground">
            {{ reuseChannelMain && channelMain ? '重新核对工程，保留成员分工。成员按话题权限在各自工程执行。' : '仅使用本次材料，只读讨论。可稍后在运行设置中绑定主工程。' }}
          </p>
        </div>
        <CreationProjectStatus v-if="shownForm === 'channel' && !creationReceipt" :check="channelProjects" :busy="creationBusy" />
        <p v-if="formError || (shownForm === 'assistant' || shownForm === 'channel' && creationReceipt) && creationError" class="bot-notice" role="alert">{{ formError || creationError }}</p>
        </div>
        <DialogFooter class="bot-dialog-footer">
          <Button v-if="(shownForm === 'assistant' || shownForm === 'channel') && !creationReceipt" type="button" variant="ghost" :disabled="creationBusy"
            @click="creation.close(true)">放弃草稿</Button>
          <Button type="button" variant="outline" :disabled="creationBusy" @click="closeForm">
            {{ shownForm === 'assistant' && nestedCreation ? '返回频道草稿' : (shownForm === 'assistant' || shownForm === 'channel') && creationReceipt ? '稍后处理' : '取消' }}
          </Button>
          <Button v-if="(shownForm === 'assistant' || shownForm === 'channel') && creationReceipt" type="button" :disabled="creationBusy"
            @click="async () => created(await creation.check())">核对保存结果</Button>
          <Button v-else type="submit" :disabled="operation || creationBusy || (shownForm === 'channel' && channelProjects.blocked) || (shownForm === 'new-dialogue' && !channelRoster.canCoordinate) || (shownForm === 'assistant' && !!creationSource && !copyPreview)
            || (shownForm === 'archive' && !archiveTarget?.archived && (!archiveImpact || !!archiveImpact.defaultFor.length || !!archiveImpact.conversations.length))">
            {{ shownForm === 'delete-folder' ? '删除文件夹' : shownForm === 'new-dialogue' ? '新建话题'
              : shownForm === 'archive' ? (archiveTarget?.archived ? '恢复' : '归档') : shownForm === 'channel' ? channelProjects.label('创建频道') : '保存' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <BotScopeDialog
    v-model:open="scopeOpen"
    v-model:scope-project="scopeProject"
    v-model:scope-runtime="scopeRuntime"
    v-model:permission="scopePermission"
    v-model:sandbox-mode="scopeSandboxMode"
    v-model:gui-control="scopeGuiControl"
    :conv="conv"
    :has-rounds="Boolean(view?.rounds.length) || inheritedLegacyScope"
    :projects="catalog?.projects ?? []"
    :staged-scope="stagedScope"
    :check-busy="checkBusy"
    :scope-error="scopeError"
    :conversation-error="errors[selected] ?? ''"
    :can-change="canChange && !dshReadOnlyView"
    :can-change-access="!!conv && !conv.archived && !dshReadOnlyView && !hasReceipt && (canChange || !!active)"
    :running-access="active?.bot.liveAccessMode ?? active?.bot.accessMode"
    :operation="operation"
    :runtime-label="runtimeLabel"
    :runtime-model-label="runtimeModelLabel"
    :recipient="recipient"
    :channel-owner="channelOwner"
    :channel-read-only-reason="channelReadOnlyReason"
    :effective-configuration="scopeConfiguration"
    :configuration-busy="scopeConfigBusy"
    :configuration-error="scopeConfigError"
    :home-workspace="homeWorkspace?.homeCount ? homeWorkspace : null"
    :home-error="homeWorkspace?.homeUnavailable ? 'Home 地图暂时无法核验，当前仅使用绑定工程。地图恢复后会自动重新核验。' : homeWorkspaceError"
    :sandbox-locked="Boolean(active || hasReceipt || (conv && state.stopRequests[conv.id]))"
    :sandbox-ready="availability?.sandboxReady ?? true"
    :sandbox-message="availability?.sandboxMessage ?? null"
    :initial-details-open="scopeFocusModel"
    :runtime-reason="availability?.available === false ? (availability.message ?? '宿主暂不可用。') : ''"
    @save-scope="saveScope"
    @recheck="recheckScope"
    @return-focus="closeScopeFocus"
  />
  <PiInstallWizardDialog
    v-model:open="piWizardOpen"
    @completed="refreshRuntime++; configurationRevision++"
  />
</template>
