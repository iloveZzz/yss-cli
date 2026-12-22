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
  canGuideCuaPermissions,
  getCuaRuntimeStatus,
  requestCuaPermissionGrant,
  resetCuaOwnerTcc,
  revealCuaOwnerInFinder,
  type GuiPermissionKind,
  type GuiRuntimeStatus,
} from '@/services/workbench-cua'

const props = defineProps<{
  open: boolean
  status: GuiRuntimeStatus | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'status-updated': [status: GuiRuntimeStatus]
}>()

const polling = shallowRef(false)
const busy = shallowRef(false)
const confirmResetOpen = shallowRef(false)
const troubleshootOpen = shallowRef(false)
const notice = shallowRef('')
const error = shallowRef('')
const checkError = shallowRef('')
const ownerLabel = computed(() => props.status?.permissionOwnerLabel)
const ownerBundleId = computed(() => props.status?.permissionOwnerBundleId)
const ownerAppPath = computed(() => props.status?.permissionOwnerAppPath)
const screenGranted = computed(() => props.status?.permissions.screenRecording === 'granted')
const axGranted = computed(() => props.status?.permissions.accessibility === 'granted')
const allGranted = computed(() => screenGranted.value && axGranted.value)
const activeStep = computed<GuiPermissionKind>(() => screenGranted.value ? 'accessibility' : 'screen_recording')
const stepTitle = computed(() => screenGranted.value ? '辅助功能' : '屏幕录制')
const initialOwner = shallowRef<string>()
const ownerChanged = computed(() => Boolean(ownerAppPath.value && initialOwner.value !== ownerAppPath.value))
const verified = computed(() => !checkError.value && canGuideCuaPermissions(props.status) &&
  !ownerChanged.value && props.status?.permissions.screenRecording !== 'unknown' &&
  (!screenGranted.value || props.status?.permissions.accessibility !== 'unknown'))
const canReset = computed(() => verified.value && props.status?.daemonRunning && props.status.canSwitchMode)
let session = 0
let openedStep: GuiPermissionKind | undefined
let pollTimer: ReturnType<typeof setTimeout> | undefined

function stopPolling() {
  session++
  clearTimeout(pollTimer)
  polling.value = false
}

async function pollOnce() {
  if (polling.value || busy.value || !props.open) return
  const run = session
  clearTimeout(pollTimer)
  polling.value = true
  let complete = false
  try {
    const next = await getCuaRuntimeStatus(true)
    if (run !== session || busy.value) return
    emit('status-updated', next)
    checkError.value = ''
    if (!canGuideCuaPermissions(next) || next.permissionOwnerAppPath !== initialOwner.value) {
      complete = Boolean(next.permissionOwnerAppPath && next.permissionOwnerAppPath !== initialOwner.value)
      checkError.value = complete ? '授权应用已切换，请关闭引导并重新打开。' : '暂时无法确认授权应用，正在自动复查。'
      return
    }
    const sr = next.permissions.screenRecording
    const ax = next.permissions.accessibility
    if (sr === 'unknown' || (sr === 'granted' && ax === 'unknown')) {
      checkError.value = '暂时无法确认权限，正在自动复查。'
      return
    }
    if (sr === 'granted' && ax === 'granted') {
      notice.value = error.value = ''
      complete = next.ready
      return
    }
    const step = sr === 'granted' ? 'accessibility' : 'screen_recording'
    if (step !== openedStep) {
      openedStep = step
      notice.value = error.value = ''
      try {
        const res = await requestCuaPermissionGrant(step, { expectedAppPath: initialOwner.value })
        if (run === session) emit('status-updated', res.status)
      } catch (cause) {
        if (run === session) error.value = errorMessage(cause)
      }
    }
  } catch (cause) {
    if (run === session) checkError.value = errorMessage(cause)
  } finally {
    if (run === session) {
      polling.value = false
      if (!complete) pollTimer = setTimeout(() => void pollOnce(), 1500)
    }
  }
}

watch(() => props.open, open => {
  stopPolling()
  busy.value = confirmResetOpen.value = troubleshootOpen.value = false
  notice.value = error.value = checkError.value = ''
  initialOwner.value = ownerAppPath.value
  openedStep = undefined
  if (open) void pollOnce()
})

watch([activeStep, ownerAppPath, canReset, allGranted], () => { confirmResetOpen.value = false })
onBeforeUnmount(stopPolling)

async function runAction(
  action: (path: string) => Promise<{ message: string; status?: GuiRuntimeStatus }>,
  reset = false,
) {
  if (!props.open || busy.value || polling.value || allGranted.value || !verified.value || !initialOwner.value) return
  const run = session
  busy.value = true
  clearTimeout(pollTimer)
  notice.value = error.value = ''
  try {
    const res = await action(initialOwner.value)
    if (run !== session) return
    if (res.status) emit('status-updated', res.status)
    notice.value = res.message
    if (reset) openedStep = undefined
  } catch (cause) {
    if (run === session) error.value = errorMessage(cause)
  } finally {
    if (run === session) {
      busy.value = confirmResetOpen.value = false
      void pollOnce()
    }
  }
}

function openSettingsAgain() {
  return runAction(expectedAppPath => requestCuaPermissionGrant(activeStep.value, { expectedAppPath }))
}

function executeReset() {
  const bundleId = ownerBundleId.value
  if (!confirmResetOpen.value || !canReset.value || !bundleId) return
  return runAction(path => resetCuaOwnerTcc(activeStep.value, bundleId, path), true)
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="h-[468px] content-start sm:max-w-md">
      <DialogHeader>
        <DialogTitle>桌面控制权限</DialogTitle>
        <DialogDescription>
          在系统设置中开启对应应用的开关。列表中找不到时，请从访达拖入应用。
        </DialogDescription>
      </DialogHeader>

      <div class="flex items-center justify-center gap-2 py-1">
        <Badge variant="outline" :class="{ 'text-primary': !screenGranted }">
          <CheckCircle2 v-if="screenGranted" class="size-3.5 text-emerald-600" />
          <Monitor v-else class="size-3.5" />屏幕录制
        </Badge>
        <span class="text-xs text-muted-foreground">→</span>
        <Badge variant="outline" :class="{ 'text-primary': screenGranted && !axGranted }">
          <CheckCircle2 v-if="axGranted" class="size-3.5 text-emerald-600" />
          <MousePointer2 v-else class="size-3.5" />辅助功能
        </Badge>
      </div>

      <Alert v-if="checkError || error" variant="destructive" class="text-xs">{{ checkError || error }}</Alert>
      <Alert v-else-if="notice" class="text-xs">{{ notice }}</Alert>

      <div v-if="verified && allGranted" class="py-5 text-center space-y-2">
        <CheckCircle2 class="size-10 mx-auto text-emerald-600" />
        <p class="font-medium text-sm">{{ status?.ready ? '两项权限已开启' : '权限已开启，等待驱动就绪' }}</p>
        <p class="text-xs text-muted-foreground">
          「屏幕录制」与「辅助功能」均已授予给 {{ ownerLabel }}。
        </p>
        <p v-if="!status?.ready" class="text-xs text-muted-foreground">{{ status?.issues.find(issue => issue.severity === 'error')?.message }}</p>
        <Button size="sm" class="mt-2" @click="emit('update:open', false)">{{ status?.ready ? '完成' : '关闭引导' }}</Button>
      </div>

      <div v-else-if="verified" class="space-y-3">
        <div class="rounded-lg border border-dashed border-primary/50 bg-muted/40 p-3.5 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div>
              <div class="text-sm font-semibold">{{ ownerLabel }}</div>
              <div class="text-xs text-muted-foreground break-all">
                {{ ownerAppPath }}
              </div>
            </div>
            <Badge variant="outline">
              {{ stepTitle }}
            </Badge>
          </div>
          <p class="text-xs text-muted-foreground m-0">
            在「隐私与安全性 → {{ stepTitle }}」中开启 <strong>{{ ownerLabel }}</strong>。
          </p>
          <p v-if="!screenGranted" class="text-xs text-muted-foreground m-0">
            若系统要求重启「{{ ownerLabel }}」，请选择「退出并重新打开」。
          </p>
          <div class="flex flex-wrap gap-2 pt-1">
            <Button size="sm" :disabled="busy || polling" @click="runAction(revealCuaOwnerInFinder)">
              <FolderOpen class="size-3.5 mr-1.5" />
              在访达中显示应用
            </Button>
            <Button variant="outline" size="sm" :disabled="busy || polling" @click="openSettingsAgain">
              <ExternalLink class="size-3.5 mr-1.5" />
              再次打开系统设置
            </Button>
          </div>
        </div>

        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>正在自动检查{{ stepTitle }}权限</span>
          <Button variant="ghost" size="sm" class="h-7 px-2 text-xs" :disabled="polling || busy" @click="pollOnce()">
            <RefreshCw class="size-3 mr-1" :class="{ 'animate-spin': polling }" />
            立即检查
          </Button>
        </div>

        <Collapsible v-if="canReset" v-model:open="troubleshootOpen" class="border-t border-border pt-2">
          <CollapsibleTrigger class="text-xs text-muted-foreground hover:text-foreground cursor-pointer">
            拖入后仍显示未授权？排查与清理旧记录
          </CollapsibleTrigger>
          <CollapsibleContent class="pt-2 space-y-2">
            <p class="text-xs text-muted-foreground m-0">
              确认应用路径正确后，可以仅清理 <code>{{ ownerBundleId }}</code> 的{{ stepTitle }}记录。清理后需重新授权。
            </p>
            <div v-if="!confirmResetOpen">
              <Button variant="outline" size="sm" class="text-destructive border-destructive/40" :disabled="busy" @click="confirmResetOpen = true">
                清理当前权限记录
              </Button>
            </div>
            <div v-else class="rounded-md bg-destructive/10 p-2.5 space-y-2">
              <p class="text-xs text-destructive font-medium m-0">
                确认仅清理 {{ ownerBundleId }} 的{{ stepTitle }}记录？
              </p>
              <div class="flex gap-2">
                <Button variant="destructive" size="sm" :disabled="busy || polling" @click="executeReset">确认清理并重开设置</Button>
                <Button variant="ghost" size="sm" :disabled="busy" @click="confirmResetOpen = false">取消</Button>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <Button v-else-if="ownerChanged" variant="outline" @click="emit('update:open', false)">关闭引导</Button>
      <Button v-else variant="outline" :disabled="polling || busy" @click="pollOnce()">重新检查</Button>
    </DialogContent>
  </Dialog>
</template>
