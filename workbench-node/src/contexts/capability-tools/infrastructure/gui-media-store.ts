import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { publishPrivateFile, readLocal } from '../../../kernel/app-paths.js'
import type {
  GuiEvidenceItemDto,
  GuiMediaStatsDto,
} from '../../../protocol/contracts/gui-control.js'

export const DEFAULT_GUI_MEDIA_QUOTA_BYTES = 512 * 1024 * 1024 // 512 MiB
export const MAX_SINGLE_DOWNLOAD_BYTES = 25 * 1024 * 1024 // 25 MiB
export const MAX_ROUND_DOWNLOAD_BYTES = 64 * 1024 * 1024 // 64 MiB

const SECRET_RULES: ReadonlyArray<{ re: RegExp; replace: (...args: string[]) => string }> = [
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: () => '[已脱敏私钥]',
  },
  {
    re: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
    replace: m => (m.length <= 8 ? '***' : `${m.slice(0, 4)}***${m.slice(-2)}`),
  },
  {
    re: /(\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_full, prefix, secret) => `${prefix}${secret.length <= 8 ? '***' : `${secret.slice(0, 4)}***${secret.slice(-2)}`}`,
  },
  {
    re: /(\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_TOKEN|REFRESH_TOKEN|PASSWORD|PASSWD|CLIENT_SECRET|DB_PASSWORD|AWS_SECRET_ACCESS_KEY|TOKEN|SECRET)\b\s*[:=]\s*['"]?)([A-Za-z0-9._+/=-]{8,})(['"]?)/gi,
    replace: (_full, prefix, secret, suffix) =>
      `${prefix}${secret.length <= 8 ? '***' : `${secret.slice(0, 4)}***${secret.slice(-2)}`}${suffix}`,
  },
  {
    re: /\b(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
    replace: (_full, prefix, secret, suffix) =>
      `${prefix}${secret.length <= 8 ? '***' : `${secret.slice(0, 4)}***${secret.slice(-2)}`}${suffix}`,
  },
]

export function redactGuiSecretString(raw: string): string {
  let out = raw
  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0
    out = out.replace(rule.re, (...args: unknown[]) => {
      const strs = args.filter((a): a is string => typeof a === 'string')
      return rule.replace(...strs)
    })
  }
  return out
}

export function redactGuiUnknown(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth-limit]'
  if (typeof value === 'string') return redactGuiSecretString(value)
  if (Array.isArray(value)) return value.map(item => redactGuiUnknown(item, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (/(?:password|passwd|secret|secure_value|credential)/i.test(key) && typeof val === 'string') {
        out[key] = '[已脱敏]'
      } else {
        out[key] = redactGuiUnknown(val, depth + 1)
      }
    }
    return out
  }
  return value
}

export interface GuiMediaOwnerMeta {
  jobId: string
  conversationId?: string
  channelId?: string
  assistantId?: string
  createdAt: string
}

interface GuiMediaIndexFile {
  rounds: Record<string, GuiMediaOwnerMeta>
}

function sanitizeId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`无效的媒体目录标识：${raw}`)
  }
  return cleaned
}

function measureDir(dir: string): { totalBytes: number; downloadBytes: number } {
  if (!existsSync(dir)) return { totalBytes: 0, downloadBytes: 0 }
  let totalBytes = 0
  let downloadBytes = 0
  const walk = (cur: string, inDownloads: boolean) => {
    try {
      for (const name of readdirSync(cur)) {
        const full = join(cur, name)
        const st = lstatSync(full)
        if (st.isSymbolicLink()) continue
        if (st.isDirectory()) {
          walk(full, inDownloads || name === 'downloads')
        } else if (st.isFile()) {
          totalBytes += st.size
          if (inDownloads) downloadBytes += st.size
        }
      }
    } catch {
      // ignore
    }
  }
  walk(dir, false)
  return { totalBytes, downloadBytes }
}

/**
 * Layered GUI media store (FR-06.1):
 * Keeps heavy PNGs, click annotations, redacted recording JSONs, MP4 videos, and
 * isolated downloads under `<dataDir>/gui-media/<jobId>/` — outside SQLite and core backups.
 */
export class GuiMediaStore {
  readonly rootDir: string
  readonly quotaBytes: number
  private readonly indexPath: string

  constructor(dataDir: string, quotaBytes = DEFAULT_GUI_MEDIA_QUOTA_BYTES) {
    this.rootDir = join(dataDir, 'gui-media')
    this.quotaBytes = quotaBytes
    this.indexPath = join(this.rootDir, 'index.json')
  }

  private ensureRoot(): void {
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
  }

  private readIndex(): GuiMediaIndexFile {
    try {
      const raw = readLocal(this.indexPath, 2 * 1024 * 1024, { privateFile: true }).toString('utf8')
      const parsed = JSON.parse(raw) as GuiMediaIndexFile
      if (parsed && typeof parsed.rounds === 'object') return parsed
    } catch {
      // ignore missing index
    }
    return { rounds: {} }
  }

  private writeIndex(index: GuiMediaIndexFile): void {
    this.ensureRoot()
    publishPrivateFile(this.indexPath, `${JSON.stringify(index, null, 2)}\n`)
  }

  ensureRoundDir(meta: {
    jobId: string
    conversationId?: string
    channelId?: string
    assistantId?: string
  }): {
    roundDir: string
    framesDir: string
    metaDir: string
    videoDir: string
    downloadsDir: string
  } {
    this.ensureRoot()
    const safeJob = sanitizeId(meta.jobId)
    const roundDir = join(this.rootDir, safeJob)
    const framesDir = join(roundDir, 'frames')
    const metaDir = join(roundDir, 'meta')
    const videoDir = join(roundDir, 'video')
    const downloadsDir = join(roundDir, 'downloads')
    for (const d of [roundDir, framesDir, metaDir, videoDir, downloadsDir]) {
      mkdirSync(d, { recursive: true, mode: 0o700 })
    }
    const index = this.readIndex()
    if (!index.rounds[safeJob]) {
      index.rounds[safeJob] = {
        jobId: safeJob,
        conversationId: meta.conversationId,
        channelId: meta.channelId,
        assistantId: meta.assistantId,
        createdAt: new Date().toISOString(),
      }
      this.writeIndex(index)
    }
    return { roundDir, framesDir, metaDir, videoDir, downloadsDir }
  }

  roundDirPath(jobId: string): string {
    return join(this.rootDir, sanitizeId(jobId))
  }

  isOverQuota(additionalBytes = 0): boolean {
    const stats = this.getStats()
    return stats.totalBytes + additionalBytes > this.quotaBytes
  }

  writeRedactedJson(jobId: string, relativePath: string, payload: unknown): string {
    const roundDir = this.roundDirPath(jobId)
    const target = resolve(roundDir, relativePath)
    if (!target.startsWith(`${resolve(roundDir)}${sep}`)) {
      throw new Error('媒体元文件路径越界')
    }
    mkdirSync(resolve(target, '..'), { recursive: true, mode: 0o700 })
    const redacted = redactGuiUnknown(payload)
    writeFileSync(target, `${JSON.stringify(redacted, null, 2)}\n`, { mode: 0o600 })
    return relative(roundDir, target).split(sep).join('/')
  }

  saveFrameBuffer(jobId: string, fileName: string, buffer: Buffer): string {
    if (this.isOverQuota(buffer.length)) {
      throw new Error('全工作台 GUI 媒体存储已触达容量上限，请先在「本机设置 → 存储维护」清理后再继续录制。')
    }
    const safeName = sanitizeId(fileName)
    const roundDir = this.roundDirPath(jobId)
    const framesDir = join(roundDir, 'frames')
    mkdirSync(framesDir, { recursive: true, mode: 0o700 })
    const target = join(framesDir, safeName)
    writeFileSync(target, buffer, { mode: 0o600 })
    return `frames/${safeName}`
  }

  saveIsolatedDownload(
    jobId: string,
    fileName: string,
    buffer: Buffer,
  ): { ok: true; relativePath: string; bytes: number } | { ok: false; reason: string } {
    if (buffer.length > MAX_SINGLE_DOWNLOAD_BYTES) {
      return {
        ok: false,
        reason: `隔离下载文件 ${fileName} 体积（${buffer.length} B）超过单文件上限（${MAX_SINGLE_DOWNLOAD_BYTES} B），已中止并拒绝落盘。`,
      }
    }
    const roundDir = this.roundDirPath(jobId)
    const downloadsDir = join(roundDir, 'downloads')
    const currentDownloads = measureDir(downloadsDir).totalBytes
    if (currentDownloads + buffer.length > MAX_ROUND_DOWNLOAD_BYTES) {
      return {
        ok: false,
        reason: `本轮隔离下载累计体积超过上限（${MAX_ROUND_DOWNLOAD_BYTES} B），已中止并拒绝落盘。`,
      }
    }
    if (this.isOverQuota(buffer.length)) {
      return {
        ok: false,
        reason: '全工作台 GUI 媒体存储已触达容量上限，已中止隔离下载。',
      }
    }
    mkdirSync(downloadsDir, { recursive: true, mode: 0o700 })
    const safeName = sanitizeId(fileName)
    const target = join(downloadsDir, safeName)
    writeFileSync(target, buffer, { mode: 0o600 })
    return {
      ok: true,
      relativePath: `downloads/${safeName}`,
      bytes: buffer.length,
    }
  }

  appendEvidenceItem(jobId: string, item: GuiEvidenceItemDto): void {
    const existing = this.listEvidenceItems(jobId)
    existing.push(item)
    this.writeRedactedJson(jobId, 'meta/evidence-index.json', existing)
  }

  listEvidenceItems(jobId: string): GuiEvidenceItemDto[] {
    const file = join(this.roundDirPath(jobId), 'meta', 'evidence-index.json')
    if (!existsSync(file)) return []
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      return Array.isArray(parsed) ? (parsed as GuiEvidenceItemDto[]) : []
    } catch {
      return []
    }
  }

  /**
   * Redacts any driver-written recording metadata files (`action.json`, `before_state.json`, `after_state.json`)
   * in-place inside a round's private media directory (FR-05.4).
   */
  redactRecordingMetadataInDir(roundDir: string): void {
    if (!existsSync(roundDir)) return
    const targetNames = new Set(['action.json', 'before_state.json', 'after_state.json'])
    const walk = (cur: string) => {
      try {
        for (const name of readdirSync(cur)) {
          const full = join(cur, name)
          const st = lstatSync(full)
          if (st.isSymbolicLink()) continue
          if (st.isDirectory()) {
            walk(full)
          } else if (st.isFile() && targetNames.has(name.toLowerCase())) {
            const raw = readFileSync(full, 'utf8')
            try {
              const parsed = JSON.parse(raw)
              const redacted = redactGuiUnknown(parsed)
              writeFileSync(full, `${JSON.stringify(redacted, null, 2)}\n`, { mode: 0o600 })
            } catch {
              writeFileSync(full, redactGuiSecretString(raw), { mode: 0o600 })
            }
          }
        }
      } catch {
        // ignore unreadable entries
      }
    }
    walk(roundDir)
  }

  readMediaFile(
    jobId: string,
    relativeFile: string,
  ): { buffer: Buffer; contentType: string } | null {
    const roundDir = resolve(this.roundDirPath(jobId))
    if (!existsSync(roundDir)) return null
    const target = resolve(roundDir, relativeFile)
    if (!target.startsWith(`${roundDir}${sep}`)) return null
    if (!existsSync(target)) return null
    const st = lstatSync(target)
    if (st.isSymbolicLink() || !st.isFile()) return null
    const lower = target.toLowerCase()
    let contentType = 'application/octet-stream'
    if (lower.endsWith('.png')) contentType = 'image/png'
    else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) contentType = 'image/jpeg'
    else if (lower.endsWith('.webp')) contentType = 'image/webp'
    else if (lower.endsWith('.gif')) contentType = 'image/gif'
    else if (lower.endsWith('.mp4')) contentType = 'video/mp4'
    else if (lower.endsWith('.json')) contentType = 'application/json; charset=utf-8'
    return { buffer: readFileSync(target), contentType }
  }

  /**
   * Resolves a per-round logical media reference (`yss-media://<mediaId>`) strictly within `jobId`.
   * Returns relative path and source kind ('frame' | 'download') or null if not registered in this round.
   */
  resolveLogicalMedia(
    jobId: string,
    mediaId: string,
  ): { relativeFile: string, kind: 'frame' | 'download', fileName: string } | null {
    const cleanId = mediaId.trim()
    if (!/^[a-zA-Z0-9_-]{4,96}$/.test(cleanId)) return null
    const items = this.listEvidenceItems(jobId)
    for (const item of items) {
      if (Array.isArray(item.mediaRefs)) {
        for (const ref of item.mediaRefs) {
          if (ref.mediaId === cleanId && typeof ref.file === 'string' && ref.file) {
            return {
              relativeFile: ref.file,
              kind: ref.kind === 'download' ? 'download' : 'frame',
              fileName: ref.file.split('/').pop() || `${cleanId}.png`,
            }
          }
        }
      }
      if (Array.isArray(item.downloads)) {
        for (const dl of item.downloads) {
          if (dl.mediaId === cleanId && typeof dl.fileName === 'string' && dl.fileName) {
            return {
              relativeFile: `downloads/${dl.fileName}`,
              kind: 'download',
              fileName: dl.fileName,
            }
          }
        }
      }
    }
    return null
  }

  /**
   * Scans `<roundDir>` after `stop_recording` or crash cleanup to backfill `afterImageFile`,
   * `clickImageFile`, `videoFile`, and independent frame timestamps into evidence-index.
   */
  scanRecordingArtifacts(jobId: string, subDir?: string): {
    afterFrames: Array<{ file: string, capturedAt: string }>
    clickFrames: Array<{ file: string, capturedAt: string }>
    videoFile?: string
  } {
    const roundDir = resolve(this.roundDirPath(jobId))
    const scanRoot = subDir ? resolve(subDir) : roundDir
    if (!existsSync(scanRoot)) return { afterFrames: [], clickFrames: [] }
    const afterFrames: Array<{ file: string, capturedAt: string }> = []
    const clickFrames: Array<{ file: string, capturedAt: string }> = []
    let videoFile: string | undefined
    const walk = (cur: string) => {
      try {
        for (const entry of readdirSync(cur).sort()) {
          const full = join(cur, entry)
          const st = lstatSync(full)
          if (st.isSymbolicLink()) continue
          if (st.isDirectory()) {
            if (entry === 'downloads' || entry === 'meta') continue
            walk(full)
          } else if (st.isFile()) {
            const rel = relative(roundDir, full).replace(/\\/g, '/')
            const lower = entry.toLowerCase()
            const capturedAt = st.mtime.toISOString()
            if (lower.endsWith('.mp4') && !videoFile) {
              videoFile = rel
            } else if (/\.(png|jpg|jpeg|webp)$/.test(lower)) {
              if (lower.includes('click')) {
                clickFrames.push({ file: rel, capturedAt })
              } else if (lower.includes('after')) {
                afterFrames.push({ file: rel, capturedAt })
              }
            }
          }
        }
      } catch {
        // ignore unreadable entries
      }
    }
    walk(scanRoot)
    return { afterFrames, clickFrames, ...(videoFile ? { videoFile } : {}) }
  }

  deleteRound(jobId: string): boolean {
    const safeJob = sanitizeId(jobId)
    const dir = join(this.rootDir, safeJob)
    let deleted = false
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
      deleted = true
    }
    const index = this.readIndex()
    if (index.rounds[safeJob]) {
      delete index.rounds[safeJob]
      this.writeIndex(index)
      deleted = true
    }
    return deleted
  }

  deleteByOwner(filter: {
    conversationId?: string
    channelId?: string
    assistantId?: string
    jobIds?: readonly string[]
  }): number {
    const index = this.readIndex()
    const toDelete = new Set<string>(filter.jobIds?.map(j => sanitizeId(j)) ?? [])
    for (const [jobId, meta] of Object.entries(index.rounds)) {
      if (filter.conversationId && meta.conversationId === filter.conversationId) toDelete.add(jobId)
      if (filter.channelId && meta.channelId === filter.channelId) toDelete.add(jobId)
      if (filter.assistantId && meta.assistantId === filter.assistantId) toDelete.add(jobId)
    }
    let removed = 0
    for (const jobId of toDelete) {
      const dir = join(this.rootDir, jobId)
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true })
        removed += 1
      }
      delete index.rounds[jobId]
    }
    if (toDelete.size > 0) {
      this.writeIndex(index)
    }
    return removed
  }

  getStats(): GuiMediaStatsDto {
    if (!existsSync(this.rootDir)) {
      return {
        totalBytes: 0,
        roundCount: 0,
        downloadBytes: 0,
        quotaBytes: this.quotaBytes,
        usageRatio: 0,
      }
    }
    let totalBytes = 0
    let downloadBytes = 0
    let roundCount = 0
    try {
      for (const entry of readdirSync(this.rootDir)) {
        if (entry === 'index.json') continue
        const full = join(this.rootDir, entry)
        const st = statSync(full)
        if (st.isDirectory()) {
          roundCount += 1
          const m = measureDir(full)
          totalBytes += m.totalBytes
          downloadBytes += m.downloadBytes
        }
      }
    } catch {
      // ignore
    }
    return {
      totalBytes,
      roundCount,
      downloadBytes,
      quotaBytes: this.quotaBytes,
      usageRatio: this.quotaBytes > 0 ? Math.min(1, totalBytes / this.quotaBytes) : 0,
    }
  }

  purgeAll(): { removedRounds: number; freedBytes: number } {
    const before = this.getStats()
    if (existsSync(this.rootDir)) {
      for (const entry of readdirSync(this.rootDir)) {
        rmSync(join(this.rootDir, entry), { recursive: true, force: true })
      }
    }
    return { removedRounds: before.roundCount, freedBytes: before.totalBytes }
  }
}
