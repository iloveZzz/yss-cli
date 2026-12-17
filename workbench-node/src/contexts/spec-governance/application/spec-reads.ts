import { z } from 'zod'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { readPrototype, prototypeDigest } from './prototype-files.js'
import { identifier, lifecycleStages, sha256, WorkbenchError, workStatuses } from '../../../protocol.js'
import { menuBarOverviewResponse, menuBarScope, type MenuBarBucket, type MenuBarScope } from '../../../protocol/menu-bar.js'
import { wireObject } from '../../../protocol/wire.js'
import { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { ModelRow } from '../../../store.js'
import {
  projectLocalArchiveSummary,
  type ProjectedProgressSummary as BaseProgressSummary,
} from '../infrastructure/archive-progress-projection.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import type { Workbench } from '../infrastructure/workbench.js'

export { lifecycleStages, menuBarOverviewResponse, menuBarScope, workStatuses, type MenuBarScope }
type TeamTask = { kind: 'decision' | 'adopt' | 'review' | 'blocked' | 'close', id: string, title: string, source?: string, item?: string }
export type ProjectedProgressSummary = BaseProgressSummary & {
  teamProjectId?: string, teamSpecId?:string, teamRevision?: number, specDigest?: string, canDecide?: boolean, tasks?: TeamTask[]
}
export type TeamProgressResolution =
  | { kind: 'none' }
  | { kind: 'unavailable', reason: string, unconfirmedMembership?: boolean }
  | { kind: 'projected', progress: ProjectedProgressSummary }

export interface TeamProgressResolver {
  refresh(fresh?: boolean, signal?: AbortSignal, roots?: readonly string[]): Promise<boolean | void>
  canDecide?(projectRoot: string): boolean
  canSync?(teamIds: readonly string[]): boolean
  resolve(projectRoot: string, sourcePath: string): TeamProgressResolution
}

const closed = (status: string) => status === 'done' || status === 'canceled'
const reminderKinds = ['decision', 'signoff', 'research', 'overdue', 'writeback', 'ready'] as const
type ReminderKind = typeof reminderKinds[number]
type ReminderQuestion = { id: string, title: string, blocking: boolean }
type Reminder = {
  kind: ReminderKind, question?: ReminderQuestion, round?: string, item?: string, pending?: number, task?: TeamTask
}

// Only merge an explicit reference to the same decision, never merely similar prose.
function referencesQuestion(task: TeamTask, questionId: string) {
  return task.id === questionId || !!task.source?.split(/[^A-Za-z0-9_.-]+/).includes(questionId)
}

function reminderScope(kind: ReminderKind): MenuBarScope {
  if (kind === 'ready') return 'pendingConfirmation'
  if (kind === 'overdue' || kind === 'research' || kind === 'writeback') return 'pendingVerification'
  return 'pendingHandling'
}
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

type ObservationScope = {
  projectId: string
  specId?: string
  ledgerCache: Map<string, RepoLedgerSnapshot>
}

// Confirmation deliberately omits references and incomplete drafts. Their changes
// still matter to a reader. Only compute these extra digests on a sync pass.
function supplementalDigest(root: string, target: string, prototype: boolean, cache: Map<string, string>) {
  const key = JSON.stringify([root, target, prototype])
  const existing = cache.get(key)
  if (existing) return existing
  try {
    const digest = prototype
      ? prototypeDigest([...readPrototype(root, target).files].map(([path, bytes]) => ({ path, sha256: sha256(bytes) })))
      : sha256(readLocal(projectFile(root, target), 16 * 1024 * 1024))
    cache.set(key, digest)
    return digest
  } catch { return 'unreadable' }
}

function specRows(
  workbench: Workbench,
  teamResolver?: TeamProgressResolver,
  scope?: ObservationScope,
) {
  const catalog = workbench.catalog()
  const projects = new Map(catalog.projects.map(project => [project.id, project]))
  const stages = indexed(workbench.store.rows('stage_records'))
  const confirmations = indexed(workbench.store.rows('confirmations'))
  const ledgerCache = scope?.ledgerCache ?? new Map<string, RepoLedgerSnapshot>()
  const fileDigests = new Map<string, string>()

  return catalog.specs.flatMap(spec => {
    const project = projects.get(spec.projectId)
    if (!project || (scope && (project.id !== scope.projectId || !spec.active ||
        (scope.specId && spec.id !== scope.specId)))) return []
    const prior = confirmations.get(spec.id) ?? []
    const { content, sourceHealth, sourceProblem, sourceTitle, sourceDigest, sourceModifiedAt, resources } = workbench.specView(spec, prior, ledgerCache)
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

    const teamRes = teamResolver?.resolve(projectRoot, sourcePath) ?? { kind: 'none' as const }
    if (teamRes.kind === 'projected') {
      progress = teamRes.progress
      goalState = 'present'
    } else if (sourceHealth !== 'available') {
      goalState = 'unverified'
      verificationReason = sourceProblem?.message ?? '规格来源不可读，待核实。'
    } else if (teamRes.kind === 'unavailable') {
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
      }
    }

    const effectiveStatus = progress?.status ?? (goalState === 'unverified' ? 'unmarked'
      : manualStatus !== 'unmarked' ? manualStatus
      : stagesInSpec(stages.get(spec.id) ?? [], content.adoptedScope ? 'adopted' : content.status))
    const effectiveStage = progress ? progress.primaryStage : 'unmarked'
    const stagesInProgress = (stages.get(spec.id) ?? []).filter(row => row.progress === 'doing' || row.progress === 'blocked')
    const personalActiveStages = new Set([manualStage, ...stagesInProgress.map(row => String(row.stage))])
    const effectiveActiveStages = progress
      ? new Set<string>([effectiveStage, ...progress.activeStages])
      : new Set<string>()

    const canDecide = teamRes.kind !== 'unavailable' && (progress?.canDecide ?? teamResolver?.canDecide?.(projectRoot) ?? true)
    const needsReconfirmation = canDecide && content.needsReconfirmation
    const hasMaterialReview = !!content.adoptedScope?.unavailable.length || content.materialChanges.some(change =>
      change.kind === 'dependencyReview' || change.kind === 'historyUnavailable')
    const primaryMaterialChange = needsReconfirmation
      ? (content.materialChanges.find(change =>
          change.kind === 'historyUnavailable' || change.kind === 'dependencyReview') ??
          content.materialChanges[0] ??
          null)
      : null
    const hasLedgerIssue = content.ledger.anomalies.length > 0 ||
      content.ledger.renameAmbiguous ||
      content.questions.some(q => q.conflict || q.tampered)

    const attentionSet = new Set<string>()
    if (canDecide && (hasMaterialReview || hasLedgerIssue)) attentionSet.add('needsReview')
    if (progress) {
      for (const flag of progress.attention) attentionSet.add(flag)
    } else if (goalState === 'unverified') {
      attentionSet.add('unverified')
    }
    const attention = [...attentionSet]

    const reminderCounts: Record<ReminderKind, number> = { decision: 0, signoff: 0, research: 0, overdue: 0, writeback: 0, ready: 0 }
    const reminders: Reminder[] = []
    const tasks = progress?.tasks ?? []
    const seen = new Set<string>()
    const pending = progress?.toSign ?? []
    if (pending.length) reminders.push({ kind: 'signoff', round: progress?.roundId, item: pending[0], pending: pending.length })
    for (const task of tasks) {
      if (seen.has(task.id) || (task.item && pending.includes(task.item))) continue
      seen.add(task.id)
      reminders.push({
        kind: task.kind === 'decision' || task.kind === 'adopt' ? 'decision' : 'overdue',
        round: progress?.roundId, item: task.item, task,
      })
    }
    if (canDecide) {
      for (const { state, question, conflict, tampered } of content.questions) {
        if (tasks.some(task => referencesQuestion(task, question.id))) continue
        let kind: ReminderKind | undefined
        // Pending Agent work, a future review condition and a pending ledger flush are not a request to the user.
        if (conflict || tampered || state === 'responseUnverified' || state === 'overdue') kind = 'overdue'
        else if (state === 'pendingWriteback' && sourceProblem) kind = 'writeback'
        else if ((state === 'open' || state === 'needsReview') && question.kind === 'decision') kind = 'decision'
        else if (state === 'needsReview' && question.blocking && sourceProblem) kind = 'research'
        if (!kind) continue
        reminders.push({ kind, question: { id: question.id, title: question.title, blocking: question.blocking } })
      }
      if (!content.adoptedScope && !reminders.length && content.canConfirm && !content.hasUnadoptedChanges && !progress) reminders.push({ kind: 'ready' })
    }
    for (const entry of reminders) reminderCounts[entry.kind]++

    // Health of a reference belongs to synchronization, not to the approval digest.
    const extra: string[] = []
    let materialWarning: string | undefined
    if (scope) for (const { record, health } of resources) {
      if (record.targetType !== 'local') continue
      let unreadable = health !== 'available'
      if (!unreadable && (record.usage === 'reference' || !content.artifactDigest)) {
        const digest = supplementalDigest(projectRoot, record.target, record.kind === 'prototype', fileDigests)
        extra.push(digest)
        unreadable = digest === 'unreadable'
      }
      if (unreadable) materialWarning ??= (record.usage === 'reference' ? '参考资料不可读 · ' : '必要材料不可读 · ') + record.target
    }
    const contentVersion = sha256(JSON.stringify([sourcePath, sourceDigest, content.artifactDigest, resources, extra]))
    const decisionVersion = sha256(JSON.stringify([content.status, content.scope, content.questions, content.blockers,
      content.ledger, content.confirmedVersion, content.adoptedScope, content.materialChanges]))
    return [{
      contentVersion, decisionVersion,
      teamUnavailable: teamRes.kind === 'unavailable',
      materialWarning,
      spec,
      canDecide,
      effectiveStatus,
      effectiveStage,
      effectiveActiveStages,
      personalActiveStages,
      attention,
      reminders,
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
        sourceTitle, sourceModifiedAt,
        sourcePath,
        active,
        stage: manualStage,
        status: manualStatus,
        updatedAt: String(spec.updatedAt),
        nextAction: progress?.nextAction ?? String(spec.nextAction ?? ''),
        blocker: progress?.blocker ?? String(spec.blocker ?? ''),
        effectiveStatus, reminders,
        notes: String(spec.notes ?? ''),
        contentStatus: content.status,
        adoptedScope: canDecide ? content.adoptedScope : undefined,
        hasUnadoptedChanges: canDecide && content.hasUnadoptedChanges,
        reminderCounts,
        needsReconfirmation,
        materialReview: canDecide && hasMaterialReview,
        ledgerIssue: canDecide && hasLedgerIssue,
        hasSourceProblem: !!sourceProblem,
        sourceHealth,
        registrationToken: project.active && (sourceProblem || attention.length)
          ? sha256(JSON.stringify([projectRoot, spec, sourceHealth, sourceProblem, content.artifactDigest,
            attention, verificationReason, progress?.roundId, progress?.goalVersion]))
          : undefined,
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

function stateFields(row: ReturnType<typeof specRows>[number]) {
  const { item, effectiveActiveStages, attention, primaryMaterialChange, decisionVersion } = row
  const { progress, sourceModifiedAt: _modified, ...visible } = item
  return [visible, progress?.evidenceDigest, progress?.teamFreshness, [...effectiveActiveStages], attention,
    primaryMaterialChange, decisionVersion]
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

  private pendingTeam?: Promise<void>

  canSync(teamIds: readonly string[]) {
    return !teamIds.length || this.teamResolver?.canSync?.(teamIds) === true
  }

  async syncTeam(fresh = false, signal?: AbortSignal, roots?: readonly string[]) {
    const resolver = this.teamResolver
    if (!resolver) return
    // Followers share an observation, never the first HTTP caller's cancellation signal.
    while (this.pendingTeam) {
      const completed = await this.pendingTeam.then(() => true, () => false)
      signal?.throwIfAborted()
      if (completed && !fresh) return
    }
    const request = resolver.refresh(fresh, signal, roots).then(changed => {
      if (fresh || changed) this.cached = undefined
    })
    this.pendingTeam = request
    try { await request } finally {
      if (this.pendingTeam === request) this.pendingTeam = undefined
    }
  }

  observe(scope: ObservationScope) {
    return specRows(this.workbench, this.teamResolver, scope).map(row => {
      const { item, contentVersion, materialWarning } = row
      const stateVersion = sha256(JSON.stringify(stateFields(row)))
      return { item, contentVersion, stateVersion, materialWarning, teamUnavailable: row.teamUnavailable }
    })
  }

  invalidate() { this.cached = undefined }

  private read(fresh = false) {
    const revision = this.workbench.store.revision()
    if (fresh || !this.cached || this.cached.revision !== revision || performance.now() >= this.cached.expiresAt) {
      const rows = specRows(this.workbench, this.teamResolver)
      const version = sha256(JSON.stringify(rows.map(row => [row.contentVersion, stateFields(row)])))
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
    if (fresh || !this.cached || performance.now() >= this.cached.expiresAt) return this.read(fresh)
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
      const entries = active.flatMap(({ item, reminders, primaryMaterialChange }) =>
        reminders.filter(entry => entry.kind === kind).map(({ question, task, round, item: acceptanceId, pending }) => ({
          specId: item.specId, title: item.title, sourcePath: item.sourcePath, projectName: item.projectName,
          count: 1, questions: question ? [question] : [], task, round, item: acceptanceId, pending,
          ...(kind === 'ready' ? { needsReconfirmation: item.needsReconfirmation, materialChange: primaryMaterialChange } : {}),
        })))
      return [kind, {
        total: entries.length,
        questionTotal: entries.filter(entry => entry.questions.length).length,
        specTotal: new Set(entries.map(entry => entry.specId)).size,
        pending: entries.reduce((sum, entry) => sum + (entry.pending ?? 0), 0),
        items: entries.slice(0, previewLimit),
      }] as const
    }))
    const completed = active.filter(({ effectiveStatus }) => effectiveStatus === 'done')
      .sort((a, b) => (b.progress?.lastDelivery?.recordedAt ?? b.item.updatedAt)
        .localeCompare(a.progress?.lastDelivery?.recordedAt ?? a.item.updatedAt))
    return {
      revision, changeSequence: revision, readAt, readBasis: 'recorded', projectionVersion: version, verification: 'current',
      projectCount, activeSpecCount: active.length, reminders,
      groups: {
        attention: group(active.filter(({ attention }) => attention.length > 0)),
        blocked: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'blocked')),
        doing: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'doing' || effectiveStatus === 'blocked')),
        exploring: group(active.filter(({ effectiveStatus }) => effectiveStatus === 'todo')),
        completed: group(completed),
        source: group(active.filter(({ item }) => item.hasSourceProblem)),
      },
      recent: active.slice(0, previewLimit).map(row => row.spec),
      activity: [],
    }
  }

  menuBar(fresh: boolean) {
    const buckets = Object.fromEntries(menuBarScope.options.map(scope => [scope, { count: 0 }])) as Record<MenuBarScope, MenuBarBucket>
    const add = (scope: MenuBarScope, specId: string, reminder?: Reminder) => {
      const bucket = buckets[scope]
      bucket.count++
      if (bucket.count === 1) {
        bucket.specId = specId
        if (reminder) Object.assign(bucket, { category: reminder.kind, round: reminder.round, item: reminder.item,
          questionId: reminder.question?.id, task: reminder.task?.id })
      } else buckets[scope] = { count: bucket.count }
    }
    let pending = 0
    for (const { item, effectiveStatus, effectiveActiveStages, reminders } of this.read(fresh).rows) {
      if (!item.active) continue
      pending += item.progress?.toSign?.length ?? 0
      for (const reminder of reminders) add(reminderScope(reminder.kind), item.id, reminder)
      if (!closed(effectiveStatus)) {
        for (const stage of lifecycleStages) if (effectiveActiveStages.has(stage)) add(stage, item.id)
      }
    }
    const projects = this.workbench.store.rows('projects')
    const active = projects.filter(project => project.active).length
    return { projects: { total: projects.length, active, inactive: projects.length - active },
      mergeRequests: linkedReviews(this.externalRepo), specs: { verification: 'recorded' as const, buckets, pending } }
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
      query.needsReconfirmation || query.reminderKinds.length > 0 || query.sourceProblemsOnly
    const matches = scope.filter(({ item, effectiveStatus, effectiveActiveStages, personalActiveStages, attention }) => {
      const rowStatus = usePersonal ? item.status : effectiveStatus
      const rowStages = usePersonal ? personalActiveStages : effectiveActiveStages
      return (query.activity === 'all' || item.active === (query.activity === 'active')) &&
        (includeClosed || !closed(rowStatus)) &&
        (!query.stages.length || query.stages.some(stage => usePersonal ? item.stage === stage : rowStages.has(stage))) &&
        (!query.statuses.length || query.statuses.includes(rowStatus) || (!usePersonal && rowStatus === 'blocked' && query.statuses.includes('doing'))) &&
        (!query.sourceProblemsOnly || item.hasSourceProblem) &&
        (!query.contentStatuses.length || query.contentStatuses.includes(item.contentStatus)) &&
        (!query.reminderKinds.length || reminderKinds.some(kind => query.reminderKinds.includes(kind) && item.reminderCounts[kind])) &&
        (!query.needsReconfirmation || item.needsReconfirmation) &&
        (!query.attention.length || attention.some(kind => query.attention.includes(kind) || query.attention.includes('any'))) &&
        (!keyword || [item.title, item.sourceTitle ?? '', item.sourcePath, item.projectName, item.notes, item.nextAction, item.blocker]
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
