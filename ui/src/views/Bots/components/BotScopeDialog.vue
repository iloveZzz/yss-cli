<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ChevronDown, FileText, FolderOpen, GitBranch, Info, Layers, Monitor, Settings2, ShieldCheck, Terminal } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  botPermissions, botPermissionDescriptions, botPermissionLabels, botProfiles, limitBotPermission,
  type Assistant, type BotCatalog, type BotCheckout, type BotConfiguration, type BotConversation,
  type BotPermission, type BotRuntime, type BotHomeWorkspace, type Channel,
} from '@/services/workbench-bots'
import { sourceLabel, usableChoice, workspaceStatus } from '../schemas/workspace-access'
import { agentHostLabels, isControlledBotHost } from '@/services/workbench-platform'
import {
  defaultAssistantGuiControl,
  defaultConversationGuiControl,
  getGuiBrowserProfileModeLabels,
  guiControlLevelDescriptions,
  guiControlLevelLabels,
  guiControlLevelRank,
  guiControlLevels,
  guiControlLevelShortLabels,
  type BotGuiControlLevel,
  type ConversationGuiControlConfig,
} from '@/services/workbench-cua'
import { isDesktopEmbeddedBrowserAvailable } from '@/services/desktop-browser'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshWorkbenchView } from '@/services/workbench'
import {
  previewPiTurnExtensions,
  type PiExtensionPolicy,
  type PiSandboxMode,
  type TurnExtensionPlanPreview,
} from '@/services/workbench-pi'
import AssistantPreferences, { type PreferenceDraft } from './AssistantPreferences.vue'
import BotHomeVerification from './BotHomeVerification.vue'
import BotRuntimeFields from './BotRuntimeFields.vue'
import HelpTip from '@/components/HelpTip.vue'

const props = defineProps<{
  conv?: BotConversation
  hasRounds: boolean
  projects: BotCatalog['projects']
  stagedScope?: BotCheckout
  checkBusy: boolean
  scopeError: string
  conversationError: string
  canChange: boolean
  operation: boolean
  runtimeLabel: string
  runtimeModelLabel: string
  runtimeReason: string
  recipient?: Assistant
  channelOwner?: Channel
  effectiveConfiguration?: BotConfiguration
  configurationBusy: boolean
  configurationError: string
  homeWorkspace?: BotHomeWorkspace | null
  homeError?: string
  sandboxLocked?: boolean
  sandboxReady?: boolean
  sandboxMessage?: string | null
  initialDetailsOpen?: boolean
}>()

const open = defineModel<boolean>('open', { required: true })
const scopeProject = defineModel<string>('scopeProject', { required: true })
const scopeRuntime = defineModel<BotRuntime | undefined>('scopeRuntime', { required: true })
const permission = defineModel<BotPermission | null>('permission', { required: true })
const sandboxMode = defineModel<PiSandboxMode>('sandboxMode', { default: 'off' })
const guiControl = defineModel<ConversationGuiControlConfig>('guiControl', { default: () => defaultConversationGuiControl() })
type AssistantSetting = 'projectBinding' | 'permission'
const emit = defineEmits<{ saveScope: []; recheck: []; returnFocus: [event: Event]; assistantSettingChanged: [section: AssistantSetting] }>()
const fieldId = useId()
const ceiling = computed(() => props.effectiveConfiguration?.options.permission)
const defaultBinding = computed(() => props.effectiveConfiguration?.options.projectBinding)
const defaultProjectName = computed(() => {
  const id = defaultBinding.value?.projectId
  if (!id) return '未设置'
  return props.projects.find(project => project.id === id)?.name ?? id + ' · 不可用'
})
const defaultDiffers = computed(() => defaultBinding.value &&
  (defaultBinding.value.projectId !== (scopeProject.value || null) || !defaultBinding.value.enabled))
const missingProject = computed(() => scopeProject.value && !props.projects.some(project => project.id === scopeProject.value)
  ? props.conv?.unavailableProject?.name ?? props.conv?.checkout?.name ?? scopeProject.value : '')
const blockedReason = computed(() => scopeProject.value ? props.effectiveConfiguration?.scope.reason : '')
const exceedsCeiling = (mode: BotPermission) => !ceiling.value || limitBotPermission(mode, ceiling.value) !== mode
const stagedPermissionUnavailable = computed(() => Boolean(ceiling.value && permission.value &&
  (activeHost.value === 'opencode' || permission.value !== (props.conv?.permission ?? null)) && exceedsCeiling(permission.value)))
const permissionMode = computed(() => ceiling.value && !stagedPermissionUnavailable.value
  ? limitBotPermission(permission.value, ceiling.value) : undefined)
const locked = computed(() => !props.canChange || props.operation)
const checkoutReady = computed(() => Boolean(scopeProject.value && props.stagedScope?.identity &&
  props.stagedScope.projectId === scopeProject.value && !props.checkBusy))
const configurationReady = computed(() => !props.configurationBusy && !props.configurationError && Boolean(ceiling.value))
const standalone = computed(() => !props.channelOwner && !scopeProject.value)
const activeHost = computed(() =>
  stagedRuntimeChanged.value && scopeRuntime.value
    ? scopeRuntime.value.host
    : (props.conv?.runtime?.host ?? props.recipient?.settings.runtime.host ?? 'pi')
)
const isPiHost = computed(() => activeHost.value === 'pi')
const isControlledHost = computed(() => isControlledBotHost(activeHost.value))
const assistantDefaultSandbox = computed(() => Boolean(props.effectiveConfiguration?.options.defaultSandbox))
const effectiveSandboxMode = computed<PiSandboxMode>(() => {
  if (props.channelOwner) {
    return sandboxMode.value === 'required' || assistantDefaultSandbox.value ? 'required' : 'off'
  }
  return sandboxMode.value
})
const sandboxTriggeredByAssistant = computed(() =>
  Boolean(props.channelOwner && sandboxMode.value !== 'required' && assistantDefaultSandbox.value)
)
const sandboxUnavailableBlock = computed(() =>
  effectiveSandboxMode.value === 'required' && (isControlledBotHost(activeHost.value) || (isPiHost.value && props.sandboxReady === false))
)
const { sourceState } = useWorkbench()
const isStalled = computed(() =>
  (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled',
)
const isDesktopEmbedded = isDesktopEmbeddedBrowserAvailable()
const browserProfileModeLabels = getGuiBrowserProfileModeLabels(isDesktopEmbedded)
const assistantGuiCeiling = computed(() => props.effectiveConfiguration?.options.guiControl ?? defaultAssistantGuiControl())
const guiLocked = computed(() => locked.value || Boolean(props.sandboxLocked) || dshWorkbenchView.value || isStalled.value)
const guiExceedsCeiling = (lvl: BotGuiControlLevel) =>
  !props.channelOwner && guiControlLevelRank(lvl) > guiControlLevelRank(assistantGuiCeiling.value.maxLevel)
const guiEmptyIntersectionWarning = computed(() => {
  const cur = guiControl.value
  if (cur.level === 'G0') return ''
  const ceiling = assistantGuiCeiling.value
  const effLevel = guiControlLevelRank(cur.level) <= guiControlLevelRank(ceiling.maxLevel) ? cur.level : ceiling.maxLevel
  if (effLevel === 'G0') return '接手助手当前 GUI 上限为 G0（关闭），派发时将以 G0 执行。'
  const appIds = new Set(ceiling.allowedNativeApps.map(a => a.appId.toLowerCase()))
  const appInter = cur.allowedNativeApps.filter(a => appIds.has(a.appId.toLowerCase()))
  if ((effLevel === 'G1' || effLevel === 'G3') && appInter.length === 0) {
    return `${effLevel} 档位与接手助手的原生应用白名单交集为空，派发前将被阻断；请勾选白名单应用或降档为 G0。`
  }
  return ''
})

function updateGuiLevel(next: BotGuiControlLevel) {
  if (guiLocked.value || guiExceedsCeiling(next)) return
  const cur = guiControl.value
  guiControl.value = {
    ...cur,
    level: next,
    recordTrace: next === 'G0' ? false : cur.recordTrace,
    recordVideo: next === 'G0' ? false : cur.recordVideo,
  }
}

function toggleGuiApp(app: { appId: string; label?: string }, checked: boolean) {
  const cur = guiControl.value
  const next = checked
    ? [...cur.allowedNativeApps.filter(a => a.appId !== app.appId), { ...app }]
    : cur.allowedNativeApps.filter(a => a.appId !== app.appId)
  guiControl.value = { ...cur, allowedNativeApps: next }
}

const needsPiModelRepair = computed(() => Boolean(props.conv?.runtime && props.conv.runtime.host === 'pi' && !props.conv.runtime.model))
const canEditRuntime = computed(() => Boolean(scopeRuntime.value && (!props.hasRounds || needsPiModelRepair.value)))
const missingPiModelBlock = computed(() => Boolean(
  scopeRuntime.value && canEditRuntime.value && scopeRuntime.value.host !== 'dsh' && !scopeRuntime.value.model,
))
const canAdoptScope = computed(() => !sandboxUnavailableBlock.value && !missingPiModelBlock.value && (standalone.value || (
  checkoutReady.value && !stagedPermissionUnavailable.value && (!props.recipient || configurationReady.value))))

const previewPlan = shallowRef<TurnExtensionPlanPreview | null>(null)
const previewLoading = shallowRef(false)
const previewError = shallowRef('')

const previewPolicyInfo = computed<{ policy: PiExtensionPolicy; skipReason: string | null }>(() => {
  if (effectiveSandboxMode.value === 'required') {
    return { policy: 'none', skipReason: 'sandbox_required' }
  }
  if (standalone.value) {
    return { policy: 'readonly_only', skipReason: 'standalone' }
  }
  if (blockedReason.value) {
    return { policy: 'readonly_only', skipReason: 'folder_blocked' }
  }
  if (permissionMode.value === 'fullAccess') {
    if (props.effectiveConfiguration?.scope.mode === 'selected') {
      return { policy: 'readonly_only', skipReason: 'restricted_directory' }
    }
    return { policy: 'full', skipReason: null }
  }
  if (permissionMode.value === 'readOnly') {
    return { policy: 'readonly_only', skipReason: 'read_only' }
  }
  return { policy: 'readonly_only', skipReason: 'request_edit' }
})
const assistantSetting = shallowRef<{ assistant: Assistant; section: AssistantSetting }>()
const assistantDraft = ref<PreferenceDraft>({})
const savingAssistant = shallowRef(false)
const savedAssistantSetting = shallowRef<AssistantSetting>()
const busy = computed(() => props.operation || savingAssistant.value)
const stagedRuntimeChanged = computed(() => Boolean(scopeRuntime.value && canEditRuntime.value &&
  JSON.stringify(scopeRuntime.value) !== JSON.stringify(props.conv?.runtime)))
const runtimeSummary = computed(() => {
  if (stagedRuntimeChanged.value && scopeRuntime.value) {
    return agentHostLabels[scopeRuntime.value.host] + ' · ' + (scopeRuntime.value.model?.id ?? (scopeRuntime.value.host !== 'dsh' ? '未选择模型' : '默认模型'))
  }
  return props.runtimeLabel + ' · ' + props.runtimeModelLabel
})
const limitNotice = computed(() => blockedReason.value || (!stagedRuntimeChanged.value && props.runtimeReason))

const detailsOpen = shallowRef(false)
const openHomeIds = ref<Record<string, boolean>>({})
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')
const title = useTemplateRef<InstanceType<typeof DialogTitle>>('title')
const scrollHeight = shallowRef<number>()
watch(open, shown => {
  if (shown) {
    const shouldOpenDetails = Boolean(props.initialDetailsOpen || missingPiModelBlock.value)
    detailsOpen.value = shouldOpenDetails
    openHomeIds.value = {}
    scrollHeight.value = undefined
    assistantSetting.value = undefined
    savedAssistantSetting.value = undefined
    previewPlan.value = null
    previewError.value = ''
    if (shouldOpenDetails) {
      void nextTick(() => {
        const area = scrollArea.value
        const details = area?.querySelector<HTMLElement>('.bot-run-details')
        if (!area || !details) return
        const top = area.scrollTop + details.getBoundingClientRect().top - area.getBoundingClientRect().top - 8
        area.scrollTo({ top, behavior: 'instant' })
      })
    }
  }
})

function homeChoiceStatus(choice: BotHomeWorkspace['homes'][number]['members'][number]['choices'][number]): {
  label: string
  tone: 'ready' | 'available' | 'muted' | 'blocked'
} {
  return { label: workspaceStatus(choice), tone: usableChoice(choice)
    ? choice.permission === 'readOnly' ? 'available' : 'ready'
    : choice.pending || (choice.disposition === 'removed' && !choice.denied) ? 'muted' : 'blocked' }
}

watch(
  [open, detailsOpen, isPiHost, effectiveSandboxMode, previewPolicyInfo, standalone],
  ([isOpen, isDetails, isPi, mode, policyInfo, isStandalone], _, cleanup) => {
    if (!isOpen || !isDetails || !isPi) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    previewLoading.value = true
    previewError.value = ''
    void previewPiTurnExtensions(
      {
        sandboxMode: mode,
        extensionPolicy: policyInfo.policy,
        extensionSkipReason: policyInfo.skipReason,
        hasProjectCheckout: !isStandalone && !blockedReason.value,
      },
      controller.signal,
    ).then((plan) => {
      if (!controller.signal.aborted) previewPlan.value = plan
    }).catch(() => {
      if (!controller.signal.aborted) previewError.value = '暂无法预览共享扩展列表。'
    }).finally(() => {
      if (!controller.signal.aborted) previewLoading.value = false
    })
  },
)

async function showAssistantSetting(section?: AssistantSetting) {
  if (section && !props.recipient) return
  if (section) {
    assistantDraft.value = section === 'projectBinding'
      ? { projectBinding: { enabled: true, projectId: scopeProject.value || null } }
      : {}
  }
  const setting = section && props.recipient ? { assistant: props.recipient, section } : undefined
  assistantSetting.value = setting
  await nextTick()
  if (!open.value || assistantSetting.value !== setting) return
  scrollArea.value?.scrollTo({ top: 0 })
  const heading = title.value?.$el
  if (heading instanceof HTMLElement) heading.focus({ preventScroll: true })
}

function assistantSettingChanged() {
  const section = assistantSetting.value?.section
  if (!section) return
  savedAssistantSetting.value = section
  emit('assistantSettingChanged', section)
  void showAssistantSetting()
}

async function toggleDetails(value: boolean) {
  const area = scrollArea.value
  if (value && area && !scrollHeight.value) scrollHeight.value = area.clientHeight
  detailsOpen.value = value
  await nextTick()
  // Reka mounts the disclosure body on the next paint. Scroll after its bounds exist.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  if (!area?.isConnected || detailsOpen.value !== value || !open.value) return
  const details = area.querySelector<HTMLElement>('.bot-run-details')
  if (!details) return
  const top = value ? area.scrollTop + details.getBoundingClientRect().top - area.getBoundingClientRect().top - 8 : 0
  area.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
}


function handleEscape(event: Event) {
  if (busy.value || assistantSetting.value) event.preventDefault()
  if (!busy.value && assistantSetting.value) void showAssistantSetting()
}
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!busy) open = value }">
    <DialogContent class="bot-run-dialog" :show-close-button="!busy"
      :aria-busy="busy" @escape-key-down="handleEscape" @interact-outside.prevent
      @close-auto-focus="emit('returnFocus', $event)">
      <DialogHeader class="bot-run-header">
        <span class="bot-run-header-icon" aria-hidden="true"><Settings2 :size="20" /></span>
        <div class="min-w-0 space-y-1">
          <DialogTitle ref="title" tabindex="-1" class="text-lg leading-tight font-semibold focus:outline-none">
            {{ assistantSetting ? (assistantSetting.section === 'permission' ? '助手权限' : '助手默认项目') +
              ' · ' + assistantSetting.assistant.settings.name : '运行设置' }}
          </DialogTitle>
          <DialogDescription v-if="assistantSetting?.section === 'permission'">此设置决定该助手的默认权限和会话可选上限。</DialogDescription>
          <DialogDescription v-else-if="assistantSetting">为该助手的新单聊设置默认项目。</DialogDescription>
          <DialogDescription v-else>核对本会话的项目、访问权限和运行详情。</DialogDescription>
        </div>
      </DialogHeader>
      <div v-if="conv" ref="scrollArea" class="bot-run-scroll"
        :style="scrollHeight && !assistantSetting ? { '--bot-run-scroll-height': scrollHeight + 'px' } : undefined">
        <AssistantPreferences v-if="assistantSetting" :section="assistantSetting.section"
          :assistant-id="assistantSetting.assistant.id" :profile="assistantSetting.assistant.settings.profile"
          :projects="projects" :read-only="!canChange"
          :current-project="conv.checkout?.projectId"
          v-model:draft="assistantDraft" v-model:saving="savingAssistant"
          @changed="assistantSettingChanged" />
        <template v-else>
          <section v-if="homeWorkspace || homeError" class="bot-run-home-section" aria-label="Home 工作区">
            <p v-if="homeError" role="status" class="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{{ homeError }}</p>
            <template v-if="homeWorkspace">
              <div v-for="home in homeWorkspace.homes" :key="home.id" class="bot-run-home-card">
                <div class="bot-run-home-header">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2">
                      <span class="bot-run-home-icon" aria-hidden="true"><Layers :size="15" /></span>
                      <h3 class="truncate text-sm font-semibold text-foreground">{{ home.name }}{{ home.localOnly ? ' · 关联文件夹' : ' Home' }}</h3>
                    </div>
                    <Badge variant="secondary" class="bot-run-home-perm">
                      {{ botPermissionLabels[homeWorkspace.permission] }}
                    </Badge>
                  </div>
                  <div class="bot-run-home-caps">
                    <span class="bot-run-home-cap">
                      <Terminal :size="12" aria-hidden="true" />
                      {{ homeWorkspace.terminal ? '支持本地终端' : '终端不可用' }}
                    </span>
                    <span v-if="homeWorkspace.specQueries" class="bot-run-home-cap">
                      <FileText :size="12" aria-hidden="true" />
                      Spec 实时查询
                    </span>
                    <span class="bot-run-home-cap">
                      <FolderOpen :size="12" aria-hidden="true" />
                      {{ home.members.filter(member => member.choices.some(usableChoice)).length }} 个工程可用
                    </span>
                  </div>
                </div>
                <Collapsible
                  :open="Boolean(openHomeIds[home.id])"
                  class="bot-run-home-disclosure"
                  @update:open="value => { openHomeIds = { ...openHomeIds, [home.id]: value } }"
                >
                  <CollapsibleTrigger type="button" class="bot-run-home-trigger">
                    <span>查看工程、文件夹及权限</span>
                    <ChevronDown :size="14" class="bot-run-home-arrow shrink-0" aria-hidden="true" />
                  </CollapsibleTrigger>
                  <CollapsibleContent class="bot-run-home-members-wrap">
                    <ul class="bot-run-home-members">
                      <li v-for="member in home.members" :key="member.key" class="bot-run-home-member">
                        <div class="bot-run-home-member-top">
                          <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                            <code class="bot-run-home-key">{{ member.key.startsWith('dir-') ? member.description : member.key }}</code>
                            <Badge v-if="member.readOnly" variant="outline" class="h-5 px-1.5 text-[10px] font-normal">只读参考</Badge>
                            <span v-if="member.reason" class="text-[11px] text-muted-foreground">{{ member.reason }}</span>
                          </div>
                          <Badge
                            v-if="member.choices.length === 1"
                            variant="outline"
                            class="bot-run-member-status"
                            :data-tone="homeChoiceStatus(member.choices[0]!).tone"
                          >
                            {{ homeChoiceStatus(member.choices[0]!).label }}
                          </Badge>
                        </div>
                        <div v-for="choice in member.choices" :key="choice.root" class="bot-run-home-choice">
                          <div class="min-w-0">
                            <span class="text-xs text-muted-foreground">{{ sourceLabel[choice.source] }}
                              <template v-if="choice.source === 'home' && choice.projectId && !choice.active && usableChoice(choice)"> · Home 内可用</template>
                              {{ choice.directories.length ? ' · ' + choice.directories.join('、') : '' }}</span>
                            <code class="bot-run-home-path block">{{ choice.root }}</code>
                            <BotHomeVerification
                              v-if="conv && !channelOwner && !home.localOnly && choice.projectId && choice.active &&
                                choice.source !== 'manual' && choice.scope === 'default' && usableChoice(choice)"
                              :key="conv.id + homeWorkspace.scopeVersion" :conversation-id="conv.id" :home-id="home.id"
                              :scope-version="homeWorkspace.scopeVersion" :project-id="choice.projectId" />
                          </div>
                          <Badge
                            v-if="member.choices.length > 1"
                            variant="outline"
                            class="bot-run-member-status shrink-0"
                            :data-tone="homeChoiceStatus(choice).tone"
                          >
                            {{ homeChoiceStatus(choice).label }}
                          </Badge>
                        </div>
                      </li>
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              </div>
            </template>
          </section>
          <div class="bot-run-project">
            <Label :for="fieldId + '-project'" class="bot-run-section-label"><FolderOpen :size="16" />绑定项目</Label>
            <div class="min-w-0 space-y-1.5">
              <Select :model-value="scopeProject || (standalone ? 'standalone' : undefined)"
                :disabled="locked || (hasRounds && (!channelOwner || !!conv.checkout || !!conv.unavailableProject)) || (!!channelOwner && !projects.length)"
                @update:model-value="scopeProject = typeof $event === 'string' && $event !== 'standalone' ? $event : ''">
                <SelectTrigger :id="fieldId + '-project'" class="bot-run-project-select w-full bg-background">
                  <SelectValue :placeholder="hasRounds ? '未绑定项目' : '请选择项目'" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-if="!channelOwner" value="standalone">独立范围</SelectItem>
                  <SelectItem v-if="missingProject" :value="scopeProject" disabled>{{ missingProject }} · 不可用</SelectItem>
                  <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
                </SelectContent>
              </Select>
              <div class="min-h-4 break-words text-xs text-muted-foreground">
                <span v-if="checkBusy" role="status">正在核对检出…</span>
                <span v-else-if="stagedScope" class="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
                  <GitBranch :size="13" aria-hidden="true" />{{ stagedScope.branch ?? '分离 HEAD' }}<span aria-hidden="true">·</span>
                  <code>{{ stagedScope.head.slice(0, 8) }}</code>
                </span>
                <span v-else-if="!projects.length && !standalone">请先到项目页面登记项目。</span>
                <span v-else-if="channelOwner && !scopeProject">可先讨论所提供的材料。首次绑定后，旧事项需逐件选择续办。</span>
              </div>
              <p v-if="hasRounds && (!channelOwner || conv.checkout)" class="text-xs text-muted-foreground">
                {{ homeWorkspace ? '会话按任务选择已授权的工程和文件夹。'
                  : scopeProject || standalone ? '切换项目需要新建会话。' : '请新建会话并绑定项目后发送。原历史和草稿已保留。' }}
              </p>
              <div v-if="!channelOwner && defaultDiffers" class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>助手默认项目 · {{ defaultProjectName }}{{ defaultBinding?.projectId && !defaultBinding.enabled ? ' · 已关闭继承' : '' }}</span>
                <Button v-if="recipient && checkoutReady && !locked" type="button" variant="link" size="sm"
                  class="h-auto p-0 text-xs" @click="showAssistantSetting('projectBinding')">设为助手默认项目</Button>
              </div>
              <p v-if="savedAssistantSetting === 'projectBinding'" class="text-xs text-muted-foreground" role="status">
                助手默认项目已保存。
              </p>
            </div>
          </div>

          <section class="bot-run-access" :aria-labelledby="fieldId + '-permission'">
            <div class="bot-run-access-heading">
              <h3 :id="fieldId + '-permission'" class="bot-run-section-label"><ShieldCheck :size="16" />访问权限</h3>
              <span v-if="!standalone && configurationBusy" role="status" class="text-xs text-muted-foreground">正在核对助手权限…</span>
              <div v-else-if="!standalone && ceiling && ceiling !== 'fullAccess'" class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>助手上限 · {{ botPermissionLabels[ceiling] }}</span>
                <Button v-if="canChange && recipient" variant="link" size="sm" class="h-auto p-0 text-xs"
                  type="button" :disabled="busy" @click="showAssistantSetting('permission')">调整助手权限</Button>
              </div>
              <Badge v-else-if="!standalone && permissionMode" variant="outline" class="h-5 px-2 text-[11px] font-normal text-muted-foreground">
                当前：{{ botPermissionLabels[permissionMode] }}
              </Badge>
            </div>
            <p v-if="standalone && !homeWorkspace" class="text-xs text-muted-foreground">本会话可继续讨论，工程文件工具已关闭。</p>
            <p v-else-if="stagedPermissionUnavailable" role="status" class="text-xs text-muted-foreground">
              待采用的权限已超过助手上限。请重新选择档位或调整助手权限。
            </p>
            <p v-else-if="savedAssistantSetting === 'permission' && configurationReady" role="status" class="text-xs text-muted-foreground">
              助手权限已保存。请选择本会话的档位并采用设置。
            </p>
            <RadioGroup v-if="!standalone" :model-value="permissionMode" :disabled="locked || !checkoutReady || !configurationReady"
              orientation="horizontal" class="grid grid-cols-1 gap-2 sm:grid-cols-3"
              :aria-labelledby="fieldId + '-permission'" @update:model-value="permission = $event as BotPermission">
              <Label v-for="mode in botPermissions" :key="mode" :for="fieldId + '-' + mode"
                class="flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 cursor-pointer transition-colors"
                :class="[
                  permissionMode === mode ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-accent/50',
                  exceedsCeiling(mode) ? 'opacity-55 cursor-not-allowed' : '',
                ]"
                :data-selected="permissionMode === mode" :data-locked="locked || !checkoutReady || !configurationReady || exceedsCeiling(mode)"
                :data-exceeds="exceedsCeiling(mode) || undefined">
                <span class="flex min-w-0 items-center gap-2">
                  <RadioGroupItem :id="fieldId + '-' + mode" :value="mode" :disabled="exceedsCeiling(mode)" class="shrink-0"
                    :aria-labelledby="fieldId + '-' + mode + '-name'" />
                  <span :id="fieldId + '-' + mode + '-name'" class="truncate text-xs font-medium">{{ botPermissionLabels[mode] }}</span>
                </span>
                <HelpTip
                  :title="botPermissionLabels[mode]"
                  :text="exceedsCeiling(mode) ? `${botPermissionDescriptions[mode]}（超出助手上限）` : botPermissionDescriptions[mode]"
                  :label="`查看 ${botPermissionLabels[mode]} 说明`"
                />
              </Label>
            </RadioGroup>
            <div v-if="!standalone && !channelOwner && checkoutReady && recipient?.settings.profile !== 'review'" class="space-y-1 text-xs text-muted-foreground">
              <p>绑定工程 · Git 状态与差异可查，工作台不提供推送。</p>
              <p>工程词汇表、随仓项目事实与本地提交 · {{ permissionMode === 'readOnly' ? '不可修改或提交' : permissionMode === 'requestEdit' ? '明确要求后逐项确认' : '明确要求后直接执行，混合改动需确认' }}</p>
              <p>仅限允许的目录，关联仓库不继承授权。{{ homeWorkspace?.terminal && !isControlledHost ? '可使用现有 Home 终端。' : '通用终端不可用。' }}</p>
            </div>
            <p v-if="limitNotice" class="bot-run-limit" role="status">
              <Info :size="14" class="mt-px shrink-0" aria-hidden="true" />{{ limitNotice }}
            </p>
          </section>

          <p v-if="isControlledHost" class="text-xs text-muted-foreground">
            {{ agentHostLabels[activeHost] }} 只使用 YSS 受控工具，无法执行终端命令或操控桌面和浏览器。
            <template v-if="activeHost === 'opencode' && !standalone && !blockedReason && permissionMode === 'fullAccess'">
              可直接读写允许目录内的全部普通文件，无需确认。
            </template>
            <template v-else-if="activeHost !== 'opencode'">完全访问可直接修改允许的文件。</template>
          </p>
          <section v-else class="bot-run-access" :aria-labelledby="fieldId + '-gui'">
            <div class="bot-run-access-heading">
              <h3 :id="fieldId + '-gui'" class="bot-run-section-label">
                <Monitor :size="16" />
                <span>桌面与浏览器控制</span>
                <HelpTip
                  text="会话沿用助手的网站黑名单，只能收窄助手已授予的权限。"
                  label="查看桌面与浏览器控制说明"
                />
              </h3>
              <Badge variant="outline" class="h-5 px-2 text-[11px] font-normal text-muted-foreground">
                {{ guiControlLevelShortLabels[guiControl.level] }} · 上限 {{ guiControlLevelShortLabels[assistantGuiCeiling.maxLevel] }}
              </Badge>
            </div>
            <p v-if="dshWorkbenchView" class="text-xs text-muted-foreground" role="status">
              DSH 入口不可修改会话 GUI 档位、白名单、传图或录制开关，请回到本机桌面或本机浏览器调整。
            </p>
            <RadioGroup
              :model-value="guiControl.level"
              :disabled="guiLocked"
              class="grid grid-cols-1 gap-2 sm:grid-cols-2"
              :aria-labelledby="fieldId + '-gui'"
              @update:model-value="updateGuiLevel($event as BotGuiControlLevel)"
            >
              <Label
                v-for="lvl in guiControlLevels"
                :key="lvl"
                :for="fieldId + '-gui-' + lvl"
                class="flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 transition-colors"
                :class="[
                  guiControl.level === lvl ? 'border-primary/60 bg-primary/5' : 'border-border',
                  guiExceedsCeiling(lvl) ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer hover:bg-accent/50',
                ]"
                :data-selected="guiControl.level === lvl"
                :data-locked="guiLocked || guiExceedsCeiling(lvl)"
                :data-exceeds="guiExceedsCeiling(lvl) || undefined"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <RadioGroupItem
                    :id="fieldId + '-gui-' + lvl"
                    :value="lvl"
                    :disabled="guiExceedsCeiling(lvl)"
                    class="shrink-0"
                  />
                  <span class="truncate text-xs font-medium">{{ guiControlLevelShortLabels[lvl] }}</span>
                </span>
                <span class="flex shrink-0 items-center gap-1">
                  <span v-if="guiExceedsCeiling(lvl)" class="text-[10px] text-muted-foreground">超上限</span>
                  <HelpTip
                    :title="guiControlLevelLabels[lvl]"
                    :text="guiControlLevelDescriptions[lvl]"
                    :label="`查看 ${lvl} 说明`"
                  />
                </span>
              </Label>
            </RadioGroup>

            <div v-if="guiControl.level !== 'G0'" class="rounded-md border border-border p-3 space-y-2.5 text-xs">
              <p v-if="(guiControl.level === 'G2' || guiControl.level === 'G3') && assistantGuiCeiling.blockedSites.length" class="m-0 text-xs text-muted-foreground">
                沿用助手的网站黑名单，已限制 {{ assistantGuiCeiling.blockedSites.length }} 个网站。
              </p>
              <div v-if="(guiControl.level === 'G2' || guiControl.level === 'G3') && assistantGuiCeiling.allowProjectPrototypePreview" class="flex items-center gap-2">
                <Checkbox
                  :id="fieldId + '-gui-preview'"
                  :model-value="!standalone && guiControl.allowProjectPrototypePreview"
                  :disabled="guiLocked || standalone"
                  @update:model-value="guiControl = { ...guiControl, allowProjectPrototypePreview: $event === true }"
                />
                <Label :for="fieldId + '-gui-preview'" class="font-normal cursor-pointer">
                  允许绑定工程本地原型预览
                </Label>
                <HelpTip
                  :text="standalone ? '当前会话未绑定项目，无法启用本地静态原型预览。' : '经工作台受控本机回环 HTTP 独立临时端口预览绑定工程有效工作区内的本地原型。'"
                  label="查看本地原型预览说明"
                />
              </div>
              <div v-if="guiControl.level === 'G2' || guiControl.level === 'G3'" class="space-y-1.5 border-t border-border pt-2">
                <div class="flex items-center gap-1.5 font-medium text-foreground">
                  <span>浏览器连接模式</span>
                  <HelpTip text="按所选模式连接受控浏览器；目标模式不可用时明确报错，绝不静默回退。" label="查看浏览器连接模式说明" />
                </div>
                <RadioGroup
                  :model-value="guiControl.browserProfileMode ?? assistantGuiCeiling.browserProfileMode ?? 'isolated_named'"
                  :disabled="guiLocked"
                  class="space-y-1"
                  @update:model-value="val => { const mode = val as 'isolated_named' | 'isolated_new' | 'attach_chrome'; guiControl = { ...guiControl, browserProfileMode: mode, browserProfileName: mode === 'isolated_named' ? (guiControl.browserProfileName || assistantGuiCeiling.browserProfileName || 'default') : undefined } }"
                >
                  <Label :for="fieldId + '-gui-mode-named'" class="flex items-center justify-between gap-2 font-normal cursor-pointer py-0.5">
                    <span class="flex min-w-0 items-center gap-2">
                      <RadioGroupItem :id="fieldId + '-gui-mode-named'" value="isolated_named" class="shrink-0" />
                      <span class="truncate">
                        {{ browserProfileModeLabels.isolated_named }}
                        <span class="text-muted-foreground">（<code>{{ guiControl.browserProfileName || assistantGuiCeiling.browserProfileName || 'default' }}</code>）</span>
                      </span>
                    </span>
                    <HelpTip text="跨轮保留登录态，按助手与项目隔离，不触碰个人浏览器。" label="查看隔离持久化档案说明" />
                  </Label>
                  <Label :for="fieldId + '-gui-mode-new'" class="flex items-center justify-between gap-2 font-normal cursor-pointer py-0.5">
                    <span class="flex min-w-0 items-center gap-2">
                      <RadioGroupItem :id="fieldId + '-gui-mode-new'" value="isolated_new" class="shrink-0" />
                      <span class="truncate">{{ browserProfileModeLabels.isolated_new }}</span>
                    </span>
                    <HelpTip text="每轮启动空白临时无痕分区，轮末清除登录态；若需跨轮保留登录态请切回持久化档案。" label="查看每次全新隔离说明" />
                  </Label>
                  <Label
                    :for="fieldId + '-gui-mode-chrome'"
                    class="flex items-center justify-between gap-2 font-normal py-0.5"
                    :class="(assistantGuiCeiling.allowAttachChrome || assistantGuiCeiling.browserProfileMode === 'attach_chrome') ? 'cursor-pointer' : 'opacity-55 cursor-not-allowed'"
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <RadioGroupItem
                        :id="fieldId + '-gui-mode-chrome'"
                        value="attach_chrome"
                        :disabled="!(assistantGuiCeiling.allowAttachChrome || assistantGuiCeiling.browserProfileMode === 'attach_chrome')"
                        class="shrink-0"
                      />
                      <span class="truncate">
                        {{ browserProfileModeLabels.attach_chrome }}
                        <span v-if="!(assistantGuiCeiling.allowAttachChrome || assistantGuiCeiling.browserProfileMode === 'attach_chrome')" class="text-muted-foreground">（未开启）</span>
                      </span>
                    </span>
                    <HelpTip
                      :text="(assistantGuiCeiling.allowAttachChrome || assistantGuiCeiling.browserProfileMode === 'attach_chrome')
                        ? '只操作本轮新开的标签页，结束后保留个人 Chrome。'
                        : '须先在助手设置中显式开启「允许附着本机 Chrome」。'"
                      label="查看附着本机 Chrome 说明"
                    />
                  </Label>
                </RadioGroup>
              </div>
              <div v-if="assistantGuiCeiling.allowedNativeApps.length" class="space-y-1.5 border-t border-border pt-2">
                <div class="flex items-center gap-1.5 font-medium text-foreground">
                  <span>原生应用白名单</span>
                  <HelpTip text="取消勾选可进一步收窄本会话允许操控的原生应用。" label="查看原生应用白名单说明" />
                </div>
                <div class="flex flex-wrap gap-x-3.5 gap-y-2">
                  <Label
                    v-for="app in assistantGuiCeiling.allowedNativeApps"
                    :key="app.appId"
                    class="inline-flex items-center gap-1.5 font-normal cursor-pointer"
                  >
                    <Checkbox
                      :model-value="guiControl.allowedNativeApps.some(a => a.appId === app.appId)"
                      :disabled="guiLocked"
                      @update:model-value="toggleGuiApp(app, $event === true)"
                    />
                    <span>{{ app.label || app.appId }}</span>
                  </Label>
                </div>
              </div>
              <div class="border-t border-border pt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <div class="flex items-center gap-1.5">
                  <Checkbox
                    :id="fieldId + '-gui-vision'"
                    :model-value="guiControl.visionMode !== 'disabled'"
                    :disabled="guiLocked"
                    @update:model-value="guiControl = { ...guiControl, visionMode: $event === true ? 'on_demand' : 'disabled' }"
                  />
                  <Label :for="fieldId + '-gui-vision'" class="font-normal cursor-pointer">
                    按需向模型传图
                  </Label>
                  <HelpTip text="关闭则切换为「禁止传图给模型」纯语义脱敏模式，本机仍保留完整留证。" label="查看按需传图说明" />
                </div>
                <div class="flex items-center gap-1.5">
                  <Checkbox
                    :id="fieldId + '-gui-auto-echo'"
                    :model-value="guiControl.autoEchoScreenshots !== false"
                    :disabled="guiLocked"
                    @update:model-value="guiControl = { ...guiControl, autoEchoScreenshots: $event === true }"
                  />
                  <Label :for="fieldId + '-gui-auto-echo'" class="font-normal cursor-pointer">
                    关键节点本机回显
                  </Label>
                  <HelpTip text="导航、点击、提交与验收等节点自动在本机工具条展示缩略图；仅本机回显，不自动发送给模型。" label="查看本机回显说明" />
                </div>
                <div class="flex items-center gap-1.5">
                  <Checkbox
                    :id="fieldId + '-gui-record'"
                    :model-value="guiControl.recordTrace"
                    :disabled="guiLocked"
                    @update:model-value="guiControl = { ...guiControl, recordTrace: $event === true, recordVideo: $event === true ? guiControl.recordVideo : false }"
                  />
                  <Label :for="fieldId + '-gui-record'" class="font-normal cursor-pointer">
                    录制验收轨迹<span v-if="recipient?.settings.profile === 'test'" class="text-primary"> · 推荐</span>
                  </Label>
                  <HelpTip text="记录脱敏前后截图与点击落点至本轮私有媒体目录。" label="查看录制验收轨迹说明" />
                </div>
                <div v-if="guiControl.recordTrace" class="flex items-center gap-1.5">
                  <Checkbox
                    :id="fieldId + '-gui-video'"
                    :model-value="guiControl.recordVideo"
                    :disabled="guiLocked"
                    @update:model-value="guiControl = { ...guiControl, recordVideo: $event === true }"
                  />
                  <Label :for="fieldId + '-gui-video'" class="font-normal cursor-pointer">
                    附带屏幕视频
                  </Label>
                  <HelpTip text="需系统支持；开启期间互斥其他轮次 G3 原生控制。" label="查看附带屏幕视频说明" />
                </div>
              </div>
            </div>

            <Alert v-if="guiEmptyIntersectionWarning" variant="destructive" class="text-xs" role="status">
              {{ guiEmptyIntersectionWarning }}
            </Alert>
          </section>

          <div v-if="scopeError || conversationError || configurationError" class="bot-notice bot-run-error">
            <p role="alert">{{ scopeError || conversationError || configurationError }}</p>
            <Button type="button" variant="ghost" size="sm" :disabled="operation || checkBusy" @click="emit('recheck')">重新核对</Button>
          </div>
          <Collapsible :open="detailsOpen" class="bot-run-details" @update:open="toggleDetails">
            <CollapsibleTrigger type="button" class="bot-run-details-trigger">
              <span class="font-medium">运行详情</span>
              <span class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span class="truncate">{{ runtimeSummary }}</span>
                <ChevronDown :size="15" class="bot-run-details-arrow shrink-0" aria-hidden="true" />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent class="bot-run-details-content">
              <div class="bot-run-details-inner">
                <BotRuntimeFields v-if="scopeRuntime && canEditRuntime" :model-value="scopeRuntime"
                  host-label="本会话宿主" model-label="本会话模型" :disabled="locked" :lock-host="hasRounds && needsPiModelRepair"
                  @update:model-value="scopeRuntime = $event" />
                <Alert v-if="missingPiModelBlock && !isControlledHost" variant="destructive" class="text-xs" role="status">
                  此宿主不默认选择模型，请先在上方手动选择一个模型后再采用设置。
                </Alert>
                <div v-if="isPiHost || (isControlledHost && sandboxUnavailableBlock)" class="rounded-md border border-border p-3 space-y-2.5 text-xs">
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="font-medium text-foreground">运行模式与安全沙箱</span>
                    <Badge :variant="effectiveSandboxMode === 'required' ? 'secondary' : 'outline'">
                      {{ effectiveSandboxMode === 'required' ? '安全沙箱 · 外部扩展已关闭' : '直跑模式 · 工作台逻辑权限受控' }}
                    </Badge>
                  </div>
                  <p v-if="sandboxTriggeredByAssistant" class="text-muted-foreground">
                    当前频道由接手助手「{{ recipient?.settings.name }}」的默认安全沙箱策略触发隔离运行。
                  </p>
                  <div class="flex items-start gap-2">
                    <Checkbox
                      :id="fieldId + '-sandbox'"
                      :model-value="sandboxMode === 'required'"
                      :disabled="locked || Boolean(sandboxLocked)"
                      @update:model-value="sandboxMode = $event === true ? 'required' : 'off'"
                    />
                    <Label :for="fieldId + '-sandbox'" class="cursor-pointer font-normal leading-snug">
                      特别指定：启用安全沙箱隔离
                    </Label>
                  </div>
                  <p v-if="sandboxLocked" class="text-muted-foreground">
                    当前会话存在运行中、待答复、排队中或结果待核对轮次，已锁定安全沙箱开关，请待收敛后再调整。
                  </p>
                  <Alert v-else-if="sandboxUnavailableBlock" variant="destructive" role="alert">
                    {{ isControlledHost ? agentHostLabels[activeHost] + ' 不提供系统沙箱。请改选支持沙箱的助手，或核对后手动关闭沙箱要求。' : sandboxMessage || '当前宿主平台不支持 OS 安全沙箱，无法采用此设置。' }}
                  </Alert>
                  <p v-else-if="effectiveSandboxMode === 'required'" class="text-muted-foreground">
                    开启后本会话将在 OS 安全沙箱中运行，全部扩展与外部 MCP 将停用，文件操作仅经工作台受控工具。
                  </p>

                  <Alert
                    v-if="effectiveSandboxMode === 'off' && previewPlan?.hasWriteCapableLoaded"
                    variant="destructive"
                    role="status"
                  >
                    直跑模式下已放行的写盘扩展与本机账号拥有同等权限，不受 OS 跨仓硬隔离约束；如需强隔离请开启上方「安全沙箱隔离」或在设置中跳过对应扩展。
                  </Alert>

                  <Collapsible>
                    <CollapsibleTrigger type="button" class="underline underline-offset-4 cursor-pointer text-muted-foreground hover:text-foreground">
                      <template v-if="previewLoading">正在核对拟加载与将跳过扩展…</template>
                      <template v-else-if="previewPlan">
                        查看扩展明细（拟加载 {{ previewPlan.loaded.length }} · 将跳过 {{ previewPlan.skipped.length }}）
                      </template>
                      <template v-else>查看扩展明细</template>
                    </CollapsibleTrigger>
                    <CollapsibleContent class="pt-2 space-y-2">
                      <p v-if="previewError" class="text-muted-foreground">{{ previewError }}</p>
                      <div v-else-if="previewPlan" class="grid gap-2 sm:grid-cols-2">
                        <div class="space-y-1">
                          <div class="font-medium text-foreground">本轮拟加载扩展（{{ previewPlan.loaded.length }}）</div>
                          <p v-if="!previewPlan.loaded.length" class="text-muted-foreground">无</p>
                          <ul v-else class="space-y-1">
                            <li v-for="item in previewPlan.loaded" :key="item.id" class="font-mono text-[11px]">
                              {{ item.id }}
                            </li>
                          </ul>
                        </div>
                        <div class="space-y-1">
                          <div class="font-medium text-foreground">本轮将跳过扩展（{{ previewPlan.skipped.length }}）</div>
                          <p v-if="!previewPlan.skipped.length" class="text-muted-foreground">无</p>
                          <ul v-else class="space-y-1">
                            <li v-for="item in previewPlan.skipped" :key="item.id" class="text-[11px]">
                              <span class="font-mono">{{ item.id }}</span>
                              <span v-if="item.reason" class="text-muted-foreground"> · {{ item.reason }}</span>
                            </li>
                          </ul>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </div>
                <dl class="bot-run-facts">
                  <template v-if="stagedScope">
                    <dt>项目路径</dt><dd>{{ stagedScope.path }}</dd>
                    <dt>完整版本</dt><dd><code>{{ stagedScope.head }}</code></dd>
                  </template>
                  <template v-if="recipient">
                    <dt>接手助手</dt><dd>{{ recipient.settings.name }}</dd>
                    <dt>指令来源</dt><dd>{{ botProfiles[recipient.settings.profile].label }}{{ recipient.settings.instruction ? ' · 角色指令' : '' }}{{ channelOwner?.settings.instruction ? ' · 频道指令' : '' }}</dd>
                  </template>
                  <template v-if="effectiveConfiguration">
                    <dt>记忆</dt><dd>{{ channelOwner ? '频道不使用私有记忆' : effectiveConfiguration.options.memoryEnabled
                      ? '已启用 · ' + effectiveConfiguration.options.memories.filter(row => row.state === 'saved').length + ' 条' : '已暂停' }}</dd>
                    <dt>技能组合</dt><dd>{{ effectiveConfiguration.skillOwner === 'channel' ? '频道独立组合' : '接手助手' }} · 已分配 {{ effectiveConfiguration.skills.length }} 项</dd>
                    <dt>自动技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && skill.available).map(skill => skill.name).join('、') || '暂无' }}</dd>
                    <template v-if="effectiveConfiguration.composerSkills?.some(s=>s.manualOnly)">
                      <dt>仅手动</dt><dd>{{ effectiveConfiguration.composerSkills.filter(s=>s.manualOnly).map(s=>s.name).join('、') }}</dd>
                    </template>
                    <template v-if="effectiveConfiguration.skills.some(skill => skill.assigned && !skill.available)">
                      <dt>待核对技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.assigned && !skill.available).map(skill => skill.name + ' · ' + skill.reason).join('、') }}</dd>
                    </template>
                    <template v-if="scopeProject">
                      <dt>目录范围</dt><dd>{{ effectiveConfiguration.scope.reason || Object.keys(effectiveConfiguration.scope.directories).join('、') || '工程默认范围' }}</dd>
                    </template>
                  </template>
                </dl>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </template>
      </div>
      <DialogFooter class="bot-run-actions">
        <Button v-if="assistantSetting" type="button" variant="ghost" :disabled="busy"
          @click="showAssistantSetting()">返回运行设置</Button>
        <template v-else>
          <Button type="button" variant="ghost" :disabled="operation" @click="open = false">{{ canChange ? '取消' : '关闭' }}</Button>
          <Button v-if="canChange || operation" type="button"
            :disabled="locked || !canAdoptScope"
            @click="emit('saveScope')">{{ operation ? '正在采用…' : '采用设置' }}</Button>
        </template>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style>
.bot-run-dialog[data-slot="dialog-content"] {
  --bot-run-padding: 24px;
  width: min(calc(100% - 32px), 584px);
  max-width: none;
  max-height: calc(100dvh - 32px);
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 0;
  padding: 0;
  overflow: clip;
  border-radius: 14px;
  transform-origin: 50% 78%;
}

.bot-run-dialog[data-slot="dialog-content"][data-state="open"]::before { content: none; animation: none; }

.bot-run-dialog [data-slot="dialog-close"] {
  inset-block-start: 15px;
  inset-inline-end: 15px;
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  padding: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--color-muted-foreground);
  opacity: 1;
}

.bot-run-dialog [data-slot="dialog-close"]:hover { background: var(--color-accent); color: var(--color-foreground); }

.bot-run-dialog .bot-run-header {
  flex-direction: row;
  align-items: center;
  gap: 12px;
  padding: 18px calc(var(--bot-run-padding) + 34px) 18px var(--bot-run-padding);
  border-block-end: 1px solid var(--color-border);
  text-align: start;
}

.bot-run-header-icon {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  flex: none;
  color: var(--color-primary);
  border: 1px solid color-mix(in srgb, var(--color-primary) 18%, var(--color-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-primary) 8%, var(--color-background));
}

.bot-run-scroll {
  min-height: 0;
  block-size: var(--bot-run-scroll-height, auto);
  max-block-size: 100%;
  display: flex;
  flex-direction: column;
  gap: 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px var(--bot-run-padding) 20px;
}

.bot-run-scroll > * {
  flex: none;
}

.bot-run-home-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bot-run-home-card {
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--color-muted) 28%, var(--color-background));
  overflow: hidden;
}

.bot-run-home-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
}

.bot-run-home-icon {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  flex: none;
  border-radius: 7px;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 10%, var(--color-background));
}

.bot-run-home-perm {
  height: 22px;
  padding-inline: 8px;
  font-size: 11px;
  font-weight: 500;
}

.bot-run-home-caps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bot-run-home-cap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--color-border) 80%, transparent);
  background: var(--color-background);
  color: var(--color-muted-foreground);
  font-size: 11px;
  line-height: 1.4;
}

.bot-run-home-disclosure {
  border-block-start: 1px solid var(--color-border);
}

.bot-run-home-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 9px 14px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-muted-foreground);
  background: transparent;
  cursor: pointer;
  text-align: start;
  transition: color 130ms ease-out, background-color 130ms ease-out;
}

.bot-run-home-trigger:hover {
  color: var(--color-foreground);
  background: color-mix(in srgb, var(--color-accent) 60%, transparent);
}

.bot-run-home-trigger:focus-visible {
  outline: 2px solid var(--color-ring);
  outline-offset: -2px;
}

.bot-run-home-arrow {
  transition: rotate 160ms ease-out;
}

.bot-run-home-trigger[data-state="open"] .bot-run-home-arrow {
  rotate: 180deg;
}

.bot-run-home-members-wrap {
  border-block-start: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
  background: var(--color-background);
}

.bot-run-home-members {
  margin: 0;
  padding: 0;
  list-style: none;
}

.bot-run-home-member {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 14px;
}

.bot-run-home-member + .bot-run-home-member {
  border-block-start: 1px solid color-mix(in srgb, var(--color-border) 65%, transparent);
}

.bot-run-home-member-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bot-run-home-key {
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--color-muted) 70%, var(--color-background));
  color: var(--color-foreground);
  font-size: 11px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.bot-run-home-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bot-run-home-path {
  min-width: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--color-muted-foreground);
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.bot-run-member-status {
  height: 20px;
  padding-inline: 6px;
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
}

.bot-run-member-status[data-tone="ready"] {
  border-color: color-mix(in srgb, var(--color-primary) 35%, transparent);
  background: color-mix(in srgb, var(--color-primary) 8%, var(--color-background));
  color: var(--color-primary);
}

.bot-run-member-status[data-tone="available"] {
  border-color: var(--color-border);
  background: color-mix(in srgb, var(--color-muted) 45%, var(--color-background));
  color: var(--color-foreground);
}

.bot-run-member-status[data-tone="blocked"] {
  border-color: color-mix(in srgb, var(--color-destructive) 35%, transparent);
  color: var(--color-destructive);
}

.bot-run-project, .bot-run-access { display: grid; gap: 10px; }
.bot-run-project { grid-template-columns: 116px minmax(0, 1fr); align-items: start; }
.bot-run-project > .bot-run-section-label { min-height: 36px; align-self: start; }
.bot-run-project-select { min-height: 36px; }
.bot-run-section-label { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 650; }
.bot-run-section-label > svg { flex: none; color: var(--color-muted-foreground); }

.bot-run-access {
  border-block-start: 1px solid var(--color-border);
  padding-block-start: 16px;
}
.bot-run-access-heading { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px 12px; }
.bot-run-permissions {
  display: grid;
  gap: 0;
  overflow: clip;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-background);
}

.bot-run-permission {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  padding: 12px 14px;
  min-height: 56px;
  cursor: pointer;
}

.bot-run-permission-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-foreground);
}

.bot-run-permission-active {
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-primary) 12%, var(--color-background));
  color: var(--color-primary);
  font-size: 11px;
  font-weight: 500;
}

.bot-run-permission + .bot-run-permission { border-block-start: 1px solid var(--color-border); }
.bot-run-permission[data-locked="true"] { cursor: default; }
.bot-run-permission[data-exceeds="true"] { opacity: 0.55; }
.bot-run-permission:hover:not([data-locked="true"]) { background: color-mix(in srgb, var(--color-accent) 60%, var(--color-background)); }
.bot-run-permission[data-selected="true"],
.bot-run-permission[data-selected="true"]:hover {
  background: color-mix(in srgb, var(--color-primary) 7%, var(--color-background));
}
.bot-run-permission[data-selected="true"] .bot-run-permission-title { color: var(--color-primary); }
.bot-run-permission[data-selected="true"] [data-slot="radio-group-item"] { border-color: var(--color-primary); }
.bot-run-permission [data-slot="radio-group-indicator"] { animation: none; }
.bot-run-permission:focus-within { box-shadow: inset 0 0 0 1px var(--color-ring); }
.bot-run-permission[data-selected="true"]:focus-within { box-shadow: inset 0 0 0 1px var(--color-ring); }
.bot-run-limit { display: flex; gap: 7px; align-items: start; color: var(--color-muted-foreground); font-size: 12px; line-height: 1.5; }

.bot-run-details { border-block-start: 1px solid var(--color-border); }
.bot-run-details-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  gap: 12px;
  margin-block-start: 4px;
  padding: 7px 2px;
  cursor: pointer;
  border-radius: 6px;
  text-align: start;
}
.bot-run-details-trigger:hover { color: var(--color-primary); }
.bot-run-details-trigger:focus-visible { outline: 2px solid var(--color-ring); outline-offset: -2px; }
.bot-run-details-trigger[data-state="open"] .bot-run-details-arrow { rotate: 180deg; }
.bot-run-details-content { overflow: hidden; }
.bot-run-details-inner { display: grid; gap: 12px; padding: 6px 2px 0; }
.bot-run-facts { display: grid; grid-template-columns: minmax(65px, max-content) minmax(0, 1fr); gap: 8px 14px; font-size: 12px; }
.bot-run-facts dt { color: var(--color-muted-foreground); }
.bot-run-facts dd { margin: 0; overflow-wrap: anywhere; }
.bot-run-error { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.bot-run-dialog .bot-run-actions {
  flex-direction: row;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px var(--bot-run-padding);
  border-block-start: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-background) 75%, var(--color-muted));
}

@media (max-width: 540px) {
  .bot-run-dialog[data-slot="dialog-content"] { --bot-run-padding: 16px; }
  .bot-run-project { grid-template-columns: minmax(0, 1fr); }
  .bot-run-project > .bot-run-section-label { min-height: 0; }
  .bot-run-project-select, .bot-run-details-trigger, .bot-run-actions button { min-height: 44px; }
  .bot-run-dialog [data-slot="dialog-close"] { width: 44px; height: 44px; inset-block-start: 12px; inset-inline-end: 8px; }
}
@media (prefers-reduced-motion: no-preference) {
  .bot-run-dialog[data-slot="dialog-content"][data-state="open"] {
    animation: bot-run-entrance 225ms var(--workbench-motion-ease, cubic-bezier(.16, 1, .3, 1)) both;
  }
  .bot-run-dialog[data-slot="dialog-content"][data-state="open"] > * { animation: bot-run-show-content 145ms ease-out both; }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] {
    animation: bot-run-exit 125ms linear both;
    pointer-events: none;
  }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] > * { animation: bot-run-fade-content 88ms ease-out both; }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] :focus-visible,
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] .bot-run-permission:focus-within {
    outline: none;
    box-shadow: none;
  }
  .bot-run-permission { transition: background-color 130ms ease-out; }
  .bot-run-details-arrow { transition: rotate 160ms var(--workbench-motion-ease, ease-out); }
  .bot-run-details-content[data-state="open"] { animation: bot-run-details-in 160ms ease-out; }
  .bot-run-details-content[data-state="closed"] { animation: bot-run-fade-content 100ms ease-in; }
}

@keyframes bot-run-entrance {
  from { transform: translateY(9px) scale(.987); }
  to { transform: none; }
}
@keyframes bot-run-exit {
  70% { opacity: 1; transform: translateY(3px) scale(.997); }
  to { opacity: 0; transform: translateY(4px) scale(.995); }
}
@keyframes bot-run-show-content {
  from { opacity: .4; }
  to { opacity: 1; }
}
@keyframes bot-run-fade-content {
  to { opacity: 0; }
}
@keyframes bot-run-details-in {
  from { opacity: .35; }
  to { opacity: 1; }
}
</style>
