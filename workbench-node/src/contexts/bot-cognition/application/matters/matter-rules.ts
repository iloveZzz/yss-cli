import { matchesRuleReply, pendingRules } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import { conflict, log, uniqueId } from './matter-state.js'
import { implementationAreas } from './matter-spec.js'

/** A rule dispute holds just the affected projects and their review.
 * In particular it does not erase completed work or modify the signed AC. */
export function askRule(m: MatterRecord, at: string, text: string, checkId?: string) {
  const source = m.specSource
  if (!source || !m.plan) return false
  const opposite = [['隐藏','显示'],['隐藏','保留'],['关闭','开启'],['禁止','允许'],['启用','禁用']]
  const contradicts = source.acceptance.filter(ac => opposite.some(([a,b]) =>
    ac.expected.includes(a) && text.includes(b) || ac.expected.includes(b) && text.includes(a)))
  if (!checkId && !/冲突|矛盾|不一致|相反|改为|改成|变更|调整为|改回|改作/.test(text)) {
    if (!contradicts.length) return false
  }
  const candidates = source.acceptance.filter(c => c.id === checkId || (!checkId &&
    text.toLowerCase().split(/[^a-z0-9_-]/i).includes(c.id.toLowerCase())))
  const clause = candidates.length === 1 ? candidates[0] :
    !candidates.length && !checkId && !/AC-[\w-]+/i.test(text) && contradicts.length === 1 ? contradicts[0] :
    !checkId && source.acceptance.length === 1 ? source.acceptance[0] : undefined
  if (!clause) conflict('请指明有冲突的确认版验收编号，未更改原规则。')
  const existing = pendingRules(m).find(q => q.checkId === clause.id)
  if (existing) {
    if (text !== existing.supplement) conflict('此条款已有待答的规则问题，请先核对原问题。')
    return true
  }
  assertNoStructuredSecrets('matter-rule',text)
  const check = m.checks.find(c => c.id === clause.id && c.expected === clause.expected)
  if (!check) conflict('原条款和当前任务不一致，请重新核对。')
  const proof = m.evidence.find(e => e.id === check.evidenceId && !e.stale)
  const steps = m.plan.steps.filter(s => s.write)
  const owner = proof?.combination?.ownerProjectId
  const planned = m.preparation?.proposal?.document.acceptance.find(c => c.id === clause.id && c.expected === clause.expected)
  const areas = planned?.areas ?? implementationAreas([clause.expected])
  const impact = owner ? steps.filter(s => s.projectId === owner) : areas.length
    ? steps.filter(s => areas.some(a => a === s.role))
    : steps.filter(s => check.requiredSources?.names.includes(s.projectId) ||
      s.role === 'frontend' && /显示|隐藏/.test(clause.expected) ||
      s.role === 'backend' && /接口|响应/.test(clause.expected))
  const affected = [...new Set((impact.length ? impact : steps).map(s => s.projectId))]
  const question = { id:uniqueId(),checkId:clause.id,expected:clause.expected,supplement:text,affected,askedAt:at }
  if (m.ruleQuestion) (m.ruleQuestion.remaining ??= []).push(question)
  else m.ruleQuestion = question
  log(m,at,'ruleQuestion',clause.id + ' · 确认版要求「' + clause.expected + '」，补充说明「' + text + '」。等待决定。')
  return true
}

export function keepRule(m: MatterRecord, at: string, id: string, reason: string, requestId: string, operator?: string) {
  const questions = pendingRules(m)
  const q = questions.find(item => item.id === id)
  if (!q || !matchesRuleReply({ ...m, ruleQuestion: { ...q, remaining:undefined } },reason)) conflict('请核对原问题并明确是否保留确认版，未变更原条件或权限。')
  const check = m.checks.find(c => c.id === q.checkId && c.expected === q.expected)
  if (!check || !m.specSource || !operator) conflict('原条款或决定人无法核对。')
  ;(m.ruleDecisions ??= []).push({ questionId: q.id, checkId: q.checkId, sourceVersion: m.specSource.version,
    requestId, operator, at, answer: reason })
  const e = m.evidence.find(e => e.id === check.evidenceId)
  // A failed measurement remains the basis for a targeted repair. Only a
  // previous pass needs a fresh verification of the disputed clause.
  if (e?.passed && !e.stale) {
    e.stale = true
    check.status = 'returned'
    check.reason = '规则分歧已决定，请按确认版复验本条。'
  }
  const [first,...remaining] = questions.filter(item => item.id !== id)
  if (first) m.ruleQuestion = { ...first, remaining: remaining.length ? remaining : undefined }
  else delete m.ruleQuestion
  log(m,at,'keepRule',q.checkId + ' · ' + reason + '。保留原条款和授权范围，按原组合核对复验。')
}
