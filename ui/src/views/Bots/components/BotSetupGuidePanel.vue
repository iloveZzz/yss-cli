<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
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
  FolderPlus,
  Globe,
  Layers,
  Package,
  PlusCircle,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Trash2,
  Users,
  Wand2,
  Wrench,
} from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { classifyPiNotReady } from '@/services/workbench-pi'
import { agentHostLabels, isExecutableAgentHost, isWorkspaceAgent } from '@/services/workbench-platform'
import { PiInstallWizardDialog } from '@/features/pi-runtime'
import {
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
  type PlannedChannelMemberReuse,
  type SetupScenarioCatalogItem,
  type SetupScenarioCatalogView,
  type SetupScenarioCategory,
} from '@/services/workbench-bots'
import { botRuntimeLabel } from './bot-runtime-label'
import BotRuntimeFields from './BotRuntimeFields.vue'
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
const loading = ref(false)
const busy = ref(false)
const instantiatingId = ref<string | null>(null)
const error = ref('')
const notice = ref('')
const lastCreatedEntity = ref<AppliedSetupEntity | null>(null)
const composer = useTemplateRef('composer')
const panelId = useId()

const manualCatalogOpen = ref<boolean | null>(null)
const activeCategory = ref<SetupScenarioCategory | 'all'>('all')
const activeProfileFilter = ref<BotProfile | 'all'>('all')
const selectedScenarioId = ref<string>('spec-analyst')
const selectedProjectId = ref<string>('')
const customNameInput = ref('')
const reuseExistingMembers = ref(true)
const memberOverrides = ref<Record<string, string>>({})
const hostRole = ref<string>(coordinatorScenarioId)
const answerRole = ref('')
const projectRoles = ref<Record<string,string>>({})
const activeMembers = computed(() => (selectedScenario.value?.reusePlan?.members ?? [])
  .filter(m => hostRole.value === coordinatorScenarioId || m.roleScenarioId !== coordinatorScenarioId))
const memberRoles = computed(() => (selectedScenario.value?.reusePlan?.members ?? [])
  .map(m => ({label: m.roleName, value: m.roleScenarioId})))
const answerRoles = computed(() => memberRoles.value.filter(r => r.value !== coordinatorScenarioId))
const effectiveAnswer = computed(() => answerRole.value || activeMembers.value.find(m => m.defaultMember)?.roleScenarioId)
let attempt: { payload: string; id: string } | undefined

const isRunning = computed(() =>
  view.value?.session.status === 'running' || view.value?.session.status === 'waitingInput',
)
const guideRuntime = computed(() => view.value?.session.runtime)
const guideStatus = computed(() => view.value && view.value.session.runtime.host !== 'opencode'
  ? view.value.hostAvailability[view.value.session.runtime.host] : undefined)
const newAssistantRuntime = computed(() => {
  const runtime = guideRuntime.value
  if (!runtime || runtime.host !== 'pi' || runtime.model) return runtime
  const model = guideStatus.value?.model
  return model ? { ...runtime, model: { provider: model.provider, id: model.id } } : runtime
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
      suggestedName: preset.name,
      nameConflict: false,
      skills: preset.recommendedSkills.map(name => ({
        name,
        resolvedId: null,
        source: null,
        available: false,
        description: '',
        manualOnly: false,
        hasExample: false,
      })),
      profileTotalSkills: 0,
      reusePlan: preset.kind === 'channel'
        ? {
            folderAction: preset.folderName ? 'create_new' : 'none',
            folderId: null,
            folderName: preset.folderName ?? null,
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
  const visible = filteredScenarios.value
  const current = all.find(s => s.id === selectedScenarioId.value)
  if (current && visible.some(v => v.id === current.id)) return current
  return visible[0] ?? current ?? all[0] ?? null
})

watch(
  () => selectedScenario.value?.id,
  (nextId, prevId) => {
    if (nextId && nextId !== prevId) {
      customNameInput.value = ''
      memberOverrides.value = {}
      hostRole.value = coordinatorScenarioId
      answerRole.value = ''
      projectRoles.value = {}
    }
  },
)

const totalBundleSkillsCount = computed(() =>
  (activeCatalog.value?.cliProfiles ?? []).reduce((sum, p) => sum + p.totalSkills, 0),
)

const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '暂不绑定工程（CLI 随包）' },
  ...(activeCatalog.value?.projects ?? []).map(p => ({
    value: p.id,
    label: `工程：${p.name}`,
  })),
])

function memberReuseOptions(member: PlannedChannelMemberReuse): SingleSelectOption[] {
  const occupied = new Set(activeMembers.value.filter(m => m.roleScenarioId !== member.roleScenarioId)
    .map(m => effectiveMemberSelection(m.roleScenarioId, m.selectedAssistantId)))
  return [
    ...member.matchedAssistants.map(cand => ({
      value: cand.id,
      label: `复用：${cand.name} · ${cand.title || cand.profile} · ${cand.id.slice(0, 8)}`,
      disabled: occupied.has(cand.id),
    })),
    {
      value: '__create__',
      label: `新建：${member.createName || member.roleName}`,
    },
  ]
}

function effectiveMemberSelection(roleScenarioId: string, defaultAssistantId: string | null): string {
  if (!reuseExistingMembers.value) return '__create__'
  const override = memberOverrides.value[roleScenarioId]
  if (override) return override
  if (activeMembers.value.some(m => m.roleScenarioId === roleScenarioId && m.status === 'reuse_ambiguous')) return ''
  return defaultAssistantId ?? '__create__'
}

function setMemberOverride(roleScenarioId: string, value: string) {
  memberOverrides.value = {
    ...memberOverrides.value,
    [roleScenarioId]: value,
  }
}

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
  selectedProjectId.value = value
  void loadScenarios(selectedProjectId.value)
}

async function handleDraftBlur() {
  if (!view.value || draft.value === view.value.session.draft) return
  try {
    await saveSetupGuideDraft(draft.value)
  } catch {
    // Non-blocking draft autosave
  }
}

async function handleGuideRuntimeChange(runtime: BotRuntime) {
  const { host, model, thinkingLevel } = runtime
  if (!isExecutableAgentHost(host) || !view.value || busy.value || isRunning.value || isStalled.value) return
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

async function handleSend() {
  if (!draft.value.trim() || busy.value || isRunning.value || !guideReady.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    if (!newAssistantRuntime.value) return
    await sendSetupGuideMessage(draft.value.trim(), newAssistantRuntime.value)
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

async function handleReset(mode: 'clear' | 'new') {
  if (isRunning.value || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  lastCreatedEntity.value = null
  try {
    const res = await resetSetupGuide(mode)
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
  draft.value = text
  void handleDraftBlur()
  const el = composer.value?.$el as HTMLElement | undefined
  el?.focus()
}

function handleCustomizeInChat(scenario: SetupScenarioCatalogItem) {
  if (busy.value || isRunning.value) return
  const parts = [scenario.promptTemplate]
  if (customNameInput.value.trim()) {
    parts.push(`名称请设为「${customNameInput.value.trim()}」。`)
  }
  if (selectedProjectId.value) {
    const proj = scenarioCatalog.value?.projects.find(p => p.id === selectedProjectId.value)
    if (proj) parts.push(`关联工程「${proj.name}」（只读视野参考）。`)
  }
  handleFillDraft(parts.join('\n'))
}

async function handleInstantiate(scenario: SetupScenarioCatalogItem, mode: 'apply_now' | 'create_proposal') {
  const runtime = newAssistantRuntime.value
  if (cannotInstantiate.value || !runtime) return
  instantiatingId.value = scenario.id
  error.value = ''
  notice.value = ''
  lastCreatedEntity.value = null
  try {
    const selected = scenario.id === selectedScenario.value?.id
    const members = selected ? activeMembers.value : scenario.reusePlan?.members ?? []
    const ambiguous = members.find(m => m.status === 'reuse_ambiguous' && reuseExistingMembers.value &&
      (!selected || !memberOverrides.value[m.roleScenarioId]))
    if (ambiguous) throw new Error('请先为「' + ambiguous.roleName + '」明确选择成员或新建。')
    const cleanOverrides = scenario.kind === 'channel' ? Object.fromEntries(members.map(m =>
      [m.roleScenarioId, selected ? effectiveMemberSelection(m.roleScenarioId,m.selectedAssistantId) :
        reuseExistingMembers.value && m.selectedAssistantId || '__create__'])) : undefined
    const payload = {
      ...(selected && scenario.kind === 'channel' ? { coordinatorRole: hostRole.value, defaultRole: effectiveAnswer.value,
        memberProjects: Object.fromEntries(members.filter(m => projectRoles.value[m.roleScenarioId])
          .map(m => [m.roleScenarioId, projectRoles.value[m.roleScenarioId]!])) } : {}),
      mode,
      ...(scenario.id === selectedScenario.value?.id && customNameInput.value.trim()
        ? { customName: customNameInput.value.trim() }
        : {}),
      ...(selectedProjectId.value ? { projectId: selectedProjectId.value } : {}),
      runtime,
      reuseExistingMembers: scenario.kind === 'channel' ? reuseExistingMembers.value : true,
      ...(cleanOverrides && Object.keys(cleanOverrides).length ? { memberOverrides: cleanOverrides } : {}),
    }
    const key = JSON.stringify([scenario.id, payload])
    if (attempt?.payload !== key) attempt = { payload: key, id: 'ui_' + crypto.randomUUID() }
    const res = await instantiateSetupScenario(scenario.id, { ...payload, mode, idempotencyKey: attempt.id })
    attempt = undefined
    customNameInput.value = ''
    await Promise.all([load(false), loadScenarios()])
    emit('catalogChanged')

    if (mode === 'create_proposal') {
      manualCatalogOpen.value = false
      notice.value = `已生成「${scenario.name}」提案卡，可在下方微调并应用。`
      return
    }

    lastCreatedEntity.value = res.primaryEntity
    const targetName = res.primaryEntity?.name || scenario.name
    notice.value = `已创建「${targetName}」（只读 · 含起步案例）。`
    if (res.primaryEntity?.conversationId) {
      emit('openEntity', res.primaryEntity)
    }
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    instantiatingId.value = null
  }
}

function sourceLabel(source: string | null): string {
  if (!source) return '暂缺'
  if (source === 'CLI Bundle' || source.startsWith('CLI Bundle')) return 'CLI Bundle 随包只读技能'
  if (source === 'user') return '全局 ~/.agents/skills'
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

      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          :variant="catalogExpanded ? 'secondary' : 'outline'"
          :disabled="loading"
          @click="toggleCatalog"
        >
          <Layers :size="12" aria-hidden="true" />
          <span>场景库 ({{ activeCatalog?.scenarios.length ?? 12 }})</span>
          <ChevronUp v-if="catalogExpanded" :size="12" aria-hidden="true" />
          <ChevronDown v-else :size="12" aria-hidden="true" />
        </Button>
        <BotRuntimeFields
          v-if="view"
          class="w-[22rem] max-w-full"
          inline
          allow-pi-default
          host-label="搭建对话和新助手的 Agent"
          model-label="搭建对话和新助手的模型"
          :model-value="view.session.runtime"
          :availability="view.hostAvailability"
          :disabled="isRunning || busy || !!instantiatingId || isStalled"
          @update:model-value="handleGuideRuntimeChange"
        />
        <Button type="button" size="xs" variant="outline" :disabled="loading || isRunning || busy || !!instantiatingId" @click="handleReset('new')">
          <PlusCircle :size="12" aria-hidden="true" /><span>开启新搭建</span>
        </Button>
        <Button type="button" size="xs" variant="ghost" :disabled="loading || isRunning || busy || !!instantiatingId" @click="handleReset('clear')">
          <Trash2 :size="12" aria-hidden="true" /><span>清空</span>
        </Button>
        <Button type="button" size="icon-xs" variant="ghost" aria-label="刷新引导会话" :disabled="loading" @click="load(false); loadScenarios()">
          <RotateCcw :size="12" />
        </Button>
      </div>
    </header>

    <div class="flex-1 overflow-y-auto px-4 py-3">
      <div class="w-full space-y-3">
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
              @click="load(false)"
            >
              重检
            </Button>
          </div>
        </div>
        <PiInstallWizardDialog v-model:open="wizardOpen" @completed="load(false)" />

        <div v-if="newAssistantRuntime && guideReady" class="flex flex-wrap items-center gap-x-2 pb-2 text-[12px] text-muted-foreground" role="status">
          <span>{{ catalogExpanded ? '新助手将使用' : '下次搭建将使用' }}</span>
          <strong class="font-medium text-foreground [overflow-wrap:anywhere]">
            {{ botRuntimeLabel(newAssistantRuntime) }}
          </strong>
          <span v-if="selectedScenario?.kind === 'channel' && catalogExpanded">复用的成员保留各自设置。</span>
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
                text="内置覆盖 yss-cli 全 7 类工程 Profile（含 maintain 运维及多角色协作频道）。未绑定工程时自动提供 CLI Bundle 只读技能与典型案例。"
                label="查看场景模板库说明"
              />
              <Badge
                v-if="activeCatalog?.cliBundleReady"
                variant="secondary"
                class="h-5 gap-1 px-1.5 text-[11px] font-normal"
              >
                <ShieldCheck :size="11" class="text-primary" aria-hidden="true" />
                <span>7 Profile · {{ totalBundleSkillsCount }} 随包技能</span>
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
                CLI 离线回退
              </Badge>
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
              <div v-if="activeCatalog?.projects.length" class="flex items-center gap-1">
                <SingleSelect
                  :model-value="selectedProjectId"
                  :options="projectSelectOptions"
                  size="mini"
                  aria-label="可选关联工程"
                  class="min-w-[168px] max-w-[240px]"
                  @update:model-value="handleProjectFilterChange"
                />
                <HelpTip
                  text="可选仅作只读技能对照与默认绑定工程；同名本地工程技能自动优先于随包版本。"
                  label="查看关联工程说明"
                />
              </div>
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
              <span>当前连接的工作台服务暂未提供场景库接口，已进入只读预览模式</span>
              <HelpTip
                :text="`${scenariosError}。请重启工作台服务后再试；当前仍可浏览全部 12 套预设与起步案例，并点击「填入定制」通过对话搭建。`"
                label="查看接口说明"
              />
            </span>
            <Button type="button" size="xs" variant="outline" @click="loadScenarios()">重试</Button>
          </div>

          <!-- Split Master-Detail Body: Left = Template Catalog, Right = Selected Template Info -->
          <div v-if="activeCatalog" class="setup-scenario-split">
            <!-- Left Pane: Filters + Template Card Catalog -->
            <div class="setup-catalog-pane">
              <div class="setup-catalog-toolbar">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-1" role="tablist" aria-label="场景分类">
                    <Button
                      v-for="tab in categoryTabs"
                      :key="tab.id"
                      type="button"
                      role="tab"
                      :aria-selected="activeCategory === tab.id"
                      size="xs"
                      :variant="activeCategory === tab.id ? 'default' : 'ghost'"
                      @click="activeCategory = tab.id"
                    >
                      <span>{{ tab.label }}</span>
                      <span class="ms-0.5 text-[10px] opacity-75 tabular-nums">{{ tab.count }}</span>
                    </Button>
                  </div>

                  <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                    <span>模板 {{ filteredScenarios.length }}/{{ activeCatalog.scenarios.length }}</span>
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

                <div v-if="activeCatalog.cliProfiles.length" class="mt-2 flex flex-wrap items-center gap-1">
                  <span class="inline-flex items-center gap-1 text-[11px] text-muted-foreground me-0.5">
                    <SlidersHorizontal :size="11" aria-hidden="true" />
                    <HelpTip text="按 CLI Profile 能力筛选单助手或相关协作频道" label="Profile 筛选说明" />
                  </span>
                  <button
                    type="button"
                    class="setup-profile-pill"
                    :class="activeProfileFilter === 'all' ? 'setup-profile-pill--active' : ''"
                    @click="activeProfileFilter = 'all'"
                  >
                    all
                  </button>
                  <button
                    v-for="prof in activeCatalog.cliProfiles"
                    :key="prof.id"
                    type="button"
                    class="setup-profile-pill"
                    :class="activeProfileFilter === prof.id ? 'setup-profile-pill--active' : ''"
                    :title="`${prof.label}：${prof.description}${prof.bundleAvailable ? `（默认 ${prof.defaultSkillsCount} / 可选 ${prof.optionalSkillsCount}）` : ''}`"
                    @click="handleProfilePillClick(prof.id)"
                  >
                    <span>{{ prof.id }}</span>
                    <span v-if="prof.bundleAvailable" class="opacity-65 tabular-nums">{{ prof.totalSkills }}</span>
                  </button>
                </div>
              </div>

              <div v-if="filteredScenarios.length" class="setup-scenario-grid" role="listbox" aria-label="预设场景列表">
                <div
                  v-for="item in filteredScenarios"
                  :key="item.id"
                  role="option"
                  tabindex="0"
                  :aria-selected="selectedScenario?.id === item.id"
                  class="setup-scenario-card"
                  :class="{ 'setup-scenario-card--selected': selectedScenario?.id === item.id }"
                  :style="{ '--template-tint': item.tint }"
                  @click="selectedScenarioId = item.id"
                  @keydown.enter.self.prevent="selectedScenarioId = item.id"
                  @keydown.space.self.prevent="selectedScenarioId = item.id"
                >
                  <div class="flex items-start gap-2.5 min-w-0">
                    <WorkbenchRailIcon :name="item.icon" class="setup-scenario-icon" />
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex items-center gap-1 min-w-0">
                        <span class="truncate text-xs font-semibold text-foreground">{{ item.name }}</span>
                        <Badge variant="outline" class="h-4 shrink-0 px-1 text-[10px] font-normal">
                          {{ item.kind === 'channel' ? '频道' : item.cliProfile }}
                        </Badge>
                        <Badge v-if="item.nameConflict" variant="secondary" class="h-4 shrink-0 px-1 text-[10px] font-normal">
                          重名
                        </Badge>
                        <span class="shrink-0" @click.stop>
                          <HelpTip
                            mode="popover"
                            :title="item.name"
                            :text="item.description"
                            :meta="item.kind === 'channel' ? `归入目录「${item.folderName || '默认'}」` : `CLI Profile：${item.cliProfile} · 默认只读`"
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
                      <span
                        v-if="item.kind === 'assistant'"
                        class="inline-flex items-center gap-1"
                        :title="`推荐技能 ${item.skills.filter(s => s.available).length}/${item.skills.length}`"
                      >
                        <Wrench :size="11" aria-hidden="true" />
                        <span>{{ item.skills.filter(s => s.available).length }}/{{ item.skills.length }}</span>
                      </span>
                      <span
                        v-else-if="item.reusePlan"
                        class="inline-flex items-center gap-1"
                        :title="`复用 ${item.reusePlan.reuseCount} · 新建 ${item.reusePlan.createCount}`"
                      >
                        <Users :size="11" aria-hidden="true" />
                        <span>{{ item.reusePlan.reuseCount }}/{{ item.reusePlan.members.length }}</span>
                      </span>
                      <span class="inline-flex items-center gap-1" :title="`${item.examples.length} 个起步案例`">
                        <BookOpen :size="11" aria-hidden="true" />
                        <span>{{ item.examples.length }}</span>
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      :variant="selectedScenario?.id === item.id ? 'outline' : 'secondary'"
                      :disabled="cannotInstantiate"
                      :title="isFallbackCatalog ? '请先重启工作台服务以启用一键创建' : undefined"
                      @click.stop="selectedScenarioId = item.id; handleInstantiate(item, 'apply_now')"
                    >
                      {{ instantiatingId === item.id ? '创建中…' : '一键创建' }}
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
              <div class="setup-scenario-detail-inner">
                <div class="setup-scenario-detail-header">
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-start gap-2.5 min-w-0">
                      <WorkbenchRailIcon :name="selectedScenario.icon" class="setup-scenario-icon setup-scenario-icon--lg" />
                      <div class="min-w-0 space-y-0.5">
                        <div class="flex flex-wrap items-center gap-1">
                          <h4 class="m-0 text-[13px] font-semibold leading-snug text-foreground">
                            {{ selectedScenario.name }}
                          </h4>
                          <Badge variant="outline" class="h-4 px-1.5 text-[10px] font-normal">
                            {{ selectedScenario.kind === 'channel' ? (selectedScenario.cliProfiles?.join(' + ') || '协作') : selectedScenario.cliProfile }}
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
                    <Badge variant="secondary" class="shrink-0 h-5 gap-1 px-1.5 text-[10px] font-normal" title="创建后默认仅只读，绝不自动运行模型">
                      <ShieldCheck :size="10" aria-hidden="true" />
                      <span>仅只读</span>
                    </Badge>
                  </div>
                </div>

                <div class="setup-scenario-detail-body">
                  <!-- Skills Breakdown with source icons -->
                  <div v-if="selectedScenario.kind === 'assistant'" class="setup-detail-section">
                    <div class="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                      <Wrench :size="11" aria-hidden="true" />
                      <span>启用技能 ({{ selectedScenario.skills.length }})</span>
                      <HelpTip
                        :text="`${selectedScenario.cliProfile} Profile 随包共 ${selectedScenario.profileTotalSkills} 项技能；蓝色图标=CLI Bundle 随包只读，绿色=绑定工程本地覆盖，灰色=全局。`"
                        label="查看技能来源与预算说明"
                      />
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      <div
                        v-for="sk in selectedScenario.skills"
                        :key="sk.name"
                        class="setup-skill-chip"
                        :class="sk.available ? '' : 'opacity-55'"
                        :title="sourceLabel(sk.source)"
                      >
                        <FolderCheck v-if="sk.source && !sk.source.startsWith('CLI Bundle') && sk.source !== 'user'" :size="11" class="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <Globe v-else-if="sk.source === 'user'" :size="11" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <Package v-else :size="11" class="shrink-0 text-primary" aria-hidden="true" />
                        <span class="font-medium text-foreground">{{ sk.name }}</span>
                        <HelpTip
                          v-if="sk.description"
                          :text="`${sk.description}${sk.hasExample ? '（含官方 example）' : ''} — ${sourceLabel(sk.source)}`"
                          :label="`查看 ${sk.name} 说明`"
                        />
                      </div>
                    </div>
                  </div>

                  <!-- Compact Channel Reuse Preview -->
                  <div v-else-if="selectedScenario.reusePlan" class="setup-detail-section">
                    <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span class="inline-flex items-center gap-1 font-medium text-muted-foreground">
                        <Users :size="11" aria-hidden="true" />
                        <span>成员编排 ({{ activeMembers.length }})</span>
                        <template v-if="selectedScenario.reusePlan.folderName">
                          <span class="mx-0.5 opacity-50">·</span>
                          <FolderPlus :size="11" aria-hidden="true" />
                          <span>{{ selectedScenario.reusePlan.folderName }}</span>
                          <HelpTip
                            :text="selectedScenario.reusePlan.folderAction === 'reuse_existing' ? '目标文件夹已存在，将直接归入复用。' : '将自动新建该文件夹归类成员与频道。'"
                            label="查看目录说明"
                          />
                        </template>
                      </span>
                      <div class="flex items-center gap-1">
                        <Checkbox
                          :id="`${panelId}-reuse`"
                          :model-value="reuseExistingMembers"
                          @update:model-value="reuseExistingMembers = $event === true"
                        />
                        <Label :for="`${panelId}-reuse`" class="text-[11px] font-normal cursor-pointer">复用已有助手</Label>
                      </div>
                    </div>

                    <div class="grid grid-cols-2 gap-2 my-2 text-xs">
                      <div class="min-w-0 space-y-1">
                        <Label>默认答复</Label>
                        <SingleSelect :model-value="effectiveAnswer || ''" :options="answerRoles" size="mini" aria-label="默认答复" @update:model-value="answerRole = $event" />
                      </div>
                      <div class="min-w-0 space-y-1">
                        <Label>新事项协调员</Label>
                        <SingleSelect v-model="hostRole" :options="memberRoles" size="mini" aria-label="新事项协调员" />
                      </div>
                    </div>
                    <p class="mb-2 text-xs text-muted-foreground">{{ hostRole === coordinatorScenarioId ? '专职协调员只读，负责分工和汇报。' : '成员兼任协调员，专业工作单独核对授权。' }}</p>
                    <ul class="m-0 space-y-1.5 p-0 list-none">
                      <li
                        v-for="m in activeMembers"
                        :key="m.roleScenarioId"
                        class="setup-member-row"
                      >
                        <div class="flex min-w-0 items-center gap-1">
                          <Badge v-if="m.roleScenarioId === hostRole" variant="secondary">协调</Badge>
                          <Star v-if="m.roleScenarioId === effectiveAnswer" :size="10" class="shrink-0 text-amber-500" title="默认接手助手" />
                          <span class="truncate font-medium text-foreground">{{ m.roleName }}</span>
                          <Badge variant="outline" class="h-4 px-1 text-[10px]">{{ m.cliProfile }}</Badge>
                          <HelpTip mode="popover" :title="m.roleName" :text="m.duty" label="查看职责详情" />
                        </div>

                        <div class="flex items-center gap-1">
                          <SingleSelect v-if="activeCatalog?.projects.length && m.roleScenarioId !== coordinatorScenarioId"
                            :model-value="projectRoles[m.roleScenarioId] || ''" :aria-label="m.roleName + ' 的频道工程'"
                            :options="[{value:'',label:'沿用工程'}, ...projectSelectOptions.slice(1)]"
                            size="mini" class="max-w-32" @update:model-value="projectRoles[m.roleScenarioId] = $event" />
                          <template v-if="m.matchedAssistants.length > 0 && reuseExistingMembers">
                            <Badge
                              v-if="m.status === 'reuse_ambiguous' && !memberOverrides[m.roleScenarioId]"
                              variant="outline"
                              class="h-4 px-1 text-[10px] text-amber-700 border-amber-500/40 dark:text-amber-300"
                              title="有多位候选，请明确选择或新建"
                            >
                              多匹配
                            </Badge>
                            <SingleSelect
                              :model-value="effectiveMemberSelection(m.roleScenarioId, m.selectedAssistantId)"
                              :options="memberReuseOptions(m)" placeholder="选成员或新建"
                              size="mini"
                              :aria-label="`${m.roleName} 成员选择`"
                              class="w-36 max-w-full"
                              @update:model-value="setMemberOverride(m.roleScenarioId, $event)"
                            />
                          </template>
                          <span v-else class="text-[11px] text-primary">
                            + {{ m.createName || m.roleName }}
                          </span>
                        </div>
                      </li>
                    </ul>
                  </div>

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
                  <div class="setup-detail-section">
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
                          <div class="line-clamp-2 text-[11px] leading-snug text-muted-foreground">{{ ex.prompt }}</div>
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
                    :disabled="cannotInstantiate"
                    :title="isFallbackCatalog ? '请先重启工作台服务以启用一键创建' : undefined"
                    @click="handleInstantiate(selectedScenario, 'apply_now')"
                  >
                    <Wand2 :size="12" aria-hidden="true" />
                    <span>{{ instantiatingId === selectedScenario.id ? '创建中…' : '一键创建并打开' }}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    :disabled="cannotInstantiate"
                    :title="isFallbackCatalog ? '请先重启工作台服务以启用提案卡生成' : undefined"
                    @click="handleInstantiate(selectedScenario, 'create_proposal')"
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
              :proposal="prop"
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
            :proposal="prop"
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
      <div class="w-full">
        <InputGroup class="bot-input">
          <InputGroupTextarea
            ref="composer"
            v-model="draft"
            rows="2"
            maxlength="16000"
            :disabled="!view || isRunning || busy"
            aria-label="搭建需求"
            placeholder="描述想搭建或调整的助手、频道、分工，或从上方场景库填入案例定制…"
            @blur="handleDraftBlur"
            @keydown.meta.enter.prevent="handleSend"
            @keydown.ctrl.enter.prevent="handleSend"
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
  </section>
</template>

<style scoped>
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

.setup-scenario-card:focus-visible {
  outline: none;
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
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--setup-border-soft) 75%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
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

.setup-skill-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid var(--setup-border-soft);
  background: var(--setup-surface-canvas);
  font-size: 11px;
  line-height: 1.3;
}

.setup-member-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid var(--setup-border-soft);
  background: var(--setup-surface-canvas);
  font-size: 11px;
}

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

@container (min-width: 860px) {
  .setup-scenario-split {
    grid-template-columns: minmax(0, 1fr) 368px;
  }

  .setup-scenario-detail {
    border-top: 0;
    border-inline-start: 1px solid var(--setup-border);
    box-shadow: -4px 0 16px -14px rgb(15 23 42 / 18%);
  }

  .setup-scenario-detail-inner {
    position: sticky;
    top: 0;
    max-height: calc(100vh - 12rem);
  }

  .setup-scenario-detail-body {
    overflow-y: auto;
  }
}

@container (min-width: 1160px) {
  .setup-scenario-split {
    grid-template-columns: minmax(0, 1fr) 420px;
  }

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
