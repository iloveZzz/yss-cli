import { extname } from 'node:path'
import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { isPrototypeAsset, maxPrototypeBytes, prototypeDigest, prototypeMime, type PrototypeBundle } from '../application/prototype-files.js'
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
export type CapturedFile = File & { bytes: Buffer }
type Capture = { digest: string, files: CapturedFile[] }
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

export function artifactFile(path: string, sha256: string, kind: string, bytes: Buffer): CapturedFile {
  const mime = mimeTypes[extname(path).toLowerCase()] ?? prototypeMime(path) ?? 'application/octet-stream'
  return { path, sha256, kind, size: bytes.length, mime, bytes }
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
  if (record.artifactDigest !== captured.digest)
    throw new WorkbenchError('CONCURRENT_CHANGE', '当前材料与确认版本不匹配。', 409)
  const files = captured.files.map(({ bytes, ...file }) => {
    store.storeArtifactBlob(file.sha256, bytes)
    return file
  })
  const snapshot = { specId: record.specId, confirmationId: record.id, artifactDigest: captured.digest,
    capturedAt: new Date().toISOString(), files }
  store.writeExtension('confirmationSnapshot', record.id, snapshot)
  return snapshot
}

export function findConfirmation(store: WorkbenchStore, id: string) {
  const value = store.find('confirmations', identifier.parse(id))
  if (!value) throw new WorkbenchError('NOT_FOUND', '确认记录不存在。', 404)
  return confirmation.parse(value)
}

export function manifest(store: WorkbenchStore, id: string) {
  const confirmation = findConfirmation(store, id)
  const raw = store.extensionById('confirmationSnapshot', id)
  const value = raw ? snapshot.parse(raw) : null
  if (value && (value.specId !== confirmation.specId || value.confirmationId !== id ||
      value.artifactDigest !== confirmation.artifactDigest))
    throw new WorkbenchError('RECOVERY_REQUIRED', '确认快照身份不一致。', 409)
  return { baselineAvailable: !!value, snapshot: value }
}

export function historicalArtifactFile(store: WorkbenchStore, id: string, query: unknown) {
  const { path } = recordedFileRequest.parse(query)
  const saved = manifest(store, id).snapshot?.files.find(file => file.path === path)
  if (!saved) throw new WorkbenchError('NOT_FOUND', '历史版本未留存该文件。', 404)
  return artifactFile(saved.path, saved.sha256, saved.kind, Buffer.from(store.readArtifactBlob(saved.sha256, saved.size)))
}

export function historicalPrototype(store: WorkbenchStore, id: string, entry: string): PrototypeBundle {
  const saved = manifest(store, id).snapshot?.files ?? []
  const files = saved.filter(file => file.kind === 'prototype' && isPrototypeAsset(entry, file.path))
  if (prototypeMime(entry) !== 'text/html' || !files.some(file => file.path === entry)) {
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

export function confirmationDiff(store: WorkbenchStore, specId: string, input: unknown, capture: () => Capture) {
  const { baseConfirmationId, path, basis } = differenceRequest.parse(input)
  if (findConfirmation(store, baseConfirmationId).specId !== specId)
    throw new WorkbenchError('INVALID_INPUT', '确认版本不属于当前规格。')
  const baseline = manifest(store, baseConfirmationId).snapshot
  if (!baseline) return { baseConfirmationId, baselineAvailable: false, files: [], message: '历史正文未留存。', basis }
  const observed = capture()
  const before = new Map(baseline.files.map(file => [file.path, file]))
  const after = new Map(observed.files.map(({ bytes, ...file }) => [file.path, file]))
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
