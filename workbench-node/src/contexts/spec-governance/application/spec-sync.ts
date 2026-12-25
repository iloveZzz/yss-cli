import { newId } from '../../../store.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { getRoot, type Workbench } from '../infrastructure/workbench.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { syncConventionalProjectSpecs } from './project-reads.js'
import { SpecFileWatch } from './spec-file-watch.js'
import { DeliveryChanges } from './delivery-changes.js'
import type { SpecReadModel } from './spec-reads.js'

const interval = 5 * 60_000
const now = () => new Date().toISOString()
type Target = { projectId: string, specId?: string }
type Result = Target & {
  finishedAt: string, lastSuccess?: string, warnings: string[], added: number, contentChanged: number,
  contentVersion?: string, stateVersion?: string, stateChanged: number, checked: number, team: 'local' | 'online' | 'cached' | 'unavailable', teamReadAt?: string
}
type Run = {
  runId: string, startedAt: string, finishedAt?: string, skipped: number, targets: Target[], results: Result[]
  status: 'running' | 'partial' | 'complete'
}
type Pending = { target: Target, root: string, waiters: Run[], manual: boolean, origins?: Set<string> }
type Seen = { projectId: string, content: string, state: string }
const key = (target: Target) => target.specId ?? target.projectId

export class SpecSyncService {
  private readonly abort = new AbortController()
  private readonly pending = new Map<string, Pending>()
  private readonly runs = new Map<string, Run>()
  private readonly latest = new Map<string, Result>()
  private readonly projectIssues = new Map<string, string[]>()
  private readonly seen = new Map<string, Seen>()
  private readonly deliveries = new DeliveryChanges()
  private readonly files = new SpecFileWatch(change => {
    if (this.abort.signal.aborted || !this.active()) return
    this.ensureAccount()
    const { projectId, specId, root } = change
    const project = this.workbench.store.find('projects', projectId)
    if (!project?.active || project.rootPath !== root || (project.disposition ?? 'registered') !== 'registered') return
    if (change.delivery) {
      this.dirtyOrigins.add(projectId)
      this.schedule()
      return
    }
    if (specId) {
      const spec = this.workbench.store.find('specs', specId)
      if (!spec || spec.projectId !== projectId || (!spec.active && !spec.sourceRemoved)) return
    }
    this.request([projectId], specId, false)
  })
  private readonly dirtyOrigins = new Set<string>()
  private readonly failed = new Set<string>()
  private timer?: NodeJS.Timeout
  private draining?: Promise<void>
  private nextDue = 0
  private background?: string
  private account?: string
  sequence = 0
  readonly specVersions: Record<string, string> = {}
  readonly projectVersions: Record<string, number> = {}

  constructor(
    private readonly workbench: Workbench,
    private readonly reads: SpecReadModel,
    private readonly active: () => boolean,
    private readonly identity: () => string | undefined,
    private readonly teamIds: (id: string) => string[],
    private readonly publish: (projectId?: string) => void,
  ) {}

  saved(projectId: string, specId: string) {
    this.ensureAccount()
    const root = String(this.workbench.project(projectId).rootPath)
    this.files.queue({ projectId, specId, root })
  }

  visible(results: Result[], allowed: Set<string>, live = false) {
    const current = new Set(this.activeIds().filter(id => allowed.has(id)))
    return results.map(row => {
      const result = this.deliveries.visible(row, current, live)
      if (!live || row.specId || (!row.checked && row.warnings.length)) return result
      // Include newer, targeted observations without relabelling a single-file
      // check as a successful full-project pass or changing any run receipt.
      const specs = [...this.latest.values()].filter(single => single.specId && single.projectId === row.projectId)
      if (!specs.some(single => single.finishedAt > row.finishedAt)) return result
      const issues = new Set(this.projectIssues.get(row.projectId))
      let contentChanged = 0
      let stateChanged = 0
      for (const single of specs) {
        for (const warning of single.warnings) if (issues.size < 30) issues.add(warning)
        contentChanged += single.contentChanged
        stateChanged += this.deliveries.visible(single, current, true).stateChanged
        if (single.finishedAt > result.finishedAt) result.finishedAt = single.finishedAt
      }
      return { ...result, checked: specs.reduce((n, single) => n + single.checked, 0), contentChanged, stateChanged, warnings: [...issues] }
    })
  }

  private resetFiles() {
    this.files.retain(new Map())
    this.dirtyOrigins.clear()
    this.deliveries.clear()
  }

  activeIds() {
    return this.workbench.store.rows('projects')
      .filter(row => row.active === true && (row.disposition ?? 'registered') === 'registered')
      .map(row => String(row.id))
  }

  // A wall-clock deadline also covers suspend/resume on platforms whose monotonic
  // timers pause during sleep. Never replay a backlog of missed intervals.
  start() {
    const tick = () => {
      if (this.abort.signal.aborted) return
      if (Date.now() >= this.nextDue && this.active()) {
        this.nextDue = Date.now() + interval
        if (!this.background || this.runs.get(this.background)?.status !== 'running') {
          const ids = this.activeIds()
          if (ids.length) this.background = this.request(ids, undefined, false).runId
        }
      }
      this.timer = setTimeout(tick, Math.min(10_000, Math.max(1000, this.nextDue - Date.now()))).unref()
    }
    tick()
  }

  async stop() {
    clearTimeout(this.timer)
    this.abort.abort()
    this.resetFiles()
    this.pending.clear()
    await this.draining
  }

  private ensureAccount() {
    const account = this.identity()
    if (this.account !== account) {
      this.account = account
      this.resetFiles()
      this.latest.clear()
      this.projectIssues.clear()
      this.runs.clear()
      this.seen.clear()
      this.failed.clear()
      this.pending.clear()
      for (const id of Object.keys(this.specVersions)) delete this.specVersions[id]
      for (const id of Object.keys(this.projectVersions)) delete this.projectVersions[id]
    }
  }

  private unavailableBinding(target: Target): Result {
    return { ...target, checked: 0, added: 0, contentChanged: 0, stateChanged: 0, team: 'local',
      warnings: ['Home 绑定的工程目录或身份无法核实，请检查绑定后重试。'],
      finishedAt: now(), lastSuccess: this.latest.get(key(target))?.lastSuccess }
  }

  request(ids: string[], specId?: string, manual = true, skipped = 0, unavailable?: ReadonlySet<string>, origins?: Set<string>) {
    this.ensureAccount()
    const targets = [...new Set(ids)].map(projectId => ({ projectId, specId }))
    const run: Run = { runId: newId(), targets, skipped, startedAt: now(), results: [], status: 'running' }
    for (const target of targets) {
      if (unavailable?.has(target.projectId)) {
        run.results.push(this.unavailableBinding(target))
        continue
      }
      const root = String(this.workbench.project(target.projectId).rootPath)
      const pendingKey = JSON.stringify([key(target), root])
      const prior = this.pending.get(pendingKey)
      if (prior) {
        prior.waiters.push(run)
        prior.manual ||= manual
        if (origins) {
          prior.origins ??= new Set()
          for (const id of origins) prior.origins.add(id)
        }
      } else {
        this.pending.set(pendingKey, { target, root, waiters: [run], manual, origins })
      }
    }
    this.runs.set(run.runId, run)
    this.trimRuns()
    if (run.results.length === targets.length) {
      run.status = targets.length || skipped ? 'partial' : 'complete'
      run.finishedAt = now()
    }
    this.schedule()
    return run
  }

  status(ids: string[], specId?: string, unavailable?: ReadonlySet<string>) {
    this.ensureAccount()
    return ids.flatMap(projectId => {
      if (unavailable?.has(projectId)) return [this.unavailableBinding({ projectId })]
      const result = this.latest.get(specId ?? projectId)
      const project = this.latest.get(projectId)
      if (specId && project && !project.checked && project.warnings.length &&
          (!result || project.finishedAt > result.finishedAt)) return [{ ...project, specId }]
      return result && result.projectId === projectId ? [result] : []
    })
  }

  lookup(id: string) {
    this.ensureAccount()
    const run = this.runs.get(id)
    if (!run) throw new WorkbenchError('NOT_FOUND', '同步结果已失效，请刷新当前范围。', 404)
    return run
  }

  private trimRuns() {
    for (const [id, run] of this.runs) {
      if (this.runs.size <= 100) break
      if (run.finishedAt) this.runs.delete(id)
    }
  }

  private schedule() {
    if (this.draining || this.abort.signal.aborted || (!this.pending.size && !this.dirtyOrigins.size)) return
    this.draining = Promise.resolve().then(() => this.drain()).catch(() => {
      if (!this.abort.signal.aborted) console.warn('规格同步被中断，请检查工作台状态并重试。')
      this.pending.clear()
      this.dirtyOrigins.clear()
      for (const [id, run] of this.runs) if (!run.finishedAt) this.runs.delete(id)
    }).finally(() => {
      this.draining = undefined
      this.schedule()
    })
  }

  private async drain() {
    const signal = this.abort.signal
    while ((this.pending.size || this.dirtyOrigins.size) && !signal.aborted) {
      const dirty = new Set(this.dirtyOrigins)
      this.dirtyOrigins.clear()
      const batch = [...this.pending.values()]
      const roots = [...new Set(batch.map(entry => entry.root))]
      const account = this.account
      let teamRequestFailed = false
      try {
        if (this.active()) await this.reads.syncTeam(true, signal, roots)
      } catch { teamRequestFailed = true }
      if (signal.aborted) return
      if (account !== this.identity()) { this.ensureAccount(); continue }
      const projects = this.workbench.store.rows('projects').filter(project => {
        if (!this.active() || !project.active || (project.disposition ?? 'registered') !== 'registered') return false
        const ids = this.teamIds(String(project.id))
        return !ids.length || !teamRequestFailed && this.reads.canSync(ids)
      })
      const active = new Map(projects.map(project => [String(project.id), String(project.rootPath)]))
      this.files.retain(active)
      this.deliveries.retain(active)
      // Never broaden a manual request's read scope. Native file events
      // refresh only the exporting project, without a target-side write.
      const impacted = new Set<string>()
      for (const project of projects) {
        const id = String(project.id)
        if (!dirty.has(id) && !batch.some(entry => entry.origins?.has(id) ||
            !entry.target.specId && entry.target.projectId === id)) continue
        for (const specId of this.deliveries.read(project)) impacted.add(specId)
        if (dirty.has(id)) {
          try { this.files.rearm(id, getRoot(project)) } catch { /* Recheck the root on the next scan. */ }
        }
      }
      let exportsChanged = false
      for (const id of impacted) {
        const projectId = this.seen.get(id)?.projectId
        if (!projectId || !active.has(projectId)) continue
        if (batch.some(({ target }) => target.projectId === projectId && (!target.specId || target.specId === id))) continue
        if (this.deliveries.refresh(id)) exportsChanged = true
      }
      if (exportsChanged) {
        this.sequence++
        this.publish()
      }
      for (const entry of batch.sort((a, b) => Number(b.manual) - Number(a.manual))) {
        if (signal.aborted) return
        const { target, root, waiters } = entry
        const pendingKey = JSON.stringify([key(target), root])
        if (this.pending.get(pendingKey) !== entry) continue
        // From here on, requests for this target need one trailing observation.
        this.pending.delete(pendingKey)
        let bindings: string[]
        const check = () => {
          signal.throwIfAborted()
          const project = this.workbench.project(target.projectId)
          if (!this.active() || account !== this.identity() || project.rootPath !== root || !project.active ||
              (project.disposition ?? 'registered') !== 'registered')
            throw new WorkbenchError('CONCURRENT_CHANGE', '工程、账号或服务状态已变化，请重新核对。', 409)
          if (bindings.join(',') !== this.teamIds(target.projectId).join(',') ||
              (bindings.length && (teamRequestFailed || !this.reads.canSync(bindings)))) {
            throw new WorkbenchError('FORBIDDEN', '绑定的团队工程权限暂不可核实，未修改登记。', 403)
          }
          if (target.specId) {
            const spec = this.workbench.spec(target.specId)
            if ((!spec.active && !spec.sourceRemoved) || spec.projectId !== target.projectId)
              throw new WorkbenchError('CONCURRENT_CHANGE', '规格已停用或归属发生变化。', 409)
          }
        }
        const result: Result = { ...target, checked: 0, added: 0, contentChanged: 0, stateChanged: 0,
          team: 'local', warnings: [], finishedAt: '', lastSuccess: this.latest.get(key(target))?.lastSuccess }
        let changed = false
        const teamFailed = teamRequestFailed
        try {
          bindings = this.teamIds(target.projectId)
          check()
          const ledgerCache = new Map<string, RepoLedgerSnapshot>()
          const directories = target.specId ? undefined : new Set<string>()
          const scan = await syncConventionalProjectSpecs(this.workbench, target.projectId, signal,
            { check, specId: target.specId, ledgers: ledgerCache, directories })
          check()
          result.added = scan.registeredCount
          result.warnings.push(...scan.warnings)
          const rows = this.reads.observe({ ...target, ledgerCache })
          const visited = new Set<string>()
          changed = this.failed.delete(key(target)) || scan.activityChanges > 0
          result.stateChanged = scan.activityChanges
          const added = new Set(scan.specIds)
          const remainingIssues = new Set(scan.warnings)
          const watched = new Map(rows.map(row => [row.item.specId, row.files]))
          // Keep watching the former source, including paths outside discovery directories.
          for (const spec of this.workbench.store.rows('specs')) {
            if (spec.projectId === target.projectId && spec.sourceRemoved === true && (!target.specId || target.specId === spec.id))
              watched.set(String(spec.id), { paths: new Set([String(spec.sourcePath)]), bundles: new Set() })
          }
          this.files.update(target.projectId, getRoot(this.workbench.project(target.projectId)), watched,
            directories, ledgerCache.get(root)?.fileDigests?.keys() ?? [])
          for (const { item, contentVersion, stateVersion, warnings: materialWarnings } of rows) {
            visited.add(item.specId)
            result.checked++
            const before = this.seen.get(item.specId)
            const contentChanged = Number(!!before && before.content !== contentVersion)
            const stateChanged = Number(!!before && before.state !== stateVersion)
            result.contentChanged += contentChanged
            result.stateChanged += stateChanged
            if (!before || contentChanged || stateChanged) {
              changed = true
              this.seen.set(item.specId, { projectId: target.projectId, content: contentVersion, state: stateVersion })
              this.specVersions[item.specId] = sha256(contentVersion + stateVersion)
            }
            const warnings = scan.warnings.filter(warning => warning.startsWith(item.sourcePath + ' · '))
            for (const warning of warnings) remainingIssues.delete(warning)
            for (const message of [...materialWarnings, item.sourceProblem?.message]) {
              if (!message) continue
              const warning = item.sourcePath + ' · ' + message
              if (warnings.length < 30) warnings.push(warning)
              if (result.warnings.length < 30) result.warnings.push(warning)
            }
            if (target.specId) {
              result.contentVersion = contentVersion
              result.stateVersion = stateVersion
              this.deliveries.capture(item.specId, item.sourcePath, !!stateChanged, result)
            } else {
              const finishedAt = now()
              const single: Result = { ...target, specId: item.specId, finishedAt, checked: 1,
                contentChanged, stateChanged, contentVersion, stateVersion, added: Number(added.has(item.specId)),
                team: 'local', warnings: [...new Set(warnings)],
                lastSuccess: warnings.length ? this.latest.get(item.specId)?.lastSuccess : finishedAt }
              this.deliveries.capture(item.specId, item.sourcePath, !!stateChanged, result, single)
              this.latest.set(item.specId, single)
            }
          }
          for (const [id, record] of this.seen) {
            if (record.projectId === target.projectId && (!target.specId || target.specId === id) && !visited.has(id)) {
              this.seen.delete(id)
              this.deliveries.forget(id)
              delete this.specVersions[id]
              this.latest.delete(id)
              changed = true
            }
          }
          if (teamFailed) result.team = 'unavailable'
          if (!target.specId) {
            if (teamFailed) remainingIssues.add('团队来源暂时不可读。')
            this.projectIssues.set(target.projectId, [...remainingIssues])
          }
          if (result.team === 'cached') result.warnings.push('团队离线，显示上次核对的缓存。')
          if (result.team === 'unavailable') result.warnings.push('团队来源暂时不可读。')
        } catch (cause) {
          if (signal.aborted) return
          changed = !this.failed.has(key(target))
          this.failed.add(key(target))
          result.warnings.push(cause instanceof WorkbenchError ? cause.message : '工程目录或规格不可读，请检查后重试。')
        }
        if (account !== this.identity() || this.runs.get(waiters[0].runId) !== waiters[0]) { this.ensureAccount(); continue }
        result.warnings = [...new Set(result.warnings)]
        result.finishedAt = now()
        if (!result.warnings.length) result.lastSuccess = result.finishedAt
        this.latest.set(key(target), result)
        for (const run of waiters) {
          run.results.push(result)
          if (run.results.length === run.targets.length) {
            run.finishedAt = result.finishedAt
            run.status = run.skipped || run.results.some(row => row.warnings.length) ? 'partial' : 'complete'
          }
        }
        this.sequence++
        if (changed) {
          this.reads.invalidate()
          this.projectVersions[target.projectId] = this.sequence
        }
        this.publish(changed ? target.projectId : undefined)
      }
      this.trimRuns()
    }
  }
}
