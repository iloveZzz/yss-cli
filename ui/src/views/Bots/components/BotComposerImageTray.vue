<script setup lang="ts">
import { computed } from 'vue'
import { AlertCircle, Loader2, RefreshCw, X } from '@lucide/vue'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import { byteLabel } from '@/lib/file-size'
import {
  useImageLightbox,
  userMediaAssetUrl,
  type LightboxImageItem,
  type UserImageAttachment,
} from '@/services/workbench-media'

export interface ComposerPendingImage {
  localId: string
  file: File
  fileName: string
  mime: string
  bytes: number
  previewUrl: string
  status: 'uploading' | 'error'
  error?: string
}

const props = defineProps<{
  conversationId: string
  readyImages: readonly UserImageAttachment[]
  pendingImages: readonly ComposerPendingImage[]
  localPreviews: Readonly<Record<string, string>>
  disabled?: boolean
}>()

const emit = defineEmits<{
  removeReady: [mediaId: string]
  removePending: [localId: string]
  retryPending: [localId: string]
}>()

const lightbox = useImageLightbox()

const totalCount = computed(() => props.readyImages.length + props.pendingImages.length)

const lightboxItems = computed<LightboxImageItem[]>(() =>
  props.readyImages.map((img) => {
    const url = userMediaAssetUrl(props.conversationId, img.mediaId)
    return {
      id: `draft:${img.mediaId}`,
      url: props.localPreviews[img.mediaId] || url,
      directBlobUrl: Boolean(props.localPreviews[img.mediaId]),
      downloadUrl: url,
      sourceKind: 'user_upload',
      name: img.name,
      mimeType: img.mimeType,
      width: img.width,
      height: img.height,
      bytes: img.bytes,
    }
  }),
)

function readyTooltip(img: UserImageAttachment): string {
  const parts = [img.name]
  if (img.width && img.height) parts.push(`${img.width}×${img.height}`)
  if (img.bytes) parts.push(byteLabel(img.bytes))
  return parts.join(' · ')
}

function openReadyLightbox(index: number, event: MouseEvent) {
  if (!lightboxItems.value.length) return
  lightbox.open(lightboxItems.value, index, event.currentTarget instanceof HTMLElement ? event.currentTarget : null)
}
</script>

<template>
  <div v-if="totalCount > 0" class="composer-image-tray" role="region" aria-label="待发送图片">
    <div class="composer-image-strip">
      <div
        v-for="(img, idx) in readyImages"
        :key="img.mediaId"
        class="composer-thumb-slot"
        :title="readyTooltip(img)"
      >
        <button
          v-if="localPreviews[img.mediaId]"
          type="button"
          class="composer-thumb-card"
          :aria-label="`查看大图：${img.name}`"
          @click="openReadyLightbox(idx, $event)"
        >
          <img
            :src="localPreviews[img.mediaId]"
            :alt="img.name"
            class="composer-thumb-img"
            draggable="false"
          />
        </button>
        <div v-else class="composer-thumb-card composer-thumb-auth">
          <AuthenticatedMediaImage
            :url="userMediaAssetUrl(conversationId, img.mediaId)"
            :alt="img.name"
            :download-name="img.name"
            :purged="img.purged"
            :source-deleted="img.sourceDeleted"
            :lightbox-sequence="lightboxItems"
            :lightbox-index="idx"
            compact
          />
        </div>
        <button
          type="button"
          class="composer-thumb-remove"
          :disabled="disabled"
          :aria-label="`移除图片 ${img.name}`"
          title="移除图片"
          @click.stop="emit('removeReady', img.mediaId)"
        >
          <X :size="11" :stroke-width="2.4" aria-hidden="true" />
        </button>
      </div>

      <div
        v-for="item in pendingImages"
        :key="item.localId"
        class="composer-thumb-slot"
        :title="item.status === 'error' ? `${item.fileName}：${item.error || '上传失败'}` : `正在上传 ${item.fileName}…`"
      >
        <div class="composer-thumb-card" :data-error="item.status === 'error' || undefined">
          <img
            :src="item.previewUrl"
            :alt="item.fileName"
            class="composer-thumb-img"
            :class="{ 'composer-thumb-dim': item.status === 'uploading' || item.status === 'error' }"
            draggable="false"
          />
          <div v-if="item.status === 'uploading'" class="composer-thumb-overlay" aria-label="上传中">
            <Loader2 :size="16" class="animate-spin" aria-hidden="true" />
          </div>
          <button
            v-else
            type="button"
            class="composer-thumb-overlay composer-thumb-retry"
            :disabled="disabled"
            :aria-label="`重试上传 ${item.fileName}`"
            title="点击重试上传"
            @click="emit('retryPending', item.localId)"
          >
            <AlertCircle :size="13" aria-hidden="true" />
            <RefreshCw :size="11" aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          class="composer-thumb-remove"
          :disabled="disabled"
          :aria-label="`取消图片 ${item.fileName}`"
          title="移除图片"
          @click.stop="emit('removePending', item.localId)"
        >
          <X :size="11" :stroke-width="2.4" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.composer-image-tray {
  width: 100%;
  padding: 10px 12px 9px;
  border-bottom: 1px solid var(--brand-color-border-secondary);
}

.composer-image-strip {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 10px;
  overflow-x: auto;
  overflow-y: visible;
  padding-top: 5px;
  padding-right: 6px;
  scrollbar-width: thin;
}

.composer-thumb-slot {
  position: relative;
  flex: none;
  width: 58px;
  height: 58px;
}

.composer-thumb-card {
  position: relative;
  display: block;
  width: 58px;
  height: 58px;
  padding: 0;
  border-radius: 10px;
  border: 1px solid var(--brand-color-border-secondary);
  background: var(--brand-color-bg-layout);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.composer-thumb-card:hover {
  border-color: var(--brand-color-primary);
}

.composer-thumb-card[data-error] {
  border-color: var(--brand-color-error);
}

.composer-thumb-auth :deep(.auth-img-frame) {
  width: 58px;
  height: 58px;
  border: none;
  border-radius: 0;
}

.composer-thumb-auth :deep(.auth-img-el) {
  width: 58px;
  height: 58px;
  max-width: 58px !important;
  max-height: 58px !important;
  object-fit: cover;
}

.composer-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.composer-thumb-dim {
  opacity: 0.48;
}

.composer-thumb-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background: color-mix(in srgb, var(--brand-color-bg-container) 56%, transparent);
  color: var(--brand-color-text);
  border: none;
}

.composer-thumb-retry {
  cursor: pointer;
  color: var(--brand-color-error);
}

.composer-thumb-remove {
  position: absolute;
  top: -5px;
  right: -5px;
  z-index: 2;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid var(--brand-color-border-secondary);
  background: color-mix(in srgb, var(--brand-color-bg-elevated) 94%, var(--brand-color-bg-layout));
  color: var(--brand-color-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  cursor: pointer;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.14);
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.composer-thumb-remove:hover:not(:disabled) {
  background: var(--brand-color-bg-container);
  color: var(--brand-color-text);
  border-color: var(--brand-color-border);
}

.composer-thumb-remove:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
