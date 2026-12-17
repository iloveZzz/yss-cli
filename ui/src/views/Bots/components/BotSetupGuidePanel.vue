<script setup lang="ts">
import { useCreationProjects, type CreationProjects } from '../hooks/useCreationProjects'
import CreationProjectStatus from './CreationProjectStatus.vue'
import ProjectPreparationDialog from './ProjectPreparationDialog.vue'
import { recommendation, rndScenario, roleLabel } from './preparation-project'
import type { ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import { computed, nextTick, onMounted, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  FolderCheck,
  Layers,
  Package,
  PlusCircle,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  Wrench,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import HelpTip from '@/components/HelpTip.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { botProfiles, type BotProfile } from '@yss/protocol/contracts/bot-profiles.js'
import {
  coordinatorScenarioId,
  SETUP_SCENARIO_CATEGORY_LABELS,
  SETUP_SCENARIO_PRESETS,
} from '@yss/protocol/contracts/bot-setup-scenarios.js'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { classifyPiNotReady } from '@/services/workbench-pi'
import { agentHostLabels, isControlledBotHost, isExecutableAgentHost, isWorkspaceAgent } from '@/services/workbench-platform'
import { PiInstallWizardDialog } from '@/features/pi-runtime'
import {
  getProjectPreparation,
  getSetupGuide,
  getSetupScenarios,
  instantiateSetupScenario,
  resetSetupGuide,
  saveSetupGuideDraft,
  sendSetupGuideMessage,
  setSetupGuideRuntime,
  stopSetupGuide,
  type AppliedSetupEntity,
  type BotSetupGuideView,
  type BotRuntime,
  type ProjectPreparation,
  type PreparationConfig,
  type SetupScenarioCatalogItem,
  type SetupScenarioCatalogView,
  type SetupScenarioCategory,
} from '@/services/workbench-bots'
import { botRuntimeLabel } from './bot-runtime-label'
import BotAvatar from './BotAvatar.vue'
import BotRuntimeFields from './BotRuntimeFields.vue'
import BotChannelSetup, { type ChannelSetupInput } from './BotChannelSetup.vue'
import BotSetupProposalCard from './BotSetupProposalCard.vue'
import BotStructuredInputCard from './BotStructuredInputCard.vue'

const emit = defineEmits<{
  close: []
  catalogChanged: []
  openEntity: [entity: AppliedSetupEntity]
}>()

const view = ref<BotSetupGuideView | null>(null)
const scenarioCatalog = ref<SetupScenarioCatalogView | null>(null)
const scenariosLoading = ref(false)
const scenariosError = ref('')
const draft = ref('')
const draftSaveFailed = ref(false)
const draftLimit = 16000
const confirmation = ref<{ mode: 'fill'; text: string } | { mode: 'clear' | 'new' } | null>(null)
const combinedDraft = computed(() => confirmation.value?.mode === 'fill' ? draft.value + '\n\n' + confirmation.value.text : '')
const loading = ref(false)
const busy = ref(false)
const instantiatingId = ref<string | null>(null)
const error = ref('')
const notice = ref('')
const lastCreatedEntity = ref<AppliedSetupEntity | null>(null)
const composer = useTemplateRef('composer')
const panelId = useId()
const runtimeFieldsRevision = ref(0)

const manualCatalogOpen = ref<boolean | null>(null)
const activeCategory = ref<SetupScenarioCategory | 'all'>('all')
const showProfiles = ref(false)
const activeProfileFilter = ref<BotProfile | 'all'>('all')
const selectedScenarioId = ref<string>('spec-analyst')
const selectedProjectId = ref<string>('')
const customNameInput = ref('')
const prototypePreview = ref(false)
watch(selectedProjectId, () => { prototypePreview.value = false }, { flush: 'sync' })
const scrollArea = useTemplateRef('scrollArea')
const channelId = ref('')
const channelTemplates = computed(() => activeCatalog.value?.scenarios.filter(item => item.kind === 'channel') ?? [])
const channel = computed(() => channelTemplates.value.find(item => item.id === channelId.value))
// Keep only a digest and a request key. Never store the draft or approval.
const pending = shallowRef<{ id: string; digest: string }>()
const previousRequest = computed(() => pending.value && view.value?.proposals.find(p =>
  p.scenarioRequest?.key === pending.value?.id || p.appliedIdempotencyKey === pending.value?.id))
const recovered = computed(() => previousRequest.value?.appliedEntities.find(e => e.kind === 'channel') ??
  previousRequest.value?.appliedEntities[0])
function storageKey(id: string) { return 'yss.setup.pending.' + id }
function restoreAttempt(id: string) {
  const raw = localStorage.getItem(storageKey(id))
  pending.value = raw ? JSON.parse(raw) : undefined
}
function clearAttempt(id = view.value?.session.id, key = pending.value?.id) {
  if (!id) return
  restoreAttempt(id)
  if (pending.value?.id !== key) return
  localStorage.removeItem(storageKey(id))
  pending.value = undefined
}
function openRecovered() {
  const entity = recovered.value
  if (!entity?.conversationId) return
  clearAttempt()
  emit('openEntity', entity)
}
let lastChannel = ''
let previousScroll = 0
let channelOrigin: string | undefined

function configureChannel(id?: string) {
  if (!channel.value) {
    previousScroll = scrollArea.value?.scrollTop ?? 0
    channelOrigin = id
  }
  channelId.value = channelTemplates.value.find(item => item.id === (id ?? lastChannel))?.id ?? channelTemplates.value[0]?.id ?? ''
  lastChannel = channelId.value
  error.value = ''
  void nextTick(() => {
    scrollArea.value?.scrollTo(0, 0)
    const toggle = scrollArea.value?.querySelector<HTMLElement>('.preset-toggle')
    const active = scrollArea.value?.querySelector<HTMLElement>('.channel-presets [aria-pressed=true]')
    const target = toggle?.getClientRects().length ? toggle : active
    target?.focus({ preventScroll: true })
  })
}

function returnToGrid(showCoordinator = false) {
  channelId.value = ''
  if (showCoordinator) {
    resetScenarioFilters()
    selectedScenarioId.value = coordinatorScenarioId
  }
  void nextTick(() => {
    scrollArea.value?.scrollTo(0, previousScroll)
    focusTemplate(showCoordinator ? coordinatorScenarioId : channelOrigin)
  })
}

function focusTemplate(id?: string) {
  const target = scrollArea.value?.querySelector<HTMLElement>(`[data-template="${id}"] .setup-card-title`)
    ?? scrollArea.value?.querySelector<HTMLElement>('[data-category="channel"]')
  target?.focus({ preventScroll: true })
  target?.closest('[data-template]')?.scrollIntoView({ block: 'nearest' })
}

function selectTemplate(item: SetupScenarioCatalogItem, create = false) {
  if (item.kind === 'channel') return configureChannel(item.id)
  selectedScenarioId.value = item.id
  if (create) return void handleInstantiate('apply_now')
  void nextTick(() => {
    const back = scrollArea.value?.querySelector<HTMLElement>('.setup-detail-back')
    if (back?.getClientRects().length) {
      back.focus({ preventScroll: true })
      back.closest('aside')?.scrollIntoView({ block: 'start' })
    }
  })
}

const isRunning = computed(() =>
  view.value?.session.status === 'running' || view.value?.session.status === 'waitingInput',
)
const guideRuntime = computed(() => view.value?.session.runtime)
const guideStatus = computed(() => view.value?.hostAvailability[view.value.session.runtime.host])
const newAssistantRuntime = computed(() => {
  const runtime = guideRuntime.value
  if (!runtime || runtime.host !== 'pi' || runtime.model) return runtime
  const model = guideStatus.value?.model
  return model ? { ...runtime, model: { provider: model.provider, id: model.id } } : runtime
})
const guideRuntimeLabel = computed(() => {
  const runtime = newAssistantRuntime.value
  if (!runtime) return ''
  const model = runtime.host === 'opencode' ? guideStatus.value?.model ?? runtime.model : runtime.model
  return botRuntimeLabel({ ...runtime, model })
})
const guideReady = computed(() => {
  const runtime = newAssistantRuntime.value
  const status = guideStatus.value
  if (!runtime || !status?.available) return false
  if (!runtime.model) return runtime.host === 'dsh'
  return runtime.model.provider === status.model?.provider && runtime.model.id === status.model.id
})
const guideUnavailableMessage = computed(() => {
  const runtime = newAssistantRuntime.value
  if (!runtime) return ''
  if (runtime.host === 'mcode' && !runtime.model) return '请在顶部选择 MiniMax Code 的服务商和模型。'
  if (runtime.host === 'opencode' && !runtime.model) return '请在顶部选择 OpenCode 的服务和模型。'
  if (runtime.host === 'pi' && !runtime.model) return '无法确认 Pi 的默认模型，请在顶部选择具体模型。'
  return guideStatus.value?.message || `${agentHostLabels[runtime.host]} 尚未就绪，请核对配置或选择其他宿主。`
})
const { sourceState } = useWorkbench()
const isStalled = computed(() =>
  (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled',
)
const cannotInstantiate = computed(() =>
  !!instantiatingId.value || busy.value || isRunning.value || isStalled.value || isFallbackCatalog.value || !guideReady.value,
)
const canManagePi = computed(() => !dshWorkbenchView.value && !isStalled.value)
const canRefresh = computed(() => !dshReadOnlyView.value && !isStalled.value)
const wizardOpen = shallowRef(false)
const piNotReadyKind = computed(() => {
  const piStatus = view.value?.hostAvailability.pi
  if (!piStatus || piStatus.available) return 'ready'
  return classifyPiNotReady({ available: false, message: piStatus.message })
})

const hasConversationContent = computed(() =>
  Boolean(view.value?.rounds.length || view.value?.proposals.length || view.value?.receipts.length),
)
const catalogExpanded = computed(() => {
  if (manualCatalogOpen.value !== null) return manualCatalogOpen.value
  if (!view.value) return false
  return !hasConversationContent.value
})

const SETUP_PROFILE_IDS = ['spec', 'frontend', 'backend', 'test', 'deploy', 'maintain', 'review'] as const

function buildFallbackScenarioCatalog(): SetupScenarioCatalogView {
  const byId = new Map(SETUP_SCENARIO_PRESETS.map(item => [item.id, item]))
  return {
    cliBundleReady: false,
    bundleDigest: null,
    categoryLabels: SETUP_SCENARIO_CATEGORY_LABELS,
    selectedProject: null,
    cliProfiles: SETUP_PROFILE_IDS.map(id => ({
      id,
      label: botProfiles[id].label,
      description: botProfiles[id].description,
      bundleAvailable: false,
      defaultSkillsCount: 0,
      optionalSkillsCount: 0,
      retiredCount: 0,
      totalSkills: 0,
      defaultSkills: [],
      optionalSkills: [],
    })),
    projects: [],
    activeAssistants: [],
    scenarios: SETUP_SCENARIO_PRESETS.map(preset => ({
      ...preset,
      recommendedSkills: [],
      suggestedName: preset.name,
      nameConflict: false,
      skills: [],
      profileTotalSkills: 0,
      reusePlan: preset.kind === 'channel'
        ? {
            folderAction: 'create_new',
            folderId: null,
            folderName: preset.name,
            members: (preset.members ?? []).map((member) => {
              const rolePreset = byId.get(member.scenarioId)
              const roleName = rolePreset?.name ?? member.scenarioId
              return {
                roleScenarioId: member.scenarioId,
                roleName,
                cliProfile: rolePreset?.cliProfile ?? 'custom',
                duty: member.duty,
                status: 'create_new',
                matchedAssistants: [],
                selectedAssistantId: null,
                selectedAssistantName: roleName,
                createName: roleName,
                defaultMember: member.scenarioId === preset.defaultMemberScenarioId,
              }
            }),
            reuseCount: 0,
            ambiguousCount: 0,
            createCount: preset.members?.length ?? 0,
          }
        : null,
    })),
  }
}

const fallbackScenarioCatalog = buildFallbackScenarioCatalog()
const isFallbackCatalog = computed(() => !scenarioCatalog.value && Boolean(scenariosError.value))
const activeCatalog = computed<SetupScenarioCatalogView | null>(() =>
  scenarioCatalog.value ?? (scenariosError.value ? fallbackScenarioCatalog : null),
)

const loadingLabel = computed(() => {
  if (loading.value) return '正在加载搭建会话…'
  if (catalogExpanded.value && scenariosLoading.value && !activeCatalog.value) return '正在读取场景模板…'
  return ''
})

const categoryTabs = computed<Array<{ id: SetupScenarioCategory | 'all'; label: string; count: number }>>(() => {
  const catalog = activeCatalog.value
  const items = catalog?.scenarios ?? []
  const labels = catalog?.categoryLabels ?? SETUP_SCENARIO_CATEGORY_LABELS
  const counts: Record<string, number> = { all: items.length, spec: 0, engineering: 0, delivery: 0, channel: 0 }
  for (const item of items) {
    if (item.id === coordinatorScenarioId) continue
    counts[item.category] = (counts[item.category] ?? 0) + 1
  }
  return (['all', 'spec', 'engineering', 'delivery', 'channel'] as const).map(id => ({
    id,
    label: id === 'all' ? '全部' : labels[id],
    count: counts[id] ?? 0,
  }))
})

const filteredScenarios = computed(() => {
  const items = activeCatalog.value?.scenarios ?? []
  return items.filter((item) => {
    if (activeCategory.value !== 'all' && item.category !== activeCategory.value) return false
    if (activeProfileFilter.value !== 'all') {
      if (item.cliProfile === activeProfileFilter.value) return true
      if (item.cliProfiles?.includes(activeProfileFilter.value)) return true
      return false
    }
    return true
  })
})

const selectedScenario = computed<SetupScenarioCatalogItem | null>(() => {
  const all = activeCatalog.value?.scenarios ?? []
  const visible = filteredScenarios.value.filter(item => item.kind === 'assistant')
  const current = all.find(s => s.id === selectedScenarioId.value)
  if (current && visible.some(v => v.id === current.id)) return current
  return visible[0] ?? null
})

const preparationScenario = computed(() => channel.value ?? selectedScenario.value)
const preparationDialog = shallowRef<{ selected?: ProjectReadiness; config: PreparationConfig; proposalId?: string }>()
const savedProposal = shallowRef<ProjectPreparation>()
const proposalRefresh = shallowRef(0)
const prepared = shallowRef<ProjectPreparation>()
const uncommittedRoles = computed(() => prepared.value?.entries
  .filter(entry => entry.uncommitted).map(entry => roleLabel[entry.role]).join('、'))
const canPrepare = computed(() => !!view.value && !dshWorkbenchView.value && !isFallbackCatalog.value &&
  !busy.value && !isRunning.value && !isStalled.value && !instantiatingId.value && !pending.value &&
  (channel.value ? channel.value.id === rndScenario : !!selectedScenario.value && selectedScenario.value.cliProfile !== 'custom'))
watch([() => view.value?.session.id, () => preparationScenario.value?.id], () => {
  preparationDialog.value = undefined
  prepared.value = undefined
}, { flush: 'sync' })

watch([() => view.value?.session.id, () => preparationScenario.value?.id, catalogExpanded, proposalRefresh],
  ([setupSessionId, scenarioId, expanded], _, cleanup) => {
    savedProposal.value = undefined
    if (!setupSessionId || !scenarioId || !expanded || !canPrepare.value) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    void getProjectPreparation({ setupSessionId, scenarioId }, controller.signal).then(result => {
      if (!controller.signal.aborted && result?.proposal) savedProposal.value = result
    }).catch(() => { /* Opening the dialog retries the read with visible error handling. */ })
  }, { immediate: true })
function openPreparation(selected?: ProjectReadiness, channelDraft?: PreparationConfig) {
  preparationDialog.value = {
    selected,
    config: { ...(channelDraft ?? { customName: customNameInput.value.trim() || undefined }), runtime: newAssistantRuntime.value },
  }
}
function closePreparation() {
  preparationDialog.value = undefined
  proposalRefresh.value++
}
function proposalSaved(result: ProjectPreparation) {
  closePreparation()
  savedProposal.value = result
}
function prepareAction(row: ProjectReadiness) {
  const scenario = selectedScenario.value
  if (!scenario || !row.actions?.length || !canPrepare.value) return ''
  if (row.actions.includes('attach')) return '按需接入 YSS 资源'
  if (scenario.id === 'spec-reviewer') return ''
  if (row.actions.includes('new') || row.actions.includes('generate')) {
    const label = recommendation(scenario)
    return label ? '推荐在此创建 ' + label : '准备工程资源'
  }
  return ''
}
function usePreparedProjects(result: ProjectPreparation) {
  const scenario = preparationScenario.value
  if (result.status !== 'completed' || result.input.scenarioId !== scenario?.id ||
      result.input.setupSessionId !== view.value?.session.id) return
  const mainId = result.entries.find(row => row.role === scenario.cliProfile)?.projectId
  if (!mainId || result.entries.some(row => !row.projectId)) {
    error.value = '准备结果缺少工程登记信息，请重新核对。'
    preparationDialog.value = undefined
    return
  }
  preparationDialog.value = undefined
  selectedProjectId.value = mainId
  prepared.value = result
  prototypePreview.value = false
  error.value = ''
  lastCreatedEntity.value = null
  if (!channel.value) {
    if (result.proposal) customNameInput.value = result.proposal.customName ?? ''
    assistantProjects.recheck()
  }
  void loadScenarios(mainId)
  emit('catalogChanged')
}
const assistantProjects = useCreationProjects(() => channel.value ? [] : [
  { id: selectedProjectId.value, label: '助手绑定工程' },
], () => JSON.stringify([selectedScenario.value?.id, customNameInput.value, newAssistantRuntime.value]), {
  confirmGit: true, profile: () => selectedScenario.value?.cliProfile,
})
const disableAssistantCreate = computed(() => cannotInstantiate.value || assistantProjects.blocked ||
  (!!selectedProjectId.value && (scenariosLoading.value || !!scenariosError.value)))

const skillCounts = computed(() => {
  const counts = { auto: 0, manual: 0, missing: 0 }
  for (const skill of selectedScenario.value?.skills ?? []) {
    if (!skill.available) counts.missing++
    else if (skill.manualOnly) counts.manual++
    else counts.auto++
  }
  return counts
})

// 卡片可在同一次点击中切换模板并创建，必须在读取新模板的配置前清空旧选择。
watch(
  () => selectedScenario.value?.id,
  (nextId, prevId) => {
    if (nextId !== prevId) {
      prototypePreview.value = false
      customNameInput.value = ''
    }
  },
  { flush: 'sync' },
)

const totalBundleSkillsCount = computed(() =>
  (activeCatalog.value?.cliProfiles ?? []).reduce((sum, p) => sum + p.totalSkills, 0),
)

const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '暂不绑定工程（CLI 随包）' },
  ...(activeCatalog.value?.projects ?? []).map(p => ({
    value: p.id,
    label: `工程：${p.name}`, description: p.rootPath,
  })),
])

let scenarioLoadVersion = 0
async function loadScenarios(projectId = selectedProjectId.value) {
  const version = ++scenarioLoadVersion
  scenariosLoading.value = true
  scenariosError.value = ''
  try {
    const catalog = await getSetupScenarios(projectId || null)
    if (version === scenarioLoadVersion) scenarioCatalog.value = catalog
  } catch (err) {
    if (version === scenarioLoadVersion) scenariosError.value = errorMessage(err)
  } finally {
    if (version === scenarioLoadVersion) scenariosLoading.value = false
  }
}

let loadVersion = 0
async function load(syncDraft = false) {
  const version = ++loadVersion
  loading.value = !view.value
  error.value = ''
  try {
    const res = await getSetupGuide()
    if (version !== loadVersion) return
    if (syncDraft || !view.value) draft.value = res.session.draft || ''
    view.value = res
    restoreAttempt(res.session.id)
    if (manualCatalogOpen.value === null) {
      manualCatalogOpen.value = !(res.rounds.length || res.proposals.length || res.receipts.length)
    }
  } catch (err) {
    if (version === loadVersion) error.value = errorMessage(err)
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

onMounted(() => {
  void load(true)
  void loadScenarios()
})

useRealtimeTopic('bots:setup', () => {
  void load(false)
})

function toggleCatalog() {
  manualCatalogOpen.value = !catalogExpanded.value
}

function handleProfilePillClick(profileId: BotProfile) {
  activeProfileFilter.value = activeProfileFilter.value === profileId ? 'all' : profileId
}

const hasActiveScenarioFilters = computed(() =>
  activeCategory.value !== 'all' || activeProfileFilter.value !== 'all',
)

function resetScenarioFilters() {
  activeCategory.value = 'all'
  activeProfileFilter.value = 'all'
}

function handleProjectFilterChange(value: string) {
  if (selectedProjectId.value !== value) prepared.value = undefined
  selectedProjectId.value = value
  void loadScenarios(selectedProjectId.value)
}

// A blur and the following template click can save two different drafts in one turn.
let savingDraft = Promise.resolve()
function handleDraftBlur() {
  const sessionId = view.value?.session.id
  if (!sessionId || busy.value || isRunning.value) return
  const text = draft.value
  savingDraft = savingDraft.then(async () => {
    if (view.value?.session.id !== sessionId || (!draftSaveFailed.value && view.value.session.draft === text)) return
    try {
      const saved = await saveSetupGuideDraft(text)
      if (view.value?.session.id === saved.id) {
        view.value.session.draft = saved.draft
        draftSaveFailed.value = false
      }
    } catch {
      if (view.value?.session.id === sessionId) draftSaveFailed.value = true
    }
  })
}

async function handleGuideRuntimeChange(runtime: BotRuntime) {
  const { host, model, thinkingLevel } = runtime
  if (!isExecutableAgentHost(host) || !view.value || busy.value || isRunning.value || isStalled.value) return
  const previous = view.value.session.runtime
  const changed = host !== previous.host || model?.provider !== previous.model?.provider ||
    model?.id !== previous.model?.id || thinkingLevel !== previous.thinkingLevel
  if (changed && (isControlledBotHost(host) || isControlledBotHost(previous.host))) {
    if (view.value.rounds.length) {
      error.value = '该搭建会话已有对话记录，请先开启新搭建，再选择其他接收方。'
      return
    }
    if (draft.value.trim() && (!isControlledBotHost(previous.host) || previous.model)) {
      error.value = '请先清空或复制当前草稿，再选择其他接收方。'
      return
    }
  }
  busy.value = true
  error.value = ''
  try {
    await setSetupGuideRuntime({ host, model, thinkingLevel })
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

function handleComposerKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  if (!event.repeat) void handleSend()
}

async function handleSend() {
  if (!draft.value.trim() || busy.value || isRunning.value || !guideReady.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await savingDraft
    if (!newAssistantRuntime.value) return
    await sendSetupGuideMessage(draft.value.trim(), newAssistantRuntime.value)
    draftSaveFailed.value = false
    draft.value = ''
    manualCatalogOpen.value = false
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleStop() {
  busy.value = true
  error.value = ''
  try {
    const res = await stopSetupGuide()
    if (res.stalledNotice) notice.value = res.stalledNotice
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

let resetTrigger: HTMLElement | undefined
function requestReset(mode: 'clear' | 'new', event: MouseEvent) {
  if (!draft.value && !hasConversationContent.value) return void handleReset(mode)
  resetTrigger = event.currentTarget as HTMLElement
  confirmation.value = { mode }
}

function restoreDialogFocus() {
  if (resetTrigger) {
    resetTrigger.focus()
    resetTrigger = undefined
  } else focusComposer()
}

async function handleReset(mode: 'clear' | 'new') {
  confirmation.value = null
  if (isRunning.value || busy.value || instantiatingId.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  lastCreatedEntity.value = null
  try {
    await savingDraft
    const res = await resetSetupGuide(mode)
    draftSaveFailed.value = false
    draft.value = ''
    manualCatalogOpen.value = null
    notice.value = mode === 'new'
      ? `已开启新搭建会话${res.dismissedProposalCount ? `（作废 ${res.dismissedProposalCount} 张未应用提案）` : ''}。`
      : `已清空记录${res.dismissedProposalCount ? `（作废 ${res.dismissedProposalCount} 张未应用提案）` : ''}。`
    await Promise.all([load(true), loadScenarios()])
    emit('catalogChanged')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

function handleProposalChanged() {
  void load(false)
  void loadScenarios()
  emit('catalogChanged')
}

function handleFillDraft(text: string) {
  if (isRunning.value || busy.value) return
  if (text.length > draftLimit) {
    error.value = '内容超出输入框上限，请精简后再填入。'
    return
  }
  if (draft.value.trim() && draft.value !== text) {
    confirmation.value = { mode: 'fill', text }
    return
  }
  applyDraft(text)
}

function applyDraft(text: string) {
  const fromDialog = !!confirmation.value
  confirmation.value = null
  draft.value = text
  handleDraftBlur()
  if (!fromDialog) void nextTick(focusComposer)
}

function focusComposer() {
  const el = composer.value?.$el as HTMLTextAreaElement | undefined
  el?.focus()
  el?.setSelectionRange(draft.value.length, draft.value.length)
}

function handleCustomizeInChat(scenario: SetupScenarioCatalogItem) {
  if (busy.value || isRunning.value) return
  const projectName = (id: string) => activeCatalog.value?.projects.find(p => p.id === id)?.name
  const name = customNameInput.value.trim()
  const mainProject = projectName(selectedProjectId.value)
  if (scenario.kind === 'assistant') {
    const parts = [scenario.promptTemplate]
    if (name) parts.push(`名称请设为「${name}」。`)
    if (mainProject) parts.push(`关联工程「${mainProject}」（只读视野参考）。`)
    handleFillDraft(parts.join('\n'))
    return
  }
}

async function handleInstantiate(mode: 'apply_now' | 'create_proposal', config?: ChannelSetupInput, check: CreationProjects = assistantProjects) {
  const scenario = config ? channel.value : selectedScenario.value
  const runtime = newAssistantRuntime.value
  const sessionId = view.value?.session.id
  if (!scenario || cannotInstantiate.value || !runtime || !sessionId) return
  if (mode === 'apply_now' && (check.blocked || (!config && disableAssistantCreate.value))) return
  const projectConfirmations = mode === 'apply_now' ? check.confirmations : undefined
  if (mode === 'apply_now') check.start()
  let key: string | undefined
  instantiatingId.value = scenario.id
  error.value = ''
  notice.value = ''
  lastCreatedEntity.value = null
  try {
    const payload = {
      ...(config ?? (customNameInput.value.trim() ? { customName: customNameInput.value.trim() } : {})),
      mode,
      ...(selectedProjectId.value ? { projectId: selectedProjectId.value } : {}),
      preparationId: prepared.value?.id,
      runtime,
      reuseExistingMembers: config?.reuseExistingMembers ?? false,
      skillPreviewDigest: config?.skillPreviewDigest ?? scenario.skillPreviewDigest,
      prototypePreview: (config?.prototypePreview ?? prototypePreview.value) || undefined,
    }
    const bytes = new TextEncoder().encode(JSON.stringify([scenario.id, payload]))
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-')
    restoreAttempt(sessionId)
    if (pending.value && pending.value.digest !== digest) {
      throw new Error('上次请求尚未核对，请先查看原提案或明确开始另一项创建。')
    }
    key = pending.value?.id ?? 'ui_' + crypto.randomUUID()
    localStorage.setItem(storageKey(sessionId), JSON.stringify({ id: key, digest }))
    const res = await instantiateSetupScenario(scenario.id, { ...payload, mode, projectConfirmations, setupSessionId: sessionId, idempotencyKey: key })
    clearAttempt(sessionId, key)
    if (prepared.value?.id === savedProposal.value?.id) savedProposal.value = undefined
    prepared.value = undefined
    prototypePreview.value = false
    customNameInput.value = ''
    if (mode === 'apply_now' && res.primaryEntity?.conversationId) {
      // Opening the result refreshes the catalog. Do not wait for another template/model discovery.
      channelId.value = ''
      emit('openEntity', res.primaryEntity)
      return
    }
    await Promise.all([load(false), loadScenarios()])
    emit('catalogChanged')

    if (mode === 'create_proposal') {
      channelId.value = ''
      manualCatalogOpen.value = false
      notice.value = `已生成「${scenario.name}」提案卡，可在下方微调并应用。`
      return
    }

    lastCreatedEntity.value = res.primaryEntity
    const targetName = res.primaryEntity?.name || scenario.name
    notice.value = `已创建「${targetName}」。`
  } catch (err) {
    if (mode === 'apply_now') check.failed(err)
    if (key && err instanceof ApiError && !err.context.recovery && err.status >= 400 && err.status < 500 && err.status !== 408) {
      clearAttempt(sessionId, key)
    } else if (key) {
      await load()
      if (previousRequest.value?.status === 'applied') emit('catalogChanged')
    }
    error.value = previousRequest.value?.status === 'applied' ? '' : errorMessage(err)
    void loadScenarios()
  } finally {
    check.stop()
    instantiatingId.value = null
  }
}

function sourceLabel(source: string | null): string {
  if (!source) return '暂缺'
  if (source === 'CLI Bundle' || source.startsWith('CLI Bundle')) return 'CLI Bundle 随包只读技能'
  return `本地工程技能 (${source})`
}
</script>

<template>
  <section class="flex h-full flex-col overflow-hidden" aria-label="系统级用对话搭建引导会话">
    <header class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
      <div class="flex items-center gap-1.5">
        <Button type="button" size="icon-xs" variant="ghost" aria-label="返回" @click="emit('close')">
          <ArrowLeft :size="14" />
        </Button>
        <Sparkles :size="15" class="text-primary" aria-hidden="true" />
        <h2 class="m-0 text-sm font-semibold">用对话搭建助手与频道</h2>
        <HelpTip
          text="顶部选择用于搭建对话和新建助手。复用已有助手时保留其原设置。场景库一键创建不会发送任务。"
          label="查看搭建引导说明"
        />
      </div>

      <div class="setup-actions flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          :variant="catalogExpanded ? 'secondary' : 'outline'"
          :disabled="loading"
          @click="toggleCatalog"
        >
          <Layers :size="12" aria-hidden="true" />
          <span>场景库 ({{ activeCatalog?.scenarios.length ?? SETUP_SCENARIO_PRESETS.length }})</span>
          <ChevronUp v-if="catalogExpanded" :size="12" aria-hidden="true" />
          <ChevronDown v-else :size="12" aria-hidden="true" />
        </Button>
        <BotRuntimeFields
          v-if="view"
          :key="runtimeFieldsRevision"
          class="setup-runtime w-[22rem] max-w-full"
          inline
          allow-pi-default
          host-label="搭建对话和新助手的 Agent"
          model-label="搭建对话和新助手的模型"
          :model-value="view.session.runtime"
          :availability="view.hostAvailability"
          :disabled="isRunning || busy || !!instantiatingId || isStalled"
          @update:model-value="handleGuideRuntimeChange"
        />
        <Button type="button" size="xs" variant="outline" :disabled="loading || isRunning || busy || !!instantiatingId" @click="requestReset('new', $event)">
          <PlusCircle :size="12" aria-hidden="true" /><span>新搭建</span>
        </Button>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="清空搭建记录" title="清空搭建记录"
          :disabled="loading || isRunning || busy || !!instantiatingId" @click="requestReset('clear', $event)">
          <Trash2 :size="12" aria-hidden="true" />
        </Button>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="刷新引导会话" :disabled="loading" @click="load(false); loadScenarios()">
          <RotateCcw :size="12" />
        </Button>
      </div>
    </header>

    <div ref="scrollArea" class="setup-scroll flex-1 overflow-y-auto px-4 py-3">
      <div class="w-full space-y-3">
        <div v-if="pending && !instantiatingId" role="status" class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2 text-xs">
          <span v-if="recovered">已找回上次创建的「{{ recovered.name }}」{{ recovered.lifecycleState === 'archived' ? '（已归档）' : '' }}，无需重复创建。</span>
          <span v-else-if="previousRequest">已找回上次提案，请在下方核对处理结果。</span>
          <span v-else>上次创建结果待核对。请刷新引导会话，或用相同配置重试原请求。</span>
          <Button v-if="recovered?.conversationId && (!recovered.lifecycleState || recovered.lifecycleState === 'active')" size="xs" @click="openRecovered">打开原会话</Button>
          <Button variant="outline" size="xs" @click="clearAttempt()">开始另一项创建</Button>
        </div>
        <Alert v-if="error" role="alert" class="rounded-[8px]">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>

        <div v-if="notice" role="status" class="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-primary/25 bg-primary/5 px-3 py-1.5 text-xs">
          <span class="flex items-center gap-1.5 text-foreground">
            <CheckCircle2 :size="13" class="shrink-0 text-primary" aria-hidden="true" />
            <span>{{ notice }}</span>
          </span>
          <Button
            v-if="lastCreatedEntity?.conversationId"
            type="button"
            size="xs"
            variant="outline"
            @click="emit('openEntity', lastCreatedEntity)"
          >
            打开「{{ lastCreatedEntity.name }}」
          </Button>
        </div>

        <div
          v-if="view && !isRunning && !guideReady"
          role="status"
          class="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border/80 bg-muted/35 px-3 py-1.5 text-xs"
        >
          <span class="inline-flex items-center gap-1.5 text-muted-foreground">
            <AlertCircle :size="13" class="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>{{ guideUnavailableMessage }}</span>
            <HelpTip text="新助手使用顶部的 Agent 和模型。已有提案按卡片上的设置单独核对。" label="查看模型宿主说明" />
          </span>
          <div class="flex items-center gap-1.5">
            <Button
              v-if="guideRuntime?.host === 'pi' && piNotReadyKind === 'missing_or_incompatible' && canManagePi"
              type="button"
              size="xs"
              @click="wizardOpen = true"
            >
              安装 Pi
            </Button>
            <Button
              v-if="canRefresh"
              type="button"
              size="xs"
              variant="outline"
              :disabled="loading"
              @click="runtimeFieldsRevision++; load(false)"
            >
              重检
            </Button>
          </div>
        </div>
        <PiInstallWizardDialog v-model:open="wizardOpen" @completed="load(false)" />

        <div v-if="newAssistantRuntime && guideReady && (!catalogExpanded || isControlledBotHost(newAssistantRuntime.host))"
          class="flex flex-wrap items-center gap-x-2 pb-2 text-[12px] text-muted-foreground" role="status">
          <span v-if="!catalogExpanded">下次搭建将使用 <strong class="font-medium text-foreground [overflow-wrap:anywhere]">{{ guideRuntimeLabel }}</strong></span>
          <span v-if="isControlledBotHost(newAssistantRuntime.host)">搭建消息及盘点到的工作台配置会发送至所选服务；更换接收方请开启新搭建。</span>
        </div>

        <div v-if="loadingLabel" class="setup-scenario-workspace">
          <div class="setup-scenario-split">
            <LoadingSkeleton class="setup-catalog-pane p-3.5" variant="cards" :rows="6" :label="loadingLabel" show-status />
            <LoadingSkeleton class="setup-scenario-detail p-4" variant="detail" :rows="6" />
          </div>
        </div>

        <!-- Persistent Collapsible Scenario Library backed by yss-cli Profiles -->
        <section v-else-if="catalogExpanded" data-workbench-reveal :aria-labelledby="`${panelId}-catalog-title`" class="setup-scenario-workspace">
          <!-- Workspace Header -->
          <div class="setup-scenario-header">
            <div class="flex flex-wrap items-center gap-2 min-w-0">
              <h3 :id="`${panelId}-catalog-title`" class="m-0 text-xs font-semibold text-foreground">
                YSS 场景模板库
              </h3>
              <HelpTip
                text="内置覆盖 yss-cli 全 7 类工程 Profile（含 maintain 运维及多角色协作频道）。默认挂载所选角色的全部 CLI 默认技能。未绑定工程的频道只用本次材料，绑定后才加载技能。"
                label="查看场景模板库说明"
              />
              <span v-if="guideReady" role="status" class="inline-flex items-center gap-1 text-[11px] text-muted-foreground [overflow-wrap:anywhere]"
                title="搭建对话和新助手使用此模型，复用成员保留各自设置">
                <CheckCircle2 :size="13" class="shrink-0 text-emerald-600" aria-hidden="true" />
                新助手 · {{ guideRuntimeLabel }}
              </span>
              <Badge
                v-if="activeCatalog?.cliBundleReady"
                variant="secondary"
                class="h-5 gap-1 px-1.5 text-[11px] font-normal"
              >
                <ShieldCheck :size="11" class="text-primary" aria-hidden="true" />
                <span>{{ totalBundleSkillsCount }} 项随包条目（各角色合计）</span>
              </Badge>
              <Badge
                v-else-if="isFallbackCatalog"
                variant="outline"
                class="h-5 px-1.5 text-[11px] font-normal text-amber-700 dark:text-amber-300"
              >
                只读预览
              </Badge>
              <Badge
                v-else-if="activeCatalog"
                variant="outline"
                class="h-5 px-1.5 text-[11px] font-normal text-amber-700 dark:text-amber-300"
              >
                CLI 默认清单未就绪
              </Badge>
            </div>

            <div class="setup-project-actions">
              <div v-if="!channel && activeCatalog?.projects.length" class="project-selector">
                <span>关联工程</span>
                <SingleSelect
                  :model-value="selectedProjectId"
                  :options="projectSelectOptions"
                  size="sm"
                  aria-label="可选关联工程" :disabled="!!instantiatingId"
                  class="min-w-0 w-[196px] max-w-full"
                  @update:model-value="handleProjectFilterChange"
                />
                <HelpTip
                  text="仅在创建时预选当前工程内唯一可验证的版本。缺少工程来源时才预选对应角色的 CLI 内置版。"
                  label="查看关联工程说明"
                />
              </div>
              <Button v-if="!channel && canPrepare" type="button" size="sm" variant="outline" class="new-project"
                @click="openPreparation()"><PlusCircle />新建工程</Button>
              <Button
                v-if="hasConversationContent"
                type="button"
                size="xs"
                variant="ghost"
                @click="manualCatalogOpen = false"
              >
                收起
              </Button>
            </div>
          </div>

          <div
            v-if="scenariosError"
            role="status"
            class="mx-3.5 mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-amber-500/35 bg-amber-500/5 px-3 py-1.5 text-xs"
          >
            <span class="inline-flex items-center gap-1.5 text-foreground">
              <AlertCircle :size="13" class="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span>{{ isFallbackCatalog ? '当前连接的工作台服务暂未提供场景库接口，已进入只读预览模式' : '工程或技能预览刷新失败，请重试后再创建。' }}</span>
              <HelpTip
                :text="`${scenariosError}。请重启工作台服务后再试。当前仍可浏览全部 ${fallbackScenarioCatalog.scenarios.length} 套预设与起步案例，并点击「填入定制」通过对话搭建。`"
                label="查看接口说明"
              />
            </span>
            <Button type="button" size="xs" variant="outline" @click="loadScenarios()">重试</Button>
          </div>

          <div v-if="activeCatalog && !activeCatalog.cliBundleReady && !isFallbackCatalog" role="alert" class="flex items-center gap-2 px-3 text-xs">
            <span v-if="!activeCatalog.bundleDigest">本机 YSS CLI 没有返回技能目录，请检查安装和版本后重试。</span>
            <span v-else>CLI 缺少以下角色的默认技能清单，请更新后重试。{{ activeCatalog.cliProfiles.filter(p => !p.initialSkills).map(p => p.label).join('、') }}</span>
            <Button type="button" size="xs" variant="outline" :disabled="scenariosLoading" @click="loadScenarios()">重试</Button>
          </div>
          <ProjectPreparationDialog v-if="preparationDialog && view && preparationScenario && activeCatalog"
            :session-id="view.session.id" :scenario="preparationScenario" :projects="activeCatalog.projects"
            :selected="preparationDialog.selected" :disabled="!canPrepare"
            :config="preparationDialog.config" :proposal-id="preparationDialog.proposalId"
            @close="closePreparation" @proposed="proposalSaved" @prepared="usePreparedProjects" />
          <div v-if="savedProposal?.proposal && savedProposal.id !== prepared?.id"
            class="project-notice">
            <div class="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
              <strong>工程与创建提案 · {{ savedProposal.input.name }}</strong>
              <span>{{ savedProposal.proposal.customName || preparationScenario?.suggestedName }}
                · {{ savedProposal.entries.length }} 个工程
                <template v-if="savedProposal.proposal.runtime"> · {{ botRuntimeLabel(savedProposal.proposal.runtime) }}</template>
              </span>
              <span class="text-muted-foreground">{{ savedProposal.status === 'preview' ? '待确认，尚未写入工程目录。' : '已保存准备进度。' }}创建前需重新核对技能与权限。</span>
            </div>
            <Button type="button" size="sm" variant="outline" :disabled="!canPrepare"
              @click="preparationDialog = { config: savedProposal.proposal, proposalId: savedProposal.id }">
              {{ savedProposal.status === 'preview' ? '查看并应用' : '继续准备' }}
            </Button>
          </div>
          <div v-if="prepared" class="project-notice" role="status">
            <div class="prepared-summary">
              <strong><CheckCircle2 :size="15" class="shrink-0 text-emerald-600" />{{ prepared.input.name }} 已准备</strong>
              <span>{{ scenariosLoading ? '正在刷新工程与技能…' : '请核对工程、技能和权限后再创建。' }}</span>
              <span v-if="prepared.proposal?.runtime && botRuntimeLabel(prepared.proposal.runtime) !== guideRuntimeLabel">
                提案运行工具为 {{ botRuntimeLabel(prepared.proposal.runtime) }}，当前使用顶部设置。
              </span>
              <template v-for="entry in prepared.entries" :key="entry.role">
                <span v-if="entry.commitSha" :title="entry.commitSha">{{ roleLabel[entry.role] }} 本地提交 <code>{{ entry.commitSha.slice(0, 10) }}</code></span>
              </template>
              <span v-if="uncommittedRoles" class="pending-files">
                {{ uncommittedRoles }} 生成文件尚未提交，隔离任务暂时无法使用这些文件。
              </span>
            </div>
          </div>
          <CreationProjectStatus v-if="!channel" class="assistant-project-status" :check="assistantProjects" :busy="!!instantiatingId">
            <template #action="{ row }">
              <Button v-if="prepareAction(row)" type="button" size="sm" variant="outline" class="new-project"
                @click="openPreparation(row)"><FolderCheck />{{ prepareAction(row) }}</Button>
            </template>
          </CreationProjectStatus>
          <!-- Split Master-Detail Body: Left = Template Catalog, Right = Selected Template Info -->
          <BotChannelSetup
            v-if="channel && activeCatalog" :key="channel.id"
            :default-runtime="newAssistantRuntime" :scenario="channel" :templates="channelTemplates" :catalog="activeCatalog"
            :preparation="prepared" :can-prepare="canPrepare" @prepare="openPreparation(undefined, $event)" @reassign="prepared = undefined"
            :project-id="selectedProjectId" :disabled="cannotInstantiate || scenariosLoading || !!scenariosError"
            :busy="busy || isRunning || !!instantiatingId" :error="error"
            @back="returnToGrid()" @coordinator="returnToGrid(true)" @select="configureChannel"
            @project="handleProjectFilterChange" @instantiate="handleInstantiate" @customize="handleFillDraft"
          />
          <div v-else-if="activeCatalog" class="setup-scenario-split">
            <!-- Left Pane: Filters + Template Card Catalog -->
            <div class="setup-catalog-pane">
              <div class="setup-catalog-toolbar">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-1" role="group" aria-label="场景分类">
                    <Button
                      v-for="tab in categoryTabs"
                      :key="tab.id"
                      type="button"
                      :data-category="tab.id"
                      :aria-pressed="tab.id === 'channel' ? undefined : activeCategory === tab.id"
                      size="xs"
                      :variant="activeCategory === tab.id ? 'default' : 'ghost'"
                      @click="tab.id === 'channel' ? configureChannel() : activeCategory = tab.id"
                    >
                      <span>{{ tab.label }}</span>
                      <span class="category-count ms-0.5 text-[10px] opacity-75 tabular-nums">{{ tab.count }}</span>
                    </Button>
                  </div>

                  <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                    <Button
                      v-if="activeCatalog.cliProfiles.length"
                      type="button"
                      size="xs"
                      :variant="activeProfileFilter === 'all' ? 'outline' : 'secondary'"
                      :aria-expanded="showProfiles"
                      :aria-label="activeProfileFilter === 'all' ? '角色筛选' : '角色筛选 · ' + activeProfileFilter"
                      title="角色筛选"
                      :aria-controls="`${panelId}-profiles`"
                      @click="showProfiles = !showProfiles"
                    >
                      <SlidersHorizontal :size="13" aria-hidden="true" />
                      <span class="filter-label">角色筛选</span>
                      <span v-if="activeProfileFilter !== 'all'">{{ activeProfileFilter }}</span>
                      <ChevronDown :size="12" :class="{ 'rotate-180': showProfiles }" aria-hidden="true" />
                    </Button>
                    <span v-if="hasActiveScenarioFilters">{{ filteredScenarios.length }}/{{ activeCatalog.scenarios.length }}</span>
                    <button
                      v-if="hasActiveScenarioFilters"
                      type="button"
                      class="setup-reset-link"
                      @click="resetScenarioFilters"
                    >
                      重置
                    </button>
                  </div>
                </div>

                <div v-show="showProfiles" :id="`${panelId}-profiles`" class="mt-2 flex flex-wrap items-center gap-1" role="group" aria-label="角色筛选">
                  <HelpTip text="按 CLI Profile 能力筛选单助手或相关协作频道" label="Profile 筛选说明" />
                  <button
                    type="button"
                    class="setup-profile-pill"
                    :class="activeProfileFilter === 'all' ? 'setup-profile-pill--active' : ''"
                    :aria-pressed="activeProfileFilter === 'all'"
                    @click="activeProfileFilter = 'all'"
                  >
                    全部
                  </button>
                  <button
                    v-for="prof in activeCatalog.cliProfiles"
                    :key="prof.id"
                    type="button"
                    class="setup-profile-pill"
                    :class="activeProfileFilter === prof.id ? 'setup-profile-pill--active' : ''"
                    :aria-pressed="activeProfileFilter === prof.id"
                    :title="`${prof.label}：${prof.description}${prof.bundleAvailable ? `（默认 ${prof.defaultSkillsCount} / 可选 ${prof.optionalSkillsCount}）` : ''}`"
                    @click="handleProfilePillClick(prof.id)"
                  >
                    <span>{{ prof.id }}</span>
                    <span v-if="prof.bundleAvailable" class="opacity-65 tabular-nums">{{ prof.totalSkills }}</span>
                  </button>
                </div>
              </div>

              <div v-if="filteredScenarios.length" class="setup-scenario-grid" role="list" aria-label="预设场景列表">
                <div
                  v-for="item in filteredScenarios"
                  :data-template="item.id"
                  :key="item.id"
                  role="listitem"
                  class="setup-scenario-card"
                  :class="{ 'setup-scenario-card--selected': selectedScenario?.id === item.id }"
                  :style="{ '--template-tint': item.tint }"
                  @click="selectTemplate(item)"
                >
                  <div class="flex items-start gap-2.5 min-w-0">
                    <WorkbenchRailIcon :name="item.icon" class="setup-scenario-icon" />
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex items-center gap-1 min-w-0">
                        <button type="button" class="setup-card-title truncate text-xs font-semibold text-foreground"
                          :aria-pressed="item.kind === 'assistant' ? selectedScenario?.id === item.id : undefined">
                          {{ item.name }}
                        </button>
                        <Badge v-if="item.nameConflict" variant="secondary" class="h-4 shrink-0 px-1 text-[10px] font-normal">
                          重名
                        </Badge>
                        <span class="setup-card-action shrink-0" @click.stop>
                          <HelpTip
                            mode="popover"
                            :title="item.name"
                            :text="item.description"
                            :meta="item.id === coordinatorScenarioId ? '只读协调 · 可单独创建后加入频道' : item.kind === 'channel' ? `归入目录「${item.folderName || '默认'}」` : `CLI Profile：${item.cliProfile} · 默认只读`"
                            :label="`查看 ${item.name} 简介`"
                          />
                        </span>
                      </div>
                      <p class="m-0 truncate text-[11px] text-muted-foreground" :title="item.title">
                        {{ item.title }}
                      </p>
                    </div>
                  </div>

                  <div class="setup-scenario-card-foot">
                    <div class="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                      <span v-if="item.id === coordinatorScenarioId" class="inline-flex items-center gap-1">
                        <ShieldCheck :size="12" /> 只读协调
                      </span>
                      <span
                        v-else-if="item.kind === 'assistant'"
                        class="inline-flex items-center gap-1"
                        :title="`CLI 默认技能 ${item.skills.filter(s => s.available).length}/${item.skills.length}`"
                      >
                        <Wrench :size="11" aria-hidden="true" />
                        <span>{{ item.skills.filter(s => s.available).length }}/{{ item.skills.length }}</span>
                      </span>
                      <span
                        v-else-if="item.reusePlan" class="inline-flex items-center gap-1"
                      >
                        <span class="setup-faces" title="含频道协调员">
                          <BotAvatar
                            v-for="member in item.reusePlan.members"
                            :key="member.roleScenarioId"
                            :avatar="member.matchedAssistants.find(a => a.id === member.selectedAssistantId)?.avatar"
                            :identity="member.selectedAssistantId ?? member.roleScenarioId"
                            :size="18"
                          />
                        </span>
                        <span>{{ item.reusePlan.members.length }} 人</span>
                      </span>
                      <span v-if="item.examples.length" class="inline-flex items-center gap-1" :title="`${item.examples.length} 个起步案例`">
                        <BookOpen :size="11" aria-hidden="true" />
                        <span>{{ item.examples.length }}</span>
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      :variant="selectedScenario?.id === item.id ? 'outline' : 'secondary'"
                      :class="{ 'setup-card-action': item.kind === 'assistant' && instantiatingId !== item.id }"
                      :aria-label="(item.kind === 'channel' ? '配置频道 ' : assistantProjects.label('一键创建') + ' ') + item.name"
                      :disabled="item.kind === 'channel' ? !!instantiatingId : disableAssistantCreate || !item.skillPreviewDigest"
                      :title="isFallbackCatalog ? '请先重启工作台服务以启用一键创建' : undefined"
                      @click.stop="selectTemplate(item, true)"
                    >
                      {{ item.kind === 'channel' ? '配置频道' : instantiatingId === item.id ? assistantProjects.label('创建中…') : assistantProjects.count ? '初始化并创建' : '一键创建' }}
                    </Button>
                  </div>
                </div>
              </div>

              <div v-else class="setup-catalog-empty">
                <p class="m-0 text-xs text-muted-foreground">当前筛选条件下暂无匹配的场景模板。</p>
                <Button type="button" size="xs" variant="outline" @click="resetScenarioFilters">
                  重置筛选条件
                </Button>
              </div>
            </div>

            <!-- Right Pane: Dedicated Template Detail Inspector -->
            <aside
              v-if="selectedScenario"
              class="setup-scenario-detail"
              :style="{ '--template-tint': selectedScenario.tint }"
              :aria-label="`${selectedScenario.name} 详情与案例`"
            >
              <div :key="selectedScenario.id" class="setup-scenario-detail-inner">
                <div class="setup-scenario-detail-header">
                  <button type="button" class="setup-detail-back" @click="focusTemplate(selectedScenario.id)">
                    <ArrowLeft :size="14" aria-hidden="true" />返回模板列表
                  </button>
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-start gap-2.5 min-w-0">
                      <WorkbenchRailIcon :name="selectedScenario.icon" class="setup-scenario-icon setup-scenario-icon--lg" />
                      <div class="min-w-0 space-y-0.5">
                        <div class="flex flex-wrap items-center gap-1">
                          <h4 class="m-0 text-[13px] font-semibold leading-snug text-foreground">
                            {{ selectedScenario.name }}
                          </h4>
                          <Badge variant="outline" class="h-4 px-1.5 text-[10px] font-normal">
                            {{ selectedScenario.id === coordinatorScenarioId ? '协调' : selectedScenario.cliProfile }}
                          </Badge>
                          <HelpTip
                            mode="popover"
                            :title="selectedScenario.name"
                            :text="selectedScenario.description"
                            :meta="`默认角色指令：\n${selectedScenario.instruction}`"
                            :label="`查看 ${selectedScenario.name} 完整说明`"
                          />
                        </div>
                        <p class="m-0 text-[11px] leading-relaxed text-muted-foreground">
                          {{ selectedScenario.title }}
                        </p>
                      </div>
                    </div>
                    <Badge variant="secondary" class="shrink-0 h-5 gap-1 px-1.5 text-[10px] font-normal" title="创建后默认只读，不自动运行模型">
                      <ShieldCheck :size="10" aria-hidden="true" />
                      <span>只读</span>
                    </Badge>
                  </div>
                </div>

                <div class="setup-scenario-detail-body">
                  <!-- Skills Breakdown with source icons -->
                  <div v-if="selectedScenario.id === coordinatorScenarioId" class="setup-detail-section text-xs leading-relaxed">
                    {{ selectedScenario.description }}
                  </div>
                  <div v-else class="setup-detail-section">
                    <div class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Wrench :size="11" aria-hidden="true" />
                      <span>初始技能</span>
                      <HelpTip
                        :text="`${selectedScenario.cliProfile} Profile 随包共 ${selectedScenario.profileTotalSkills} 项技能；只使用下列已核对的来源。未指定项保留在组合中，等待选择。`"
                        label="查看技能来源与预算说明"
                      />
                    </div>
                    <details v-if="selectedScenario.skills.length" class="setup-skills" :open="skillCounts.missing > 0">
                      <summary>
                        <span class="skill-meter" aria-hidden="true">
                          <span v-for="sk in selectedScenario.skills" :key="sk.name"
                            :class="{ missing: !sk.available, manual: sk.available && sk.manualOnly }" />
                        </span>
                        <span>{{ skillCounts.auto }} 自动</span>
                        <span v-if="skillCounts.manual">{{ skillCounts.manual }} 手动</span>
                        <strong v-if="skillCounts.missing" class="text-amber-700 dark:text-amber-300">{{ skillCounts.missing }} 待指定</strong>
                        <ChevronDown :size="14" aria-hidden="true" />
                      </summary>
                      <div
                        v-for="sk in selectedScenario.skills"
                        :key="sk.name"
                        class="setup-skill-row"
                        :title="sourceLabel(sk.source)"
                      >
                        <AlertCircle v-if="!sk.available" :size="13" class="text-amber-600" aria-hidden="true" />
                        <FolderCheck v-else-if="sk.source && !sk.source.startsWith('CLI Bundle')" :size="13" class="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <Package v-else :size="13" class="text-primary" aria-hidden="true" />
                        <span class="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{{ sk.name }}</span>
                        <span>{{ !sk.available ? '待指定' : sk.manualOnly ? '仅手动' : '自动' }}</span>
                        <HelpTip
                          mode="popover"
                          :title="sk.name"
                          :text="sk.description + (sk.hasExample ? '（含官方示例）' : '')"
                          :meta="sourceLabel(sk.source) + (sk.fingerprint ? ' · 指纹 ' + sk.fingerprint.slice(0, 8) : '')"
                          :label="`查看 ${sk.name} 说明与来源`"
                        />
                      </div>
                    </details>
                    <span v-else class="text-xs text-muted-foreground">{{ selectedScenario.cliProfile === 'custom' ? '空组合' : '未取得 CLI 默认技能清单' }}</span>
                  </div>

                  <label v-if="selectedProjectId && ['spec', 'frontend', 'test'].includes(selectedScenario.cliProfile)"
                    class="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox v-model="prototypePreview" :disabled="!!instantiatingId" />
                    允许预览绑定工程内的本地静态原型（仅直接创建时生效）
                  </label>

                  <!-- Mini Inline Rename Input -->
                  <div class="setup-detail-section">
                    <div class="flex items-center gap-2">
                      <Label :for="`${panelId}-custom-name`" class="shrink-0 text-[11px] font-medium text-muted-foreground">
                        名称
                      </Label>
                      <Input
                        :id="`${panelId}-custom-name`"
                        v-model="customNameInput"
                        size="mini"
                        type="text"
                        maxlength="128"
                        class="flex-1"
                        :placeholder="selectedScenario.suggestedName"
                      />
                      <HelpTip
                        :text="`留空自动命名为「${selectedScenario.suggestedName}」${selectedScenario.nameConflict ? '（已自动避重）' : ''}；自定义重名将提示更换。`"
                        label="查看命名说明"
                      />
                    </div>
                  </div>

                  <!-- Compact Examples (Cases) -->
                  <div v-if="selectedScenario.examples.length" class="setup-detail-section">
                    <div class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <BookOpen :size="11" aria-hidden="true" />
                      <span>起步案例 ({{ selectedScenario.examples.length }})</span>
                      <HelpTip
                        text="创建后自动带入新话题首页；点击案例「?」可看完整描述与预期交付，点击右侧箭头图标带入底部输入框。"
                        label="查看案例说明"
                      />
                    </div>
                    <div class="space-y-1.5">
                      <div
                        v-for="(ex, idx) in selectedScenario.examples"
                        :key="idx"
                        class="setup-example-row"
                      >
                        <div class="min-w-0 flex-1 space-y-0.5">
                          <div class="truncate text-[11px] font-medium text-foreground">{{ ex.title }}</div>
                          <div class="line-clamp-1 text-[11px] leading-snug text-muted-foreground">{{ ex.prompt }}</div>
                        </div>
                        <div class="flex shrink-0 items-center gap-0.5">
                          <HelpTip
                            mode="popover"
                            :title="ex.title"
                            :text="ex.prompt"
                            :meta="`预期交付：${ex.expectedOutcome}`"
                            :label="`查看 ${ex.title} 完整案例`"
                          />
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            title="带入底部输入框"
                            :aria-label="`带入案例 ${ex.title}`"
                            :disabled="isRunning || busy"
                            @click="handleFillDraft(ex.prompt)"
                          >
                            <CornerDownLeft :size="12" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- Grounded Action Footer -->
                <div class="setup-scenario-detail-footer">
                  <Button
                    type="button"
                    size="xs"
                    :disabled="disableAssistantCreate || !selectedScenario.skillPreviewDigest"
                    :title="isFallbackCatalog ? '请先重启工作台服务以启用一键创建' : undefined"
                    @click="handleInstantiate('apply_now')"
                  >
                    <Wand2 :size="12" aria-hidden="true" />
                    <span>{{ assistantProjects.label(instantiatingId === selectedScenario.id ? '创建中…' : '一键创建并打开') }}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    :disabled="cannotInstantiate || !selectedScenario.skillPreviewDigest || prototypePreview || scenariosLoading || !!scenariosError"
                    :title="isFallbackCatalog ? '请先重启工作台服务以启用提案卡生成' : undefined"
                    @click="handleInstantiate('create_proposal')"
                  >
                    生成提案卡
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    :disabled="isRunning || busy"
                    @click="handleCustomizeInChat(selectedScenario)"
                  >
                    填入定制
                  </Button>
                  <HelpTip
                    v-if="isFallbackCatalog"
                    text="当前后端暂未迁移场景创建接口，可点「填入定制」通过对话构建，或重启新版工作台后使用一键创建。"
                    label="查看创建限制说明"
                  />
                </div>
              </div>
            </aside>
          </div>
        </section>

        <!-- Existing Rounds, Structured Cards, Proposals & Receipts -->
        <template v-if="view">
          <article v-for="round in view.rounds" :key="round.id" class="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
            <div class="rounded bg-muted/60 px-3 py-2 font-medium">{{ round.prompt }}</div>
            <div class="flex items-center justify-between text-muted-foreground">
              <span>系统搭建引导 · {{ isWorkspaceAgent(round.host) ? agentHostLabels[round.host] : round.host }}</span>
              <span>{{ round.status }}</span>
            </div>
            <p v-if="round.reply" class="whitespace-pre-wrap leading-relaxed">{{ round.reply }}</p>
            <p v-if="round.error?.message" role="alert" class="text-destructive">{{ round.error.message }}</p>

            <BotStructuredInputCard
              v-for="card in view.structuredInputs.filter(c => c.jobId === round.id)"
              :key="card.id"
              :card="card"
              @changed="load(false)"
            />

            <BotSetupProposalCard
              v-for="prop in view.proposals.filter(p => p.jobId === round.id)"
              :key="prop.id"
              :proposal="prop" :scenario-catalog="activeCatalog"
              :guide-runtime="newAssistantRuntime"
              @changed="handleProposalChanged"
              @open-entity="emit('openEntity', $event)"
              @fill-draft="handleFillDraft"
            />
          </article>

          <BotStructuredInputCard
            v-for="card in view.structuredInputs.filter(c => !view!.rounds.some(r => r.id === c.jobId))"
            :key="card.id"
            :card="card"
            @changed="load(false)"
          />
          <BotSetupProposalCard
            v-for="prop in view.proposals.filter(p => !view!.rounds.some(r => r.id === p.jobId))"
            :key="prop.id"
            :proposal="prop" :scenario-catalog="activeCatalog"
            :guide-runtime="newAssistantRuntime"
            @changed="handleProposalChanged"
            @open-entity="emit('openEntity', $event)"
            @fill-draft="handleFillDraft"
          />

          <div v-if="view.receipts.length" class="space-y-1">
            <p v-for="rc in view.receipts" :key="rc.id" class="rounded bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
              {{ rc.text }}
            </p>
          </div>
        </template>
      </div>
    </div>

    <footer :aria-busy="loading" class="border-t border-border/80 bg-background/70 px-4 py-3">
      <div v-if="draftSaveFailed" role="alert" class="mb-1 flex items-center gap-2 text-xs text-destructive">
        <AlertCircle :size="14" aria-hidden="true" />草稿未保存
        <Button variant="outline" size="xs" :disabled="busy || isRunning" @click="handleDraftBlur">重试保存</Button>
      </div>
      <div class="w-full">
        <InputGroup class="bot-input" :class="{ 'setup-composer-compact': !draft && !isRunning }">
          <InputGroupTextarea
            ref="composer"
            v-model="draft"
            :rows="draft ? 2 : 1"
            :maxlength="draftLimit"
            :disabled="!view || isRunning || busy"
            aria-label="搭建需求"
            placeholder="描述需求，或从场景库填入案例…"
            @blur="handleDraftBlur"
            @keydown="handleComposerKey"
          />
          <InputGroupAddon align="block-end" class="bot-composer-tools">
            <div class="bot-composer-options text-[11px] text-muted-foreground">
              <span>⌘ / Ctrl+Enter 发送 · 零工程写工具</span>
            </div>
            <div class="bot-composer-actions">
              <Button
                v-if="isRunning"
                type="button"
                size="icon-sm"
                variant="outline"
                class="bot-send-btn bot-stop-btn"
                aria-label="停止引导运行"
                :disabled="busy"
                @click="handleStop"
              >
                <Square :size="13" aria-hidden="true" />
              </Button>
              <Button
                v-else
                type="button"
                size="icon-sm"
                class="bot-send-btn"
                aria-label="发送搭建需求"
                :disabled="busy || !draft.trim() || !guideReady"
                @click="handleSend"
              >
                <ArrowUp :size="15" aria-hidden="true" />
              </Button>
            </div>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </footer>
    <Dialog :open="!!confirmation" @update:open="open => { if (!open) confirmation = null }">
      <DialogContent class="sm:max-w-md" @close-auto-focus.prevent="restoreDialogFocus">
        <template v-if="confirmation?.mode === 'fill'">
          <DialogHeader>
            <DialogTitle>已有未发送的草稿</DialogTitle>
            <DialogDescription>
              {{ combinedDraft.length > draftLimit ? '追加后将超过 16000 字，请先精简草稿或选择替换。' : '可以追加到草稿末尾，或替换原有内容。填入后不会自动发送。' }}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" @click="confirmation = null">取消</Button>
            <Button variant="outline" :disabled="busy || isRunning" @click="applyDraft(confirmation.text)">替换草稿</Button>
            <Button :disabled="busy || isRunning || combinedDraft.length > draftLimit" @click="applyDraft(combinedDraft)">追加到末尾</Button>
          </DialogFooter>
        </template>
        <template v-else-if="confirmation">
          <DialogHeader>
            <DialogTitle>{{ confirmation.mode === 'new' ? '开启新搭建？' : '清空搭建记录？' }}</DialogTitle>
            <DialogDescription>当前搭建记录和草稿会被清空，未应用的提案会作废。已创建的助手和频道会保留。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" @click="confirmation = null">取消</Button>
            <Button variant="destructive" :disabled="busy || isRunning || !!instantiatingId" @click="handleReset(confirmation.mode)">
              {{ confirmation.mode === 'new' ? '开启新搭建' : '清空记录' }}
            </Button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.setup-scroll { container-type: size; }

@media (max-width: 640px) {
  .setup-actions { width: 100%; }
  .setup-runtime { order: 1; width: 100%; }
}

.setup-composer-compact:not(:focus-within) {
  flex-direction: row;
  min-height: 40px;
}
.setup-composer-compact:not(:focus-within) textarea {
  min-width: 0;
  min-height: 38px;
  padding: 8px 12px;
}
.setup-composer-compact:not(:focus-within) .bot-composer-tools {
  width: auto;
  padding: 4px;
  border: none;
  background: transparent;
}
.setup-composer-compact:not(:focus-within) .bot-composer-options { display: none; }

.setup-scenario-workspace {
  --setup-border: var(--bot-divider, var(--yss-colors-border, #e2e4e8));
  --setup-border-soft: var(--border, var(--yss-colors-border, #e6e8ec));
  --setup-border-strong: var(--yss-colors-border-control, #cbd0da);
  --setup-surface-card: var(--card, var(--brand-color-bg-container, #ffffff));
  --setup-surface-canvas: var(--bot-surface-center, var(--brand-color-bg-layout, #f7f8fa));
  --setup-surface-detail: var(--bot-surface-right, var(--card, #ffffff));
  --setup-accent: var(--yss-color-primary-control, #3e6ae1);
  --setup-ink: var(--foreground, var(--brand-color-text, #202020));
  --setup-ink-muted: var(--muted-foreground, var(--brand-color-text-secondary, #62666c));

  container-type: inline-size;
  border: 1px solid var(--setup-border);
  border-radius: 12px;
  background: var(--setup-surface-card);
  box-shadow: 0 1px 3px rgb(15 23 42 / 4%);
  overflow: clip;
}

.setup-scenario-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--setup-border);
  background: var(--setup-surface-card);
}

.setup-project-actions, .project-selector, .project-notice, .prepared-summary, .prepared-summary strong {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; min-width: 0;
  font-size: 12px; line-height: 1.5;
}
.setup-scenario-header > :first-child { flex: 1 1 360px; }
.project-selector { gap: 6px; flex-wrap: nowrap; }
.project-selector > span { flex: none; font-weight: 500; }
.new-project { color: var(--setup-accent); }
.project-notice, .assistant-project-status {
  border: none;
  border-bottom: 1px solid var(--setup-border);
  background: var(--setup-surface-canvas);
  padding: 9px 14px;
  border-radius: 0;
}
.project-notice { justify-content: space-between; overflow-wrap: anywhere; }
.prepared-summary { color: var(--setup-ink-muted); }
.prepared-summary strong { color: var(--setup-ink); gap: 6px; }
.pending-files { flex-basis: 100%; color: #88500c; }
@container (max-width: 450px) {
  .setup-project-actions { width: 100%; }
  .project-selector { flex: 1; }
  .project-selector > span { display: none; }
}

.setup-scenario-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
}

.setup-catalog-pane {
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--setup-surface-canvas);
}

.setup-catalog-toolbar {
  padding: 10px 14px;
  border-bottom: 1px solid var(--setup-border-soft);
  background: color-mix(in srgb, var(--setup-surface-card) 68%, var(--setup-surface-canvas));
}

.setup-reset-link {
  border: 0;
  background: transparent;
  padding: 0 2px;
  color: var(--setup-accent);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.setup-reset-link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.setup-profile-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--setup-border-soft);
  background: var(--setup-surface-card);
  color: var(--setup-ink-muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.setup-profile-pill:hover {
  border-color: var(--setup-border-strong);
  color: var(--setup-ink);
}

.setup-profile-pill--active {
  border-color: color-mix(in srgb, var(--setup-accent) 55%, var(--setup-border-soft));
  background: color-mix(in srgb, var(--setup-accent) 10%, var(--setup-surface-card));
  color: var(--setup-accent);
  font-weight: 600;
}

.setup-scenario-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 12px 14px 14px;
}

.setup-catalog-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 36px 16px;
  text-align: center;
}

.setup-scenario-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-width: 0;
  min-height: 0;
  padding: 10px 11px;
  border: 1px solid var(--setup-border-soft);
  border-radius: 10px;
  background:
    radial-gradient(
      circle at 0 0,
      color-mix(in srgb, var(--template-tint, var(--setup-accent)) 14%, transparent),
      transparent 56%
    ),
    var(--setup-surface-card);
  box-shadow: 0 1px 2px rgb(15 23 42 / 3%);
  text-align: left;
  cursor: pointer;
  transition: border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease, background-color 150ms ease;
}

.setup-scenario-card:hover {
  border-color: var(--setup-border-strong);
  box-shadow: 0 4px 12px -6px rgb(15 23 42 / 14%);
  transform: translateY(-1px);
}

@media not (forced-colors: active) {
  .setup-card-title:focus-visible { outline: none; }
}
.setup-scenario-card:has(.setup-card-title:focus-visible) {
  border-color: var(--setup-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--setup-accent) 26%, transparent);
}

.setup-scenario-card--selected {
  border-color: var(--setup-accent);
  background:
    radial-gradient(
      circle at 0 0,
      color-mix(in srgb, var(--template-tint, var(--setup-accent)) 20%, transparent),
      transparent 58%
    ),
    color-mix(in srgb, var(--setup-accent) 4%, var(--setup-surface-card));
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--setup-accent) 30%, transparent),
    0 4px 12px -6px color-mix(in srgb, var(--setup-accent) 26%, transparent);
}

.setup-scenario-card--selected:hover {
  border-color: var(--setup-accent);
}

.setup-scenario-card-foot {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.setup-faces { display: inline-flex; }
.setup-faces > * + * {
  margin-inline-start: -4px;
  outline: 1px solid var(--setup-surface-card);
}

@container (780px <= width < 990px) {
  .setup-catalog-toolbar .category-count, .setup-catalog-toolbar .filter-label { display: none; }
}

@container (780px <= width < 1120px) {
  .setup-faces > * + * { margin-inline-start: -7px; }
  .setup-scenario-card-foot { gap: 4px; }
}

@media (hover: hover) and (pointer: fine) and (not (any-pointer: coarse)) {
  .setup-scenario-card:not(:hover):not(:focus-within) .setup-card-action {
    opacity: 0;
    pointer-events: none;
  }
}

@container (min-width: 1260px) {
  .setup-scenario-card-foot { padding-inline-start: 36px; }
}

@container (min-width: 1020px) {
  .setup-scenario-card[data-template="channel-coordinator"] {
    grid-column: 1 / -1;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .setup-scenario-card[data-template="channel-coordinator"] .setup-scenario-card-foot {
    border: 0;
    padding: 0;
    margin: 0;
    gap: 14px;
  }
}

.setup-scenario-icon {
  flex: none;
  --workbench-rail-icon-size: 28px;
}

.setup-scenario-icon--lg {
  --workbench-rail-icon-size: 32px;
}

.setup-scenario-detail {
  min-width: 0;
  border-top: 1px solid var(--setup-border);
  background: var(--setup-surface-detail);
}

.setup-detail-back {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 10px;
  color: var(--setup-ink-muted);
  font-size: 12px;
}

.setup-scenario-detail-inner {
  display: flex;
  flex-direction: column;
}

.setup-scenario-detail-header {
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--setup-border-soft);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--template-tint, var(--setup-accent)) 10%, var(--setup-surface-detail)) 0%,
    var(--setup-surface-detail) 100%
  );
}

.setup-scenario-detail-body {
  flex: 1 1 auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.setup-detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.setup-detail-section + .setup-detail-section {
  padding-top: 12px;
  border-top: 1px solid color-mix(in srgb, var(--setup-border-soft) 80%, transparent);
}

.setup-skills summary, .setup-skill-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding-block: 5px;
  font-size: 12px;
}
.setup-skills summary { cursor: pointer; list-style: none; }
.setup-skills summary::-webkit-details-marker { display: none; }
.setup-skills[open] summary svg { transform: rotate(180deg); }
.setup-skill-row { border-top: 1px solid var(--setup-border-soft); }
.skill-meter { display: flex; gap: 3px; flex: 1; }
.skill-meter span { height: 6px; flex: 1; border-radius: 3px; background: #33947c; }
.skill-meter .manual { background: #7894df; }
.skill-meter .missing { background: #d98931; }

.setup-example-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--setup-border-soft);
  background: var(--setup-surface-canvas);
  font-size: 12px;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.setup-example-row:hover {
  border-color: var(--setup-border-strong);
  background: color-mix(in srgb, var(--setup-surface-card) 55%, var(--setup-surface-canvas));
}

.setup-scenario-detail-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 10px 16px;
  border-top: 1px solid var(--setup-border-soft);
  background: color-mix(in srgb, var(--setup-surface-canvas) 65%, var(--setup-surface-detail));
}

@container (min-width: 560px) {
  .setup-scenario-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (min-width: 780px) {
  .setup-detail-back { display: none; }

  .setup-scenario-split {
    grid-template-columns: minmax(0, 1fr) clamp(312px, 33cqi, 420px);
  }

  .setup-scenario-detail {
    border-top: 0;
    border-inline-start: 1px solid var(--setup-border);
    box-shadow: -4px 0 16px -14px rgb(15 23 42 / 18%);
  }

  .setup-scenario-detail-inner {
    position: sticky;
    top: 0;
    height: 100%;
    /* Keep actions visible as the composer or the toolbar grows. */
    max-height: max(280px, calc(100cqh - 6rem));
  }

  .assistant-project-status + .setup-scenario-split .setup-scenario-detail-inner {
    max-height: max(280px, calc(100cqh - 13rem));
  }

  .setup-scenario-detail-body {
    overflow-y: auto;
  }
}

@container (min-width: 1020px) {
  .setup-scenario-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

:global(.dark) .setup-scenario-card {
  background:
    radial-gradient(
      circle at 0 0,
      color-mix(in srgb, var(--template-tint, var(--setup-accent)) 12%, transparent),
      transparent 56%
    ),
    var(--setup-surface-card);
}

:global(.dark) .setup-scenario-card--selected {
  background:
    radial-gradient(
      circle at 0 0,
      color-mix(in srgb, var(--template-tint, var(--setup-accent)) 18%, transparent),
      transparent 58%
    ),
    color-mix(in srgb, var(--setup-accent) 10%, var(--setup-surface-card));
}
</style>
