import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { missing, publishPrivateFile, readLocal } from '../../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { isActiveFact, isActiveMemory, withPendingConflicts } from '../../domain/memory-policy.js'
import type { BotSearchQuery, BotSearchResponse } from './types.js'

const counts = () => ({ queries:0, hits:0, exact:0, semantic:0, clues:0, successes:0,
  fallbacks:0, attempts:0, candidates:0, selected:0, replies:0, cited:0, helpful:0, feedback:0 })
type Counts = ReturnType<typeof counts>
type Daily = { day:string, key:string, counts:Counts }
const fields = Object.keys(counts()) as (keyof Counts)[]
function day(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
type Ticket = { key:string, receipt:string, expires:number, voted:boolean, candidates:Set<string>, selected:Set<string> }
type Answer = { key:string, expires:number, complete?:boolean, citations:Map<string,string> }
const invalid = () => new WorkbenchError('CONFLICT','反馈已提交、已过期或范围已改变，请重新检索。',409)
const unavailable = () => new WorkbenchError('CONFLICT','本机汇总暂不可用，请检查存储空间和文件权限。',409)

// Only calendar-day counters go to disk. Query deduplication, voting and citation
// proofs are ephemeral, bounded, and contain no text or reconstructible identifiers.
export class Governance {
  private readonly path:string
  private readonly queries = new Map<string,Ticket>()
  private readonly answers = new Map<string,Answer>()
  private daily:Daily[] = []
  private failed = false
  private readonly timer:NodeJS.Timeout
  constructor(directory:string) {
    this.path = join(directory,'memory-metrics.json')
    try {
      const data:Daily[] = JSON.parse(readLocal(this.path,8*1024*1024,{privateFile:true}).toString())
      if (!Array.isArray(data) || data.some(v => !/^\d{4}-\d{2}-\d{2}$/.test(v.day) ||
          !/^[a-f0-9]{64}$/.test(v.key) || fields.some(f=> !Number.isSafeInteger(v.counts[f]) || v.counts[f]<0))) throw unavailable()
      this.daily = data.map(({day,key,counts}) => ({day,key,counts:Object.fromEntries(fields.map(f=>[f,counts[f]])) as Counts}))
      this.prune()
    } catch (err) { if (!missing(err)) this.failed = true }
    this.timer = setInterval(()=>this.prune(),60_000)
    this.timer.unref()
  }
  close() { clearInterval(this.timer); this.answers.clear(); this.queries.clear() }
  private prune() {
    const start = day(-29), end = day()
    for (const store of [this.queries,this.answers])
      for (const [k,v] of store) if (v.expires <= Date.now() || store.size > 2048) store.delete(k)
    const next = this.daily.filter(v => v.day >= start && v.day <= end)
    if (next.length !== this.daily.length) this.save(next)
  }
  private save(next:Daily[]) {
    if (this.failed) return
    try {
      publishPrivateFile(this.path,JSON.stringify(next))
      this.daily = next
    } catch { this.failed = true }
  }
  private add(key:string, delta:Partial<Counts>) {
    const today = day()
    const item = this.daily.find(row => row.key === key && row.day === today)
    const updated = {...(item?.counts ?? counts())}
    for (const k of fields) updated[k] += delta[k] ?? 0
    this.save([...this.daily.filter(d=>d!==item),{day:today,key,counts:updated}])
  }
  report(key:string) {
    this.prune()
    if (this.failed) throw unavailable()
    const days = this.daily.filter(d=>d.key === key).sort((a,b)=>b.day.localeCompare(a.day))
    const total = counts()
    for (const d of days) for (const k of fields) total[k] += d.counts[k]
    return {total,days:days.map(({day,counts})=>({day,...counts}))}
  }
  record(key:string, query:BotSearchQuery, result:BotSearchResponse) {
    const m = result.memoryTrace
    if (!m || result.denied || this.failed || !query.q.trim()) return
    this.prune()
    const id = sha256(JSON.stringify([key,query.roundKey,query.logicalId || randomUUID(),
      query.roundKey && query.logicalId ? undefined : query.q.trim(),query.type,query.experienceOnly,query.since,query.until]))
    let ticket = this.queries.get(id)
    if (!ticket) {
      if (query.offset) return
      ticket = {key,receipt:randomUUID(),expires:Date.now()+900_000,voted:false,candidates:new Set(result.toolCandidates),selected:new Set()}
      this.queries.set(id,ticket)
      const ok = m.state === 'used'
      const fallback = m.state === 'unavailable' || m.state === 'discarded'
      this.add(key,{queries:1,hits:Number((m.primary ?? 0)>0),exact:Number((m.literal ?? 0)>0),
        successes:Number(ok),semantic:Number(ok && m.additional),clues:Number(!!m.related),
        fallbacks:Number(fallback),attempts:Number(ok || fallback),candidates:ticket.candidates.size})
    } else if (result.toolCandidates) {
      // A retry may see a changed projection. Never count the same version twice.
      const before = ticket.candidates.size
      for (const version of result.toolCandidates) ticket.candidates.add(version)
      const added = ticket.candidates.size - before
      if (added) this.add(key,{candidates:added})
    }
    if (this.failed) return
    if (!query.roundKey) {
      if (!ticket.voted) result.feedbackId = ticket.receipt
      return
    }
    const round = sha256(query.roundKey)
    const page = new Set(result.hits.filter(hit=>hit.relevance === 'primary' &&
      hit.memoryMatch && hit.sourceVersion && result.toolCandidates?.has(hit.sourceVersion)).map(hit=>hit.sourceVersion))
    const q = ticket
    result.selectSource = (fingerprint:string) => {
      if (!page.has(fingerprint) || q.expires <= Date.now() || this.answers.get(round)?.complete) return
      const marker = '[依据 '+sha256(q.receipt+fingerprint).slice(0,12)+']'
      if (!q.selected.has(fingerprint)) {
        this.add(key,{selected:1})
        q.selected.add(fingerprint)
      }
      let answer = this.answers.get(round)
      if (!answer) this.answers.set(round,answer = {key,expires:Date.now()+6*3600_000,citations:new Map()})
      if (answer.key === key) answer.citations.set(marker,fingerprint)
      return marker
    }
  }
  hasRound(round:string) {
    const answer = this.answers.get(sha256(round))
    return !!answer && !answer.complete && answer.expires > Date.now()
  }
  complete(round:string, reply:string, current:(source:string,key:string)=>boolean) {
    const id = sha256(round), answer = this.answers.get(id)
    if (!answer || answer.complete || answer.expires <= Date.now()) return
    answer.complete = true
    const valid = [...answer.citations].filter(([,source])=>current(source,answer.key))
    answer.citations.clear()
    if (reply.trim() && valid.length) this.add(answer.key,{replies:1,cited:Number(valid.some(([marker]) => reply.includes(marker)))})
  }
  vote(key:string, receipt:string, helpful:boolean) {
    this.prune()
    const ticket = [...this.queries.values()].find(v=>v.receipt===receipt && v.key===key)
    if (!ticket || ticket.voted) throw invalid()
    this.add(key,{feedback:1,helpful:Number(helpful)})
    if (this.failed) throw unavailable()
    ticket.voted = true
    return {accepted:true}
  }
}

export function health(rows:Record<string,unknown>[], personal:boolean) {
  const result = {active:0,pending:0,conflict:0,expired:0,superseded:0,duplicates:0,unverified:0}
  const seen = new Set<string>()
  for (const item of personal ? withPendingConflicts(rows) : rows) {
    if (item.supersededBy || item.lifecycleStatus==='superseded') result.superseded++
    else if (item.archived || item.state === 'ignored') continue
    else if (item.reviewStatus==='recheck' || item.lifecycleStatus === 'conflict') result.conflict++
    else if (item.state==='candidate') result.pending++
    else if (item.lifecycleStatus==='expired' || Date.parse(String(item.validUntil)) <= Date.now()) result.expired++
    else if (personal ? isActiveMemory(item) : isActiveFact(item)) {
      result.active++
      const text = String(item.text).normalize('NFKC').toLowerCase().replace(/\s/g,'')
      if (seen.has(text)) result.duplicates++
      seen.add(text)
      if (!item.sourceExcerpt && !item.sourceConversationId && !(Array.isArray(item.sourceRefs) && item.sourceRefs.length)
        && !(item.experience as {evidence?:string})?.evidence) result.unverified++
    }
  }
  return result
}
