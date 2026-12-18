import { expandClauseReferences, type ParsedAcClause, type ParsedFrClause } from './spec-clauses-parser.js'

/**
 * 9 mutually-exclusive, collectively-exhaustive objective AC status buckets (FR-02).
 * Invariant: sum(buckets) === total AC count in active catalog view.
 */
export const AC_STATUS_BUCKETS = [
  'failedOrReturned',
  'ownershipPending',
  'awaitingOrReview',
  'missingEvidence',
  'passed',
  'offlineUnverified',
  'unadoptedAdded',
  'excluded',
  'noEvidenceSource',
] as const

export type AcStatusBucket = typeof AC_STATUS_BUCKETS[number]

export type AuthoritySourceKind =
  | 'team'
  | 'teamOfflineUnverified'
  | 'teamCancelled'
  | 'localArchive'
  | 'botLocal'
  | 'none'

export type ClauseDriftState =
  | 'none'
  | 'unadoptedAdded'
  | 'textChanged'
  | 'wholeSpecDrifted'
  | 'adoptedOnlyRemoved'

export type FrSummaryState =
  | 'uncovered'
  | 'offlineUnverified'
  | 'noEvidenceSource'
  | 'allExcluded'
  | 'allUnadopted'
  | 'optionalOnly'
  | 'zeroApplicable'
  | 'failedOrReturned'
  | 'ownershipPending'
  | 'awaitingOrReview'
  | 'partialOrMissing'
  | 'missingEvidence'
  | 'allPassed'

export type NonResolvedQuestionState =
  | 'open'
  | 'deferred'
  | 'overdue'
  | 'needsReview'
  | 'pendingWriteback'
  | 'responseUnverified'

export interface OqImpactRef {
  questionId: string
  title: string
  state: NonResolvedQuestionState
  blocking: boolean
  affectedScope: string
  via: 'direct' | 'ac'
}

export interface AuthorityAcRecord {
  id: string
  rawState: string
  bucket: AcStatusBucket
  required: boolean
  excluded: boolean
  exclusionReason?: string
  exclusionSource?: string
  ruleText?: string
  normalizedFingerprint?: string
  archiveFingerprint?: string
  evidenceSummary?: string
  evidenceCount: number
  decisionSummary?: string
  originRestricted?: boolean
  targetLink?: {
    kind: 'team' | 'archive' | 'bot'
    teamSpecId?: string
    roundId?: string
    itemId?: string
    stage?: string
    deliveryId?: string
    frozenId?: string
  }
}

export interface ProjectedAcClause {
  id: string
  title: string
  summary: string
  sourceKind: ParsedAcClause['sourceKind'] | 'adoptedOnly'
  line: number | null
  sectionHeading: string
  frRefs: string[]
  rawFrRefText: string
  undefinedFrRefs: string[]
  unlinkedToFr: boolean
  authoritySource: AuthoritySourceKind
  bucket: AcStatusBucket
  rawState: string | null
  required: boolean
  excluded: boolean
  exclusionReason?: string
  exclusionSource?: string
  driftState: ClauseDriftState
  adoptedSummary?: string
  historicalPassedNote?: string
  evidenceSummary?: string
  evidenceCount: number
  decisionSummary?: string
  originRestricted: boolean
  pendingOqs: OqImpactRef[]
  targetLink?: AuthorityAcRecord['targetLink']
}

export interface ProjectedFrClause {
  id: string
  title: string
  summary: string
  sourceKind: ParsedFrClause['sourceKind']
  line: number
  sectionHeading: string
  subClauseRefs: string[]
  acRefs: string[]
  covered: boolean
  pendingOqs: OqImpactRef[]
  summaryState: FrSummaryState
  passedCount: number
  applicableCount: number
  excludedCount: number
  optionalCount: number
  unadoptedAddedCount: number
  authoritySource: AuthoritySourceKind
}

export type BucketCounts = Record<AcStatusBucket, number>

export function emptyBucketCounts(): BucketCounts {
  return {
    failedOrReturned: 0,
    ownershipPending: 0,
    awaitingOrReview: 0,
    missingEvidence: 0,
    passed: 0,
    offlineUnverified: 0,
    unadoptedAdded: 0,
    excluded: 0,
    noEvidenceSource: 0,
  }
}

export function addBucketCounts(target: BucketCounts, delta: BucketCounts): void {
  for (const key of AC_STATUS_BUCKETS) {
    target[key] += delta[key]
  }
}

export function sumBucketCounts(counts: BucketCounts): number {
  let total = 0
  for (const key of AC_STATUS_BUCKETS) total += counts[key]
  return total
}

export function mapTeamItemStateToBucket(rawState: string): AcStatusBucket {
  switch (rawState) {
    case 'passed': return 'passed'
    case 'failed':
    case 'returned': return 'failedOrReturned'
    case 'ownershipPending': return 'ownershipPending'
    case 'awaitingAcceptance':
    case 'review': return 'awaitingOrReview'
    case 'missing': return 'missingEvidence'
    default: return 'awaitingOrReview'
  }
}

export function mapArchiveItemStateToBucket(rawState: string): AcStatusBucket {
  switch (rawState) {
    case 'passed': return 'passed'
    case 'failed':
    case 'rejected': return 'failedOrReturned'
    case 'pendingSignoff':
    case 'pendingReview': return 'awaitingOrReview'
    case 'missing': return 'missingEvidence'
    default: return 'awaitingOrReview'
  }
}

const NON_RESOLVED_STATES = new Set<string>([
  'open',
  'deferred',
  'overdue',
  'needsReview',
  'pendingWriteback',
  'responseUnverified',
])

export interface ProjectedQuestionInput {
  id: string
  title: string
  state: string
  blocking: boolean
  affectedScope: string
}

export interface UnmappedQuestionSummary {
  questionId: string
  title: string
  state: NonResolvedQuestionState
  blocking: boolean
  affectedScope: string
}

export function mapPendingQuestionImpacts(
  questions: ProjectedQuestionInput[],
  frOrder: string[],
  acOrder: string[],
  acToFrs: Map<string, string[]>,
): {
  frOqs: Map<string, OqImpactRef[]>
  acOqs: Map<string, OqImpactRef[]>
  unmapped: UnmappedQuestionSummary[]
} {
  const frOqs = new Map<string, OqImpactRef[]>()
  const acOqs = new Map<string, OqImpactRef[]>()
  const unmapped: UnmappedQuestionSummary[] = []

  const addUnique = (map: Map<string, OqImpactRef[]>, key: string, ref: OqImpactRef) => {
    const list = map.get(key) ?? []
    if (!list.some(item => item.questionId === ref.questionId)) {
      list.push(ref)
      map.set(key, list)
    }
  }

  for (const q of questions) {
    if (!NON_RESOLVED_STATES.has(q.state)) continue
    const state = q.state as NonResolvedQuestionState
    const expanded = expandClauseReferences(q.affectedScope, frOrder, acOrder)
    if (expanded.frIds.length === 0 && expanded.acIds.length === 0) {
      unmapped.push({
        questionId: q.id,
        title: q.title,
        state,
        blocking: q.blocking,
        affectedScope: q.affectedScope,
      })
      continue
    }
    for (const frId of expanded.frIds) {
      addUnique(frOqs, frId, {
        questionId: q.id,
        title: q.title,
        state,
        blocking: q.blocking,
        affectedScope: q.affectedScope,
        via: 'direct',
      })
    }
    for (const acId of expanded.acIds) {
      addUnique(acOqs, acId, {
        questionId: q.id,
        title: q.title,
        state,
        blocking: q.blocking,
        affectedScope: q.affectedScope,
        via: 'direct',
      })
      for (const frId of acToFrs.get(acId) ?? []) {
        addUnique(frOqs, frId, {
          questionId: q.id,
          title: q.title,
          state,
          blocking: q.blocking,
          affectedScope: q.affectedScope,
          via: 'ac',
        })
      }
    }
  }

  return { frOqs, acOqs, unmapped }
}

export interface ProjectClausesInput {
  parsedFrs: ParsedFrClause[]
  parsedAcs: ParsedAcClause[]
  authoritySource: AuthoritySourceKind
  authorityAcs: Map<string, AuthorityAcRecord>
  specDigestDrifted: boolean
  /** Map of AC id -> normalized fingerprint from restorable adopted source (if available). */
  adoptedFingerprints: Map<string, string> | null
  /** Map of AC id -> clause summary from restorable adopted source (for side-by-side comparison). */
  adoptedSummaries?: Map<string, string> | null
  /** Map of AC id -> same-caliber archiveAcceptanceRules fingerprint computed on current disk text. */
  currentArchiveFingerprints?: Map<string, string> | null
  /** True when main Spec Markdown is unchanged / clauses identical, only associated controlled materials changed. */
  materialOnlyDrifted?: boolean
  /** Diagnostic explanation when conservative whole-spec drift degradation is triggered. */
  driftReason?: string
  questions: ProjectedQuestionInput[]
}

export interface ProjectClausesOutput {
  frs: ProjectedFrClause[]
  acs: ProjectedAcClause[]
  adoptedOnlyRemovedAcs: ProjectedAcClause[]
  adoptedScopeAcs: ProjectedAcClause[]
  unmappedPendingQuestions: UnmappedQuestionSummary[]
  bucketCounts: BucketCounts
  adoptedBucketCounts: BucketCounts
  hasDrift: boolean
  driftMode: 'none' | 'perClause' | 'wholeSpecConservative'
  degradedPassedCount: number
  materialOnlyDrift: boolean
  driftReason?: string
}

export function projectSpecClauses(input: ProjectClausesInput): ProjectClausesOutput {
  const {
    parsedFrs,
    parsedAcs,
    authoritySource,
    authorityAcs,
    specDigestDrifted,
    adoptedFingerprints,
    adoptedSummaries,
    currentArchiveFingerprints,
    materialOnlyDrifted,
    driftReason: inputDriftReason,
    questions,
  } = input

  const hasAuthorityRecord = (authoritySource !== 'none' || authorityAcs.size > 0) && authoritySource !== 'teamOfflineUnverified'

  const frOrder = parsedFrs.map(f => f.id)
  const acOrder = parsedAcs.map(a => a.id)
  const acToFrs = new Map<string, string[]>(parsedAcs.map(a => [a.id, a.frRefs]))
  const { frOqs, acOqs, unmapped } = mapPendingQuestionImpacts(questions, frOrder, acOrder, acToFrs)

  const diskAcIds = new Set(acOrder)
  const bucketCounts = emptyBucketCounts()
  let hasDrift = false
  let hasConservativeClause = false
  let degradedPassedCount = 0

  const projectedDiskAcs: ProjectedAcClause[] = parsedAcs.map(ac => {
    const auth = authorityAcs.get(ac.id)
    let bucket: AcStatusBucket = 'noEvidenceSource'
    let rawState: string | null = null
    let required = true
    let excluded = false
    let driftState: ClauseDriftState = 'none'
    let adoptedSummary: string | undefined
    let historicalPassedNote: string | undefined

    if (authoritySource === 'teamOfflineUnverified') {
      bucket = 'offlineUnverified'
      rawState = 'offlineUnverified'
    } else if (authoritySource === 'none' && !hasAuthorityRecord) {
      bucket = 'noEvidenceSource'
      rawState = null
    } else if (!auth && authoritySource === 'botLocal' && !specDigestDrifted) {
      bucket = 'noEvidenceSource'
    } else if (!auth) {
      bucket = 'unadoptedAdded'
      rawState = 'unadoptedAdded'
      driftState = 'unadoptedAdded'
      hasDrift = true
    } else {
      rawState = auth.rawState
      required = auth.required
      excluded = auth.excluded
      bucket = auth.excluded ? 'excluded' : auth.bucket

      if (specDigestDrifted) {
        const restoredFp = adoptedFingerprints?.get(ac.id) ?? auth.normalizedFingerprint
        const currentArchiveFp = currentArchiveFingerprints?.get(ac.id)
        const archiveFp = auth.archiveFingerprint

        if (restoredFp) {
          if (restoredFp !== ac.normalizedFingerprint) {
            driftState = 'textChanged'
            hasDrift = true
            adoptedSummary = adoptedSummaries?.get(ac.id) ?? auth.ruleText
            if (bucket === 'passed') {
              historicalPassedNote = '旧采用版曾通过；当前条文已变更，旧版证据待复核。'
              bucket = 'awaitingOrReview'
              degradedPassedCount++
            }
          }
        } else if (archiveFp && currentArchiveFp) {
          if (archiveFp !== currentArchiveFp) {
            driftState = 'textChanged'
            hasDrift = true
            adoptedSummary = auth.ruleText
            if (bucket === 'passed') {
              historicalPassedNote = '旧采用版曾通过；当前条文已变更，旧版证据待复核。'
              bucket = 'awaitingOrReview'
              degradedPassedCount++
            }
          }
        } else if (adoptedFingerprints !== null) {
          // Adopted Markdown text was restored, yet this AC id was not parsed in the restored text
          driftState = 'textChanged'
          hasDrift = true
          adoptedSummary = auth.ruleText
          if (bucket === 'passed') {
            historicalPassedNote = '旧采用版曾通过；当前条文与旧版结构不一致，旧版证据待复核。'
            bucket = 'awaitingOrReview'
            degradedPassedCount++
          }
        } else {
          driftState = 'wholeSpecDrifted'
          hasDrift = true
          hasConservativeClause = true
          adoptedSummary = auth.ruleText
          if (bucket === 'passed') {
            historicalPassedNote = '旧采用版曾通过；正文已偏离采用版且无法还原旧版原文逐条比对，降级待复核。'
            bucket = 'awaitingOrReview'
            degradedPassedCount++
          }
        }
      }
    }

    bucketCounts[bucket]++

    return {
      id: ac.id,
      title: ac.title,
      summary: ac.summary,
      sourceKind: ac.sourceKind,
      line: ac.line,
      sectionHeading: ac.sectionHeading,
      frRefs: ac.frRefs,
      rawFrRefText: ac.rawFrRefText,
      undefinedFrRefs: ac.undefinedFrRefs,
      unlinkedToFr: ac.unlinkedToFr,
      authoritySource,
      bucket,
      rawState,
      required,
      excluded,
      exclusionReason: auth?.exclusionReason,
      exclusionSource: auth?.exclusionSource,
      driftState,
      ...(adoptedSummary ? { adoptedSummary } : {}),
      historicalPassedNote,
      evidenceSummary: auth?.evidenceSummary,
      evidenceCount: auth?.evidenceCount ?? 0,
      decisionSummary: auth?.decisionSummary,
      originRestricted: Boolean(auth?.originRestricted),
      pendingOqs: acOqs.get(ac.id) ?? [],
      targetLink: auth?.targetLink,
    }
  })

  // Adopted-only removed ACs (present in authority round/archive, deleted/renamed from current disk text)
  const adoptedOnlyRemovedAcs: ProjectedAcClause[] = []
  if (hasAuthorityRecord) {
    for (const [acId, auth] of authorityAcs.entries()) {
      if (diskAcIds.has(acId)) continue
      hasDrift = true
      adoptedOnlyRemovedAcs.push({
        id: acId,
        title: auth.ruleText?.slice(0, 120) || acId,
        summary: auth.ruleText || '仅存在于本轮采用版本中，当前磁盘正文已移除该条款。',
        sourceKind: 'adoptedOnly',
        line: null,
        sectionHeading: '',
        frRefs: [],
        rawFrRefText: '',
        undefinedFrRefs: [],
        unlinkedToFr: true,
        authoritySource,
        bucket: auth.excluded ? 'excluded' : auth.bucket,
        rawState: auth.rawState,
        required: auth.required,
        excluded: auth.excluded,
        exclusionReason: auth.exclusionReason,
        exclusionSource: auth.exclusionSource,
        driftState: 'adoptedOnlyRemoved',
        evidenceSummary: auth.evidenceSummary,
        evidenceCount: auth.evidenceCount,
        decisionSummary: auth.decisionSummary,
        originRestricted: Boolean(auth.originRestricted),
        pendingOqs: [],
        targetLink: auth.targetLink,
      })
    }
  }

  // Adopted scope view ("仅本轮采用范围"): exact set of authorityAcs, strictly consistent counts
  const adoptedBucketCounts = emptyBucketCounts()
  const projectedDiskById = new Map(projectedDiskAcs.map(item => [item.id, item]))
  const removedById = new Map(adoptedOnlyRemovedAcs.map(item => [item.id, item]))
  const adoptedScopeAcs: ProjectedAcClause[] = []
  if (hasAuthorityRecord) {
    for (const acId of authorityAcs.keys()) {
      const item = projectedDiskById.get(acId) ?? removedById.get(acId)
      if (!item) continue
      adoptedBucketCounts[item.bucket]++
      adoptedScopeAcs.push(item)
    }
  }

  // Project FRs with exact FR-03 multi-dimensional rules (including exhaustive M = 0 branches)
  const acsByFr = new Map<string, ProjectedAcClause[]>()
  for (const ac of projectedDiskAcs) {
    for (const frId of ac.frRefs) {
      const list = acsByFr.get(frId) ?? []
      list.push(ac)
      acsByFr.set(frId, list)
    }
  }

  const projectedFrs: ProjectedFrClause[] = parsedFrs.map(fr => {
    const linked = acsByFr.get(fr.id) ?? []
    const acRefs = linked.map(item => item.id)
    const covered = linked.length > 0
    const pendingOqs = frOqs.get(fr.id) ?? []

    let excludedCount = 0
    let optionalCount = 0
    let unadoptedAddedCount = 0
    const applicable: ProjectedAcClause[] = []

    for (const ac of linked) {
      if (ac.bucket === 'unadoptedAdded') {
        unadoptedAddedCount++
      } else if (ac.bucket === 'excluded' || ac.excluded) {
        excludedCount++
      } else if (!ac.required) {
        optionalCount++
      } else if (ac.bucket !== 'noEvidenceSource' && ac.bucket !== 'offlineUnverified') {
        applicable.push(ac)
      }
    }

    const applicableCount = applicable.length
    const passedCount = applicable.filter(ac => ac.bucket === 'passed').length

    let summaryState: FrSummaryState
    if (!covered) {
      summaryState = 'uncovered'
    } else if (authoritySource === 'teamOfflineUnverified') {
      summaryState = 'offlineUnverified'
    } else if (authoritySource === 'none' || linked.every(ac => ac.bucket === 'noEvidenceSource')) {
      summaryState = 'noEvidenceSource'
    } else if (applicableCount === 0) {
      const adoptedLinked = linked.filter(ac => ac.bucket !== 'unadoptedAdded')
      if (adoptedLinked.length === 0 && unadoptedAddedCount > 0) {
        summaryState = 'allUnadopted'
      } else if (excludedCount > 0 && optionalCount === 0) {
        summaryState = 'allExcluded'
      } else if (optionalCount > 0 && excludedCount === 0) {
        summaryState = 'optionalOnly'
      } else {
        summaryState = 'zeroApplicable'
      }
    } else {
      // M > 0: strict risk-first precedence
      if (applicable.some(ac => ac.bucket === 'failedOrReturned')) {
        summaryState = 'failedOrReturned'
      } else if (applicable.some(ac => ac.bucket === 'ownershipPending')) {
        summaryState = 'ownershipPending'
      } else if (applicable.some(ac => ac.bucket === 'awaitingOrReview')) {
        summaryState = 'awaitingOrReview'
      } else if (applicable.some(ac => ac.bucket === 'missingEvidence')) {
        summaryState = passedCount > 0 ? 'partialOrMissing' : 'missingEvidence'
      } else {
        summaryState = 'allPassed'
      }
    }

    return {
      id: fr.id,
      title: fr.title,
      summary: fr.summary,
      sourceKind: fr.sourceKind,
      line: fr.line,
      sectionHeading: fr.sectionHeading,
      subClauseRefs: fr.subClauseRefs,
      acRefs,
      covered,
      pendingOqs,
      summaryState,
      passedCount,
      applicableCount,
      excludedCount,
      optionalCount,
      unadoptedAddedCount,
      authoritySource,
    }
  })

  const driftMode: ProjectClausesOutput['driftMode'] = !hasDrift
    ? 'none'
    : hasConservativeClause
      ? 'wholeSpecConservative'
      : 'perClause'
  const materialOnlyDrift = Boolean(!hasDrift && hasAuthorityRecord && materialOnlyDrifted)
  const driftReason = driftMode === 'wholeSpecConservative' ? inputDriftReason : undefined

  return {
    frs: projectedFrs,
    acs: projectedDiskAcs,
    adoptedOnlyRemovedAcs,
    adoptedScopeAcs,
    unmappedPendingQuestions: unmapped,
    bucketCounts,
    adoptedBucketCounts,
    hasDrift,
    driftMode,
    degradedPassedCount,
    materialOnlyDrift,
    ...(driftReason ? { driftReason } : {}),
  }
}
