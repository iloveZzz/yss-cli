import { z } from 'zod'
import { identifier, lifecycleStages, sha256, WorkbenchError, workStatuses } from '../../../protocol.js'
import { menuBarOverviewResponse, menuBarScope, type MenuBarScope } from '../../../protocol/menu-bar.js'
import { wireObject } from '../../../protocol/wire.js'
import { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { ModelRow } from '../../../store.js'
import {
  projectLocalArchiveSummary,
  type ProjectedProgressSummary,
} from '../infrastructure/archive-progress-projection.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import type { Workbench } from '../infrastructure/workbench.js'

export { lifecycleStages, menuBarOverviewResponse, menuBarScope, workStatuses, type MenuBarScope }
export type { ProjectedProgressSummary }
type Bucket = { count: number, specId?: string }

export type TeamProgressResolution =
  | { kind: 'none' }
  | { kind: 'unavailable', reason: string, unconfirmedMembership?: boolean }
  | { kind: 'projected', progress: ProjectedProgressSummary }

export interface TeamProgressResolver {
  refresh(fresh?: boolean, signal?: AbortSignal): Promise<boolean | void>
  canDecide?(projectRoot: string): boolean
  resolve(projectRoot: string, sourcePath: string): TeamProgressResolution
}

const closed = (status: string) => status === 'done' || status === 'canceled'
const reminderKinds = ['decision', 'signoff', 'research', 'overdue', 'writeback', 'ready'] as const
type ReminderKind = typeof reminderKinds[number]
type ReminderQuestion = { id: string, title: string, blocking: boolean }
const previewLimit = 20
const filter = wireObject({
  entity: z.literal('spec'), progressBasis: z.enum(['effective', 'personal']).optional(), q: z.string().max(1024),
  projectIds: z.array(identifier), specIds: z.array(identifier),
  stages: z.array(z.enum(['unmarked', ...lifecycleStages])), statuses: z.array(z.enum(workStatuses)),
  activity: z.enum(['active', 'inactive', 'all']), includeClosed: z.boolean(), sourceProblemsOnly: z.boolean(),
  contentStatuses: z.array(z.string()).default([]), reminderKinds: z.array(z.string()).default([]),
  needsReconfirmation: z.boolean().default(false), attention: z.array(z.string()).default([]),
  sort: z.enum(['updatedDesc', 'titleAsc']),
})
const pageRequest = wireObject({
  query: filter, compact: z.literal(true).optional(), offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(200).default(100), expectedProjectionVersion: z.string().optional(),
  expectedQueryVersion: z.string().optional(),
})
const view = menuBarOverviewResponse

function indexed(records: ModelRow[]) {
  const groups = new Map<unknown, ModelRow[]>()
  for (const record of records) {
    const group = groups.get(record.specId)
    if (group) group.push(record)
    else groups.set(record.specId, [record])
  }
  return groups
}

function stagesInSpec(records: ModelRow[], status: string) {
  if (records.some(r => r.progress === 'blocked')) return 'blocked'
  if (records.some(r => r.progress === 'doing' && ['implementation','verification','delivery'].includes(String(r.stage)))) return 'doing'
  return status !== 'unmarked' || records.length ? 'todo' : 'unmarked'
}

function specRows(
  workbench: Workbench,
  teamResolver?: TeamProgressResolver,
) {
  const catalog = workbench.catalog()
  const projects = new Map(catalog.projects.map(project => [project.id, project]))
  const stages = indexed(workbench.store.rows('stage_records'))
  const confirmations = indexed(workbench.store.rows('confirmations'))
  const ledgerCache = new Map<string, RepoLedgerSnapshot>()

  return catalog.specs.flatMap(spec => {
    const project = projects.get(spec.projectId)
    if (!project) return []
    const prior = confirmations.get(spec.id) ?? []
    const { content, sourceHealth, sourceProblem } = workbench.specView(spec, prior, ledgerCache)
    const specId = String(spec.id)
    const projectRoot = String(project.rootPath)
    const sourcePath = String(spec.sourcePath)
    const manualStatus = z.enum(workStatuses).parse(spec.status)
    const manualStage = z.enum(['unmarked', ...lifecycleStages]).parse(spec.stage)
    const active = !!(project.active && spec.active)

    // FR-03 three-tier priority projection: Team Round > Local Archive > Missing Goal
    // "待核实" (unverified) only when source unreadable, team unavailable without cache, or archive corrupt.
    let progress: ProjectedProgressSummary | undefined
    let goalState: 'present' | 'missing' | 'unverified' = 'missing'
    let verificationReason: string | undefined

    if (sourceHealth !== 'available') {
      goalState = 'unverified'
      verificationReason = sourceProblem?.message ?? '规格来源不可读，待核实。'
    } else {
      const teamRes = teamResolver?.resolve(projectRoot, sourcePath) ?? { kind: 'none' as const }
      if (teamRes.kind === 'projected') {
        progress = teamRes.progress
        goalState = 'present'
      } else if (teamRes.kind === 'unavailable' && !teamRes.unconfirmedMembership) {
        goalState = 'unverified'
        verificationReason = teamRes.reason
      } else {
        const archiveRes = projectLocalArchiveSummary(workbench.store, specId)
        if (archiveRes.kind === 'projected') {
          progress = archiveRes.progress
          goalState = 'present'
        } else if (archiveRes.kind === 'corrupt') {
          goalState = 'unverified'
          verificationReason = archiveRes.reason
        } else if (teamRes.kind === 'unavailable') {
          goalState = 'unverified'
          verificationReason = teamRes.reason
        } else {
          goalState = 'missing'
        }
      }
    }

    const effectiveStatus = progress?.status ?? (goalState === 'unverified' ? 'unmarked'
      : manualStatus !== 'unmarked' ? manualStatus
      : stagesInSpec(stages.get(spec.id) ?? [], content.status))
    const effectiveStage = progress ? progress.primaryStage : 'unmarked'
    const stagesInProgress = (stages.get(spec.id) ?? []).filter(row => row.progress === 'doing' || row.progress === 'blocked')
    const personalActiveStages = new Set([manualStage, ...stagesInProgress.map(row => String(row.stage))])
    const effectiveActiveStages = progress
      ? new Set<string>([effectiveStage, ...progress.activeStages])
      : new Set<string>()

    const needsReconfirmation = content.needsReconfirmation
    const hasMaterialReview = content.materialChanges.some(change =>
      change.kind === 'dependencyReview' || change.kind === 'historyUnavailable')
    const primaryMaterialChange = needsReconfirmation
      ? (content.materialChanges.find(change =>
          change.kind === 'historyUnavailable' || change.kind === 'dependencyReview') ??
          content.materialChanges[0] ??
          null)
      : null
    const hasLedgerIssue = content.ledger.anomalies.length > 0 ||
      content.ledger.renameAmbiguous ||
      content.ledger.pendingFlushCount > 0 ||
      content.questions.some(q => q.conflict || q.tampered)

    const attentionSet = new Set<string>()
    if (needsReconfirmation || hasMaterialReview || hasLedgerIssue) attentionSet.add('needsReview')
    if (progress) {
      for (const flag of progress.attention) attentionSet.add(flag)
    } else if (goalState === 'unverified') {
      attentionSet.add('unverified')
    }
    const attention = [...attentionSet]

    const reminderCounts: Record<ReminderKind, number> = { decision: 0, signoff: 0, research: 0, overdue: 0, writeback: 0, ready: 0 }
    const reminderQuestions = new Map<ReminderKind, ReminderQuestion[]>()
    for (const record of content.questions) {
      const { state, question } = record
      const kinds: ReminderKind[] = []
      if (state === 'pendingWriteback') kinds.push('writeback')
      if (state === 'open' || state === 'needsReview') kinds.push(question.kind)
      else if (['responseUnverified', 'overdue'].includes(state) ||
          state === 'deferred' && String(record.response?.reviewWhen ?? '').trim()) kinds.push('overdue')
      for (const kind of kinds) {
        reminderCounts[kind]++
        const questions = reminderQuestions.get(kind) ?? []
        if (questions.length < 3) {
          questions.push({ id: question.id, title: question.title, blocking: question.blocking })
          reminderQuestions.set(kind, questions)
        }
      }
    }
    if (content.canConfirm && (!content.hasUnadoptedChanges && !progress || needsReconfirmation)) reminderCounts.ready = 1
    if (progress?.toSign?.length) reminderCounts.signoff = progress.toSign.length
    const canDecide = teamResolver?.canDecide?.(projectRoot) ?? true
    if (!canDecide) {
      reminderCounts.decision = reminderCounts.overdue = reminderCounts.ready = 0
    }

    return [{
      spec,
      canDecide,
      effectiveStatus,
      effectiveStage,
      effectiveActiveStages,
      personalActiveStages,
      attention,
      reminderQuestions,
      primaryMaterialChange: primaryMaterialChange
        ? { target: String(primaryMaterialChange.target), reason: String(primaryMaterialChange.reason) }
        : null,
      progress,
      item: {
        entity: 'spec' as const,
        id: specId,
        specId,
        projectId: String(project.id),
        projectName: String(project.name),
        projectRoot,
        title: String(spec.title),
        specTitle: String(spec.title),
        sourcePath,
        active,
        stage: manualStage,
        status: manualStatus,
        updatedAt: String(spec.updatedAt),
        nextAction: progress?.nextAction || String(spec.nextAction ?? ''),
        blocker: progress?.blocker || String(spec.blocker ?? ''),
        notes: String(spec.notes ?? ''),
        contentStatus: content.status,
        hasUnadoptedChanges: content.hasUnadoptedChanges,
        reminderCounts,
        needsReconfirmation,
        materialReview: hasMaterialReview,
        ledgerIssue: hasLedgerIssue,
        hasSourceProblem: !!sourceProblem,
        sourceProblem,
        progress,
        goalState,
        verificationReason,
      },
    }]
  })
}

function linkedReviews(externalRepo: SpecGovernanceRepository) {
  const github = new Set<string>()
  const gitlab = new Set<string>()
  for (const link of externalRepo.listExternalLinks()) {
    if (link.kind !== 'pullRequest' || typeof link.host !== 'string' || typeof link.project !== 'string' ||
        typeof link.number !== 'number' || !Number.isSafeInteger(link.number) || link.number < 1) continue
    try {
      const url = new URL(link.host.includes('://') ? link.host : 'https://' + link.host)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
          url.search || url.hash || url.pathname !== '/') continue
      if (link.provider === 'github') github.add(JSON.stringify([url.origin, link.project.toLowerCase(), link.number]))
      if (link.provider === 'gitlab') gitlab.add(JSON.stringify([url.origin, link.project, link.number]))
    } catch { /* Keep counts for the other saved links. */ }
  }
  return { github: github.size, gitlab: gitlab.size }
}

export class SpecReadModel {
  private cached?: {
    revision: number
    specFingerprint: string
    readAt: string
    expiresAt: number
    version: string
    rows: ReturnType<typeof specRows>
  }
  private readonly externalRepo: SpecGovernanceRepository
  private teamResolver?: TeamProgressResolver

  constructor(private readonly workbench: Workbench, teamResolver?: TeamProgressResolver) {
    this.externalRepo = new SpecGovernanceRepository(workbench.store, workbench)
    this.teamResolver = teamResolver
  }

  private specDataFingerprint(): string {
    const projects = this.workbench.store.rows('projects')
    const specs = this.workbench.store.rows('specs')
    const confirmations = this.workbench.store.rows('confirmations')
    const stages = this.workbench.store.rows('stage_records')
    let latestProject = ''
    let activeProjects = 0
    for (const p of projects) {
      if (p.active) activeProjects += 1
      const ts = typeof p.updatedAt === 'string' ? p.updatedAt : ''
      if (ts > latestProject) latestProject = ts
    }
    let latestSpec = ''
    let activeSpecs = 0
    for (const s of specs) {
      if (s.active) activeSpecs += 1
      const ts = typeof s.updatedAt === 'string' ? s.updatedAt : ''
      if (ts > latestSpec) latestSpec = ts
    }
    let latestConf = ''
    for (const c of confirmations) {
      const ts = typeof c.confirmedAt === 'string' ? c.confirmedAt : (typeof c.updatedAt === 'string' ? c.updatedAt : '')
      if (ts > latestConf) latestConf = ts
    }
    let latestStage = ''
    for (const st of stages) {
      const ts = typeof st.updatedAt === 'string' ? st.updatedAt : ''
      if (ts > latestStage) latestStage = ts
    }
    return `${projects.length}:${activeProjects}:${latestProject}|${specs.length}:${activeSpecs}:${latestSpec}|${confirmations.length}:${latestConf}|${stages.length}:${latestStage}`
  }

  setTeamResolver(resolver: TeamProgressResolver) {
    this.teamResolver = resolver
    this.cached = undefined
  }

  async syncTeam(fresh = false, signal?: AbortSignal) {
    if (!this.teamResolver) return
    const changed = await this.teamResolver.refresh(fresh, signal)
    if (fresh || changed) this.cached = undefined
  }

  private read(fresh = false) {
    const revision = this.workbench.store.revision()
    if (fresh || !this.cached || this.cached.revision !== revision || performance.now() >= this.cached.expiresAt) {
      const rows = specRows(this.workbench, this.teamResolver)
      const version = sha256(JSON.stringify(rows.map(({ item, effectiveActiveStages, attention, reminderQuestions, primaryMaterialChange }) =>
        [item, [...effectiveActiveStages], attention, [...reminderQuestions], primaryMaterialChange])))
      this.cached = {
        revision,
        specFingerprint: this.specDataFingerprint(),
        readAt: new Date().toISOString(),
        expiresAt: performance.now() + 2500,
        version,
        rows,
      }
    }
    return this.cached
  }

  /**
   * Read cached spec rows without rescanning markdown/ledger files on unrelated Bot/Job revisions.
   * Only refreshes from disk when `fresh` is requested, cache is cold, or Spec SQLite tables changed.
   */
  private readForSummary(fresh = false) {
    if (fresh || !this.cached) return this.read(fresh)
    const fp = this.specDataFingerprint()
    if (this.cached.specFingerprint !== fp) {
      return this.read(true)
    }
    return this.cached
  }

  refresh() {
    return this.read(true)
  }

  progressBySpecId(fresh = false): Record<string, ProjectedProgressSummary> {
    const map: Record<string, ProjectedProgressSummary> = {}
    for (const row of this.read(fresh).rows) {
      if (row.progress) map[row.item.specId] = row.progress
    }
    return map
  }

  specRow(specId: string, fresh = false) {
    return this.read(fresh).rows.find(row => row.item.specId === specId)
  }

  overview(projectId: string | undefined, fresh: boolean) {
    return this.buildOverview(this.read(fresh), projectId)
  }

  overviewCached(projectId: string | undefined, fresh: boolean) {
    return this.buildOverview(this.readForSummary(fresh), projectId)
  }

  private buildOverview(
    snapshot: NonNullable<SpecReadModel['cached']>,
    projectId: string | undefined,
  ) {
    const { rows, version, revision, readAt } = snapshot
    const projectCount = this.workbench.store.rows('projects')
      .filter(project => project.active && (!projectId || project.id === projectId)).length
    const active = rows.filter(({ item }) => item.active && (!projectId || item.projectId === projectId))
      .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt) || a.item.id.localeCompare(b.item.id))
    const group = (matches: typeof active) => ({ total: matches.length, items: matches.slice(0, previewLimit).map(row => row.item) })
    const reminders = Object.fromEntries(reminderKinds.map(kind => {
      // Research and ordinary writebacks are agent work. Keep them searchable
      // on the spec, and surface only actual obstacles in the person's inbox.
      const matches = active.filter(({ item }) => item.reminderCounts[kind] > 0 &&
        (!['research', 'writeback'].includes(kind) || item.ledgerIssue || item.hasSourceProblem))
      return [kind, {
        total: matches.reduce((sum, { item }) => sum + item.reminderCounts[kind], 0),
        specTotal: matches.length,
        items: matches.slice(0, previewLimit).map(({ item, reminderQuestions, primaryMaterialChange }) => ({
          specId: item.specId,
          title: item.title,
          sourcePath: item.sourcePath,
          projectName: item.projectName,
          count: item.reminderCounts[kind],
          questions: reminderQuestions.get(kind) ?? [],
          ...(kind === 'signoff' ? { round: item.progress?.roundId, item: item.progress?.toSign?.[0],
            pending: item.progress?.toSign?.length } : {}),
          ...(kind === 'ready'
            ? {
                needsReconfirmation: item.needsReconfirmation,
                materialChange: primaryMaterialChange,
              }
            : {}),
        })),
      }]
    }))
    return {
      revision, changeSequence: revision, readAt, readBasis: 'recorded', projectionVersion: version, verification: 'current',
      projectCount, activeSpecCount: active.length, reminders,
      groups: {
        attention: group(active.filter(({ attention }) => attention.length > 0)),
        blocked: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'blocked')),
        doing: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'doing')),
        exploring: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'todo')),
        completed: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'done')),
        source: group(active.filter(({ item }) => item.hasSourceProblem)),
      },
      recent: active.slice(0, previewLimit).map(row => row.spec),
      activity: [],
    }
  }

  menuBar(fresh: boolean) {
    const buckets = Object.fromEntries(menuBarScope.options.map(scope => [scope, { count: 0 }])) as Record<MenuBarScope, Bucket>
    const add = (scope: MenuBarScope, specId: string) => {
      const bucket = buckets[scope]
      bucket.count++
      bucket.specId = bucket.count === 1 ? specId : undefined
    }
    for (const { item, effectiveStatus, effectiveActiveStages, attention } of this.read(fresh).rows) {
      if (!item.active) continue
      if (item.reminderCounts.ready) add('pendingConfirmation', item.id)
      if (attention.length) add('pendingVerification', item.id)
      if (item.reminderCounts.signoff || item.reminderCounts.decision) add('pendingHandling', item.id)
      if (!closed(effectiveStatus)) {
        for (const stage of lifecycleStages) if (effectiveActiveStages.has(stage)) add(stage, item.id)
      }
    }
    const projects = this.workbench.store.rows('projects')
    const active = projects.filter(project => project.active).length
    return { projects: { total: projects.length, active, inactive: projects.length - active },
      mergeRequests: linkedReviews(this.externalRepo), specs: { verification: 'recorded' as const, buckets } }
  }

  workItems(input: unknown) {
    const request = pageRequest.parse(input)
    const { query, expectedProjectionVersion, expectedQueryVersion, offset, limit } = request
    const { rows, version, readAt, revision } = this.read()
    const queryVersion = sha256(JSON.stringify(query))
    if ((expectedProjectionVersion && expectedProjectionVersion !== version) ||
        (expectedQueryVersion && expectedQueryVersion !== queryVersion)) {
      throw new WorkbenchError('CONCURRENT_CHANGE', '本机记录已变化，请重新读取。', 409)
    }
    const usePersonal = query.progressBasis === 'personal'
    const scope = rows.filter(({ item }) => (!query.projectIds.length || query.projectIds.includes(item.projectId)) &&
      (!query.specIds.length || query.specIds.includes(item.id)))
    const keyword = query.q.trim().toLowerCase()
    const includeClosed = query.includeClosed || query.statuses.some(closed) || query.attention.length > 0 ||
      query.needsReconfirmation || query.reminderKinds.some(kind => kind === 'ready' || kind === 'signoff') || query.sourceProblemsOnly
    const matches = scope.filter(({ item, effectiveStatus, effectiveActiveStages, personalActiveStages, attention }) => {
      const rowStatus = usePersonal ? item.status : effectiveStatus
      const rowStages = usePersonal ? personalActiveStages : effectiveActiveStages
      return (query.activity === 'all' || item.active === (query.activity === 'active')) &&
        (includeClosed || !closed(rowStatus)) &&
        (!query.stages.length || query.stages.some(stage => usePersonal ? item.stage === stage : rowStages.has(stage))) &&
        (!query.statuses.length || query.statuses.includes(rowStatus)) &&
        (!query.sourceProblemsOnly || item.hasSourceProblem) &&
        (!query.contentStatuses.length || query.contentStatuses.includes(item.contentStatus)) &&
        (!query.reminderKinds.length || reminderKinds.some(kind => query.reminderKinds.includes(kind) && item.reminderCounts[kind])) &&
        (!query.needsReconfirmation || item.needsReconfirmation) &&
        (!query.attention.length || attention.some(kind => query.attention.includes(kind) || query.attention.includes('any'))) &&
        (!keyword || [item.title, item.sourcePath, item.projectName, item.notes, item.nextAction, item.blocker]
          .some(value => value.toLowerCase().includes(keyword)))
    })
    matches.sort(({ item: left }, { item: right }) =>
      (query.sort === 'titleAsc' ? left.title.localeCompare(right.title) : right.updatedAt.localeCompare(left.updatedAt)) ||
      left.id.localeCompare(right.id))
    return {
      revision, readAt, changeSequence: revision, verification: 'current', readBasis: 'recorded',
      projectionVersion: version, queryVersion, total: matches.length,
      items: matches.slice(offset, offset + limit).map(({ item }) => item),
      coverage: {
        total: scope.length,
        inactive: scope.filter(({ item }) => !item.active).length,
        closed: scope.filter(({ item, effectiveStatus }) => item.active && closed(usePersonal ? item.status : effectiveStatus)).length,
      },
    }
  }
}
