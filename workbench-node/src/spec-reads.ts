import { z } from 'zod'
import { identifier, opaqueId, sha256, WorkbenchError } from './protocol.js'
import { wireObject } from './protocol/wire.js'
import { ExternalAndLifecycleRepository } from './storage/repositories/external-repository.js'
import type { ModelRow } from './store.js'
import type { Workbench } from './workbench.js'

export const lifecycleStages = ['research', 'analysis', 'spec', 'prototype', 'handoff', 'implementation', 'verification', 'delivery'] as const
export const menuBarScope = z.enum(['pendingConfirmation', 'pendingVerification', 'pendingHandling', ...lifecycleStages])
export type MenuBarScope = z.infer<typeof menuBarScope>
type Bucket = { count: number, specId?: string }

export const workStatuses = ['unmarked', 'todo', 'doing', 'blocked', 'done', 'canceled'] as const
const closed = (status: string) => status === 'done' || status === 'canceled'
const reminderKinds = ['decision', 'research', 'overdue', 'writeback', 'ready'] as const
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
const view = wireObject({
  projects: wireObject({ total: z.int().nonnegative(), active: z.int().nonnegative(), inactive: z.int().nonnegative() }),
  mergeRequests: wireObject({ github: z.int().nonnegative(), gitlab: z.int().nonnegative() }),
  specs: wireObject({
    verification: z.literal('recorded'),
    buckets: z.record(menuBarScope, wireObject({ count: z.int().nonnegative(), specId: opaqueId.optional() })),
  }),
  runtimeHealth: wireObject({
    status: z.enum(['healthy', 'stalled', 'unverifiable']),
    message: z.string().nullable().optional(),
  }).optional(),
})
export const menuBarOverviewResponse = view

function indexed(records: ModelRow[]) {
  const groups = new Map<unknown, ModelRow[]>()
  for (const record of records) {
    const group = groups.get(record.specId)
    if (group) group.push(record)
    else groups.set(record.specId, [record])
  }
  return groups
}

function specRows(workbench: Workbench, externalRepo: ExternalAndLifecycleRepository) {
  const catalog = workbench.catalog()
  const projects = new Map(catalog.projects.map(project => [project.id, project]))
  const stages = indexed(workbench.store.rows('stage_records'))
  const confirmations = indexed(workbench.store.rows('confirmations'))
  const goals = externalRepo.listLifecycleGoalSpecIds()
  return catalog.specs.flatMap(spec => {
    const project = projects.get(spec.projectId)
    if (!project) return []
    const prior = confirmations.get(spec.id) ?? []
    const { content, resources, sourceHealth, sourceMessage } = workbench.specView(spec, prior)
    const specId = String(spec.id)
    const status = z.enum(workStatuses).parse(spec.status)
    const stage = z.enum(['unmarked', ...lifecycleStages]).parse(spec.stage)
    const active = !!(project.active && spec.active)
    const stagesInProgress = (stages.get(spec.id) ?? []).filter(row => row.progress === 'doing' || row.progress === 'blocked')
    const activeStages = new Set([stage, ...stagesInProgress.map(row => String(row.stage))])
    const needsReconfirmation = !!(prior.length && content.status !== 'confirmed')
    const attention = needsReconfirmation || externalRepo.hasSpecMaterialReview(specId) ? ['needsReview'] : []
    if (goals.has(spec.id) && !closed(status)) attention.push('unverified')
    const reminderCounts: Record<ReminderKind, number> = { decision: 0, research: 0, overdue: 0, writeback: 0, ready: 0 }
    const reminderQuestions = new Map<ReminderKind, ReminderQuestion[]>()
    for (const record of content.questions) {
      const { state, question } = record
      const kinds: ReminderKind[] = []
      if (state === 'pendingWriteback') kinds.push('writeback')
      if (state === 'open' || state === 'needsReview') kinds.push(question.kind)
      if (['responseUnverified', 'overdue', 'needsReview'].includes(state) ||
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
    if (content.canConfirm) reminderCounts.ready = 1
    const problem = resources.find(entry => !['available', 'external'].includes(entry.health))
    const sourceProblem = sourceMessage ? { message: sourceMessage }
      : problem ? { message: '关联材料不可读。', resourcePath: problem.record.target } : undefined
    return [{
      spec, activeStages, attention, reminderQuestions,
      item: {
        entity: 'spec' as const, id: specId, specId, projectId: String(project.id), projectName: String(project.name),
        projectRoot: String(project.rootPath), title: String(spec.title), specTitle: String(spec.title),
        sourcePath: String(spec.sourcePath), active, stage, status, updatedAt: String(spec.updatedAt),
        nextAction: String(spec.nextAction ?? ''), blocker: String(spec.blocker ?? ''), notes: String(spec.notes ?? ''),
        contentStatus: content.status, reminderCounts, needsReconfirmation, hasSourceProblem: !!sourceProblem, sourceProblem,
      },
    }]
  })
}

function linkedReviews(externalRepo: ExternalAndLifecycleRepository) {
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
  private cached?: { revision: number, readAt: string, expiresAt: number, version: string, rows: ReturnType<typeof specRows> }
  private readonly externalRepo: ExternalAndLifecycleRepository

  constructor(private readonly workbench: Workbench) {
    this.externalRepo = new ExternalAndLifecycleRepository(workbench.store)
  }

  private read(fresh = false) {
    const revision = this.workbench.store.revision()
    if (fresh || !this.cached || this.cached.revision !== revision || performance.now() >= this.cached.expiresAt) {
      const rows = specRows(this.workbench, this.externalRepo)
      const version = sha256(JSON.stringify(rows.map(({ item, activeStages, attention, reminderQuestions }) =>
        [item, [...activeStages], attention, [...reminderQuestions]])))
      this.cached = { revision, readAt: new Date().toISOString(), expiresAt: performance.now() + 2500, version, rows }
    }
    return this.cached
  }

  refresh() {
    return this.read(true)
  }

  overview(projectId: string | undefined, fresh: boolean) {
    const { rows, version, revision, readAt } = this.read(fresh)
    const projectCount = this.workbench.store.rows('projects')
      .filter(project => project.active && (!projectId || project.id === projectId)).length
    const active = rows.filter(({ item }) => item.active && (!projectId || item.projectId === projectId))
      .sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt) || a.item.id.localeCompare(b.item.id))
    const group = (matches: typeof active) => ({ total: matches.length, items: matches.slice(0, previewLimit).map(row => row.item) })
    const reminders = Object.fromEntries(reminderKinds.map(kind => {
      const matches = active.filter(({ item }) => item.reminderCounts[kind] > 0)
      return [kind, {
        total: matches.reduce((sum, { item }) => sum + item.reminderCounts[kind], 0),
        specTotal: matches.length,
        items: matches.slice(0, previewLimit).map(({ item, reminderQuestions }) => ({
          specId: item.specId, title: item.title, sourcePath: item.sourcePath, projectName: item.projectName,
          count: item.reminderCounts[kind], questions: reminderQuestions.get(kind) ?? [],
        })),
      }]
    }))
    const history = this.workbench.store.rows('history')
    return {
      revision, changeSequence: revision, readAt, readBasis: 'recorded', projectionVersion: version, verification: 'pending',
      projectCount, activeSpecCount: active.length, reminders,
      groups: {
        attention: group(active.filter(({ attention }) => attention.length > 0)),
        blocked: group(active.filter(({ item }) => item.status === 'blocked')),
        doing: group(active.filter(({ item }) => item.status === 'doing')),
        source: group(active.filter(({ item }) => item.hasSourceProblem)),
      },
      recent: active.slice(0, previewLimit).map(row => row.spec),
      activity: history.filter(event => !projectId || event.projectId === projectId).slice(-previewLimit).reverse(),
    }
  }

  menuBar(fresh: boolean) {
    const buckets = Object.fromEntries(menuBarScope.options.map(scope => [scope, { count: 0 }])) as Record<MenuBarScope, Bucket>
    const add = (scope: MenuBarScope, specId: string) => {
      const bucket = buckets[scope]
      bucket.count++
      bucket.specId = bucket.count === 1 ? specId : undefined
    }
    for (const { item, activeStages, attention } of this.read(fresh).rows) {
      if (!item.active) continue
      if (item.reminderCounts.ready) add('pendingConfirmation', item.id)
      if (attention.length) add('pendingVerification', item.id)
      if (item.status === 'todo') add('pendingHandling', item.id)
      if (!closed(item.status)) {
        for (const stage of lifecycleStages) if (activeStages.has(stage)) add(stage, item.id)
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
    const scope = rows.filter(({ item }) => (!query.projectIds.length || query.projectIds.includes(item.projectId)) &&
      (!query.specIds.length || query.specIds.includes(item.id)))
    const keyword = query.q.trim().toLowerCase()
    const includeClosed = query.includeClosed || query.statuses.some(closed) || query.attention.length ||
      query.needsReconfirmation || query.reminderKinds.includes('ready')
    const matches = scope.filter(({ item, activeStages, attention }) =>
      (query.activity === 'all' || item.active === (query.activity === 'active')) &&
      (includeClosed || !closed(item.status)) &&
      (!query.stages.length || query.stages.some(stage => query.progressBasis === 'personal' ? item.stage === stage : activeStages.has(stage))) &&
      (!query.statuses.length || query.statuses.includes(item.status)) &&
      (!query.sourceProblemsOnly || item.hasSourceProblem) &&
      (!query.contentStatuses.length || query.contentStatuses.includes(item.contentStatus)) &&
      (!query.reminderKinds.length || reminderKinds.some(kind => query.reminderKinds.includes(kind) && item.reminderCounts[kind])) &&
      (!query.needsReconfirmation || item.needsReconfirmation) &&
      (!query.attention.length || attention.some(kind => query.attention.includes(kind) || query.attention.includes('any'))) &&
      (!keyword || [item.title, item.sourcePath, item.projectName, item.notes, item.nextAction, item.blocker]
        .some(value => value.toLowerCase().includes(keyword))))
    matches.sort(({ item: left }, { item: right }) =>
      (query.sort === 'titleAsc' ? left.title.localeCompare(right.title) : right.updatedAt.localeCompare(left.updatedAt)) ||
      left.id.localeCompare(right.id))
    return { revision, readAt, changeSequence: revision, verification: 'current', readBasis: 'recorded',
      projectionVersion: version, queryVersion, total: matches.length,
      items: matches.slice(offset, offset + limit).map(({ item }) => item),
      coverage: { total: scope.length, inactive: scope.filter(({ item }) => !item.active).length,
        closed: scope.filter(({ item }) => item.active && closed(item.status)).length } }
  }
}
