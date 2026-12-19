import type { ModelRow } from '../../../store.js'
import { sha256 } from '../../../protocol.js'
import { verifierMeasurements } from './verifier-protocol.js'
import type { RunVerifierOptions, StoredVerifierCredential, VerifierOutcome } from './verifier-types.js'
export const VERIFIER_CREDENTIAL_KIND = 'verifierCredential'
export const MAX_LOG_BLOB_BYTES = 512 * 1024
const MAX_LOG_EXCERPT_BYTES = 16 * 1024

export function persistCredential(
  options: Pick<RunVerifierOptions,'store'|'projectId'|'deliveryId'|'mandateId'|'mandateRevision'|'upstream'|'verifier'>,
  data: {
    id: string
    argv: string[]
    runnerDigest?: string
    filterTarget: string | null
    worktreeDigestBefore: string
    worktreeDigestAfter: string
    startedAt: string
    finishedAt: string
    durationMs: number
    exitCode: number | null
    signal: string | null
    status: VerifierOutcome
    sideEffect: StoredVerifierCredential['sideEffect']
    artifactPathsObserved: string[]
    logText: string
    logTruncated?: boolean
    application?: StoredVerifierCredential['application']
  },
): StoredVerifierCredential {
  const logBytesBuf = Buffer.from(data.logText || '(无输出)\n', 'utf8')
  const boundedBuf = logBytesBuf.length > MAX_LOG_BLOB_BYTES ? logBytesBuf.subarray(0, MAX_LOG_BLOB_BYTES) : logBytesBuf
  const logBlobSha256 = sha256(boundedBuf)
  const excerptBuf =
    boundedBuf.length > MAX_LOG_EXCERPT_BYTES
      ? boundedBuf.subarray(boundedBuf.length - MAX_LOG_EXCERPT_BYTES)
      : boundedBuf

  const credential: StoredVerifierCredential = {
    id: data.id,
    ...(data.application && {application:data.application}),
    deliveryId: options.deliveryId ?? null,
    mandateId: options.mandateId ?? null,
    mandateRevision: options.mandateRevision ?? null,
    projectId: options.projectId,
    verifierId: options.verifier.id,
    verifierName: options.verifier.name,
    verifierConfigDigest: options.verifier.configDigest,
    upstreamDigest: options.upstream?.digest,
    argv: data.argv,
    runnerDigest: data.runnerDigest,
    filterTarget: data.filterTarget,
    worktreeDigestBefore: data.worktreeDigestBefore,
    worktreeDigestAfter: data.worktreeDigestAfter,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    durationMs: data.durationMs,
    exitCode: data.exitCode,
    signal: data.signal,
    status: data.status,
    sideEffect: data.sideEffect,
    artifactPathsObserved: data.artifactPathsObserved,
    measurements: options.verifier.reportsAcceptance && !data.logTruncated && boundedBuf.length === logBytesBuf.length
      ? verifierMeasurements(data.logText,!!data.application) : [],
    logBlobSha256,
    logBytes: boundedBuf.length,
    logTruncated: Boolean(data.logTruncated || logBytesBuf.length > MAX_LOG_BLOB_BYTES),
    logExcerpt: excerptBuf.toString('utf8'),
  }

  options.store.commitEffects({
    records: [{ kind: VERIFIER_CREDENTIAL_KIND, id: credential.id, payload: credential as ModelRow }],
    blobs: [{ sha256: logBlobSha256, bytes: boundedBuf }],
  })
  return credential
}
