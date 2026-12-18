<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { ArrowUpRight, Minimize2, Monitor, Power, RefreshCw } from '@lucide/vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { desktopService, type DesktopServiceAction, type DesktopServiceView } from '@/services/desktop-service'

type Prompt = 'quit' | 'stop' | 'disable'
const { startChanges, stopChanges } = useWorkbench()
const state = shallowRef<DesktopServiceView>()
const busy = ref<DesktopServiceAction>()
const error = ref('')
const modal = ref<Prompt>()
const { displayed: shownPrompt, release } = useDialogSnapshot(() => modal.value)
const changed = ref(false)
const reviewed = ref(false)
const section = ref<HTMLElement>()
let trigger: HTMLElement | null = null
let unsubscribe: (() => void) | undefined
let disposed = false
let refreshPending = false

const serviceLabel = computed(() => {
  const view = state.value
  if (!view) return '核对中'
  if (view.mode === 'unknown') return '服务待核实'
  if (view.waiting) return '等待空闲，尚未生效'
  if (view.failure) return '常驻未生效'
  return { daemon: '常驻已生效', desktop: '随桌面运行', external: '由外部服务管理', stopped: '服务已停止' }[view.mode]
})
const connectionLabel = computed(() => {
  switch (state.value?.mode) {
    case 'stopped': return '手机当前无法连接'
    case 'unknown': return '连接状态待核实'
    case 'external': return '服务由其他入口启动'
    default: return '退出桌面后仍可连接'
  }
})
const description = computed(() => {
  const view = state.value
  if (!view || view.failure) return view?.failure
  if (view.waiting) return '空闲后自动切换，现在请先退托盘。'
  return {
    desktop: '当前随桌面退出，关闭窗口可退到托盘。',
    daemon: '普通任务继续运行，窗口操作需重开桌面。',
    external: '退出桌面不会停止服务。请从原启动入口管理。',
    stopped: '配对仍保留。可手动恢复服务，不会重派已中断的任务。',
    unknown: '请核对本机停服记录。',
  }[view.mode]
})
const stops = computed(() => shownPrompt.value === 'stop' || (shownPrompt.value === 'quit' && state.value?.mode === 'desktop'))
const affected = computed(() => stops.value ? state.value?.tasks : shownPrompt.value === 'quit' ? state.value?.desktopTasks : [])
const consequence = computed(() => {
  if (shownPrompt.value === 'disable') return state.value?.mode === 'stopped'
    ? '取消两项长期设置。本次服务保持停止，配对不受影响。'
    : '取消两项长期设置，恢复随桌面退出。不会立即停止服务或删除设备。'
  if (shownPrompt.value === 'stop') return '手机会断开，配对和登录偏好保留。可手动启动，或按设置在下次本人登录时恢复。'
  if (stops.value) return '常驻尚未生效。彻底退出将结束服务，手机将无法连接。'
  return state.value?.mode === 'stopped' ? '服务保持停止。' : '普通任务继续运行，依赖窗口的操作需回到桌面。'
})
const actionLabel = computed(() => {
  if (shownPrompt.value === 'disable') return '关闭两项设置'
  if (shownPrompt.value === 'stop') return affected.value?.length ? '中止任务并停止' : '确认停止'
  return affected.value?.length ? '中止任务并退出' : '确认退出桌面'
})
const reasons = { stop: '停止本次服务', quit: '退出桌面', switch: '切换工作台', restart: '重启桌面' }
const outcome: Record<string, string> = {
  completed: '已完成', succeeded: '已完成', answered: '已答复', failed: '执行失败', expired: '已失效',
  interrupted: '已中止', stopped: '已中止', canceled: '已中止', cancelled: '已中止', recoveryRequired: '待恢复',
}
function taskStatus(status: string) {
  return status === 'waitingInput' ? '等待答复' : status === 'stopping' ? '中止中' : '执行中'
}
function focusCancel() {
  document.getElementById('service-cancel')?.focus()
}
function restoreFocus() {
  if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus()
  else section.value?.focus()
}

async function run(action: DesktopServiceAction, enabled?: boolean) {
  if (!desktopService || busy.value || disposed) return false
  busy.value = action
  error.value = ''
  const pause = action === 'stop' || (action === 'quit' && state.value?.mode === 'desktop')
  if (pause) stopChanges()
  try {
    const result = await desktopService.run({
      action, revision: state.value?.revision, interrupt: !!affected.value?.length, enabled,
    })
    if (disposed) return false
    if (result.error) throw new Error(result.error)
    if (result.view) {
      const previous = state.value
      state.value = result.view
      const mode = result.view.mode
      if (mode !== 'external' && previous?.mode !== mode && (previous || mode === 'unknown' || mode === 'stopped')) {
        window.dispatchEvent(new CustomEvent('yss:service-mode', { detail: result.view.mode }))
      }
      if (modal.value && (result.view.changed || (action === 'status' && previous?.revision !== result.view.revision))) {
        reviewed.value = false
        changed.value = true
        void nextTick(focusCancel)
        return false
      }
    }
    return true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '未能核对服务，请重试。'
    return false
  } finally {
    busy.value = undefined
    if (pause && state.value?.mode !== 'stopped') startChanges()
    if (refreshPending && !modal.value) refresh()
  }
}
function refresh() {
  refreshPending = !!busy.value || !!modal.value
  if (!refreshPending) void run('status')
}
async function ask(action: Prompt) {
  const source = document.activeElement as HTMLElement | null
  if (!await run('status')) return
  if (state.value?.mode === 'unknown') return
  trigger = source
  changed.value = reviewed.value = false
  modal.value = action
}
function dismiss() {
  if (busy.value) return
  modal.value = undefined
  if (refreshPending) refresh()
}
async function confirm() {
  if (!modal.value || (changed.value && !reviewed.value)) return
  if (await run(modal.value)) dismiss()
}

useEventListener(window, 'focus', refresh)
onMounted(() => {
  unsubscribe = desktopService?.subscribe?.(refresh)
  refresh()
})
onBeforeUnmount(() => { disposed = true; unsubscribe?.() })
</script>

<template>
  <section v-if="desktopService" ref="section" aria-label="服务与启动" tabindex="-1">
    <Card class="gap-3 p-4 shadow-none">
      <header class="flex flex-wrap items-center gap-2">
        <Monitor class="size-4" aria-hidden="true" /><h3 class="text-sm font-semibold">服务与启动</h3>
        <Badge variant="secondary" aria-live="polite">{{ serviceLabel }}</Badge>
        <Button class="ml-auto" variant="ghost" size="icon-sm" aria-label="核对服务状态" :disabled="!!busy" @click="refresh">
          <Spinner v-if="busy" /><RefreshCw v-else />
        </Button>
      </header>
      <Skeleton v-if="!state && busy" class="h-14 w-full" />
      <template v-if="state">
        <div class="divide-y rounded-lg border text-[13px]">
          <div class="flex flex-wrap items-center gap-3 p-3">
            <div class="min-w-48 flex-1">
              <strong class="font-medium">{{ connectionLabel }}</strong>
              <p class="text-muted-foreground mt-1 text-xs">{{ description }}</p>
            </div>
            <Button v-if="state.mode === 'unknown'" variant="outline" size="sm" :disabled="!!busy" @click="refresh">核对停止结果</Button>
            <Button v-else-if="state.mode === 'stopped'" variant="outline" size="sm" :disabled="!!busy" @click="run('start')">手动启动服务</Button>
            <Button v-else-if="state.mode === 'desktop'" variant="outline" size="sm" :disabled="!!busy" @click="run(state.waiting ? 'cancel' : 'enable')">
              {{ state.waiting ? '取消等待' : state.failure ? '重试常驻' : '开启常驻' }}
            </Button>
            <Button v-else-if="state.mode === 'daemon'" variant="ghost" size="sm" :disabled="!!busy" @click="ask('disable')">关闭常驻及自启</Button>
          </div>
          <div v-if="state.persistent && state.mode !== 'desktop'" class="flex flex-wrap items-center gap-2 p-3">
            <Checkbox id="service-login" :model-value="state.login.enabled" :disabled="!!busy || !state.login.available || state.mode === 'unknown'"
              @update:model-value="run('login', $event === true)" />
            <Label for="service-login">本人登录后自动恢复服务</Label>
            <span class="text-muted-foreground text-xs">不重跑中断任务</span>
            <Button v-if="state.mode === 'stopped'" variant="ghost" :disabled="!!busy" @click="ask('disable')">关闭常驻及自启</Button>
            <Button v-if="state.login.requested && !state.login.enabled" variant="ghost" size="sm"
              :disabled="!!busy || state.mode === 'unknown'" @click="run('login', false)">取消登录恢复申请</Button>
            <p v-if="state.login.notice" class="text-muted-foreground w-full text-xs">{{ state.login.notice }}</p>
          </div>
        </div>
        <section v-if="state.records.length" aria-label="本机操作记录" class="text-xs">
          <h4 class="mb-2 font-medium">本机操作记录</h4>
          <div class="max-h-52 divide-y overflow-auto rounded-lg border" tabindex="0">
            <div v-for="record in state.records" :key="record.id" class="space-y-1 p-3 wrap-anywhere">
              <p>{{ new Date(record.at).toLocaleString() }} · 本机操作人 {{ record.actor }} · {{ reasons[record.reason] }}</p>
              <p v-for="task in record.tasks" :key="task.id" class="text-muted-foreground">
                {{ task.id.slice(0, 8) }} · {{ task.title }}（{{ taskStatus(task.status) }}）· {{ outcome[task.result] ?? '待核实' }}
              </p>
              <p v-if="record.devices.length" class="text-muted-foreground">设备 · {{ record.devices.map(item => item.name + ' · ' + item.id.slice(0, 8)).join('、') }}</p>
              <p>{{ record.service === 'stopped' ? '服务已停止' : '停服待核实' }}<span v-if="record.verifiedAt"> · 已核实 {{ new Date(record.verifiedAt).toLocaleString() }}</span></p>
            </div>
          </div>
        </section>
        <footer class="flex flex-wrap items-center justify-end gap-2">
          <Button v-if="state.mode === 'daemon'" variant="ghost" size="sm" class="text-destructive mr-auto" :disabled="!!busy" @click="ask('stop')">
            <Power />停止本次服务
          </Button>
          <Button variant="ghost" size="sm" :disabled="!!busy" @click="run('tray')"><Minimize2 />退托盘</Button>
          <Button variant="outline" size="sm" :disabled="!!busy || state.mode === 'unknown'" @click="ask('quit')">退出桌面<ArrowUpRight /></Button>
        </footer>
      </template>
      <p v-if="error && !modal" class="text-destructive text-xs" role="alert">{{ error }}</p>
    </Card>
    <Dialog :open="!!modal" @update:open="!$event && dismiss()">
      <DialogContent :show-close-button="false" @open-auto-focus.prevent="focusCancel" @close-auto-focus.prevent="release(); restoreFocus()">
        <DialogHeader>
          <DialogTitle>{{ shownPrompt === 'disable' ? '关闭常驻及自启？' : shownPrompt === 'stop' ? '停止本次服务？' : '退出桌面？' }}</DialogTitle>
          <DialogDescription>{{ consequence }}</DialogDescription>
        </DialogHeader>
        <p v-if="changed" role="alert" class="text-destructive text-sm">影响已变化，尚未停止。请重新确认。</p>
        <div v-if="stops || affected?.length" class="max-h-[42vh] divide-y overflow-auto rounded-lg border text-[13px]" tabindex="0">
          <div v-for="task in affected" :key="task.id" class="p-3 wrap-anywhere">{{ task.id.slice(0, 8) }} · {{ task.title }} · {{ taskStatus(task.status) }}</div>
          <p v-if="!affected?.length" class="p-3">没有运行中或待答任务</p>
          <p v-if="stops" class="p-3 wrap-anywhere">{{ state?.devices.length ? '设备 · ' + state.devices.map(item => item.name + ' · ' + item.id.slice(0, 8)).join('、') : '暂无配对设备' }}</p>
        </div>
        <p v-if="affected?.length" class="text-destructive text-xs">以上任务会被中止，恢复后不会自动重派。</p>
        <div v-if="changed" class="flex items-center gap-2">
          <Checkbox id="service-review" v-model="reviewed" />
          <Label for="service-review">已核对变更后的任务与设备</Label>
        </div>
        <p v-if="error" class="text-destructive text-xs" role="alert">{{ error }}</p>
        <DialogFooter>
          <Button id="service-cancel" variant="outline" size="sm" :disabled="!!busy" @click="dismiss">取消</Button>
          <Button v-if="modal === 'quit' && (stops || affected?.length)" size="sm" :disabled="!!busy" @click="dismiss(); run('tray')">先退托盘</Button>
          <Button size="sm" :variant="stops || affected?.length || modal === 'disable' ? 'destructive' : 'default'"
            :disabled="!!busy || (changed && !reviewed) || state?.mode === 'unknown'" @click="confirm">
            <Spinner v-if="busy" />{{ actionLabel }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>
