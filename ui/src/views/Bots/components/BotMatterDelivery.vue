<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { Play, Square } from '@lucide/vue'
import { experienceItems, type ExperienceState } from '@yss/protocol/contracts/bot-matter-experience.js'
import { Button } from '@/components/ui/button'
import { getDesktopBrowserBridge } from '@/services/desktop-browser'
import { errorMessage } from '@/services/workbench'
import { matterExperience, type ChannelMatter } from '@/services/workbench-matters'
import BotMatterFeedback from './BotMatterFeedback.vue'

const props = defineProps<{ item:ChannelMatter; busy:boolean }>()
const emit = defineEmits<{ repair:[id:string]; refresh:[] }>()
const snapshot = shallowRef<ExperienceState>()
const instance = computed(() => snapshot.value?.instance)
const delivered = computed(() => props.item.status === 'completed')
const runnable = computed(() => !!props.item.isolation?.application && (delivered.value ||
  experienceItems(props.item).some(row => row.who === 'self' && row.proof && !row.observation)))
const starting = ref(false)
const stopping = ref(false)
const notice = ref('')
const error = ref('')
const visible = useDocumentVisibility()
const following = computed(() => starting.value || !!instance.value || snapshot.value?.messages.some(m => m.repair &&
  !['completed','terminated'].includes(m.repair.status)))
let read:AbortController | undefined
let disposed = false
onScopeDispose(() => { disposed = true; read?.abort() })

async function refresh() {
  if (read || disposed || stopping.value || visible.value !== 'visible') return
  const request = read = new AbortController()
  try {
    const result = await matterExperience(props.item,{ action:'status' },request.signal)
    if (!request.signal.aborted) snapshot.value = result
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (read === request) read = undefined
  }
}
const { pause,resume } = useIntervalFn(refresh,5000,{ immediate:false })
watch([following,visible],() => following.value && visible.value === 'visible' ? resume() : pause(),{ immediate:true })
watch([visible,delivered],() => void refresh(),{ immediate:true })
function received(result:ExperienceState,repair:boolean) {
  read?.abort()
  notice.value = ''
  snapshot.value = result
  if (repair) emit('refresh')
}

async function run() {
  if (!runnable.value || props.busy || starting.value || stopping.value) return
  starting.value = true
  notice.value = error.value = ''
  const bridge = getDesktopBrowserBridge()
  let popup:Window | null = null
  try {
    if (!bridge) {
      popup = window.open('about:blank','_blank')
      if (popup) {
        popup.opener = null
        popup.document.title = '准备受测版'
        popup.document.body.textContent = '正在核对受测原件并启动本机应用…'
      }
    }
    void refresh()
    const result = await matterExperience(props.item,{ action:'start' })
    if (disposed || stopping.value) { popup?.close(); return }
    read?.abort()
    snapshot.value = result
    const url = result.instance?.url
    if (!url || result.instance?.state !== 'ready') throw new Error('体验已结束，请重新核对。')
    if (bridge) bridge.openExternalUrl(url)
    else if (popup && !popup.closed) popup.location.replace(url)
    else notice.value = '应用已就绪，请允许弹出窗口后重新打开体验。'
  } catch (cause) {
    popup?.close()
    if (!disposed && !stopping.value) {
      error.value = errorMessage(cause)
      void refresh()
    }
  } finally { starting.value = false }
}

async function stop() {
  if (!instance.value || stopping.value) return
  read?.abort()
  stopping.value = true
  error.value = notice.value = ''
  try {
    const result = await matterExperience(props.item,{ action:'stop',instanceId:instance.value.id })
    snapshot.value = result
    notice.value = result.notice ?? ''
  } catch (cause) { error.value = errorMessage(cause) }
  finally { stopping.value = false; void refresh() }
}
</script>

<template>
  <Button v-if="runnable" size="sm" type="button" :disabled="busy || starting || stopping || (!!instance && instance.state !== 'ready')" @click="run">
    <Play />{{ starting || instance?.state === 'preparing' ? '正在准备…' : instance ? '打开体验' : '运行受测版' }}
  </Button>
  <Button v-if="instance" size="sm" type="button" variant="outline" :disabled="stopping || instance.state === 'stopping'" @click="stop">
    <Square />{{ stopping || instance.state === 'stopping' ? '正在停止…' : '停止体验' }}
  </Button>
  <BotMatterFeedback v-if="delivered" :item="item" :busy="busy || starting || stopping"
    :messages="snapshot?.messages ?? []" :prior-issues="snapshot?.priorIssues" @repair="emit('repair',$event)" @received="received" />
  <p v-if="instance" role="status" class="order-last w-full text-xs text-muted-foreground">
    <template v-if="instance.state === 'ready'">本机示例数据 · {{ new Date(instance.expiresAt).toLocaleTimeString('zh-CN') }} 自动停止</template>
    <template v-else-if="instance.state === 'unknown'">退出结果待核对，请再次停止本次体验。</template>
    <template v-else-if="instance.state === 'preparing'">正在核对受测原件并启动应用…</template>
  </p>
  <p v-if="notice" role="status" class="order-last w-full text-xs text-muted-foreground">{{ notice }}</p>
  <p v-if="error" role="alert" class="order-last w-full text-xs text-destructive">{{ error }}</p>
</template>
