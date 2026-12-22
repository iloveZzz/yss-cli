<script setup lang="ts">
import { useCreationProjects, type CreationProjects } from '../hooks/useCreationProjects'
import CreationProjectStatus from './CreationProjectStatus.vue'
import ProjectPreparationDialog from './ProjectPreparationDialog.vue'
import { recommendation, rndScenario, roleLabel } from './preparation-project'
import type { ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import { computed, nextTick, onMounted, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { rowAction } from '@/lib/press'
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  FolderCheck,
  Layers,
  Package,
  PlusCircle,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Wand2,
  Wrench,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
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
import { agentHostLabels, isExecutableAgentHost } from '@/services/workbench-platform'
import { PiInstallWizardDialog } from '@/features/pi-runtime'
import {
  getProjectPreparation,
  getTemplateContext,
  getSetupScenarios,
  instantiateSetupScenario,
  setTemplateRuntime,
  stopSetupGuide,
  type AppliedSetupEntity,
  type TemplateContext,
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

const emit = defineEmits<{
  close: []
  catalogChanged: []
  openEntity: [entity: AppliedSetupEntity]
}>()

const view = ref<TemplateContext | null>(null)
const scenarioCatalog = ref<SetupScenarioCatalogView | null>(null)
const scenariosLoading = ref(false)
const scenariosError = ref('')
const loading = ref(false)
const busy = ref(false)
const instantiatingId = ref<string | null>(null)
const error = ref('')
const notice = ref('')
const lastCreatedEntity = ref<AppliedSetupEntity | null>(null)
const panelId = useId()
const runtimeFieldsRevision = ref(0)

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

function selectTemplate(item: SetupScenarioCatalogItem, focusAccess = false) {
  if (item.kind === 'channel') return configureChannel(item.id)
  selectedScenarioId.value = item.id
  void nextTick(() => {
    const back = scrollArea.value?.querySelector<HTMLElement>('.setup-detail-back')
    if (back?.getClientRects().length) {
      back.focus({ preventScroll: true })
      back.closest('aside')?.scrollIntoView({ block: 'start' })
    } else if (focusAccess) {
      const checkbox = scrollArea.value?.querySelector<HTMLElement>('.setup-access [role="checkbox"]')
      checkbox?.focus({ preventScroll: true })
      checkbox?.closest('.setup-scenario-detail-footer')?.scrollIntoView({ block: 'nearest' })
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
  if (loading.value || (scenariosLoading.value && !activeCatalog.value)) return '正在读取场景模板…'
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

watch([() => view.value?.session.id, () => preparationScenario.value?.id, canPrepare, proposalRefresh],
  ([setupSessionId, scenarioId, enabled], _, cleanup) => {
    savedProposal.value = undefined
    if (!setupSessionId || !scenarioId || !enabled) return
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
const assistantAccessAck = shallowRef(false)
watch([() => selectedScenario.value?.id, selectedProjectId], () => { assistantAccessAck.value = false }, { flush: 'sync' })
const confirmedAssistantId = computed(() => assistantAccessAck.value ? selectedScenario.value?.id : undefined)
const disableAssistantCreate = computed(() => !assistantAccessAck.value || cannotInstantiate.value || assistantProjects.blocked ||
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

// 切换模板时清空上一位助手的配置。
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
async function load() {
  const version = ++loadVersion
  loading.value = !view.value
  error.value = ''
  try {
    const res = await getTemplateContext()
    if (version !== loadVersion) return
    view.value = res
    restoreAttempt(res.session.id)
  } catch (err) {
    if (version === loadVersion) error.value = errorMessage(err)
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

onMounted(() => {
  void load()
  void loadScenarios()
})

useRealtimeTopic('bots:setup', () => {
  void load()
})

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

async function handleRuntimeChange(runtime: BotRuntime) {
  const { host, model, thinkingLevel } = runtime
  if (!isExecutableAgentHost(host) || !view.value || busy.value || isRunning.value || isStalled.value) return
  busy.value = true
  error.value = ''
  try {
    await setTemplateRuntime({ host, model, thinkingLevel })
    await load()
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
    await load()
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleInstantiate(config?: ChannelSetupInput, check: CreationProjects = assistantProjects) {
  const scenario = config ? channel.value : selectedScenario.value
  const runtime = newAssistantRuntime.value
  const sessionId = view.value?.session.id
  if (!scenario || cannotInstantiate.value || !runtime || !sessionId) return
  if (check.blocked || (!config && disableAssistantCreate.value)) return
  const projectConfirmations = check.confirmations
  check.start()
  let key: string | undefined
  instantiatingId.value = scenario.id
  error.value = ''
  notice.value = ''
  lastCreatedEntity.value = null
  try {
    const payload = {
      ...(config ?? (customNameInput.value.trim() ? { customName: customNameInput.value.trim() } : {})),
      mode: 'apply_now' as const,
      riskAcknowledged: config?.riskAcknowledged ?? assistantAccessAck.value,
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
      throw new Error('上次创建结果待核对，请使用相同配置重试，或选择「开始另一项创建」。')
    }
    key = pending.value?.id ?? 'ui_' + crypto.randomUUID()
    localStorage.setItem(storageKey(sessionId), JSON.stringify({ id: key, digest }))
    const res = await instantiateSetupScenario(scenario.id, { ...payload, projectConfirmations, setupSessionId: sessionId, idempotencyKey: key })
    clearAttempt(sessionId, key)
    assistantAccessAck.value = false
    if (prepared.value?.id === savedProposal.value?.id) savedProposal.value = undefined
    prepared.value = undefined
    prototypePreview.value = false
    customNameInput.value = ''
    if (res.primaryEntity?.conversationId) {
      // Opening the result refreshes the catalog. Do not wait for another template/model discovery.
      channelId.value = ''
      emit('openEntity', res.primaryEntity)
      return
    }
    await Promise.all([load(), loadScenarios()])
    emit('catalogChanged')

    lastCreatedEntity.value = res.primaryEntity
    const targetName = res.primaryEntity?.name || scenario.name
    notice.value = `已创建「${targetName}」。`
  } catch (err) {
    check.failed(err)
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
  <section class="flex h-full flex-col overflow-hidden" aria-label="从模板创建助手与频道">
    <header class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
      <div class="flex items-center gap-1.5">
        <Button type="button" size="icon-xs" variant="ghost" class="setup-icon" data-setup-back aria-label="返回" @click="emit('close')">
          <ArrowLeft :size="14" />
        </Button>
        <Layers :size="15" class="text-primary" aria-hidden="true" />
        <h2 class="m-0 text-sm font-semibold">从模板创建助手与频道</h2>
        <HelpTip
          text="新助手默认使用顶部所选的 Agent 和模型，复用成员保留原设置。创建后不会自动发送任务。"
          label="查看模板创建说明"
        />
      </div>

      <div class="setup-actions flex min-w-0 max-w-full items-center gap-1.5">
        <BotRuntimeFields
          v-if="view"
          :key="runtimeFieldsRevision"
          class="setup-runtime w-[22rem] max-w-full"
          inline
          allow-pi-default
          host-label="新助手的 Agent"
          model-label="新助手的模型"
          :model-value="view.session.runtime"
          :availability="view.hostAvailability"
          :disabled="isRunning || busy || !!instantiatingId || isStalled"
          @update:model-value="handleRuntimeChange"
        />
        <Button type="button" size="icon-xs" variant="ghost" class="setup-icon" aria-label="刷新模板库" :disabled="loading" @click="load(); loadScenarios()">
          <RotateCcw :size="12" />
        </Button>
      </div>
    </header>

    <div ref="scrollArea" class="setup-scroll flex-1 overflow-y-auto px-4 py-3">
      <div class="w-full space-y-3" :class="{ 'channel-page': channel }">
        <div v-if="pending && !instantiatingId" role="status" class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2 text-xs">
          <span v-if="recovered">已找回上次创建的「{{ recovered.name }}」{{ recovered.lifecycleState === 'archived' ? '（已归档）' : '' }}，无需重复创建。</span>
          <span v-else-if="previousRequest">上次请求已受理，尚未创建。请使用相同配置重试，或开始另一项创建。</span>
          <span v-else>上次创建结果待核对。请刷新模板库，或用相同配置重试原请求。</span>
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
            <HelpTip text="新助手使用顶部的 Agent 和模型。复用已有助手时保留其原设置。" label="查看模型宿主说明" />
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
              @click="runtimeFieldsRevision++; load()"
            >
              重检
            </Button>
          </div>
        </div>
        <PiInstallWizardDialog v-model:open="wizardOpen" @completed="load()" />

        <div v-if="isRunning" role="status" class="flex flex-wrap items-center gap-2 text-xs">
          <span>上次搭建尚未结束，结束后即可从模板创建。</span>
          <Button type="button" size="xs" variant="outline" :disabled="busy" @click="handleStop">停止上次搭建</Button>
        </div>

        <div v-if="loadingLabel" class="setup-scenario-workspace">
          <div class="setup-scenario-split">
            <LoadingSkeleton class="setup-catalog-pane p-3.5" variant="cards" :rows="6" :label="loadingLabel" show-status />
            <LoadingSkeleton class="setup-scenario-detail p-4" variant="detail" :rows="6" />
          </div>
        </div>

        <section v-else data-workbench-reveal :aria-labelledby="`${panelId}-catalog-title`" class="setup-scenario-workspace">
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
                title="新助手默认使用此模型，复用成员保留各自设置">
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
                :text="`${scenariosError}。请重启工作台服务后再试。当前仍可浏览全部 ${fallbackScenarioCatalog.scenarios.length} 套预设与起步案例。`"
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
              <span v-if="prepared.error" class="pending-files">{{ prepared.error }}</span>
              <span>{{ scenariosLoading ? '正在刷新工程与技能…' : '请核对工程、技能和权限后再创建。' }}</span>
              <span v-if="prepared.proposal?.runtime && botRuntimeLabel(prepared.proposal.runtime) !== guideRuntimeLabel">
                提案运行工具为 {{ botRuntimeLabel(prepared.proposal.runtime) }}，当前使用顶部设置。
              </span>
              <template v-for="entry in prepared.entries" :key="entry.role">
                <span v-if="entry.validation">{{ roleLabel[entry.role] }} · {{entry.validation.message}}</span>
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
            @project="handleProjectFilterChange" @instantiate="handleInstantiate"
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
                  v-bind="rowAction(() => selectTemplate(item))"
                  :class="{ 'setup-scenario-card--selected': selectedScenario?.id === item.id }"
                  :style="{ '--template-tint': item.tint }"
                >
                  <div class="flex items-start gap-2.5 min-w-0">
                    <WorkbenchRailIcon :name="item.icon" class="setup-scenario-icon" />
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex items-center gap-1 min-w-0">
                        <button type="button" class="setup-card-title truncate text-xs font-semibold text-foreground"
                          @click.stop="selectTemplate(item)"
                          :aria-pressed="item.kind === 'assistant' ? selectedScenario?.id === item.id : undefined">
                          {{ item.name }}
                        </button>
                        <Badge v-if="item.nameConflict" variant="secondary" class="h-4 shrink-0 px-1 text-[10px] font-normal">
                          重名
                        </Badge>
                        <span class="setup-card-action shrink-0" data-row-control @click.stop>
                          <HelpTip
                            mode="popover"
                            :title="item.name"
                            :text="item.description"
                            :meta="item.id === coordinatorScenarioId ? '频道协调 · 可单独创建后加入频道' : item.kind === 'channel' ? `归入目录「${item.folderName || '默认'}」` : `CLI Profile：${item.cliProfile} · 默认完全访问`"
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
                        <ShieldCheck :size="12" /> 频道协调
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
                        <span class="setup-faces" :title="item.id === 'channel-rnd-delivery' ? '成员兼任协调' : '含频道协调员'">
                          <BotAvatar
                            v-for="member in item.reusePlan.members.filter(m => item.id !== 'channel-rnd-delivery' || m.roleScenarioId !== coordinatorScenarioId)"
                            :key="member.roleScenarioId"
                            :avatar="member.matchedAssistants.find(a => a.id === member.selectedAssistantId)?.avatar"
                            :identity="member.selectedAssistantId ?? member.roleScenarioId"
                            :size="18"
                          />
                        </span>
                        <span>{{ item.reusePlan.members.filter(m => item.id !== 'channel-rnd-delivery' || m.roleScenarioId !== coordinatorScenarioId).length }} 人</span>
                      </span>
                      <span v-if="item.examples.length" class="inline-flex items-center gap-1" :title="`${item.examples.length} 个起步案例`">
                        <BookOpen :size="11" aria-hidden="true" />
                        <span>{{ item.examples.length }}</span>
                      </span>
                    </div>
                    <Button
                      v-if="item.id === confirmedAssistantId"
                      type="button"
                      size="xs"
                      variant="outline"
                      :class="{ 'setup-card-action': instantiatingId !== item.id }"
                      :aria-label="assistantProjects.label('一键创建') + ' ' + item.name"
                      :disabled="disableAssistantCreate || !item.skillPreviewDigest"
                      @click.stop="handleInstantiate()"
                    >
                      {{ instantiatingId === item.id ? assistantProjects.label('创建中…') : assistantProjects.count ? '初始化并创建' : '一键创建' }}
                    </Button>
                    <Button
                      v-else
                      type="button"
                      size="xs"
                      :variant="selectedScenario?.id === item.id ? 'outline' : 'secondary'"
                      :class="{ 'setup-card-action': item.kind === 'assistant' }"
                      :aria-label="(item.kind === 'channel' ? '配置频道 ' : '配置助手 ') + item.name"
                      :disabled="!!instantiatingId"
                      @click.stop="selectTemplate(item, true)"
                    >
                      {{ item.kind === 'channel' ? '配置频道' : '配置助手' }}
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
                    <Badge variant="secondary" class="shrink-0 h-5 gap-1 px-1.5 text-[10px] font-normal" title="创建后默认完全访问，不自动运行模型">
                      <ShieldCheck :size="10" aria-hidden="true" />
                      <span>完全访问</span>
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
                        text="点击问号可查看完整案例与预期交付。创建后可在新话题首页使用这些案例。"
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
                        <HelpTip
                          mode="popover"
                          :title="ex.title"
                          :text="ex.prompt"
                          :meta="`预期交付：${ex.expectedOutcome}`"
                          :label="`查看 ${ex.title} 完整案例`"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div class="setup-scenario-detail-footer">
                  <label v-if="!isFallbackCatalog" class="setup-access">
                    <Checkbox
                      v-model="assistantAccessAck"
                      :disabled="!!instantiatingId"
                      :aria-labelledby="`${panelId}-access-label`"
                      :aria-describedby="`${panelId}-access-description`"
                    />
                    <span>
                      <span :id="`${panelId}-access-label`" class="block font-medium">确认新助手默认拥有完全访问权限</span>
                      <span :id="`${panelId}-access-description`" class="setup-access-description block text-muted-foreground">助手可直接修改有效工作区内的文件。</span>
                    </span>
                  </label>
                  <Button
                    type="button"
                    size="lg"
                    class="flex-1"
                    :disabled="disableAssistantCreate || !selectedScenario.skillPreviewDigest"
                    :title="isFallbackCatalog ? '请先重启工作台服务以启用一键创建' : undefined"
                    @click="handleInstantiate()"
                  >
                    <Wand2 :size="12" aria-hidden="true" />
                    <span>{{ assistantProjects.label(instantiatingId === selectedScenario.id ? '创建中…' : '一键创建并打开') }}</span>
                  </Button>
                  <HelpTip
                    v-if="isFallbackCatalog"
                    text="当前服务仅支持预览模板，请更新并重启工作台后再创建。"
                    label="查看创建限制说明"
                  />
                </div>
              </div>
            </aside>
          </div>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.setup-scroll { container: setup-area / size; }
.setup-icon[data-slot='button'] { min-inline-size: var(--yss-control-min-height); min-block-size: var(--yss-control-min-height); }

/* Keep the preset list and the action bar in place as channel rosters change length. */
@container (width >= 780px) and (height >= 460px) {
  .channel-page { height: 100%; display: flex; flex-direction: column; }
  .channel-page > * { flex: none; }
  .channel-page > .setup-scenario-workspace:has(> .channel-setup) {
    display: flex;
    flex-direction: column;
    flex: 1 0 420px;
    min-height: 0;
  }
  .channel-page > .setup-scenario-workspace > :not(.channel-setup) { flex: none; }
  .channel-page > .setup-scenario-workspace > .channel-setup { flex: 1; min-height: 0; }
}

@media (max-width: 640px) {
  .setup-actions { width: 100%; }
  .setup-runtime { flex: 1; }
}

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
.setup-catalog-pane:only-child { grid-column: 1 / -1; }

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
}

.setup-profile-pill:hover {
  border-color: var(--setup-border-strong);
  color: var(--setup-ink);
}

.setup-profile-pill--active {
  border-color: color-mix(in srgb, var(--setup-accent) 55%, var(--setup-border-soft));
  background: color-mix(in srgb, var(--setup-accent) 10%, var(--setup-surface-card));
  color: var(--setup-accent);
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
}

.setup-scenario-card:hover {
  border-color: var(--setup-border-strong);
  box-shadow: 0 4px 12px -6px rgb(15 23 42 / 14%);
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
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--setup-border-soft);
  background: var(--setup-surface-card);
}

.setup-access {
  display: flex;
  flex-basis: 100%;
  align-items: flex-start;
  gap: 8px;
  padding-block: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--setup-ink);
  cursor: pointer;
}
.setup-access [data-slot="checkbox"] { margin-top: 1px; }
.setup-access:has(:disabled) { cursor: not-allowed; }
.setup-access-description {
  margin-top: 2px;
  font-size: 11px;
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
}

@container setup-area (width >= 782px) and (height >= 460px) {
  .setup-scenario-detail-inner {
    position: sticky;
    top: 0;
    height: 100%;
    /* Reserve space for the catalog toolbar. */
    max-height: max(280px, calc(100cqh - 6rem));
  }

  .assistant-project-status + .setup-scenario-split .setup-scenario-detail-inner {
    max-height: max(360px, calc(100cqh - 13rem));
  }

  .setup-scenario-detail-body {
    min-height: 0;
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
