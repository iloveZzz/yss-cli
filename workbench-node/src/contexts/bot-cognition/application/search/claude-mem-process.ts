import type { MemoryCandidate } from './types.js'
import { fork, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { acquireDirectoryLock, dataDirectory } from '../../../../kernel/app-paths.js'

// An inherited flock survives a parent crash until the last worker goes away.
// No model, observation, query or vector may ever be persisted in this location.
function lockProject(path:string) {
  if (dataDirectory(path,true) !== path) throw new Error('Invalid memory directory')
  const lock = acquireDirectoryLock(path)
  try {
    if (readdirSync(path).some(file => file !== 'lock')) throw new Error('Unverified memory files')
    return lock
  } catch (err) { lock.close(); throw err }
}

export function verifyReleased(path:string) {
  lockProject(path).close()
}

type Message = { id:number, error?:boolean, result?:unknown }
type Pending = { resolve:(value:unknown)=>void, reject:()=>void }

/** One heap per project. A closed child is a hard lifetime boundary for both tables. */
export class MemoryProcess {
  private readonly child:ChildProcess
  private readonly requests = new Map<number, Pending>()
  private sequence = 0
  private closed = false
  private prepared = false
  private generation = 0
  private keys = new Set<string>()
  rss = 0
  private readonly exit:Promise<void>

  constructor(root:string, lease:string, onExit:()=>void) {
    const file = join(root, 'worker.mjs')
    if (!existsSync(file)) throw new Error('Missing Claude-Mem')
    const lock = lockProject(lease)
    try {
      this.child = fork(file, process.env.YSS_MEMORY_LEGACY_CLS === '1' ? ['--legacy-cls'] : [], {
        cwd:root, env:{}, execArgv:[], stdio:['ignore','ignore','ignore','ipc',lock.inheritedFD()],
      })
    } finally { lock.close() }
    this.exit = new Promise(resolve => {
      // Node may emit only exit after the parent disconnects private IPC.
      // A failed spawn can instead emit close without an exit event.
      const ended = () => {
        if (this.closed) return
        this.closed = true
        for (const task of this.requests.values()) task.reject()
        this.requests.clear()
        resolve()
        onExit()
      }
      this.child.once('exit', ended)
      this.child.once('close', ended)
    })
    this.child.on('error', () => {
      for (const task of this.requests.values()) task.reject()
    })
    this.child.on('message', ({ id, result, error }:Message) => {
      const task = this.requests.get(id)
      if (!task) return
      if (error) task.reject()
      else task.resolve(result)
    })
  }

  private request(body:object, ms:number) {
    if (this.closed || !this.child.connected || this.requests.size >= 16)
      return Promise.reject(new Error('Unavailable'))
    const id = ++this.sequence
    return new Promise<unknown>((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), ms)
      this.requests.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: () => { clearTimeout(timer); reject(new Error('Worker stopped')) },
      })
      this.child.send({id,...body}, err => { if (err) this.requests.get(id)?.reject() })
    }).finally(() => this.requests.delete(id))
  }

  async prepare(rows:{ key:string, text:string, aliases:string[] }[]) {
    const next = new Set(rows.map(row => row.key))
    const generation = this.generation + 1
    const remove = [...this.keys].filter(key => !next.has(key))
    const additions = rows.filter(row => !this.keys.has(row.key))
    const ack = await this.request({op:this.prepared ? 'patch' : 'prepare', generation, remove, rows:additions},90_000) as
      {generation:number;keys:string[];vectorKeys:string[];vectors:number;rss:number}
    const covers = (keys:string[]) => Array.isArray(keys) && keys.length===next.size &&
      new Set(keys).size===next.size && keys.every(key => next.has(key))
    if (ack?.generation !== generation || ack.vectors !== next.size || !covers(ack.keys) || !covers(ack.vectorKeys))
      throw new Error('Incomplete memory copy')
    this.rss = ack.rss
    this.keys = next
    this.generation = generation
    this.prepared = true
  }

  async query(query:string,keys:string[]) {
    const result = await this.request({op:'query',query,keys,generation:this.generation},5_000)
    const allowed = new Set(keys)
    const matches = new Map<string,MemoryCandidate>()
    if (!Array.isArray(result)) throw new Error('Invalid response')
    let rank = 0, distance = -Infinity
    for (const [key,candidate] of result) {
      if (!allowed.delete(key) || !candidate || !['both','exact','semantic'].includes(candidate.source) ||
          !Number.isSafeInteger(candidate.rank) || candidate.rank <= rank || candidate.rank > keys.length ||
          !Number.isFinite(candidate.distance) || candidate.distance < distance ||
          candidate.distance < -0.0001 || candidate.distance > 2.0001) throw new Error('Unverified result')
      rank = candidate.rank
      distance = candidate.distance
      matches.set(key,candidate)
    }
    return matches
  }

  async close() {
    if (this.closed) return
    let confirmed = false
    try {
      const counts = await this.request({op:'clear'}, 1500)
      confirmed = Array.isArray(counts) && counts.length === 2 && counts.every(n => n === 0)
      if (confirmed && this.child.connected) this.child.disconnect()
      else this.child.kill('SIGKILL')
    } catch { if (!this.closed) this.child.kill('SIGKILL') }
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 1200)
    let expiry:NodeJS.Timeout | undefined
    try {
      await Promise.race([this.exit, new Promise<never>((_,reject) => {
        expiry = setTimeout(() => reject(new Error('Unverified cleanup')), 4000)
      })])
    } finally { clearTimeout(kill); clearTimeout(expiry) }
    if (this.prepared && !confirmed) throw new Error('Missing memory cleanup receipt')
  }
}
