import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { inside, missing } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'
import {
  canonicalLedgerJson,
  isSafeLedgerRelativePath,
  ledgerEventFilename,
  ledgerEventSchema,
  MAX_LEDGER_EVENT_BYTES,
  normalizeUtf8Bytes,
  SPEC_LEDGER_DIR,
  SPEC_LEDGER_PENDING_KIND,
  type LedgerAnomaly,
  type LedgerConfirmEvent,
  type LedgerEvent,
  type LedgerQuestionDecisionEvent,
  type LedgerRenameEvent,
} from '../domain/spec-ledger-types.js'

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const MAX_LEDGER_DEPTH = 8
const MAX_LEDGER_FILES = 5000
const GIT_READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }

export interface RepoLedgerSnapshot {
  scopes?: import('../domain/spec-ledger-types.js').LedgerScopeEvent[]
  confirmations: LedgerConfirmEvent[]
  decisions: LedgerQuestionDecisionEvent[]
  renames: LedgerRenameEvent[]
  anomalies: LedgerAnomaly[]
  fileDigests?: Map<string, string>
  rootKey?: string
  conflictingRenamePaths?: Set<string>
  tamperedIds: Set<string>
  tamperedQuestionKeys: Set<string>
  tamperedConfirmSpecPaths: Set<string>
}

export interface PendingLedgerRecord {
  rootKey?: string
  eventDigest?: string
  id: string
  specId: string
  projectId: string
  event: LedgerEvent
  failedAt: string
  errorMessage: string
}

export type LedgerPendingItem = PendingLedgerRecord | (Omit<PendingLedgerRecord, 'event'> & { event?: undefined })

export function pendingDigest(projectId: string, specId: string, rootKey: string, event: unknown) {
  return sha256(canonicalLedgerJson({ projectId, specId, rootKey, event }))
}

function emptyLedger(): RepoLedgerSnapshot {
  return {
    confirmations: [],
    decisions: [],
    renames: [],
    anomalies: [],
    tamperedIds: new Set(),
    tamperedQuestionKeys: new Set(),
    tamperedConfirmSpecPaths: new Set(),
  }
}

function checkNoSymlinkPath(root: string, segments: string[], allowMissingTail = false): string {
  const realRoot = realpathSync(root)
  let current = realRoot
  for (let i = 0; i < segments.length; i++) {
    const part = segments[i]!
    const next = join(current, part)
    let stat
    try {
      stat = lstatSync(next)
    } catch (error) {
      if (missing(error) && allowMissingTail) {
        current = next
        continue
      }
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw new WorkbenchError('UNSAFE_PATH', `账本路径包含禁止的符号链接：${segments.slice(0, i + 1).join('/')}`, 403)
    }
    const realNext = realpathSync(next)
    if (realNext !== realRoot && !inside(realRoot, realNext)) {
      throw new WorkbenchError('UNSAFE_PATH', `账本路径越出仓库范围：${segments.slice(0, i + 1).join('/')}`, 403)
    }
    current = realNext
  }
  return current
}

export function resolveLedgerActor(root: string): string {
  try {
    const email = execFileSync('git', ['-C', root, 'config', '--get', 'user.email'], {
      encoding: 'utf8',
      timeout: 1500,
      env: GIT_READ_ENV,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const name = execFileSync('git', ['-C', root, 'config', '--get', 'user.name'], {
      encoding: 'utf8',
      timeout: 1500,
      env: GIT_READ_ENV,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (name && email) return `${name} <${email}>`.slice(0, 200)
    if (name) return name.slice(0, 200)
    if (email) return email.slice(0, 200)
  } catch { /* Fallback to generic local actor when git user config is unavailable. */ }
  return 'local-user'
}

export function writeLedgerEvent(root: string, event: LedgerEvent): { path: string, created: boolean } {
  const validated = ledgerEventSchema.parse(event)
  const realRoot = realpathSync(root)
  const yssDir = checkNoSymlinkPath(realRoot, ['.yss'], true)
  try {
    const st = lstatSync(yssDir)
    if (!st.isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '.yss 不是目录，无法写入账本。', 403)
  } catch (error) {
    if (missing(error)) mkdirSync(yssDir, { mode: 0o755 })
    else throw error
  }
  const ledgerDir = checkNoSymlinkPath(realRoot, ['.yss', 'spec-ledger'], true)
  try {
    const st = lstatSync(ledgerDir)
    if (!st.isDirectory()) throw new WorkbenchError('UNSAFE_PATH', '.yss/spec-ledger 不是目录，无法写入账本。', 403)
  } catch (error) {
    if (missing(error)) mkdirSync(ledgerDir, { mode: 0o755 })
    else throw error
  }
  // Re-verify real path containment after creation
  const verifiedLedgerDir = checkNoSymlinkPath(realRoot, ['.yss', 'spec-ledger'], false)
  const filename = ledgerEventFilename(validated)
  const targetPath = join(verifiedLedgerDir, filename)
  const relPath = `${SPEC_LEDGER_DIR}/${filename}`
  const serialized = JSON.stringify(validated, null, 2) + '\n'
  const canonical = canonicalLedgerJson(validated)

  try {
    writeFileSync(targetPath, serialized, { encoding: 'utf8', flag: 'wx' })
    return { path: relPath, created: true }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === 'EEXIST') {
      try {
        const existingStat = lstatSync(targetPath)
        if (existingStat.isSymbolicLink()) {
          throw new WorkbenchError('UNSAFE_PATH', `账本目标文件为禁止的符号链接：${relPath}`, 403)
        }
        if (!existingStat.isFile() || existingStat.size > MAX_LEDGER_EVENT_BYTES) {
          throw new WorkbenchError('UNSAFE_PATH', `账本目标位置不是普通文件：${relPath}`, 403)
        }
        const existingRaw = readFileSync(targetPath, 'utf8')
        if (canonicalLedgerJson(JSON.parse(existingRaw)) === canonical) {
          return { path: relPath, created: false }
        }
        throw new WorkbenchError('CONFLICT', `账本事件标识 ${validated.id} 已存在且内容不一致。`, 409)
      } catch (inner) {
        if (inner instanceof WorkbenchError) throw inner
        throw new WorkbenchError('CONFLICT', `账本事件标识 ${validated.id} 已存在且无法核对。`, 409)
      }
    }
    const message = cause instanceof Error ? cause.message : String(cause)
    throw new WorkbenchError('IO_ERROR', `无法写入仓库账本 ${relPath}：${message}`, 500)
  }
}

export function rootKey(root: string) {
  const stat = lstatSync(root, { bigint: true })
  if (!stat.isDirectory() || realpathSync(root) !== root) throw new Error('工程根目录已变化。')
  return sha256(JSON.stringify([root, String(stat.dev), String(stat.ino)]))
}

export function readRepoLedger(root: string, allowRead?: (path:string) => boolean): RepoLedgerSnapshot {
  const result = emptyLedger()
  let realRoot: string
  try {
    realRoot = realpathSync(root)
    result.rootKey = rootKey(realRoot)
  } catch {
    return result
  }

  let ledgerDir: string
  try {
    ledgerDir = checkNoSymlinkPath(realRoot, ['.yss', 'spec-ledger'], false)
  } catch (error) {
    if (missing(error)) return result
    result.anomalies.push({
      file: SPEC_LEDGER_DIR,
      kind: 'unsafePath',
      message: error instanceof WorkbenchError ? error.message : '账本目录存在安全异常。',
    })
    return result
  }

  let dirStat
  try {
    dirStat = lstatSync(ledgerDir)
  } catch {
    return result
  }
  if (!dirStat.isDirectory()) {
    result.anomalies.push({
      file: SPEC_LEDGER_DIR,
      kind: 'unsafePath',
      message: `${SPEC_LEDGER_DIR} 不是有效目录。`,
    })
    return result
  }

  const seenById = new Map<string, { file: string, canonical: string, event: LedgerEvent }>()
  const parsedEvents: Array<{ file: string, event: LedgerEvent }> = []
  let scannedFiles = 0
  let limitReported = false

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_LEDGER_DEPTH) {
      result.anomalies.push({
        file: relative(realRoot, dir).replace(/\\/g, '/'),
        kind: 'oversized',
        message: `账本目录嵌套深度超过上限（${MAX_LEDGER_DEPTH} 层），已跳过深层目录。`,
      })
      return
    }
    let entries: string[]
    try {
      entries = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const name of entries) {
      if (name.startsWith('.tmp-')) continue
      const full = join(dir, name)
      const rel = relative(realRoot, full).replace(/\\/g, '/')
      if (allowRead && !allowRead(rel)) throw new WorkbenchError('FORBIDDEN', '当前会话不能读取完整账本。', 403)
      let stat
      try {
        stat = lstatSync(full)
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) {
        result.anomalies.push({
          file: rel,
          kind: 'unsafePath',
          message: `拒绝读取符号链接账本文件：${rel}`,
        })
        continue
      }
      if (stat.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      if (!stat.isFile() || !name.endsWith('.json')) continue
      scannedFiles++
      if (scannedFiles > MAX_LEDGER_FILES) {
        if (!limitReported) {
          limitReported = true
          result.anomalies.push({
            file: SPEC_LEDGER_DIR,
            kind: 'oversized',
            message: `账本文件数量超过上限（${MAX_LEDGER_FILES} 个），超出部分已跳过。`,
          })
        }
        return
      }
      if (stat.size > MAX_LEDGER_EVENT_BYTES) {
        result.anomalies.push({
          file: rel,
          kind: 'oversized',
          message: `账本文件超过单事件大小上限（${MAX_LEDGER_EVENT_BYTES} 字节）：${rel}`,
        })
        continue
      }
      let rawBytes: Buffer
      try {
        rawBytes = readFileSync(full)
      } catch {
        result.anomalies.push({
          file: rel,
          kind: 'invalidJson',
          message: `无法读取账本文件：${rel}`,
        })
        continue
      }
      if (rawBytes.includes(0)) {
        result.anomalies.push({
          file: rel,
          kind: 'nonUtf8',
          message: `账本文件包含非文本内容：${rel}`,
        })
        continue
      }
      let text: string
      try {
        text = utf8Decoder.decode(rawBytes)
      } catch {
        result.anomalies.push({
          file: rel,
          kind: 'nonUtf8',
          message: `账本文件不是合法 UTF-8 文本：${rel}`,
        })
        continue
      }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(text)
      } catch {
        result.anomalies.push({
          file: rel,
          kind: 'invalidJson',
          message: `账本文件 JSON 解析失败：${rel}`,
        })
        continue
      }

      // Check unsafe paths explicitly for clearer error kind
      const rawObj = parsedJson && typeof parsedJson === 'object' ? parsedJson as Record<string, unknown> : undefined
      const rawSpecPath = typeof rawObj?.specPath === 'string' ? rawObj.specPath : undefined
      const candidatePaths: string[] = []
      if (typeof rawObj?.specPath === 'string') candidatePaths.push(rawObj.specPath)
      if (typeof rawObj?.fromPath === 'string') candidatePaths.push(rawObj.fromPath)
      if (typeof rawObj?.toPath === 'string') candidatePaths.push(rawObj.toPath)
      if (Array.isArray(rawObj?.files)) {
        for (const item of rawObj.files) {
          if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).path === 'string') {
            candidatePaths.push(String((item as Record<string, unknown>).path))
          }
        }
      }
      const badPath = candidatePaths.find(p => !isSafeLedgerRelativePath(p))
      if (badPath) {
        result.anomalies.push({
          file: rel,
          kind: 'unsafePath',
          message: `账本事件包含非法或越界路径 "${badPath}"：${rel}`,
          specPath: rawSpecPath && isSafeLedgerRelativePath(rawSpecPath) ? rawSpecPath : undefined,
        })
        continue
      }

      const validated = ledgerEventSchema.safeParse(parsedJson)
      if (!validated.success) {
        result.anomalies.push({
          file: rel,
          kind: 'invalidSchema',
          message: `账本事件字段校验失败：${rel}`,
          specPath: rawSpecPath && isSafeLedgerRelativePath(rawSpecPath) ? rawSpecPath : undefined,
        })
        continue
      }

      const event = validated.data
      const canonical = canonicalLedgerJson(parsedJson)
      result.fileDigests ??= new Map()
      result.fileDigests.set(rel, sha256(canonical))
      const previous = seenById.get(event.id)
      if (previous) {
        if (previous.canonical !== canonical) {
          result.tamperedIds.add(event.id)
          const affectedPaths = new Set<string>()
          const markAffected = (ev: LedgerEvent) => {
            if (ev.kind === 'questionDecision') {
              result.tamperedQuestionKeys.add(`${ev.specPath}::${ev.questionId}`)
              affectedPaths.add(ev.specPath)
            } else if (ev.kind === 'confirm' || ev.kind === 'adoptScope') {
              result.tamperedConfirmSpecPaths.add(ev.specPath)
              affectedPaths.add(ev.specPath)
            } else if (ev.kind === 'renameSpec') {
              result.conflictingRenamePaths ??= new Set()
              result.conflictingRenamePaths.add(ev.fromPath).add(ev.toPath)
              affectedPaths.add(ev.fromPath)
              affectedPaths.add(ev.toPath)
            }
          }
          markAffected(previous.event)
          markAffected(event)
          for (const affectedPath of affectedPaths) {
            result.anomalies.push({
              file: rel,
              kind: 'tamperedId',
              message: `事件标识 ${event.id} 在 ${previous.file} 与 ${rel} 中内容不一致，已隔离待人工核查。`,
              specPath: affectedPath,
              eventId: event.id,
            })
          }
        }
        continue
      }
      seenById.set(event.id, { file: rel, canonical, event })
      parsedEvents.push({ file: rel, event })
    }
  }

  walk(ledgerDir, 0)

  for (const { event } of parsedEvents) {
    if (result.tamperedIds.has(event.id)) continue
    if (event.kind === 'confirm') result.confirmations.push(event)
    else if (event.kind === 'questionDecision') result.decisions.push(event)
    else if (event.kind === 'adoptScope') (result.scopes ??= []).push(event)
    else result.renames.push(event)
  }

  result.confirmations.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  result.decisions.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  result.renames.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return result
}

// An unreadable event is still a pending obligation. Never replace its original evidence with a diagnostic.
export function readPendingItem(id: string, raw: string): LedgerPendingItem {
  let row: ModelRow = {}
  try { row = JSON.parse(raw) ?? {} } catch { /* keep the physical ID for diagnosis */ }
  const specId = typeof row.specId === 'string' ? row.specId : ''
  const projectId = typeof row.projectId === 'string' ? row.projectId : ''
  const rootKey = typeof row.rootKey === 'string' ? row.rootKey : ''
  const parsed = ledgerEventSchema.safeParse(row.event)
  const base = { id, specId, projectId, failedAt: String(row.failedAt ?? '') }
  if (!parsed.success || !specId || !projectId || row.id !== id || parsed.data.id !== id ||
      (row.rootKey !== undefined && !rootKey) ||
      (row.eventDigest !== undefined && row.eventDigest !== pendingDigest(projectId, specId, rootKey, row.event))) {
    return { ...base, errorMessage: '原待办的标识、归属或内容无法核实，请检查本机记录。' }
  }
  return {
    ...base, event: parsed.data, errorMessage: String(row.errorMessage ?? ''),
    ...(rootKey ? { rootKey } : {}),
    ...(typeof row.eventDigest === 'string' ? { eventDigest: row.eventDigest } : {}),
  }
}

export function listPendingLedgerEvents(store: WorkbenchStore, specId?: string): LedgerPendingItem[] {
  const rows = store.extensionRowsRaw(SPEC_LEDGER_PENDING_KIND, specId ? '$.specId' : undefined, specId)
  const items = rows.map(({ id, rawPayload }) => readPendingItem(id, rawPayload))
  return items.filter(item => !specId || item.specId === specId ||
      (!item.specId && (store.rows('confirmations').some(c => c.specId === specId && c.id === item.id) ||
        store.questionResponses(specId).some(r => r.id === item.id))))
    .sort((a, b) => a.failedAt.localeCompare(b.failedAt) || a.id.localeCompare(b.id))
}

export function savePendingLedgerEvent(store: WorkbenchStore, record: PendingLedgerRecord): void {
  store.writeExtension(SPEC_LEDGER_PENDING_KIND, record.id, record as unknown as ModelRow)
}

export function clearPendingLedgerEvent(store: WorkbenchStore, eventId: string): boolean {
  return store.deleteExtensionInTx(SPEC_LEDGER_PENDING_KIND, eventId)
}

export function resolveGitHistoricalText(
  root: string,
  filePath: string,
  expectedSha256: string,
  expectedNormalizedSha256?: string,
): Buffer | null {
  if (!isSafeLedgerRelativePath(filePath)) return null
  try {
    const realRoot = realpathSync(root)
    if (!inside(realRoot, resolve(realRoot, filePath))) return null
    const logRaw = execFileSync(
      'git',
      ['-C', realRoot, 'log', '--follow', '-n', '50', '--name-only', '--format=__COMMIT__%H', '--', filePath],
      {
        encoding: 'utf8',
        timeout: 2500,
        env: GIT_READ_ENV,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim()
    if (!logRaw) return null
    const entries: Array<{ commit: string, path: string }> = []
    let currentCommit: string | null = null
    for (const rawLine of logRaw.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      if (line.startsWith('__COMMIT__')) {
        currentCommit = line.slice('__COMMIT__'.length).trim()
      } else if (currentCommit) {
        entries.push({ commit: currentCommit, path: line })
        currentCommit = null
      }
    }
    for (const entry of entries) {
      if (!isSafeLedgerRelativePath(entry.path)) continue
      try {
        const bytes = execFileSync('git', ['-C', realRoot, 'show', `${entry.commit}:${entry.path}`], {
          timeout: 2500,
          maxBuffer: 4 * 1024 * 1024,
          env: GIT_READ_ENV,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        if (sha256(bytes) === expectedSha256) return bytes
        if (expectedNormalizedSha256) {
          const norm = normalizeUtf8Bytes(bytes)
          if (norm.isText && norm.normalizedSha256 === expectedNormalizedSha256) return bytes
        }
      } catch { /* Try previous commit */ }
    }
  } catch { /* Not a git repo or git unavailable */ }
  return null
}

export function resolveGitTextAtCommit(
  root: string,
  filePath: string,
  commit: string,
): Buffer | null {
  if (!isSafeLedgerRelativePath(filePath)) return null
  if (!/^[a-f0-9]{40,64}$/i.test(commit)) return null
  try {
    const realRoot = realpathSync(root)
    if (!inside(realRoot, resolve(realRoot, filePath))) return null
    return execFileSync('git', ['-C', realRoot, 'show', `${commit}:./${filePath}`], {
      timeout: 2500,
      maxBuffer: 4 * 1024 * 1024,
      env: GIT_READ_ENV,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
}
