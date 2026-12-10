import { ref, shallowRef } from 'vue'
import { ApiError, apiRequest, sessionHeaders } from './workbench'

export const BOT_MAX_USER_IMAGES_PER_TURN = 6
export const BOT_MAX_USER_IMAGE_BYTES = 10 * 1024 * 1024

export type SupportedUserImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
export type ModelVisionCapability = 'supported' | 'text_only' | 'unknown'

export interface UserImageAttachment {
  mediaId: string
  name: string
  mimeType: SupportedUserImageMime
  bytes: number
  width: number
  height: number
  sha256: string
  createdAt: string
  purged?: boolean
  sourceDeleted?: boolean
  redactedForReadonly?: boolean
}

export interface DraftImageItem {
  localId: string
  mediaId?: string
  name: string
  mimeType: string
  bytes: number
  width?: number
  height?: number
  sha256?: string
  createdAt?: string
  previewUrl?: string
  status: 'uploading' | 'ready' | 'error'
  error?: string
  attachment?: UserImageAttachment
  rawFile?: File
}

export type ChatMediaPurgeMode = 'orphans' | 'archived_history' | 'all_history'

export interface ChatMediaStats {
  rootDir: string
  quotaBytes: number
  totalBytes: number
  fileCount: number
  draftBytes: number
  draftCount: number
  orphanBytes: number
  orphanCount: number
  historyBytes: number
  historyCount: number
  archivedHistoryBytes: number
  archivedHistoryCount: number
  locked: boolean
  lockReason?: string
}

export interface ChatMediaPurgeResult {
  ok: boolean
  mode: ChatMediaPurgeMode
  removedFiles: number
  freedBytes: number
  stats: ChatMediaStats
}

export type LightboxImageSourceKind = 'user_upload' | 'workspace' | 'cua_screenshot' | 'isolated_download'

export interface LightboxImageItem {
  id: string
  /** Authenticated API URL or local blob: URL */
  url: string
  /** If true, `url` is already a ready blob:/data: URL and needs no authenticated fetch */
  directBlobUrl?: boolean
  sourceKind: LightboxImageSourceKind
  name: string
  displayPath?: string
  mimeType?: string
  width?: number
  height?: number
  bytes?: number
  stepTitle?: string
  visionSent?: boolean
  isSvg?: boolean
  downloadUrl?: string
}

export const lightboxSourceLabels: Record<LightboxImageSourceKind, string> = {
  user_upload: '用户上传',
  workspace: '工作区图片',
  cua_screenshot: 'CUA 截图',
  isolated_download: '本轮隔离下载图片',
}

export function userMediaAssetUrl(conversationId: string, mediaId: string): string {
  return `/api/bots/${encodeURIComponent(conversationId)}/media/${encodeURIComponent(mediaId)}`
}

export function logicalMediaAssetUrl(
  conversationId: string,
  jobId: string,
  mediaId: string,
  download = false,
): string {
  return `/api/bots/${encodeURIComponent(conversationId)}/rounds/${encodeURIComponent(jobId)}/logical-media/${encodeURIComponent(mediaId)}${download ? '?download=1' : ''}`
}

export function workspaceImageAssetUrl(conversationId: string, path: string): string {
  return `/api/bots/${encodeURIComponent(conversationId)}/workspace-image?path=${encodeURIComponent(path)}`
}

export function sanitizeDownloadFilename(raw: string | undefined, mimeType?: string): string {
  const normalizedMime = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const extFromMime = normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg'
    ? 'jpg'
    : normalizedMime === 'image/webp'
      ? 'webp'
      : normalizedMime === 'image/gif'
        ? 'gif'
        : normalizedMime.includes('svg')
          ? 'svg'
          : 'png'
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:"*?<>|]/g, '_')
    .trim()
  const base = cleaned.replace(/\.[a-z0-9]{1,8}$/i, '').slice(0, 120) || 'image'
  return `${base}.${extFromMime}`
}

export function formatMediaBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export interface AuthenticatedMediaFetchError {
  status: number
  code: string
  message: string
}

export async function fetchAuthenticatedMediaBlob(
  url: string,
  signal?: AbortSignal,
): Promise<{ blob: Blob; contentType: string }> {
  const res = await fetch(url, { headers: sessionHeaders(), signal })
  if (!res.ok) {
    let code = 'FETCH_FAILED'
    let message = `媒体加载失败（HTTP ${res.status}）`
    try {
      const payload = (await res.json()) as { error?: { code?: string; message?: string }; code?: string; message?: string }
      code = payload.error?.code ?? payload.code ?? code
      message = payload.error?.message ?? payload.message ?? message
    } catch {
      // non-JSON error
    }
    throw Object.assign(new ApiError(message, res.status), { mediaErrorCode: code })
  }
  const blob = await res.blob()
  const contentType = res.headers.get('content-type') || blob.type || 'application/octet-stream'
  return { blob, contentType }
}

export function downloadBlobSafely(blob: Blob, rawFilename: string, mimeType?: string): void {
  const safeName = sanitizeDownloadFilename(rawFilename, mimeType || blob.type)
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = safeName
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Delay revoke so Electron sandbox:true & browsers complete async file handoff safely (FR-05.2)
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl)
  }, 60_000)
}

export async function uploadBotDraftImage(
  conversationId: string,
  file: File,
  signal?: AbortSignal,
): Promise<UserImageAttachment> {
  const headers: Record<string, string> = {
    ...sessionHeaders(),
    'Content-Type': file.type && /^image\/(png|jpeg|webp|gif)$/i.test(file.type)
      ? file.type
      : 'application/octet-stream',
    'X-Yss-Filename': encodeURIComponent(file.name || 'image.png'),
  }
  const res = await fetch(`/api/bots/${encodeURIComponent(conversationId)}/media/upload`, {
    method: 'POST',
    headers,
    body: file,
    signal,
  })
  if (!res.ok) {
    let message = `图片上传失败（HTTP ${res.status}）`
    try {
      const payload = (await res.json()) as { error?: { message?: string }; message?: string }
      message = payload.error?.message ?? payload.message ?? message
    } catch {
      // ignore
    }
    throw new ApiError(message, res.status)
  }
  return (await res.json()) as UserImageAttachment
}

export function deleteBotDraftImage(
  conversationId: string,
  mediaId: string,
): Promise<{ ok: boolean; removed: boolean; freedBytes: number }> {
  return apiRequest(`/api/bots/${encodeURIComponent(conversationId)}/media/draft/${encodeURIComponent(mediaId)}`, {
    method: 'DELETE',
  })
}

export function getChatMediaStats(): Promise<ChatMediaStats> {
  return apiRequest('/api/storage/chat-media/stats')
}

export function purgeChatMedia(mode: ChatMediaPurgeMode, confirm?: boolean): Promise<ChatMediaPurgeResult> {
  return apiRequest('/api/storage/chat-media/purge', {
    method: 'POST',
    body: JSON.stringify({ mode, ...(confirm ? { confirm: true } : {}) }),
  })
}

// ============================================================================
// Global Unified Image Lightbox Store (FR-05: Level-0 Escape + scroll lock)
// ============================================================================

const lightboxOpen = ref(false)
const lightboxItems = shallowRef<LightboxImageItem[]>([])
const lightboxIndex = ref(0)
let lightboxTriggerEl: HTMLElement | null = null
let scrollLockCount = 0
let savedBodyOverflow: string | null = null

function acquireScrollLock(): void {
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  scrollLockCount += 1
}

function releaseScrollLock(): void {
  if (scrollLockCount <= 0) return
  scrollLockCount -= 1
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow ?? ''
    savedBodyOverflow = null
  }
}

export function useImageLightbox() {
  function open(items: LightboxImageItem[], initialIndex = 0, triggerEl?: HTMLElement | null): void {
    if (!items.length) return
    lightboxTriggerEl = triggerEl ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    lightboxItems.value = items
    lightboxIndex.value = Math.max(0, Math.min(initialIndex, items.length - 1))
    if (!lightboxOpen.value) {
      lightboxOpen.value = true
      acquireScrollLock()
    }
  }

  function close(): void {
    if (!lightboxOpen.value) return
    lightboxOpen.value = false
    releaseScrollLock()
    const target = lightboxTriggerEl
    lightboxTriggerEl = null
    if (target && target.isConnected) {
      window.requestAnimationFrame(() => target.focus({ preventScroll: true }))
    }
  }

  function prev(): void {
    if (lightboxItems.value.length <= 1) return
    lightboxIndex.value = (lightboxIndex.value - 1 + lightboxItems.value.length) % lightboxItems.value.length
  }

  function next(): void {
    if (lightboxItems.value.length <= 1) return
    lightboxIndex.value = (lightboxIndex.value + 1) % lightboxItems.value.length
  }

  return {
    isOpen: lightboxOpen,
    items: lightboxItems,
    index: lightboxIndex,
    open,
    close,
    prev,
    next,
  }
}
