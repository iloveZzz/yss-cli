<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { CheckCircle2, ExternalLink, Monitor, MousePointer2, Sparkles } from '@lucide/vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { canOpenExtensions, needsDriver } from '@/features/desktop-extensions'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  canGuideCuaPermissions,
  clearCuaIsolatedProfile,
  controlDesktopEmbeddedCua,
  getCuaRuntimeStatus,
  hasDesktopCuaPermissionGuide,
  onDesktopCuaStatusChanged,
  openDesktopCuaPermissionGuide,
  requestCuaPermissionGrant,
  restartEmbeddedCuaDaemon,
  setCuaHandoffTimeout,
  setCuaHostingMode,
  type GuiHostingMode,
  type GuiLeaseHolderSummary,
  type GuiPermissionKind,
  type GuiRuntimeStatus,
} from '@/services/workbench-cua'
import CuaPermissionGuideDialog from './CuaPermissionGuideDialog.vue'
import { byteLabel } from '../schemas/system'

const props = defineProps<{ active: boolean }>()

const { sourceState } = useWorkbench()
const stalled = computed(() => (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled')
const canManage = computed(() => !dshWorkbenchView.value && !stalled.value)

const status = shallowRef<GuiRuntimeStatus | null>(null)
const loading = shallowRef(false)
const busy = shallowRef(false)
const grantingPermission = shallowRef<GuiPermissionKind | 'guide' | null>(null)
const awaitingRecheck = shallowRef(false)
const browserGuideOpen = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const handoffTimeoutDraft = shallowRef<number | string>(10)
const lastLoadedHandoffTimeout = shallowRef<number | null>(null)
const nowMs = shallowRef(Date.now())
const handoffTimeoutError = shallowRef('')
const handoffTimeoutNotice = shallowRef('')
let handoffCountdownTimer: ReturnType<typeof setInterval> | undefined

const activeProfileLeaseMap = computed(() => {
  const map = new Map<string, GuiLeaseHolderSummary>()
  for (const lease of status.value?.activeLeases ?? []) {
    if (lease.leaseKind === 'isolated_named' && lease.profileKey) {
      map.set(lease.profileKey, lease)
    }
  }
  return map
})

const hasActiveHandoffLease = computed(() =>
  Boolean(
    props.active &&
    (status.value?.activeLeases ?? []).some(l => l.waitingApproval && l.waitingReason === 'handoff' && l.handoffExpiresAt),
  ),
)

function stopHandoffTimer() {
  if (handoffCountdownTimer) {
    clearInterval(handoffCountdownTimer)
    handoffCountdownTimer = undefined
  }
}

watch(hasActiveHandoffLease, (running) => {
  stopHandoffTimer()
  if (running) {
    nowMs.value = Date.now()
    handoffCountdownTimer = setInterval(() => {
      nowMs.value = Date.now()
    }, 1000)
  }
}, { immediate: true })

function formatLeaseStatusBadge(lease: GuiLeaseHolderSummary): string {
  if (!lease.waitingApproval) return '执行中'
  if (lease.waitingReason !== 'handoff') return '等待审批（持续持锁）'
  if (lease.handoffExpiresAt) {
    const end = Date.parse(lease.handoffExpiresAt)
    if (Number.isFinite(end)) {
      const remainSec = Math.ceil((end - nowMs.value) / 1000)
      if (remainSec <= 0) return '等待人工接管 · 即将超时释放…'
      const mm = String(Math.floor(remainSec / 60)).padStart(2, '0')
      const ss = String(remainSec % 60).padStart(2, '0')
      return `等待人工接管 · 剩余 ${mm}:${ss}`
    }
  }
  return '等待人工接管（持续持锁）'
}
let abortCtrl: AbortController | undefined
let unsubscribeDesktopStatus: (() => void) | undefined
let lastAutoCheckAt = 0

const isMac = computed(() => (status.value?.platform ?? '') === 'darwin')
const screenRecordingGranted = computed(() => status.value?.permissions.screenRecording === 'granted')
const accessibilityGranted = computed(() => status.value?.permissions.accessibility === 'granted')
const allPermissionsGranted = computed(() => screenRecordingGranted.value && accessibilityGranted.value)

const canGuide = computed(() => canManage.value && canGuideCuaPermissions(status.value))
const fallbackMode = computed(() => status.value?.preferredMode === 'embedded' && !status.value.embeddedAvailable)
const modeLabel = computed(() => status.value?.activeMode === 'standalone' ? '本机独立模式'
  : status.value?.activeMode === 'embedded' ? '桌面嵌入模式' : '驱动不可用')
const diagnostics = computed(() => status.value?.issues.filter(issue =>
  !issue.code.startsWith('TCC_') && !['EMBEDDED_ADHOC_SIGNATURE', 'EMBEDDED_UNAVAILABLE', 'EMBEDDED_DESKTOP_ONLY'].includes(issue.code),
) ?? [])

const permissionRows = computed(() => [
  {
    key: 'screen_recording' as const,
    title: '屏幕录制',
    description: '让 YSSBot 看到应用窗口。',
    state: status.value?.permissions.screenRecording ?? 'unknown',
    granted: screenRecordingGranted.value,
    icon: Monitor,
  },
  {
    key: 'accessibility' as const,
    title: '辅助功能',
    description: '让 YSSBot 点击和输入。',
    state: status.value?.permissions.accessibility ?? 'unknown',
    granted: accessibilityGranted.value,
    icon: MousePointer2,
  },
])

async function load(refresh = false) {
  if (refresh && (dshReadOnlyView.value || stalled.value)) return
  abortCtrl?.abort()
  const request = new AbortController()
  abortCtrl = request
  loading.value = true
  error.value = ''
  try {
    const next = await getCuaRuntimeStatus(refresh, request.signal)
    if (request.signal.aborted) return
    status.value = next
    const serverTimeout = next.handoffTimeoutMinutes ?? 10
    if (lastLoadedHandoffTimeout.value === null || String(handoffTimeoutDraft.value).trim() === String(lastLoadedHandoffTimeout.value)) {
      handoffTimeoutDraft.value = serverTimeout
    }
    lastLoadedHandoffTimeout.value = serverTimeout
    if (awaitingRecheck.value && allPermissionsGranted.value) {
      awaitingRecheck.value = false
      notice.value = ''
    }
  } catch (cause) {
    if (!request.signal.aborted) {
      status.value = null
      notice.value = ''
      error.value = errorMessage(cause)
    }
  } finally {
    if (request === abortCtrl) loading.value = false
  }
}

function handleWindowReturn() {
  if (!props.active || document.visibilityState === 'hidden') return
  if (dshReadOnlyView.value || stalled.value || loading.value) return
  if (browserGuideOpen.value || busy.value || grantingPermission.value) return
  const now = Date.now()
  if (now - lastAutoCheckAt < 1200) return
  lastAutoCheckAt = now
  void load(true)
}

onMounted(() => {
  window.addEventListener('focus', handleWindowReturn)
  document.addEventListener('visibilitychange', handleWindowReturn)
  unsubscribeDesktopStatus = onDesktopCuaStatusChanged(() => {
    if (props.active && !dshReadOnlyView.value && !stalled.value && !busy.value && !browserGuideOpen.value) {
      void load(false)
    }
  })
})

watch(() => props.active, (active) => {
  if (active) void load(!dshReadOnlyView.value && !stalled.value)
}, { immediate: true })

onBeforeUnmount(() => {
  stopHandoffTimer()
  abortCtrl?.abort()
  unsubscribeDesktopStatus?.()
  window.removeEventListener('focus', handleWindowReturn)
  document.removeEventListener('visibilitychange', handleWindowReturn)
})

async function grantPermission(permission: GuiPermissionKind, launchGuide = false, openOnlySettings = false) {
  if (!canGuide.value || busy.value || grantingPermission.value || loading.value) return
  const expectedAppPath = status.value?.permissionOwnerAppPath
  if (!expectedAppPath) return
  grantingPermission.value = launchGuide ? 'guide' : permission
  error.value = ''
  notice.value = ''
  try {
    if (!launchGuide && !openOnlySettings) {
      awaitingRecheck.value = true
      if (hasDesktopCuaPermissionGuide()) {
        const res = await openDesktopCuaPermissionGuide(permission, expectedAppPath)
        if (!res?.ok) throw new Error(res?.error || '无法打开权限引导。')
      } else {
        browserGuideOpen.value = true
      }
      return
    }

    const res = await requestCuaPermissionGrant(permission, { launchGuide, openOnlySettings, expectedAppPath })
    status.value = res.status
    if (res.actionTaken === 'opened_system_settings' || res.actionTaken === 'launched_driver_guide') {
      awaitingRecheck.value = true
    }
    notice.value = res.message
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    grantingPermission.value = null
  }
}

async function launchStandaloneGuide() {
  const target: GuiPermissionKind = screenRecordingGranted.value ? 'accessibility' : 'screen_recording'
  await grantPermission(target, true)
}

async function saveHandoffTimeout() {
  if (!canManage.value || busy.value) return
  handoffTimeoutError.value = ''
  handoffTimeoutNotice.value = ''
  const raw = String(handoffTimeoutDraft.value ?? '').trim()
  const minutes = Number(raw)
  if (!raw || !Number.isInteger(minutes) || minutes < 3 || minutes > 30) {
    handoffTimeoutError.value = '接管等待上限必须为 3–30 分钟之间的整数。'
    return
  }
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const next = await setCuaHandoffTimeout(minutes)
    status.value = next
    const saved = next.handoffTimeoutMinutes ?? minutes
    handoffTimeoutDraft.value = saved
    lastLoadedHandoffTimeout.value = saved
    handoffTimeoutNotice.value = `已更新默认人工接管等待上限为 ${saved} 分钟（仅作用于后续新触发的接管等待）。`
  } catch (cause) {
    handoffTimeoutError.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function changeMode(next: GuiHostingMode) {
  if (!canManage.value || busy.value || loading.value || !status.value?.canSwitchMode) return
  if (next === status.value.preferredMode) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    if (next === 'embedded') {
      const bridge = await controlDesktopEmbeddedCua('ensure_started')
      if (!bridge?.ok) throw new Error(bridge?.error || '请从桌面端启用嵌入模式。')
    }
    status.value = await setCuaHostingMode(next)
    awaitingRecheck.value = false
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function restartEmbedded() {
  if (!canManage.value || busy.value || !status.value?.canSwitchMode) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const bridge = await controlDesktopEmbeddedCua('restart')
    if (!bridge?.ok) throw new Error(bridge?.error || '请从桌面端重启嵌入式服务。')
    status.value = await restartEmbeddedCuaDaemon()
    notice.value = status.value.daemonRunning
      ? `嵌入式服务已重新连接（代次 ${status.value.daemonGeneration}）。`
      : '嵌入式服务尚未连接，请稍后重新检查。'
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function clearProfile(profileKey: string) {
  if (!canManage.value || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await clearCuaIsolatedProfile(profileKey)
    status.value = await getCuaRuntimeStatus(false)
    notice.value = res.cleared
      ? `已清空隔离浏览器 Profile：${profileKey}（下次启动将恢复未登录态）。`
      : `未找到对应的隔离浏览器 Profile 记录：${profileKey}。`
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function permissionBadgeLabel(val: 'granted' | 'denied' | 'unknown' | undefined): string {
  if (val === 'granted') return '已授权'
  if (val === 'denied') return '未授权'
  return '待核实'
}
</script>

<template>
  <div class="space-y-4">
    <Card class="platform-section block gap-0 py-0 shadow-none">
      <div class="section-heading">
        <div>
          <h2>Computer Use（桌面控制）</h2>
          <p class="muted text-xs">
            为 YSSBot 提供受控隔离浏览器（G2）与白名单原生应用观测/后台控制（G1/G3）；常规纯代码与文本对话不依赖此组件。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button v-if="canOpenExtensions && canManage && status?.isDesktopHost" as-child size="sm" :variant="needsDriver(status) ? 'default' : 'outline'">
            <RouterLink to="/settings?section=extensions">{{ needsDriver(status) ? '补装驱动' : '管理扩展' }}</RouterLink>
          </Button>
          <Badge v-if="status" variant="outline" :class="{ 'warning-text': !status.ready }">
            {{ status.ready ? '已就绪' : '未就绪' }}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            :disabled="loading || busy || dshReadOnlyView || stalled"
            @click="load(true)"
          >
            <LoadingIndicator :active="loading" />
            {{ loading ? '检查中…' : '重新检查' }}
          </Button>
        </div>
      </div>

      <Alert v-if="error" variant="destructive" class="notice error my-3" role="alert">{{ error }}</Alert>
      <Alert v-if="notice" class="notice my-3" role="status">{{ notice }}</Alert>

      <template v-if="status">
        <Alert v-if="status.modeLockReason" class="notice my-3" role="status">{{ status.modeLockReason }}</Alert>

        <section class="my-4 space-y-2.5" aria-labelledby="cua-system-permissions-heading">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 id="cua-system-permissions-heading" class="text-sm font-semibold m-0">
              {{ isMac ? '系统权限' : '桌面控制驱动' }}
            </h3>
            <span class="text-xs text-muted-foreground">
              {{ modeLabel }}<template v-if="status.version"> · v{{ status.version }}</template>
              <template v-if="status.activeMode === 'embedded'"> · 代次 #{{ status.daemonGeneration }}</template>
            </span>
          </div>

          <div v-if="fallbackMode || status.adhocSignatureWarning" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs">
            <span v-if="fallbackMode">当前版本没有随包驱动，已按本机独立模式检测。原有偏好已保留。</span>
            <span v-else>此工作台使用临时签名，重新安装后旧授权可能失效。独立模式可复用 CuaDriver 的授权。</span>
            <Button v-if="canManage" size="sm" variant="outline" :disabled="busy || loading || !status.canSwitchMode" @click="changeMode('standalone')">
              {{ fallbackMode ? '始终使用独立模式' : '切换到独立模式' }}
            </Button>
          </div>

          <div v-if="isMac && !needsDriver(status)" class="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
            <div class="flex flex-wrap items-center justify-between gap-2 bg-muted/30 px-4 py-2.5 text-xs">
              <div class="min-w-0">
                <template v-if="status.permissionOwnerBundleId">
                  授权应用 <strong class="text-foreground">{{ status.permissionOwnerLabel }}</strong>
                  <span class="ml-2 text-muted-foreground">{{ status.permissionOwnerBundleId }}</span>
                  <p v-if="status.permissionOwnerAppPath" class="mt-0.5 mb-0 break-all text-muted-foreground select-text">{{ status.permissionOwnerAppPath }}</p>
                </template>
                <span v-else>尚未核实授权应用，请先检查驱动。</span>
              </div>
              <Badge v-if="status.permissions.automation && status.permissions.automation !== 'unknown'" variant="outline">
                自动化 · {{ permissionBadgeLabel(status.permissions.automation) }}
              </Badge>
            </div>
            <div v-for="row in permissionRows" :key="row.key" class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div class="flex min-w-0 flex-auto items-center gap-3">
                <div class="flex size-8 shrink-0 items-center justify-center rounded-lg"
                  :class="row.granted ? 'bg-(--workbench-success-bg) text-(--ap-good)' : 'bg-primary/10 text-primary'">
                  <component :is="row.icon" class="size-4" />
                </div>
                <div>
                  <span class="text-sm font-medium">{{ row.title }}</span>
                  <p class="text-xs text-muted-foreground m-0 mt-0.5">{{ row.description }}</p>
                </div>
              </div>
              <div class="ms-auto flex flex-wrap items-center gap-2 text-xs" aria-live="polite">
                <span v-if="row.granted" class="inline-flex items-center gap-1 text-(--ap-good)">
                  <CheckCircle2 class="size-3.5" />已授权
                </span>
                <span v-else class="text-muted-foreground">{{ permissionBadgeLabel(row.state) }}</span>
                <Button v-if="canGuide && row.granted" variant="ghost" size="sm" class="text-xs text-muted-foreground"
                  :disabled="loading || busy || Boolean(grantingPermission)" @click="grantPermission(row.key, false, true)">
                  <ExternalLink class="size-3.5" />系统设置
                </Button>
                <Button v-else-if="canGuide && row.state === 'denied' && (row.key === 'screen_recording' || screenRecordingGranted)"
                  size="sm" :disabled="loading || busy || Boolean(grantingPermission)" @click="grantPermission(row.key)">
                  <LoadingIndicator :active="grantingPermission === row.key" />
                  {{ grantingPermission === row.key ? '打开中…' : '去授权' }}
                </Button>
                <span v-else-if="canGuide && row.key === 'accessibility' && status.permissions.screenRecording === 'denied'" class="text-muted-foreground">先开启屏幕录制</span>
              </div>
            </div>
          </div>

          <div v-if="isMac && !needsDriver(status)" class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span v-if="!status.permissionOwnerBundleId || permissionRows.some(row => row.state === 'unknown')">
              暂时无法确认权限。若应用正在重新打开，请稍后检查。
            </span>
            <span v-else-if="allPermissionsGranted">
              {{ status.ready ? '两项权限已生效，无需重复授权。' : '两项权限已开启，请检查驱动运行状态。' }}
            </span>
            <span v-else>
              系统开关已开启？请按系统提示重新打开「{{ status.permissionOwnerLabel }}」，返回后会自动检查。
            </span>
            <div class="flex items-center gap-2">
              <Button v-if="canGuide && status.activeMode === 'standalone' && status.permissions.screenRecording !== 'unknown' && permissionRows.some(row => row.state === 'denied')"
                variant="ghost" size="sm" title="使用驱动的独立引导，最后会通过测试截图验证权限" :disabled="loading || busy || Boolean(grantingPermission)" @click="launchStandaloneGuide">
                <Sparkles class="size-3.5" />使用驱动自带引导
              </Button>
              <time :datetime="status.checkedAt" class="tabular-nums">上次检查 {{ new Date(status.checkedAt).toLocaleTimeString() }}</time>
            </div>
          </div>
        </section>

        <div v-if="diagnostics.length" class="space-y-2 my-3">
          <Alert v-for="issue in diagnostics" :key="issue.code" :variant="issue.severity === 'error' ? 'destructive' : 'default'" class="text-xs">
            <p class="font-medium">{{ issue.message }}</p>
            <p v-if="issue.remediation" class="mt-1 opacity-90">{{ issue.remediation }}</p>
          </Alert>
        </div>

        <div v-if="status.embeddedAvailable" class="rounded-md border border-border p-3 space-y-3 my-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold m-0">承载模式偏好</h3>
              <p class="muted text-xs m-0">独立模式兼容 CLI 浏览器启动与未签名桌面候选；嵌入模式仅在 Electron 桌面端可用。</p>
            </div>
            <Button
              v-if="status.isDesktopHost && status.embeddedAvailable && status.preferredMode === 'embedded'"
              variant="outline"
              size="sm"
              :disabled="!canManage || busy || loading || !status.canSwitchMode"
              @click="restartEmbedded"
            >
              热重启嵌入式守护进程
            </Button>
          </div>
          <RadioGroup
            :model-value="fallbackMode ? 'standalone' : status.preferredMode"
            :disabled="!canManage || busy || loading || !status.canSwitchMode"
            class="grid gap-2 sm:grid-cols-2"
            @update:model-value="changeMode($event as GuiHostingMode)"
          >
            <Label for="cua-mode-standalone" class="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer">
              <RadioGroupItem id="cua-mode-standalone" value="standalone" class="mt-0.5" />
              <span class="space-y-0.5">
                <span class="block text-sm font-medium">本机独立模式（默认）</span>
                <span class="block text-xs text-muted-foreground">复用本机独立 cua-driver，退出工作台不干扰共享守护进程与外部录制。</span>
              </span>
            </Label>
            <Label for="cua-mode-embedded" class="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer">
              <RadioGroupItem
                id="cua-mode-embedded"
                value="embedded"
                :disabled="!status.isDesktopHost || !status.embeddedAvailable"
                class="mt-0.5"
              />
              <span class="space-y-0.5">
                <span class="block text-sm font-medium">桌面嵌入模式</span>
                <span class="block text-xs text-muted-foreground">
                  {{ status.isDesktopHost && status.embeddedAvailable ? '由工作台启动随包驱动，授权应用以实际检查结果为准。' : '仅 Electron 桌面端且含随包驱动时可用。' }}
                </span>
              </span>
            </Label>
          </RadioGroup>
          <p v-if="!canManage" class="muted text-xs">
            {{ stalled ? '服务停滞态下禁止变更承载模式与重置操作。' : 'DSH 入口仅支持只读查看；授予权限、切换模式或清空 Profile 请回到本机桌面或本机浏览器。' }}
          </p>
        </div>

        <div class="space-y-2 my-4">
          <h3 class="text-sm font-semibold m-0">人工浏览器接管默认等待上限</h3>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <label for="cua-handoff-timeout" class="text-muted-foreground">超时自动释放（3–30 分钟，仅作用于后续新触发的接管等待）：</label>
            <input
              id="cua-handoff-timeout"
              v-model="handoffTimeoutDraft"
              type="number"
              min="3"
              max="30"
              step="1"
              :disabled="!canManage || busy"
              style="width: 5.5rem;"
              class="h-8 shrink-0 rounded-md border border-input bg-background px-2 text-xs tabular-nums"
              @input="handoffTimeoutError = ''; handoffTimeoutNotice = ''"
              @keydown.enter.prevent="saveHandoffTimeout"
            >
            <span class="text-muted-foreground shrink-0">分钟</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              :disabled="!canManage || busy || String(handoffTimeoutDraft).trim() === String(status.handoffTimeoutMinutes ?? 10)"
              @click="saveHandoffTimeout"
            >
              保存上限
            </Button>
          </div>
          <p v-if="handoffTimeoutError" role="alert" class="text-xs text-destructive m-0">
            {{ handoffTimeoutError }}
          </p>
          <p v-else-if="handoffTimeoutNotice" role="status" class="text-xs text-muted-foreground m-0">
            {{ handoffTimeoutNotice }}
          </p>
        </div>

        <div class="space-y-2 my-4">
          <h3 class="text-sm font-semibold m-0">当前桌面租约占用</h3>
          <p v-if="!status.activeLeases.length" class="muted text-xs">当前空闲，无活跃的原生桌面控制、Chrome 附着、全局录制或持久化浏览器 Profile 占用。</p>
          <Table v-else scrollable scroll-label="当前桌面租约占用">
            <TableHeader>
              <TableRow>
                <TableHead>租约类型</TableHead>
                <TableHead>占用方</TableHead>
                <TableHead>状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="lease in status.activeLeases" :key="`${lease.leaseKind}-${lease.jobId ?? lease.profileKey ?? lease.acquiredAt}`">
                <TableCell>
                  {{
                    lease.leaseKind === 'native_desktop'
                      ? '原生桌面控制（G3/切前台）'
                      : lease.leaseKind === 'attach_chrome'
                        ? '本机 Chrome 附着（独占）'
                        : lease.leaseKind === 'recorder'
                          ? (lease.recordVideo ? '全局录制器（含视频）' : '全局录制器')
                          : `隔离 Profile (${lease.profileKey})`
                  }}
                </TableCell>
                <TableCell>
                  {{ lease.holderType === 'external_client' ? '本机外部客户端' : `${lease.conversationTitle ?? lease.jobId ?? '会话'}${lease.assistantName ? ` · ${lease.assistantName}` : ''}` }}
                </TableCell>
                <TableCell>
                  <Badge variant="outline" class="tabular-nums">
                    {{ formatLeaseStatusBadge(lease) }}
                  </Badge>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>

        <div class="space-y-2 my-4">
          <h3 class="text-sm font-semibold m-0">作用域隔离浏览器 Profile（isolated_named）</h3>
          <p v-if="!status.isolatedProfiles.length" class="muted text-xs">尚无已创建的持久化隔离浏览器 Profile（测试/前端/规格助手推荐默认使用 isolated_named）。</p>
          <Table v-else scrollable scroll-label="作用域隔离浏览器 Profile">
            <TableHeader>
              <TableRow>
                <TableHead>Profile 标识</TableHead>
                <TableHead>作用域</TableHead>
                <TableHead>占用空间</TableHead>
                <TableHead>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="prof in status.isolatedProfiles" :key="prof.profileKey">
                <TableCell><code>{{ prof.profileName }}</code></TableCell>
                <TableCell class="text-xs text-muted-foreground">{{ prof.assistantId }} / {{ prof.scopeId }}</TableCell>
                <TableCell>{{ byteLabel(prof.bytes ?? 0) }}</TableCell>
                <TableCell>
                  <div class="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      :disabled="!canManage || busy || activeProfileLeaseMap.has(prof.profileKey)"
                      @click="clearProfile(prof.profileKey)"
                    >
                      {{ activeProfileLeaseMap.has(prof.profileKey) ? '占用中' : '清空重置' }}
                    </Button>
                    <span v-if="activeProfileLeaseMap.has(prof.profileKey)" class="text-xs text-muted-foreground">
                      占用方：{{ activeProfileLeaseMap.get(prof.profileKey)?.conversationTitle || activeProfileLeaseMap.get(prof.profileKey)?.jobId || '在途轮次' }}
                    </span>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </template>
    </Card>

    <CuaPermissionGuideDialog
      v-model:open="browserGuideOpen"
      :status="status"
      @status-updated="status = $event"
    />
  </div>
</template>
