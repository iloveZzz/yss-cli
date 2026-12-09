import { z } from 'zod'
import { identifier, WorkbenchError } from '../../../protocol.js'
import { wireObject } from '../../../protocol/wire.js'
import type { ModelRow } from '../../../store.js'
import type { TeamDevice, TeamTarget } from '../../../team/device.js'
import {
  AC_STATUS_BUCKETS,
  addBucketCounts,
  emptyBucketCounts,
  mapArchiveItemStateToBucket,
  mapTeamItemStateToBucket,
  projectSpecClauses,
  sumBucketCounts,
  type AcStatusBucket,
  type AuthorityAcRecord,
  type AuthoritySourceKind,
  type BucketCounts,
  type ClauseDriftState,
  type FrSummaryState,
  type OqImpactRef,
  type ProjectedAcClause,
  type ProjectedFrClause,
  type UnmappedQuestionSummary,
} from '../domain/spec-clauses-model.js'
import {
  parseSpecClauses,
  type ParsedSpecClauses,
  type ParseWarning,
} from '../domain/spec-clauses-parser.js'
import { historicalArtifactFile } from '../infrastructure/local-artifacts.js'
import { readLocalArchive } from '../infrastructure/progress-archive.js'
import { resolveGitHistoricalText, type RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { getRoot, type Workbench } from '../infrastructure/workbench.js'
import type { SpecReadModel } from './spec-reads.js'

export interface SpecClausesResponse {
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
  offlineListSummary?: { passed: number, total: number, readAt?: string }
  hasStandardIds: boolean
  hasDrift: boolean
  driftMode: 'none' | 'perClause' | 'wholeSpecConservative'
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

export const globalClausesQuerySchema = wireObject({
  dimension: z.enum(['fr', 'ac']).default('ac'),
  q: z.string().max(1024).default(''),
  projectIds: z.array(identifier).default([]),
  teamProjectIds: z.array(z.string().max(100)).default([]),
  specIds: z.array(identifier).default([]),
  activity: z.enum(['active', 'inactive', 'all']).default('active'),
  includeClosed: z.boolean().default(false),
  contentStatuses: z.array(z.string().max(64)).default([]),
  statusBuckets: z.array(z.enum(AC_STATUS_BUCKETS)).default([]),
  authoritySources: z.array(z.enum(['team', 'teamOfflineUnverified', 'teamCancelled', 'localArchive', 'botLocal', 'none'])).default([]),
  coverage: z.enum(['all', 'covered', 'uncovered']).default('all'),
  hasPendingOq: z.boolean().optional(),
  hasDrift: z.boolean().optional(),
  includePureTeam: z.boolean().default(true),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(200).default(100),
})

export type GlobalClausesQuery = z.infer<typeof globalClausesQuerySchema>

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
  historicalPassedNote?: string
  evidenceSummary?: string
  evidenceCount: number
  decisionSummary?: string
  originRestricted: boolean
  pendingOqs: OqImpactRef[]
  targetLink?: AuthorityAcRecord['targetLink']
}

export interface GlobalClausesResponse {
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

const MAX_PARSE_CACHE = 400
const parseCache = new Map<string, ParsedSpecClauses>()

function parseCached(digest: string, text: string): ParsedSpecClauses {
  const hit = parseCache.get(digest)
  if (hit) return hit
  const parsed = parseSpecClauses(text)
  if (parseCache.size >= MAX_PARSE_CACHE) {
    const oldest = parseCache.keys().next().value
    if (oldest) parseCache.delete(oldest)
  }
  parseCache.set(digest, parsed)
  return parsed
}

function authorityLabelFor(source: AuthoritySourceKind): string {
  switch (source) {
    case 'team': return '团队轮次'
    case 'teamOfflineUnverified': return '团队轮次（离线·状态待核对）'
    case 'teamCancelled': return '团队轮次·已取消'
    case 'localArchive': return '历史归档'
    case 'botLocal': return 'Bot 局部实测（非团队签收）'
    case 'none': return '尚无实测来源'
  }
}

interface TeamListSpecItem {
  id: string
  projectId: string
  projectTitle?: string
  title: string
  source?: { kind?: string, repository?: string, path?: string }
  round?: {
    id: string
    revision: number
    goalVersion: string
    status: string
    acceptance?: { passed: number, total: number }
    blockers?: string[]
  } | null
}

interface TeamContextSnapshot {
  configured: boolean
  freshness?: 'online' | 'cached' | 'offlineUnverified'
  readAt?: string
  allowedProjects: Map<string, { id: string, title: string, repositories: string[], permissions: string[] }>
  knownTeamRepos: Set<string>
  projectsAvailable: boolean
  listItems: TeamListSpecItem[]
  listByRepoPath: Map<string, TeamListSpecItem>
  failedReason: string | null
}

interface RepoIdentity {
  repo: string
  prefix: string
}

export interface BotLocalDeliveryEvidenceInput {
  itemId: string
  frozenId: string
  outcome: 'passed' | 'failed' | 'notRun' | 'unverified'
  method: string
  observation: string
}

export interface BotLocalDeliveryReceiptInput {
  frozenId: string
  items: string[]
  passed: boolean
  operator: string
  reason: string
}

export interface BotLocalDeliveryInput {
  id: string
  status: string
  sourceVersion: string
  scopedItemIds: string[]
  latestFreezeId: string | null
  evidences: BotLocalDeliveryEvidenceInput[]
  receipts: BotLocalDeliveryReceiptInput[]
}

export interface SpecClausesPorts {
  resolveRepoIdentity?: (root: string, signal?: AbortSignal) => Promise<RepoIdentity | null>
  listLocalDeliveriesForSpec?: (specId: string) => BotLocalDeliveryInput[]
}

export class SpecClausesService {
  private readonly repoIdentityCache = new Map<string, { value: RepoIdentity | null, checkedAt: number }>()

  constructor(
    private readonly workbench: Workbench,
    private readonly specReads: SpecReadModel,
    private readonly team?: TeamDevice,
    private readonly ports: SpecClausesPorts = {},
  ) {}

  private async resolveRepoIdentity(root: string, signal?: AbortSignal): Promise<RepoIdentity | null> {
    if (!this.ports.resolveRepoIdentity) return null
    const cached = this.repoIdentityCache.get(root)
    if (cached && performance.now() - cached.checkedAt < 10_000) return cached.value
    try {
      const value = await this.ports.resolveRepoIdentity(root, signal)
      this.repoIdentityCache.set(root, { value, checkedAt: performance.now() })
      return value
    } catch {
      this.repoIdentityCache.set(root, { value: null, checkedAt: performance.now() })
      return null
    }
  }

  private async loadTeamContext(): Promise<TeamContextSnapshot> {
    if (!this.team?.configured()) {
      return {
        configured: false,
        allowedProjects: new Map(),
        knownTeamRepos: new Set(),
        projectsAvailable: false,
        listItems: [],
        listByRepoPath: new Map(),
        failedReason: null,
      }
    }

    const allowedProjects = new Map<string, { id: string, title: string, repositories: string[], permissions: string[] }>()
    const knownTeamRepos = new Set<string>()
    let projectsAvailable = false
    let freshness: 'online' | 'cached' | 'offlineUnverified' | undefined
    let readAt: string | undefined

    try {
      const proj = await this.team.projects()
      projectsAvailable = true
      freshness = proj.freshness
      readAt = proj.readAt
      for (const item of proj.value.items) {
        allowedProjects.set(item.id, item)
        for (const repo of item.repositories) knownTeamRepos.add(repo)
      }
    } catch (error) {
      // Auth revoked or offline without project cache
      const message = error instanceof Error ? error.message : '无法读取团队项目列表。'
      return {
        configured: true,
        freshness: 'offlineUnverified',
        allowedProjects,
        knownTeamRepos,
        projectsAvailable: false,
        listItems: [],
        listByRepoPath: new Map(),
        failedReason: message,
      }
    }

    try {
      const listed = await this.team.list('') as {
        freshness: 'online' | 'cached'
        readAt: string
        value: { items?: TeamListSpecItem[] }
      }
      freshness = listed.freshness
      readAt = listed.readAt
      const listItems: TeamListSpecItem[] = []
      const listByRepoPath = new Map<string, TeamListSpecItem>()
      for (const item of listed.value.items ?? []) {
        if (!allowedProjects.has(item.projectId)) continue
        const proj = allowedProjects.get(item.projectId)
        const enriched: TeamListSpecItem = { ...item, projectTitle: proj?.title }
        listItems.push(enriched)
        if (item.source?.repository) knownTeamRepos.add(item.source.repository)
        if (item.source?.kind === 'file' && item.source.repository && item.source.path) {
          listByRepoPath.set(`${item.source.repository}::${item.source.path}`, enriched)
        }
      }
      return {
        configured: true,
        freshness,
        readAt,
        allowedProjects,
        knownTeamRepos,
        projectsAvailable,
        listItems,
        listByRepoPath,
        failedReason: null,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '团队列表查询失败且无有效缓存。'
      return {
        configured: true,
        freshness: 'offlineUnverified',
        readAt,
        allowedProjects,
        knownTeamRepos,
        projectsAvailable,
        listItems: [],
        listByRepoPath: new Map(),
        failedReason: message,
      }
    }
  }

  private extractTeamAuthorityRecords(
    detail: TeamTarget,
    originRestricted: boolean,
  ): {
    authoritySource: AuthoritySourceKind
    authorityAcs: Map<string, AuthorityAcRecord>
    adoptedSpecDigest: string | null
    roundId: string | null
    roundStatus: string | null
  } {
    const round = detail.round
    if (!round) {
      return {
        authoritySource: 'none',
        authorityAcs: new Map(),
        adoptedSpecDigest: null,
        roundId: null,
        roundStatus: null,
      }
    }
    const roundStatus = String(round.progress?.status ?? (round.active ? 'doing' : 'done'))
    const isCancelled = roundStatus === 'canceled' || roundStatus === 'cancelled' ||
      round.outcomes?.some(o => o.kind === 'cancelled')
    const authoritySource: AuthoritySourceKind = isCancelled ? 'teamCancelled' : 'team'
    const goal = round.goal?.value
    const adoptedSpecDigest = goal?.specDigest ?? null
    const map = new Map<string, AuthorityAcRecord>()

    for (const row of round.progress?.items ?? []) {
      const latestDecision = row.decision
      const decisionSummary = latestDecision
        ? `${latestDecision.input.decision === 'accept' ? '已签收' : '已退回'}（${latestDecision.actor}）${latestDecision.input.reason ? `：${latestDecision.input.reason}` : ''}`
        : undefined
      const evList = row.evidence ?? []
      const lastEv = evList[evList.length - 1]
      const evidenceSummary = originRestricted && evList.length > 0
        ? `已提交 ${evList.length} 条验收记录（凭证原件访问受限）`
        : lastEv
          ? `${lastEv.result === 'pass' ? '通过' : '失败'} · ${lastEv.check}${lastEv.observation ? `：${lastEv.observation.slice(0, 120)}` : ''}`
          : undefined

      map.set(row.id, {
        id: row.id,
        rawState: row.state,
        bucket: mapTeamItemStateToBucket(row.state),
        required: row.required !== false,
        excluded: false,
        ruleText: row.rule,
        evidenceSummary,
        evidenceCount: evList.length,
        decisionSummary,
        originRestricted,
        targetLink: {
          kind: 'team',
          teamSpecId: detail.spec.id,
          roundId: round.id,
          itemId: row.id,
        },
      })
    }

    for (const ex of goal?.exclusions ?? []) {
      if (map.has(ex.id)) continue
      map.set(ex.id, {
        id: ex.id,
        rawState: 'excluded',
        bucket: 'excluded',
        required: false,
        excluded: true,
        exclusionReason: ex.reason,
        exclusionSource: ex.source,
        evidenceCount: 0,
        originRestricted,
        targetLink: {
          kind: 'team',
          teamSpecId: detail.spec.id,
          roundId: round.id,
          itemId: ex.id,
        },
      })
    }

    return {
      authoritySource,
      authorityAcs: map,
      adoptedSpecDigest,
      roundId: round.id,
      roundStatus,
    }
  }

  private async extractArchiveAuthorityRecords(
    specId: string,
    signal: AbortSignal,
  ): Promise<{
    authorityAcs: Map<string, AuthorityAcRecord>
    adoptedSpecDigest: string | null
  } | null> {
    try {
      const archive = await readLocalArchive(this.workbench, specId, signal)
      const progress = archive?.progress
      if (!progress?.goal) return null
      const map = new Map<string, AuthorityAcRecord>()
      const items = (progress.acceptance?.items ?? []) as Array<{
        reference?: string
        id?: string
        state?: string
        status?: string
        evidence?: unknown[]
        decision?: { decision?: string, actor?: string, reason?: string }
      }>
      for (const item of items) {
        const refId = item.reference ?? item.id
        if (!refId) continue
        const rawState = String(item.state ?? item.status ?? 'missing')
        const decisionSummary = item.decision
          ? `${item.decision.decision === 'confirm' ? '已确认' : '已退回'}${item.decision.reason ? `：${item.decision.reason}` : ''}`
          : undefined
        map.set(refId, {
          id: refId,
          rawState,
          bucket: mapArchiveItemStateToBucket(rawState),
          required: true,
          excluded: false,
          evidenceCount: Array.isArray(item.evidence) ? item.evidence.length : 0,
          decisionSummary,
          targetLink: { kind: 'archive', stage: 'verification', itemId: refId },
        })
      }
      for (const ex of progress.goal.acceptanceExclusions ?? []) {
        if (map.has(ex.reference)) continue
        map.set(ex.reference, {
          id: ex.reference,
          rawState: 'excluded',
          bucket: 'excluded',
          required: false,
          excluded: true,
          exclusionReason: ex.reason,
          exclusionSource: ex.source,
          evidenceCount: 0,
          targetLink: { kind: 'archive', stage: 'verification', itemId: ex.reference },
        })
      }
      // Fallback: if goal has acceptanceRefs that weren't materialized in items
      for (const refId of progress.goal.acceptanceRefs ?? []) {
        if (map.has(refId)) continue
        map.set(refId, {
          id: refId,
          rawState: 'missing',
          bucket: 'missingEvidence',
          required: true,
          excluded: false,
          evidenceCount: 0,
          targetLink: { kind: 'archive', stage: 'verification', itemId: refId },
        })
      }
      if (map.size === 0) return null
      return {
        authorityAcs: map,
        adoptedSpecDigest: progress.goal.specDigest ?? null,
      }
    } catch {
      return null
    }
  }

  /**
   * Merge non-cancelled `localOnly` Bot Delivery evidence per FR-02 #2.3:
   * 1. Ignore cancelled/abandoned deliveries;
   * 2. Prefer deliveries matching current spec digest/version;
   * 3. Across sibling multi-repo tasks covering the same AC, apply strictest risk merge:
   *    failedOrReturned > missingEvidence > awaitingOrReview > passed.
   */
  private extractBotLocalAuthorityRecords(
    specId: string,
    currentSpecDigest: string | null,
    currentConfirmedDigest: string | null,
  ): {
    authorityAcs: Map<string, AuthorityAcRecord>
    adoptedSpecDigest: string | null
    specDigestDrifted: boolean
  } | null {
    const localTasks = (this.ports.listLocalDeliveriesForSpec?.(specId) ?? [])
      .filter(task => task.status !== 'canceled' && task.status !== 'cancelled')
    if (localTasks.length === 0) return null

    const matchesCurrent = (task: BotLocalDeliveryInput): boolean => {
      const ver = task.sourceVersion
      if (!ver) return false
      if (currentSpecDigest && (ver === currentSpecDigest || ver.includes(currentSpecDigest))) return true
      if (currentConfirmedDigest && (ver === currentConfirmedDigest || ver.includes(currentConfirmedDigest))) return true
      return false
    }

    const currentTasks = localTasks.filter(matchesCurrent)
    const selectedTasks = currentTasks.length > 0 ? currentTasks : localTasks
    const drifted = currentTasks.length === 0 && Boolean(currentSpecDigest)

    const rankOf = (bucket: AcStatusBucket): number => {
      switch (bucket) {
        case 'failedOrReturned': return 4
        case 'missingEvidence': return 3
        case 'awaitingOrReview': return 2
        case 'passed': return 1
        default: return 0
      }
    }

    const byAc = new Map<string, AuthorityAcRecord>()

    for (const task of selectedTasks) {
      const latestFreezeId = task.latestFreezeId
      const latestReceipt = latestFreezeId
        ? task.receipts.findLast(r => r.frozenId === latestFreezeId)
        : task.receipts[task.receipts.length - 1]

      for (const itemId of task.scopedItemIds) {
        const relevantEvs = task.evidences.filter(ev =>
          ev.itemId === itemId && (!latestFreezeId || ev.frozenId === latestFreezeId))
        const lastEv = relevantEvs[relevantEvs.length - 1]
        const receiptCovers = Boolean(latestReceipt && (!latestReceipt.items.length || latestReceipt.items.includes(itemId)))

        let bucket: AcStatusBucket
        let rawState: string
        if (lastEv?.outcome === 'failed' || (receiptCovers && latestReceipt?.passed === false)) {
          bucket = 'failedOrReturned'
          rawState = latestReceipt?.passed === false ? 'returned' : 'failed'
        } else if (!lastEv || lastEv.outcome === 'notRun') {
          bucket = 'missingEvidence'
          rawState = lastEv?.outcome ?? 'notRun'
        } else if (lastEv.outcome === 'unverified') {
          bucket = 'awaitingOrReview'
          rawState = 'unverified'
        } else if (lastEv.outcome === 'passed') {
          if (receiptCovers && latestReceipt?.passed === true && !drifted) {
            bucket = 'passed'
            rawState = 'passed'
          } else {
            bucket = 'awaitingOrReview'
            rawState = drifted ? 'passedOldVersion' : 'passedPendingReceipt'
          }
        } else {
          bucket = 'missingEvidence'
          rawState = 'notRun'
        }

        const candidate: AuthorityAcRecord = {
          id: itemId,
          rawState,
          bucket,
          required: true,
          excluded: false,
          evidenceCount: relevantEvs.length,
          evidenceSummary: lastEv
            ? `${lastEv.outcome} · ${lastEv.method}${lastEv.observation ? `：${lastEv.observation.slice(0, 120)}` : ''}`
            : '已纳入 Bot 交付任务范围，尚未记录实测证据',
          decisionSummary: receiptCovers && latestReceipt
            ? `${latestReceipt.passed ? '已人工确认通过' : '已人工退回'}（${latestReceipt.operator}）${latestReceipt.reason ? `：${latestReceipt.reason}` : ''}`
            : undefined,
          targetLink: {
            kind: 'bot',
            deliveryId: task.id,
            frozenId: latestFreezeId ?? undefined,
            itemId,
          },
        }

        const prev = byAc.get(itemId)
        if (!prev || rankOf(candidate.bucket) > rankOf(prev.bucket)) {
          byAc.set(itemId, candidate)
        } else if (prev && candidate.evidenceCount > 0) {
          prev.evidenceCount += candidate.evidenceCount
        }
      }
    }

    if (byAc.size === 0) return null
    const adoptedSpecDigest = selectedTasks[0]?.sourceVersion || null
    return {
      authorityAcs: byAc,
      adoptedSpecDigest,
      specDigestDrifted: drifted,
    }
  }

  /**
   * Attempt to restore historical Spec Markdown text matching `adoptedSpecDigest`
   * (first via local confirmation snapshots, then via Git object history) for exact per-clause fingerprint comparison.
   */
  private restoreAdoptedFingerprints(
    specRow: ModelRow,
    rootPath: string,
    adoptedSpecDigest: string | null,
    confirmations: ModelRow[],
  ): Map<string, string> | null {
    if (!adoptedSpecDigest) return null
    const specId = String(specRow.id)
    const sourcePath = String(specRow.sourcePath)
    const matching = confirmations.find(c =>
      String(c.artifactDigest) === adoptedSpecDigest || String(c.normalizedDigest ?? '') === adoptedSpecDigest)
    if (matching) {
      try {
        const file = historicalArtifactFile(this.workbench.store, specId, {
          confirmationId: String(matching.id),
          path: sourcePath,
        })
        const text = Buffer.from(file.bytes).toString('utf8')
        const parsed = parseCached(`adopted:${adoptedSpecDigest}`, text)
        if (parsed.acs.length > 0) {
          return new Map(parsed.acs.map(ac => [ac.id, ac.normalizedFingerprint]))
        }
      } catch {
        // Fallback to git object lookup below
      }
    }

    // Try Git historical text if adoptedSpecDigest matches a blob or commit file SHA-256
    try {
      const gitText = resolveGitHistoricalText(rootPath, sourcePath, adoptedSpecDigest)
      if (gitText) {
        const parsed = parseCached(`adopted-git:${adoptedSpecDigest}`, gitText.toString('utf8'))
        if (parsed.acs.length > 0) {
          return new Map(parsed.acs.map(ac => [ac.id, ac.normalizedFingerprint]))
        }
      }
    } catch {
      // Unable to restore historical text -> triggers conservative whole-spec drift degradation
    }

    return null
  }

  async readSpecClauses(
    specId: string,
    options: {
      scope?: 'disk' | 'adopted'
      includeInactive?: boolean
      signal?: AbortSignal
      teamContext?: TeamContextSnapshot
      confirmations?: ModelRow[]
      ledgerCache?: Map<string, RepoLedgerSnapshot>
    } = {},
  ): Promise<SpecClausesResponse> {
    const signal = options.signal ?? new AbortController().signal
    const specRow = this.workbench.spec(specId)
    const project = this.workbench.project(String(specRow.projectId))
    const active = project.active === true && specRow.active === true
    if (!active && !options.includeInactive) {
      throw new WorkbenchError('CONFLICT', '该规格或所属工程已停用，如需查阅请显式指定包含停用记录。', 409)
    }

    const rootPath = getRoot(project)
    const sourcePath = String(specRow.sourcePath)
    const allConfirmations = options.confirmations ?? this.workbench.store.rows('confirmations')
    const prior = allConfirmations.filter(row => String(row.specId) === specId)
    const view = this.workbench.specView(specRow, prior, options.ledgerCache)
    const teamCtx = options.teamContext ?? await this.loadTeamContext()
    const readAt = new Date().toISOString()

    // Read current disk markdown safely
    let diskText: string | null = null
    let diskDigest: string | null = null
    let sourceHealth: SpecClausesResponse['sourceHealth'] = 'available'
    let sourceMessage: string | undefined

    if (view.sourceHealth !== 'available') {
      sourceHealth = view.sourceHealth === 'missing' ? 'missing' : 'unreadable'
      sourceMessage = view.sourceProblem?.message ?? '规格来源不可读。'
    } else {
      try {
        const src = this.workbench.source(specId)
        diskText = src.text
        diskDigest = src.digest
      } catch (error) {
        sourceHealth = 'unreadable'
        sourceMessage = error instanceof Error ? error.message : '读取规格正文失败。'
      }
    }

    const parsed: ParsedSpecClauses = diskText !== null && diskDigest !== null
      ? parseCached(diskDigest, diskText)
      : { frs: [], acs: [], warnings: [], hasStandardIds: false }

    // Resolve single authoritative status source (strict precedence + offline anti-downgrade)
    let authoritySource: AuthoritySourceKind = 'none'
    let authorityAcs = new Map<string, AuthorityAcRecord>()
    let adoptedSpecDigest: string | null = null
    let specDigestDrifted = false
    let teamSpecId: string | null = null
    let teamFreshness: SpecClausesResponse['teamFreshness']
    let teamReadAt: string | undefined
    let teamRoundId: string | null = null
    let teamRoundStatus: string | null = null
    let offlineListSummary: SpecClausesResponse['offlineListSummary']
    let originRestricted = false

    const repoIdentity = teamCtx.configured ? await this.resolveRepoIdentity(rootPath, signal) : null
    const fullRepoPath = repoIdentity
      ? `${repoIdentity.repo}::${repoIdentity.prefix ? `${repoIdentity.prefix}/${sourcePath}` : sourcePath}`
      : null
    const teamListMatch = fullRepoPath ? teamCtx.listByRepoPath.get(fullRepoPath) : undefined
    const repoBelongsToTeam = Boolean(repoIdentity && teamCtx.knownTeamRepos.has(repoIdentity.repo))

    if (teamCtx.configured && (teamListMatch || (teamCtx.failedReason && (repoBelongsToTeam || !teamCtx.projectsAvailable)))) {
      teamFreshness = teamCtx.freshness
      teamReadAt = teamCtx.readAt
      if (teamListMatch) {
        teamSpecId = teamListMatch.id
        const projPerm = teamCtx.allowedProjects.get(teamListMatch.projectId)?.permissions ?? []
        originRestricted = !projPerm.includes('origin')

        if (!teamListMatch.round) {
          // Confirmed online that team round is not opened -> fall through to archive/bot below
          if (teamCtx.freshness === 'cached') {
            // Cached list might be stale, keep none unless archive exists
          }
        } else {
          // Fetch full per-AC detail (online or cached)
          try {
            const detailRes = await this.team!.detail(teamListMatch.id)
            teamFreshness = detailRes.freshness
            teamReadAt = detailRes.readAt
            originRestricted = !detailRes.value.permissions.includes('origin')
            const extracted = this.extractTeamAuthorityRecords(detailRes.value, originRestricted)
            authoritySource = extracted.authoritySource
            authorityAcs = extracted.authorityAcs
            adoptedSpecDigest = extracted.adoptedSpecDigest
            teamRoundId = extracted.roundId
            teamRoundStatus = extracted.roundStatus
            const currentCapturedDigest = view.content.artifactDigest ?? diskDigest
            specDigestDrifted = Boolean(
              adoptedSpecDigest && currentCapturedDigest && adoptedSpecDigest !== currentCapturedDigest &&
              (!diskDigest || adoptedSpecDigest !== diskDigest),
            )
          } catch {
            // Offline without per-AC detail cache -> LOCK to teamOfflineUnverified, NEVER downgrade!
            authoritySource = 'teamOfflineUnverified'
            teamFreshness = 'offlineUnverified'
            teamRoundId = teamListMatch.round.id
            teamRoundStatus = teamListMatch.round.status
            if (teamListMatch.round.acceptance) {
              offlineListSummary = {
                passed: teamListMatch.round.acceptance.passed,
                total: teamListMatch.round.acceptance.total,
                readAt: teamCtx.readAt,
              }
            }
          }
        }
      } else if (teamCtx.failedReason && repoBelongsToTeam) {
        // Known team repo but team server unreachable -> lock to teamOfflineUnverified
        authoritySource = 'teamOfflineUnverified'
        teamFreshness = 'offlineUnverified'
      }
    }

    // Only fall back to Local Archive -> Bot Local when NOT locked by team round or offline team unverified
    if (authoritySource === 'none') {
      const archive = await this.extractArchiveAuthorityRecords(specId, signal)
      if (archive) {
        authoritySource = 'localArchive'
        authorityAcs = archive.authorityAcs
        adoptedSpecDigest = archive.adoptedSpecDigest
        const currentCapturedDigest = view.content.artifactDigest ?? diskDigest
        specDigestDrifted = Boolean(
          adoptedSpecDigest && currentCapturedDigest && adoptedSpecDigest !== currentCapturedDigest &&
          (!diskDigest || adoptedSpecDigest !== diskDigest),
        )
      } else {
        const bot = this.extractBotLocalAuthorityRecords(
          specId,
          diskDigest,
          view.content.artifactDigest ?? null,
        )
        if (bot) {
          authoritySource = 'botLocal'
          authorityAcs = bot.authorityAcs
          adoptedSpecDigest = bot.adoptedSpecDigest
          specDigestDrifted = bot.specDigestDrifted
        }
      }
    }

    // Attempt historical adopted text restoration for exact per-clause fingerprint comparison
    const adoptedFingerprints = specDigestDrifted
      ? this.restoreAdoptedFingerprints(specRow, rootPath, adoptedSpecDigest, prior)
      : null

    const questions = view.content.questions.map(q => ({
      id: q.question.id,
      title: q.question.title,
      state: q.state,
      blocking: q.question.blocking,
      affectedScope: q.question.affectedScope,
    }))

    // When disk source is unreadable/missing but cached adopted authority records exist, render read-only adopted degradation (FR-04 #4 / AC-14)
    const diskUnavailableWithAdopted = sourceHealth !== 'available' && authorityAcs.size > 0
    const projected = projectSpecClauses({
      parsedFrs: parsed.frs,
      parsedAcs: parsed.acs,
      authoritySource,
      authorityAcs,
      specDigestDrifted,
      adoptedFingerprints,
      questions,
    })

    const effectiveScope: 'disk' | 'adopted' = diskUnavailableWithAdopted
      ? 'adopted'
      : (options.scope ?? 'disk')
    const activeAcs = effectiveScope === 'adopted' && projected.adoptedScopeAcs.length > 0
      ? projected.adoptedScopeAcs
      : projected.acs
    const activeBucketCounts = effectiveScope === 'adopted' && projected.adoptedScopeAcs.length > 0
      ? projected.adoptedBucketCounts
      : projected.bucketCounts

    return {
      specId,
      teamSpecId,
      projectId: String(project.id),
      projectName: String(project.name),
      title: String(specRow.title),
      sourcePath,
      sourceHealth,
      ...(sourceMessage ? { sourceMessage } : {}),
      pureTeamNoDisk: false,
      active,
      scopeMode: effectiveScope,
      authoritySource,
      authorityLabel: authorityLabelFor(authoritySource),
      ...(teamFreshness ? { teamFreshness } : {}),
      ...(teamReadAt ? { teamReadAt } : {}),
      ...(teamRoundId ? { teamRoundId } : {}),
      ...(teamRoundStatus ? { teamRoundStatus } : {}),
      ...(adoptedSpecDigest ? { adoptedSpecDigest } : {}),
      ...(diskDigest ? { currentSpecDigest: view.content.artifactDigest ?? diskDigest } : {}),
      ...(offlineListSummary ? { offlineListSummary } : {}),
      hasStandardIds: parsed.hasStandardIds,
      hasDrift: projected.hasDrift,
      driftMode: projected.driftMode,
      originRestricted,
      summary: {
        frTotal: projected.frs.length,
        uncoveredFrCount: projected.frs.filter(f => !f.covered).length,
        pendingOqFrCount: projected.frs.filter(f => f.pendingOqs.length > 0).length,
        acTotal: activeAcs.length,
        bucketCounts: activeBucketCounts,
        adoptedOnlyRemovedCount: projected.adoptedOnlyRemovedAcs.length,
        adoptedScopeAcTotal: projected.adoptedScopeAcs.length,
        adoptedBucketCounts: projected.adoptedBucketCounts,
        warningCount: parsed.warnings.length,
        unmappedPendingOqCount: projected.unmappedPendingQuestions.length,
      },
      frs: projected.frs,
      acs: projected.acs,
      adoptedOnlyRemovedAcs: projected.adoptedOnlyRemovedAcs,
      adoptedScopeAcs: projected.adoptedScopeAcs,
      warnings: parsed.warnings,
      unmappedPendingQuestions: projected.unmappedPendingQuestions,
      readAt,
    }
  }

  /**
   * Read pure team spec (no local checkout on disk) strictly honoring project authorization (FR-05 #4 / AC-14).
   * Never fabricates FR clauses or uncovered-FR warnings.
   */
  async readTeamSpecClauses(teamSpecId: string): Promise<SpecClausesResponse> {
    if (!this.team?.configured()) {
      throw new WorkbenchError('NOT_READY', '此设备尚未配置团队服务。', 501)
    }
    const detailRes = await this.team.detail(teamSpecId)
    const detail = detailRes.value
    const originRestricted = !detail.permissions.includes('origin')
    const extracted = this.extractTeamAuthorityRecords(detail, originRestricted)
    const bucketCounts = emptyBucketCounts()
    const acs: ProjectedAcClause[] = []

    for (const auth of extracted.authorityAcs.values()) {
      const bucket = auth.excluded ? 'excluded' : auth.bucket
      bucketCounts[bucket]++
      acs.push({
        id: auth.id,
        title: auth.ruleText?.slice(0, 120) || auth.id,
        summary: auth.ruleText || auth.id,
        sourceKind: 'adoptedOnly',
        line: null,
        sectionHeading: '',
        frRefs: [],
        rawFrRefText: '',
        undefinedFrRefs: [],
        unlinkedToFr: true,
        authoritySource: extracted.authoritySource,
        bucket,
        rawState: auth.rawState,
        required: auth.required,
        excluded: auth.excluded,
        exclusionReason: auth.exclusionReason,
        exclusionSource: auth.exclusionSource,
        driftState: 'none',
        evidenceSummary: auth.evidenceSummary,
        evidenceCount: auth.evidenceCount,
        decisionSummary: auth.decisionSummary,
        originRestricted,
        pendingOqs: [],
        targetLink: auth.targetLink,
      })
    }

    const projectsRes = await this.team.projects().catch(() => null)
    const projTitle = projectsRes?.value.items.find(p => p.id === detail.spec.projectId)?.title ?? detail.spec.projectId

    return {
      specId: null,
      teamSpecId: detail.spec.id,
      projectId: detail.spec.projectId,
      projectName: projTitle,
      title: detail.spec.title,
      sourcePath: detail.spec.source.kind === 'file' ? detail.spec.source.path : null,
      sourceHealth: 'pureTeamNoDisk',
      sourceMessage: '当前无本地磁盘正文，仅展示本轮团队纳入的 AC 列表（未解析 FR）。',
      pureTeamNoDisk: true,
      active: true,
      scopeMode: 'adopted',
      authoritySource: extracted.authoritySource,
      authorityLabel: authorityLabelFor(extracted.authoritySource),
      teamFreshness: detailRes.freshness,
      teamReadAt: detailRes.readAt,
      teamRoundId: extracted.roundId,
      teamRoundStatus: extracted.roundStatus,
      adoptedSpecDigest: extracted.adoptedSpecDigest,
      hasStandardIds: acs.length > 0,
      hasDrift: false,
      driftMode: 'none',
      originRestricted,
      summary: {
        frTotal: 0,
        uncoveredFrCount: 0,
        pendingOqFrCount: 0,
        acTotal: acs.length,
        bucketCounts,
        adoptedOnlyRemovedCount: 0,
        adoptedScopeAcTotal: acs.length,
        adoptedBucketCounts: bucketCounts,
        warningCount: 0,
        unmappedPendingOqCount: 0,
      },
      frs: [],
      acs,
      adoptedOnlyRemovedAcs: [],
      adoptedScopeAcs: acs,
      warnings: [],
      unmappedPendingQuestions: [],
      readAt: new Date().toISOString(),
    }
  }

  /**
   * Cross-Spec global FR/AC index & statistics (FR-06).
   * Strictly enforces:
   * - Scope & filter coupling (default active & non-closed);
   * - Repo+path deduplication between local registered specs and team specs;
   * - Pure team specs count AC only (never inflate FR/no-standard-ID/uncovered-FR);
   * - Team project permission isolation (zero leakage);
   * - Closed 9-bucket invariant: sum(bucketCounts) === acTotal.
   */
  async queryGlobalClauses(rawQuery: unknown, signal?: AbortSignal): Promise<GlobalClausesResponse> {
    const query = globalClausesQuerySchema.parse(rawQuery ?? {})
    const activeSignal = signal ?? new AbortController().signal
    await this.specReads.syncTeam(false, activeSignal)

    const teamCtx = await this.loadTeamContext()
    const catalog = this.workbench.catalog()
    const projectsById = new Map(catalog.projects.map(p => [String(p.id), p]))
    const allConfirmations = this.workbench.store.rows('confirmations')
    const ledgerCache = new Map<string, RepoLedgerSnapshot>()
    const readAt = new Date().toISOString()

    // Determine matching local registered specs
    const selectedProjectIds = new Set(query.projectIds)
    const selectedTeamProjectIds = new Set(query.teamProjectIds)
    const selectedSpecIds = new Set(query.specIds)
    const selectedContentStatuses = new Set(query.contentStatuses)

    // Pre-resolve repo identities of selected local projects to filter pure team specs when scoped
    const scopedLocalRepos = new Set<string>()
    if (selectedProjectIds.size > 0 && teamCtx.configured) {
      for (const pid of selectedProjectIds) {
        const proj = projectsById.get(pid)
        if (!proj) continue
        const ident = await this.resolveRepoIdentity(getRoot(proj), activeSignal)
        if (ident) scopedLocalRepos.add(ident.repo)
      }
    }

    const dedupTeamSpecIds = new Set<string>()
    const summaryBucketCounts = emptyBucketCounts()
    let visibleSpecCount = 0
    let localSpecCount = 0
    let pureTeamSpecCount = 0
    let offlinePureTeamSpecCount = 0
    let noStandardIdSpecCount = 0
    let unreadableSpecCount = 0
    let frTotal = 0
    let uncoveredFrCount = 0
    let pendingOqFrCount = 0
    let adoptedOnlyRemovedCount = 0
    let driftSpecCount = 0

    const availableSpecs: GlobalClausesResponse['availableSpecs'] = []
    const allFrRows: GlobalFrRow[] = []
    const allAcRows: GlobalAcRow[] = []

    const isClosedStatus = (status: string) => status === 'done' || status === 'canceled' || status === 'cancelled'

    // 1. Iterate local registered specs
    for (const specRow of catalog.specs) {
      const specId = String(specRow.id)
      const projectId = String(specRow.projectId)
      const project = projectsById.get(projectId)
      if (!project) continue

      const isActive = project.active === true && specRow.active === true
      if (query.activity === 'active' && !isActive) continue
      if (query.activity === 'inactive' && isActive) continue
      if (selectedProjectIds.size > 0 && !selectedProjectIds.has(projectId)) continue
      if (selectedSpecIds.size > 0 && !selectedSpecIds.has(specId)) continue

      const rowMeta = this.specReads.specRow(specId)
      const effectiveStatus = rowMeta?.progress
        ? rowMeta.progress.status
        : String(specRow.status ?? 'unmarked')
      if (!query.includeClosed && isClosedStatus(effectiveStatus)) continue

      if (selectedContentStatuses.size > 0) {
        const contentStatus = rowMeta?.item.contentStatus ?? 'draft'
        if (!selectedContentStatuses.has(contentStatus)) continue
      }

      let clauses: SpecClausesResponse
      try {
        clauses = await this.readSpecClauses(specId, {
          scope: 'disk',
          includeInactive: true,
          signal: activeSignal,
          teamContext: teamCtx,
          confirmations: allConfirmations,
          ledgerCache,
        })
      } catch {
        unreadableSpecCount++
        continue
      }

      if (clauses.teamSpecId) dedupTeamSpecIds.add(clauses.teamSpecId)

      // Skip cancelled or closed team round when closed specs are excluded
      if (!query.includeClosed && (
        clauses.authoritySource === 'teamCancelled' ||
        isClosedStatus(String(clauses.teamRoundStatus ?? ''))
      )) continue

      visibleSpecCount++
      localSpecCount++
      availableSpecs.push({
        specId,
        teamSpecId: clauses.teamSpecId,
        title: clauses.title,
        projectId,
        projectName: clauses.projectName,
        pureTeamNoDisk: false,
      })

      if (clauses.sourceHealth !== 'available') {
        unreadableSpecCount++
        continue
      }

      if (!clauses.hasStandardIds) {
        noStandardIdSpecCount++
        continue
      }

      frTotal += clauses.summary.frTotal
      uncoveredFrCount += clauses.summary.uncoveredFrCount
      pendingOqFrCount += clauses.summary.pendingOqFrCount
      addBucketCounts(summaryBucketCounts, clauses.summary.bucketCounts)
      adoptedOnlyRemovedCount += clauses.summary.adoptedOnlyRemovedCount
      if (clauses.hasDrift) driftSpecCount++

      for (const fr of clauses.frs) {
        allFrRows.push({
          kind: 'fr',
          key: `local:${specId}:fr:${fr.id}`,
          specId,
          projectId,
          projectName: clauses.projectName,
          specTitle: clauses.title,
          sourcePath: clauses.sourcePath ?? '',
          active: isActive,
          specStatus: effectiveStatus,
          authoritySource: clauses.authoritySource,
          hasDrift: clauses.hasDrift,
          id: fr.id,
          title: fr.title,
          summary: fr.summary,
          line: fr.line,
          sectionHeading: fr.sectionHeading,
          acRefs: fr.acRefs,
          covered: fr.covered,
          pendingOqs: fr.pendingOqs,
          summaryState: fr.summaryState,
          passedCount: fr.passedCount,
          applicableCount: fr.applicableCount,
          excludedCount: fr.excludedCount,
          optionalCount: fr.optionalCount,
          unadoptedAddedCount: fr.unadoptedAddedCount,
        })
      }

      for (const ac of clauses.acs) {
        allAcRows.push({
          kind: 'ac',
          key: `local:${specId}:ac:${ac.id}`,
          specId,
          teamSpecId: clauses.teamSpecId,
          projectId,
          projectName: clauses.projectName,
          specTitle: clauses.title,
          sourcePath: clauses.sourcePath,
          pureTeamNoDisk: false,
          active: isActive,
          specStatus: effectiveStatus,
          authoritySource: clauses.authoritySource,
          hasDrift: clauses.hasDrift,
          id: ac.id,
          title: ac.title,
          summary: ac.summary,
          line: ac.line,
          sectionHeading: ac.sectionHeading,
          frRefs: ac.frRefs,
          undefinedFrRefs: ac.undefinedFrRefs,
          unlinkedToFr: ac.unlinkedToFr,
          bucket: ac.bucket,
          rawState: ac.rawState,
          required: ac.required,
          excluded: ac.excluded,
          driftState: ac.driftState,
          historicalPassedNote: ac.historicalPassedNote,
          evidenceSummary: ac.evidenceSummary,
          evidenceCount: ac.evidenceCount,
          decisionSummary: ac.decisionSummary,
          originRestricted: ac.originRestricted,
          pendingOqs: ac.pendingOqs,
          targetLink: ac.targetLink,
        })
      }
    }

    // 2. Include authorized pure-team specs not checked out locally (FR-06 #2)
    const shouldConsiderPureTeam =
      query.includePureTeam &&
      teamCtx.configured &&
      query.activity !== 'inactive' &&
      selectedSpecIds.size === 0 &&
      selectedContentStatuses.size === 0

    if (shouldConsiderPureTeam) {
      for (const item of teamCtx.listItems) {
        if (dedupTeamSpecIds.has(item.id)) continue
        if (!teamCtx.allowedProjects.has(item.projectId)) continue
        if (selectedTeamProjectIds.size > 0 && !selectedTeamProjectIds.has(item.projectId)) continue
        // If user scoped to specific local projects, only include pure team specs whose repo matches
        if (selectedProjectIds.size > 0) {
          const itemRepo = item.source?.repository
          if (!itemRepo || !scopedLocalRepos.has(itemRepo)) continue
        }
        if (!item.round) continue
        const roundStatus = String(item.round.status ?? 'doing')
        if (!query.includeClosed && isClosedStatus(roundStatus)) continue

        try {
          const teamClauses = await this.readTeamSpecClauses(item.id)
          if (!query.includeClosed && teamClauses.authoritySource === 'teamCancelled') continue
          visibleSpecCount++
          pureTeamSpecCount++
          addBucketCounts(summaryBucketCounts, teamClauses.summary.bucketCounts)
          availableSpecs.push({
            specId: null,
            teamSpecId: item.id,
            title: teamClauses.title,
            projectId: teamClauses.projectId,
            projectName: teamClauses.projectName,
            pureTeamNoDisk: true,
          })
          for (const ac of teamClauses.acs) {
            allAcRows.push({
              kind: 'ac',
              key: `team:${item.id}:ac:${ac.id}`,
              specId: null,
              teamSpecId: item.id,
              projectId: teamClauses.projectId,
              projectName: teamClauses.projectName,
              specTitle: teamClauses.title,
              sourcePath: teamClauses.sourcePath,
              pureTeamNoDisk: true,
              active: true,
              specStatus: roundStatus,
              authoritySource: teamClauses.authoritySource,
              hasDrift: false,
              id: ac.id,
              title: ac.title,
              summary: ac.summary,
              line: null,
              sectionHeading: '',
              frRefs: [],
              undefinedFrRefs: [],
              unlinkedToFr: true,
              bucket: ac.bucket,
              rawState: ac.rawState,
              required: ac.required,
              excluded: ac.excluded,
              driftState: 'none',
              evidenceSummary: ac.evidenceSummary,
              evidenceCount: ac.evidenceCount,
              decisionSummary: ac.decisionSummary,
              originRestricted: ac.originRestricted,
              pendingOqs: [],
              targetLink: ac.targetLink,
            })
          }
        } catch {
          // Offline without per-AC detail cache for pure team spec: never fabricate AC rows
          visibleSpecCount++
          pureTeamSpecCount++
          offlinePureTeamSpecCount++
        }
      }
    }

    // 3. Apply clause-level filters (keyword, bucket, authoritySource, coverage, OQ, drift)
    const keyword = query.q.trim().toLowerCase()
    const bucketFilter = new Set(query.statusBuckets)
    const sourceFilter = new Set(query.authoritySources)

    let filtered: Array<GlobalFrRow | GlobalAcRow>
    if (query.dimension === 'fr') {
      filtered = allFrRows.filter(row => {
        if (sourceFilter.size > 0 && !sourceFilter.has(row.authoritySource)) return false
        if (query.coverage === 'covered' && !row.covered) return false
        if (query.coverage === 'uncovered' && row.covered) return false
        if (query.hasPendingOq === true && row.pendingOqs.length === 0) return false
        if (query.hasPendingOq === false && row.pendingOqs.length > 0) return false
        if (query.hasDrift === true && !row.hasDrift) return false
        if (query.hasDrift === false && row.hasDrift) return false
        if (keyword) {
          const hay = `${row.id} ${row.title} ${row.summary} ${row.specTitle} ${row.projectName} ${row.acRefs.join(' ')}`.toLowerCase()
          if (!hay.includes(keyword)) return false
        }
        return true
      })
    } else {
      filtered = allAcRows.filter(row => {
        if (bucketFilter.size > 0 && !bucketFilter.has(row.bucket)) return false
        if (sourceFilter.size > 0 && !sourceFilter.has(row.authoritySource)) return false
        if (query.hasPendingOq === true && row.pendingOqs.length === 0) return false
        if (query.hasPendingOq === false && row.pendingOqs.length > 0) return false
        if (query.hasDrift === true && row.driftState === 'none') return false
        if (query.hasDrift === false && row.driftState !== 'none') return false
        if (keyword) {
          const hay = `${row.id} ${row.title} ${row.summary} ${row.specTitle} ${row.projectName} ${row.frRefs.join(' ')}`.toLowerCase()
          if (!hay.includes(keyword)) return false
        }
        return true
      })
    }

    const acTotal = sumBucketCounts(summaryBucketCounts)
    const page = filtered.slice(query.offset, query.offset + query.limit)

    return {
      dimension: query.dimension,
      summary: {
        visibleSpecCount,
        localSpecCount,
        pureTeamSpecCount,
        offlinePureTeamSpecCount,
        noStandardIdSpecCount,
        unreadableSpecCount,
        includesClosed: query.includeClosed,
        activity: query.activity,
        frTotal,
        uncoveredFrCount,
        pendingOqFrCount,
        acTotal,
        bucketCounts: summaryBucketCounts,
        adoptedOnlyRemovedCount,
        driftSpecCount,
      },
      ...(teamCtx.freshness ? { teamFreshness: teamCtx.freshness } : {}),
      ...(teamCtx.readAt ? { teamReadAt: teamCtx.readAt } : {}),
      availableSpecs,
      total: filtered.length,
      offset: query.offset,
      limit: query.limit,
      hasMore: query.offset + page.length < filtered.length,
      items: page,
      readAt,
    }
  }
}
