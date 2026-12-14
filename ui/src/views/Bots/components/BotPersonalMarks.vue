<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref } from 'vue'
import { Bookmark } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { fetchPersonalMarks, locatePersonalMark, type MobileMark } from '@/services/workbench-mobile'
const desktop = !!(window as Window & { yssDesktopNavigation?: { mobileAdmin?: unknown } })
  .yssDesktopNavigation?.mobileAdmin
const marks = ref<MobileMark[]>([]),
  error = ref(''),
  busy = ref(false)
const selected = ref<Awaited<ReturnType<typeof locatePersonalMark>>>()
const evidence = ref<HTMLElement>()
const pending = computed(() => marks.value.filter((m) => !m.checkedAt).length)
let generation = 0,
  timer: ReturnType<typeof setInterval>
async function refresh() {
  if (!desktop || document.hidden || busy.value) return
  const stamp = ++generation
  try {
    const data = await fetchPersonalMarks()
    if (stamp !== generation) return
    marks.value = data.marks
    if (!marks.value.some((m) => m.id === selected.value?.id && m.deviceId === selected.value.deviceId))
      selected.value = undefined
  } catch {
    if (stamp === generation) {
      marks.value = []
      selected.value = undefined
    }
  }
}
async function open(m: MobileMark, check = false) {
  if (busy.value) return
  const stamp = ++generation
  busy.value = true
  error.value = ''
  try {
    const match = await locatePersonalMark(m, check ? 'checked' : 'locate')
    if (stamp !== generation) return
    selected.value = { ...m, ...match }
    await nextTick()
    if (
      !check &&
      stamp === generation &&
      !document.hidden &&
      evidence.value?.isConnected &&
      evidence.value.getClientRects().length
    ) {
      evidence.value.scrollIntoView({ block: 'nearest' })
      await locatePersonalMark(m, 'opened')
    }
  } catch {
    selected.value = undefined
    error.value = '无法定位原版证据。请核对设备授权、归档记录或在新版重新选择。'
  } finally {
    busy.value = false
    if (stamp === generation) void refresh()
  }
}
onMounted(() => {
  if (desktop) {
    void refresh()
    timer = setInterval(refresh, 12000)
    window.addEventListener('focus', refresh)
  }
})
onBeforeUnmount(() => {
  generation++
  clearInterval(timer)
  window.removeEventListener('focus', refresh)
})
</script>
<template>
  <details v-if="desktop && marks.length" class="personal-marks rounded-lg border px-3 py-2 text-sm">
    <summary class="cursor-pointer font-medium">
      <Bookmark class="inline size-4" /> 个人续办 · {{ pending }} 项待核对
    </summary>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-for="m in marks" :key="m.deviceId + m.id" class="mt-2 border-t pt-2">
      <div class="flex flex-wrap items-center gap-2">
        <span
          >{{ m.deviceName }} · 原轮 {{ m.jobId.slice(-8) }} ·
          {{ new Date(m.version).toLocaleString() }}</span
        >
        <span class="muted">{{ m.checkedAt ? '个人已核对' : m.openedAt ? '已打开' : '待核对' }}</span>
        <Button size="sm" variant="outline" :disabled="busy" @click="open(m)">打开原版证据</Button>
      </div>
      <p class="whitespace-pre-wrap">{{ m.note }}</p>
      <div
        v-if="m.id === selected?.id && m.deviceId === selected.deviceId"
        :ref="(el) => (evidence = el as HTMLElement)"
        class="mt-2 rounded bg-muted p-3"
      >
        <strong>{{ selected.archived ? '已归档 · ' : '' }}{{ selected.title }} · {{ selected.label }}</strong>
        <p class="my-2 whitespace-pre-wrap">{{ selected.text }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <RouterLink
            :to="{
              path: '/bots',
              query: {
                conversation: m.conversationId,
                round: m.jobId,
                project: m.projectId,
                matter: m.matterId,
                resultVersion: m.version,
                history: selected.archived ? '1' : undefined,
              },
            }"
            >定位原话题</RouterLink
          >
          <Button v-if="!m.checkedAt" :disabled="busy || !m.openedAt" size="sm" @click="open(m, true)"
            >标记已核对</Button
          >
          <small>仅更新个人标记，不执行写回或签收。</small>
        </div>
      </div>
    </section>
  </details>
</template>
<style scoped>
.personal-marks {
  overflow-wrap: anywhere;
  margin-block: 8px;
  max-height: 45vh;
  overflow: auto;
}
</style>
