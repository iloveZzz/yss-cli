import { z } from 'zod'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from './store.js'

export const L1_DRAFT_KIND = 'botL1Draft'
const MAX_ACTIVE_DRAFTS_PER_PROJECT = 5

export type L1DraftSourceKind = 'mr_triage' | 'team_return' | 'team_goal_drift'
export type L1DraftStatus = 'pendingReview' | 'converted' | 'dismissed' | 'stale'
export type L1DraftAction = 'fix_in_spec' | 'rebind_resume' | 'new_delivery'

export interface L1DraftRecord {
  id: string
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
  manualEdits: { goalSummary?: boolean, recommendedBudget?: boolean }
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
    rootCauseSummary: string
    suggestedFiles: string[]
  } | null
  convertedMandateId: string | null
  createdAt: string
  updatedAt: string
}

const mrTriageIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId,
  mrId: z.string().min(1).max(200),
  headSha: z.string().min(1).max(128),
  failureSetDigest: z.string().min(1).max(128),
  targetSpecDigest: z.string().min(1).max(128),
  verdict: z.enum(['in_spec', 'out-of-spec', 'insufficient_info']),
  title: z.string().min(1).max(300),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
  untrustedExternalExcerpts: z.array(z.string().max(2000)).default([]),
  affectedAcceptanceIds: z.array(z.string().max(128)).default([]),
})

const teamReturnIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId.nullable().optional().default(null),
  roundId: z.string().min(1).max(128),
  stepId: z.string().min(1).max(128),
  itemVersion: z.string().min(1).max(128),
  targetSpecDigest: z.string().min(1).max(128),
  eventType: z.enum(['returned', 'invalidate']).default('returned'),
  hasReportAndAssignee: z.boolean().default(true),
  resolvesReportId: z.string().max(128).nullable().optional().default(null),
  bindingId: z.string().max(128).nullable().optional().default(null),
  reason: z.string().min(1).max(2000),
  affectedAcceptanceIds: z.array(z.string().max(128)).default([]),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
})

const teamDriftIngestSchema = z.object({
  projectId: identifier,
  specId: identifier,
  deliveryId: opaqueId,
  roundId: z.string().min(1).max(128),
  stepId: z.string().min(1).max(128),
  goalVersion: z.string().min(1).max(128),
  previousSpecDigest: z.string().min(1).max(128),
  newSpecDigest: z.string().min(1).max(128),
  roundActive: z.boolean(),
  stepValid: z.boolean(),
  hasReportAndAssignee: z.boolean(),
  bindingId: z.string().max(128).nullable().optional().default(null),
  adoptedSpecClauses: z.array(z.string().max(1000)).default([]),
})

const updateDraftSchema = z.object({
  goalSummary: z.string().trim().min(1).max(2000).optional(),
  recommendedBudget: z.object({
    maxRounds: z.number().int().min(1).max(20),
    maxActiveDurationMinutes: z.number().int().min(1).max(240),
  }).optional(),
})

const convertDraftSchema = z.object({
  mandateId: z.string().min(1).max(128).optional(),
  bindingId: z.string().max(128).nullable().optional(),
  localOnly: z.boolean().optional().default(false),
})

const staleEventSchema = z.object({
  projectId: identifier.optional(),
  specId: identifier.optional(),
  sourceKind: z.enum(['mr_triage', 'team_return', 'team_goal_drift']).optional(),
  sourceId: z.string().min(1).max(200).optional(),
  reason: z.string().min(1).max(200),
  hideAccess: z.boolean().optional().default(false),
})

export type PreAnalysisRunner = (draft: L1DraftRecord) => Promise<{
  rootCauseSummary: string
  suggestedFiles: string[]
}>

function asDraft(row: ModelRow | null): L1DraftRecord | null {
  if (!row || typeof row.id !== 'string') return null
  return row as unknown as L1DraftRecord
}

export class BotL1DraftService {
  private readonly inFlightPreAnalysis = new Set<string>()
  private readonly preAnalysisRunner: PreAnalysisRunner

  constructor(private readonly store: WorkbenchStore, runner?: PreAnalysisRunner) {
    this.preAnalysisRunner = runner ?? (async (draft) => ({
      rootCauseSummary: `基于已采纳 Spec 条款与来源摘要（${draft.sourceKind}）完成只读归因核对，建议聚焦受影响验收项：${draft.affectedAcceptanceIds.join(', ') || '核心变更范围'}。`,
      suggestedFiles: draft.suggestedAllowedPaths.length > 0 ? draft.suggestedAllowedPaths : ['src/'],
    }))
  }

  private allDrafts(): L1DraftRecord[] {
    return this.store.extensionRows(L1_DRAFT_KIND)
      .map(asDraft)
      .filter((item): item is L1DraftRecord => item !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  list(filter?: { projectId?: string, specId?: string, includeStale?: boolean }): L1DraftRecord[] {
    return this.allDrafts().filter(draft => {
      if (draft.accessHidden) return false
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

  private upsertEventDraft(input: {
    projectId: string
    specId: string
    deliveryId: string | null
    sourceKind: L1DraftSourceKind
    sourceId: string
    sourceRevision: string
    targetSpecDigest: string
    draftAction: L1DraftAction
    title: string
    goalSummary: string
    affectedAcceptanceIds: string[]
    adoptedSpecClauses: string[]
    untrustedExternalExcerpts: string[]
    teamContext: L1DraftRecord['teamContext']
    forceRecreate?: boolean
  }): { created: boolean, reused: boolean, draft: L1DraftRecord } {
    const fingerprint = sha256(JSON.stringify([
      input.projectId, input.sourceKind, input.sourceId, input.sourceRevision, input.targetSpecDigest,
    ]))
    const existingAll = this.allDrafts()
    const exact = existingAll.find(d => d.fingerprint === fingerprint && !d.accessHidden)
    if (exact && !input.forceRecreate) {
      // Idempotent deduplication: never create a 2nd draft or displace active items on repeat refresh
      return { created: false, reused: true, draft: exact }
    }

    const now = new Date().toISOString()
    const createdDraft: L1DraftRecord = {
      id: newId(),
      projectId: input.projectId,
      specId: input.specId,
      deliveryId: input.deliveryId,
      sourceKind: input.sourceKind,
      sourceId: input.sourceId,
      sourceRevision: input.sourceRevision,
      targetSpecDigest: input.targetSpecDigest,
      fingerprint,
      draftAction: input.draftAction,
      status: 'pendingReview',
      staleReason: null,
      accessHidden: false,
      title: input.title,
      goalSummary: input.goalSummary,
      affectedAcceptanceIds: [...new Set(input.affectedAcceptanceIds)],
      adoptedSpecClauses: input.adoptedSpecClauses,
      untrustedExternalExcerpts: input.untrustedExternalExcerpts,
      suggestedAllowedPaths: [],
      recommendedBudget: { maxRounds: 3, maxActiveDurationMinutes: 20 },
      manualEdits: {},
      teamContext: input.teamContext,
      preAnalysis: null,
      convertedMandateId: null,
      createdAt: now,
      updatedAt: now,
    }

    this.store.mutateExtension(() => {
      // Mark older revisions of the SAME source object stale so they release quota
      for (const old of existingAll) {
        if (old.projectId === input.projectId && old.sourceKind === input.sourceKind &&
            old.sourceId === input.sourceId && old.status === 'pendingReview') {
          this.store.writeExtension(L1_DRAFT_KIND, old.id, {
            ...old,
            status: 'stale',
            staleReason: 'superseded_by_new_revision',
            updatedAt: now,
          } as unknown as ModelRow)
        }
      }
      // Enforce per-project cap of 5 pendingReview drafts (oldest folds to stale: supersededByQuota)
      const remainingActive = this.allDrafts().filter(
        d => d.projectId === input.projectId && d.status === 'pendingReview' && !d.accessHidden,
      )
      remainingActive.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      while (remainingActive.length >= MAX_ACTIVE_DRAFTS_PER_PROJECT) {
        const oldest = remainingActive.shift()!
        this.store.writeExtension(L1_DRAFT_KIND, oldest.id, {
          ...oldest,
          status: 'stale',
          staleReason: 'supersededByQuota',
          updatedAt: now,
        } as unknown as ModelRow)
      }
      this.store.writeExtension(L1_DRAFT_KIND, createdDraft.id, createdDraft as unknown as ModelRow)
      return { changed: true, result: { id: createdDraft.id } }
    })

    return { created: true, reused: false, draft: createdDraft }
  }

  /** FR-01.1: Only `in_spec` L0 MR triage findings may generate an L1-Draft. */
  ingestMrTriage(body: unknown) {
    const input = mrTriageIngestSchema.parse(body)
    if (input.verdict !== 'in_spec') {
      return {
        created: false,
        reused: false,
        rejectedReason: `L0 分诊结论为 ${input.verdict}，按 Wave 1 治理红线禁止生成 L1-Draft。`,
        draft: null,
      }
    }
    return this.upsertEventDraft({
      projectId: input.projectId,
      specId: input.specId,
      deliveryId: input.deliveryId,
      sourceKind: 'mr_triage',
      sourceId: input.mrId,
      sourceRevision: `${input.headSha}:${input.failureSetDigest}`,
      targetSpecDigest: input.targetSpecDigest,
      draftAction: 'fix_in_spec',
      title: `MR 分诊修复草稿：${input.title}`,
      goalSummary: `针对 MR ${input.mrId} 检出的原 Spec 范围内失败项生成只读待审修复草稿（人工核对签发后生效）。`,
      affectedAcceptanceIds: input.affectedAcceptanceIds,
      adoptedSpecClauses: input.adoptedSpecClauses,
      untrustedExternalExcerpts: input.untrustedExternalExcerpts,
      teamContext: null,
    })
  }

  /** FR-01.1: Team `returned` creates/reuses L1-Draft; `invalidate` does NOT auto-draft. */
  ingestTeamReturn(body: unknown, options?: { forceRecreate?: boolean }) {
    const input = teamReturnIngestSchema.parse(body)
    if (input.eventType !== 'returned') {
      return {
        created: false,
        reused: false,
        rejectedReason: '负责人作废证据（invalidate）仅保留提示，不自动起草修复草稿。',
        draft: null,
      }
    }
    if (!input.hasReportAndAssignee) {
      return {
        created: false,
        reused: false,
        rejectedReason: '当前成员不具备该步骤的 report 与 assignee 资格，不生成可签发草稿。',
        draft: null,
      }
    }
    return this.upsertEventDraft({
      projectId: input.projectId,
      specId: input.specId,
      deliveryId: input.deliveryId,
      sourceKind: 'team_return',
      sourceId: `${input.roundId}:${input.stepId}`,
      sourceRevision: input.itemVersion,
      targetSpecDigest: input.targetSpecDigest,
      draftAction: 'fix_in_spec',
      title: `团队退回修复草稿（步骤 ${input.stepId}）`,
      goalSummary: `针对团队退回意见起草只读修复草稿：${input.reason}`,
      affectedAcceptanceIds: input.affectedAcceptanceIds,
      adoptedSpecClauses: input.adoptedSpecClauses,
      untrustedExternalExcerpts: [input.reason],
      teamContext: {
        roundId: input.roundId,
        stepId: input.stepId,
        itemVersion: input.itemVersion,
        goalVersion: null,
        resolvesReportId: input.resolvesReportId,
        bindingId: input.bindingId,
      },
      forceRecreate: options?.forceRecreate,
    })
  }

  /** FR-01.1: Strict Wave 2 FR-02.3 three-way split for team goal drift. */
  ingestTeamDrift(body: unknown) {
    const input = teamDriftIngestSchema.parse(body)
    if (!input.roundActive || !input.stepValid || !input.hasReportAndAssignee) {
      return {
        created: false,
        reused: false,
        rejectedReason: '团队轮次已结束、步骤无效或成员已失权/改派，严禁生成可签发草稿。',
        draft: null,
      }
    }
    const specChanged = input.previousSpecDigest !== input.newSpecDigest
    return this.upsertEventDraft({
      projectId: input.projectId,
      specId: input.specId,
      deliveryId: specChanged ? null : input.deliveryId,
      sourceKind: 'team_goal_drift',
      sourceId: `${input.roundId}:${input.stepId}`,
      sourceRevision: `${input.goalVersion}:${input.newSpecDigest}`,
      targetSpecDigest: input.newSpecDigest,
      draftAction: specChanged ? 'new_delivery' : 'rebind_resume',
      title: specChanged
        ? `Spec 换版新建交付草稿（目标 ${input.goalVersion}）`
        : `团队目标重绑续跑草稿（目标 ${input.goalVersion}）`,
      goalSummary: specChanged
        ? '团队 Spec 正文已换版（specDigest 变更），请核对新版条款后另开新交付任务（不可续跑旧任务）。'
        : '团队目标版本已微调且 specDigest 未变，核对后可显式重绑并续跑原交付任务。',
      affectedAcceptanceIds: [],
      adoptedSpecClauses: input.adoptedSpecClauses,
      untrustedExternalExcerpts: [],
      teamContext: {
        roundId: input.roundId,
        stepId: input.stepId,
        itemVersion: null,
        goalVersion: input.goalVersion,
        resolvesReportId: null,
        bindingId: input.bindingId,
      },
    })
  }

  /** Wave 2 UI "基于退回起草修复" reuses active same-source L1-Draft or regenerates if dismissed/stale. */
  openOrRecreateForTeamReturn(body: unknown) {
    const parsed = teamReturnIngestSchema.parse(body)
    const fp = sha256(JSON.stringify([
      parsed.projectId, 'team_return', `${parsed.roundId}:${parsed.stepId}`, parsed.itemVersion, parsed.targetSpecDigest,
    ]))
    const active = this.allDrafts().find(d => d.fingerprint === fp && d.status === 'pendingReview' && !d.accessHidden)
    if (active) return { created: false, reused: true, draft: active }
    return this.ingestTeamReturn(body, { forceRecreate: true })
  }

  update(id: string, body: unknown): L1DraftRecord {
    const draft = this.get(id)
    if (draft.status !== 'pendingReview') {
      throw new WorkbenchError('CONFLICT', `仅待审草稿允许编辑（当前状态：${draft.status}）。`, 409)
    }
    const input = updateDraftSchema.parse(body)
    const now = new Date().toISOString()
    const updated: L1DraftRecord = {
      ...draft,
      ...(input.goalSummary !== undefined ? { goalSummary: input.goalSummary } : {}),
      ...(input.recommendedBudget !== undefined ? { recommendedBudget: input.recommendedBudget } : {}),
      manualEdits: {
        ...draft.manualEdits,
        ...(input.goalSummary !== undefined ? { goalSummary: true } : {}),
        ...(input.recommendedBudget !== undefined ? { recommendedBudget: true } : {}),
      },
      updatedAt: now,
    }
    this.store.saveExtension(L1_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
    return updated
  }

  /** FR-02.2: Single-flight on-demand read-only pre-analysis; never overwrites manual edits or resurrects stale drafts. */
  async runPreAnalysis(id: string, runnerOverride?: PreAnalysisRunner): Promise<L1DraftRecord> {
    const draft = this.get(id)
    if (draft.status !== 'pendingReview') {
      throw new WorkbenchError('CONFLICT', `草稿已处于 ${draft.status} 状态，禁止执行只读预分析。`, 409)
    }
    if (this.inFlightPreAnalysis.has(draft.id)) {
      throw new WorkbenchError('CONFLICT', '该草稿已有只读预分析正在执行，请勿重复触发。', 409)
    }
    this.inFlightPreAnalysis.add(draft.id)
    try {
      const analysis = await (runnerOverride ?? this.preAnalysisRunner)(draft)
      // Anti-resurrection & manual-edit preservation check
      const latest = asDraft(this.store.extensionById(L1_DRAFT_KIND, draft.id))
      if (!latest || latest.accessHidden || latest.status !== 'pendingReview') {
        return latest ?? draft
      }
      const now = new Date().toISOString()
      const merged: L1DraftRecord = {
        ...latest,
        suggestedAllowedPaths: [...new Set([...latest.suggestedAllowedPaths, ...analysis.suggestedFiles])],
        preAnalysis: {
          ranAt: now,
          rootCauseSummary: analysis.rootCauseSummary,
          suggestedFiles: analysis.suggestedFiles,
        },
        updatedAt: now,
      }
      this.store.saveExtension(L1_DRAFT_KIND, draft.id, merged as unknown as ModelRow)
      return merged
    } finally {
      this.inFlightPreAnalysis.delete(draft.id)
    }
  }

  dismiss(id: string): L1DraftRecord {
    const draft = this.get(id)
    if (draft.status === 'converted') {
      throw new WorkbenchError('CONFLICT', '已签发转正的草稿不可忽略关闭。', 409)
    }
    const updated: L1DraftRecord = {
      ...draft,
      status: 'dismissed',
      updatedAt: new Date().toISOString(),
    }
    this.store.saveExtension(L1_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
    return updated
  }

  /** FR-02.3 & FR-02.4: Reject stale/dismissed/converted with 409; preserve Wave 2 team binding on conversion. */
  convert(id: string, body: unknown): L1DraftRecord {
    const draft = this.get(id)
    if (draft.status !== 'pendingReview') {
      throw new WorkbenchError(
        'CONFLICT',
        `草稿已处于 ${draft.status}${draft.staleReason ? `（${draft.staleReason}）` : ''} 状态，禁止盲签；请基于最新基线重新核对生成。`,
        409,
      )
    }
    const input = convertDraftSchema.parse(body ?? {})
    const isTeamOrigin = draft.sourceKind === 'team_return' || draft.sourceKind === 'team_goal_drift'
    if (isTeamOrigin && !input.localOnly) {
      const effectiveBinding = input.bindingId ?? draft.teamContext?.bindingId
      if (!effectiveBinding) {
        throw new WorkbenchError(
          'CONFLICT',
          '团队来源草稿签发必须持有有效的在线团队步骤 bindingId（或明确切换仅本机演练）。',
          409,
        )
      }
    }
    const now = new Date().toISOString()
    const updated: L1DraftRecord = {
      ...draft,
      status: 'converted',
      convertedMandateId: input.mandateId ?? newId(),
      teamContext: draft.teamContext
        ? { ...draft.teamContext, bindingId: input.bindingId ?? draft.teamContext.bindingId }
        : null,
      updatedAt: now,
    }
    this.store.saveExtension(L1_DRAFT_KIND, draft.id, updated as unknown as ModelRow)
    return updated
  }

  /** Marks matching pendingReview drafts stale (or hides them on team/MR auth revocation per FR-06.2). */
  invalidate(body: unknown): { affected: number } {
    const input = staleEventSchema.parse(body)
    const now = new Date().toISOString()
    let affected = 0
    this.store.mutateExtension(() => {
      for (const draft of this.allDrafts()) {
        if (input.projectId && draft.projectId !== input.projectId) continue
        if (input.specId && draft.specId !== input.specId) continue
        if (input.sourceKind && draft.sourceKind !== input.sourceKind) continue
        if (input.sourceId && draft.sourceId !== input.sourceId) continue
        if (!input.hideAccess && draft.status !== 'pendingReview') continue
        const next: L1DraftRecord = {
          ...draft,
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
