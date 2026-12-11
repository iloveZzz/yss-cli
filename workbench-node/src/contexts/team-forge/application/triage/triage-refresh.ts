import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import { sha256 } from '../../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../../store.js'
import {
  assertTriageBindingTransition,
  assertTriageMrStatusTransition,
} from '../../domain/mr-triage-state-machine.js'
import {
  AUTH_REVOKED_CODES,
  computeEventContentDigest,
  defaultReadOnlyAnalyzer,
  enforceTriageGuardrails,
  extractSpecClauseHighlights,
  MR_TRIAGE_BINDING_KIND,
  MR_TRIAGE_ITEM_KIND,
  sanitizeUntrustedText,
  type FetchedMrSnapshot,
  type FetchedRemoteEvent,
  type StoredTriageBinding,
  type StoredTriageItem,
  type TriageAnalyzer,
  type TriageDeliveryPort,
  type TriageFetcher,
  type TriageL1DraftSink,
  type TriageRepositoryPort,
} from '../../domain/triage-guardrails.js'
import { ForgeReadError } from '../../infrastructure/forge.js'
import { createIsolatedReadOnlyTriageAnalyzer } from '../../infrastructure/triage-forge-fetcher.js'

export interface TriageRefreshResult {
  binding: StoredTriageBinding
  items: StoredTriageItem[]
  newItemIds: string[]
  supersededItemIds: string[]
  staledItemIds: string[]
  headSha: string | null
  headChanged: boolean
  error: { code: string, message: string } | null
}

export interface TriageRefreshContext {
  workbench: Workbench
  store: WorkbenchStore
  repo: TriageRepositoryPort
  delivery: TriageDeliveryPort
  fetcher: TriageFetcher
  analyzer: TriageAnalyzer
  l1DraftSink?: TriageL1DraftSink
  onChanged?: () => void
  rawItemsForDelivery(deliveryId: string): StoredTriageItem[]
  getForDelivery(deliveryId: string): { binding: StoredTriageBinding | null, items: StoredTriageItem[] }
  clearBindingPoll(deliveryId: string): void
  scheduleBindingPoll(binding: StoredTriageBinding): void
}

export function currentSpecAdoptedInfo(workbench: Workbench, specId: string): { specDigest: string, specText: string } {
  const spec = workbench.spec(specId)
  const project = workbench.project(String(spec.projectId))
  const root = getRoot(project)
  const captured = workbench.captureVersion(spec, root)
  const source = workbench.source(specId)
  return { specDigest: captured.digest, specText: source.text }
}

/**
 * Execute remote MR event ingestion, diff/stale marking, edit superseding, guardrail classification,
 * atomic persistence, and resilient L1-Draft ingestion for a single explicitly bound MR.
 */
export async function refreshBoundMr(
  ctx: TriageRefreshContext,
  did: string,
  binding: StoredTriageBinding,
  abortSignal: AbortSignal,
  options?: { useLlm?: boolean },
): Promise<TriageRefreshResult> {
  const { task } = ctx.delivery.getTaskRecord(did)
  const { specDigest, specText } = currentSpecAdoptedInfo(ctx.workbench, task.source.specId)
  const latestFrozen = task.freezes.length > 0
    ? ctx.delivery.frozen(did, task.freezes[task.freezes.length - 1]!.id)
    : null
  const frozenDiffSummary = latestFrozen?.diffText ? latestFrozen.diffText.slice(0, 12_000) : null

  let snapshot: FetchedMrSnapshot
  try {
    snapshot = await ctx.fetcher(binding, abortSignal)
  } catch (error) {
    const now = new Date().toISOString()
    const forgeErr = error instanceof ForgeReadError ? error : null
    const code = forgeErr?.problem.code ?? 'network'
    const message = forgeErr?.problem.message ?? (error instanceof Error ? error.message : '拉取远端 MR 状态失败。')

    if (AUTH_REVOKED_CODES.has(code)) {
      // Auth revoked / permission lost -> stop polling immediately & redact remote excerpts (FR-06.2 / AC-11)!
      assertTriageBindingTransition(binding.status, 'auth_revoked')
      ctx.clearBindingPoll(did)
      const revoked: StoredTriageBinding = {
        ...binding,
        status: 'auth_revoked',
        lastPollError: { code, message, at: now },
        version: binding.version + 1,
        updatedAt: now,
      }
      ctx.repo.save(MR_TRIAGE_BINDING_KIND, revoked.id, revoked)
      ctx.onChanged?.()
      const view = ctx.getForDelivery(did)
      return {
        binding: revoked,
        items: view.items,
        newItemIds: [],
        supersededItemIds: [],
        staledItemIds: [],
        headSha: revoked.lastHeadSha,
        headChanged: false,
        error: { code, message },
      }
    }

    // Transient network / rate-limit failure -> preserve previous triage results and lastSuccessAt (FR-06.2 / AC-11)!
    const updated: StoredTriageBinding = {
      ...binding,
      lastPollError: { code, message, at: now },
      version: binding.version + 1,
      updatedAt: now,
    }
    ctx.repo.save(MR_TRIAGE_BINDING_KIND, updated.id, updated)
    ctx.onChanged?.()
    const view = ctx.getForDelivery(did)
    return {
      binding: updated,
      items: view.items,
      newItemIds: [],
      supersededItemIds: [],
      staledItemIds: [],
      headSha: updated.lastHeadSha,
      headChanged: false,
      error: { code, message },
    }
  }

  const now = new Date().toISOString()

  // Account switch check: if previously bound under identity A and now authenticated as identity B -> auth_revoked!
  if (binding.lastIdentity && snapshot.identity !== binding.lastIdentity) {
    assertTriageBindingTransition(binding.status, 'auth_revoked')
    ctx.clearBindingPoll(did)
    const revoked: StoredTriageBinding = {
      ...binding,
      status: 'auth_revoked',
      lastPollError: {
        code: 'identityChanged',
        message: '检测到本机代码托管登录账号已切换，已立即停止轮询并收起受限远端正文。',
        at: now,
      },
      version: binding.version + 1,
      updatedAt: now,
    }
    ctx.repo.save(MR_TRIAGE_BINDING_KIND, revoked.id, revoked)
    ctx.onChanged?.()
    const view = ctx.getForDelivery(did)
    return {
      binding: revoked,
      items: view.items,
      newItemIds: [],
      supersededItemIds: [],
      staledItemIds: [],
      headSha: revoked.lastHeadSha,
      headChanged: false,
      error: { code: 'identityChanged', message: revoked.lastPollError!.message },
    }
  }

  const existingItems = ctx.rawItemsForDelivery(did)
  const recordsToSave: Array<{ kind: string, id: string, payload: ModelRow | null }> = []
  const staledItemIds: string[] = []
  const supersededItemIds: string[] = []
  const newItemIds: string[] = []

  const headSha = snapshot.headSha ?? binding.lastHeadSha ?? 'unknown'
  const mrClosedOrMerged = snapshot.mrStatus === 'merged' || snapshot.mrStatus === 'closed'
  const headChanged = Boolean(binding.lastHeadSha && snapshot.headSha && binding.lastHeadSha !== snapshot.headSha)

  // Mark prior active items stale on headSha advance, MR closed/merged, or Spec digest change (FR-06.5 / AC-11).
  for (const item of existingItems) {
    if (item.lifecycle !== 'active') continue
    let reason: string | null = null
    if (mrClosedOrMerged) {
      reason = `绑定 MR 状态已变为 ${snapshot.mrStatus}，旧分诊项归入历史。`
    } else if (headChanged && item.headSha !== headSha) {
      reason = `绑定 MR 已推送新头提交（${headSha.slice(0, 10)}），旧提交分诊项自动标为历史过期。`
    } else if (item.specDigest !== specDigest) {
      reason = '原 Spec 已采用新版本，旧版分诊项自动标为历史过期。'
    }
    if (reason) {
      item.lifecycle = 'stale'
      item.staleReason = reason
      item.version += 1
      item.updatedAt = now
      recordsToSave.push({ kind: MR_TRIAGE_ITEM_KIND, id: item.id, payload: item })
      staledItemIds.push(item.id)
    }
  }

  // Only triage events while MR is open (closed/merged MRs stop polling and don't create new actionable items).
  if (!mrClosedOrMerged) {
    const byDedupeKey = new Map<string, StoredTriageItem>()
    const activeByExternalId = new Map<string, StoredTriageItem>()
    for (const item of existingItems) {
      byDedupeKey.set(`${item.headSha}\0${item.specDigest}\0${item.dedupeKey}`, item)
      if (item.lifecycle === 'active') {
        activeByExternalId.set(item.externalId, item)
      }
    }

    for (const ev of snapshot.events) {
      const sanitizedExcerpt = sanitizeUntrustedText(ev.rawExcerpt)
      const normalizedEvent: FetchedRemoteEvent = {
        ...ev,
        rawExcerpt: ev.rawExcerpt !== null ? sanitizedExcerpt : null,
      }
      const contentDigest = computeEventContentDigest(normalizedEvent)
      const dedupeKey = sha256([binding.mrKey, normalizedEvent.externalId, contentDigest].join('\0'))
      const compositeKey = `${headSha}\0${specDigest}\0${dedupeKey}`

      // Exact deduplication: same MR + externalId + contentDigest + headSha + specDigest -> skip!
      if (byDedupeKey.has(compositeKey)) continue

      // If same externalId was previously active with DIFFERENT contentDigest (comment edited!), mark old superseded!
      let previousItemId: string | null = null
      const prev = activeByExternalId.get(normalizedEvent.externalId)
      if (prev && prev.contentDigest !== contentDigest) {
        prev.lifecycle = 'superseded'
        prev.staleReason = '外部评论或日志内容已编辑更新，由新版分诊项替代。'
        prev.version += 1
        prev.updatedAt = now
        recordsToSave.push({ kind: MR_TRIAGE_ITEM_KIND, id: prev.id, payload: prev })
        supersededItemIds.push(prev.id)
        previousItemId = prev.id
      }

      const analyzerToUse =
        options?.useLlm && ctx.analyzer === defaultReadOnlyAnalyzer
          ? createIsolatedReadOnlyTriageAnalyzer({ dataDir: ctx.store.directory })
          : ctx.analyzer
      const rawAnalysis = await analyzerToUse(
        {
          specId: task.source.specId,
          specDigest,
          adoptedSpecText: specText,
          frozenDiffSummary,
          event: normalizedEvent,
          sanitizedUntrustedExcerpt: sanitizedExcerpt,
        },
        abortSignal,
      )
      const guarded = enforceTriageGuardrails(normalizedEvent, sanitizedExcerpt, rawAnalysis)

      const itemId = newId()
      const item: StoredTriageItem = {
        id: itemId,
        deliveryId: did,
        bindingId: binding.id,
        specId: task.source.specId,
        specDigest,
        mrKey: binding.mrKey,
        mrNumber: binding.mrNumber,
        mrUrl: snapshot.mrUrl || binding.mrUrl,
        headSha,
        sourceKind: normalizedEvent.sourceKind,
        externalId: normalizedEvent.externalId,
        contentDigest,
        dedupeKey,
        untrustedPayload: {
          untrusted: true,
          author: normalizedEvent.author,
          createdAt: normalizedEvent.createdAt,
          updatedAt: normalizedEvent.updatedAt,
          url: normalizedEvent.url,
          title: normalizedEvent.title,
          filePath: normalizedEvent.filePath,
          line: normalizedEvent.line,
          jobStatus: normalizedEvent.jobStatus,
          logAccessible: normalizedEvent.logAccessible,
          rawExcerpt: normalizedEvent.rawExcerpt,
          redactedReason: null,
        },
        verdict: guarded.verdict,
        affectedAcs: guarded.affectedAcs,
        summary: guarded.summary,
        rationale: guarded.rationale,
        injectionDetected: guarded.injectionDetected,
        lifecycle: 'active',
        staleReason: null,
        ignoredReason: null,
        previousItemId,
        version: 1,
        createdAt: now,
        updatedAt: now,
      }
      recordsToSave.push({ kind: MR_TRIAGE_ITEM_KIND, id: item.id, payload: item })
      byDedupeKey.set(compositeKey, item)
      activeByExternalId.set(item.externalId, item)
      newItemIds.push(item.id)
    }
  }

  assertTriageBindingTransition(binding.status, 'active')
  assertTriageMrStatusTransition(binding.lastMrStatus, snapshot.mrStatus)
  const nextBinding: StoredTriageBinding = {
    ...binding,
    status: 'active',
    lastIdentity: snapshot.identity,
    lastHeadSha: headSha,
    lastMrStatus: snapshot.mrStatus,
    lastSuccessAt: now,
    lastPollError: null,
    version: binding.version + 1,
    updatedAt: now,
  }
  recordsToSave.push({ kind: MR_TRIAGE_BINDING_KIND, id: nextBinding.id, payload: nextBinding })
  ctx.store.commitEffects({ records: recordsToSave })

  if (ctx.l1DraftSink) {
    const projectId = task.scopes.at(-1)?.implement.projectId
    if (!projectId) {
      // No bound project on delivery task; skip L1-Draft ingestion.
    } else if (mrClosedOrMerged) {
      ctx.l1DraftSink.invalidate({
        deliveryId: did,
        sourceKind: 'mr_triage',
        sourceId: binding.mrKey,
        reason: `mr_${snapshot.mrStatus}`,
        hideAccess: false,
      })
    } else if (newItemIds.length > 0) {
      const allNow = ctx.rawItemsForDelivery(did)
      const newlyInSpec = allNow.filter(item =>
        newItemIds.includes(item.id) && item.lifecycle === 'active' && item.verdict === 'in_spec')
      if (newlyInSpec.length > 0) {
        const failureDigest = sha256(newlyInSpec.map(i => `${i.externalId}:${i.contentDigest}`).sort().join('|'))
        const suggestedPaths = newlyInSpec
          .map(i => i.untrustedPayload.filePath)
          .filter((p): p is string => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.includes('..'))
        try {
          ctx.l1DraftSink.ingestMrTriage({
            projectId,
            specId: task.source.specId,
            deliveryId: did,
            mrId: binding.mrKey,
            headSha,
            failureSetDigest: failureDigest,
            targetSpecDigest: specDigest,
            verdict: 'in_spec',
            title: newlyInSpec[0]!.summary || newlyInSpec[0]!.untrustedPayload.title || `${binding.slug} #${binding.mrNumber}`,
            adoptedSpecClauses: extractSpecClauseHighlights(specText, 2400).split('\n').filter(Boolean).slice(0, 12),
            untrustedExternalExcerpts: newlyInSpec.map(i => i.untrustedPayload.rawExcerpt || i.summary).slice(0, 8),
            affectedAcceptanceIds: [...new Set(newlyInSpec.flatMap(i => i.affectedAcs))],
            suggestedAllowedPaths: suggestedPaths,
          })
        } catch {
          // Resilient sink: do not fail triage refresh if L1-Draft ingestion rejects edge input.
        }
      }
    }
  }

  if (mrClosedOrMerged) {
    ctx.clearBindingPoll(did)
  } else {
    ctx.scheduleBindingPoll(nextBinding)
  }
  ctx.onChanged?.()
  const view = ctx.getForDelivery(did)
  return {
    binding: nextBinding,
    items: view.items,
    newItemIds,
    supersededItemIds,
    staledItemIds,
    headSha,
    headChanged,
    error: null,
  }
}
