import { z } from 'zod'
import { digest, identifier, sha256, WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'

export const contentQuestion = z.object({
  id: identifier, title: z.string(), kind: z.enum(['research', 'decision']), impact: z.string(),
  recommendation: z.string(), blocking: z.boolean(), affectedScope: z.string(),
  status: z.enum(['open', 'resolved', 'deferred']),
  resolution: z.string().default(''), appliedDecisionId: z.string().nullish().transform(value => value ?? null),
})
const responseText = z.string().max(16_384)
export const questionAction = z.object({
  kind: z.literal('respondQuestion'), specId: identifier, questionId: identifier, questionDigest: digest,
  responseKind: z.enum(['answer', 'defer']), answer: responseText, reason: responseText, impact: responseText,
  excludedScope: responseText, reviewAt: z.string().max(10), reviewWhen: responseText,
  reviewUtcOffsetMinutes: z.int().min(-840).max(840).default(0),
}).strict()
type Question = z.infer<typeof contentQuestion>
type State = 'resolved' | 'open' | 'needsReview' | 'overdue' | 'pendingWriteback' | 'deferred' | 'responseUnverified'

function reviewDay(offset: number) {
  return new Date(Date.now() + offset * 60_000).toISOString().slice(0, 10)
}
function date(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const timestamp = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}
export function questionDigest(question: Question) {
  const { affectedScope, blocking, id, impact, kind, recommendation, title } = question
  return sha256(JSON.stringify({ affectedScope, blocking, id, impact, kind, recommendation, title }) + '\n')
}

function review(question: Question, digest: string, record: ModelRow): [State, string] | undefined {
  if (record.questionDigest !== digest) return ['needsReview', '问题内容已变化，原答复只适用于原问题版本。']
  if (record.kind !== 'defer') return
  const { excludedScope } = record
  if (typeof excludedScope !== 'string' || !excludedScope.trim() ||
      (!record.reviewAt && !String(record.reviewWhen ?? '').trim()))
    return ['needsReview', '原延期的排除范围或复查安排需要核对。']
  if (question.blocking && excludedScope.trim() !== question.affectedScope.trim())
    return ['needsReview', '原延期的排除范围未覆盖当前问题。']
  if (record.reviewAt) {
    const offset = record.reviewUtcOffsetMinutes
    if (typeof offset !== 'number' || !Number.isInteger(offset) || Math.abs(offset) > 840 || !date(String(record.reviewAt)))
      return ['needsReview', '原延期复查日期需要核对。']
    if (String(record.reviewAt) <= reviewDay(offset)) return ['overdue', '原延期已到复查日期。']
  }
  if (record.reviewWhen && question.status === 'open' && question.appliedDecisionId === record.id)
    return ['needsReview', '原规格已重新打开该条件延期。']
}

export function questionView(question: Question, responses: ModelRow[]) {
  const records = responses.filter(row => row.questionId === question.id).reverse()
  const digest = questionDigest(question)
  let state: State = question.kind === 'research' && question.status === 'resolved' && question.resolution.trim()
    ? 'resolved' : !records.length && question.status !== 'open' && question.appliedDecisionId && question.resolution.trim()
      ? 'responseUnverified' : 'open'
  let response: ModelRow | null = null
  const history = []
  for (const [index, record] of records.entries()) {
    const invalid = review(question, digest, record)
    if (index === 0) {
      if (invalid) {
        state = invalid[0]
      } else {
        const applied = question.appliedDecisionId === record.id && !!question.resolution.trim()
        state = applied && record.kind === 'answer' && question.status === 'resolved' ? 'resolved'
          : applied && record.kind === 'defer' && question.status === 'deferred' ? 'deferred' : 'pendingWriteback'
        response = record
        continue
      }
    }
    history.push({ response: record, reason: invalid?.[1] ?? '已有更新的个人答复，此记录供追溯。',
      sourceResolution: question.appliedDecisionId === record.id && question.resolution.trim() ? question.resolution : undefined })
  }
  return { question, digest, state, response, history }
}

const confirmationBlockers = {
  open: '待处理',
  needsReview: '原答复的适用性待复查',
  overdue: '延期已到复查日期',
  pendingWriteback: '答复待回写',
  responseUnverified: '原规格已有结论，答复记录待核对',
}

export function inspectQuestions(scope: string, questions: Question[], responses: ModelRow[]) {
  const views = questions.map(question => questionView(question, responses))
  const ids = new Set(questions.map(question => question.id))
  const removed = new Set(responses.map(response => String(response.questionId)).filter(id => !ids.has(id)))
  const blockers = Array.from(removed, id => `问题 ${id} 已从来源移除，须恢复并核对答复历史。`)
  const exclusions: string[] = []
  for (const { question, state, response } of views) {
    if (state === 'resolved') continue
    if (state === 'deferred') {
      exclusions.push(`；本次排除：${String(response?.excludedScope)}（${question.id}）`)
    } else {
      blockers.push(`${question.id}：${question.title}（${confirmationBlockers[state]}）`)
    }
  }
  return { questions: views, scope: scope + exclusions.join(''), blockers }
}

export function checkQuestionResponse(question: Question, action: z.infer<typeof questionAction>) {
  if (questionDigest(question) !== action.questionDigest)
    throw new WorkbenchError('CONCURRENT_CHANGE', '问题已变化，请核对新版后重新保存。', 409)
  if (action.responseKind === 'answer' && !action.answer.trim())
    throw new WorkbenchError('INVALID_INPUT', '请填写答复或补充内容。')
  if (action.responseKind !== 'defer') return
  if (!action.reason.trim() || !action.impact.trim() || !action.excludedScope.trim() ||
      (!action.reviewAt && !action.reviewWhen.trim()))
    throw new WorkbenchError('INVALID_INPUT', '延期须填写原因、影响、排除范围以及复查日期或条件。')
  if (question.blocking && action.excludedScope.trim() !== question.affectedScope.trim())
    throw new WorkbenchError('INVALID_INPUT', '关键问题延期须完整排除受影响范围。')
  if (action.reviewAt && (!date(action.reviewAt) || action.reviewAt <= reviewDay(action.reviewUtcOffsetMinutes)))
    throw new WorkbenchError('INVALID_INPUT', '复查日期须为晚于今天的 YYYY-MM-DD。')
}
