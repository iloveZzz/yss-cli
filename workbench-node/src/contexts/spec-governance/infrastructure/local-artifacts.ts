import { extname } from 'node:path'
import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { isPrototypeAsset, maxPrototypeBytes, prototypeDigest, prototypeMime, type PrototypeBundle } from '../application/prototype-files.js'
import { normalizeUtf8Bytes, type LedgerConfirmEvent, type LedgerFileEntry } from '../domain/spec-ledger-types.js'
import { resolveGitHistoricalText } from './spec-ledger.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

const mimeTypes: Record<string, string> = {
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.html': 'text/html', '.htm': 'text/html',
  '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon',
}
const file = z.object({ path: z.string(), sha256: digest, size: z.int().nonnegative(), kind: z.string(), mime: z.string() })
type File = z.infer<typeof file>
export type CapturedFile = File & { bytes: Buffer, normalizedSha256?: string, isText?: boolean }
type Capture = { scope?: string, digest: string, normalizedDigest?: string, files: CapturedFile[] }
const confirmation = z.object({ id: identifier, specId: identifier, artifactDigest: digest, scope: z.string(), createdAt: z.string() })
const snapshot = z.object({ confirmationId: identifier, specId: identifier, artifactDigest: digest,
  capturedAt: z.string(), files: z.array(file),
})
const archivedSnapshot = snapshot.extend({ materials: z.array(z.object({ target: z.string(), digest,
  paths: z.array(z.string()).min(1), shared: z.boolean().default(false), binding: digest.nullish(),
})) })
const artifactPath = z.string().min(1).max(4096)
const recordedFileRequest = z.strictObject({ path: artifactPath })
const currentFileRequest = recordedFileRequest.extend({
  sha256: digest.optional(), basis: z.enum(['candidate', 'latest']).default('candidate'),
})

export function artifactFile(path: string, sha256Hash: string, kind: string, bytes: Buffer): CapturedFile {
  const mime = mimeTypes[extname(path).toLowerCase()] ?? prototypeMime(path) ?? 'application/octet-stream'
  const norm = normalizeUtf8Bytes(bytes)
  return {
    path,
    sha256: sha256Hash,
    kind,
    size: bytes.length,
    mime,
    bytes,
    isText: norm.isText,
    normalizedSha256: norm.normalizedSha256,
  }
}

export function materialDigest(scope: string, files: Pick<CapturedFile, 'path' | 'sha256'>[]) {
  return sha256(JSON.stringify([scope, files.map(file => [file.path, file.sha256])]) + '\n')
}

export function observedWithArchivedMaterials(store: WorkbenchStore, record: ModelRow,
  capture: { scope: string; inputs: Pick<CapturedFile, 'path' | 'sha256'>[] },
  adopted: Record<string, { digest: string; confirmationId?: string | null }>) {
  const saved = archivedSnapshot.safeParse(store.extensionById('confirmationSnapshot', String(record.id)))
  if (!saved.success || saved.data.confirmationId !== record.id || saved.data.specId !== record.specId ||
      saved.data.artifactDigest !== record.artifactDigest || record.scope !== capture.scope) return
  const materials = new Map(saved.data.materials.map(item => [item.target, item]))
  const files = new Map(saved.data.files.map(item => [item.path, item]))
  if (materials.size !== saved.data.materials.length || files.size !== saved.data.files.length || materials.size !== capture.inputs.length) return
  const chosen = []
  for (const current of capture.inputs) {
    const previous = materials.get(current.path)
    if (!previous || previous.binding) return
    const adoption = Object.hasOwn(adopted, current.path) ? adopted[current.path] : undefined
    if (previous.digest === current.sha256 || adoption?.confirmationId === record.id && adoption.digest === current.sha256) {
      chosen.push(current)
      continue
    }
    if (!previous.shared) return
    const group = previous.paths.map(path => files.get(path))
    const entry = files.get(current.path)
    if (!entry || !previous.paths.includes(current.path) || group.some(item => !item)) return
    const present = group.filter((item): item is File => !!item)
    const currentHash = entry.kind === 'prototype' && present.every(item => item.kind === 'prototype' && isPrototypeAsset(entry.path, item.path))
      ? prototypeDigest(present) : present.length === 1 ? entry.sha256 : undefined
    if (currentHash !== previous.digest) return
    for (const item of present) store.readArtifactBlob(item.sha256, item.size)
    chosen.push({ path: current.path, sha256: previous.digest })
  }
  const observed = materialDigest(capture.scope, chosen)
  if (observed === record.artifactDigest) return observed
}

export function saveSnapshot(store: WorkbenchStore, record: z.infer<typeof confirmation>, captured: Capture) {
  if (record.artifactDigest !== captured.digest && record.artifactDigest !== captured.normalizedDigest)
    throw new WorkbenchError('CONCURRENT_CHANGE', '当前材料与确认版本不匹配。', 409)
  const files = captured.files.map(({ bytes, normalizedSha256: _norm, isText: _isText, ...file }) => {
    store.storeArtifactBlob(file.sha256, bytes)
    return file
  })
  const snapshot = { specId: record.specId, confirmationId: record.id, artifactDigest: record.artifactDigest,
    capturedAt: new Date().toISOString(), files }
  store.writeExtension('confirmationSnapshot', record.id, snapshot)
  return snapshot
}

export function findConfirmation(store: WorkbenchStore, id: string) {
  const value = store.find('confirmations', identifier.parse(id))
  if (!value) throw new WorkbenchError('NOT_FOUND', '确认记录不存在。', 404)
  return confirmation.parse(value)
}

export function manifest(store: WorkbenchStore, id: string, ledgerConfirmations?: LedgerConfirmEvent[]) {
  const parsedId = identifier.parse(id)
  const localRow = store.find('confirmations', parsedId)
  if (localRow) {
    const record = confirmation.parse(localRow)
    const raw = store.extensionById('confirmationSnapshot', parsedId)
    const value = raw ? snapshot.parse(raw) : null
    if (value && (value.specId !== record.specId || value.confirmationId !== parsedId ||
        value.artifactDigest !== record.artifactDigest))
      throw new WorkbenchError('RECOVERY_REQUIRED', '确认快照身份不一致。', 409)
    if (value) return { baselineAvailable: true, snapshot: value, verifiedByLedger: false, ledgerManifest: null as LedgerFileEntry[] | null, message: null as string | null }
  }
  const ledgerMatch = ledgerConfirmations?.find(item => item.id === parsedId)
  if (ledgerMatch) {
    return {
      baselineAvailable: false,
      snapshot: null,
      verifiedByLedger: true,
      ledgerManifest: ledgerMatch.files,
      message: '已确认版本摘要已核验，历史构建包留存于原确认主机。',
    }
  }
  if (localRow) {
    return { baselineAvailable: false, snapshot: null, verifiedByLedger: false, ledgerManifest: null as LedgerFileEntry[] | null, message: null as string | null }
  }
  throw new WorkbenchError('NOT_FOUND', '确认记录不存在。', 404)
}

export function historicalArtifactFile(store: WorkbenchStore, id: string, query: unknown, ledgerConfirmations?: LedgerConfirmEvent[]) {
  const { path } = recordedFileRequest.parse(query)
  const info = manifest(store, id, ledgerConfirmations)
  const saved = info.snapshot?.files.find(file => file.path === path)
  if (!saved) {
    if (info.verifiedByLedger && info.ledgerManifest?.some(file => file.path === path)) {
      throw new WorkbenchError('NOT_FOUND', '已确认版本摘要已核验，历史构建包留存于原确认主机。', 404)
    }
    throw new WorkbenchError('NOT_FOUND', '历史版本未留存该文件。', 404)
  }
  return artifactFile(saved.path, saved.sha256, saved.kind, Buffer.from(store.readArtifactBlob(saved.sha256, saved.size)))
}

export function historicalPrototype(store: WorkbenchStore, id: string, entry: string, ledgerConfirmations?: LedgerConfirmEvent[]): PrototypeBundle {
  const info = manifest(store, id, ledgerConfirmations)
  const saved = info.snapshot?.files ?? []
  const files = saved.filter(file => file.kind === 'prototype' && isPrototypeAsset(entry, file.path))
  if (prototypeMime(entry) !== 'text/html' || !files.some(file => file.path === entry)) {
    if (info.verifiedByLedger && info.ledgerManifest?.some(file => file.kind === 'prototype' && isPrototypeAsset(entry, file.path))) {
      throw new WorkbenchError('NOT_FOUND', '已确认版本摘要已核验，历史构建包留存于原确认主机。', 404)
    }
    throw new WorkbenchError('NOT_FOUND', '历史版本未留存此原型入口。', 404)
  }
  if (files.reduce((total, file) => total + file.size, 0) > maxPrototypeBytes) {
    throw new WorkbenchError('INVALID_INPUT', '历史原型超过可预览的范围。', 413)
  }
  return {
    entry,
    files: new Map(files.map(file => [file.path, Buffer.from(store.readArtifactBlob(file.sha256, file.size))])),
  }
}

export function currentArtifactFile(query: unknown, capture: () => Capture, latest: (path: string) => CapturedFile) {
  const { path, sha256, basis } = currentFileRequest.parse(query)
  const file = basis === 'latest' ? latest(path) : capture().files.find(file => file.path === path)
  if (!file) throw new WorkbenchError('NOT_FOUND', '文件不在本轮确认材料中。', 404)
  if (sha256 && sha256 !== file.sha256) {
    throw new WorkbenchError('CONCURRENT_CHANGE', '对比文件已变化，请重新比较后查看。', 409)
  }
  return file
}

const differenceRequest = z.object({ baseConfirmationId: identifier, path: z.string().max(4096).nullish(),
  basis: z.enum(['candidate', 'latest']).default('candidate'),
}).strict()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function lines(value: string) {
  const result = value.split(/\r?\n/)
  if (result.at(-1) === '') result.pop()
  return result
}
function lineDiff(before: string, after: string) {
  const left = lines(before), right = lines(after)
  let head = 0, tail = 0
  const length = Math.min(left.length, right.length)
  while (head < length && left[head] === right[head]) head++
  while (head + tail < length && left[left.length - tail - 1] === right[right.length - tail - 1]) tail++
  return [...left.slice(0, head).map(text => ({ kind: 'context', text })),
    ...left.slice(head, left.length - tail).map(text => ({ kind: 'remove', text })),
    ...right.slice(head, right.length - tail).map(text => ({ kind: 'add', text })),
    ...right.slice(right.length - tail).map(text => ({ kind: 'context', text }))]
}

function fileMatchesLedgerEntry(oldEntry: LedgerFileEntry, currentFile: CapturedFile | null): boolean {
  if (!currentFile) return false
  if (oldEntry.sha256 === currentFile.sha256) return true
  if (oldEntry.normalizedSha256 && currentFile.normalizedSha256 && oldEntry.normalizedSha256 === currentFile.normalizedSha256) {
    return true
  }
  return false
}

export function confirmationDiff(
  store: WorkbenchStore,
  specId: string,
  input: unknown,
  capture: () => Capture,
  options?: { root?: string, currentSpecPath?: string, ledgerConfirmations?: LedgerConfirmEvent[] },
) {
  const { baseConfirmationId, path, basis } = differenceRequest.parse(input)
  const localRow = store.find('confirmations', baseConfirmationId)
  const ledgerConfirm = options?.ledgerConfirmations?.find(item => item.id === baseConfirmationId)
  if (localRow) {
    if (confirmation.parse(localRow).specId !== specId) {
      throw new WorkbenchError('INVALID_INPUT', '确认版本不属于当前规格。')
    }
  } else if (!ledgerConfirm) {
    throw new WorkbenchError('NOT_FOUND', '确认记录不存在。', 404)
  }

  const info = manifest(store, baseConfirmationId, options?.ledgerConfirmations)
  const baseline = info.snapshot
  const observed = capture()

  if (!baseline) {
    if (!ledgerConfirm) {
      return { baseConfirmationId, baselineAvailable: false, files: [], message: '历史正文未留存。', basis }
    }
    const matchesCurrent = observed.digest === ledgerConfirm.artifactDigest ||
      Boolean(ledgerConfirm.normalizedDigest && observed.normalizedDigest === ledgerConfirm.normalizedDigest) ||
      Boolean(observed.normalizedDigest && observed.normalizedDigest === ledgerConfirm.artifactDigest)
    if (matchesCurrent) {
      return {
        baselineAvailable: false,
        verifiedByLedger: true,
        currentMatchesConfirmed: true,
        baseConfirmationId,
        baseDigest: ledgerConfirm.artifactDigest,
        currentDigest: observed.digest,
        files: [],
        manifest: ledgerConfirm.files,
        sourceErrors: [],
        message: '当前工作区与该确认版本一致。',
        basis,
      }
    }

    // Critical #5: Map renamed main spec path so pre-rename confirmation diffs compare cleanly
    const currentSpecPath = options?.currentSpecPath
    const mappedBeforeFiles = ledgerConfirm.files.map(entry =>
      currentSpecPath && ledgerConfirm.specPath !== currentSpecPath && entry.path === ledgerConfirm.specPath
        ? { ...entry, path: currentSpecPath, _originalPath: entry.path }
        : { ...entry, _originalPath: entry.path })
    const beforeMap = new Map(mappedBeforeFiles.map(entry => [entry.path, entry]))
    const afterMap = new Map(observed.files.map(entry => [entry.path, entry]))
    const allPaths = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort()
    let missingTextCount = 0
    let missingBinaryCount = 0
    const files = allPaths.flatMap(name => {
      const old = beforeMap.get(name) ?? null
      const next = afterMap.get(name) ?? null
      if (old && fileMatchesLedgerEntry(old, next)) return []
      const change: ModelRow = {
        path: name,
        status: !old ? 'added' : !next ? 'removed' : 'modified',
        before: old ? { path: old.path, sha256: old.sha256, size: old.size, kind: old.kind, mime: '' } : null,
        after: next ? { path: next.path, sha256: next.sha256, size: next.size, kind: next.kind, mime: next.mime } : null,
      }
      const isBinaryAsset = old?.kind === 'prototype' || old?.isText === false || next?.kind === 'prototype' || next?.isText === false
      if (isBinaryAsset) {
        missingBinaryCount++
        change.binary = true
        change.degradedMessage = '已确认版本摘要已核验，历史构建包留存于原确认主机。'
      } else if (name === path && old) {
        // Major #7: Only run bounded Git historical lookup on demand when inspecting a specific file!
        const gitLookupPath = old._originalPath ?? name
        const recovered = options?.root
          ? (resolveGitHistoricalText(options.root, gitLookupPath, old.sha256, old.normalizedSha256) ??
             (gitLookupPath !== name ? resolveGitHistoricalText(options.root, name, old.sha256, old.normalizedSha256) : null))
          : null
        if (recovered) {
          try {
            const beforeText = decoder.decode(recovered)
            const afterText = next ? decoder.decode(next.bytes) : ''
            Object.assign(change, { binary: false, beforeText, afterText, lines: lineDiff(beforeText, afterText) })
          } catch {
            missingBinaryCount++
            change.binary = true
            change.degradedMessage = '已确认版本摘要已核验，历史构建包留存于原确认主机。'
          }
        } else {
          missingTextCount++
          change.binary = false
          change.degradedMessage = '该历史确认版本正文留存于原确认主机。'
        }
      }
      return [change]
    })

    const currentMatchesConfirmed = files.length === 0
    const notices: string[] = []
    if (currentMatchesConfirmed) {
      notices.push('当前工作区内容与仓库账本中的已确认版本一致（无本地历史快照）。')
    }
    if (missingBinaryCount > 0 || ledgerConfirm.files.some(f => f.kind === 'prototype' || f.isText === false)) {
      notices.push('已确认版本摘要已核验，历史构建包留存于原确认主机。')
    }
    if (missingTextCount > 0) notices.push('该历史确认版本正文留存于原确认主机。')
    if (!notices.length) notices.push('已确认版本摘要已核验，点击具体文本文件可按 Git 历史核对差异。')

    return {
      baselineAvailable: false,
      verifiedByLedger: true,
      currentMatchesConfirmed,
      baseConfirmationId,
      baseDigest: ledgerConfirm.artifactDigest,
      currentDigest: observed.digest,
      files,
      manifest: ledgerConfirm.files,
      sourceErrors: [],
      message: notices.join(' '),
      basis,
    }
  }

  const before = new Map(baseline.files.map(file => [file.path, file]))
  const after = new Map(observed.files.map(({ bytes, normalizedSha256: _n, isText: _t, ...file }) => [file.path, file]))
  const allPaths = [...new Set([...before.keys(), ...after.keys()])].sort()
  const files = allPaths.flatMap(name => {
    const old = before.get(name) ?? null
    const next = after.get(name) ?? null
    if (old?.sha256 === next?.sha256) return []
    const change: ModelRow = { path: name, status: !old ? 'added' : !next ? 'removed' : 'modified', before: old, after: next }
    if (name === path) {
      const left = old ? store.readArtifactBlob(old.sha256, old.size) : new Uint8Array()
      const right = next ? observed.files.find(file => file.path === name)!.bytes : new Uint8Array()
      if (left.byteLength + right.byteLength > 2 * 1024 * 1024)
        throw new WorkbenchError('INVALID_INPUT', '文件超过可显示的正文比较范围。', 413)
      try {
        const beforeText = decoder.decode(left), afterText = decoder.decode(right)
        if (beforeText.includes('\0') || afterText.includes('\0')) throw new TypeError('Binary artifact')
        Object.assign(change, { binary: false, beforeText, afterText, lines: lineDiff(beforeText, afterText) })
      } catch {
        change.binary = true
      }
    }
    return [change]
  })
  return { baselineAvailable: true, baseConfirmationId, baseDigest: baseline.artifactDigest,
    currentDigest: observed.digest, files, sourceErrors: [], basis }
}

function confirmationDedupeKey(record: ModelRow): string {
  const digestKey = typeof record.normalizedDigest === 'string' && record.normalizedDigest
    ? record.normalizedDigest
    : String(record.artifactDigest ?? '')
  return `${String(record.scope ?? '')}::${digestKey}`
}

export function confirmationHistory(specId: string, ownLocalConfirmations: ModelRow[],
  matchedLedgerConfirmations: LedgerConfirmEvent[], tamperedIds: Set<string>, partialTimes: string[] = []) {
  const mergedConfirmations: ModelRow[] = []
  const localById = new Map(ownLocalConfirmations.map(row => [String(row.id), row]))

  for (const item of matchedLedgerConfirmations) {
    const asRow: ModelRow = {
      id: item.id,
      specId,
      scope: item.scope,
      artifactDigest: item.artifactDigest,
      normalizedDigest: item.normalizedDigest,
      createdAt: item.createdAt,
      actor: item.actor,
      ...(item.origin ? {origin:item.origin} : {}),
      ledgerFiles: item.files,
      _ledgerSpecPath: item.specPath,
      _source: 'ledger',
    }
    const local = localById.get(item.id)
    mergedConfirmations.push(local
      ? { ...local, ...asRow, ledgerEventId: item.id, _source: 'both' }
      : asRow)
    localById.delete(item.id)
  }
  for (const row of localById.values()) {
    if (!tamperedIds.has(String(row.id))) mergedConfirmations.push(row)
  }
  mergedConfirmations.sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
    String(a.id ?? '').localeCompare(String(b.id ?? '')))

  // Coalesce adjacent imports only. A → B → A is a new decision, even if its
  // bytes equal the first A. Never bind an old actor to the latest decision.
  const history: ModelRow[] = []
  for (const row of mergedConfirmations) {
    const prior = history.at(-1)
    if (!prior || confirmationDedupeKey(prior) !== confirmationDedupeKey(row) ||
      partialTimes.some(at => at > String(prior.createdAt) && at < String(row.createdAt))) {
      history.push(row)
    } else if (prior._source === 'ledger' && row._source !== 'ledger') {
      history[history.length - 1] = { ...row, ledgerFiles: row.ledgerFiles ?? prior.ledgerFiles,
        ledgerEventId: row.ledgerEventId ?? prior.id, _ledgerSpecPath: row._ledgerSpecPath ?? prior._ledgerSpecPath, _source: 'both' }
    } else if (prior._source === 'local' && row._source === 'ledger') {
      history[history.length - 1] = { ...prior, ledgerFiles: row.ledgerFiles,
        ledgerEventId: row.id, _ledgerSpecPath: row._ledgerSpecPath, _source: 'both' }
    }
  }
  return history
}

/** Validate every linked file in the original snapshot, even when only the primary text is requested. */
export function capturedPrimary(store: WorkbenchStore, specId: string, version: string, artifactDigest: string) {
  const confirmations = store.rows('confirmations').filter(row => row.specId === specId && row.artifactDigest === version)
  for (const record of confirmations.reverse()) {
    try {
      const saved = manifest(store, String(record.id)).snapshot
      if (!saved || saved.specId !== specId || saved.confirmationId !== record.id || saved.artifactDigest !== version ||
          saved.files.filter(file => file.kind === 'spec').length !== 1) continue
      let text = ''
      for (const file of saved.files) {
        const bytes = store.readArtifactBlob(file.sha256, file.size)
        if (file.kind === 'spec') text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      }
      if (sha256(text) === artifactDigest) return text
    } catch {
      // An independently verified copy or checkout can still supply the same version.
    }
  }
}

export function confirmationMatchesCaptured(
  record: ModelRow,
  scope: string,
  captured: { digest: string, normalizedDigest: string, inputs?: Array<{ path: string, sha256: string }>, files?: CapturedFile[] },
  currentSourcePath?: string,
): boolean {
  if (record.scope !== scope) return false
  if (record.artifactDigest === captured.digest) return true
  if (record.artifactDigest === captured.normalizedDigest) return true
  if (typeof record.normalizedDigest === 'string' && record.normalizedDigest === captured.normalizedDigest) return true
  // FR-05 / Q11: If confirmation was recorded under an earlier path in a verified rename chain,
  // re-verify cryptographic equality with the renamed main spec path mapped to currentSourcePath
  // (supporting both non-prototype files and prototype asset bundles).
  if (currentSourcePath && typeof record._ledgerSpecPath === 'string' && record._ledgerSpecPath !== currentSourcePath && Array.isArray(record.ledgerFiles)) {
    const files = record.ledgerFiles as Array<{ path: string, sha256: string, normalizedSha256?: string, isText?: boolean, kind: string }>
    const rawInputs: Array<{ path: string, sha256: string }> = []
    const normInputs: Array<{ path: string, sha256: string }> = []
    for (const f of files) {
      if (f.kind === 'prototype') continue
      const mappedPath = f.path === record._ledgerSpecPath ? currentSourcePath : f.path
      rawInputs.push({ path: mappedPath, sha256: f.sha256 })
      normInputs.push({ path: mappedPath, sha256: f.isText && f.normalizedSha256 ? f.normalizedSha256 : f.sha256 })
    }
    const protoFiles = files.filter(f => f.kind === 'prototype')
    if (protoFiles.length > 0) {
      // Match prototype entries against captured inputs (entry paths in captured.inputs whose files are prototype assets)
      const protoEntryPaths = (captured.inputs ?? [])
        .map(inp => inp.path)
        .filter(entryPath => protoFiles.some(f => isPrototypeAsset(entryPath, f.path)))
      if (!protoEntryPaths.length) return false
      for (const entryPath of protoEntryPaths) {
        const bundle = protoFiles.filter(f => isPrototypeAsset(entryPath, f.path))
        if (!bundle.length) return false
        rawInputs.push({ path: entryPath, sha256: prototypeDigest(bundle.map(f => ({ path: f.path, sha256: f.sha256 }))) })
        normInputs.push({
          path: entryPath,
          sha256: prototypeDigest(bundle.map(f => ({ path: f.path, sha256: f.isText && f.normalizedSha256 ? f.normalizedSha256 : f.sha256 }))),
        })
      }
    }
    const byPath = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))
    rawInputs.sort(byPath)
    normInputs.sort(byPath)
    if (materialDigest(scope, rawInputs) === captured.digest || materialDigest(scope, normInputs) === captured.normalizedDigest) {
      return true
    }
  }
  return false
}
