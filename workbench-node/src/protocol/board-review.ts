import { z } from 'zod'

// A valid JSON object has one colon per field outside strings. If parsing
// silently overwrote a key, the round trip has fewer fields, even for \u escapes.
export function parseBoardJson(text:string) {
  const value=JSON.parse(text)
  const fields=(s:string)=>s.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length
  if (fields(text)!==fields(JSON.stringify(value))) throw Error('验收记录含有重复字段。')
  return value
}

// Internal model output, never a client HTTP contract. The model only relates
// expectations to measured lines. All identifiers and evidence stay local.
function envelope(clauses:string[], lines:number[]) {
  const check=z.strictObject({index:z.number(),line:z.literal(lines),observation:z.string()})
  const row=z.strictObject({clause:z.enum(clauses),result:z.enum(['pass','fail','unverified']),
    reason:z.string(),checks:z.array(check)})
  return z.strictObject({reviews:z.array(row)})
}
export function reviewSchema(clauses:string[], lines:number[]) {
  const schema=z.toJSONSchema(envelope(clauses,lines),{target:'draft-7'})
  delete schema.$schema
  return schema
}

export function preparedRow(data:unknown,clauses:string[],lines:number[],clause:string) {
  if (!clauses.length || !lines.length || new Set(clauses).size!==clauses.length) return
  const rows=envelope(clauses,lines).safeParse(data).data?.reviews
  if (!rows || rows.length!==clauses.length || rows.some((r,i)=>r.clause!==clauses[i])) return
  const row=rows.find(r=>r.clause===clause)
  if (!row || row.checks.length>40) return
  if (row.result==='pass') {
    const disputed=/^(?:未通过|不通过|未核实|未验证|未能验证|证据不足|无法确认|无法验证|缺少证据|fail(?:ed)?\b|unverified\b)/i
    if ([row.reason,...row.checks.map(c=>c.observation)].some(s=>disputed.test(s.trim()))) return
    const claimed=new Set(row.checks.map(c=>c.line))
    if (rows.some(r=>r!==row && r.checks.some(c=>claimed.has(c.line)))) return
  }
  return {...row,checks:row.checks.map(c=>[c.index,c.line,c.observation])}
}
