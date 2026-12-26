<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  cancelPiOpsJob,
  getPiExtensionCatalog,
  getPiOpsJob,
  getPiOverview,
  installPiPreset,
  listPiOpsJobs,
  startPiWizard,
  type PiExtensionCatalog,
  type PiOpsJobRecord,
  type PiPresetId,
  type PiRuntimeOverview,
} from '@/services/workbench-pi'

const props = withDefaults(defineProps<{
  open: boolean
  initialOverview?: PiRuntimeOverview | null
  initialCatalog?: PiExtensionCatalog | null
}>(), {
  initialOverview: null,
  initialCatalog: null,
})

const emit = defineEmits<{
  'update:open': [value: boolean]
  completed: []
  'go-to-bots': []
}>()

const step = shallowRef<1 | 2 | 3>(1)
const loadingInit = shallowRef(false)
const initError = shallowRef('')
const overview = shallowRef<PiRuntimeOverview | null>(null)
const catalog = shallowRef<PiExtensionCatalog | null>(null)

// Step 1 state
const sourceChoice = shallowRef<'reuse_external' | 'managed'>('managed')
const registryInput = shallowRef('')
const proxyInput = shallowRef('')
const offlineTarballInput = shallowRef('')
const step1Error = shallowRef('')

// Step 2 state
const selectedPresetId = shallowRef<PiPresetId>('code-engineering')
const customSelection = ref<string[]>([])
const customSelectionTouched = shallowRef(false)
const lspExclusionHint = shallowRef('')

// Step 3 state
const submitting = shallowRef(false)
const activeJob = shallowRef<PiOpsJobRecord | null>(null)
const actionError = shallowRef('')
const uncertainPending = shallowRef(false)
const canceling = shallowRef(false)
const verifyingCredentials = shallowRef(false)
const postCheckOverview = shallowRef<PiRuntimeOverview | null>(null)

let pollTimer: ReturnType<typeof setInterval> | undefined

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}
onScopeDispose(stopPolling)

const jobRunning = computed(() => activeJob.value?.status === 'running')
const lockClose = computed(() => submitting.value || jobRunning.value || uncertainPending.value)

const hasCompatibleExternal = computed(() => Boolean(overview.value?.installations.external?.compatible))
const externalSummary = computed(() => overview.value?.installations.external ?? null)
const envOverrideActive = computed(() => Boolean(overview.value?.installations.envOverride))

const selectedPreset = computed(() =>
  catalog.value?.presets.find((item) => item.id === selectedPresetId.value) ?? null
)

const activeExtensionIds = computed(() => {
  if (customSelectionTouched.value) return customSelection.value
  return selectedPreset.value?.extensions ?? []
})

const bunMissingBlock = computed(() => {
  if (!activeExtensionIds.value.includes('betterwright')) return false
  return !(catalog.value?.prerequisites.bun.meetsMin ?? overview.value?.prerequisites.bun.meetsMin ?? false)
})

const lspSoftWarning = computed(() => {
  const needsLsp = activeExtensionIds.value.includes('@ian-pascoe/pi-lsp') || activeExtensionIds.value.includes('pi-lens')
  if (!needsLsp) return ''
  const servers = catalog.value?.prerequisites.lspServers ?? overview.value?.prerequisites.lspServers ?? []
  const ready = servers.filter((s) => s.available)
  if (ready.length === 0) {
    return '未检测到常用语言服务器，安装后请按项目语言补装对应 LSP（如 typescript-language-server / jdtls / pyright），当前可继续安装。'
  }
  return `已检测到 ${ready.length} 项语言服务器：${ready.map((s) => s.name).join('、')}。`
})

const failedPackageIds = computed(() =>
  (activeJob.value?.packageOutcomes ?? [])
    .filter((item) => item.status === 'failed')
    .map((item) => item.id)
)

const credentialsReady = computed(() => {
  const status = postCheckOverview.value?.status ?? overview.value?.status
  return Boolean(status?.available && status?.credentialsReady !== false)
})

function validateStep1Inputs(): boolean {
  step1Error.value = ''
  const checkUrl = (raw: string, label: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return true
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        step1Error.value = `${label}仅支持 http:// 或 https:// 地址。`
        return false
      }
      if (parsed.username || parsed.password) {
        step1Error.value = `${label}不能包含明文口令，请改用不含凭据的地址或系统环境变量。`
        return false
      }
      return true
    } catch {
      step1Error.value = `${label}格式无效。`
      return false
    }
  }
  if (!checkUrl(registryInput.value, '镜像源地址')) return false
  if (!checkUrl(proxyInput.value, '代理地址')) return false
  const tgz = offlineTarballInput.value.trim()
  if (sourceChoice.value === 'managed' && tgz) {
    if (!tgz.startsWith('/') && !/^[A-Za-z]:\\/.test(tgz)) {
      step1Error.value = '离线包路径必须为本机绝对路径（例如 /path/to/pi-coding-agent.tgz）。'
      return false
    }
    if (!/\.(?:tgz|tar\.gz)$/i.test(tgz)) {
      step1Error.value = '离线包需为 .tgz 或 .tar.gz 归档文件。'
      return false
    }
  }
  return true
}

function goStep2() {
  if (!validateStep1Inputs()) return
  step.value = 2
}

function selectPreset(id: PiPresetId) {
  selectedPresetId.value = id
  const found = catalog.value?.presets.find((item) => item.id === id)
  customSelection.value = [...(found?.extensions ?? [])]
  customSelectionTouched.value = false
  lspExclusionHint.value = ''
}

function toggleExtensionSelection(id: string, checked: boolean) {
  customSelectionTouched.value = true
  lspExclusionHint.value = ''
  const next = new Set(customSelection.value)
  if (checked) {
    next.add(id)
    if (id === 'pi-lens' && next.has('@ian-pascoe/pi-lsp')) {
      next.delete('@ian-pascoe/pi-lsp')
      lspExclusionHint.value = '已自动取消勾选 @ian-pascoe/pi-lsp：pi-lens 与其同为 LSP 扩展，避免重复注册冲突。'
    } else if (id === '@ian-pascoe/pi-lsp' && next.has('pi-lens')) {
      next.delete('pi-lens')
      lspExclusionHint.value = '已自动取消勾选 pi-lens：与 @ian-pascoe/pi-lsp 同为 LSP 扩展，建议二选一。'
    }
  } else {
    next.delete(id)
  }
  customSelection.value = [...next]
}

async function refreshJobState() {
  if (!activeJob.value) return
  try {
    const latest = await getPiOpsJob(activeJob.value.id)
    activeJob.value = latest
    if (latest.status !== 'running') {
      stopPolling()
      await refreshPostCheck()
      emit('completed')
    }
  } catch {
    // Keep polling on transient read hiccups.
  }
}

function startPolling() {
  stopPolling()
  pollTimer = setInterval(() => {
    void refreshJobState()
  }, 1200)
}

useRealtimeTopic(
  () => (props.open && activeJob.value?.status === 'running' ? 'job' : null),
  () => {
    void refreshJobState()
  },
  { includeResync: true },
)

async function refreshPostCheck() {
  verifyingCredentials.value = true
  try {
    postCheckOverview.value = await getPiOverview(true)
    overview.value = postCheckOverview.value
  } catch {
    // Best-effort refresh; user can click manual re-verify.
  } finally {
    verifyingCredentials.value = false
  }
}

async function startInstall() {
  if (submitting.value || bunMissingBlock.value || uncertainPending.value) return
  actionError.value = ''
  submitting.value = true
  step.value = 3
  try {
    const installManaged = !envOverrideActive.value && sourceChoice.value === 'managed'
    const job = await startPiWizard({
      installManagedPi: installManaged,
      offlineTarballPath: installManaged && offlineTarballInput.value.trim() ? offlineTarballInput.value.trim() : null,
      presetId: selectedPresetId.value,
      extensions: [...activeExtensionIds.value],
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    activeJob.value = job
    if (job.status === 'running') startPolling()
    else {
      await refreshPostCheck()
      emit('completed')
    }
  } catch (cause) {
    if (cause instanceof ApiError && (cause.status === 0 || cause.context.uncertain === true)) {
      uncertainPending.value = true
      actionError.value = '请求在应答前中断，当前结果待核对。请先核对服务端作业状态，切勿重复发起安装。'
    } else {
      actionError.value = errorMessage(cause)
    }
  } finally {
    submitting.value = false
  }
}

async function retryFailedExtensions() {
  if (submitting.value || uncertainPending.value || failedPackageIds.value.length === 0) return
  actionError.value = ''
  submitting.value = true
  try {
    const job = await installPiPreset({
      presetId: selectedPresetId.value,
      extensions: [...failedPackageIds.value],
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    activeJob.value = job
    if (job.status === 'running') startPolling()
    else {
      await refreshPostCheck()
      emit('completed')
    }
  } catch (cause) {
    if (cause instanceof ApiError && (cause.status === 0 || cause.context.uncertain === true)) {
      uncertainPending.value = true
      actionError.value = '重试请求在应答前中断，请先核对实际结果。'
    } else {
      actionError.value = errorMessage(cause)
    }
  } finally {
    submitting.value = false
  }
}

async function reconcileUncertain() {
  actionError.value = ''
  try {
    const [jobsRes, latestOverview] = await Promise.all([listPiOpsJobs(), getPiOverview(true)])
    overview.value = latestOverview
    postCheckOverview.value = latestOverview
    uncertainPending.value = false
    const running = jobsRes.items.find((j) => j.status === 'running') ?? jobsRes.items[0] ?? null
    if (running) {
      activeJob.value = running
      if (running.status === 'running') startPolling()
      else emit('completed')
    }
  } catch (cause) {
    actionError.value = errorMessage(cause)
  }
}

async function requestCancel() {
  if (!activeJob.value || canceling.value) return
  canceling.value = true
  try {
    activeJob.value = await cancelPiOpsJob(activeJob.value.id)
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    canceling.value = false
  }
}

async function initializeWizard() {
  loadingInit.value = true
  initError.value = ''
  actionError.value = ''
  step1Error.value = ''
  uncertainPending.value = false
  postCheckOverview.value = null
  try {
    const [ov, cat] = await Promise.all([
      props.initialOverview ? Promise.resolve(props.initialOverview) : getPiOverview(false),
      props.initialCatalog ? Promise.resolve(props.initialCatalog) : getPiExtensionCatalog(),
    ])
    overview.value = ov
    catalog.value = cat
    registryInput.value = ov.config.registry ?? ''
    proxyInput.value = ov.config.proxy ?? ''
    offlineTarballInput.value = ''

    // Resume an in-progress ops job if one is already running
    if (ov.activeJob && ov.activeJob.status === 'running') {
      activeJob.value = ov.activeJob
      step.value = 3
      startPolling()
      return
    }

    activeJob.value = null
    step.value = 1
    sourceChoice.value = ov.installations.external?.compatible ? 'reuse_external' : 'managed'
    const defaultPreset = cat.presets.find((p) => p.recommended) ?? cat.presets.find((p) => p.id === 'code-engineering')
    selectedPresetId.value = defaultPreset?.id ?? 'code-engineering'
    customSelection.value = [...(defaultPreset?.extensions ?? [])]
    customSelectionTouched.value = false
    lspExclusionHint.value = ''
  } catch (cause) {
    initError.value = errorMessage(cause)
  } finally {
    loadingInit.value = false
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void initializeWizard()
    } else {
      stopPolling()
    }
  },
  { immediate: true },
)

function handleOpenChange(next: boolean) {
  if (!next && lockClose.value) return
  emit('update:open', next)
}

function stepBadgeText(status: string): string {
  switch (status) {
    case 'completed': return '已完成'
    case 'running': return '进行中'
    case 'failed': return '失败'
    case 'skipped': return '已跳过'
    default: return '待执行'
  }
}

const curatedSelectable = computed(() =>
  (catalog.value?.curated ?? []).filter((item) => item.id !== 'pi-mcp-adapter')
)
</script>

<template>
  <Dialog :open="open" @update:open="handleOpenChange">
    <DialogContent
      class="sm:max-w-2xl h-[680px] max-h-[88dvh] flex flex-col gap-0 p-0 overflow-hidden"
      :show-close-button="!lockClose"
      @interact-outside="(e) => lockClose && e.preventDefault()"
      @escape-key-down="(e) => lockClose && e.preventDefault()"
    >
      <DialogHeader class="px-6 pt-6 pb-4 border-b border-border">
        <DialogTitle>Pi 与研发套件安装向导</DialogTitle>
        <DialogDescription>
          步骤 {{ step }} / 3 ·
          {{ step === 1 ? '选择 Pi 来源与网络' : step === 2 ? '选择研发角色预设套件' : '执行安装、握手核验与凭证检查' }}
        </DialogDescription>
      </DialogHeader>

      <div class="flex-1 overflow-y-auto overscroll-contain px-6 py-4 space-y-4">
        <Alert v-if="initError" variant="destructive" role="alert">{{ initError }}</Alert>
        <div v-else-if="loadingInit" class="py-8 flex items-center gap-2 text-sm text-muted-foreground">
          <LoadingIndicator active />
          正在探测本机 Pi 环境与前置依赖…
        </div>

        <!-- Step 1: Pi Source & Network -->
        <template v-else-if="step === 1">
          <Alert v-if="envOverrideActive" role="status">
            当前环境通过 <code>YSS_PI_EXECUTABLE</code> 指定了 Pi 可执行路径，本向导将直接复用该 Pi 并继续安装共享扩展套件。
          </Alert>

          <div v-else class="space-y-3">
            <RadioGroup v-model="sourceChoice" aria-label="Pi 运行时来源">
              <label
                v-if="hasCompatibleExternal && externalSummary"
                class="flex items-start gap-3 rounded-lg border p-3.5 cursor-pointer"
                :class="sourceChoice === 'reuse_external' ? 'border-primary bg-accent/30' : 'border-border'"
              >
                <RadioGroupItem value="reuse_external" class="mt-0.5" />
                <div class="space-y-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-medium text-sm">复用本机 Pi {{ externalSummary.version }}</span>
                    <Badge variant="secondary">推荐 · 已有兼容版本</Badge>
                  </div>
                  <p class="text-xs text-muted-foreground path-text">{{ externalSummary.executable }}</p>
                  <p class="text-xs text-muted-foreground">直接复用现有兼容 Pi，跳过本体下载，下一步仅安装共享扩展套件。</p>
                </div>
              </label>

              <label
                class="flex items-start gap-3 rounded-lg border p-3.5 cursor-pointer"
                :class="sourceChoice === 'managed' ? 'border-primary bg-accent/30' : 'border-border'"
              >
                <RadioGroupItem value="managed" class="mt-0.5" />
                <div class="space-y-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-medium text-sm">
                      {{ hasCompatibleExternal ? '改用工作台受管安装（推荐基线版本）' : '安装工作台受管 Pi（当前推荐基线版本）' }}
                    </span>
                    <Badge v-if="!hasCompatibleExternal" variant="secondary">推荐</Badge>
                  </div>
                  <p class="text-xs text-muted-foreground">
                    隔离安装至工作台私有工具目录，通过四步握手核验后原子激活；完整共享 ~/.pi/agent 凭证、模型与扩展，支持一键回滚。
                  </p>
                  <p v-if="externalSummary && !externalSummary.compatible" class="text-xs text-amber-600 dark:text-amber-400">
                    检测到本机外部 Pi（{{ externalSummary.version ?? '版本未知' }}）不在工作台支持的版本范围内，建议安装工作台受管版本。
                  </p>
                </div>
              </label>
            </RadioGroup>
          </div>

          <Collapsible :default-open="Boolean(registryInput || proxyInput)">
            <CollapsibleTrigger class="text-sm font-medium underline underline-offset-4 cursor-pointer">
              网络与离线选项（内网镜像源 / 代理 / 离线 .tgz）
            </CollapsibleTrigger>
            <CollapsibleContent class="pt-3 space-y-3">
              <Field class="gap-1.5">
                <FieldLabel for="wizard-registry">npm 镜像源地址（可选）</FieldLabel>
                <Input
                  id="wizard-registry"
                  v-model="registryInput"
                  placeholder="https://registry.npmmirror.com"
                  spellcheck="false"
                  autocapitalize="none"
                />
                <FieldDescription>内网或弱网环境可指定企业私有镜像源；留空使用默认官方源。</FieldDescription>
              </Field>
              <Field class="gap-1.5">
                <FieldLabel for="wizard-proxy">HTTP / HTTPS 代理地址（可选）</FieldLabel>
                <Input
                  id="wizard-proxy"
                  v-model="proxyInput"
                  placeholder="http://127.0.0.1:7890"
                  spellcheck="false"
                  autocapitalize="none"
                />
                <FieldDescription>请勿在 URL 中填写账号口令，含口令的代理地址会被拒绝保存。</FieldDescription>
              </Field>
              <Field v-if="sourceChoice === 'managed' && !envOverrideActive" class="gap-1.5">
                <FieldLabel for="wizard-offline">离线 Pi 归档路径（可选，高级）</FieldLabel>
                <Input
                  id="wizard-offline"
                  v-model="offlineTarballInput"
                  :placeholder="overview?.recommendedVersion ? `/absolute/path/pi-coding-agent-${overview.recommendedVersion}.tgz` : '/absolute/path/pi-coding-agent.tgz'"
                  spellcheck="false"
                  autocapitalize="none"
                />
                <FieldDescription>无外网环境可提供预打包的 @earendil-works/pi-coding-agent 归档文件，安装前会核验包名与版本。</FieldDescription>
              </Field>
            </CollapsibleContent>
          </Collapsible>

          <Alert v-if="step1Error" variant="destructive" role="alert">{{ step1Error }}</Alert>
        </template>

        <!-- Step 2: Role Preset Suites -->
        <template v-else-if="step === 2">
          <p class="text-xs text-muted-foreground">
            扩展将安装至本机共享配置目录（~/.pi/agent），与终端 Pi 共用；工作台在非「完全访问」及 Spec 交付/Mandate 轮次中会自动跳过潜在写盘扩展。
          </p>

          <div class="grid gap-3">
            <button
              v-for="preset in catalog?.presets ?? []"
              :key="preset.id"
              type="button"
              class="text-left rounded-lg border p-3.5 transition-colors"
              :class="selectedPresetId === preset.id ? 'border-primary bg-accent/30' : 'border-border hover:bg-accent/15'"
              @click="selectPreset(preset.id)"
            >
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="font-medium text-sm">{{ preset.label }}</span>
                  <Badge v-if="preset.recommended" variant="secondary">推荐</Badge>
                  <Badge v-if="preset.allInstalled" variant="outline">已全部安装</Badge>
                </div>
                <span class="text-xs text-muted-foreground">预计耗时：{{ preset.estimatedTimeHint }}</span>
              </div>
              <p class="text-xs text-muted-foreground mt-1">{{ preset.subtitle }}</p>
              <div v-if="preset.extensions.length" class="flex flex-wrap gap-1.5 mt-2">
                <Badge v-for="ext in preset.extensions" :key="ext" variant="outline" class="text-[11px]">
                  {{ ext }}
                </Badge>
              </div>
              <div v-if="preset.blockingReasons.length" class="mt-2 text-xs text-destructive space-y-1">
                <p v-for="reason in preset.blockingReasons" :key="reason">{{ reason }}</p>
              </div>
              <div v-else-if="preset.warnings.length" class="mt-2 text-xs text-amber-600 dark:text-amber-400 space-y-1">
                <p v-for="warn in preset.warnings" :key="warn">{{ warn }}</p>
              </div>
            </button>
          </div>

          <Alert v-if="bunMissingBlock" variant="destructive" role="alert">
            <code>betterwright</code> 缺少运行环境。{{ catalog?.curated.find(item => item.id === 'betterwright')?.prerequisite?.guidance }}
            也可切换套件或在下方取消勾选。
          </Alert>
          <Alert v-else-if="lspSoftWarning" role="status">
            {{ lspSoftWarning }}
          </Alert>
          <Alert v-if="lspExclusionHint" role="status">
            {{ lspExclusionHint }}
          </Alert>

          <Collapsible>
            <CollapsibleTrigger class="text-sm font-medium underline underline-offset-4 cursor-pointer">
              自定义勾选明细（当前已选 {{ activeExtensionIds.length }} 项）
            </CollapsibleTrigger>
            <CollapsibleContent class="pt-3 space-y-2">
              <p class="text-xs text-muted-foreground">
                注：安装 <code>pi-web-access</code> 时工作台会自动写入安全默认项（禁用自动拉起外部浏览器、禁用读取本机 Cookie、默认无弹窗工作流）。
              </p>
              <div
                v-for="item in curatedSelectable"
                :key="item.id"
                class="flex items-start gap-2.5 rounded-md border border-border p-2.5"
              >
                <Checkbox
                  :id="`wizard-ext-${item.id}`"
                  :model-value="activeExtensionIds.includes(item.id)"
                  @update:model-value="(val) => toggleExtensionSelection(item.id, val === true)"
                />
                <label :for="`wizard-ext-${item.id}`" class="text-xs space-y-0.5 cursor-pointer flex-1">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-medium text-foreground">{{ item.id }}</span>
                    <Badge variant="outline" class="text-[10px]">
                      {{ item.compatibility === 'workbench_and_terminal' ? '工作台 + 终端' : '仅终端 TUI' }}
                    </Badge>
                    <Badge variant="outline" class="text-[10px]">
                      {{ item.safetyClass === 'readonly' ? '只读/编排' : '潜在写盘·完全访问可用' }}
                    </Badge>
                    <Badge v-if="item.installed" variant="secondary" class="text-[10px]">已安装</Badge>
                  </div>
                  <p class="text-muted-foreground">{{ item.description }}</p>
                </label>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </template>

        <!-- Step 3: Live Progress, Verification & Credentials -->
        <template v-else>
          <Alert v-if="uncertainPending" variant="destructive" role="alert">
            <div class="space-y-2">
              <p>{{ actionError || '写操作结果待核对，已锁定重复提交。' }}</p>
              <Button size="sm" variant="outline" @click="reconcileUncertain">核对实际结果</Button>
            </div>
          </Alert>
          <Alert v-else-if="actionError" variant="destructive" role="alert">{{ actionError }}</Alert>

          <div v-if="activeJob" class="space-y-4">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2">
                <LoadingIndicator v-if="jobRunning" active />
                <span class="font-medium text-sm">{{ activeJob.title }}</span>
              </div>
              <Badge :variant="activeJob.status === 'completed' ? 'secondary' : activeJob.status === 'failed' ? 'destructive' : 'outline'">
                {{
                  activeJob.status === 'running' ? '执行中' :
                  activeJob.status === 'completed' ? '已完成' :
                  activeJob.status === 'partial_success' ? '部分成功' :
                  activeJob.status === 'canceled' ? '已取消' :
                  activeJob.status === 'interrupted' ? '已中断' : '失败'
                }}
              </Badge>
            </div>

            <div class="space-y-2">
              <div
                v-for="s in activeJob.steps"
                :key="s.id"
                class="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs"
              >
                <div class="space-y-0.5">
                  <div class="font-medium">{{ s.label }}</div>
                  <div v-if="s.detail" class="text-muted-foreground">{{ s.detail }}</div>
                </div>
                <Badge variant="outline">{{ stepBadgeText(s.status) }}</Badge>
              </div>
            </div>

            <div v-if="activeJob.packageOutcomes.length" class="space-y-1.5">
              <h4 class="text-xs font-medium text-muted-foreground">扩展安装明细</h4>
              <div
                v-for="pkg in activeJob.packageOutcomes"
                :key="pkg.id"
                class="flex items-center justify-between gap-2 text-xs rounded border border-border px-3 py-1.5"
              >
                <span class="font-mono">{{ pkg.id }}</span>
                <span :class="pkg.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'">
                  {{ pkg.status === 'installed' ? '已安装' : pkg.status === 'skipped' ? '已存在跳过' : `失败：${pkg.message ?? ''}` }}
                </span>
              </div>
            </div>

            <Alert v-if="activeJob.piActivatedVersion && activeJob.status !== 'completed'" role="status">
              工作台受管 Pi {{ activeJob.piActivatedVersion }} 已通过四步核验并激活保留，后续可随时增量补装失败或跳过的扩展。
            </Alert>

            <Alert v-if="activeJob.error && activeJob.status !== 'completed'" variant="destructive">
              {{ activeJob.error }}
            </Alert>

            <Alert v-if="activeJob.status === 'completed' || activeJob.status === 'partial_success'" role="status">
              <div v-if="credentialsReady" class="space-y-1">
                <p class="font-medium">Pi 运行时与模型凭证已就绪。</p>
                <p class="text-xs text-muted-foreground">当前采用默认直跑模式（工作台受控三档权限），可立即返回 Bot 工作区开始使用。</p>
              </div>
              <div v-else class="space-y-2">
                <p class="font-medium">Pi 本体已就绪，尚需登录模型提供方凭证。</p>
                <p class="text-xs text-muted-foreground">
                  请在本机终端运行 <code>pi</code> 并执行 <code>/login</code>（或配置对应厂商 API Key 环境变量），完成后点击下方按钮重新核对。
                </p>
                <Button size="sm" variant="outline" :disabled="verifyingCredentials" @click="refreshPostCheck">
                  <LoadingIndicator :active="verifyingCredentials" />
                  {{ verifyingCredentials ? '正在核对…' : '完成后重新核对' }}
                </Button>
              </div>
            </Alert>

            <Collapsible :default-open="activeJob.status === 'failed' || activeJob.status === 'partial_success'">
              <CollapsibleTrigger class="text-xs font-medium underline underline-offset-4 cursor-pointer">
                查看实时安装日志（{{ activeJob.logs.length }} 行）
              </CollapsibleTrigger>
              <CollapsibleContent class="pt-2">
                <pre class="rounded-md bg-muted p-3 text-xs max-h-48 overflow-auto whitespace-pre-wrap break-all">{{ activeJob.logs.join('\n') || '暂无日志输出' }}</pre>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </template>
      </div>

      <DialogFooter class="px-6 py-4 border-t border-border flex items-center justify-between gap-2 sm:justify-between">
        <div class="flex items-center gap-2">
          <Button v-if="step === 2" variant="outline" @click="step = 1">上一步</Button>
          <Button
            v-if="step === 3 && jobRunning"
            variant="destructive"
            :disabled="canceling || activeJob?.cancelRequested"
            @click="requestCancel"
          >
            {{ activeJob?.cancelRequested ? '正在安全取消并清理…' : '取消安装' }}
          </Button>
          <Button
            v-if="step === 3 && activeJob?.status === 'partial_success' && failedPackageIds.length > 0"
            variant="outline"
            :disabled="submitting"
            @click="retryFailedExtensions"
          >
            仅重试失败项（{{ failedPackageIds.length }}）
          </Button>
        </div>

        <div class="flex items-center gap-2">
          <Button v-if="!lockClose && step < 3" variant="ghost" @click="handleOpenChange(false)">取消</Button>
          <Button v-if="step === 1" :disabled="loadingInit || Boolean(initError)" @click="goStep2">下一步</Button>
          <Button
            v-if="step === 2"
            :disabled="bunMissingBlock || submitting"
            @click="startInstall"
          >
            开始安装
          </Button>
          <template v-if="step === 3 && !lockClose">
            <Button variant="outline" @click="handleOpenChange(false)">
              {{ activeJob?.status === 'partial_success' ? '先使用已就绪部分' : '关闭' }}
            </Button>
            <Button v-if="credentialsReady" @click="emit('go-to-bots'); handleOpenChange(false)">
              完成并前往 Bot
            </Button>
          </template>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
