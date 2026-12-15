import { parseSpecClauses } from '../../spec-governance/index.js'
import { z } from 'zod'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow, WorkbenchStore } from '../../../store.js'

export const EVIDENCE_BASIS_KIND = 'botDeliveryEvidenceBasis'
export const MAX_BASIS_BYTES = 96 * 1024
export const MAX_ACCEPTANCE_ITEMS = 48
export const MAX_ACCEPTANCE_TEXT_BYTES = 12 * 1024

export const basisKindSchema = z.enum(['commandOutput', 'ciResult', 'manualObservation'])
export type BasisKind = z.infer<typeof basisKindSchema>

export const basisInputSchema = z.object({
  kind: basisKindSchema,
  reference: z.string().nullable().optional(),
  text: z.string(),
}).strict()
export type BasisInput = z.infer<typeof basisInputSchema>

export interface DeliveryAcceptanceItem {
  id: string
  text: string
  mandatory: boolean
  independentReview: boolean
}

export interface FrozenBasisRef {
  id: string
  revision: number
  digest: string
}

export interface StoredBasis {
  kind: BasisKind
  reference: string | null
  digest: string
  frozenDigest: string
}

const INDEPENDENT_MARKERS = ['独立核对', 'Independent Review']
const MANDATORY_MARKERS = ['必验', '必需', 'Required', '本项必须验收', '本项为必验项', '本条为必验项']

function hasMarkedSuffix(line: string, words: readonly string[]): boolean {
  const lower = line.toLowerCase()
  for (const word of words) {
    if (lower.includes(`[${word.toLowerCase()}]`) || lower.includes(`（${word.toLowerCase()}）`) || lower.includes(`(${word.toLowerCase()})`)) {
      return true
    }
    if (line.includes(word)) return true
  }
  return false
}

export function acceptanceItem(id: string, text: string): DeliveryAcceptanceItem {
  const independentReview = hasMarkedSuffix(text, INDEPENDENT_MARKERS)
  const mandatory = independentReview || hasMarkedSuffix(text, MANDATORY_MARKERS)
  return { id, text, mandatory, independentReview }
}

export function parseSpecAcceptanceItems(markdown: string): DeliveryAcceptanceItem[] {
  const { acs, warnings } = parseSpecClauses(markdown)
  const duplicate = warnings.find(row => row.kind === 'duplicateAc')
  if (duplicate) throw new WorkbenchError('CONFLICT', duplicate.message, 409)
  return acs.map(ac => acceptanceItem(ac.id, ac.rawRowText))
}

/** Validate and encode an operator or CI evidence basis payload bound to a frozen revision digest. */
export function buildEvidenceBasis(input: unknown, frozen: FrozenBasisRef): { basis: StoredBasis, bytes: Uint8Array } {
  const parsed = basisInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new WorkbenchError('INVALID_INPUT', '验收凭证参数无效，请提供凭证类型与正文内容。')
  }
  const { kind, text } = parsed.data
  if (!text.trim() || text.includes('\0')) {
    throw new WorkbenchError('INVALID_INPUT', '请提供不超过 96 KiB 的非空文本凭证。')
  }
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MAX_BASIS_BYTES) {
    throw new WorkbenchError('INVALID_INPUT', '请提供不超过 96 KiB 的非空文本凭证。')
  }

  let reference: string | null = null
  const rawRef = parsed.data.reference?.trim() ?? ''
  if (kind === 'ciResult') {
    if (!rawRef || rawRef.length > 2048 || /[\r\n\0\x00-\x1f\x7f]/.test(rawRef)) {
      throw new WorkbenchError('INVALID_INPUT', 'CI 作业编号或链接须使用不超过 2048 字符的单行文字。')
    }
    reference = rawRef
  } else if (rawRef) {
    if (rawRef.length > 2048 || /[\r\n\0\x00-\x1f\x7f]/.test(rawRef)) {
      throw new WorkbenchError('INVALID_INPUT', '凭证引用信息须使用不超过 2048 字符的单行文字。')
    }
    reference = rawRef
  }

  return {
    basis: {
      kind,
      reference,
      digest: sha256(bytes),
      frozenDigest: frozen.digest,
    },
    bytes,
  }
}

/** Read a stored basis record only if its bound frozen digest matches and its blob still exists. */
export function readEvidenceBasisText(
  store: WorkbenchStore,
  evidenceId: string,
  frozen: FrozenBasisRef,
): { basis: StoredBasis, text: string } | null {
  const raw = store.extensionById(EVIDENCE_BASIS_KIND, evidenceId)
  if (!raw) return null
  const kindParsed = basisKindSchema.safeParse(raw.kind)
  if (!kindParsed.success || typeof raw.digest !== 'string' || raw.frozenDigest !== frozen.digest) {
    return null
  }
  try {
    const blob = store.readArtifactBlob(raw.digest)
    if (blob.byteLength > MAX_BASIS_BYTES || sha256(blob) !== raw.digest) return null
    const text = new TextDecoder('utf-8', { fatal: true }).decode(blob)
    return {
      basis: {
        kind: kindParsed.data,
        reference: typeof raw.reference === 'string' ? raw.reference : null,
        digest: raw.digest,
        frozenDigest: raw.frozenDigest,
      },
      text,
    }
  } catch {
    return null
  }
}

/** Check whether readable evidence basis bytes are stored and bound to `frozen`. */
export function isEvidenceBasisAvailable(store: WorkbenchStore, evidenceId: string, frozen: FrozenBasisRef): boolean {
  return readEvidenceBasisText(store, evidenceId, frozen) !== null
}

/** Convert a StoredBasis to a serializable ModelRow for workbench_records. */
export function basisToRecord(basis: StoredBasis): ModelRow {
  return {
    kind: basis.kind,
    reference: basis.reference,
    digest: basis.digest,
    frozenDigest: basis.frozenDigest,
  }
}
