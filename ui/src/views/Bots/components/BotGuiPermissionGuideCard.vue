<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { ExternalLink, RefreshCw, ShieldAlert } from '@lucide/vue'
import { ExtensionPrompt, canOpenExtensions, needsDriver, shouldOfferExtension } from '@/features/desktop-extensions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  canGuideCuaPermissions,
  controlDesktopEmbeddedCua,
  hasDesktopCuaPermissionGuide,
  openDesktopCuaPermissionGuide,
  getCuaRuntimeStatus,
  onDesktopCuaStatusChanged,
  requestCuaPermissionGrant,
  restartEmbeddedCuaDaemon,
  type BotGuiControlLevel,
  type GuiPermissionKind,
  type GuiRuntimeStatus,
} from '@/services/workbench-cua'

const props = defineProps<{
  guiLevel: BotGuiControlLevel
  hasActiveRound: boolean
  hasDraftText: boolean
  operationBusy?: boolean
  stalled?: boolean
  refreshTrigger?: number
  driverMissingTrigger?: number
  embeddedBrowserBypass?: boolean
}>()

const emit = defineEmits<{
  downgradeG0: []
  retrySend: []
}>()

const status = shallowRef<GuiRuntimeStatus | null>(null)
const loading = shallowRef(false)
const busy = shallowRef(false)
const actionNotice = shallowRef('')
const actionError = shallowRef('')
const wasNotReady = shallowRef(false)
let unsubscribeDesktopStatus: (() => void) | undefined
let lastAutoCheckAt = 0
let pending: AbortController | undefined

const enabled = computed(() => props.guiLevel !== 'G0' && !props.embeddedBrowserBypass)
const installOpen = shallowRef(false)
const missing = computed(() => needsDriver(status.value))
function offerInstall() {
  shouldOfferExtension('cua-driver')
  installOpen.value = true
}
const canManage = computed(() => !dshWorkbenchView.value && !props.stalled)
const hasElectronEmbeddedBridge = computed(() =>
  Boolean(
    (window as Window & { yssDesktopNavigation?: { controlEmbeddedCua?: unknown } })
      .yssDesktopNavigation?.controlEmbeddedCua,
  ),
)

async function refreshStatus(refresh = false, userAttempt = false) {
  if (!enabled.value) {
    status.value = null
    return
  }
  if (refresh && (dshReadOnlyView.value || props.stalled)) return
  pending?.abort()
  const request = new AbortController()
  pending = request
  loading.value = true
  actionNotice.value = actionError.value = ''
  try {
    const next = await getCuaRuntimeStatus(refresh, request.signal)
    if (request.signal.aborted) return
    status.value = next
    if (!next.ready) {
      wasNotReady.value = true
      if (userAttempt && canManage.value && needsDriver(next) && shouldOfferExtension('cua-driver')) installOpen.value = true
    } else if (wasNotReady.value) {
      actionNotice.value = `系统权限已就绪（${next.permissionOwnerLabel}），可直接继续发送。`
    }
  } catch (cause) {
    if (request.signal.aborted) return
    status.value = null
    actionError.value = errorMessage(cause)
  } finally {
    if (request === pending) loading.value = false
  }
}

function handleWindowReturn() {
  if (!enabled.value || document.visibilityState === 'hidden') return
  if (dshReadOnlyView.value || props.stalled || loading.value) return
  if (status.value?.ready || busy.value) return
  const now = Date.now()
  if (now - lastAutoCheckAt < 1200) return
  lastAutoCheckAt = now
  void refreshStatus(true)
}

onMounted(() => {
  window.addEventListener('focus', handleWindowReturn)
  document.addEventListener('visibilitychange', handleWindowReturn)
  unsubscribeDesktopStatus = onDesktopCuaStatusChanged(() => {
    if (enabled.value && !dshReadOnlyView.value && !props.stalled) {
      void refreshStatus(false)
    }
  })
})

onBeforeUnmount(() => {
  pending?.abort()
  unsubscribeDesktopStatus?.()
  window.removeEventListener('focus', handleWindowReturn)
  document.removeEventListener('visibilitychange', handleWindowReturn)
})

watch(enabled, (isEnabled) => {
  if (isEnabled) {
    void refreshStatus(!dshReadOnlyView.value && !props.stalled)
  } else {
    pending?.abort()
    status.value = null
    installOpen.value = false
    loading.value = wasNotReady.value = false
    actionNotice.value = actionError.value = ''
  }
}, { immediate: true })

// Refresh when an active round transitions to finished (catches runtime TCC revocation!)
watch(() => props.hasActiveRound, (active, prevActive) => {
  if (prevActive && !active && enabled.value && !dshReadOnlyView.value && !props.stalled) {
    void refreshStatus(true)
  }
})

// Only a rejected send can open the opt-in prompt. Revisiting a historical
// error or checking permissions should only refresh the inline diagnosis.
watch([() => props.refreshTrigger, () => props.driverMissingTrigger], ([, attempt], [, previous]) => {
  if (enabled.value && !dshReadOnlyView.value && !props.stalled)
    void refreshStatus(true, attempt !== previous)
})

const missingPermissions = computed<Array<{ key: GuiPermissionKind; label: string }>>(() => {
  const s = status.value
  if (!s || !canGuideCuaPermissions(s) || s.permissions.screenRecording === 'unknown') return []
  const items: Array<{ key: GuiPermissionKind; label: string }> = []
  if (s.permissions.screenRecording === 'denied') items.push({ key: 'screen_recording', label: '屏幕录制' })
  if (s.permissions.accessibility === 'denied') items.push({ key: 'accessibility', label: '辅助功能' })
  return items
})

const showCard = computed(() => {
  if (!enabled.value || !status.value) return false
  if (!status.value.ready) return true
  return wasNotReady.value && status.value.ready
})

const modeLabel = computed(() =>
  status.value?.activeMode === 'embedded' ? '桌面嵌入模式' : status.value?.activeMode === 'standalone' ? '本机独立模式' : '驱动不可用',
)

const firstErrorMessage = computed(() =>
  status.value?.issues.find(i => i.severity === 'error')?.message ?? '桌面控制驱动或系统权限尚未就绪。',
)

async function openSettings(permission: GuiPermissionKind) {
  const expectedAppPath = status.value?.permissionOwnerAppPath
  if (!canManage.value || busy.value || loading.value || !expectedAppPath || missingPermissions.value[0]?.key !== permission) return
  busy.value = true
  actionError.value = ''
  actionNotice.value = ''
  try {
    if (hasDesktopCuaPermissionGuide()) {
      const guide = await openDesktopCuaPermissionGuide(permission, expectedAppPath)
      if (!guide?.ok) throw new Error(guide?.error || '无法打开权限引导。')
      return
    }
    const res = await requestCuaPermissionGrant(permission, { expectedAppPath })
    if (!enabled.value || status.value?.permissionOwnerAppPath !== expectedAppPath) return
    status.value = res.status
    actionNotice.value = res.message
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function restartEmbedded() {
  if (!canManage.value || !hasElectronEmbeddedBridge.value || busy.value || props.hasActiveRound) return
  busy.value = true
  actionError.value = ''
  actionNotice.value = ''
  try {
    const bridgeRes = await controlDesktopEmbeddedCua('restart')
    if (!bridgeRes) {
      actionError.value = '热重启嵌入式服务仅在 Electron 桌面端窗口可用，请切回本机桌面端操作。'
      return
    }
    if (!bridgeRes.ok) {
      actionError.value = bridgeRes.error || 'Electron 主进程重启嵌入式守护进程失败。'
      return
    }
    status.value = await restartEmbeddedCuaDaemon()
    actionNotice.value = status.value.ready
      ? '嵌入式桌面控制服务已热重启换代，权限已就绪。'
      : '嵌入式服务已热重启，请核对系统设置中的授权状态。'
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="enabled && !status && actionError" class="bot-notice flex items-center justify-between gap-2 text-xs" role="alert">
    <span>暂时无法检查桌面控制权限。{{ actionError }}</span>
    <Button v-if="canManage" size="sm" variant="outline" :disabled="loading" @click="refreshStatus(true)">重新检查</Button>
  </div>
  <section
    v-else-if="showCard && status"
    class="rounded-md border border-amber-500/40 bg-amber-500/8 p-3 space-y-2 text-xs mb-1.5"
    aria-label="桌面控制与系统权限引导"
    role="status"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
        <ShieldAlert :size="14" aria-hidden="true" />
        <span>{{ status.ready ? '桌面控制系统权限已就绪' : missing ? '桌面控制需要兼容的驱动' : '桌面控制未就绪 · 系统权限引导' }}</span>
        <Badge variant="outline" class="text-[11px]">{{ modeLabel }}</Badge>
        <Badge v-if="status.permissionOwnerBundleId" variant="secondary" class="text-[11px]">
          授权主体：{{ status.permissionOwnerLabel }}
        </Badge>
      </div>
      <Badge :variant="status.ready ? 'secondary' : 'destructive'" class="text-[11px]">
        {{ status.ready ? '已就绪' : `当前档位 ${guiLevel}` }}
      </Badge>
    </div>

    <p v-if="!status.ready" class="text-muted-foreground m-0">
      {{ firstErrorMessage }}
      <template v-if="missingPermissions.length">
        缺失权限：<strong>{{ missingPermissions.map(p => p.label).join('、') }}</strong>（原输入草稿已保留）。
      </template>
    </p>

    <p v-if="actionNotice" class="text-foreground m-0">{{ actionNotice }}</p>
    <p v-if="actionError" class="bot-notice m-0" role="alert">{{ actionError }}</p>

    <p v-if="!canManage && !status.ready" class="text-muted-foreground m-0">
      {{ stalled ? '服务处于停滞态（stalled），暂不支持修改权限或配置。' : '请返回本机桌面（owner）或本机浏览器（local）完成系统权限授予。' }}
    </p>
    <div v-else-if="canManage" class="flex flex-wrap items-center justify-end gap-1.5">
      <template v-if="!status.ready">
        <Button v-if="missing && canOpenExtensions" type="button" size="sm" :disabled="busy || loading || hasActiveRound" @click="offerInstall">
          补装桌面控制驱动
        </Button>
        <Button
          v-for="perm in missingPermissions.slice(0, 1)"
          :key="perm.key"
          type="button"
          size="sm"
          variant="outline"
          :disabled="busy || loading"
          @click="openSettings(perm.key)"
        >
          <ExternalLink :size="12" aria-hidden="true" />
          <span>{{ missingPermissions.length > 1 ? `打开「${perm.label}」设置` : '打开系统设置' }}</span>
        </Button>
        <Button
          v-if="status.activeMode === 'embedded' && hasElectronEmbeddedBridge"
          type="button"
          size="sm"
          variant="outline"
          :disabled="busy || loading || hasActiveRound || !status.canSwitchMode"
          :title="hasActiveRound ? '当前存在在途轮次，待结束后可热重启嵌入式服务' : undefined"
          @click="restartEmbedded"
        >
          重启嵌入式服务并刷新
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          :disabled="busy || loading"
          @click="refreshStatus(true)"
        >
          <RefreshCw :size="12" aria-hidden="true" />
          <span>{{ loading ? '检测中…' : missing ? '重新检测' : '已完成授权，重新检测' }}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :disabled="busy || loading || Boolean(operationBusy) || hasActiveRound"
          @click="emit('downgradeG0')"
        >
          本会话暂降为 G0 关闭继续纯文本/代码对话
        </Button>
      </template>
      <template v-else>
        <Button
          v-if="hasDraftText && !dshReadOnlyView"
          type="button"
          size="sm"
          :disabled="Boolean(operationBusy)"
          @click="wasNotReady = false; emit('retrySend')"
        >
          继续发送
        </Button>
        <Button type="button" size="sm" variant="ghost" @click="wasNotReady = false">知道了</Button>
      </template>
    </div>
  </section>
  <ExtensionPrompt v-if="canOpenExtensions" v-model:open="installOpen" component-id="cua-driver" @closed="refreshStatus(true)" />
</template>
