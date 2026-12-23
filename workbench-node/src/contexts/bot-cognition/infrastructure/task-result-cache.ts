import { lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { sha256 } from '../../../protocol.js'
import { assertNoMemorySecrets } from '../domain/bot-memory-security.js'

const ttl = 24 * 60 * 60 * 1000
const taskBytes = 8 * 1024 * 1024
const maxBytes = 256 * 1024 * 1024
const entryPattern = /^([a-f0-9]{32})-([a-f0-9]{32})$/

export interface CachedEvidence {
  ref: string
  jobId: string
  digest: string
  scope: string
  expires: number
  tool: string
}
export function safeEvidence(text: string) {
  // Never keep request/response envelopes, cookies or user identifiers from a diagnostic dump.
  if (!text.trim() || /(?:authorization|cookie|set-cookie|x-api-key|access[_-]?token|private[_-]?key|password|passwd|credential|secret|session[_-]?id|手机号|身份证|验证码|[^\s@]+@[^\s@]+\.\w+|\b1[3-9]\d{9}\b|<html\b|<think>)/iu.test(text)) return false
  try { assertNoMemorySecrets('task-evidence', text); return true } catch { return false }
}

/** Ephemeral text only. The caller checks current scope on every fetch.
 * Only the private task record carries the index, never the content or tool event. */
export class TaskResultCache {
  private readonly dir: string
  constructor(directory: string) { this.dir = join(directory, 'bot-task-results') }
  private available(create = false) {
    if (create) mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    return lstatSync(this.dir).isDirectory()
  }
  sweep(options: { drop?: Set<string>, referenced?: (id: string, ref: string) => boolean,
    reserve?: { jobId: string, bytes: number } } = {}) {
    try {
      if (!this.available()) return false
      const { reserve } = options
      const now = Date.now()
      let total = 0
      let local = 0
      const files = []
      for (const name of readdirSync(this.dir)) {
        const match = entryPattern.exec(name)
        if (!match) continue
        const file = join(this.dir, name)
        const st = lstatSync(file)
        if (!st.isFile()) continue
        if (options.drop?.has(match[1]) || now - st.mtimeMs >= ttl ||
            (options.referenced && !options.referenced(match[1], match[2]))) {
          unlinkSync(file)
          continue
        }
        total += st.size
        if (match[1] === reserve?.jobId) local += st.size
        files.push({ file, lastUse: st.atimeMs, size: st.size, jobId: match[1] })
      }
      if (!reserve) return true
      files.sort((a,b) => a.lastUse - b.lastUse)
      for (const file of files) {
        if (local + reserve.bytes > taskBytes ? file.jobId !== reserve.jobId : total + reserve.bytes <= maxBytes) continue
        unlinkSync(file.file)
        total -= file.size
        if (reserve.jobId === file.jobId) local -= file.size
      }
      return local + reserve.bytes <= taskBytes && total + reserve.bytes <= maxBytes
    } catch { return false }
  }
  save(jobId: string, scope: string, tool: string, text: string): CachedEvidence | undefined {
    if (process.env.YSS_CONTEXT_CACHE === '0' || !/^[a-f0-9]{32}$/.test(jobId) ||
        !['run_verifier', 'ocr_review'].includes(tool)) return
    const bytes = Buffer.byteLength(text)
    if (bytes > taskBytes || !safeEvidence(text)) return
    try {
      if (!this.available(true) || !this.sweep({ reserve: { jobId, bytes } })) return
      const ref = randomBytes(16).toString('hex')
      const digest = sha256(text)
      const file = join(this.dir, jobId + '-' + ref)
      writeFileSync(file, text, { flag: 'wx', mode: 0o600 })
      if (sha256(readFileSync(file)) !== digest) { unlinkSync(file); return }
      return { jobId, scope, ref, digest, tool, expires: Date.now() + ttl }
    } catch { return }
  }
  read(entry: CachedEvidence, scope: string, now = Date.now()) {
    if (process.env.YSS_CONTEXT_CACHE === '0' || entry.scope !== scope || !(entry.expires > now)) return
    const name = entry.jobId + '-' + entry.ref
    if (!entryPattern.test(name)) return
    try {
      if (!this.available()) return
      const file = join(this.dir, name)
      const st = lstatSync(file)
      if (!st.isFile() || st.nlink !== 1 || st.size > taskBytes || now - st.mtimeMs >= ttl) return
      const bytes = readFileSync(file)
      if (sha256(bytes) !== entry.digest) return
      utimesSync(file, new Date(now), st.mtime)
      return bytes.toString('utf8')
    } catch { return }
  }
}
