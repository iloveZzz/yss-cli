import { z } from 'zod'
import { wireObject } from '../wire.js'

export const deliveryStatusSchema = z.enum([
  'draft',
  'review',
  'running',
  'admissionPending',
  'stopPending',
  'canceling',
  'canceled',
  'passed',
  'returned',
])
export type DeliveryStatusDto = z.infer<typeof deliveryStatusSchema>

export const mandateStatusSchema = z.enum([
  'queued',
  'running',
  'suspended',
  'revoking',
  'revoking_paused',
  'paused',
  'manual_handoff',
  'frozen',
  'auto_review',
  'ready_accept',
  'superseded',
  'terminated',
])
export type MandateStatusDto = z.infer<typeof mandateStatusSchema>

export const queueItemStatusSchema = z.enum([
  'queued',
  'running',
  'paused',
  'suspended',
  'revoking',
  'revoking_paused',
  'manual_handoff',
  'completed',
  'terminated',
])
export type QueueItemStatus = z.infer<typeof queueItemStatusSchema>

export const coordinatorChildStatusSchema = z.enum([
  'waitingStage',
  'running',
  'blockedByDependency',
  'paused',
  'frozen',
  'frozenWaived',
  'failedOrSuspended',
  'upstreamChanged',
  'revoking',
  'revoking_paused',
  'revoked',
])
export type CoordinatorChildStatusDto = z.infer<typeof coordinatorChildStatusSchema>

export const l1DraftStatusSchema = z.enum([
  'pendingReview',
  'converted',
  'dismissed',
  'stale',
])
export type L1DraftStatusDto = z.infer<typeof l1DraftStatusSchema>

export type VerifierFilterSpec =
  | { mode: 'none' }
  | {
    mode: 'file'
    prefixArgs?: string[]
    separator?: '--' | 'none'
    allowedDirs?: string[]
    allowedExtensions?: string[]
  }
  | {
    mode: 'pattern'
    flag: string
    maxLength?: number
  }

export interface VerifierSpecInput {
  reportsAcceptance?: boolean
  id: string
  name: string
  enabled?: boolean
  command: string[]
  filter?: VerifierFilterSpec
  expectedArtifactPaths?: string[]
  readOnlyCacheDirs?: string[]
  extraEnv?: Record<string, string>
  defaultTimeoutMs?: number
}

export interface StoredVerifierSpec extends Required<VerifierSpecInput> {
  configDigest: string
}

export interface StoredProjectVerifiers {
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

export interface StoredVerifierCredential {
  id: string
  deliveryId: string | null
  mandateId: string | null
  mandateRevision: number | null
  projectId: string
  verifierId: string
  verifierName: string
  verifierConfigDigest: string
  argv: string[]
  filterTarget: string | null
  worktreeDigestBefore: string
  worktreeDigestAfter: string
  startedAt: string
  finishedAt: string
  durationMs: number
  exitCode: number | null
  signal: string | null
  status: 'passed' | 'failed' | 'timeout' | 'runner_error' | 'side_effect_blocked'
  sideEffect: {
    detected: boolean
    violations: Array<{ path: string; kind: 'added' | 'modified' | 'removed' | 'mode_changed' }>
    rollbackStatus: 'not_needed' | 'rolled_back' | 'rollback_failed'
    rollbackError: string | null
  }
  artifactPathsObserved: string[]
  logBlobSha256: string
  logBytes: number
  logTruncated: boolean
  logExcerpt: string
}

export const queueItemRefSchema = wireObject({
  deliveryId: z.string().nullable().optional(),
  mandateId: z.string().nullable().optional(),
  mandateRevision: z.number().int().nullable().optional(),
  specId: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
})
