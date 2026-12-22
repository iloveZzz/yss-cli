import { retiredDelivery } from '../../../protocol/retired-delivery.js'
import { z } from 'zod'
import { assertL1DraftTransition } from '../domain/l1-draft-state-machine.js'
import { opaqueId, WorkbenchError } from '../../../protocol.js'
import { type ModelRow, type WorkbenchStore } from '../../../store.js'
import { staleEventSchema } from './bot-l1-draft-inputs.js'

export const L1_DRAFT_KIND = 'botL1Draft'
const MAX_ACTIVE_DRAFTS_PER_PROJECT = 5

export type L1DraftSourceKind = 'mr_triage'
export type L1DraftStatus = 'pendingReview' | 'converted' | 'dismissed' | 'stale'
export type L1DraftAction = 'fix_in_spec' | 'rebind_resume' | 'new_delivery'

export interface L1DraftRecord {
  id: string
  revision: number
  projectId: string
  specId: string
  deliveryId: string | null
  sourceKind: L1DraftSourceKind
  sourceId: string
  sourceRevision: string
  targetSpecDigest: string
  fingerprint: string
  draftAction: L1DraftAction
  status: L1DraftStatus
  staleReason: string | null
  accessHidden: boolean
  title: string
  goalSummary: string
  affectedAcceptanceIds: string[]
  adoptedSpecClauses: string[]
  untrustedExternalExcerpts: string[]
  suggestedAllowedPaths: string[]
  recommendedBudget: { maxRounds: number, maxActiveDurationMinutes: number }
  manualEdits: { goalSummary?: boolean, recommendedBudget?: boolean, suggestedAllowedPaths?: boolean }
  teamContext: {
    roundId: string | null
    stepId: string | null
    itemVersion: string | null
    goalVersion: string | null
    resolvesReportId: string | null
    bindingId: string | null
  } | null
  preAnalysis: {
    ranAt: string
    mode: 'readonly_model' | 'custom_runner'
    host: string | null
    rootCauseSummary: string
    suggestedFiles: string[]
  } | null
  convertedMandateId: string | null
  createdAt: string
  updatedAt: string
}

export interface PreAnalysisResult {
  rootCauseSummary: string
  suggestedFiles: string[]
  host?: string | null
  mode?: 'readonly_model' | 'custom_runner'
}

export type PreAnalysisRunner = (draft: L1DraftRecord) => Promise<PreAnalysisResult>

export type RealMandateIssuer = (params: {
  draft: L1DraftRecord
  deliveryId: string
  requestId: string
  writePaths: string[]
  readPaths: string[]
  forbiddenDirs: string[]
  requiredVerifierIds: string[]
  optionalVerifierIds: string[]
  budget: {
    maxRounds: number
    verifierTimeoutMs: number
    maxActiveDurationMs: number
    sameErrorThreshold: number
    maxTokens?: number | null
  }
  acknowledgeExistingChanges: boolean
  autoReview: { enabled: boolean }
  triageSource: {
    triageItemId: string
    sourceItemIds?: string[]
    mrId: string
    headSha: string
    contentDigest: string
  } | null
}) => Promise<{ mandateId: string }>

const preAnalysisJsonSchema = z.object({
  rootCauseSummary: z.string().trim().min(1).max(2000),
  suggestedFiles: z.array(z.string().trim().min(1).max(260)).max(30).default([]),
})

function asDraft(row: ModelRow | null): L1DraftRecord | null {
  if (!row || typeof row.id !== 'string' || row.sourceKind !== 'mr_triage') return null
  const r = row as unknown as L1DraftRecord
  return {
    ...r,
    revision: typeof r.revision === 'number' && r.revision >= 1 ? r.revision : 1,
  }
}

export class BotL1DraftService {
  constructor(private readonly store: WorkbenchStore) {}

  private allDrafts(): L1DraftRecord[] {
    return this.store.extensionRows(L1_DRAFT_KIND)
      .map(asDraft)
      .filter((item): item is L1DraftRecord => item !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  list(filter?: { projectId?: string, specId?: string, includeStale?: boolean, allowedProjectIds?: ReadonlySet<string> | null }): L1DraftRecord[] {
    return this.allDrafts().filter(draft => {
      if (draft.accessHidden) return false
      if (filter?.allowedProjectIds && !filter.allowedProjectIds.has(draft.projectId)) return false
      if (filter?.projectId && draft.projectId !== filter.projectId) return false
      if (filter?.specId && draft.specId !== filter.specId) return false
      if (!filter?.includeStale && draft.status !== 'pendingReview') return false
      return true
    })
  }

  get(id: string): L1DraftRecord {
    const draft = asDraft(this.store.extensionById(L1_DRAFT_KIND, opaqueId.parse(id)))
    if (!draft || draft.accessHidden) {
      throw new WorkbenchError('NOT_FOUND', '未找到可查阅的 L1-Draft 草稿。', 404)
    }
    return draft
  }

  ingestMrTriage(_body: unknown): never {
    return retiredDelivery()
  }

  update(id: string, _body: unknown): L1DraftRecord {
    this.get(id)
    return retiredDelivery()
  }

  async runPreAnalysis(id: string): Promise<L1DraftRecord> {
    this.get(id)
    return retiredDelivery()
  }

  dismiss(id: string, expectedRevision?: number): L1DraftRecord {
    const draft = this.get(id)
    assertL1DraftTransition(draft.status, 'dismissed')
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '该草稿已被其他入口更新，请刷新后重试。', 409)
    }
    const updated: L1DraftRecord = {
      ...draft,
      revision: draft.revision + 1,
      status: 'dismissed',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(L1_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
    return updated
  }

  /**
   * FR-01.1 & FR-03.1/03.2:
   * - Rejects stale/dismissed/converted with 409 and checks optimistic revision lock;
   * - When `mandateIssue` is supplied (or `requireRealMandate` is true), invokes the real
   *   `BotMandateService.issue()` pipeline (enforcing all Wave 1 & Wave 2 gates) BEFORE marking `converted`.
   *   If issuance fails, draft stays `pendingReview` untouched.
   */
  async convert(
    id: string,
    body: unknown,
    options?: {
      disallowInlineLocalOnlySwitch?: boolean
      requireRealMandate?: boolean
    },
  ): Promise<L1DraftRecord> {
    this.get(id)
    return retiredDelivery()
  }

  /** Marks matching pendingReview drafts stale (or hides them on MR auth revocation per FR-06.2). */
  invalidate(body: unknown): { affected: number } {
    const input = staleEventSchema.parse(body)
    const now = new Date().toISOString()
    let affected = 0
    this.store.mutateExtension(() => {
      for (const draft of this.allDrafts()) {
        if (input.projectId && draft.projectId !== input.projectId) continue
        if (input.specId && draft.specId !== input.specId) continue
        if (input.deliveryId && draft.deliveryId !== input.deliveryId) continue
        if (input.sourceKind && draft.sourceKind !== input.sourceKind) continue
        if (input.sourceId && draft.sourceId !== input.sourceId) continue
        if (!input.hideAccess && draft.status !== 'pendingReview') continue
        const next: L1DraftRecord = {
          ...draft,
          revision: draft.revision + 1,
          status: draft.status === 'pendingReview' ? 'stale' : draft.status,
          staleReason: draft.status === 'pendingReview' ? input.reason : draft.staleReason,
          accessHidden: input.hideAccess ? true : draft.accessHidden,
          updatedAt: now,
        }
        this.store.writeExtension(L1_DRAFT_KIND, draft.id, next as unknown as ModelRow)
        affected++
      }
      return { changed: affected > 0, result: { affected } }
    })
    return { affected }
  }
}
