import { checkPhoneDecision, conflictsWithPhoneRule, phoneRestriction } from '../../../../protocol/contracts/bot-handoff.js'
import { WorkbenchError } from '../../../../protocol.js'
import type { HandoffCoverage, HistoryItem } from './conversation-history.js'
import type { HandoffSixSections } from './handoff-runtime.js'
import { assertNoMemorySecrets, assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'

export interface PhoneChoice {
  maskedRound: number
  plainRound: number
  mask: string
  omit: string
}

const phone = /手机号|手机号码|电话号/
const plain = /明文|完整手机号|完整显示|不脱敏/

// Only offer a shortcut when both conflicting statements are attributable to
// current, visible user evidence. A model's suggestion alone cannot select a rule.
export function proposePhoneChoice(coverage: HandoffCoverage, items: HistoryItem[], decisions: string) {
  let mask: HistoryItem | undefined
  let raw: HistoryItem | undefined
  for (const item of items) {
    // Revisions supersede individual forms, not other user constraints
    // from the same round. decisionsByJob already excluded replaced forms.
    for (const line of [item.user, ...item.decisions].flatMap(s => s.split(/[。；\n]/))) {
      if (!phone.test(line) || line.includes('〔')) continue
      const restriction = phoneRestriction(line)
      if (restriction) {
        if (coverage.phoneRestriction !== 'omit') coverage.phoneRestriction = restriction
        mask = item
      } else if (plain.test(line) && !/不得|禁止|不允许|不能|不要|不显示|不导出|不可|无需|已废弃|不再/.test(line)) raw = item
    }
  }
  if (!mask || !raw) return
  const pair = coverage.sources.filter(s => s.id === mask?.id || s.id === raw?.id)
  // A conflict already recorded by a form can concern another field,
  // even when the very same rounds also disagree about phone numbers.
  const other = coverage.sources.some(s => s.conflict)
  for (const source of pair) source.conflict = true
  coverage.requiresReview = true
  if (coverage.phoneRestriction === 'omit' || phoneRestriction(decisions) === 'omit' || other || pair.length !== 2 || pair.some(s => s.kind === 'omitted' || s.suggestedRevision)) return
  const clauses = decisions.split(/(?<=[，。；\n])/u)
  // Keep unrelated decisions intact. Compound or ambiguous rules require manual review.
  const standalone = /^(?:第\s*\d+\s*轮用户答复\s*·\s*)?(?:手机号码?|电话号码?)(?:规则|处理方式)?(?:需|应|要|按|用|仅|必须|使用|为|：|:|仍|采用)*(?:脱敏|隐藏中间[四4]位|掩码|明文|完整显示|待核对|待确认|存在冲突|有冲突)[，。；]?$/u
  if (clauses.some(s => phone.test(s) && !standalone.test(s.trim()))) return
  const rest = clauses.filter(s => !phone.test(s)).join('').trim()
  if (/明文|脱敏|中间[四4]位|DEMO_SECRET/.test(rest)) return
  const prefix = rest && !/[。；]$/.test(rest) ? rest.replace(/[，,]$/, '') + '。' : rest
  if ([...prefix + '排除手机号处理，禁止导出或使用该字段。'].length > 2500) return
  coverage.phoneChoice = {
    maskedRound: mask.number, plainRound: raw.number,
    mask: prefix + '手机号隐藏中间四位。',
    omit: prefix + '排除手机号处理，禁止导出或使用该字段。',
  }
}

function invalid(message: string): never {
  throw new WorkbenchError('INVALID_INPUT', message, 400)
}

export function finishReview(
  coverage: HandoffCoverage | undefined, sections: HandoffSixSections, review: unknown, originalDecisions = '',
) {
  const input = review as { kind?: unknown; note?: unknown; remark?: unknown; phoneRule?: unknown } | null
  const choice = coverage?.phoneChoice
  const rule = input?.phoneRule
  if (choice) {
    if ((rule !== 'mask' && rule !== 'omit') || sections.confirmedDecisions !== choice[rule] ||
        input?.kind !== (rule === 'mask' ? 'resolved' : 'excluded') ||
        coverage.sources.some(s => s.conflict && s.number !== choice.maskedRound && s.number !== choice.plainRound))
      invalid('请核对手机号处理方案。')
  } else if (rule !== undefined) invalid('交接方案已变化，请重新核对。')
  if (input?.remark !== undefined && typeof input.remark !== 'string') invalid('请检查备注。')
  const remark = input?.remark?.trim() ?? ''
  const { rule: restriction, missing } = checkPhoneDecision(
    coverage?.phoneRestriction, originalDecisions, sections.confirmedDecisions,
  )
  if (missing) invalid('请在已确认决定中保留手机号保护规则。')
  if (conflictsWithPhoneRule(remark, restriction)) invalid('备注与手机号保护规则冲突。')
  if (typeof input?.note === 'string' && conflictsWithPhoneRule(input.note, restriction))
    invalid('处理结论与手机号保护规则冲突。')
  if ([sections.nextSteps, sections.goalAndStage, sections.pendingConstraints, sections.confirmedDecisions]
    .some(text => conflictsWithPhoneRule(text, restriction))) invalid('摘要与手机号保护规则冲突。')
  if (remark) {
    assertNoMemorySecrets('handoff-remark', remark)
    assertNoStructuredSecrets('handoff-remark', remark, '备注含疑似凭据，请移除。')
    sections.pendingConstraints += '\n交接备注：' + remark
    if ([...sections.pendingConstraints].length > 2500) invalid('备注与约束合计超过 2,500 字，请精简。')
  }
  if (Object.values(sections).some(s => /DEMO_SECRET|BEGIN [A-Z ]*PRIVATE KEY/i.test(s)))
    invalid('摘要或备注含疑似凭据，请移除。')
  return { remarkLength: remark.length, phoneRule: rule }
}
