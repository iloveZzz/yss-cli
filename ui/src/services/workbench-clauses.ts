import { apiRequest } from './workbench'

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

export type BucketCounts = Record<AcStatusBucket, number>

export interface ParseWarning {
  kind: 'noStandardIds' | 'duplicateAc' | 'undefinedFrRef' | 'invalidRange' | 'nonTableAc'
  message: string
  clauseId?: string
  rawRef?: string
  line?: number
}

export interface OqImpactRef {
  questionId: string
  title: string
  state: NonResolvedQuestionState
  blocking: boolean
  affectedScope: string
  via: 'direct' | 'ac'
}

export interface UnmappedQuestionSummary {
  questionId: string
  title: string
  state: NonResolvedQuestionState
  blocking: boolean
  affectedScope: string
}

export interface ClauseTargetLink {
  kind: 'team' | 'archive' | 'bot'
  teamSpecId?: string
  roundId?: string
  itemId?: string
  stage?: string
  deliveryId?: string
  frozenId?: string
}

export interface ProjectedAcClause {
  id: string
  title: string
  summary: string
  sourceKind: 'table' | 'combinedTable' | 'heading' | 'list' | 'boldParagraph' | 'adoptedOnly'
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
  targetLink?: ClauseTargetLink
}

export interface ProjectedFrClause {
  id: string
  title: string
  summary: string
  sourceKind: 'heading' | 'table' | 'boldParagraph' | 'combinedTable'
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

export interface SpecClausesResponse {
  confirmedDigest?: string
  diskDelta?: import('./workbench-delivery').DeliveryDelta
  teamVersionChanged?: boolean
  taskDeltas?: { id: string; goal: string; revision: number; status: string; delta: import('./workbench-delivery').DeliveryDelta }[]
  sourceDigest?: string
  specId: string | null
  teamSpecId: string | null
  projectId: string | null
  projectName: string
  title: string
  sourcePath: string | null
  sourceHealth: 'available' | 'missing' | 'unreadable' | 'pureTeamNoDisk'
  sourceMessage?: string
  pureTeamNoDisk: boolean
  active: boolean
  scopeMode: 'disk' | 'adopted'
  authoritySource: AuthoritySourceKind
  authorityLabel: string
  teamFreshness?: 'online' | 'cached' | 'offlineUnverified'
  teamReadAt?: string
  teamRoundId?: string | null
  teamRoundStatus?: string | null
  adoptedSpecDigest?: string | null
  currentSpecDigest?: string | null
  offlineListSummary?: { passed: number; total: number; readAt?: string }
  hasStandardIds: boolean
  hasDrift: boolean
  driftMode: 'none' | 'perClause' | 'wholeSpecConservative'
  materialOnlyDrift?: boolean
  driftReason?: string
  originRestricted: boolean
  summary: {
    frTotal: number
    uncoveredFrCount: number
    pendingOqFrCount: number
    acTotal: number
    bucketCounts: BucketCounts
    adoptedOnlyRemovedCount: number
    adoptedScopeAcTotal: number
    adoptedBucketCounts: BucketCounts
    degradedPassedCount?: number
    warningCount: number
    unmappedPendingOqCount: number
  }
  frs: ProjectedFrClause[]
  acs: ProjectedAcClause[]
  adoptedOnlyRemovedAcs: ProjectedAcClause[]
  adoptedScopeAcs: ProjectedAcClause[]
  warnings: ParseWarning[]
  unmappedPendingQuestions: UnmappedQuestionSummary[]
  readAt: string
}

export interface GlobalClausesQuery {
  includeSpecOptions?: boolean
  sort?: 'risk' | 'number'
  dimension: 'fr' | 'ac'
  q?: string
  projectIds?: string[]
  teamProjectIds?: string[]
  specIds?: string[]
  activity?: 'active' | 'inactive' | 'all'
  includeClosed?: boolean
  contentStatuses?: string[]
  statusBuckets?: AcStatusBucket[]
  authoritySources?: AuthoritySourceKind[]
  coverage?: 'all' | 'covered' | 'uncovered'
  hasPendingOq?: boolean
  hasDrift?: boolean
  includePureTeam?: boolean
  offset?: number
  limit?: number
}

export interface GlobalFrRow {
  kind: 'fr'
  key: string
  specId: string
  projectId: string
  projectName: string
  specTitle: string
  sourcePath: string
  active: boolean
  specStatus: string
  authoritySource: AuthoritySourceKind
  hasDrift: boolean
  id: string
  title: string
  summary: string
  line: number
  sectionHeading: string
  acStatuses?: Array<AcStatusBucket | null>
  acRefs: string[]
  covered: boolean
  pendingOqs: OqImpactRef[]
  summaryState: FrSummaryState
  passedCount: number
  applicableCount: number
  excludedCount: number
  optionalCount: number
  unadoptedAddedCount: number
}

export interface GlobalAcRow {
  kind: 'ac'
  key: string
  specId: string | null
  teamSpecId: string | null
  projectId: string | null
  projectName: string
  specTitle: string
  sourcePath: string | null
  pureTeamNoDisk: boolean
  active: boolean
  specStatus: string
  authoritySource: AuthoritySourceKind
  hasDrift: boolean
  id: string
  title: string
  summary: string
  line: number | null
  sectionHeading: string
  frRefs: string[]
  undefinedFrRefs: string[]
  unlinkedToFr: boolean
  bucket: AcStatusBucket
  rawState: string | null
  required: boolean
  excluded: boolean
  driftState: ClauseDriftState
  adoptedSummary?: string
  historicalPassedNote?: string
  evidenceSummary?: string
  evidenceCount: number
  decisionSummary?: string
  originRestricted: boolean
  pendingOqs: OqImpactRef[]
  targetLink?: ClauseTargetLink
}

export interface GlobalClausesResponse {
  snapshot?: string
  dimension: 'fr' | 'ac'
  summary: {
    visibleSpecCount: number
    localSpecCount: number
    pureTeamSpecCount: number
    offlinePureTeamSpecCount: number
    noStandardIdSpecCount: number
    unreadableSpecCount: number
    includesClosed: boolean
    activity: 'active' | 'inactive' | 'all'
    frTotal: number
    uncoveredFrCount: number
    pendingOqFrCount: number
    acTotal: number
    bucketCounts: BucketCounts
    adoptedOnlyRemovedCount: number
    driftSpecCount: number
  }
  teamFreshness?: 'online' | 'cached' | 'offlineUnverified'
  teamReadAt?: string
  availableSpecs: Array<{
    specId: string | null
    teamSpecId: string | null
    title: string
    projectId: string | null
    projectName: string
    pureTeamNoDisk: boolean
  }>
  total: number
  offset: number
  limit: number
  hasMore: boolean
  items: Array<GlobalFrRow | GlobalAcRow>
  readAt: string
}

export interface BucketMeta {
  id: AcStatusBucket
  label: string
  shortLabel: string
  symbol: string
  tone: 'danger' | 'warning' | 'info' | 'success' | 'muted'
  primary: boolean
}

export const AC_BUCKET_META: Record<AcStatusBucket, BucketMeta> = {
  failedOrReturned: { id: 'failedOrReturned', label: '失败或退回', shortLabel: '失败/退回', symbol: '✕', tone: 'danger', primary: true },
  ownershipPending: { id: 'ownershipPending', label: '归属待核对', shortLabel: '归属待核', symbol: '⇄', tone: 'warning', primary: true },
  awaitingOrReview: { id: 'awaitingOrReview', label: '待签收或待复核', shortLabel: '待签/复核', symbol: '◔', tone: 'warning', primary: true },
  missingEvidence: { id: 'missingEvidence', label: '待补证', shortLabel: '待补证', symbol: '○', tone: 'info', primary: true },
  passed: { id: 'passed', label: '已通过', shortLabel: '已通过', symbol: '✓', tone: 'success', primary: true },
  offlineUnverified: { id: 'offlineUnverified', label: '状态待核对（团队离线）', shortLabel: '离线待核', symbol: '⊘', tone: 'warning', primary: false },
  unadoptedAdded: { id: 'unadoptedAdded', label: '本轮未纳入（正文新增）', shortLabel: '正文新增', symbol: '+', tone: 'info', primary: false },
  excluded: { id: 'excluded', label: '已授权排除', shortLabel: '已排除', symbol: '−', tone: 'muted', primary: false },
  noEvidenceSource: { id: 'noEvidenceSource', label: '尚无实测来源', shortLabel: '无实测', symbol: '·', tone: 'muted', primary: false },
}

export const FR_SUMMARY_META: Record<FrSummaryState, { label: string; symbol: string; tone: BucketMeta['tone'] }> = {
  uncovered: { label: '无 AC 覆盖', symbol: '!', tone: 'danger' },
  offlineUnverified: { label: '状态待核对（团队离线）', symbol: '⊘', tone: 'warning' },
  noEvidenceSource: { label: '尚无实测来源', symbol: '·', tone: 'muted' },
  allExcluded: { label: '已授权排除（0 适用项）', symbol: '−', tone: 'muted' },
  allUnadopted: { label: '本轮未纳入（0 适用项）', symbol: '+', tone: 'info' },
  optionalOnly: { label: '仅含可选验收（0 必验项）', symbol: '◇', tone: 'muted' },
  zeroApplicable: { label: '0 适用必验项', symbol: '−', tone: 'muted' },
  failedOrReturned: { label: '含失败或退回', symbol: '✕', tone: 'danger' },
  ownershipPending: { label: '含归属待核对', symbol: '⇄', tone: 'warning' },
  awaitingOrReview: { label: '待签收或待复核', symbol: '◔', tone: 'warning' },
  partialOrMissing: { label: '部分通过·待补证', symbol: '◐', tone: 'info' },
  missingEvidence: { label: '待补证', symbol: '○', tone: 'info' },
  allPassed: { label: '全部已通过', symbol: '✓', tone: 'success' },
}

export const AUTHORITY_SOURCE_LABELS: Record<AuthoritySourceKind, string> = {
  team: '团队轮次',
  teamOfflineUnverified: '团队轮次（离线·状态待核对）',
  teamCancelled: '团队轮次·已取消',
  localArchive: '历史归档',
  botLocal: 'Bot 局部实测（非团队签收）',
  none: '尚无实测来源',
}

export const DRIFT_LABELS: Record<ClauseDriftState, string> = {
  none: '',
  unadoptedAdded: '本轮未纳入（正文新增）',
  textChanged: '条文已变更（旧证据待复核）',
  wholeSpecDrifted: '正文偏离·待逐条复核',
  adoptedOnlyRemoved: '仅采用版存在（正文已移除）',
}

export const OQ_STATE_LABELS: Record<NonResolvedQuestionState, string> = {
  open: '待决定',
  deferred: '已延期',
  overdue: '延期到期',
  needsReview: '待复查',
  pendingWriteback: '待回写',
  responseUnverified: '答复待核对',
}

export async function loadSpecClauses(
  specId: string,
  options: { scope?: 'disk' | 'adopted'; includeInactive?: boolean } = {},
  signal?: AbortSignal,
): Promise<SpecClausesResponse> {
  const params = new URLSearchParams()
  if (options.scope) params.set('scope', options.scope)
  if (options.includeInactive) params.set('includeInactive', 'true')
  const qs = params.toString()
  return apiRequest<SpecClausesResponse>(
    `/api/specs/${encodeURIComponent(specId)}/clauses${qs ? `?${qs}` : ''}`,
    { method: 'GET', signal },
  )
}

export async function loadTeamSpecClauses(
  teamSpecId: string,
  signal?: AbortSignal,
): Promise<SpecClausesResponse> {
  return apiRequest<SpecClausesResponse>(
    `/api/team/specs/${encodeURIComponent(teamSpecId)}/clauses`,
    { method: 'GET', signal },
  )
}

export async function queryGlobalClauses(
  query: GlobalClausesQuery,
  signal?: AbortSignal,
): Promise<GlobalClausesResponse> {
  return apiRequest<GlobalClausesResponse>('/api/clauses/query', {
    method: 'POST',
    body: query,
    signal,
    trackIntent: false,
  })
}

export interface AffectedScopeSegment {
  kind: 'text' | 'clause'
  text: string
  clauseIds?: string[]
}

const FR_OR_AC_TOKEN_RE = /((?:FR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+|AC(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+|AV-AC\d+)(?:\.\d+)*(?:\s*(?:[～~]|\s*至\s*)\s*(?:FR(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+|AC(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+|AV-AC\d+|[A-Z]?\d{1,4})(?:\.\d+)*)?)/g

function expandSingleRangeForChip(
  raw: string,
  knownFrOrder: string[],
  knownAcOrder: string[],
): string[] {
  const knownAll = new Set([...knownFrOrder, ...knownAcOrder])
  const rangeMatch = /^([A-Za-z0-9-]+?)(?:\.\d+)*\s*(?:[～~]|\s*至\s*)\s*([A-Za-z0-9-]+?)(?:\.\d+)*$/.exec(raw.trim())
  if (!rangeMatch) {
    const base = raw.trim().replace(/\.\d+(?:\.\d+)*/g, '')
    return knownAll.has(base) ? [base] : []
  }
  const left = rangeMatch[1]!
  const rightRaw = rangeMatch[2]!
  const mLeft = /^((?:FR|AC)(?:-[A-Z][A-Z0-9]*)*-[A-Z]?|AV-AC)(\d+)$/.exec(left)
  if (!mLeft) return []
  const prefix = mLeft[1]!
  const leftNum = Number.parseInt(mLeft[2]!, 10)
  const padLen = mLeft[2]!.length
  const isFr = prefix.startsWith('FR')
  let rightId = rightRaw
  if (/^\d{1,4}$/.test(rightRaw)) {
    rightId = `${prefix}${rightRaw.padStart(padLen, '0')}`
  }
  const mRight = /^((?:FR|AC)(?:-[A-Z][A-Z0-9]*)*-[A-Z]?|AV-AC)(\d+)$/.exec(rightId)
  if (!mRight || mRight[1] !== prefix) return []
  const rightNum = Number.parseInt(mRight[2]!, 10)
  if (leftNum > rightNum) return []
  const order = isFr ? knownFrOrder : knownAcOrder
  if (!knownAll.has(left) || !knownAll.has(rightId)) return []
  return order.filter(id => {
    const m = /^((?:FR|AC)(?:-[A-Z][A-Z0-9]*)*-[A-Z]?|AV-AC)(\d+)$/.exec(id)
    if (!m || m[1] !== prefix) return false
    const n = Number.parseInt(m[2]!, 10)
    return n >= leftNum && n <= rightNum
  })
}

/**
 * Splits `affectedScope` into interactive clause chips (strictly matching known FR/AC IDs in this Spec)
 * and non-interactive plain text segments (FR-07 #2 / AC-10).
 */
export function splitAffectedScopeSegments(
  scope: string,
  knownFrOrder: string[],
  knownAcOrder: string[],
): AffectedScopeSegment[] {
  if (!scope) return []
  if (knownFrOrder.length === 0 && knownAcOrder.length === 0) {
    return [{ kind: 'text', text: scope }]
  }
  const out: AffectedScopeSegment[] = []
  let lastIndex = 0
  FR_OR_AC_TOKEN_RE.lastIndex = 0
  for (const match of scope.matchAll(FR_OR_AC_TOKEN_RE)) {
    const idx = match.index ?? 0
    const raw = match[1]!
    const ids = expandSingleRangeForChip(raw, knownFrOrder, knownAcOrder)
    if (ids.length === 0) continue
    if (idx > lastIndex) {
      out.push({ kind: 'text', text: scope.slice(lastIndex, idx) })
    }
    out.push({ kind: 'clause', text: raw, clauseIds: ids })
    lastIndex = idx + raw.length
  }
  if (lastIndex < scope.length) {
    out.push({ kind: 'text', text: scope.slice(lastIndex) })
  }
  return out.length > 0 ? out : [{ kind: 'text', text: scope }]
}
