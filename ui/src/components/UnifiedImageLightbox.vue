<script setup lang="ts">
import { layoutZoom } from '@/lib/layout-geometry'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Download, Loader2, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from '@lucide/vue'
import {
  downloadBlobSafely,
  fetchAuthenticatedMediaBlob,
  formatMediaBytes,
  lightboxSourceLabels,
  useImageLightbox,
} from '@/services/workbench-media'

const lightbox = useImageLightbox()
const backdrop = useTemplateRef<HTMLElement>('backdrop')
watch(lightbox.isOpen, open => {
  if (open) backdrop.value?.querySelector<HTMLButtonElement>('.yss-lb-close')?.focus({ preventScroll: true })
}, { flush: 'post' })
const currentItem = computed(() => lightbox.items.value[lightbox.index.value] ?? null)
const totalCount = computed(() => lightbox.items.value.length)

const scale = ref(1)
const translateX = ref(0)
const translateY = ref(0)
const dragging = ref(false)
let dragStartX = 0
let dragStartY = 0
let dragOriginX = 0
let dragOriginY = 0

const loading = ref(false)
const errorText = ref<string | null>(null)
const currentBlob = shallowRef<Blob | null>(null)
const currentContentType = ref<string>('')
const displayUrl = ref<string | null>(null)
const saveFeedback = ref<string | null>(null)
let activeAbort: AbortController | null = null
let ownedObjectUrl: string | undefined
let saveTimer: number | null = null

function resetTransform(): void {
  scale.value = 1
  translateX.value = 0
  translateY.value = 0
}

function revokeDisplay(): void {
  if (ownedObjectUrl) URL.revokeObjectURL(ownedObjectUrl)
  ownedObjectUrl = undefined
  displayUrl.value = null
  currentBlob.value = null
  currentContentType.value = ''
}

async function loadCurrent(): Promise<void> {
  const item = currentItem.value
  activeAbort?.abort()
  activeAbort = null
  loading.value = false
  dragging.value = false
  revokeDisplay()
  resetTransform()
  errorText.value = null
  saveFeedback.value = null
  if (!item || !lightbox.isOpen.value) return
  if (item.directBlobUrl) {
    displayUrl.value = item.url
    return
  }
  const controller = new AbortController()
  activeAbort = controller
  loading.value = true
  try {
    const { blob, contentType } = await fetchAuthenticatedMediaBlob(item.url, controller.signal)
    if (controller.signal.aborted) return
    currentBlob.value = blob
    currentContentType.value = contentType
    ownedObjectUrl = URL.createObjectURL(blob)
    displayUrl.value = ownedObjectUrl
  } catch (err) {
    if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return
    errorText.value = err instanceof Error ? err.message : '图片加载失败'
  } finally {
    if (activeAbort === controller) loading.value = false
  }
}

watch([() => lightbox.isOpen.value, currentItem], () => {
  if (lightbox.isOpen.value) {
    void loadCurrent()
  } else {
    activeAbort?.abort()
    revokeDisplay()
  }
})

function zoomIn(): void {
  scale.value = Math.min(3, Math.round((scale.value + 0.25) * 100) / 100)
}

function zoomOut(): void {
  scale.value = Math.max(0.5, Math.round((scale.value - 0.25) * 100) / 100)
  if (scale.value <= 1) {
    translateX.value = 0
    translateY.value = 0
  }
}

function toggleFitOrActual(): void {
  if (scale.value === 1 && translateX.value === 0 && translateY.value === 0) {
    scale.value = 1.5
  } else {
    resetTransform()
  }
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  if (event.deltaY < 0) zoomIn()
  else zoomOut()
}

function onPointerDown(event: PointerEvent): void {
  if (scale.value <= 1) return
  dragging.value = true
  dragStartX = event.clientX
  dragStartY = event.clientY
  dragOriginX = translateX.value
  dragOriginY = translateY.value
  ;(event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  const zoom = layoutZoom(document.documentElement)
  translateX.value = dragOriginX + (event.clientX - dragStartX) / zoom
  translateY.value = dragOriginY + (event.clientY - dragStartY) / zoom
}

function onPointerUp(): void {
  dragging.value = false
}

async function handleSave(): Promise<void> {
  const item = currentItem.value
  if (!item) return
  try {
    let blob = currentBlob.value
    let contentType = currentContentType.value || item.mimeType
    if (!blob) {
      const targetUrl = item.downloadUrl || item.url
      const isDirectTarget = targetUrl.startsWith('blob:') || targetUrl.startsWith('data:')
      if (isDirectTarget) {
        const res = await fetch(targetUrl)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        blob = await res.blob()
        contentType = blob.type || contentType
      } else {
        const fetched = await fetchAuthenticatedMediaBlob(targetUrl)
        blob = fetched.blob
        contentType = fetched.contentType
      }
    }
    downloadBlobSafely(blob, item.name, contentType)
    if (!lightbox.isOpen.value || currentItem.value !== item) return
    saveFeedback.value = '已触发保存'
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => { saveFeedback.value = null }, 2200)
  } catch {
    if (lightbox.isOpen.value && currentItem.value === item) saveFeedback.value = '保存失败'
  }
}

// Level-0 capture-phase Escape & keyboard navigation so lower Canvas/Trace Escape listeners NEVER fire (FR-05.2)
function onWindowKeydown(event: KeyboardEvent): void {
  if (!lightbox.isOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    lightbox.close()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Tab' && backdrop.value) {
    const buttons = [...backdrop.value.querySelectorAll<HTMLButtonElement>('button:enabled')]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length
    event.preventDefault()
    event.stopImmediatePropagation()
    buttons[next]?.focus({ preventScroll: true })
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopImmediatePropagation()
    lightbox.prev()
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopImmediatePropagation()
    lightbox.next()
  } else if (event.key === '+' || event.key === '=') {
    event.stopImmediatePropagation()
    event.preventDefault()
    zoomIn()
  } else if (event.key === '-') {
    event.stopImmediatePropagation()
    event.preventDefault()
    zoomOut()
  } else if (event.key === '0') {
    event.stopImmediatePropagation()
    event.preventDefault()
    resetTransform()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown, { capture: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, { capture: true })
  if (saveTimer) window.clearTimeout(saveTimer)
  activeAbort?.abort()
  revokeDisplay()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="workbench-surface">
      <div
        v-if="lightbox.isOpen.value && currentItem"
        ref="backdrop"
        class="yss-lightbox-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="`图片检视：${currentItem.name}`"
        @click.self="lightbox.close()"
      >
        <header class="yss-lightbox-topbar">
          <div class="yss-lightbox-counter">
            <span class="yss-lightbox-source">{{ lightboxSourceLabels[currentItem.sourceKind] }}</span>
            <span v-if="totalCount > 1" class="yss-lightbox-seq">{{ lightbox.index.value + 1 }} / {{ totalCount }}</span>
            <span v-if="currentItem.isSvg" class="yss-lightbox-tag is-svg">矢量图安全隔离视图</span>
            <span v-if="currentItem.sourceKind === 'cua_screenshot'" class="yss-lightbox-tag" :class="{ 'is-sent': currentItem.visionSent }">
              {{ currentItem.visionSent ? '已发模型' : '仅本机回显' }}
            </span>
          </div>

          <div class="yss-lightbox-actions">
            <button type="button" class="yss-lb-btn" aria-label="缩小" :disabled="scale <= 0.5" @click="zoomOut">
              <ZoomOut :size="16" />
            </button>
            <button type="button" class="yss-lb-btn yss-lb-pct" aria-label="重置缩放" @click="resetTransform">
              {{ Math.round(scale * 100) }}%
            </button>
            <button type="button" class="yss-lb-btn" aria-label="放大" :disabled="scale >= 3" @click="zoomIn">
              <ZoomIn :size="16" />
            </button>
            <button type="button" class="yss-lb-btn" aria-label="切换适应或放大" @click="toggleFitOrActual">
              <Minimize2 v-if="scale > 1" :size="15" />
              <Maximize2 v-else :size="15" />
            </button>
            <button type="button" class="yss-lb-btn" aria-label="保存图片" @click="handleSave">
              <Download :size="15" />
              <span class="yss-lb-btn-text" aria-live="polite">{{ saveFeedback || '保存图片' }}</span>
            </button>
            <button type="button" class="yss-lb-btn yss-lb-close" aria-label="关闭灯箱" @click="lightbox.close()">
              <X :size="18" />
            </button>
          </div>
        </header>

        <div class="yss-lightbox-stage" @wheel="onWheel" @click.self="lightbox.close()">
          <button
            v-if="totalCount > 1"
            type="button"
            class="yss-lb-nav is-prev"
            aria-label="上一张"
            @click.stop="lightbox.prev()"
          >
            <ChevronLeft :size="22" />
          </button>

          <div v-if="loading" class="yss-lightbox-status">
            <Loader2 :size="24" class="spin" />
            <span>正在加载图片…</span>
          </div>
          <div v-else-if="errorText" class="yss-lightbox-status is-error">
            <span>{{ errorText }}</span>
          </div>
          <div
            v-else-if="displayUrl"
            class="yss-lightbox-canvas"
            :class="{ 'is-pannable': scale > 1, 'is-dragging': dragging }"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
          >
            <img
              :src="displayUrl"
              :alt="currentItem.name"
              class="yss-lightbox-img"
              draggable="false"
              :style="{ transform: `translate(${translateX}px, ${translateY}px) scale(${scale})` }"
            />
          </div>

          <button
            v-if="totalCount > 1"
            type="button"
            class="yss-lb-nav is-next"
            aria-label="下一张"
            @click.stop="lightbox.next()"
          >
            <ChevronRight :size="22" />
          </button>
        </div>

        <footer class="yss-lightbox-meta">
          <span class="yss-lightbox-name" :title="currentItem.displayPath || currentItem.name">
            {{ currentItem.displayPath || currentItem.name }}
          </span>
          <span v-if="currentItem.stepTitle" class="yss-lightbox-step">{{ currentItem.stepTitle }}</span>
          <span v-if="currentItem.width && currentItem.height" class="yss-lightbox-dim">
            {{ currentItem.width }} × {{ currentItem.height }}
          </span>
          <span v-if="currentItem.bytes" class="yss-lightbox-size">{{ formatMediaBytes(currentItem.bytes) }}</span>
        </footer>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.yss-lightbox-backdrop {
  container: lightbox / inline-size;
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  flex-direction: column;
  background: rgba(15, 18, 24, 0.84);
  backdrop-filter: blur(10px);
  color: #f8fafc;
}
.yss-lightbox-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  background: rgba(15, 18, 24, 0.55);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}
.yss-lightbox-counter {
  display: flex;
  flex-wrap: wrap;
  white-space: nowrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.yss-lightbox-source {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  font-weight: 500;
}
.yss-lightbox-seq {
  color: rgba(248, 250, 252, 0.78);
  font-variant-numeric: tabular-nums;
}
.yss-lightbox-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.25);
  color: #e2e8f0;
  font-size: 11px;
}
.yss-lightbox-tag.is-sent {
  background: rgba(62, 106, 225, 0.78);
  color: #fff;
}
.yss-lightbox-tag.is-svg {
  background: rgba(124, 58, 237, 0.72);
  color: #fff;
}
.yss-lightbox-actions {
  display: flex;
  flex-wrap: wrap;
  white-space: nowrap;
  align-items: center;
  gap: 6px;
}
.yss-lb-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
  font-size: 12px;
  cursor: pointer;
}
.yss-lb-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.18);
}
.yss-lb-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.yss-lb-pct {
  min-width: 52px;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}
.yss-lb-close {
  padding: 0 7px;
}
.yss-lightbox-stage {
  container-type: size;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 20px 56px;
}
.yss-lightbox-canvas {
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  max-height: 100%;
  user-select: none;
}
.yss-lightbox-canvas.is-pannable {
  cursor: grab;
}
.yss-lightbox-canvas.is-dragging {
  cursor: grabbing;
}
.yss-lightbox-img {
  max-width: 100cqw;
  max-height: 100cqh;
  object-fit: contain;
  border-radius: 6px;
  transition: transform 90ms ease-out;
}
.is-dragging .yss-lightbox-img {
  transition: none;
}
.yss-lb-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(15, 18, 24, 0.65);
  color: #fff;
  cursor: pointer;
}
.yss-lb-nav:hover {
  background: rgba(255, 255, 255, 0.22);
}
.yss-lb-nav.is-prev { left: 14px; }
.yss-lb-nav.is-next { right: 14px; }
.yss-lightbox-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: rgba(248, 250, 252, 0.85);
}
.yss-lightbox-status.is-error {
  color: #fca5a5;
}
.yss-lightbox-meta {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 18px;
  font-size: 12px;
  color: rgba(248, 250, 252, 0.82);
  background: rgba(15, 18, 24, 0.55);
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}
.yss-lightbox-name {
  max-width: min(60vw, 520px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
@container lightbox (width < 600px) {
  .yss-lightbox-topbar { padding: 8px 10px; gap: 6px; }
  .yss-lightbox-actions { width: 100%; gap: 4px; }
  .yss-lb-btn { height: 34px; justify-content: center; padding: 0 7px; }
  .yss-lb-close { margin-inline-start: auto; }
  .yss-lightbox-stage { padding: 10px; }
  .yss-lightbox-stage:has(.yss-lb-nav) { padding-inline: 40px; }
  .yss-lb-nav { width: 32px; height: 32px; }
  .yss-lb-nav.is-prev { left: 4px; }
  .yss-lb-nav.is-next { right: 4px; }
  .yss-lightbox-meta { padding: 8px; gap: 4px 10px; overflow-wrap: anywhere; }
}
@container lightbox (width < 332px) {
  .yss-lb-btn { padding-inline: 5px; }
  .yss-lb-btn-text { font-size: 11px; }
}
@media (prefers-reduced-motion: reduce) {
  .yss-lightbox-img { transition: none; }
}
.spin {
  animation: yss-lb-spin 1s linear infinite;
}
@keyframes yss-lb-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
