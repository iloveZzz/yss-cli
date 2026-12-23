import { mergePage, type PageLedger } from '../../../../agent-runtime/index.js'
import { sha256 } from '../../../../../protocol.js'
import type { ModelRow } from '../../../../../store.js'
import type { BotContextReading } from '../../../../../protocol/contracts/bot-context-status.js'

const strings = (value: unknown): string[] => Array.isArray(value) && value.every(x => typeof x === 'string') ? value : []
const explorations = new Set(['read', 'list_files', 'search_files', 'read_skill', 'read_project_wiki',
  'git_diff', 'git_status', 'search_memory_and_history', 'home_workspace', 'channel_home',
  'retrieve', 'record_progress', 'compress', 'decompress', 'search_context', 'acp_status', 'acp_retrieve'])
export type Observation = 'new' | 'repeat' | 'wait' | 'unknown'
type Retrieval = { digest:string, total:number, start:number, end:number }
type Point = { tool:string, target:string, outcome:Observation, ended?:boolean, retrieval?:Retrieval, evidence?:string[], unchanged?:boolean }
export type Batch = { kind: Observation, signature: string, reason: string }

function fingerprint(tool: string, args: ModelRow) {
  const entries = Object.entries(args).sort(([a],[b]) => a.localeCompare(b))
  return sha256(JSON.stringify([tool, entries]))
}

export function completeBatch(input: ModelRow) {
  const expected = strings(input.expectedToolIds)
  const settled = strings(input.settledToolIds)
  const tools = strings(input.tools)
  const ids = new Set(settled)
  return input.batchKnown === true && expected.length > 0 && expected.length === tools.length &&
    expected.length === settled.length && ids.size === settled.length && new Set(expected).size === expected.length &&
    expected.every((id,i) => !!id && ids.has(id) && !!tools[i])
}

/** Only fully acknowledged batches advance the loop counter. Keep no raw tool results. */
export class BatchProgress {
  private points = new Map<string, Point>()
  private prior = new Set<string>()
  private failures = new Set<string>()
  private retrieved: PageLedger = new Map()
  private missing = false

  start(id: string | undefined, tool: string, args: ModelRow) {
    if (!id || this.points.has(id)) { this.missing = true; return }
    this.points.set(id, { tool, target:fingerprint(tool,args), outcome:'unknown' })
  }
  read(id: string | undefined, target: string, added: number) {
    const point = id && this.points.get(id)
    if (!point || point.ended || point.tool !== 'read' || !Number.isSafeInteger(added) || added < 0) return
    point.target = target
    point.outcome = added > 0 ? 'new' : 'repeat'
  }
  retrieve(id: string | undefined, range: Retrieval) {
    const point = id && this.points.get(id)
    if (point && point.tool === 'retrieve' && !point.ended) point.retrieval = range
  }
  note(id:string | undefined, evidence:string[]) {
    const point = id && this.points.get(id)
    if (point && point.tool === 'record_progress' && !point.ended) point.evidence = evidence
  }
  unchanged(id:string) {
    const point = this.points.get(id)
    if (point && !point.ended) point.unchanged = true
  }
  end(id: string | undefined, failed: boolean, resultDigest?: string) {
    const p = id && this.points.get(id)
    if (!p || p.ended) { this.missing = true; return }
    p.ended = true
    if (failed) {
      p.outcome = this.failures.has(p.target) ? 'repeat' : 'unknown'
      this.failures.add(p.target)
      return
    }
    this.failures.delete(p.target)
    if (p.retrieval) {
      const {digest,total,start,end} = p.retrieval
      const page = mergePage(this.retrieved.get(digest),digest,total,start,end)
      this.retrieved.set(digest,page.progress)
      p.target = digest
      p.outcome = page.newChars > 0 ? 'new' : 'repeat'
    } else if (/^ask_|^wait|^poll/.test(p.tool)) p.outcome = 'wait'
    else if (p.unchanged) p.outcome = 'repeat'
    else if (p.tool === 'record_progress') {
      // Rewording a note or generating a fresh location handle is not new evidence.
      const keys = p.evidence?.map(k=>'note:'+k) ?? []
      p.outcome = keys.some(k=>!this.prior.has(k)) ? 'new' : 'repeat'
      for (const k of keys) this.prior.add(k)
    } else if (p.outcome === 'unknown' && explorations.has(p.tool) && !['read','home_workspace'].includes(p.tool)) {
      if (resultDigest) p.target = sha256(p.target + resultDigest)
      p.outcome = this.prior.has(p.target) ? 'repeat' : 'new'
      this.prior.add(p.target)
    } else if (/^(?:write|edit|git_commit|git_push)$/.test(p.tool)) p.outcome = 'new'
  }
  settle(input: ModelRow): Batch {
    const expected = strings(input.expectedToolIds)
    const tools = strings(input.tools)
    const points = this.points
    this.points = new Map()
    const incomplete = this.missing || !completeBatch(input) || points.size !== expected.length ||
      expected.some((id,i) => !points.get(id)?.ended || points.get(id)?.tool !== tools[i])
    this.missing = false
    if (incomplete) return { kind:'unknown', signature:'', reason:'批次证据不完整' }
    const items = [...points.values()]
    const outcomes = new Set(items.map(p => p.outcome))
    const signature = sha256(JSON.stringify([...new Set(items.map(p => p.target))].sort()))
    const kind: Observation = outcomes.has('new') ? 'new' : outcomes.has('wait') ? 'wait' :
      outcomes.has('unknown') ? 'unknown' : 'repeat'
    return { kind, signature, reason: items.every(p => p.tool === 'read') ? '重复读取同版区间' : '重复探索或相同操作反复失败' }
  }
}

export type Pressure = 'normal' | 'reuse' | 'prepare' | 'compress' | 'focus' | 'short' | 'critical'
/** Request deltas are estimates. Never add the entire serialized history to a measured window. */
export function pressure(usage: BotContextReading | null, requestChars: number, previousChars: number, growth: number) {
  if (!usage?.size) return { level:'normal' as Pressure, room:null }
  const { size, used } = usage
  const ratio = used / size
  const output = Math.min(Math.ceil(size / 4), Math.max(1024, Math.ceil(size * 0.035)))
  const safety = Math.max(256, Math.ceil(size * 0.01))
  const newInput = previousChars > 0 ? Math.ceil(Math.max(0, requestChars - previousChars) / 2) : 0
  const room = size - used - output - safety - newInput
  // Tiny windows can still be legitimate. Never treat a character estimate as proof of overflow.
  const level: Pressure = ratio >= 0.95 ? 'critical' : ratio >= 0.90 ? 'short' : ratio >= 0.85 ? 'focus' :
    ratio >= 0.75 || room <= 0 ? 'compress' : ratio >= 0.65 || used + Math.max(0, growth) * 2 >= size * 0.8 ? 'prepare' :
    ratio >= 0.50 ? 'reuse' : 'normal'
  return { level, room }
}
