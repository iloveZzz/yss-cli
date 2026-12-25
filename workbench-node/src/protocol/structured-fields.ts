import { z } from 'zod'

// Shared by the renderer, tool intake and answer handler. Conditions may only
// reference preceding controls, so visibility is decided in a single pass.
const id = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((key) => !(key in Object.prototype))
const label = z.string().trim().min(1).max(120)
const field = z.strictObject({
  id,
  label,
  type: z.enum(['text', 'textarea', 'select', 'date', 'multi', 'object']),
  required: z.boolean().optional(),
  placeholder: z.string().trim().max(200).optional(),
  options: z.array(label).max(20).optional(),
  defaultValue: z.string().max(1000).optional(),
  section: label.optional(),
  previousValue: z.string().max(1000).optional(),
  visibleWhen: z.strictObject({ field: id, equals: label }).optional(),
})
export type StructuredField = z.infer<typeof field>
export type FieldValues = Record<string, string | string[]>
export const structuredFields = z
  .array(field)
  .min(1)
  .max(6)
  .refine((fields) => {
    const previous = new Set<string>()
    for (const f of fields) {
      if (previous.has(f.id) || (f.visibleWhen && !previous.has(f.visibleWhen.field))) return false
      if (
        /(password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|bearer|credential|auth[_-]?code|密码|私钥|密钥|凭据|口令|令牌)/i.test(
          [f.id, f.label, f.section, f.placeholder].join(' '),
        )
      )
        return false
      if (
        ['select', 'multi', 'object'].includes(f.type) &&
        (!f.options?.length ||
          new Set(f.options).size !== f.options.length ||
          (f.defaultValue && !f.options.includes(f.defaultValue)))
      )
        return false
      previous.add(f.id)
    }
    return true
  }, '检查选项、重复字段、联动顺序及敏感字段')
export const initialValue = (f: StructuredField) =>
  f.type === 'multi' ? (f.defaultValue ? [f.defaultValue] : []) : (f.defaultValue ?? '')
export function applicableFields(fields: StructuredField[], values: Record<string, unknown>) {
  const seen = new Set<string>()
  return fields.filter((f) => {
    const rule = f.visibleWhen
    if (rule) {
      const value = values[rule.field]
      if (
        !seen.has(rule.field) ||
        (Array.isArray(value)
          ? !value.includes(rule.equals)
          : typeof value !== 'string' || value.trim() !== rule.equals)
      )
        return false
    }
    seen.add(f.id)
    return true
  })
}
export function checkFields(fields: StructuredField[], input: Record<string, unknown>) {
  const values: FieldValues = Object.create(null)
  const errors: Record<string, string> = Object.create(null)
  const parts: string[] = []
  for (const f of applicableFields(fields, input)) {
    const raw = Object.hasOwn(input, f.id) ? input[f.id] : undefined
    const many = f.type === 'multi'
    if (raw !== undefined && (many ? !Array.isArray(raw) : typeof raw !== 'string')) {
      errors[f.id] = '值的类型不匹配'
      continue
    }
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? [raw.trim()]
        : []
    if (!list.length) {
      if (f.required) errors[f.id] = '请填写' + f.label
      continue
    }
    if (
      list.some((v) => typeof v !== 'string' || v.length > 16384) ||
      new Set(list).size !== list.length ||
      (['select', 'object', 'multi'].includes(f.type) && list.some((v) => !f.options?.includes(v)))
    ) {
      errors[f.id] = '请核对' + f.label + '的取值'
      continue
    }
    if (f.type === 'date' && !z.iso.date().safeParse(list[0]).success) {
      errors[f.id] = '请选择有效日期'
      continue
    }
    values[f.id] = many ? [...list] : list[0]
    parts.push(f.label + '：' + list.join('、'))
  }
  return { values, errors, summary: parts.join('；') }
}
