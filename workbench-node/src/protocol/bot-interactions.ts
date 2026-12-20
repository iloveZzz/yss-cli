import { z } from 'zod'

export const faces = {
  natural: '自然', focused: '专注', curious: '好奇', smile: '微笑',
  happy: '开心', excited: '兴奋', laugh: '大笑', proud: '得意',
  confused: '疑惑', surprised: '惊讶', alert: '警觉', shy: '害羞',
  sad: '沮丧', angry: '生气', afraid: '害怕', sleepy: '困倦',
}
export type Face = keyof typeof faces
export const faceSchema = z.enum(Object.keys(faces) as [Face, ...Face[]])
export const states = {
  idle: '空闲', thinking: '思考', running: '执行', waiting: '等待处理',
  notify: '新消息', failed: '失败', sleeping: '休眠',
}
export type InteractionState = keyof typeof states
export const styles = ['flat', 'plush'] as const
export type Style = typeof styles[number]
const options = {
  face: faceSchema,
  effect: z.enum(['auto', 'portrait', 'still']),
  strength: z.enum(['off', 'soft', 'normal']),
  follow: z.boolean(),
  minutes: z.number().int().min(0).max(120),
}
const partial = z.strictObject(options).partial()
export type Rule = z.infer<typeof partial>
export type Interactions = Record<Style, Record<InteractionState, Rule>>
const base = { strength: 'normal', effect: 'auto' } as const
const defaults: Record<InteractionState, Rule> = {
  idle: { face: 'natural', strength: 'normal', follow: true },
  thinking: { ...base, face: 'focused' },
  running: { strength: 'normal', face: 'focused' },
  waiting: { strength: 'normal', face: 'alert' },
  notify: { strength: 'normal' },
  failed: { ...base, face: 'sad' },
  sleeping: { strength: 'normal', minutes: 5 },
}
export const interactionDefaults: Interactions = { flat: defaults, plush: defaults }
export function faceOf(value: unknown): Face | undefined {
  return typeof value === 'string' && Object.hasOwn(faces, value) ? value as Face : undefined
}
const target = {
  style: z.enum(styles),
  state: z.enum(Object.keys(states) as [InteractionState, ...InteractionState[]]),
}
export const interactionChange = z.union([
  z.literal('reset'),
  z.strictObject({ ...target, reset: z.literal(true) }),
  z.strictObject({ ...target, patch: partial }).refine(({ state, patch }) =>
    Object.keys(patch).length > 0 && Object.keys(patch).every(k => Object.hasOwn(defaults[state], k))),
])
export function mergeInteractions(current: Interactions, change: z.infer<typeof interactionChange>): Interactions {
  if (change === 'reset') return interactionDefaults
  const { style, state } = change
  const rule = 'reset' in change ? defaults[state] : { ...current[style][state], ...change.patch }
  return { ...current, [style]: { ...current[style], [state]: rule } }
}

// Recover each option independently. Storage may predate some or all of these preferences.
export const storedInteractions = z.unknown().transform((raw): Interactions => {
  if (!raw || typeof raw !== 'object') return interactionDefaults
  const result = { ...interactionDefaults }
  for (const style of styles) {
    const rules = result[style] = { ...defaults }
    for (const state of Object.keys(states) as InteractionState[]) {
      const saved = (raw as Interactions)[style]?.[state]
      if (!saved || typeof saved !== 'object') continue
      const rule = rules[state] = { ...defaults[state] }
      for (const key of Object.keys(rule) as (keyof Rule)[]) {
        const value = options[key].safeParse(saved[key])
        if (value.success) Object.assign(rule, { [key]: value.data })
      }
    }
  }
  return result
})
