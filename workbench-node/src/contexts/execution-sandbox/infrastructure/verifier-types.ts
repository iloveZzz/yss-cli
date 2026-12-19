import type { WorkbenchStore } from '../../../store.js'
import type { DeliveryCandidate } from '../worktree/delivery-worktree.js'
import type { VerificationInputs } from './verification-inputs.js'
import type { VerifierSpecInput, verifierMeasurements } from './verifier-protocol.js'

export interface StoredVerifierSpec extends VerifierSpecInput {
  localBrowser?: true
  configDigest: string
}

export interface StoredProjectVerifiers {
  [key: string]: unknown
  projectId: string
  version: number
  updatedAt: string
  items: StoredVerifierSpec[]
}

export interface VerifierCapabilityResult {
  ready: boolean
  platform: string
  arch: string
  missingCapabilities: string[]
  reason: string | null
  probedAt: string
}

export interface SideEffectViolation {
  path: string
  kind: 'added' | 'modified' | 'removed' | 'mode_changed'
}

export type VerifierOutcome = 'passed' | 'failed' | 'timeout' | 'runner_error' | 'side_effect_blocked'

export interface StoredVerifierCredential {
  application?: {digest:string; artifact:string; recipe:string; native?:string; environment:string}
  upstreamDigest?: string
  [key: string]: unknown
  id: string
  deliveryId: string | null
  mandateId: string | null
  mandateRevision: number | null
  projectId: string
  verifierId: string
  verifierName: string
  verifierConfigDigest: string
  runnerDigest?: string
  argv: string[]
  filterTarget: string | null
  worktreeDigestBefore: string
  worktreeDigestAfter: string
  startedAt: string
  finishedAt: string
  durationMs: number
  exitCode: number | null
  signal: string | null
  status: VerifierOutcome
  sideEffect: {
    detected: boolean
    violations: SideEffectViolation[]
    rollbackStatus: 'not_needed' | 'rolled_back' | 'rollback_failed'
    rollbackError: string | null
  }
  artifactPathsObserved: string[]
  measurements?: ReturnType<typeof verifierMeasurements>
  logBlobSha256: string
  logBytes: number
  logTruncated: boolean
  logExcerpt: string
}

export interface RunVerifierOptions {
  upstream?: VerificationInputs
  store: WorkbenchStore
  projectId: string
  mainCheckoutRoot: string
  commonGitDir: string
  candidate: Pick<DeliveryCandidate, 'worktree' | 'prefix' | 'baseHead'>
  verifier: StoredVerifierSpec
  filterTarget?: string | null
  timeoutMs?: number
  deliveryId?: string | null
  mandateId?: string | null
  mandateRevision?: number | null
  signal?: AbortSignal
  /** Optional explicit test overrides for probe/sandbox diagnostics; never relaxed in production. */
  extraReadableToolDirs?: readonly string[]
}
