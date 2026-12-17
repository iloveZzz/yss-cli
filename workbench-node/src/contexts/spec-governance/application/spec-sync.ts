import { newId } from '../../../store.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { Workbench } from '../infrastructure/workbench.js'
import type { RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { syncConventionalProjectSpecs } from './project-reads.js'
import type { SpecReadModel } from './spec-reads.js'

const interval = 5 * 60_000
const now = () => new Date().toISOString()
type Target = { projectId: string, specId?: string }
type Result = Target & {
  finishedAt: string, lastSuccess?: string, warnings: string[], added: number, contentChanged: number,
  stateChanged: number, checked: number, team: 'local' | 'online' | 'cached' | 'unavailable', teamReadAt?: string
}
type Run = {
  runId: string, startedAt: string, finishedAt?: string, skipped: number, targets: Target[], results: Result[]
  status: 'running' | 'partial' | 'complete'
}
type Pending = { target: Target, root: string, waiters: Run[], manual: boolean }
type Seen = { projectId: string, content: string, state: string }
const key = (target: Target) => target.specId ?? target.projectId

export class SpecSyncService {
  private readonly abort = new AbortController()
  private readonly pending = new Map<string, Pending>()
  private readonly runs = new Map<string, Run>()
  private readonly latest = new Map<string, Result>()
  private readonly seen = new Map<string, Seen>()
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
    this.pending.clear()
    await this.draining
  }

  private ensureAccount() {
    const account = this.identity()
    if (this.account !== account) {
      this.account = account
      this.latest.clear()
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

  request(ids: string[], specId?: string, manual = true, skipped = 0, unavailable?: ReadonlySet<string>) {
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
      } else {
        this.pending.set(pendingKey, { target, root, waiters: [run], manual })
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
    if (this.draining || this.abort.signal.aborted || !this.pending.size) return
    this.draining = Promise.resolve().then(() => this.drain()).catch(() => {
      if (!this.abort.signal.aborted) console.warn('规格同步被中断，请检查工作台状态并重试。')
      this.pending.clear()
      for (const [id, run] of this.runs) if (!run.finishedAt) this.runs.delete(id)
    }).finally(() => {
      this.draining = undefined
      this.schedule()
    })
  }

  private async drain() {
    const signal = this.abort.signal
    while (this.pending.size && !signal.aborted) {
      const batch = [...this.pending.values()]
      const roots = [...new Set(batch.map(entry => entry.root))]
      const account = this.account
      let teamRequestFailed = false
      try {
        if (this.active()) await this.reads.syncTeam(true, signal, roots)
      } catch { teamRequestFailed = true }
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
            if (!spec.active || spec.projectId !== target.projectId)
              throw new WorkbenchError('CONCURRENT_CHANGE', '规格已停用或归属发生变化。', 409)
          }
        }
        const result: Result = { ...target, checked: 0, added: 0, contentChanged: 0, stateChanged: 0,
          team: 'local', warnings: [], finishedAt: '', lastSuccess: this.latest.get(key(target))?.lastSuccess }
        let changed = false
        let teamFailed = teamRequestFailed
        try {
          bindings = this.teamIds(target.projectId)
          check()
          const ledgerCache = new Map<string, RepoLedgerSnapshot>()
          const scan = await syncConventionalProjectSpecs(this.workbench, target.projectId, signal,
            { check, specId: target.specId, ledgers: ledgerCache })
          check()
          result.added = scan.registeredCount
          result.warnings.push(...scan.warnings)
          const rows = this.reads.observe({ ...target, ledgerCache })
          const visited = new Set<string>()
          changed = this.failed.delete(key(target))
          const added = new Set(scan.specIds)
          for (const { item, contentVersion, stateVersion, materialWarning, teamUnavailable } of rows) {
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
            const message = materialWarning || item.sourceProblem?.message || (item.ledgerIssue && '账本或更名依据待核对')
            if (message && result.warnings.length < 30) result.warnings.push(item.sourcePath + ' · ' + message)
            if (item.progress?.teamFreshness) {
              if (result.team !== 'cached') result.team = item.progress.teamFreshness
              if (item.progress.teamReadAt && (!result.teamReadAt || item.progress.teamReadAt < result.teamReadAt))
                result.teamReadAt = item.progress.teamReadAt
            } else if (item.verificationReason && item.sourceHealth === 'available') {
              if (result.warnings.length < 30) result.warnings.push(item.sourcePath + ' · 进度待核实')
              teamFailed ||= teamUnavailable
            }
            // A project poll also supersedes stale manual results on the single-Spec page.
            if (!target.specId) {
              const warnings = result.warnings.filter(warning => warning.includes(item.sourcePath))
              const team = teamUnavailable ? 'unavailable' : item.progress?.teamFreshness ?? 'local'
              if (team === 'cached') warnings.push('团队离线，显示上次核对的缓存。')
              if (team === 'unavailable') warnings.push('团队进度暂时无法核实。')
              const finishedAt = now()
              this.latest.set(item.specId, { ...target, specId: item.specId, finishedAt, checked: 1,
                contentChanged, stateChanged, added: Number(added.has(item.specId)), team,
                teamReadAt: item.progress?.teamReadAt, warnings: [...new Set(warnings)],
                lastSuccess: warnings.length ? this.latest.get(item.specId)?.lastSuccess : finishedAt })
            }
          }
          if (!target.specId) for (const [id, record] of this.seen) {
            if (record.projectId === target.projectId && !visited.has(id)) {
              this.seen.delete(id)
              delete this.specVersions[id]
              this.latest.delete(id)
              changed = true
            }
          }
          if (teamFailed) result.team = 'unavailable'
          if (result.team === 'cached') result.warnings.push('团队离线，显示上次核对的缓存。')
          if (result.team === 'unavailable') result.warnings.push('团队进度暂时无法核实。')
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
