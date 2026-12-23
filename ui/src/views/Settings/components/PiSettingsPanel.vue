<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ApiError, dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  applyPiWebAccessSafeDefaults,
  cancelPiOpsJob,
  checkPiUpdates,
  getPiExtensionCatalog,
  getPiOpsJob,
  getPiOverview,
  installManagedPi,
  installPiExtension,
  installPiPreset,
  listPiOpsJobs,
  resolvePiMcpConflict,
  rollbackManagedPi,
  setPiBuiltinEnabled,
  setPiNetworkConfig,
  setPiPreferredSource,
  setPiWorkbenchSkip,
  uninstallPiExtension,
  updateManagedPi,
  updatePiExtension,
  updatePiWebAccessConfig,
  type PiExtensionCatalog,
  type PiOpsJobRecord,
  type PiPresetCatalogItem,
  type PiRuntimeOverview,
  type PiUpdatesCheckResult,
} from '@/services/workbench-pi'
import { PiInstallWizardDialog } from '@/features/pi-runtime'

const props = withDefaults(defineProps<{
  active?: boolean
}>(), {
  active: true,
})

const route = useRoute()
const router = useRouter()
const { sourceState } = useWorkbench()

const isStalled = computed(() => {
  const health = (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth
  return health?.status === 'stalled'
})
const isDsh = computed(() => dshWorkbenchView.value)
const isDshReadOnly = computed(() => dshReadOnlyView.value)
const canManage = computed(() => !isDsh.value && !isStalled.value)
const canRefresh = computed(() => !isDshReadOnly.value && !isStalled.value)

const loading = shallowRef(false)
const loadError = shallowRef('')
const notice = shallowRef('')
const actionError = shallowRef('')
const overview = shallowRef<PiRuntimeOverview | null>(null)
const catalog = shallowRef<PiExtensionCatalog | null>(null)
const updates = shallowRef<PiUpdatesCheckResult | null>(null)
const checkingUpdates = shallowRef(false)

const activeJob = shallowRef<PiOpsJobRecord | null>(null)
const cancelingJob = shallowRef(false)
const uncertainPending = shallowRef(false)
const extTab = shallowRef<'presets' | 'installed' | 'custom'>('presets')
const wizardOpen = shallowRef(false)

// Advanced network / offline state
const registryInput = shallowRef('')
const proxyInput = shallowRef('')
const offlineTarballInput = shallowRef('')
const savingNetwork = shallowRef(false)

// Custom install state
const customSourceType = shallowRef<'npm' | 'git' | 'local' | 'offline_tgz'>('npm')
const customSourceInput = shallowRef('')
const customRiskAck = shallowRef(false)

// Confirm dialogs
const piLifecycleDialog = ref<{ open: boolean; mode: 'update' | 'rollback' | 'install_managed' }>({
  open: false,
  mode: 'update',
})
const mcpInstallConfirm = ref<{ open: boolean; sourceType: 'curated' | 'npm'; source: string }>({
  open: false,
  sourceType: 'curated',
  source: 'pi-mcp-adapter',
})
const uninstallConfirm = ref<{ open: boolean; id: string; isMcpAdapter: boolean; restoreBuiltinMcp: boolean }>({
  open: false,
  id: '',
  isMcpAdapter: false,
  restoreBuiltinMcp: true,
})
const webAccessDialog = ref({
  open: false,
  saving: false,
  provider: 'auto',
  searxngUrl: '',
  workflow: 'none' as 'none' | 'auto-summary' | 'summary-review',
  autoOpenBrowser: false,
  allowBrowserCookies: false,
  githubCloneEnabled: false,
  videoEnabled: false,
})

const hasRunningOpsJob = computed(() => activeJob.value?.status === 'running')
const writesBlocked = computed(() => !canManage.value || hasRunningOpsJob.value || uncertainPending.value)

let pollTimer: ReturnType<typeof setInterval> | undefined
function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}
onScopeDispose(stopPolling)

async function loadAll(refresh = false) {
  loading.value = true
  loadError.value = ''
  try {
    const [ov, cat] = await Promise.all([
      getPiOverview(refresh && canRefresh.value),
      getPiExtensionCatalog(),
    ])
    overview.value = ov
    catalog.value = cat
    registryInput.value = ov.config.registry ?? ''
    proxyInput.value = ov.config.proxy ?? ''
    if (ov.activeJob) {
      activeJob.value = ov.activeJob
      if (ov.activeJob.status === 'running') startPolling()
    } else if (activeJob.value?.status === 'running') {
      await pollActiveJob()
    }
  } catch (cause) {
    loadError.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function pollActiveJob() {
  if (!activeJob.value) return
  try {
    const latest = await getPiOpsJob(activeJob.value.id)
    activeJob.value = latest
    if (latest.status !== 'running') {
      stopPolling()
      await loadAll(false)
    }
  } catch {
    // Keep polling on transient error
  }
}

function startPolling() {
  stopPolling()
  pollTimer = setInterval(() => {
    void pollActiveJob()
  }, 1200)
}

useRealtimeTopic(
  () => (props.active && hasRunningOpsJob.value ? 'job' : null),
  () => {
    void pollActiveJob()
  },
  { includeResync: true },
)

function trackJob(job: PiOpsJobRecord) {
  activeJob.value = job
  actionError.value = ''
  notice.value = ''
  if (job.status === 'running') startPolling()
  else void loadAll(false)
}

function handleWriteError(cause: unknown) {
  if (cause instanceof ApiError && (cause.status === 0 || cause.context.uncertain === true)) {
    uncertainPending.value = true
    actionError.value = '写操作在应答前中断，当前结果待核对。请点击「核对实际结果」确认状态后再操作。'
    return
  }
  actionError.value = errorMessage(cause)
}

async function reconcileUncertain() {
  actionError.value = ''
  try {
    const [jobsRes] = await Promise.all([listPiOpsJobs(), loadAll(true)])
    uncertainPending.value = false
    const running = jobsRes.items.find((j) => j.status === 'running') ?? jobsRes.items[0] ?? null
    if (running) {
      activeJob.value = running
      if (running.status === 'running') startPolling()
    }
    notice.value = '已核对最新服务端状态与作业记录。'
  } catch (cause) {
    actionError.value = errorMessage(cause)
  }
}

async function handleCheckUpdates() {
  if (!canManage.value || checkingUpdates.value) return
  checkingUpdates.value = true
  actionError.value = ''
  try {
    updates.value = await checkPiUpdates()
    notice.value = `已完成更新检查（源：${updates.value.registry}）。`
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    checkingUpdates.value = false
  }
}

async function handleCancelActiveJob() {
  if (!activeJob.value || cancelingJob.value) return
  cancelingJob.value = true
  try {
    activeJob.value = await cancelPiOpsJob(activeJob.value.id)
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    cancelingJob.value = false
  }
}

async function handleSwitchSource(target: 'external' | 'managed') {
  if (writesBlocked.value) return
  actionError.value = ''
  notice.value = ''
  try {
    await setPiPreferredSource(target)
    notice.value = target === 'external' ? '已切换为优先使用本机外部 Pi。' : '已切换为优先使用工作台受管 Pi。'
    await loadAll(true)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleSaveNetwork() {
  if (writesBlocked.value || savingNetwork.value) return
  savingNetwork.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await setPiNetworkConfig({
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    notice.value = '已保存镜像源与代理配置。'
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  } finally {
    savingNetwork.value = false
  }
}

async function handleInstallFromOfflineTarball() {
  if (writesBlocked.value || !offlineTarballInput.value.trim()) return
  actionError.value = ''
  try {
    const job = await installManagedPi({
      offlineTarballPath: offlineTarballInput.value.trim(),
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

function openPiLifecycleConfirm(mode: 'update' | 'rollback' | 'install_managed') {
  piLifecycleDialog.value.mode = mode
  piLifecycleDialog.value.open = true
}

async function confirmPiLifecycleAction() {
  if (writesBlocked.value || overview.value?.hasBlockingBotJobs) return
  piLifecycleDialog.value.open = false
  actionError.value = ''
  try {
    if (piLifecycleDialog.value.mode === 'rollback') {
      trackJob(await rollbackManagedPi())
    } else if (piLifecycleDialog.value.mode === 'update') {
      trackJob(await updateManagedPi({
        version: updates.value?.pi.updateAvailable ? updates.value.pi.latestVersion : null,
        registry: registryInput.value.trim() || null,
        proxy: proxyInput.value.trim() || null,
      }))
    } else {
      trackJob(await installManagedPi({
        registry: registryInput.value.trim() || null,
        proxy: proxyInput.value.trim() || null,
      }))
    }
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleToggleBuiltin(id: string, enabled: boolean) {
  if (writesBlocked.value) return
  actionError.value = ''
  notice.value = ''
  try {
    await setPiBuiltinEnabled(id, enabled)
    notice.value = `已${enabled ? '启用' : '停用'}内置能力 ${id}，并同步更新 ~/.pi/agent/settings.json。`
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleResolveMcpConflict() {
  if (writesBlocked.value) return
  actionError.value = ''
  try {
    await resolvePiMcpConflict()
    notice.value = '已停用原生 builtin:mcp，统一由 pi-mcp-adapter 接管 /mcp。'
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleInstallPreset(preset: PiPresetCatalogItem) {
  if (writesBlocked.value || preset.allInstalled || preset.blocked) return
  actionError.value = ''
  try {
    const job = await installPiPreset({
      presetId: preset.id,
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleInstallCurated(id: string) {
  if (writesBlocked.value) return
  actionError.value = ''
  const builtinMcpEnabled = overview.value?.extensions.builtins.find((b) => b.id === 'builtin:mcp')?.enabledInSharedSettings
  if (id === 'pi-mcp-adapter' && builtinMcpEnabled) {
    mcpInstallConfirm.value.sourceType = 'curated'
    mcpInstallConfirm.value.source = id
    mcpInstallConfirm.value.open = true
    return
  }
  try {
    const job = await installPiExtension({
      sourceType: 'curated',
      source: id,
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function confirmMcpAdapterInstall() {
  mcpInstallConfirm.value.open = false
  if (writesBlocked.value) return
  actionError.value = ''
  try {
    const job = await installPiExtension({
      sourceType: mcpInstallConfirm.value.sourceType,
      source: mcpInstallConfirm.value.source,
      riskAcknowledged: mcpInstallConfirm.value.sourceType === 'npm' ? true : undefined,
      confirmDisableBuiltinMcp: true,
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleCustomInstall() {
  if (writesBlocked.value || !customRiskAck.value || !customSourceInput.value.trim()) return
  actionError.value = ''
  const src = customSourceInput.value.trim()
  const builtinMcpEnabled = overview.value?.extensions.builtins.find((b) => b.id === 'builtin:mcp')?.enabledInSharedSettings
  if (customSourceType.value === 'npm' && /pi-mcp-adapter(?:@|$)/.test(src) && builtinMcpEnabled) {
    mcpInstallConfirm.value.sourceType = 'npm'
    mcpInstallConfirm.value.source = src
    mcpInstallConfirm.value.open = true
    return
  }
  try {
    const job = await installPiExtension({
      sourceType: customSourceType.value,
      source: src,
      riskAcknowledged: true,
      registry: registryInput.value.trim() || null,
      proxy: proxyInput.value.trim() || null,
    })
    customSourceInput.value = ''
    customRiskAck.value = false
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

function openUninstallConfirm(id: string) {
  uninstallConfirm.value.id = id
  uninstallConfirm.value.isMcpAdapter = id === 'pi-mcp-adapter'
  uninstallConfirm.value.restoreBuiltinMcp = true
  uninstallConfirm.value.open = true
}

async function confirmUninstall() {
  uninstallConfirm.value.open = false
  if (writesBlocked.value) return
  actionError.value = ''
  try {
    const job = await uninstallPiExtension({
      id: uninstallConfirm.value.id,
      restoreBuiltinMcp: uninstallConfirm.value.isMcpAdapter ? uninstallConfirm.value.restoreBuiltinMcp : false,
    })
    trackJob(job)
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleUpdateExtension(id?: string) {
  if (writesBlocked.value) return
  actionError.value = ''
  try {
    trackJob(await updatePiExtension(id ?? null))
  } catch (cause) {
    handleWriteError(cause)
  }
}

async function handleToggleWorkbenchSkip(id: string, skipped: boolean) {
  if (writesBlocked.value) return
  actionError.value = ''
  notice.value = ''
  try {
    await setPiWorkbenchSkip(id, skipped)
    notice.value = skipped
      ? `已将 ${id} 加入「工作台跳过名单」（仅影响后续工作台 Bot 轮次，不修改共享配置）。`
      : `已将 ${id} 移出「工作台跳过名单」。`
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  }
}

function openWebAccessDialog() {
  const cfg = overview.value?.extensions.webAccessConfig
  webAccessDialog.value.provider = cfg?.provider || 'auto'
  webAccessDialog.value.searxngUrl = cfg?.searxngUrl || ''
  webAccessDialog.value.workflow = (cfg?.workflow === 'auto-summary' || cfg?.workflow === 'summary-review') ? cfg.workflow : 'none'
  webAccessDialog.value.autoOpenBrowser = cfg?.autoOpenBrowser ?? false
  webAccessDialog.value.allowBrowserCookies = cfg?.allowBrowserCookies ?? false
  webAccessDialog.value.githubCloneEnabled = cfg?.githubCloneEnabled ?? false
  webAccessDialog.value.videoEnabled = cfg?.videoEnabled ?? false
  webAccessDialog.value.open = true
}

async function saveWebAccessDialog() {
  if (writesBlocked.value || webAccessDialog.value.saving) return
  webAccessDialog.value.saving = true
  actionError.value = ''
  try {
    await updatePiWebAccessConfig({
      provider: webAccessDialog.value.provider === 'auto' ? null : webAccessDialog.value.provider,
      searxngUrl: webAccessDialog.value.searxngUrl.trim() || null,
      workflow: webAccessDialog.value.workflow,
      autoOpenBrowser: webAccessDialog.value.autoOpenBrowser,
      allowBrowserCookies: webAccessDialog.value.allowBrowserCookies,
      githubCloneEnabled: webAccessDialog.value.githubCloneEnabled,
      videoEnabled: webAccessDialog.value.videoEnabled,
    })
    webAccessDialog.value.open = false
    notice.value = '已更新 pi-web-access 搜索与安全行为配置。'
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  } finally {
    webAccessDialog.value.saving = false
  }
}

async function handleApplyWebAccessSafeDefaults() {
  if (writesBlocked.value) return
  actionError.value = ''
  try {
    await applyPiWebAccessSafeDefaults()
    notice.value = '已为 pi-web-access 应用工作台安全默认值（禁用自动弹窗与浏览器 Cookie）。'
    await loadAll(false)
  } catch (cause) {
    handleWriteError(cause)
  }
}

const sourceBadgeLabel = computed(() => {
  const ov = overview.value
  if (!ov) return ''
  if (ov.installations.envOverride) return '环境变量指定'
  if (ov.status.versionCompatible === false && ov.status.executable) return '版本不兼容'
  switch (ov.installations.activeSource) {
    case 'external': return '本机外部复用'
    case 'managed': return '工作台受管'
    case 'env': return '环境变量指定'
    default: return '未安装'
  }
})

const customSourcePlaceholder = computed(() => {
  if (customSourceType.value === 'npm') return '例如 @org/pi-custom-ext'
  if (customSourceType.value === 'git') return '例如 https://github.com/org/pi-ext.git'
  return '/absolute/path/to/extension'
})

function extUpdateHint(id: string) {
  return updates.value?.extensions.find((e) => e.id === id) ?? null
}

function goToBots() {
  void router.push('/bots')
}

onMounted(() => {
  void loadAll(false)
  if (route.query.action === 'install' && canManage.value) {
    wizardOpen.value = true
  }
})

watch(
  () => [props.active, route.query.action] as const,
  ([isActive, action]) => {
    if (isActive && !overview.value && !loading.value) {
      void loadAll(false)
    }
    if (isActive && action === 'install' && canManage.value) {
      wizardOpen.value = true
    }
  },
)
</script>

<template>
  <div class="space-y-4">
    <!-- Top action bar & permission banners -->
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <div>
        <h2 class="text-base font-semibold">Pi 运行时与共享扩展</h2>
        <p class="text-xs text-muted-foreground">
          默认直跑模式（工作台受控三档权限），按需开启 OS 安全沙箱；与本机终端共享 ~/.pi/agent 扩展清单。
        </p>
      </div>
      <div class="platform-actions flex items-center gap-2 flex-wrap">
        <Button
          v-if="canManage"
          variant="outline"
          size="sm"
          :disabled="checkingUpdates || writesBlocked"
          @click="handleCheckUpdates"
        >
          <LoadingIndicator :active="checkingUpdates" />
          {{ checkingUpdates ? '检查更新中…' : '检查更新' }}
        </Button>
        <Button
          v-if="canManage"
          size="sm"
          :disabled="writesBlocked"
          @click="wizardOpen = true"
        >
          打开安装向导
        </Button>
        <Button
          v-if="canRefresh"
          variant="outline"
          size="sm"
          :disabled="loading"
          @click="loadAll(true)"
        >
          <LoadingIndicator :active="loading && !!overview" />
          {{ loading ? '诊断中…' : '重新诊断' }}
        </Button>
      </div>
    </div>

    <Alert v-if="isStalled" variant="destructive" role="alert">
      本机工作台服务异步 I/O 停滞（stalled），已禁用所有 Pi 与扩展写入及刷新探测，仅展示最后已知只读状态。请先核对在途作业并手动重启工作台服务。
    </Alert>
    <Alert v-else-if="isDsh" role="status">
      当前为 DSH 集成入口，Pi 与扩展安装及配置请在本机桌面或本机浏览器工作台完成。
      <template v-if="isDshReadOnly">（只读会话已自动隐藏所有本机绝对路径并禁用探测刷新）</template>
    </Alert>

    <Alert v-if="uncertainPending" variant="destructive" role="alert">
      <div class="flex items-center justify-between gap-3 flex-wrap">
        <span>{{ actionError || '上一次写操作结果待核对，已暂停同类后续写入。' }}</span>
        <Button size="sm" variant="outline" @click="reconcileUncertain">核对实际结果</Button>
      </div>
    </Alert>
    <Alert v-else-if="loadError || actionError" variant="destructive" role="alert">{{ loadError || actionError }}</Alert>
    <Alert v-if="notice" role="status">{{ notice }}</Alert>

    <!-- Active / recent ops job progress banner -->
    <Card v-if="activeJob" class="p-4 shadow-none space-y-3 border-primary/40">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="flex items-center gap-2">
          <LoadingIndicator v-if="activeJob.status === 'running'" active />
          <span class="font-medium text-sm">{{ activeJob.title }}</span>
          <Badge :variant="activeJob.status === 'completed' ? 'secondary' : activeJob.status === 'failed' ? 'destructive' : 'outline'">
            {{
              activeJob.status === 'running' ? '进行中' :
              activeJob.status === 'completed' ? '已完成' :
              activeJob.status === 'partial_success' ? '部分成功' :
              activeJob.status === 'canceled' ? '已取消' :
              activeJob.status === 'interrupted' ? '已中断' : '失败'
            }}
          </Badge>
        </div>
        <div class="flex items-center gap-2">
          <Button
            v-if="activeJob.status === 'running' && canManage"
            variant="destructive"
            size="sm"
            :disabled="cancelingJob || activeJob.cancelRequested"
            @click="handleCancelActiveJob"
          >
            {{ activeJob.cancelRequested ? '正在取消清理…' : '取消作业' }}
          </Button>
          <Button
            v-else
            variant="ghost"
            size="sm"
            @click="activeJob = null"
          >
            收起记录
          </Button>
        </div>
      </div>

      <div class="grid gap-1.5 sm:grid-cols-2">
        <div
          v-for="s in activeJob.steps"
          :key="s.id"
          class="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5 text-xs"
        >
          <span>{{ s.label }}<template v-if="s.detail"> · {{ s.detail }}</template></span>
          <Badge variant="outline" class="text-[10px]">
            {{ s.status === 'completed' ? '完成' : s.status === 'running' ? '进行中' : s.status === 'failed' ? '失败' : '待执行' }}
          </Badge>
        </div>
      </div>

      <p v-if="activeJob.error" class="text-xs text-destructive">{{ activeJob.error }}</p>

      <Collapsible :default-open="activeJob.status === 'running' || activeJob.status === 'failed'">
        <CollapsibleTrigger class="text-xs underline underline-offset-4 cursor-pointer">
          查看作业日志（{{ activeJob.logs.length }} 行）
        </CollapsibleTrigger>
        <CollapsibleContent class="pt-2">
          <pre class="rounded bg-muted p-2.5 text-xs max-h-44 overflow-auto whitespace-pre-wrap break-all">{{ activeJob.logs.join('\n') || '暂无日志' }}</pre>
        </CollapsibleContent>
      </Collapsible>
    </Card>

    <LoadingSkeleton v-if="loading && !overview" class="platform-section" variant="table" :rows="6" label="正在读取 Pi 与扩展状态" />

    <template v-else-if="overview">
      <!-- Block 1: Pi Runtime & Source Status -->
      <Card class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <div class="flex items-center gap-2 flex-wrap">
            <h3>1. Pi 运行时与来源状态</h3>
            <Badge variant="outline">{{ sourceBadgeLabel }}</Badge>
            <Badge v-if="overview.status.version" variant="secondary">v{{ overview.status.version }}</Badge>
            <Badge v-if="updates?.pi.updateAvailable && updates.pi.latestVersion" variant="secondary">
              可升级至 v{{ updates.pi.latestVersion }}
            </Badge>
          </div>
          <div v-if="canManage" class="flex items-center gap-2 flex-wrap">
            <Button
              v-if="!overview.status.executable || overview.status.versionCompatible === false"
              size="sm"
              :disabled="writesBlocked"
              @click="wizardOpen = true"
            >
              安装 Pi 与研发套件
            </Button>
            <template v-else-if="overview.installations.envOverride">
              <Badge variant="outline">已由 YSS_PI_EXECUTABLE 锁定来源</Badge>
            </template>
            <template v-else>
              <Button
                v-if="!overview.installations.managed"
                variant="outline"
                size="sm"
                :disabled="writesBlocked"
                @click="openPiLifecycleConfirm('install_managed')"
              >
                新建受管安装
              </Button>
              <template v-else>
                <Button
                  variant="outline"
                  size="sm"
                  :disabled="writesBlocked"
                  @click="openPiLifecycleConfirm('update')"
                >
                  升级受管 Pi
                </Button>
                <Button
                  v-if="overview.installations.activeSource === 'managed' && overview.installations.external?.compatible"
                  variant="outline"
                  size="sm"
                  :disabled="writesBlocked || overview.hasBlockingBotJobs"
                  @click="handleSwitchSource('external')"
                >
                  切换回外部 Pi
                </Button>
                <Button
                  v-if="overview.installations.activeSource === 'external'"
                  variant="outline"
                  size="sm"
                  :disabled="writesBlocked || overview.hasBlockingBotJobs"
                  @click="handleSwitchSource('managed')"
                >
                  切换至受管 Pi
                </Button>
                <Button
                  v-if="overview.installations.managed.previous"
                  variant="outline"
                  size="sm"
                  :disabled="writesBlocked"
                  @click="openPiLifecycleConfirm('rollback')"
                >
                  回滚至 v{{ overview.installations.managed.previous.version }}
                </Button>
              </template>
            </template>
          </div>
        </div>

        <Alert v-if="overview.hasBlockingBotJobs" class="mb-3" role="status">
          当前存在运行中、待答复、排队中或待核对的 Pi 作业；为避免中断在途进程，Pi 来源切换、升级回滚及扩展卸载/升级操作已临时锁定。
        </Alert>

        <div class="scroll-frame">
          <div class="table-scroll">
            <Table class="spec-table">
              <TableCaption class="sr-only">Pi 运行时三项就绪摘要</TableCaption>
              <TableBody>
                <TableRow>
                  <TableHead scope="row" class="w-44">可执行程序与配置目录</TableHead>
                  <TableCell>
                    <p v-if="overview.status.executable" class="path-text">{{ overview.status.executable }}</p>
                    <p v-else class="text-muted-foreground">
                      {{ isDshReadOnly ? (overview.installations.activeSource === 'none' ? '未安装' : '已就绪（本地路径已隐藏）') : '未检测到可用 Pi 可执行程序' }}
                    </p>
                    <p v-if="overview.installations.configDir" class="text-xs text-muted-foreground path-text">
                      共享配置目录：{{ overview.installations.configDir }}
                    </p>
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableHead scope="row">模型与凭证状态</TableHead>
                  <TableCell>
                    <div class="flex items-center gap-2 flex-wrap">
                      <Badge variant="outline" :class="{ 'warning-text': !overview.status.available }">
                        {{ overview.status.available ? '已就绪' : '待处理' }}
                      </Badge>
                      <span v-if="overview.status.model" class="text-sm font-mono">
                        {{ overview.status.model.provider }} / {{ overview.status.model.id }}
                      </span>
                    </div>
                    <p v-if="overview.status.message" class="text-xs text-muted-foreground mt-1">{{ overview.status.message }}</p>
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableHead scope="row">可选安全沙箱能力</TableHead>
                  <TableCell>
                    <div class="flex items-center gap-2 flex-wrap">
                      <Badge variant="outline">{{ overview.status.sandboxReady ? '支持按需开启' : '当前平台不可用' }}</Badge>
                      <span class="text-xs text-muted-foreground">默认直跑（工作台受控三档权限），仅在助手设置或会话运行设置中特别指定时启用 OS 安全沙箱。</span>
                    </div>
                    <p v-if="!overview.status.sandboxReady && overview.status.sandboxMessage" class="text-xs text-muted-foreground mt-1">
                      {{ overview.status.sandboxMessage }}
                    </p>
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableHead scope="row">默认运行策略</TableHead>
                  <TableCell>
                    <p class="text-sm">默认直跑 · 工作台受控文件工具（仅工作区 / 先询问 / 完全访问）</p>
                    <Collapsible class="mt-1.5">
                      <CollapsibleTrigger class="text-xs underline underline-offset-4 cursor-pointer">
                        查看权限分级联动与 OS 同权边界说明
                      </CollapsibleTrigger>
                      <CollapsibleContent class="pt-2 text-xs text-muted-foreground space-y-1">
                        <p>• 「独立范围」「仅工作区」「先询问」、Spec 交付、Mandate 及显式受限目录规则下，工作台自动跳过全部潜在写盘扩展与外部 MCP（如 pi-subagents、pi-background-tasks、@ian-pascoe/pi-lsp、builtin:mcp、pi-mcp-adapter、betterwright 及未知包）。</p>
                        <p>• 仅当会话选择「完全访问」且采用默认全目录时才放行潜在写盘扩展；被放行的写盘扩展与本机账号拥有同等 OS 权限。</p>
                        <p>• 开启「特别指定：启用安全沙箱隔离」后，工作台启用 OS 安全沙箱、切为空目录并关闭全部扩展与外部 MCP。</p>
                      </CollapsibleContent>
                    </Collapsible>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>

        <Collapsible v-if="canManage" class="mt-4 pt-3 border-t border-border">
          <CollapsibleTrigger class="text-sm font-medium underline underline-offset-4 cursor-pointer">
            高级网络与离线包设置（镜像源 / 代理 / 离线 .tgz）
          </CollapsibleTrigger>
          <CollapsibleContent class="pt-3 space-y-4">
            <div class="grid gap-3 sm:grid-cols-2">
              <Field class="gap-1.5">
                <FieldLabel for="pi-net-registry">npm 镜像源地址</FieldLabel>
                <Input
                  id="pi-net-registry"
                  v-model="registryInput"
                  placeholder="https://registry.npmmirror.com"
                  spellcheck="false"
                  autocapitalize="none"
                  :disabled="writesBlocked"
                />
              </Field>
              <Field class="gap-1.5">
                <FieldLabel for="pi-net-proxy">HTTP / HTTPS 代理地址</FieldLabel>
                <Input
                  id="pi-net-proxy"
                  v-model="proxyInput"
                  placeholder="http://127.0.0.1:7890"
                  spellcheck="false"
                  autocapitalize="none"
                  :disabled="writesBlocked"
                />
              </Field>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <Button size="sm" variant="outline" :disabled="writesBlocked || savingNetwork" @click="handleSaveNetwork">
                <LoadingIndicator :active="savingNetwork" />
                保存网络配置
              </Button>
              <span class="text-xs text-muted-foreground">禁止在 URL 中嵌入账号口令；工作台不存储亦不回显明文代理密码。</span>
            </div>

            <div class="pt-3 border-t border-border space-y-2">
              <Field class="gap-1.5">
                <FieldLabel for="pi-offline-tgz">从本地离线 .tgz 导入受管 Pi</FieldLabel>
                <div class="flex gap-2 flex-wrap">
                  <Input
                    id="pi-offline-tgz"
                    v-model="offlineTarballInput"
                    class="flex-1 min-w-[240px]"
                    :placeholder="overview?.recommendedVersion ? `/absolute/path/pi-coding-agent-${overview.recommendedVersion}.tgz` : '/absolute/path/pi-coding-agent.tgz'"
                    spellcheck="false"
                    autocapitalize="none"
                    :disabled="writesBlocked"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    :disabled="writesBlocked || !offlineTarballInput.trim()"
                    @click="handleInstallFromOfflineTarball"
                  >
                    离线导入安装
                  </Button>
                </div>
                <FieldDescription>安装前自动校验包名（@earendil-works/pi-coding-agent）、版本范围（1.x 稳定版<template v-if="overview?.minCompatibleVersion">，最低 {{ overview.minCompatibleVersion }}</template>）及四步握手，拒绝符号链接与工作台私有目录路径。</FieldDescription>
              </Field>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <!-- Block 2: Pi Native Builtins -->
      <Card v-if="overview" class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <h3>2. Pi 原生内置能力</h3>
          <span class="text-xs text-muted-foreground">同步写入共享 ~/.pi/agent/settings.json</span>
        </div>

        <Alert v-if="overview.extensions.mcpConflict" variant="destructive" class="mb-3" role="alert">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span>检测到终端配置同时启用了 <code>pi-mcp-adapter</code> 与原生 <code>builtin:mcp</code>，可能导致 <code>/mcp</code> 命令冲突。</span>
            <Button v-if="canManage" size="sm" variant="outline" :disabled="writesBlocked" @click="handleResolveMcpConflict">
              一键停用内置 MCP 由适配器接管
            </Button>
          </div>
        </Alert>

        <div class="scroll-frame">
          <div class="table-scroll">
            <Table class="spec-table">
              <TableCaption class="sr-only">Pi 原生内置能力列表</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">内置能力</TableHead>
                  <TableHead scope="col">说明与边界</TableHead>
                  <TableHead scope="col">状态</TableHead>
                  <TableHead v-if="canManage" scope="col">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="item in overview.extensions.builtins" :key="item.id">
                  <TableHead scope="row" class="font-mono text-xs">{{ item.id }}</TableHead>
                  <TableCell>
                    <div class="text-sm">{{ catalog?.builtins.find((b) => b.id === item.id)?.description ?? item.label }}</div>
                    <p v-if="item.id === 'builtin:mcp'" class="text-xs text-muted-foreground mt-0.5">
                      归入外部 MCP 类别：在非「完全访问」、显式受限目录或 Spec 交付/Mandate 轮次中自动跳过。
                    </p>
                  </TableCell>
                  <TableCell>
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <Badge v-if="item.id === 'builtin:mcp' && overview.extensions.mcpControlledByAdapter" variant="secondary">
                        已由 pi-mcp-adapter 接管
                      </Badge>
                      <Badge v-else :variant="item.enabledInSharedSettings ? 'secondary' : 'outline'">
                        {{ item.enabledInSharedSettings ? '已启用' : '已停用' }}
                      </Badge>
                    </div>
                  </TableCell>
                  <TableCell v-if="canManage">
                    <Button
                      size="sm"
                      variant="outline"
                      :disabled="writesBlocked || (item.id === 'builtin:mcp' && overview.extensions.mcpControlledByAdapter && !item.enabledInSharedSettings)"
                      @click="handleToggleBuiltin(item.id, !item.enabledInSharedSettings)"
                    >
                      {{ item.enabledInSharedSettings ? '停用' : '启用' }}
                    </Button>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
        <p class="text-xs text-muted-foreground mt-2">
          注：<code>{{ overview.unmanagedBuiltins.join('、') }}</code> 沿用用户共享配置现状，本期不接管开关。
        </p>
      </Card>

      <!-- Block 3: Shared Extensions -->
      <Card v-if="overview" class="platform-section block gap-0 py-0 shadow-none">
        <div class="section-heading">
          <h3>3. 共享扩展管理（同步 ~/.pi/agent）</h3>
          <Button
            v-if="canManage && overview.extensions.packages.length > 0"
            variant="outline"
            size="sm"
            :disabled="writesBlocked || overview.hasBlockingBotJobs"
            @click="handleUpdateExtension()"
          >
            全部更新
          </Button>
        </div>

        <Alert class="mb-3" role="status">
          与本机终端共享 <code>~/.pi/agent</code> 扩展清单；在非「完全访问」档位、显式受限目录以及 Spec 交付 / Mandate 轮次中，工作台会自动跳过全部潜在写盘扩展与外部 MCP。
        </Alert>

        <Tabs :model-value="extTab" activation-mode="manual" @update:model-value="(v) => { if (v === 'presets' || v === 'installed' || v === 'custom') extTab = v }">
          <TabsList v-scroll-edges.tabs class="segmented-tabs scroll-fade-x mb-3" moving-indicator aria-label="扩展管理">
            <TabsTrigger value="presets">角色预设与推荐目录</TabsTrigger>
            <TabsTrigger value="installed">
              已安装扩展（{{ overview.extensions.packages.length + overview.extensions.localScripts.length }}）
            </TabsTrigger>
            <TabsTrigger v-if="canManage" value="custom">+ 自定义安装</TabsTrigger>
          </TabsList>

          <!-- Sub-tab 1: Presets & Curated Catalog -->
          <TabsContent value="presets" class="space-y-4">
            <div class="grid gap-3 md:grid-cols-2">
              <div
                v-for="preset in catalog?.presets ?? []"
                :key="preset.id"
                class="rounded-lg border border-border p-4 flex flex-col justify-between gap-3"
              >
                <div class="space-y-1.5">
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <div class="flex items-center gap-1.5 flex-wrap">
                      <span class="font-medium text-sm">{{ preset.label }}</span>
                      <Badge v-if="preset.recommended" variant="secondary">推荐</Badge>
                    </div>
                    <span class="text-xs text-muted-foreground">{{ preset.estimatedTimeHint }}</span>
                  </div>
                  <p class="text-xs text-muted-foreground">{{ preset.subtitle }}</p>
                  <div v-if="preset.extensions.length" class="flex flex-wrap gap-1 pt-1">
                    <Badge v-for="ext in preset.extensions" :key="ext" variant="outline" class="text-[11px] font-mono">
                      {{ ext }}
                    </Badge>
                  </div>
                  <div v-if="preset.blockingReasons.length" class="text-xs text-destructive space-y-0.5 pt-1">
                    <p v-for="r in preset.blockingReasons" :key="r">{{ r }}</p>
                  </div>
                  <div v-else-if="preset.warnings.length" class="text-xs text-amber-600 dark:text-amber-400 space-y-0.5 pt-1">
                    <p v-for="w in preset.warnings" :key="w">{{ w }}</p>
                  </div>
                </div>

                <div v-if="canManage" class="flex justify-end">
                  <Button
                    size="sm"
                    :variant="preset.allInstalled ? 'outline' : 'default'"
                    :disabled="writesBlocked || preset.allInstalled || preset.blocked"
                    @click="handleInstallPreset(preset)"
                  >
                    {{
                      preset.allInstalled ? '已全部安装' :
                      preset.installedCount > 0 ? `一键补装差异项（${preset.missingExtensions.length} 个）` :
                      '安装此套件'
                    }}
                  </Button>
                </div>
              </div>
            </div>

            <div class="space-y-2">
              <h4 class="text-sm font-medium">单项推荐扩展目录</h4>
              <div class="scroll-frame">
                <div class="table-scroll">
                  <Table class="spec-table">
                    <TableCaption class="sr-only">推荐扩展清单</TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">扩展</TableHead>
                        <TableHead scope="col">适用范围与安全分级</TableHead>
                        <TableHead scope="col">说明</TableHead>
                        <TableHead v-if="canManage" scope="col">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow v-for="item in catalog?.curated ?? []" :key="item.id">
                        <TableHead scope="row" class="font-mono text-xs whitespace-nowrap">
                          {{ item.id }}
                          <div v-if="item.installedVersion" class="text-[11px] text-muted-foreground font-normal">
                            v{{ item.installedVersion }}
                          </div>
                        </TableHead>
                        <TableCell>
                          <div class="flex flex-wrap gap-1">
                            <Badge variant="outline" class="text-[11px]">
                              {{ item.compatibility === 'workbench_and_terminal' ? '工作台 + 终端' : '仅终端 TUI' }}
                            </Badge>
                            <Badge variant="outline" class="text-[11px]">
                              {{ item.safetyClass === 'readonly' ? '只读/编排' : '潜在写盘·完全访问可用' }}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell class="text-xs">
                          <p>{{ item.description }}</p>
                          <p v-if="item.conflictsWith?.length" class="text-muted-foreground mt-0.5">
                            互斥提示：与 {{ item.conflictsWith.join('、') }} 互斥
                          </p>
                        </TableCell>
                        <TableCell v-if="canManage">
                          <Badge v-if="item.installed" variant="secondary">已安装</Badge>
                          <Button
                            v-else
                            size="sm"
                            variant="outline"
                            :disabled="writesBlocked || (item.prerequisite?.blocking && !overview.prerequisites.bun.meetsMin)"
                            @click="handleInstallCurated(item.id)"
                          >
                            安装
                          </Button>
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </div>
            </div>
          </TabsContent>

          <!-- Sub-tab 2: Installed Extensions & Local Scripts -->
          <TabsContent value="installed" class="space-y-4">
            <Alert v-if="overview.extensions.webAccessConfig.popupRisk" variant="destructive" role="alert">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="text-xs space-y-0.5">
                  <p class="font-medium">检测到终端预装的 pi-web-access 存在外部浏览器弹窗或 Cookie 读取配置</p>
                  <p>{{ overview.extensions.webAccessConfig.popupRiskReason }}（工作台运行期已自动非侵入式抑制弹窗；如需同步固化安全配置可点击右侧按钮）</p>
                </div>
                <Button v-if="canManage" size="sm" variant="outline" :disabled="writesBlocked" @click="handleApplyWebAccessSafeDefaults">
                  一键应用工作台安全默认值
                </Button>
              </div>
            </Alert>

            <div class="space-y-2">
              <h4 class="text-sm font-medium">已安装扩展包（{{ overview.extensions.packages.length }}）</h4>
              <p v-if="overview.extensions.packages.length === 0" class="text-xs text-muted-foreground py-2">
                当前共享配置目录尚未通过包管理器安装任何扩展，可切换到「角色预设与推荐目录」一键安装。
              </p>
              <div v-else class="scroll-frame">
                <div class="table-scroll">
                  <Table class="spec-table">
                    <TableCaption class="sr-only">已安装共享扩展包</TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">扩展包</TableHead>
                        <TableHead scope="col">分级与范围</TableHead>
                        <TableHead scope="col">工作台跳过</TableHead>
                        <TableHead v-if="canManage" scope="col">管理</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow v-for="pkg in overview.extensions.packages" :key="pkg.id">
                        <TableHead scope="row" class="font-mono text-xs">
                          <div class="flex items-center gap-1.5 flex-wrap">
                            <span>{{ pkg.id }}</span>
                            <Badge v-if="pkg.version" variant="outline" class="text-[10px]">v{{ pkg.version }}</Badge>
                            <Badge v-if="extUpdateHint(pkg.id)?.updateAvailable" variant="secondary" class="text-[10px]">
                              可更新 v{{ extUpdateHint(pkg.id)?.latestVersion }}
                            </Badge>
                          </div>
                          <div class="text-[11px] text-muted-foreground font-normal path-text">{{ pkg.source }}</div>
                        </TableHead>
                        <TableCell>
                          <div class="flex flex-wrap gap-1">
                            <Badge variant="outline" class="text-[11px]">
                              {{
                                pkg.compatibility === 'workbench_and_terminal' ? '工作台 + 终端' :
                                pkg.compatibility === 'terminal_tui_only' ? '仅终端 TUI' : '未知扩展'
                              }}
                            </Badge>
                            <Badge variant="outline" class="text-[11px]">
                              {{
                                pkg.safetyClass === 'readonly' ? '只读/编排' :
                                pkg.safetyClass === 'potential_write' ? '潜在写盘' : '未知·保守拦截'
                              }}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div class="flex items-center gap-2">
                            <Checkbox
                              :id="`skip-pkg-${pkg.id}`"
                              :model-value="pkg.skippedByWorkbench"
                              :disabled="writesBlocked"
                              @update:model-value="(val) => handleToggleWorkbenchSkip(pkg.id, val === true)"
                            />
                            <label :for="`skip-pkg-${pkg.id}`" class="text-xs text-muted-foreground cursor-pointer">
                              {{ pkg.skippedByWorkbench ? '工作台轮次已跳过' : '随权限加载' }}
                            </label>
                          </div>
                        </TableCell>
                        <TableCell v-if="canManage">
                          <div class="flex items-center gap-1.5 flex-wrap">
                            <Button
                              v-if="pkg.configurable"
                              size="sm"
                              variant="outline"
                              :disabled="writesBlocked"
                              @click="openWebAccessDialog"
                            >
                              配置搜索源
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              :disabled="writesBlocked || overview.hasBlockingBotJobs"
                              @click="handleUpdateExtension(pkg.id)"
                            >
                              更新
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              :disabled="writesBlocked || overview.hasBlockingBotJobs"
                              @click="openUninstallConfirm(pkg.id)"
                            >
                              卸载
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </div>
            </div>

            <div class="space-y-2 pt-2 border-t border-border">
              <h4 class="text-sm font-medium">本地宿主脚本（只读保护，{{ overview.extensions.localScripts.length }}）</h4>
              <p v-if="overview.extensions.localScripts.length === 0" class="text-xs text-muted-foreground">
                未发现手工放入 <code>~/.pi/agent/extensions/</code> 的本地脚本。
              </p>
              <div v-else class="scroll-frame">
                <div class="table-scroll">
                  <Table class="spec-table">
                    <TableCaption class="sr-only">本地宿主脚本（只读保护）</TableCaption>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">脚本</TableHead>
                        <TableHead scope="col">策略说明</TableHead>
                        <TableHead scope="col">工作台跳过</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow v-for="script in overview.extensions.localScripts" :key="script.id">
                        <TableHead scope="row" class="font-mono text-xs">
                          <div class="flex items-center gap-1.5 flex-wrap">
                            <span>{{ script.label }}</span>
                            <Badge variant="outline" class="text-[10px]">只读保护 · 不支持删除</Badge>
                          </div>
                          <div class="text-[11px] text-muted-foreground font-normal path-text">{{ script.source }}</div>
                        </TableHead>
                        <TableCell class="text-xs text-muted-foreground">
                          按未知扩展保守策略处理：非完全访问自动跳过、完全访问默认加载；若仅用于终端请开启「工作台跳过」。
                        </TableCell>
                        <TableCell>
                          <div class="flex items-center gap-2">
                            <Checkbox
                              :id="`skip-local-${script.id}`"
                              :model-value="script.skippedByWorkbench"
                              :disabled="writesBlocked"
                              @update:model-value="(val) => handleToggleWorkbenchSkip(script.id, val === true)"
                            />
                            <label :for="`skip-local-${script.id}`" class="text-xs text-muted-foreground cursor-pointer">
                              {{ script.skippedByWorkbench ? '工作台已跳过' : '遵循权限策略' }}
                            </label>
                          </div>
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </div>
            </div>
          </TabsContent>

          <!-- Sub-tab 3: Custom Install -->
          <TabsContent v-if="canManage" value="custom" class="space-y-4">
            <form class="form-stack max-w-xl" @submit.prevent="handleCustomInstall">
              <Field class="gap-1.5">
                <FieldLabel>安装来源类型</FieldLabel>
                <Select v-model="customSourceType">
                  <SelectTrigger>
                    <SelectValue placeholder="选择来源类型" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="npm">npm 包名（例如 pi-web-access 或 @scope/pkg）</SelectItem>
                    <SelectItem value="git">Git 仓库 URL（git:... 或 https://...）</SelectItem>
                    <SelectItem value="local">本地目录 / 文件绝对路径</SelectItem>
                    <SelectItem value="offline_tgz">本地离线 .tgz 归档绝对路径</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <Field class="gap-1.5">
                <FieldLabel for="custom-ext-source">来源地址或路径</FieldLabel>
                <Input
                  id="custom-ext-source"
                  v-model="customSourceInput"
                  :placeholder="customSourcePlaceholder"
                  spellcheck="false"
                  autocapitalize="none"
                  :disabled="writesBlocked"
                />
                <FieldDescription>
                  本地与离线源拒绝符号链接穿越及工作台私有数据目录内路径；npm 安装默认禁用未授权安装脚本。
                </FieldDescription>
              </Field>

              <div class="flex items-start gap-2.5 rounded-md border border-border p-3">
                <Checkbox
                  id="custom-ext-risk-ack"
                  :model-value="customRiskAck"
                  :disabled="writesBlocked"
                  @update:model-value="(val) => { customRiskAck = val === true }"
                />
                <label for="custom-ext-risk-ack" class="text-xs leading-relaxed cursor-pointer">
                  我已知晓：自定义第三方扩展安装至共享 <code>~/.pi/agent</code> 后与本机账号拥有同等 OS 权限；在非「完全访问」档位、显式受限目录以及 Spec 交付 / Mandate 轮次中，工作台将默认自动跳过未知扩展。
                </label>
              </div>

              <div class="form-actions">
                <Button type="submit" :disabled="writesBlocked || !customRiskAck || !customSourceInput.trim()">
                  安装自定义扩展
                </Button>
              </div>
            </form>
          </TabsContent>
        </Tabs>
      </Card>
    </template>

    <!-- Install Wizard Dialog -->
    <PiInstallWizardDialog
      v-model:open="wizardOpen"
      :initial-overview="overview"
      :initial-catalog="catalog"
      @completed="loadAll(true)"
      @go-to-bots="goToBots"
    />

    <!-- Managed Pi Install / Update / Rollback Confirm Dialog -->
    <Dialog v-model:open="piLifecycleDialog.open">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {{
              piLifecycleDialog.mode === 'rollback' ? '确认回滚受管 Pi' :
              piLifecycleDialog.mode === 'update' ? '确认升级受管 Pi' : '确认安装工作台受管 Pi'
            }}
          </DialogTitle>
          <DialogDescription>
            切换前将完成四步握手核验并保留 ~/.pi/agent 中的凭证、模型与扩展；原子切换前会再次核查是否存在在途 Pi 作业。
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-2 text-xs">
          <p><strong>当前版本：</strong>{{ overview?.status.version ?? '未安装' }}</p>
          <p v-if="piLifecycleDialog.mode === 'rollback' && overview?.installations.managed?.previous">
            <strong>目标回滚版本：</strong>v{{ overview.installations.managed.previous.version }}
          </p>
          <p v-else>
            <strong>目标版本：</strong>{{ updates?.pi.updateAvailable && updates.pi.latestVersion ? `v${updates.pi.latestVersion}` : overview?.recommendedVersion ? `推荐基线（v${overview.recommendedVersion}）` : '工作台推荐版本' }}
          </p>
          <p v-if="overview?.status.executable" class="path-text"><strong>当前路径：</strong>{{ overview.status.executable }}</p>
          <Alert v-if="overview?.hasBlockingBotJobs" variant="destructive">
            当前存在运行中、待答复、排队中或待核对的 Pi 作业，暂不能执行切换。请等待作业结束或先停止后重试。
          </Alert>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="piLifecycleDialog.open = false">取消</Button>
          <Button :disabled="writesBlocked || overview?.hasBlockingBotJobs" @click="confirmPiLifecycleAction">
            确认执行
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- pi-mcp-adapter Mutual Exclusion Install Confirm Dialog -->
    <Dialog v-model:open="mcpInstallConfirm.open">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>确认安装 pi-mcp-adapter（接管 /mcp）</DialogTitle>
          <DialogDescription>
            安装后将在共享 ~/.pi/agent/settings.json 中停用 Pi 原生内置 builtin:mcp，改由 pi-mcp-adapter 统一接管 /mcp；后续卸载时可一键恢复 builtin:mcp。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="mcpInstallConfirm.open = false">取消</Button>
          <Button @click="confirmMcpAdapterInstall">确认并安装</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Uninstall Extension Confirm Dialog -->
    <Dialog v-model:open="uninstallConfirm.open">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>确认卸载扩展 {{ uninstallConfirm.id }}</DialogTitle>
          <DialogDescription>
            将从共享 ~/.pi/agent 移除该扩展包，工作台与终端均同步生效。
          </DialogDescription>
        </DialogHeader>
        <div v-if="uninstallConfirm.isMcpAdapter" class="flex items-center gap-2 py-2">
          <Checkbox
            id="restore-builtin-mcp"
            :model-value="uninstallConfirm.restoreBuiltinMcp"
            @update:model-value="(val) => { uninstallConfirm.restoreBuiltinMcp = val === true }"
          />
          <label for="restore-builtin-mcp" class="text-xs cursor-pointer">卸载后恢复启用 Pi 原生内置 builtin:mcp</label>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="uninstallConfirm.open = false">取消</Button>
          <Button variant="destructive" @click="confirmUninstall">确认卸载</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- pi-web-access Config Dialog -->
    <Dialog v-model:open="webAccessDialog.open">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>配置 pi-web-access 搜索与安全行为</DialogTitle>
          <DialogDescription>
            仅保存非敏感行为配置至 ~/.pi/agent/web-search.json；需要 API Key 的搜索提供方请通过本机环境变量配置，工作台绝不收集或存储密钥。
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-3 py-1">
          <Field class="gap-1.5">
            <FieldLabel>搜索提供方</FieldLabel>
            <Select v-model="webAccessDialog.provider">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">自动选择（默认）</SelectItem>
                <SelectItem value="searxng">内网 / 自建 SearXNG</SelectItem>
                <SelectItem value="exa">Exa（需本机环境变量）</SelectItem>
                <SelectItem value="tavily">Tavily（需本机环境变量）</SelectItem>
                <SelectItem value="brave">Brave（需本机环境变量）</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field class="gap-1.5">
            <FieldLabel for="wa-searxng">内网 SearXNG 地址（可选）</FieldLabel>
            <Input
              id="wa-searxng"
              v-model="webAccessDialog.searxngUrl"
              placeholder="http://searxng.internal:8080"
              spellcheck="false"
              autocapitalize="none"
            />
          </Field>
          <Field class="gap-1.5">
            <FieldLabel>检索摘要工作流</FieldLabel>
            <Select v-model="webAccessDialog.workflow">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">直接返回正文（推荐，无弹窗）</SelectItem>
                <SelectItem value="auto-summary">自动摘要（无弹窗）</SelectItem>
                <SelectItem value="summary-review">弹窗审核页（工作台轮次将自动抑制）</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div class="space-y-2 pt-1 border-t border-border">
            <p class="text-xs font-medium text-muted-foreground">高影响行为开关（默认全部关闭）</p>
            <label class="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox :model-value="webAccessDialog.autoOpenBrowser" @update:model-value="(v) => { webAccessDialog.autoOpenBrowser = v === true }" />
              <span>允许自动打开外部浏览器（风险：可能在后台拉起本机桌面浏览器窗口）</span>
            </label>
            <label class="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox :model-value="webAccessDialog.allowBrowserCookies" @update:model-value="(v) => { webAccessDialog.allowBrowserCookies = v === true }" />
              <span>允许读取本机浏览器 Cookie（隐私风险：会访问当前用户浏览器已登录态）</span>
            </label>
            <label class="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox :model-value="webAccessDialog.githubCloneEnabled" @update:model-value="(v) => { webAccessDialog.githubCloneEnabled = v === true }" />
              <span>允许本地克隆 GitHub 仓库（磁盘风险：将向本机临时盘写入外部仓库文件）</span>
            </label>
            <label class="flex items-start gap-2 text-xs cursor-pointer">
              <Checkbox :model-value="webAccessDialog.videoEnabled" @update:model-value="(v) => { webAccessDialog.videoEnabled = v === true }" />
              <span>允许本地视频分析（磁盘与资源风险：会在本机临时盘下载并转码媒体文件）</span>
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="webAccessDialog.open = false">取消</Button>
          <Button :disabled="webAccessDialog.saving" @click="saveWebAccessDialog">
            <LoadingIndicator :active="webAccessDialog.saving" />
            保存配置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
