<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { CheckCircle2, ExternalLink, FolderOpen, Monitor, MousePointer2, RefreshCw } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { errorMessage } from '@/services/workbench'
import {
  getCuaRuntimeStatus,
  requestCuaPermissionGrant,
  resetCuaOwnerTcc,
  revealCuaOwnerInFinder,
  type GuiPermissionKind,
  type GuiRuntimeStatus,
} from '@/services/workbench-cua'

const props = defineProps<{
  open: boolean
  initialStep: GuiPermissionKind
  status: GuiRuntimeStatus | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'status-updated': [status: GuiRuntimeStatus]
}>()

const activeStep = shallowRef<GuiPermissionKind | 'done'>('screen_recording')
const polling = shallowRef(false)
const busy = shallowRef(false)
const confirmResetOpen = shallowRef(false)
const troubleshootOpen = shallowRef(false)
const notice = shallowRef('')
const error = shallowRef('')
let pollTimer: ReturnType<typeof setInterval> | undefined

const ownerLabel = computed(() => props.status?.permissionOwnerLabel || 'CuaDriver')
const ownerBundleId = computed(() => props.status?.permissionOwnerBundleId || 'com.trycua.driver')
const ownerAppPath = computed(() => props.status?.permissionOwnerAppPath)
const screenGranted = computed(() => props.status?.permissions.screenRecording === 'granted')
const axGranted = computed(() => props.status?.permissions.accessibility === 'granted')
const allGranted = computed(() => screenGranted.value && axGranted.value)

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}

async function pollOnce(autoAdvance = true) {
  if (polling.value || !props.open) return
  polling.value = true
  try {
    const next = await getCuaRuntimeStatus(true)
    emit('status-updated', next)
    const nowSr = next.permissions.screenRecording === 'granted'
    const nowAx = next.permissions.accessibility === 'granted'
    if (nowSr && nowAx) {
      activeStep.value = 'done'
      notice.value = `「屏幕录制」与「辅助功能」均已授予给 ${next.permissionOwnerLabel}。`
      stopPolling()
    } else if (autoAdvance) {
      if (activeStep.value === 'screen_recording' && nowSr && !nowAx) {
        activeStep.value = 'accessibility'
        notice.value = '「屏幕录制」已生效，已自动切至「辅助功能」并打开系统设置。'
        await requestCuaPermissionGrant('accessibility').catch(() => {})
      } else if (activeStep.value === 'accessibility' && nowAx && !nowSr) {
        activeStep.value = 'screen_recording'
        notice.value = '「辅助功能」已生效，已自动切至「屏幕录制」并打开系统设置。'
        await requestCuaPermissionGrant('screen_recording').catch(() => {})
      }
    }
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    polling.value = false
  }
}

function startPolling() {
  stopPolling()
  pollTimer = setInterval(() => {
    void pollOnce(true)
  }, 1500)
}

watch(
  () => props.open,
  async open => {
    if (!open) {
      stopPolling()
      confirmResetOpen.value = false
      return
    }
    activeStep.value = allGranted.value ? 'done' : props.initialStep
    notice.value = ''
    error.value = ''
    confirmResetOpen.value = false
    if (activeStep.value !== 'done') {
      try {
        const res = await requestCuaPermissionGrant(activeStep.value)
        emit('status-updated', res.status)
        notice.value = res.message
      } catch (cause) {
        error.value = errorMessage(cause)
      }
      startPolling()
    }
  },
)

onBeforeUnmount(stopPolling)

async function switchStep(step: GuiPermissionKind) {
  activeStep.value = step
  error.value = ''
  try {
    const res = await requestCuaPermissionGrant(step)
    emit('status-updated', res.status)
    notice.value = res.message
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

async function revealApp() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await revealCuaOwnerInFinder()
    notice.value = res.message
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function openSettingsAgain() {
  if (busy.value || activeStep.value === 'done') return
  busy.value = true
  error.value = ''
  try {
    const res = await requestCuaPermissionGrant(activeStep.value)
    emit('status-updated', res.status)
    notice.value = res.message
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function executeReset() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await resetCuaOwnerTcc('all')
    emit('status-updated', res.status)
    notice.value = res.message
    confirmResetOpen.value = false
    activeStep.value = 'screen_recording'
    await requestCuaPermissionGrant('screen_recording').catch(() => {})
    startPolling()
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>拖入应用完成 macOS 系统权限授权</DialogTitle>
        <DialogDescription>
          当前为浏览器入口，可一键在访达中定位应用包后拖入已打开的系统设置列表（桌面端支持从置顶浮窗直接拖出）。
        </DialogDescription>
      </DialogHeader>

      <div class="flex items-center justify-center gap-2 py-1">
        <Button
          variant="outline"
          size="sm"
          class="rounded-full h-7 text-xs"
          :class="{ 'border-primary text-primary': activeStep === 'screen_recording' && !screenGranted }"
          @click="switchStep('screen_recording')"
        >
          <CheckCircle2 v-if="screenGranted" class="size-3.5 mr-1 text-emerald-600" />
          <Monitor v-else class="size-3.5 mr-1" />
          1. 屏幕录制
        </Button>
        <span class="text-xs text-muted-foreground">→</span>
        <Button
          variant="outline"
          size="sm"
          class="rounded-full h-7 text-xs"
          :class="{ 'border-primary text-primary': activeStep === 'accessibility' && !axGranted }"
          @click="switchStep('accessibility')"
        >
          <CheckCircle2 v-if="axGranted" class="size-3.5 mr-1 text-emerald-600" />
          <MousePointer2 v-else class="size-3.5 mr-1" />
          2. 辅助功能
        </Button>
      </div>

      <Alert v-if="error" variant="destructive" class="text-xs">{{ error }}</Alert>
      <Alert v-if="notice" class="text-xs">{{ notice }}</Alert>

      <div v-if="activeStep === 'done' || allGranted" class="py-5 text-center space-y-2">
        <CheckCircle2 class="size-10 mx-auto text-emerald-600" />
        <p class="font-medium text-sm">系统权限已全部就绪</p>
        <p class="text-xs text-muted-foreground">
          「屏幕录制」与「辅助功能」均已授予给 {{ ownerLabel }}。
        </p>
        <Button size="sm" class="mt-2" @click="emit('update:open', false)">完成</Button>
      </div>

      <div v-else class="space-y-3">
        <div class="rounded-lg border border-dashed border-primary/50 bg-muted/40 p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div>
              <div class="text-sm font-semibold">{{ ownerLabel }}</div>
              <div class="text-xs text-muted-foreground break-all">
                {{ ownerAppPath || '未检测到本地 .app 应用包，请先安装驱动' }}
              </div>
            </div>
            <Badge variant="outline">
              {{ activeStep === 'screen_recording' ? '屏幕录制' : '辅助功能' }}
            </Badge>
          </div>
          <p class="text-xs text-muted-foreground m-0">
            点击下方「在访达中显示应用」，将选中的 <strong>{{ ownerLabel }}</strong> 拖入 macOS「系统设置 → 隐私与安全性 →
            {{ activeStep === 'screen_recording' ? '屏幕录制' : '辅助功能' }}」列表并打开开关。
          </p>
          <div class="flex flex-wrap gap-2 pt-1">
            <Button size="sm" :disabled="busy || !ownerAppPath" @click="revealApp">
              <FolderOpen class="size-3.5 mr-1.5" />
              在访达中显示应用
            </Button>
            <Button variant="outline" size="sm" :disabled="busy" @click="openSettingsAgain">
              <ExternalLink class="size-3.5 mr-1.5" />
              再次打开系统设置
            </Button>
          </div>
        </div>

        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ polling ? '正在静默检测授权状态…' : '每 1.5 秒自动静默复检，生效后自动进入下一步' }}</span>
          <Button variant="ghost" size="sm" class="h-7 px-2 text-xs" :disabled="polling" @click="pollOnce(true)">
            <RefreshCw class="size-3 mr-1" :class="{ 'animate-spin': polling }" />
            立即检查
          </Button>
        </div>

        <Collapsible v-model:open="troubleshootOpen" class="border-t border-border pt-2">
          <CollapsibleTrigger class="text-xs text-muted-foreground hover:text-foreground cursor-pointer">
            拖入后仍显示未授权？排查与清理旧记录
          </CollapsibleTrigger>
          <CollapsibleContent class="pt-2 space-y-2">
            <p class="text-xs text-muted-foreground m-0">
              若旧版本哈希残留在系统设置中，可仅清理 <code>{{ ownerBundleId }}</code> 的旧 TCC 记录后再重新拖入：
            </p>
            <div v-if="!confirmResetOpen">
              <Button variant="outline" size="sm" class="text-destructive border-destructive/40" :disabled="busy" @click="confirmResetOpen = true">
                清理本应用旧授权记录
              </Button>
            </div>
            <div v-else class="rounded-md bg-destructive/10 p-2.5 space-y-2">
              <p class="text-xs text-destructive font-medium m-0">
                确认仅清理 {{ ownerBundleId }} 的辅助功能与屏幕录制旧记录？
              </p>
              <div class="flex gap-2">
                <Button variant="destructive" size="sm" :disabled="busy" @click="executeReset">确认清理并重开设置</Button>
                <Button variant="ghost" size="sm" :disabled="busy" @click="confirmResetOpen = false">取消</Button>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    </DialogContent>
  </Dialog>
</template>
