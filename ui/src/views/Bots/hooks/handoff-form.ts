import { checkPhoneDecision, conflictsWithPhoneRule } from '@yss/protocol/contracts/bot-handoff'
import type { BotHandoffDraft, BotHandoffSections, HandoffReview } from '@/services/workbench-bots'

export const fields = [
  ['goalAndStage', '目标与阶段', '任务目标与当前阶段', '（待补充）'],
  ['confirmedDecisions', '已确认决定', '已确认的业务决策与口径', '（无）'],
  ['filesAndState', '文件与状态', '涉及文件路径与当前状态', '（无）'],
  ['excludedAttempts', '已排除方案', '已尝试并排除的方案及原因', '（无）'],
  ['pendingConstraints', '约束与未决项', '必须保留的未决约束与红线', '（无）'],
  ['nextSteps', '下一步', '推荐的下一步动作', '（待确认）'],
] as const

const size = (text: string) => [...text].length
// Count the exact text emitted by renderHandoffMarkdown, including separators.
function count(data: BotHandoffSections) {
  return size(fields.map(([key, , title, empty], i) => '### ' + (i + 1) + '. ' + title + '\n' + (data[key] || empty)).join('\n\n'))
}

const secret = /DEMO_SECRET|BEGIN [A-Z ]*PRIVATE KEY|(?:ghp_|sk-|glpat-|xox[baprs]-)[\w-]{12,}|AKIA[A-Z\d]{16}|(?:api[_-]?key|password|passwd|密码|token|secret)\s*[:=]\s*["']?[\w./+=-]{6,}|authorization:\s*(?:bearer|basic|token)\s+\S+/i
export type FieldId = keyof BotHandoffSections | 'remark' | 'resolution'

export function handoffForm(
  raw: BotHandoffSections, coverage: BotHandoffDraft['coverage'], remarkInput: string,
  rule: 'mask' | 'omit', outcome: 'resolved' | 'excluded', explanation: string, originalDecisions = '',
) {
  const sections = { ...raw }
  for (const [key] of fields) sections[key] = raw[key].trim()
  const choice = coverage?.phoneChoice
  const conflict = !choice && !!coverage?.sources.some(s => s.conflict)
  const remark = remarkInput.trim()
  const review: HandoffReview = { kind: 'verified' }
  if (remark) review.remark = remark
  if (choice) {
    sections.confirmedDecisions = choice[rule]
    review.kind = rule === 'omit' ? 'excluded' : 'resolved'
    review.phoneRule = rule
  } else if (conflict) {
    review.kind = outcome
    review.note = explanation.trim()
    if (review.note) sections.pendingConstraints += '\n' + (outcome === 'excluded' ? '本次排除，不执行' : '核对后采用') + ' · ' + review.note
  }
  // The server appends the remark once. Do not mutate the editable fifth field.
  const final = { ...sections }
  if (remark) final.pendingConstraints += '\n交接备注：' + remark
  const total = count(final)
  function validate(): { field: FieldId; text: string } | undefined {
    if (conflict && !review.note) return { field: 'resolution', text: '请写明最终决定或排除范围' }
    if (review.note && secret.test(review.note)) return { field: 'resolution', text: '处理结论含疑似凭据，请移除' }
    for (const [key, label] of fields) {
      const text = raw[key].trim()
      if (!text && key !== 'excludedAttempts' && !(choice && key === 'confirmedDecisions'))
        return { field: key, text: '请补充「' + label + '」' }
      if (size(final[key]) > 2500) {
        if (key === 'pendingConstraints' && size(sections[key]) <= 2500)
          return { field: 'remark', text: '备注与约束合计超过 2,500 字，请精简' }
        if (key === 'pendingConstraints' && size(text) <= 2500)
          return { field: 'resolution', text: '处理结论与约束合计超过 2,500 字' }
        return { field: key, text: '「' + label + '」超过 2,500 字' }
      }
      if (secret.test(sections[key])) return { field: key, text: '「' + label + '」含疑似凭据，请移除' }
    }
    if (secret.test(remark)) return { field: 'remark', text: '备注含疑似凭据，请移除' }
    const { rule: restriction, missing } = checkPhoneDecision(
      coverage?.phoneRestriction, originalDecisions, sections.confirmedDecisions,
    )
    if (missing) return { field: 'confirmedDecisions', text: '请在已确认决定中保留手机号保护规则' }
    if (conflictsWithPhoneRule(remark, restriction)) return { field: 'remark', text: '备注与手机号保护规则冲突' }
    if (review.note && conflictsWithPhoneRule(review.note, restriction))
      return { field: 'resolution', text: '处理结论与手机号保护规则冲突' }
    for (const key of ['nextSteps', 'goalAndStage', 'pendingConstraints', 'confirmedDecisions'] as const)
      if (conflictsWithPhoneRule(sections[key], restriction)) return { field: key, text: '摘要与手机号保护规则冲突' }
    if (total > 8000) {
      const longest = fields.map(([key]) => key).filter(key => !choice || key !== 'confirmedDecisions')
        .sort((a, b) => size(sections[b]) - size(sections[a]))[0]!
      return { field: remark && count(sections) <= 8000 ? 'remark' : longest, text: '摘要与备注合计超过 8,000 字，请精简' }
    }
  }
  return {
    sections, review, total, conflict, issue: validate(),
    label: choice ? (rule === 'mask' ? '脱敏并交接' : '排除并交接') : '完成交接',
  }
}
