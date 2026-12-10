<script setup lang="ts">
import { computed, inject } from 'vue'
import type { ImageNode } from 'stream-markdown-parser'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import {
  logicalMediaAssetUrl,
  workspaceImageAssetUrl,
  type LightboxImageItem,
} from '@/services/workbench-media'
import { assistantMediaContextKey } from '../schemas/assistant-visual-host'

const props = defineProps<{ node: ImageNode }>()

const mediaContext = inject(assistantMediaContextKey, undefined)

const rawSrc = computed(() => (props.node.src ?? '').trim())
const altText = computed(() => (props.node.alt ?? '').trim())

type ResolvedImageSource =
  | { kind: 'loading' }
  | { kind: 'readonly' }
  | { kind: 'blocked_external'; display: string }
  | { kind: 'blocked_invalid'; reason: string }
  | {
      kind: 'logical' | 'workspace'
      url: string
      downloadUrl: string
      fileName: string
      sourceKind: 'workspace' | 'cua_screenshot'
      displayPath?: string
      badge?: string
      badgeTone?: 'info' | 'muted' | 'svg'
      isSvg: boolean
    }

const CONTROLLED_WORKSPACE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg)$/i
const SAFE_LOGICAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_HOME_MEMBER_RE = /^home-member:\/\/([A-Za-z0-9._-]+)\/(.+)$/

function redactExternalUrl(raw: string): string {
  try {
    const parsed = new URL(raw)
    return `${parsed.origin}${parsed.pathname.slice(0, 48)}${parsed.pathname.length > 48 ? '…' : ''}`
  } catch {
    return raw.slice(0, 64)
  }
}

function fileNameFromPath(path: string, fallback: string): string {
  const clean = path.split(/[?#]/, 1)[0] ?? ''
  const seg = clean.split('/').filter(Boolean).at(-1)
  return seg || fallback
}

const resolved = computed<ResolvedImageSource>(() => {
  if (props.node.loading) return { kind: 'loading' }
  const src = rawSrc.value
  if (!src) return { kind: 'blocked_invalid', reason: '图片地址为空' }

  if (/^https?:\/\//i.test(src)) {
    return { kind: 'blocked_external', display: redactExternalUrl(src) }
  }
  if (/^(?:data|javascript|vbscript|file|blob):/i.test(src) || src.startsWith('/') || src.startsWith('\\')) {
    return { kind: 'blocked_invalid', reason: '仅允许本轮受控媒体或工作区相对图片路径' }
  }

  const convId = mediaContext?.conversationId
  const roundId = mediaContext?.roundId
  if (mediaContext?.readOnlyDsh) {
    return { kind: 'readonly' }
  }

  if (src.startsWith('yss-media://')) {
    const mediaId = src.slice('yss-media://'.length).trim()
    if (!SAFE_LOGICAL_ID_RE.test(mediaId)) {
      return { kind: 'blocked_invalid', reason: '受控媒体标识无效' }
    }
    if (!convId || !roundId) {
      return { kind: 'blocked_invalid', reason: '缺少当前会话上下文，暂不可加载受控图片' }
    }
    const url = logicalMediaAssetUrl(convId, roundId, mediaId)
    return {
      kind: 'logical',
      url,
      downloadUrl: logicalMediaAssetUrl(convId, roundId, mediaId, true),
      fileName: altText.value || `${mediaId}.png`,
      sourceKind: 'cua_screenshot',
      displayPath: src,
      isSvg: false,
    }
  }

  if (src.startsWith('home-member://')) {
    const match = SAFE_HOME_MEMBER_RE.exec(src)
    if (!match || !CONTROLLED_WORKSPACE_EXT_RE.test(match[2] ?? '')) {
      return { kind: 'blocked_invalid', reason: 'Home 成员图片路径不受支持' }
    }
    if (!convId) {
      return { kind: 'blocked_invalid', reason: '缺少会话上下文，暂不可读取工作区图片' }
    }
    const isSvg = /\.svg$/i.test(match[2] ?? '')
    const url = workspaceImageAssetUrl(convId, src)
    return {
      kind: 'workspace',
      url,
      downloadUrl: url,
      fileName: fileNameFromPath(match[2] ?? '', altText.value || 'workspace-image'),
      sourceKind: 'workspace',
      displayPath: src,
      badge: isSvg ? 'SVG' : undefined,
      badgeTone: isSvg ? 'svg' : undefined,
      isSvg,
    }
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(src)) {
    return { kind: 'blocked_invalid', reason: '不支持的图片协议' }
  }

  const cleanRel = src.split(/[?#]/, 1)[0] ?? ''
  if (!cleanRel || !CONTROLLED_WORKSPACE_EXT_RE.test(cleanRel) || cleanRel.includes('\\')) {
    return { kind: 'blocked_invalid', reason: '仅支持工作区相对图片（PNG/JPEG/WebP/GIF/SVG）' }
  }
  if (!convId) {
    return { kind: 'blocked_invalid', reason: '缺少会话上下文，暂不可读取工作区图片' }
  }
  const isSvg = /\.svg$/i.test(cleanRel)
  const url = workspaceImageAssetUrl(convId, cleanRel)
  return {
    kind: 'workspace',
    url,
    downloadUrl: url,
    fileName: fileNameFromPath(cleanRel, altText.value || 'workspace-image'),
    sourceKind: 'workspace',
    displayPath: cleanRel,
    badge: isSvg ? 'SVG' : undefined,
    badgeTone: isSvg ? 'svg' : undefined,
    isSvg,
  }
})

const lightboxItem = computed<LightboxImageItem | undefined>(() => {
  const item = resolved.value
  if (item.kind !== 'logical' && item.kind !== 'workspace') return undefined
  return {
    id: `${item.kind}:${rawSrc.value}`,
    url: item.url,
    downloadUrl: item.downloadUrl,
    sourceKind: item.sourceKind,
    name: item.fileName,
    displayPath: item.displayPath,
    isSvg: item.isSvg,
  }
})
</script>

<template>
  <span v-if="resolved.kind === 'loading'" class="controlled-img-inline-muted">
    [正在接收图片{{ altText ? `：${altText}` : '' }}…]
  </span>
  <span v-else-if="resolved.kind === 'readonly'" class="controlled-img-blocked" role="note">
    <span class="controlled-img-blocked-title">只读模式已脱敏隐藏受控图片</span>
    <span v-if="altText" class="controlled-img-blocked-sub">{{ altText }}</span>
  </span>
  <span v-else-if="resolved.kind === 'blocked_external'" class="controlled-img-blocked" role="note">
    <span class="controlled-img-blocked-title">已阻止自动加载外部图片</span>
    <span class="controlled-img-blocked-sub">
      {{ altText ? `${altText} · ` : '' }}{{ resolved.display }}
    </span>
  </span>
  <span v-else-if="resolved.kind === 'blocked_invalid'" class="controlled-img-blocked" role="note">
    <span class="controlled-img-blocked-title">{{ resolved.reason }}</span>
    <span v-if="altText" class="controlled-img-blocked-sub">{{ altText }}</span>
  </span>
  <figure v-else class="controlled-img-figure">
    <AuthenticatedMediaImage
      :url="resolved.url"
      :download-url="resolved.downloadUrl"
      :alt="altText || resolved.fileName"
      :download-name="resolved.fileName"
      :badge="resolved.badge"
      :badge-tone="resolved.badgeTone"
      :lightbox-item="lightboxItem"
    />
    <figcaption v-if="altText" class="controlled-img-caption">{{ altText }}</figcaption>
  </figure>
</template>

<style scoped>
.controlled-img-figure {
  display: inline-flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0;
  max-width: 100%;
}

.controlled-img-caption {
  font-size: 12px;
  color: var(--brand-color-text-tertiary);
  line-height: 1.4;
}

.controlled-img-inline-muted {
  color: var(--brand-color-text-tertiary);
  font-size: 12px;
}

.controlled-img-blocked {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
  margin: 6px 0;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px dashed var(--brand-color-border-secondary);
  background: var(--brand-color-bg-layout);
  max-width: 100%;
  vertical-align: middle;
}

.controlled-img-blocked-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--brand-color-text-secondary);
}

.controlled-img-blocked-sub {
  font-size: 11px;
  color: var(--brand-color-text-tertiary);
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
</style>
