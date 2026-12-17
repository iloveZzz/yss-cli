import { createHash } from 'node:crypto'
import { z } from 'zod'
import { digest, identifier, sha256 } from '../../../protocol.js'

export const SPEC_LEDGER_DIR = '.yss/spec-ledger'
export const SPEC_LEDGER_PENDING_KIND = 'specLedgerPending'
export const MAX_PROTOTYPE_INPUTS = 2048
export const MAX_LEDGER_EVENT_BYTES = 512 * 1024

export function isSafeLedgerRelativePath(value: string): boolean {
  if (!value || value.length > 4096) return false
  if (value.startsWith('/') || value.startsWith('\\') || /[:\\\0]/.test(value)) return false
  const parts = value.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    return false
  }
  return true
}

export const safeRelativePath = z.string().min(1).max(4096).refine(isSafeLedgerRelativePath, {
  message: '账本仅允许仓库内的安全相对路径。',
})

export const ledgerFileEntry = z.object({
  path: safeRelativePath,
  kind: z.string().min(1).max(64),
  size: z.int().nonnegative(),
  sha256: digest,
  normalizedSha256: digest.optional(),
  isText: z.boolean().optional(),
})

// Shareable decision reference. No conversation or execution grant.
const origin = z.object({
  requestId: identifier, requestHash: digest, sourceDigest: digest, recordedAt: z.iso.datetime(),
  recordedBy: z.string().min(1).max(200).optional(), afterBasis: digest.optional(), adoptedConclusion: z.literal(true).optional(),
}).strict().optional()

export const ledgerConfirmEvent = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('confirm'), origin,
  id: identifier,
  specPath: safeRelativePath,
  scope: z.string().min(1).max(16_384),
  artifactDigest: digest,
  normalizedDigest: digest.optional(),
  files: z.array(ledgerFileEntry).min(1).max(5000),
  actor: z.string().min(1).max(200),
  createdAt: z.string().min(1).max(64),
})

export const ledgerQuestionDecisionEvent = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('questionDecision'), origin,
  id: identifier,
  specPath: safeRelativePath,
  questionId: identifier,
  questionDigest: digest,
  responseKind: z.enum(['answer', 'defer']),
  answer: z.string().max(16_384),
  reason: z.string().max(16_384),
  impact: z.string().max(16_384),
  excludedScope: z.string().max(16_384),
  reviewAt: z.string().max(10),
  reviewWhen: z.string().max(16_384),
  reviewUtcOffsetMinutes: z.int().min(-840).max(840).default(0),
  parentIds: z.array(identifier).max(100).default([]),
  actor: z.string().min(1).max(200),
  createdAt: z.string().min(1).max(64),
})

export const ledgerRenameEvent = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('renameSpec'),
  id: identifier,
  fromPath: safeRelativePath,
  toPath: safeRelativePath,
  actor: z.string().min(1).max(200),
  createdAt: z.string().min(1).max(64),
}).refine(event => event.fromPath !== event.toPath, {
  message: '更名事件的原路径与新路径不能相同。',
})

// A scope is a set of hashes, never a copy of the working document or a private discussion.
const scopePart = z.object({
  id: identifier, kind: z.enum(['fr','ac']), source: digest.optional(), hash: digest, condition: digest.optional(), inherited: z.literal(true).optional(), bytes: z.int().nonnegative().max(2097152),
  refs: z.array(identifier).max(500), line: z.int().positive(),
  materials: z.array(digest).max(500),
}).strict()
export const ledgerScopeEvent = z.object({
  schemaVersion: z.literal(1), kind: z.literal('adoptScope'), origin, id: identifier, specPath: safeRelativePath,
  parent: digest.nullable(), actor: z.string().min(1).max(200), createdAt: z.iso.datetime(),
  decision: identifier, operation: identifier, group: identifier, version: digest, requestHash: digest,
  exclusions: z.array(z.object({id:identifier, reason:z.string().min(1).max(500)}).strict()).max(500),
  parts: z.array(scopePart).min(1).max(5000),
  materials: z.array(z.object({ key: digest, path: safeRelativePath, sha256: digest, size: z.int().nonnegative(),
    build: digest.optional(), inputs: z.array(z.object({ path: safeRelativePath, sha256: digest }).strict()).max(MAX_PROTOTYPE_INPUTS),
  }).strict()).max(500),
}).strict()
export type LedgerScopeEvent = z.infer<typeof ledgerScopeEvent>

export const ledgerEventSchema = z.discriminatedUnion('kind', [
  ledgerConfirmEvent,
  ledgerQuestionDecisionEvent,
  ledgerRenameEvent, ledgerScopeEvent,
])

export type LedgerFileEntry = z.infer<typeof ledgerFileEntry>
export type LedgerConfirmEvent = z.infer<typeof ledgerConfirmEvent>
export type LedgerQuestionDecisionEvent = z.infer<typeof ledgerQuestionDecisionEvent>
export type LedgerRenameEvent = z.infer<typeof ledgerRenameEvent>
export type LedgerEvent = z.infer<typeof ledgerEventSchema>

export interface LedgerAnomaly {
  file: string
  kind: 'invalidJson' | 'invalidSchema' | 'unsafePath' | 'tamperedId' | 'oversized' | 'nonUtf8'
  message: string
  specPath?: string
  eventId?: string
}

export interface RenameChainResolution {
  paths: Set<string>
  ambiguous: boolean
  reason?: string
  candidates?: string[]
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function normalizeUtf8Bytes(bytes: Uint8Array): { isText: boolean, normalizedSha256?: string } {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return { isText: false }
  }
  try {
    const text = utf8Decoder.decode(bytes)
    const normalized = text.replace(/\r\n/g, '\n')
    return {
      isText: true,
      normalizedSha256: createHash('sha256').update(normalized, 'utf8').digest('hex'),
    }
  } catch {
    return { isText: false }
  }
}

export function computeMaterialDigest(scope: string, files: Array<{ path: string, sha256: string }>): string {
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  return sha256(JSON.stringify([scope, sorted.map(file => [file.path, file.sha256])]) + '\n')
}

export function canonicalLedgerJson(value: unknown): string {
  function sort(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(sort)
    if (!node || typeof node !== 'object') return node
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sort(v)]),
    )
  }
  return JSON.stringify(sort(value))
}

export function deterministicLedgerConfirmId(
  localConfirmId: string,
  specPath: string,
  scope: string,
  artifactDigest: string,
  createdAt = '',
  actor = '',
): string {
  return sha256(JSON.stringify(['ledger-confirm-export-v2', localConfirmId, specPath, scope, artifactDigest, createdAt, actor])).slice(0, 32)
}

export function ledgerEventFilename(event: Pick<LedgerEvent, 'kind' | 'id'>): string {
  return `${event.kind}-${event.id}.json`
}

export function resolveRenameChain(
  currentPath: string,
  renames: LedgerRenameEvent[],
  registeredPaths?: Set<string>,
): RenameChainResolution {
  const incoming = new Map<string, LedgerRenameEvent[]>()
  const outgoing = new Map<string, LedgerRenameEvent[]>()
  for (const event of renames) {
    const inList = incoming.get(event.toPath) ?? []
    inList.push(event)
    incoming.set(event.toPath, inList)
    const outList = outgoing.get(event.fromPath) ?? []
    outList.push(event)
    outgoing.set(event.fromPath, outList)
  }

  const visited = new Set<string>([currentPath])
  const queue = [currentPath]
  const ambiguousReasons: string[] = []
  const candidateSources = new Set<string>()

  while (queue.length) {
    const target = queue.shift()!
    const edges = incoming.get(target) ?? []
    const uniqueFrom = new Set(edges.map(edge => edge.fromPath))
    if (uniqueFrom.size > 1) {
      ambiguousReasons.push(`路径 ${target} 存在多个互不连通的更名来源：${[...uniqueFrom].sort().join('、')}`)
      for (const source of uniqueFrom) candidateSources.add(source)
      continue
    }
    for (const fromPath of uniqueFrom) {
      // Check if an old path was reused by another currently registered distinct spec
      if (registeredPaths && fromPath !== currentPath && registeredPaths.has(fromPath)) {
        ambiguousReasons.push(`原路径 ${fromPath} 已被仓库内另一份独立规格复用，请人工核对更名归属。`)
        candidateSources.add(fromPath)
        continue
      }
      // Check if fromPath was renamed to multiple different targets (forked rename)
      const outEdges = outgoing.get(fromPath) ?? []
      const uniqueTargets = new Set(outEdges.map(edge => edge.toPath))
      if (uniqueTargets.size > 1) {
        ambiguousReasons.push(`原路径 ${fromPath} 存在多个不同的更名目标：${[...uniqueTargets].sort().join('、')}`)
        candidateSources.add(fromPath)
        continue
      }
      if (!visited.has(fromPath)) {
        visited.add(fromPath)
        queue.push(fromPath)
      }
    }
  }

  if (ambiguousReasons.length) {
    return {
      paths: new Set([currentPath]),
      ambiguous: true,
      reason: ambiguousReasons.join('；'),
      candidates: [...candidateSources].sort(),
    }
  }
  return { paths: visited, ambiguous: false }
}

export function substantiveDecisionSignature(record: Record<string, unknown>): string {
  return JSON.stringify({
    kind: String(record.kind ?? record.responseKind ?? 'answer'),
    answer: String(record.answer ?? '').trim(),
    reason: String(record.reason ?? '').trim(),
    impact: String(record.impact ?? '').trim(),
    excludedScope: String(record.excludedScope ?? '').trim(),
    reviewAt: String(record.reviewAt ?? '').trim(),
    reviewWhen: String(record.reviewWhen ?? '').trim(),
    reviewUtcOffsetMinutes: Number(record.reviewUtcOffsetMinutes ?? 0),
  })
}
