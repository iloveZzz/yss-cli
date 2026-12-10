<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { CheckCircle2, ExternalLink, Monitor, MousePointer2, RefreshCw, Sparkles } from '@lucide/vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  clearCuaIsolatedProfile,
  controlDesktopEmbeddedCua,
  getCuaRuntimeStatus,
  hasDesktopCuaPermissionGuide,
  onDesktopCuaStatusChanged,
  openDesktopCuaPermissionGuide,
  requestCuaPermissionGrant,
  restartEmbeddedCuaDaemon,
  setCuaHostingMode,
  type GuiHostingMode,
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
const browserGuideStep = shallowRef<GuiPermissionKind>('screen_recording')
const error = shallowRef('')
const notice = shallowRef('')
let abortCtrl: AbortController | undefined
let unsubscribeDesktopStatus: (() => void) | undefined
let lastAutoCheckAt = 0

const isMac = computed(() => (status.value?.platform ?? '') === 'darwin')
const screenRecordingGranted = computed(() => status.value?.permissions.screenRecording === 'granted')
const accessibilityGranted = computed(() => status.value?.permissions.accessibility === 'granted')
const allPermissionsGranted = computed(() => screenRecordingGranted.value && accessibilityGranted.value)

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

async function load(refresh = false, opts: { silentNoticeOnReady?: boolean } = {}) {
  if (refresh && (dshReadOnlyView.value || stalled.value)) return
  abortCtrl?.abort()
  abortCtrl = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const next = await getCuaRuntimeStatus(refresh, abortCtrl.signal)
    status.value = next
    if (
      awaitingRecheck.value &&
      next.permissions.accessibility === 'granted' &&
      next.permissions.screenRecording === 'granted'
    ) {
      awaitingRecheck.value = false
      if (!opts.silentNoticeOnReady) {
        notice.value = `系统权限已全部就绪（屏幕录制与辅助功能均已授予给 ${next.permissionOwnerLabel}）。`
      }
    }
  } catch (cause) {
    if (!abortCtrl.signal.aborted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

function handleWindowReturn() {
  if (!props.active || document.visibilityState === 'hidden') return
  if (dshReadOnlyView.value || stalled.value || loading.value) return
  if (!awaitingRecheck.value && allPermissionsGranted.value) return
  const now = Date.now()
  if (now - lastAutoCheckAt < 1200) return
  lastAutoCheckAt = now
  void load(true)
}

onMounted(() => {
  window.addEventListener('focus', handleWindowReturn)
  document.addEventListener('visibilitychange', handleWindowReturn)
  unsubscribeDesktopStatus = onDesktopCuaStatusChanged(() => {
    if (!dshReadOnlyView.value && !stalled.value) {
      void load(true)
    }
  })
})

watch(() => props.active, (active) => {
  if (active && !status.value) void load(false)
}, { immediate: true })

onBeforeUnmount(() => {
  abortCtrl?.abort()
  unsubscribeDesktopStatus?.()
  window.removeEventListener('focus', handleWindowReturn)
  document.removeEventListener('visibilitychange', handleWindowReturn)
})

async function grantPermission(permission: GuiPermissionKind, launchGuide = false, openOnlySettings = false) {
  if (!canManage.value || busy.value || grantingPermission.value || !status.value) return
  grantingPermission.value = launchGuide ? 'guide' : permission
  error.value = ''
  notice.value = ''
  try {
    const owner = status.value.permissionOwnerLabel || (status.value.activeMode === 'embedded' ? 'YSS Workbench' : 'CuaDriver')
    const permLabel = permission === 'screen_recording' ? '屏幕录制' : '辅助功能'

    // Clicking "授予" (not already-granted "系统设置" shortcut and not CLI standalone guide):
    // 1) In Electron desktop: open always-on-top drag-to-grant floating helper window + System Settings.
    // 2) In pure browser: open in-page drag guide modal with Finder reveal fallback + System Settings.
    if (!launchGuide && !openOnlySettings && isMac.value) {
      if (hasDesktopCuaPermissionGuide()) {
        const res = await openDesktopCuaPermissionGuide(permission)
        if (res?.ok) {
          awaitingRecheck.value = true
          notice.value = `已打开置顶拖拽引导浮窗与 macOS「${permLabel}」设置页，请将「${owner}」拖入系统设置列表。`
          return
        }
      } else {
        browserGuideStep.value = permission
        browserGuideOpen.value = true
        awaitingRecheck.value = true
        return
      }
    }

    const res = await requestCuaPermissionGrant(permission, launchGuide)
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
  const target: GuiPermissionKind = !accessibilityGranted.value ? 'accessibility' : 'screen_recording'
  await grantPermission(target, true)
}

async function changeMode(next: GuiHostingMode) {
  if (!canManage.value || busy.value || !status.value || !status.value.canSwitchMode) return
  if (next === status.value.preferredMode) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    if (next === 'embedded') {
      await controlDesktopEmbeddedCua('ensure_started')
    }
    status.value = await setCuaHostingMode(next)
    notice.value = next === 'embedded' ? '已切换为桌面嵌入模式并完成自检。' : '已切换为本机独立模式并完成自检。'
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
    await controlDesktopEmbeddedCua('restart')
    status.value = await restartEmbeddedCuaDaemon()
    notice.value = `已完成嵌入式守护进程热重启（代次 ${status.value.daemonGeneration}）。`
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
    await clearCuaIsolatedProfile(profileKey)
    status.value = await getCuaRuntimeStatus(false)
    notice.value = `已清空隔离浏览器 Profile：${profileKey}`
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

function permissionBadgeLabel(val: 'granted' | 'denied' | 'unknown' | undefined): string {
  if (val === 'granted') return '已授权'
  if (val === 'denied') return '未授权'
  return '待核验'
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
            {{ loading ? '诊断中…' : '重新诊断' }}
          </Button>
        </div>
      </div>

      <Alert v-if="error" variant="destructive" class="notice error my-3" role="alert">{{ error }}</Alert>
      <Alert v-if="notice" class="notice my-3" role="status">{{ notice }}</Alert>

      <template v-if="status">
        <Alert v-if="status.adhocSignatureWarning" class="notice my-3" role="status">
          {{ status.adhocSignatureWarning }}
        </Alert>
        <Alert v-if="status.modeLockReason" class="notice my-3" role="status">
          {{ status.modeLockReason }}
        </Alert>

        <!-- Visual System Permissions Card (macOS Computer Use style) -->
        <section class="my-4 space-y-2.5" aria-labelledby="cua-system-permissions-heading">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 id="cua-system-permissions-heading" class="text-sm font-semibold m-0">系统权限</h3>
              <p class="muted text-xs m-0 mt-0.5">
                <template v-if="isMac">
                  权限由 macOS 管理。请在系统设置中为
                  <strong class="text-foreground">{{ status.permissionOwnerLabel }}</strong>
                  开启以下权限。
                </template>
                <template v-else>
                  当前运行在 {{ status.platform }}，系统级 TCC 授权面板仅在 macOS 需要。
                </template>
              </p>
            </div>
            <Badge
              v-if="status.permissions.automation && status.permissions.automation !== 'unknown'"
              variant="outline"
              class="text-xs"
            >
              自动化：{{ permissionBadgeLabel(status.permissions.automation) }}
            </Badge>
          </div>

          <div class="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
            <div
              v-for="row in permissionRows"
              :key="row.key"
              class="flex items-center justify-between gap-4 px-4 py-3.5"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div
                  class="flex size-9 shrink-0 items-center justify-center rounded-lg"
                  :class="row.granted ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400' : 'bg-primary/10 text-primary'"
                >
                  <component :is="row.icon" class="size-4.5" />
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="text-sm font-medium text-foreground">{{ row.title }}</span>
                    <Badge
                      v-if="!canManage || !isMac"
                      variant="outline"
                      class="text-[11px]"
                      :class="{ 'warning-text': !row.granted }"
                    >
                      {{ permissionBadgeLabel(row.state) }}
                    </Badge>
                  </div>
                  <p class="text-xs text-muted-foreground m-0 mt-0.5">{{ row.description }}</p>
                </div>
              </div>

              <div v-if="isMac" class="flex items-center gap-2 shrink-0">
                <template v-if="row.granted">
                  <span class="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 class="size-3.5" />
                    已授予
                  </span>
                  <Button
                    v-if="canManage"
                    variant="ghost"
                    size="sm"
                    class="h-8 px-2 text-xs text-muted-foreground"
                    :disabled="busy || Boolean(grantingPermission)"
                    @click="grantPermission(row.key, false, true)"
                  >
                    <ExternalLink class="size-3.5 mr-1" />
                    系统设置
                  </Button>
                </template>
                <template v-else>
                  <Button
                    v-if="canManage"
                    variant="default"
                    size="sm"
                    class="min-w-16"
                    :disabled="busy || Boolean(grantingPermission)"
                    @click="grantPermission(row.key)"
                  >
                    <LoadingIndicator :active="grantingPermission === row.key" />
                    {{ grantingPermission === row.key ? '打开中…' : '授予' }}
                  </Button>
                  <Badge v-else variant="outline" class="warning-text">
                    {{ permissionBadgeLabel(row.state) }}
                  </Badge>
                </template>
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div class="flex flex-wrap items-center gap-2 min-w-0">
              <Button
                v-if="isMac && canManage && status.installed && status.activeMode !== 'embedded' && !allPermissionsGranted"
                variant="outline"
                size="sm"
                :disabled="busy || Boolean(grantingPermission)"
                @click="launchStandaloneGuide"
              >
                <Sparkles class="size-3.5 mr-1.5" />
                {{ grantingPermission === 'guide' ? '正在拉起引导…' : '启动 CuaDriver 一键授权引导' }}
              </Button>
              <span v-if="awaitingRecheck && !allPermissionsGranted" class="text-xs text-muted-foreground">
                在系统设置开启「{{ status.permissionOwnerLabel }}」后，切回工作台将自动重新检查。
              </span>
              <span
                v-else-if="isMac && !allPermissionsGranted && !status.installed"
                class="text-xs text-muted-foreground"
              >
                尚未检测到本地 CuaDriver，请先安装驱动后再完成权限授予。
              </span>
            </div>

            <Button
              variant="outline"
              size="sm"
              class="shrink-0"
              :disabled="loading || busy || dshReadOnlyView || stalled"
              @click="load(true)"
            >
              <RefreshCw class="size-3.5 mr-1.5" :class="{ 'animate-spin': loading }" />
              {{ loading ? '检查中…' : '重新检查' }}
            </Button>
          </div>
        </section>

        <div class="rounded-md border border-border p-3 space-y-1.5 my-4 text-sm">
          <div class="text-xs text-muted-foreground">当前承载模式与驱动版本</div>
          <div class="font-medium">
            {{ status.activeMode === 'embedded' ? '桌面嵌入模式' : status.activeMode === 'standalone' ? '本机独立模式' : '未检测到兼容驱动' }}
            <span v-if="status.version" class="text-muted-foreground font-normal"> · v{{ status.version }}</span>
          </div>
          <div class="text-xs text-muted-foreground">
            权限归属主体：<strong>{{ status.permissionOwnerLabel }}</strong> · 最低兼容版本：v{{ status.minRequiredVersion }}
            <template v-if="status.daemonGeneration"> · 代次 #{{ status.daemonGeneration }}</template>
          </div>
        </div>

        <div v-if="status.issues.length" class="space-y-2 my-3">
          <Alert
            v-for="issue in status.issues"
            :key="issue.code"
            :variant="issue.severity === 'error' ? 'destructive' : 'default'"
            class="text-xs"
          >
            <p class="font-medium">{{ issue.message }}</p>
            <p v-if="issue.remediation" class="mt-1 opacity-90">{{ issue.remediation }}</p>
          </Alert>
        </div>

        <div class="rounded-md border border-border p-3 space-y-3 my-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold m-0">承载模式偏好</h3>
              <p class="muted text-xs m-0">独立模式兼容 CLI 浏览器启动与未签名桌面候选；嵌入模式仅在 Electron 桌面端可用。</p>
            </div>
            <Button
              v-if="status.isDesktopHost && status.embeddedAvailable && status.preferredMode === 'embedded'"
              variant="outline"
              size="sm"
              :disabled="!canManage || busy || !status.canSwitchMode"
              @click="restartEmbedded"
            >
              热重启嵌入式守护进程
            </Button>
          </div>
          <RadioGroup
            :model-value="status.preferredMode"
            :disabled="!canManage || busy || !status.canSwitchMode"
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
                  {{ status.isDesktopHost && status.embeddedAvailable ? '由 Electron 主进程直生拉起，权限归属 YSS Workbench。' : '仅 Electron 桌面端且含随包驱动时可用。' }}
                </span>
              </span>
            </Label>
          </RadioGroup>
          <p v-if="!canManage" class="muted text-xs">
            {{ stalled ? '服务停滞态下禁止变更承载模式与重置操作。' : 'DSH 入口仅支持只读查看；授予权限、切换模式或清空 Profile 请回到本机桌面或本机浏览器。' }}
          </p>
        </div>

        <div class="space-y-2 my-4">
          <h3 class="text-sm font-semibold m-0">当前桌面租约占用</h3>
          <p v-if="!status.activeLeases.length" class="muted text-xs">当前空闲，无活跃的原生桌面控制、全局录制或持久化浏览器 Profile 占用。</p>
          <Table v-else>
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
                  {{ lease.leaseKind === 'native_desktop' ? '原生桌面控制（G3/切前台）' : lease.leaseKind === 'recorder' ? (lease.recordVideo ? '全局录制器（含视频）' : '全局录制器') : `隔离 Profile (${lease.profileKey})` }}
                </TableCell>
                <TableCell>
                  {{ lease.holderType === 'external_client' ? '本机外部客户端' : `${lease.conversationTitle ?? lease.jobId ?? '会话'}${lease.assistantName ? ` · ${lease.assistantName}` : ''}` }}
                </TableCell>
                <TableCell>
                  <Badge variant="outline">
                    {{ lease.waitingApproval ? '等待审批（持续持锁）' : '执行中' }}
                  </Badge>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>

        <div class="space-y-2 my-4">
          <h3 class="text-sm font-semibold m-0">作用域隔离浏览器 Profile（isolated_named）</h3>
          <p v-if="!status.isolatedProfiles.length" class="muted text-xs">尚无已创建的持久化隔离浏览器 Profile（默认使用无状态 isolated_new）。</p>
          <Table v-else>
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
                  <Button
                    variant="outline"
                    size="sm"
                    :disabled="!canManage || busy"
                    @click="clearProfile(prof.profileKey)"
                  >
                    清空重置
                  </Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </template>
    </Card>

    <CuaPermissionGuideDialog
      v-model:open="browserGuideOpen"
      :initial-step="browserGuideStep"
      :status="status"
      @status-updated="status = $event"
    />
  </div>
</template>
