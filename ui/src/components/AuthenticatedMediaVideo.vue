<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { Loader2, VideoOff } from '@lucide/vue'
import { fetchAuthenticatedMediaBlob } from '@/services/workbench-media'

const props = defineProps<{
  url: string
  label?: string
}>()

const loading = ref(false)
const objectUrl = ref<string | null>(null)
const errorMessage = ref<string | null>(null)
let activeAbort: AbortController | null = null

function revoke(): void {
  if (objectUrl.value) {
    URL.revokeObjectURL(objectUrl.value)
    objectUrl.value = null
  }
}

async function loadVideo(): Promise<void> {
  if (!props.url) return
  activeAbort?.abort()
  activeAbort = new AbortController()
  revoke()
  loading.value = true
  errorMessage.value = null
  try {
    const { blob } = await fetchAuthenticatedMediaBlob(props.url, activeAbort.signal)
    objectUrl.value = URL.createObjectURL(blob)
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    errorMessage.value = err instanceof Error ? err.message : '轨迹视频加载失败'
  } finally {
    loading.value = false
  }
}

watch(() => props.url, () => {
  void loadVideo()
}, { immediate: true })

onBeforeUnmount(() => {
  activeAbort?.abort()
  revoke()
})
</script>

<template>
  <div class="auth-video-wrap">
    <div v-if="loading" class="auth-video-state">
      <Loader2 :size="15" class="spin" aria-hidden="true" />
      <span>正在加载轨迹视频…</span>
    </div>
    <div v-else-if="errorMessage" class="auth-video-state is-error">
      <VideoOff :size="15" aria-hidden="true" />
      <span>{{ errorMessage }}</span>
    </div>
    <video
      v-else-if="objectUrl"
      :src="objectUrl"
      controls
      playsinline
      preload="metadata"
      class="auth-video-player"
      :aria-label="label || '本轮轨迹视频'"
    />
  </div>
</template>

<style scoped>
.auth-video-wrap {
  width: 100%;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--yss-colors-border, #e4e6eb);
  background: #111318;
}
.auth-video-player {
  display: block;
  width: 100%;
  max-height: 280px;
  background: #111318;
}
.auth-video-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px 12px;
  color: #cbd5e1;
  font-size: 12px;
}
.auth-video-state.is-error {
  color: #fca5a5;
}
.spin {
  animation: auth-video-spin 1s linear infinite;
}
@keyframes auth-video-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
