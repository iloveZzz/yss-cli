<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Download, ImageOff, Loader2, ShieldAlert } from '@lucide/vue'
import {
  downloadBlobSafely,
  fetchAuthenticatedMediaBlob,
  useImageLightbox,
  type LightboxImageItem,
} from '@/services/workbench-media'

const props = withDefaults(defineProps<{
  url: string
  directBlobUrl?: boolean
  alt?: string
  caption?: string
  badge?: string
  badgeTone?: 'info' | 'muted' | 'svg'
  compact?: boolean
  purged?: boolean
  sourceDeleted?: boolean
  redactedForReadonly?: boolean
  lightboxItem?: LightboxImageItem
  lightboxSequence?: LightboxImageItem[]
  lightboxIndex?: number
  downloadUrl?: string
  downloadName?: string
}>(), {
  alt: '图片',
  compact: false,
})

const containerEl = shallowRef<HTMLElement>()
const triggerEl = shallowRef<HTMLButtonElement>()
const visible = ref(false)
const loading = ref(false)
const objectUrl = ref<string | null>(null)
const errorState = ref<{ code: string; message: string } | null>(null)
const downloading = ref(false)

let observer: IntersectionObserver | null = null
let activeAbort: AbortController | null = null
const lightbox = useImageLightbox()

const staticPlaceholder = computed(() => {
  if (props.redactedForReadonly) return '只读视图不展示原始图片'
  if (props.purged) return '原图已从本机存储维护清理'
  if (props.sourceDeleted) return '原会话已删除，历史原图不可用'
  return null
})

function revokeCurrent(): void {
  if (objectUrl.value && !props.directBlobUrl) {
    URL.revokeObjectURL(objectUrl.value)
  }
  objectUrl.value = null
}

async function loadImage(): Promise<void> {
  if (staticPlaceholder.value || !props.url) return
  if (props.directBlobUrl) {
    objectUrl.value = props.url
    errorState.value = null
    return
  }
  activeAbort?.abort()
  activeAbort = new AbortController()
  loading.value = true
  errorState.value = null
  try {
    const { blob } = await fetchAuthenticatedMediaBlob(props.url, activeAbort.signal)
    revokeCurrent()
    objectUrl.value = URL.createObjectURL(blob)
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return
    const code = (err as { mediaErrorCode?: string })?.mediaErrorCode ?? 'LOAD_FAILED'
    const message = err instanceof Error ? err.message : '图片不可用'
    errorState.value = { code, message }
  } finally {
    loading.value = false
  }
}

watch([visible, () => props.url, staticPlaceholder], ([isVisible]) => {
  if (isVisible && !staticPlaceholder.value && !objectUrl.value && !loading.value) {
    void loadImage()
  }
})

watch(() => props.url, () => {
  revokeCurrent()
  errorState.value = null
  if (visible.value && !staticPlaceholder.value) {
    void loadImage()
  }
})

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined' || !containerEl.value) {
    visible.value = true
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) {
      visible.value = true
      observer?.disconnect()
      observer = null
    }
  }, { rootMargin: '200px' })
  observer.observe(containerEl.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  activeAbort?.abort()
  revokeCurrent()
})

function handleOpenLightbox(): void {
  if (!objectUrl.value || staticPlaceholder.value) return
  const item: LightboxImageItem = props.lightboxItem ?? {
    id: props.url,
    url: props.url,
    directBlobUrl: props.directBlobUrl,
    sourceKind: 'workspace',
    name: props.alt || 'image.png',
  }
  const sequence = props.lightboxSequence?.length ? props.lightboxSequence : [item]
  const idx = props.lightboxIndex ?? Math.max(0, sequence.findIndex(i => i.id === item.id))
  lightbox.open(sequence, idx, triggerEl.value ?? null)
}

async function handleDownloadOversized(): Promise<void> {
  const target = props.downloadUrl || props.url
  if (!target || downloading.value) return
  downloading.value = true
  try {
    const { blob, contentType } = await fetchAuthenticatedMediaBlob(target)
    downloadBlobSafely(blob, props.downloadName || props.alt || 'image.png', contentType)
  } catch {
    // non-fatal
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <div ref="containerEl" class="auth-media-wrap" :class="{ 'is-compact': compact }">
    <div v-if="staticPlaceholder" class="auth-media-placeholder">
      <ImageOff :size="14" aria-hidden="true" />
      <span>{{ staticPlaceholder }}</span>
    </div>

    <div v-else-if="errorState" class="auth-media-placeholder is-error">
      <ShieldAlert :size="14" aria-hidden="true" />
      <span>{{ errorState.code === 'MEDIA_PURGED' ? '原图已从本机存储维护清理' : errorState.message }}</span>
      <button
        v-if="errorState.code === 'INLINE_PREVIEW_TOO_LARGE' && downloadUrl"
        type="button"
        class="auth-media-dl-btn"
        :disabled="downloading"
        @click="handleDownloadOversized"
      >
        <Download :size="12" aria-hidden="true" />
        {{ downloading ? '下载中…' : '下载原图' }}
      </button>
    </div>

    <button
      v-else
      ref="triggerEl"
      type="button"
      class="auth-media-trigger"
      :class="{ 'is-loading': loading && !objectUrl }"
      :aria-label="`查看大图：${alt}`"
      @click="handleOpenLightbox"
    >
      <div v-if="!objectUrl" class="auth-media-skeleton">
        <Loader2 v-if="loading" :size="16" class="spin" aria-hidden="true" />
      </div>
      <img v-else :src="objectUrl" :alt="alt" class="auth-media-img" loading="lazy" />
      <span v-if="badge" class="auth-media-badge" :data-tone="badgeTone ?? 'muted'">{{ badge }}</span>
    </button>

    <span v-if="caption && objectUrl && !compact" class="auth-media-caption">{{ caption }}</span>
  </div>
</template>

<style scoped>
.auth-media-wrap {
  display: inline-flex;
  flex-direction: column;
  gap: 4px;
  max-width: 100%;
  min-width: 0;
}
.auth-media-trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--yss-colors-border, #e4e6eb);
  border-radius: 10px;
  overflow: hidden;
  background: var(--brand-color-bg-subtle, #f5f5f6);
  cursor: zoom-in;
  max-width: min(100%, 460px);
  max-height: 320px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.auth-media-trigger:hover {
  border-color: var(--brand-color-primary, #3e6ae1);
  box-shadow: 0 2px 10px rgba(37, 39, 43, 0.08);
}
.is-compact .auth-media-trigger {
  border-radius: 8px;
  height: 68px;
  min-width: 68px;
  max-width: 120px;
  max-height: 68px;
}
.auth-media-img {
  display: block;
  max-width: 100%;
  max-height: 320px;
  object-fit: contain;
}
.is-compact .auth-media-img {
  height: 68px;
  width: auto;
  max-width: 120px;
  object-fit: cover;
}
.auth-media-skeleton {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 160px;
  height: 110px;
  color: var(--brand-color-text-secondary, #6b7280);
}
.is-compact .auth-media-skeleton {
  width: 68px;
  height: 68px;
}
.auth-media-badge {
  position: absolute;
  inset-block-end: 4px;
  inset-inline-end: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  line-height: 1.5;
  font-weight: 500;
  background: rgba(24, 26, 31, 0.72);
  color: #fff;
  backdrop-filter: blur(4px);
}
.auth-media-badge[data-tone='info'] {
  background: rgba(62, 106, 225, 0.88);
}
.auth-media-badge[data-tone='svg'] {
  background: rgba(92, 65, 196, 0.86);
}
.auth-media-caption {
  font-size: 11px;
  color: var(--brand-color-text-secondary, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 440px;
}
.auth-media-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px dashed var(--yss-colors-border, #d8dce3);
  background: var(--brand-color-bg-subtle, #f7f8fa);
  color: var(--brand-color-text-secondary, #6b7280);
  font-size: 12px;
}
.auth-media-placeholder.is-error {
  border-color: rgba(217, 119, 6, 0.35);
}
.auth-media-dl-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--yss-colors-border, #d8dce3);
  background: #fff;
  color: var(--brand-color-text, #25272b);
  font-size: 11px;
  cursor: pointer;
}
.spin {
  animation: auth-media-spin 1s linear infinite;
}
@keyframes auth-media-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
