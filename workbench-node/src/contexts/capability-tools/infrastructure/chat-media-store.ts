import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import { WorkbenchError } from '../../../protocol.js'
import {
  BOT_DEFAULT_CHAT_MEDIA_QUOTA_BYTES,
  BOT_MAX_USER_IMAGE_BYTES,
  type ChatMediaPurgeMode,
  type ChatMediaPurgeResultDto,
  type ChatMediaStatsDto,
  type SupportedUserImageMime,
  type UserImageAttachmentDto,
} from '../../../protocol/contracts/bot-media.js'
import { inspectBitmapBuffer, sanitizeImageFilename } from '../../../kernel/image-processor.js'

export interface ChatMediaIndexEntry {
  mediaId: string
  conversationId: string
  ownerId: string
  channelId?: string
  assistantId?: string
  roundId: string | null
  status: 'draft' | 'bound' | 'purged'
  name: string
  mimeType: SupportedUserImageMime
  ext: 'png' | 'jpg' | 'webp' | 'gif'
  width: number
  height: number
  bytes: number
  sha256: string
  createdAt: string
  updatedAt: string
}

interface ChatMediaIndexFile {
  items: Record<string, ChatMediaIndexEntry>
}

const DEFAULT_ORPHAN_GRACE_MS = 60_000

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new WorkbenchError('INVALID_INPUT', '媒体路径标识无效。', 400)
  }
  return cleaned
}

export type ChatMediaReadResult =
  | {
    ok: true
    buffer: Buffer
    mimeType: SupportedUserImageMime
    name: string
    entry: ChatMediaIndexEntry
  }
  | {
    ok: false
    reason: 'purged' | 'source_deleted' | 'not_found' | 'forbidden'
  }

/**
 * Layered chat image media store (FR-06):
 * Stores user-uploaded draft and round images under `<dataDir>/chat-media/<conversationId>/`
 * completely outside SQLite and core workbench backups.
 */
export class ChatMediaStore {
  readonly rootDir: string
  readonly quotaBytes: number
  private readonly indexPath: string
  private inFlightUploads = 0

  constructor(dataDir: string, quotaBytes = BOT_DEFAULT_CHAT_MEDIA_QUOTA_BYTES) {
    this.rootDir = join(dataDir, 'chat-media')
    this.quotaBytes = quotaBytes
    this.indexPath = join(this.rootDir, 'index.json')
  }

  get activeUploadCount(): number {
    return this.inFlightUploads
  }

  beginUpload(): () => void {
    this.inFlightUploads += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.inFlightUploads = Math.max(0, this.inFlightUploads - 1)
    }
  }

  private cachedIndex?: { mtimeMs: number; size: number; value: ChatMediaIndexFile; totalBytes: number }

  private ensureRoot(): void {
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
  }

  private readIndex(): ChatMediaIndexFile {
    try {
      const stat = lstatSync(this.indexPath)
      if (this.cachedIndex && this.cachedIndex.mtimeMs === stat.mtimeMs && this.cachedIndex.size === stat.size) {
        return this.cachedIndex.value
      }
      const raw = readLocal(this.indexPath, 8 * 1024 * 1024, { privateFile: true }).toString('utf8')
      const parsed = JSON.parse(raw) as ChatMediaIndexFile
      if (parsed && typeof parsed.items === 'object' && parsed.items !== null) {
        let totalBytes = 0
        for (const item of Object.values(parsed.items)) {
          if (item.status !== 'purged') totalBytes += item.bytes
        }
        this.cachedIndex = { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed, totalBytes }
        return parsed
      }
    } catch {
      this.cachedIndex = undefined
      // missing or empty index
    }
    return { items: {} }
  }

  private writeIndex(index: ChatMediaIndexFile): void {
    this.ensureRoot()
    this.cachedIndex = undefined
    publishPrivateFile(this.indexPath, `${JSON.stringify(index, null, 2)}\n`)
  }

  /** Lightweight quota summary backed by index mtime/size cache (zero DB scans). */
  getCachedQuotaSnapshot(): { totalBytes: number; quotaBytes: number } {
    const index = this.readIndex()
    if (this.cachedIndex) {
      return { totalBytes: this.cachedIndex.totalBytes, quotaBytes: this.quotaBytes }
    }
    let totalBytes = 0
    for (const item of Object.values(index.items)) {
      if (item.status !== 'purged') totalBytes += item.bytes
    }
    return { totalBytes, quotaBytes: this.quotaBytes }
  }

  private itemFilePath(entry: Pick<ChatMediaIndexEntry, 'conversationId' | 'mediaId' | 'ext'>): string {
    const convSeg = sanitizeSegment(entry.conversationId)
    const mediaSeg = sanitizeSegment(entry.mediaId)
    return join(this.rootDir, convSeg, `${mediaSeg}.${entry.ext}`)
  }

  private currentTotalBytes(index: ChatMediaIndexFile): number {
    let total = 0
    for (const item of Object.values(index.items)) {
      if (item.status !== 'purged') total += item.bytes
    }
    return total
  }

  uploadDraftImage(input: {
    conversationId: string
    ownerId: string
    channelId?: string
    assistantId?: string
    name?: string
    buffer: Buffer
  }): UserImageAttachmentDto {
    const inspected = inspectBitmapBuffer(input.buffer, {
      maxBytes: BOT_MAX_USER_IMAGE_BYTES,
      label: input.name ? `图片「${input.name}」` : '上传图片',
    })
    const index = this.readIndex()
    const total = this.currentTotalBytes(index)
    if (total + inspected.bytes > this.quotaBytes) {
      throw new WorkbenchError(
        'CHAT_MEDIA_QUOTA_EXCEEDED',
        '对话上传图片媒体空间已达上限，请前往「本机设置 → 存储维护」清理空间后再上传。',
        413,
      )
    }
    const mediaId = `img_${randomBytes(12).toString('hex')}`
    const now = new Date().toISOString()
    const sha256 = createHash('sha256').update(input.buffer).digest('hex')
    const safeName = sanitizeImageFilename(input.name, inspected.ext)
    const entry: ChatMediaIndexEntry = {
      mediaId,
      conversationId: input.conversationId,
      ownerId: input.ownerId,
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.assistantId ? { assistantId: input.assistantId } : {}),
      roundId: null,
      status: 'draft',
      name: safeName,
      mimeType: inspected.mimeType,
      ext: inspected.ext,
      width: inspected.width,
      height: inspected.height,
      bytes: inspected.bytes,
      sha256,
      createdAt: now,
      updatedAt: now,
    }

    this.ensureRoot()
    const convDir = join(this.rootDir, sanitizeSegment(input.conversationId))
    mkdirSync(convDir, { recursive: true, mode: 0o700 })
    const filePath = this.itemFilePath(entry)
    writeFileSync(filePath, input.buffer, { mode: 0o600 })
    index.items[mediaId] = entry
    this.writeIndex(index)

    return this.toAttachmentDto(entry)
  }

  toAttachmentDto(entry: ChatMediaIndexEntry): UserImageAttachmentDto {
    return {
      mediaId: entry.mediaId,
      name: entry.name,
      mimeType: entry.mimeType,
      bytes: entry.bytes,
      width: entry.width,
      height: entry.height,
      sha256: entry.sha256,
      createdAt: entry.createdAt,
      ...(entry.status === 'purged' ? { purged: true } : {}),
    }
  }

  getEntry(mediaId: string): ChatMediaIndexEntry | null {
    const index = this.readIndex()
    return index.items[mediaId] ?? null
  }

  /**
   * Validates that every mediaId belongs to `conversationId` and is eligible for draft save
   * (status === 'draft' and not purged).
   */
  validateDraftAttachments(conversationId: string, mediaIds: string[]): UserImageAttachmentDto[] {
    if (!mediaIds.length) return []
    const index = this.readIndex()
    const result: UserImageAttachmentDto[] = []
    for (const mediaId of mediaIds) {
      const entry = index.items[mediaId]
      if (!entry || entry.conversationId !== conversationId) {
        throw new WorkbenchError('FORBIDDEN', `图片附件「${mediaId}」不属于当前会话或已失效。`, 403)
      }
      if (entry.status !== 'draft') {
        throw new WorkbenchError('CONFLICT', `图片附件「${entry.name}」已绑定至历史轮次或已被清理，请重新上传。`, 409)
      }
      const filePath = this.itemFilePath(entry)
      if (!existsSync(filePath)) {
        throw new WorkbenchError('NOT_FOUND', `草稿图片「${entry.name}」原文件已缺失，请移除后重新上传。`, 404)
      }
      result.push(this.toAttachmentDto(entry))
    }
    return result
  }

  /**
   * Immediately deletes a draft image and releases its quota when removed by the user.
   */
  removeDraftImage(conversationId: string, mediaId: string): { removed: boolean, freedBytes: number } {
    const index = this.readIndex()
    const entry = index.items[mediaId]
    if (!entry || entry.conversationId !== conversationId) {
      return { removed: false, freedBytes: 0 }
    }
    if (entry.status !== 'draft') {
      throw new WorkbenchError('CONFLICT', '已发送轮次的图片不可通过草稿删除接口移除。', 409)
    }
    const filePath = this.itemFilePath(entry)
    try {
      rmSync(filePath, { force: true })
    } catch {
      // ignore
    }
    delete index.items[mediaId]
    this.writeIndex(index)
    return { removed: true, freedBytes: entry.bytes }
  }

  /**
   * Atomically binds draft images to a newly accepted round (idempotent for same roundId).
   */
  bindDraftImagesToRound(conversationId: string, roundId: string, mediaIds: string[]): UserImageAttachmentDto[] {
    if (!mediaIds.length) return []
    // Stage changes outside the cached index until every attachment passes.
    const items = { ...this.readIndex().items }
    const now = new Date().toISOString()
    const bound: UserImageAttachmentDto[] = []
    for (const mediaId of mediaIds) {
      const entry = items[mediaId]
      if (!entry || entry.conversationId !== conversationId) {
        throw new WorkbenchError('FORBIDDEN', `图片附件「${mediaId}」不属于当前会话。`, 403)
      }
      if (entry.status === 'bound' && entry.roundId === roundId) {
        bound.push(this.toAttachmentDto(entry))
        continue
      }
      if (entry.status !== 'draft') {
        throw new WorkbenchError('CONFLICT', `图片附件「${entry.name}」不可重复绑定。`, 409)
      }
      const filePath = this.itemFilePath(entry)
      if (!existsSync(filePath)) {
        throw new WorkbenchError('NOT_FOUND', `图片附件「${entry.name}」文件不存在，请重新上传。`, 404)
      }
      const next: ChatMediaIndexEntry = { ...entry, status: 'bound', roundId, updatedAt: now }
      items[mediaId] = next
      bound.push(this.toAttachmentDto(next))
    }
    this.writeIndex({ items })
    return bound
  }

  /** The caller must have closed the request against acceptance and verified that no job exists. */
  restoreUnacceptedImages(conversationId: string, roundId: string, mediaIds: string[]): void {
    if (!conversationId || !roundId || !mediaIds.length) return
    const items = { ...this.readIndex().items }
    const now = new Date().toISOString()
    let changed = false
    for (const mediaId of mediaIds) {
      const entry = items[mediaId]
      if (entry?.status !== 'bound' || entry.mediaId !== mediaId ||
          entry.conversationId !== conversationId || entry.roundId !== roundId) continue
      try {
        const buffer = readLocal(this.itemFilePath(entry), BOT_MAX_USER_IMAGE_BYTES, { privateFile: true })
        if (buffer.length !== entry.bytes || createHash('sha256').update(buffer).digest('hex') !== entry.sha256) continue
      } catch {
        // Do not resurrect missing, inaccessible or replaced files.
        continue
      }
      items[mediaId] = { ...entry, status: 'draft', roundId: null, updatedAt: now }
      changed = true
    }
    if (changed) this.writeIndex({ items })
  }

  /**
   * Reads a stored user image verifying conversation ownership or surviving branch lineage.
   */
  readImage(
    mediaId: string,
    access: {
      conversationId: string
      allowedSourceConversationIds?: readonly string[]
      roundId?: string
    },
  ): ChatMediaReadResult {
    const index = this.readIndex()
    const entry = index.items[mediaId]
    if (!entry) {
      return { ok: false, reason: 'not_found' }
    }
    const allowedConvs = new Set<string>([
      access.conversationId,
      ...(access.allowedSourceConversationIds ?? []),
    ])
    if (!allowedConvs.has(entry.conversationId)) {
      return { ok: false, reason: 'forbidden' }
    }
    if (access.roundId && entry.roundId && entry.roundId !== access.roundId) {
      return { ok: false, reason: 'forbidden' }
    }
    if (entry.status === 'purged') {
      return { ok: false, reason: 'purged' }
    }
    const filePath = resolve(this.itemFilePath(entry))
    const rootResolved = resolve(this.rootDir)
    if (!filePath.startsWith(`${rootResolved}${sep}`)) {
      return { ok: false, reason: 'forbidden' }
    }
    try {
      const st = lstatSync(filePath)
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, reason: 'forbidden' }
      }
      const buffer = readFileSync(filePath)
      return {
        ok: true,
        buffer,
        mimeType: entry.mimeType,
        name: entry.name,
        entry,
      }
    } catch {
      return { ok: false, reason: 'not_found' }
    }
  }

  /**
   * Hydrates attachment DTOs with current purged/sourceDeleted flags so bubbles gracefully degrade.
   */
  annotateAttachments(
    attachments: readonly UserImageAttachmentDto[],
    existingConversationIds?: ReadonlySet<string>,
  ): UserImageAttachmentDto[] {
    if (!attachments.length) return []
    const index = this.readIndex()
    return attachments.map(att => {
      const entry = index.items[att.mediaId]
      if (!entry) {
        return { ...att, sourceDeleted: true }
      }
      if (entry.status === 'purged') {
        return { ...att, purged: true }
      }
      if (existingConversationIds && !existingConversationIds.has(entry.conversationId)) {
        return { ...att, sourceDeleted: true }
      }
      return { ...att, purged: undefined, sourceDeleted: undefined }
    })
  }

  stats(context: {
    activeDraftMediaIds: ReadonlySet<string>
    archivedConversationIds: ReadonlySet<string>
    locked: boolean
    lockReason?: string
  }): ChatMediaStatsDto {
    const index = this.readIndex()
    let totalBytes = 0
    let fileCount = 0
    let draftBytes = 0
    let draftCount = 0
    let orphanBytes = 0
    let orphanCount = 0
    let historyBytes = 0
    let historyCount = 0
    let archivedHistoryBytes = 0
    let archivedHistoryCount = 0

    for (const item of Object.values(index.items)) {
      if (item.status === 'purged') continue
      totalBytes += item.bytes
      fileCount += 1
      if (item.status === 'draft') {
        if (context.activeDraftMediaIds.has(item.mediaId)) {
          draftBytes += item.bytes
          draftCount += 1
        } else {
          orphanBytes += item.bytes
          orphanCount += 1
        }
      } else {
        historyBytes += item.bytes
        historyCount += 1
        if (context.archivedConversationIds.has(item.conversationId)) {
          archivedHistoryBytes += item.bytes
          archivedHistoryCount += 1
        }
      }
    }

    return {
      rootDir: this.rootDir,
      quotaBytes: this.quotaBytes,
      totalBytes,
      fileCount,
      draftBytes,
      draftCount,
      orphanBytes,
      orphanCount,
      historyBytes,
      historyCount,
      archivedHistoryBytes,
      archivedHistoryCount,
      locked: context.locked,
      ...(context.lockReason ? { lockReason: context.lockReason } : {}),
    }
  }

  purge(
    mode: ChatMediaPurgeMode,
    context: {
      activeDraftMediaIds: ReadonlySet<string>
      archivedConversationIds: ReadonlySet<string>
      gracePeriodMs?: number
    },
  ): ChatMediaPurgeResultDto {
    const index = this.readIndex()
    const graceMs = context.gracePeriodMs ?? DEFAULT_ORPHAN_GRACE_MS
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    let removedFiles = 0
    let freedBytes = 0

    for (const [mediaId, item] of Object.entries(index.items)) {
      if (item.status === 'purged') continue
      if (mode === 'orphans') {
        if (item.status !== 'draft') continue
        if (context.activeDraftMediaIds.has(mediaId)) continue
        const createdMs = Date.parse(item.createdAt)
        if (Number.isFinite(createdMs) && nowMs - createdMs < graceMs) continue
        try {
          rmSync(this.itemFilePath(item), { force: true })
        } catch {
          // ignore
        }
        removedFiles += 1
        freedBytes += item.bytes
        delete index.items[mediaId]
      } else if (mode === 'archived_history') {
        if (item.status !== 'bound') continue
        if (!context.archivedConversationIds.has(item.conversationId)) continue
        try {
          rmSync(this.itemFilePath(item), { force: true })
        } catch {
          // ignore
        }
        removedFiles += 1
        freedBytes += item.bytes
        item.status = 'purged'
        item.updatedAt = nowIso
      } else if (mode === 'all_history') {
        if (item.status !== 'bound') continue
        try {
          rmSync(this.itemFilePath(item), { force: true })
        } catch {
          // ignore
        }
        removedFiles += 1
        freedBytes += item.bytes
        item.status = 'purged'
        item.updatedAt = nowIso
      }
    }

    this.writeIndex(index)
    return {
      ok: true,
      mode,
      removedFiles,
      freedBytes,
      stats: this.stats({
        activeDraftMediaIds: context.activeDraftMediaIds,
        archivedConversationIds: context.archivedConversationIds,
        locked: false,
      }),
    }
  }

  /**
   * Permanent entity deletion cascade cleanup (NEVER called on Category B!).
   */
  deleteByOwner(filter: { conversationId?: string, channelId?: string, assistantId?: string }): {
    removedFiles: number
    freedBytes: number
  } {
    const index = this.readIndex()
    let removedFiles = 0
    let freedBytes = 0
    const removedConvs = new Set<string>()

    for (const [mediaId, item] of Object.entries(index.items)) {
      const matched =
        (filter.conversationId && item.conversationId === filter.conversationId)
        || (filter.channelId && item.channelId === filter.channelId)
        || (filter.assistantId && item.assistantId === filter.assistantId)
      if (!matched) continue
      if (item.status !== 'purged') {
        try {
          rmSync(this.itemFilePath(item), { force: true })
        } catch {
          // ignore
        }
        removedFiles += 1
        freedBytes += item.bytes
      }
      removedConvs.add(item.conversationId)
      delete index.items[mediaId]
    }

    for (const convId of removedConvs) {
      try {
        const remaining = Object.values(index.items).some(i => i.conversationId === convId)
        if (!remaining) {
          rmSync(join(this.rootDir, sanitizeSegment(convId)), { recursive: true, force: true })
        }
      } catch {
        // ignore
      }
    }

    if (removedFiles > 0 || removedConvs.size > 0) {
      this.writeIndex(index)
    }
    return { removedFiles, freedBytes }
  }
}
