import { fold, matchesTerm } from '../../../kernel/runtime/memory-chinese.js'
import { z } from 'zod'
import { assertNoMemorySecrets } from './bot-memory-security.js'

const field = (max:number) => z.string().trim().min(1).max(max)
export const experienceDraft = z.object({
  title: field(80), symptom: field(240), conditions: field(200), solution: field(500),
  cause: z.string().trim().max(180).optional(), exclusions: z.string().trim().max(180).optional(),
  result: field(240),
}).strict()
export const experienceSchema = experienceDraft.extend({
  evidence: z.string().trim().max(240).optional(), proof:z.enum(['manual','acceptance']).optional(),
})
export type Experience = z.infer<typeof experienceSchema>

// The reference is retained in YSS. Never project the receipt or raw diagnostic material.
export function experienceText(item:Experience) {
  for (const value of Object.values(item)) if (value) assertNoMemorySecrets('experience',value)
  return [item.title, '适用条件：'+item.conditions, item.exclusions && '不适用：'+item.exclusions,
    '现象：'+item.symptom, item.cause && '原因（待核实）：'+item.cause,
    '已验证解法：'+item.solution, '验证结果：'+item.result].filter(Boolean).join('\n')
}

/** Past environments and negated exclusions must not count as current evidence. */
export function experienceScope(item:Experience, context:string) {
  const norm = (s:string) => fold(s).replace(/\s+/g,' ').replace(/(node(?:\.js)?|python|jdk)\s*v?\s*(?=\d)/g,'$1 ').trim()
  const text = norm(context)
    .replace(/(?:从|由)[^，。；\n]{1,60}?(?:切换|升级|迁移|降级|换|改|更新)(?:到|至|为|成)/g,' ')
    .replace(/(?:过去|当时|之前|以前|曾经|原来|原先|此前|曾用|原为)[^。；\n]*?(?=现在|当前|目前|现为|已换|已改|[，。；\n]|$)/g,' ')
    .replace(/(?:node|python|jdk) [\d.]+\s*(?:→|->|升级到|改用|换成|切换到|升级至)/g,' ')
  const parts = (s:string) => s.split(/[,，、;；\n]/).map(norm).filter(Boolean)
  const required = parts(item.conditions)
  if (!required.length || parts(item.exclusions ?? '').some(word=>matchesTerm(text,word))) return 'excluded'
  if (/尚未确认|不确定|未明确|不清楚|待确认|未知/.test(text.split(/当前|现在|目前/).at(-1)!)) return 'unknown'
  for(const word of required) {
    const version=word.match(/^(node|python|jdk) (\d+(?:\.\d+)*)$/)
    if(version && Array.from(text.matchAll(/\b(node|python|jdk) (\d+(?:\.\d+)*)/g))
      .some(m=>m[1]===version[1] && m[2]!==version[2] && matchesTerm(text,m[0]))) return 'excluded'
    if(!matchesTerm(text,word)) return text.includes(word) ? 'excluded' : 'unknown'
  }
  return 'applicable'
}

export function applicable(item:Experience, context:string) {
  return experienceScope(item,context)==='applicable'
}
