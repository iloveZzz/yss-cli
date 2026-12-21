import { z } from 'zod'

// The host supplies content, never code for actions or arbitrary component names.
const key = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/)
const label = z.string().trim().min(1).max(160)
const paragraph = z.string().trim().min(1).max(800)
const option = z.object({
  label, impact: paragraph.optional(), clause: label.optional(),
  previous: paragraph.optional(), rule: paragraph.optional(), acceptance: paragraph.optional(),
}).strict()
const question = z.object({
  id: key, prompt: paragraph, choices: z.array(option).max(8),
  recommend: label.optional(), reason: paragraph.optional(),
  when: z.object({ id: key, equals: label }).strict().optional(),
}).strict()
// Keep the exact bytes for preview and application. Whitespace, format marks
// and control characters alone cannot constitute a reviewable document.
const material = (max: number) => z.string().max(max).refine(
  text => !text.includes('\0') && /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(text),
  '预览材料为空或含空字符。请提交完整正文，不要用占位符。',
)
const interactionFields = z.object({
  key, purpose: z.enum(['clarify', 'trial', 'review']),
  questions: z.array(question).max(12).optional(),
  spec: material(48000).optional(),
  prototypeHtml: material(96000).optional(),
  guide: material(12000).optional(),
  conflicts: z.array(paragraph).max(16).optional(),
}).strict()
export const skillInteractionSchema = interactionFields.superRefine((v, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (v.purpose === 'clarify' && !v.questions?.length) error('澄清至少需要一个问题。')
  if (v.purpose === 'review' && !v.spec) error('评审须提供规格与验收正文。')
  if (v.purpose === 'trial' && !v.prototypeHtml) error('试验须提供离线原型。')
  if (v.purpose !== 'clarify' && v.questions?.length) error('澄清问题须单独提问。')
  if (v.purpose !== 'review' && !!v.prototypeHtml !== !!v.guide) error('原型和交互说明须成对提供。')
  const prior = new Map<string, Set<string>>()
  for (const q of v.questions ?? []) {
    const options = new Set(q.choices.map(o => o.label))
    if (q.id === 'prototype' || q.id in Object.prototype || prior.has(q.id) || options.size !== q.choices.length) error('题号或选项重复或不可用。')
    if (q.recommend && (!options.has(q.recommend) || !q.reason)) error('问题 ' + q.id + ' 的 recommend 必须逐字匹配一个 label，且需填写 reason。也可省略推荐。')
    if (q.when && !prior.get(q.when.id)?.has(q.when.equals)) error('前提只能引用前面问题的有效选项。')
    prior.set(q.id, options)
  }
})

// File references exist only at tool ingress. Stored cards always contain
// immutable text, never a path that would be reopened at confirmation time.
const file = z.strictObject({ path: z.string().trim().min(1).max(1024) })
export const skillInteractionFileInput = interactionFields.extend({
  spec: interactionFields.shape.spec.or(file),
  prototypeHtml: interactionFields.shape.prototypeHtml.or(file),
  guide: interactionFields.shape.guide.or(file),
})

// Recover only the tool's incomplete clarification envelope. Persisted cards
// and answers still use the strict schema. Never generate a choice or a reply.
const incompleteClarification = z.strictObject({
  cardType: z.literal('form'), title: z.string().trim().min(1).max(400), reason: z.string().optional(),
  interaction: z.strictObject({ key, purpose: z.literal('clarify'), questions: z.array(question).max(0).optional() }),
  multiSelect: z.literal(false).optional(),
  questions: z.array(question).min(1).max(12).optional(),
  options: z.array(z.strictObject({ label, description: paragraph.optional() })).max(8).optional(),
  fields: z.array(z.strictObject({
    id: key, label, type: z.enum(['text', 'textarea', 'select']), required: z.literal(true).optional(),
    options: z.array(label).max(8).optional(), placeholder: label.optional(),
  })).max(6).optional(),
})
export function recoverClarification(args: Record<string, unknown>) {
  const data = incompleteClarification.safeParse(args).data
  if (!data) return args
  const { questions, options = [], fields = [], interaction, ...form } = data
  if ([questions?.length, options.length, fields.length].filter(Boolean).length > 1) return args
  if (fields.some(f => (f.type === 'select') !== !!f.options?.length)) return args
  const items = questions ?? (fields.length ? fields.map(f => ({
    id: f.id, prompt: [f.label, f.placeholder].filter(Boolean).join(' · '),
    choices: (f.options ?? []).map(label => ({ label })),
  })) : [{
    id: 'Q1', prompt: form.title, choices: options.map(o => ({ label: o.label, impact: o.description })),
  }])
  return { ...form, interaction: { ...interaction, questions: items } }
}

export function skillInteractionToolSchema(allowFiles = false) {
  return {
    ...z.toJSONSchema(allowFiles ? skillInteractionFileInput : skillInteractionSchema, { target: 'draft-7' }),
    description: '技能提问或评审。仅用于 form，省略 fields。clarify 必填 interaction.questions，至少一题，含 id、prompt、choices，开放题用空数组。每题 choices 含 label 与影响，推荐时同时填写 recommend（逐字匹配 label）与 reason，或两者都省略，when 引用前题。review 提交预览，trial 试用。' +
      (allowFiles ? 'spec、prototypeHtml、guide 优先用 {"path":"本轮已完整读取或写入的工程相对路径"}，也可直接传完整原文。' : ''),
  }
}

export type SkillInteraction = z.infer<typeof skillInteractionSchema>
export const invalidPreviewNotice = '这张卡的预览材料无效，原答复不能作为内容确认。请用完整材料重新评审。'
export type SkillQuestion = z.infer<typeof question>
export type SkillValues = Record<string, string>
export type SkillAnswer = {
  cardId: string
  source: 'selection' | 'text' | 'recommendation' | 'review' | 'defer' | 'draft'
  answers: SkillValues
  text?: string
  next?: 'spec' | 'joint'
  confirmed?: ('spec' | 'prototype')[]
}

export function applicable(pack: SkillInteraction, values: SkillValues) {
  const active: SkillQuestion[] = []
  const reached = new Set<string>()
  for (const q of pack.questions ?? []) {
    if (q.when && (!reached.has(q.when.id) || values[q.when.id] !== q.when.equals)) continue
    reached.add(q.id)
    active.push(q)
  }
  return active
}

// Re-evaluate branches in question order, keeping existing answers where there is no recommendation.
export function recommendations(pack: SkillInteraction, existing: SkillValues = {}) {
  const out: SkillValues = {}
  for (const q of pack.questions ?? []) {
    if (q.when && out[q.when.id] !== q.when.equals) continue
    const value = q.recommend ?? existing[q.id]
    if (value) out[q.id] = value
  }
  return out
}

export function pruneAnswers(pack: SkillInteraction, answers: SkillValues) {
  const result: SkillValues = {}
  for (const q of applicable(pack, answers)) {
    const value = answers[q.id]?.trim()
    if (value) result[q.id] = value
  }
  return result
}

// Only a deliberate, whole message in the current answer box can adopt a group.
// No matching within quotes, material, code blocks or approval language.
export function adoption(text: string): 'all' | 'joint' | 'spec' | undefined {
  const match = /^(?:全部采用推荐|全部使用推荐|全部按推荐|按推荐继续|采纳推荐|采用全部推荐|全部采纳推荐)(?:[，, ]*(?:然后)?(输出\s*spec|生成规格和原型|生成规格与原型))?[。！!]?$/iu.exec(text.trim())
  return !match ? undefined : !match[1] ? 'all' : /spec/i.test(match[1]) ? 'spec' : 'joint'
}

const recommendRest = /^(其他|其余)按推荐$/
function answerParts(pack: SkillInteraction, raw: string) {
  // Only a real question ID starts another answer. "CSV, Excel 格式" is one value.
  const ids = new Set(pack.questions?.map(q => q.id))
  const separator = /[，,；;](?=[ \t]*(?:([a-z0-9_.-]+)[ \t：:=]|(?:其他|其余)按推荐(?=\s*(?:[，,；;\n]|$))))/giu
  return raw.trim().replace(/。$/, '')
    .replace(separator, (mark, id?: string) => !id || ids.has(id) ? '\n' : mark)
    .split('\n').map(part => part.trim())
}

export function usesRecommendations(pack: SkillInteraction, reply: Pick<SkillAnswer, 'source' | 'text'>) {
  return reply.source === 'recommendation' ||
    (reply.source === 'text' && answerParts(pack, reply.text ?? '').some(part => recommendRest.test(part)))
}

export function parseNumberedAnswer(pack: SkillInteraction, raw: string, context: SkillValues = {}) {
  const out: SkillValues = {}
  let rest = false
  for (const part of answerParts(pack, raw)) {
    if (recommendRest.test(part)) { rest = true; continue }
    const match = /^([a-z0-9_.-]+)(?:\s*[：:=]\s*|\s+)(.+)$/iu.exec(part)
    const q = pack.questions?.find(item => item.id === match?.[1])
    if (!q || !match || out[q.id]) return
    const value = match[2]!.trim()
    const selected = q.choices.find(o => o.label === value)
    const custom = /^自填[：:]\s*(.+)$/u.exec(value)?.[1]
    if (!selected && q.choices.length && !custom) return
    out[q.id] = selected?.label ?? custom ?? value
  }
  if (!Object.keys(out).length) return
  if (rest) for (const q of pack.questions ?? []) {
    if (!out[q.id] && q.recommend && (!q.when || (out[q.when.id] ?? context[q.when.id]) === q.when.equals)) out[q.id] = q.recommend
  }
  // Draft choices can unlock a follow-up, but only return answers present in this message.
  const active = pruneAnswers(pack, { ...context, ...out })
  if (Object.keys(out).every(id => active[id])) return out
}

export const skillAnswerLimit = 2000
export const skillAnswerSchema = z.object({
  cardId: z.string().min(1).max(64),
  source: z.enum(['selection','text','recommendation','review','defer','draft']),
  answers: z.record(key, z.string().trim().min(1).max(skillAnswerLimit)),
  text: z.string().trim().min(1).max(4000).optional(),
  next: z.enum(['spec','joint']).optional(),
  confirmed: z.array(z.enum(['spec','prototype'])).min(1).max(2).optional(),
}).strict()

export function validateSkillAnswer(pack: SkillInteraction, reply: SkillAnswer): string | undefined {
  const fields = Object.keys(reply.answers)
  if (reply.source === 'draft') {
    if (pack.purpose === 'clarify' || fields.length || reply.text || reply.confirmed || reply.next) return '只能保留当前话题材料。'
    return
  }
  if (reply.source === 'defer') {
    if (!reply.text || fields.length || reply.confirmed || reply.next) return '延期须说明原因与复查条件，不能同时采纳或确认。'
    return
  }
  if (pack.purpose !== 'clarify') {
    if (reply.source !== 'review' || fields.length || reply.next) return '请按当前版本单独评审。'
    if (reply.confirmed) {
      if (reply.text || pack.conflicts?.length || new Set(reply.confirmed).size !== reply.confirmed.length) return '请先解决分歧，再确认此版材料。'
      if ((reply.confirmed.includes('spec') && !pack.spec) || (reply.confirmed.includes('prototype') && !pack.prototypeHtml)) return '确认范围超出本次材料。'
    } else if (!reply.text) return '请填写具体意见。'
    return
  }
  if (reply.confirmed || reply.source === 'review') return '澄清不能代替内容确认。'
  const active = applicable(pack, reply.answers)
  if (active.length !== fields.length || active.some(q => !reply.answers[q.id])) return '请核对本轮适用的问题和缺项。'
  if (pack.conflicts?.length && usesRecommendations(pack, reply)) return '存在未决分歧，请核对原题后逐项提交。'
  if (reply.source === 'recommendation') {
    const intent = adoption(reply.text ?? '')
    if (!intent || (intent === 'all' ? undefined : intent) !== reply.next ||
        active.some(q => !q.recommend || q.recommend !== reply.answers[q.id])) return '本轮推荐不完整或已变化，请逐项核对。'
  } else if (reply.next) return '后续成稿须明确提出。'
  if (reply.source === 'text') {
    const parsed = parseNumberedAnswer(pack, reply.text ?? '')
    if (!parsed || active.some(q => parsed[q.id] !== reply.answers[q.id])) return '无法唯一对应文字答复，请逐题核对。'
  } else if (reply.source === 'selection' && reply.text) return '请将补充意见写入对应题目。'
}

export function skillSummary(pack: SkillInteraction, value: SkillAnswer) {
  if (value.source === 'draft') return '已保留话题草稿，内容待确认，尚未写入工程。'
  if (value.source === 'defer') return '已延期，未形成决定。' + value.text
  if (value.source === 'review') return value.confirmed
    ? '仅确认本版' + value.confirmed.map(p => p === 'spec' ? '规格与验收' : '原型与说明').join('、') + '，不授权工程写入。'
    : '修订意见（未确认）' + value.text
  return applicable(pack, value.answers).map(q => q.id + ' ' + q.prompt + ' → ' + value.answers[q.id]).join('\n')
    + (value.next ? '\n用户要求预览' + (value.next === 'joint' ? '规格与原型' : '规格') + '，未授权写入。' : '')
}

// A draft application is a complete, standalone user request. Paths are derived
// from one slug, never from model-supplied Markdown, HTML or attachment text.
export const skillTarget = /^[a-z0-9][a-z0-9_-]{0,95}$/i
export type SkillScope = '规格与验收' | '原型与说明' | '两项'
export function skillApplicationMessage(cardId: string, target: string, scope: SkillScope, projectId: string) {
  return '申请应用话题草稿（' + cardId + '）到工程（' + projectId + '）的主规格「' + target + '」，范围「' + scope +
    '」。请逐项展示差异，确认后写入' + (scope === '原型与说明' ? '' : '并登记主规格') + '。'
}
export function parseSkillApplication(text: string) {
  const match = /^申请应用话题草稿（([a-f0-9]{32})）到工程（([a-f0-9]{32})）的主规格「([^」]+)」，范围「(规格与验收|原型与说明|两项)」。请逐项展示差异，确认后写入(?:并登记主规格)?。$/u.exec(text.trim())
  if (!match || !skillTarget.test(match[3]!)) return
  const request = { cardId: match[1]!, projectId: match[2]!, target: match[3]!, scope: match[4] as SkillScope }
  if (text.trim() === skillApplicationMessage(request.cardId, request.target, request.scope, request.projectId)) return request
}
export function skillDestinations(target: string, scope: SkillScope) {
  const root = 'docs/spec/' + target + '/' + target
  return [
    ...(scope !== '原型与说明' ? [{ path: root + '-spec.md', part: 'spec' as const }] : []),
    ...(scope !== '规格与验收' ? [
      { path: root + '-interaction.md', part: 'guide' as const },
      { path: 'prototypes/' + target + '/dist/index.html', part: 'prototypeHtml' as const },
    ] : []),
  ]
}
