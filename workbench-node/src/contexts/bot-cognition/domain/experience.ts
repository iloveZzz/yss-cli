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

export function applicable(item:Experience, context:string) {
  const norm = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
  const text = norm(context)
  const contains = (condition:string) => {
    const word = norm(condition)
    let start = text.indexOf(word)
    while (start >= 0) {
      const end = start + word.length
      if (!(/[a-z0-9]$/.test(text.slice(0,start)) && /^[a-z0-9]/.test(word)) &&
          !(/[a-z0-9]$/.test(word) && /^[a-z0-9]/.test(text.slice(end))) &&
          !(/\d$/.test(word) && /^\.\d/.test(text.slice(end)))) return true
      start = text.indexOf(word,start+1)
    }
    return false
  }
  const parts = (s:string) => s.split(/[,，、;；\n]/).map(p=>p.trim()).filter(Boolean)
  const required = parts(item.conditions)
  if (/不适用|并非|不是|除了|排除|尚未确认|不确定/.test(text)) return false
  return required.length > 0 && required.every(contains) && !parts(item.exclusions ?? '').some(contains)
}
