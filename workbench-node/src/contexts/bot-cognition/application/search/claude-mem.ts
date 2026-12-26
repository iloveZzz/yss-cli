import { join } from 'node:path'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { missing, publishPrivateFile, readLocal } from '../../../../kernel/app-paths.js'
import { MemoryProcess, verifyReleased } from './claude-mem-process.js'
import type { SearchEntry } from './local-index.js'

type Phase = 'off' | 'sleeping' | 'restoring' | 'starting' | 'ready' | 'fallback' | 'clearing' | 'retry' | 'cleared'
type Saved = { owner:string, enabled:boolean, cleared?:boolean }
type State = Saved & { lease:string, phase:Phase, restorePending?:boolean, digest?:string, process?:MemoryProcess, closing?:Promise<void>, epoch?:number, update?:Promise<void>, lastUsed?:number, updatedAt?:string }
type Catalog = (pid:string) => SearchEntry[]
const conflict = () => new WorkbenchError('CONFLICT','资料或状态已变化，请重新核对。',409)
const denied = () => new WorkbenchError('FORBIDDEN','工程或当前身份已无法核实。',403)
const digest = (rows:SearchEntry[]) => sha256(JSON.stringify(rows.map(r => r.fingerprint).sort()))
export type SearchAuthority = (projectId:string) => Promise<string>

/** Only the opt-in and cleanup journal survive a restart, never text, queries or vectors. */
export class ClaudeMem {
  private readonly states = new Map<string,State>()
  private readonly journal:string
  private readonly timer:NodeJS.Timeout
  private pending = false
  private dirty = false
  private closed = false

  private lease(pid:string) { return join(this.directory,'claude-mem-' + sha256(pid)) }

  constructor(private readonly directory:string, private runtime:string | undefined, private readonly authority:SearchAuthority,
    private readonly catalog:Catalog) {
    this.journal = join(directory,'claude-mem-projects.json')
    try {
      const data = JSON.parse(readLocal(this.journal, 1024*1024, {privateFile:true}).toString())
      for (const [pid,saved] of Object.entries(data) as [string,Saved][]) {
        if (typeof saved.owner !== 'string' || typeof saved.enabled !== 'boolean') throw conflict()
        this.states.set(pid,{owner:saved.owner,enabled:saved.enabled,lease:this.lease(pid),
          phase:saved.enabled?(runtime?'starting':'fallback'):saved.cleared?'cleared':'retry'})
      }
    } catch (err) { if (!missing(err)) throw err }
    this.timer = setInterval(() => this.changed(), 15_000)
    this.timer.unref()
    this.changed()
  }

  /** Switch only the worker assets. Opt-in and authorization belong to the project. */
  async setRuntime(root?: string) {
    if (this.closed || this.runtime === root) return
    this.runtime = undefined
    // Invalidate in-flight updates before waiting for the old children to exit.
    await Promise.all([...this.states.values()].map(async state => {
      if (!state.enabled && !state.process) return
      state.epoch = (state.epoch ?? 0) + 1
      if (state.enabled) {
        state.phase = 'fallback'
        state.digest = state.updatedAt = undefined
        state.lastUsed = undefined
      }
      if (state.process) {
        await this.release(state)
        verifyReleased(state.lease)
      }
    }))
    if (this.closed || !root) return
    this.runtime = root
    for (const state of this.states.values()) {
      if (!state.enabled) continue
      state.phase = 'starting'
      state.restorePending = true
    }
    this.changed()
  }

  private save() {
    const data = Object.fromEntries([...this.states].map(([pid,s]) =>
      [pid,{owner:s.owner,enabled:s.enabled,cleared:s.phase==='cleared'}]))
    publishPrivateFile(this.journal, JSON.stringify(data))
  }

  async owner(pid:string) {
    if (this.closed) throw denied()
    let timeout:NodeJS.Timeout | undefined
    try {
      const identity = await Promise.race([this.authority(pid), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(denied()), 6000)
      })])
      if (!identity || this.closed) throw denied()
      return sha256(identity)
    } catch {
      const state = this.states.get(pid)
      if (!this.closed && state?.enabled) this.fail(state)
      throw denied()
    } finally { clearTimeout(timeout) }
  }

  changed() {
    if (this.closed || !this.runtime || !this.states.size) return
    if (this.pending) { this.dirty = true; return }
    this.pending = true
    queueMicrotask(async () => {
      try {
        await Promise.all([...this.states].map(async ([pid,state]) => {
          if (!state.enabled || state.phase === 'sleeping') return
          if (state.phase === 'ready' && Date.now() - (state.lastUsed ?? Date.now()) >= 900_000) {
            state.phase = 'sleeping'
            state.digest = undefined
            state.lastUsed = undefined
            await this.release(state).catch(() => { if (state.enabled) this.fail(state) })
            return
          }
          try {
            const owner = await this.owner(pid)
            if (this.closed || !this.runtime || this.states.get(pid) !== state || !state.enabled) return
            if (owner !== state.owner) throw denied()
            const rows = this.catalog(pid)
            if ((state.phase !== 'fallback' || state.restorePending) && state.digest !== digest(rows)) this.start(pid, state, rows)
          } catch {
            if (!this.closed && this.states.get(pid) === state && state.enabled) this.fail(state)
          }
        }))
      } finally {
        this.pending = false
        if (this.dirty) { this.dirty = false; this.changed() }
      }
    })
  }

  private release(state:State) {
    if (state.closing) return state.closing
    const child = state.process
    if (!child) return Promise.resolve()
    state.closing = child.close().then(() => {
      if (state.process === child) state.process = undefined
    }).finally(() => { state.closing = undefined })
    return state.closing
  }

  private fail(state:State) {
    state.phase = 'fallback'
    state.digest = undefined
    void this.release(state).catch(() => { /* retry must verify termination first */ })
  }

  private start(pid:string, state:State, rows:SearchEntry[], rebuild = false) {
    const runtime = this.runtime
    if (!runtime) {
      state.phase = 'fallback'
      return
    }
    state.restorePending = false
    const stamp = digest(rows)
    const epoch = state.epoch = (state.epoch ?? 0) + 1
    state.phase = state.phase === 'sleeping' ? 'restoring' : 'starting'
    state.digest = stamp
    const current = () => !this.closed && this.runtime === runtime && this.states.get(pid) === state && state.enabled && state.epoch === epoch
    const run = async () => {
      if (state.closing) await state.closing
      if (!current()) return
      if (rebuild) await this.release(state)
      if (!current() || await this.owner(pid) !== state.owner) throw denied()
      if (!current()) return
      const latest = this.catalog(pid)
      if (digest(latest) !== stamp) return this.start(pid,state,latest)
      if (!state.process) {
        const proc = new MemoryProcess(runtime, state.lease, () => {
          if (state.enabled && state.process === proc && !state.closing && !this.closed) this.fail(state)
        })
        state.process = proc
      }
      const process = state.process
      try {
        await process.prepare(latest.map(r => ({key:r.fingerprint,text:r.body,aliases:r.terms ?? []})))
      } catch (err) {
        await this.release(state)
        if (!rebuild && current()) return this.start(pid,state,this.catalog(pid),true)
        throw err
      }
      if (!current() || state.process !== process) return
      const now = this.catalog(pid)
      if (digest(now) !== stamp) return this.start(pid,state,now)
      state.phase = 'ready'
      state.updatedAt = new Date().toISOString()
      state.lastUsed ??= Date.now()
    }
    // Never apply two patches against the same acknowledged set of fingerprints.
    state.update = (state.update ?? Promise.resolve()).then(run).catch(() => { if (current()) this.fail(state) })
  }

  private stop(state:State) {
    state.enabled = false
    state.digest = undefined
    state.phase = 'clearing'
    try { this.save() } catch { state.phase = 'retry' }
    void this.release(state).then(() => {
      verifyReleased(state.lease)
      state.phase = 'cleared'
      this.save()
    }).catch(() => { state.phase = 'retry' })
  }

  async status(pid:string, action?:string, expected?:string) {
    const owner = await this.owner(pid)
    const rows = this.catalog(pid)
    const stamp = digest(rows)
    let state = this.states.get(pid)
    if (state && state.owner !== owner) {
      if (state.enabled || state.phase === 'retry') this.stop(state)
      if (state.phase !== 'cleared') throw denied()
      this.states.delete(pid)
      state = undefined
    }
    const revision = () => sha256(JSON.stringify([pid,owner,stamp,state?.phase ?? 'off',this.runtime ?? null]))
    if (action) {
      if (!expected || expected !== revision()) throw conflict()
      if (action === 'enable' && (!state || state.phase === 'cleared')) {
        const previous = state
        state = {owner,enabled:true,phase:'starting',lease:this.lease(pid)}
        this.states.set(pid,state)
        try { this.save() } catch (err) {
          if (previous) this.states.set(pid,previous)
          else this.states.delete(pid)
          throw err
        }
        this.start(pid,state,rows)
      } else if (action === 'retry' && state?.phase === 'fallback') this.start(pid,state,rows,true)
      else if (action === 'rebuild' && state?.enabled && ['sleeping','ready'].includes(state.phase)) this.start(pid,state,rows,true)
      else if (state && ((action === 'disable' && state.enabled) || (action === 'cleanup' && state.phase === 'retry'))) this.stop(state)
      else throw conflict()
    } else if (state?.enabled && state.phase !== 'sleeping' && state.phase !== 'fallback' && stamp !== state.digest) this.start(pid,state,rows)
    const facts = rows.filter(r => r.type === 'project_fact').length
    return {projectId:pid,runtimeMissing:!this.runtime,catalog:sha256(owner+stamp),phase:state?.phase ?? 'off',rss:state?.process?.rss ?? 0,updatedAt:state?.updatedAt,facts,personal:rows.length-facts,revision:revision()}
  }

  generation(pid:string) {
    const state = this.states.get(pid)
    return state?.enabled && state.phase === 'ready' ? [state.digest,state.epoch] : null
  }

  active(pid:string) { return !!this.states.get(pid)?.enabled && !this.closed }

  async search(pid:string,query:string,eligible:(entry:SearchEntry)=>boolean) {
    const state = this.states.get(pid)
    if (!state?.enabled || this.closed) return
    const owner = await this.owner(pid)
    if (owner !== state.owner) { if (state.enabled) this.stop(state); throw denied() }
    const rows = this.catalog(pid)
    const stamp = digest(rows)
    if (state.enabled && state.phase !== 'fallback' && state.digest !== stamp) this.start(pid,state,rows)
    state.lastUsed = Date.now()
    const child = state.process
    if (!child || state.phase !== 'ready') return
    const keys = rows.filter(eligible).map(r => r.fingerprint)
    const current = () => !this.closed && state.enabled && state.phase === 'ready' &&
      state.process === child && state.digest === stamp && this.states.get(pid) === state
    let matches
    try { matches = await child.query(query,keys) }
    catch { if (current()) this.fail(state) }
    // A failed inference may fall back. A failed identity check must reject
    // both paths, including when the old worker disappeared during the query.
    if (await this.owner(pid) !== owner) {
      if (state.enabled && this.states.get(pid) === state) this.stop(state)
      throw denied()
    }
    if (!current() || !matches) return {discarded:true} as const
    if (digest(this.catalog(pid)) !== stamp) {
      this.changed()
      return {discarded:true} as const
    }
    return {discarded:false, matches, current} as const
  }

  async shutdown() {
    this.closed = true
    clearInterval(this.timer)
    await Promise.all([...this.states.values()].map(s => this.release(s)))
  }
}
