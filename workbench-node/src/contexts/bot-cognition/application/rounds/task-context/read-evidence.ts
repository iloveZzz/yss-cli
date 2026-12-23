import { sha256 } from '../../../../../protocol.js'

export type ReadProof = {
  path:string, digest:string, start:number, end:number, project?:string, toolCallId?:string, evidenceId?:string
}

export const readKey = (r: ReadProof) => sha256(JSON.stringify([r.project,r.path,r.digest]))

// Take a snapshot at dispatch. A later result with a recycled tool ID cannot prove visibility.
export function visibleReads(reads: ReadProof[], ids: string[] = []) {
  const wanted = new Set(ids)
  const visible = new Set<ReadProof>()
  for (const r of reads.slice().reverse()) {
    if (r.toolCallId && wanted.delete(r.toolCallId)) visible.add(r)
  }
  return visible
}

export function coversVisible(visible: Set<ReadProof>, input: ReadProof) {
  const matches = [...visible].filter(r => r.project === input.project && r.path === input.path &&
    r.digest === input.digest && r.start < input.end && r.end > input.start)
  let through = input.start
  for (const r of matches.sort((a,b) => a.start - b.start)) {
    if (r.start > through) break
    through = Math.max(through,r.end)
    if (through >= input.end) return true
  }
  return false
}

// Historical evidence is a lookup aid only. Merge adjacent ranges but keep gaps explicit.
// Reserve room for cited evidence and distinct files before filling with other recent ranges.
export function evidenceIndex(reads: ReadProof[], cited: Set<string>, limit = 16) {
  type Interval = { start:number, end:number, recent:number, evidenceIds:string[] }
  const groups = new Map<string, { file:Omit<ReadProof,'start'|'end'>, ranges:Interval[] }>()
  reads.forEach(({path,digest,project,start,end,toolCallId,evidenceId},recent) => {
    const key = readKey(reads[recent])
    const group = groups.get(key) ?? { file:{path,digest,project}, ranges:[] as Interval[] }
    const id = evidenceId ?? toolCallId
    group.ranges.push({start,end,recent,evidenceIds:id && cited.has(id) ? [id] : []})
    groups.set(key,group)
  })
  const all = []
  for (const {file,ranges} of groups.values()) {
    const merged: Interval[] = []
    for (const r of ranges.sort((a,b) => a.start - b.start)) {
      const last = merged.at(-1)
      if (!last || last.end < r.start) merged.push(r)
      else {
        last.end = Math.max(last.end,r.end)
        last.recent = Math.max(last.recent,r.recent)
        last.evidenceIds.push(...r.evidenceIds)
      }
    }
    merged.sort((a,b) => Number(!!b.evidenceIds.length) - Number(!!a.evidenceIds.length) || b.recent - a.recent)
    for (const [i,{start,end,recent,evidenceIds}] of merged.entries()) {
      const rank = evidenceIds.length ? 0 : i === 0 ? 1 : 2
      all.push({ rank, recent, value:{...file,start,end,...(evidenceIds.length ? {evidenceIds} : {})} })
    }
  }
  all.sort((a,b) => a.rank - b.rank || b.recent - a.recent)
  return { files:all.slice(0,limit).map(x => x.value), omittedRanges:Math.max(0,all.length-limit) }
}
