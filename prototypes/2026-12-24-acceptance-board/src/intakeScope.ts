import { active, digest, fr } from './model'

// pd-spec / mobile-mvp, git 93315c1. Only the two sampled rows can be verified offline.
export const prior = {
  revision: '93315c1',
  digest: 'aaf800c97d42',
  clauses: [
    { id: 'AC-MUI-19', line: 470, title: '提醒权限、冲突与回执', fr: ['FR-MUI-09', 'FR-MUI-11'] },
    {
      id: 'AC-MUI-33',
      line: 492,
      title: '跟进补建计划与按日查询',
      fr: ['FR-MUI-04', 'FR-MUI-08', 'FR-MUI-09'],
    },
  ],
}
export function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id) => b.includes(id))
}

export function inspectScope(message: string, selected: string[]) {
  const tokens = [...new Set(message.toUpperCase().match(/(?:AC|FR)-[A-Z0-9-]+/g) || [])]
  const ids = tokens.filter((id) => id.startsWith('AC-'))
  const requirements = tokens.filter((id) => id.startsWith('FR-'))
  const historical = /旧[版稿]|历史版|上一版|原版本|93315c1|aaf800c97d42/i.test(message)
  const revisions = message.toLowerCase().match(/\b(?:[a-f\d]{7,64}|v\d+(?:\.\d+)*)\b/g) ?? []
  const rows = historical ? prior.clauses : active
  const clauses = rows.filter((a) => ids.includes(a.id))
  const frs = [...new Set(clauses.flatMap((a) => a.fr))]
  const common = frs.filter((id) => clauses.every((a) => a.fr.includes(id)))
  const problem = () => {
    if (selected.length && (historical || !sameIds(selected, ids)))
      return '消息与已选的本版条款不一致。请修改消息，或取消后重新选择范围。'
    if (
      (historical || tokens.length) &&
      revisions.some((rev) => ![prior.revision, prior.digest, 'a9fce00', digest].includes(rev))
    )
      return '未载入指定版本的条款，请核对版本后再交办。'
    if (historical && /本版|新版|当前版|最新版|bb3de3586c87|a9fce00/i.test(message))
      return '消息涉及多个版本，请分别交办。'
    if (tokens.length && /(?:AC|FR)-(?![A-Z0-9]+-\d+\b)/i.test(message))
      return '有编号不完整，请核实全部条款后再交办。'
    if (/#50\b/.test(message) && (tokens.length || historical))
      return '请分别确认原任务和新条款范围，避免将复验并入 #50。'
    if (/跨仓同号|同号|(?:AC|FR)-MUI-\d+\s*[~～至、和或]\s*\d/i.test(message))
      return '请核实来源并逐项写出完整编号。'
    if (historical && !ids.length) return '请补充旧版的完整验收编号。'
    if (ids.length !== clauses.length)
      return historical
        ? '旧版样例仅有 19 和 33 的原文依据，其他条款暂无法核实。'
        : '包含无法核实或本期移出的条款，请先核对原文。'
    if (
      requirements.length > 1 ||
      requirements.some((id) => !fr[id] || (ids.length && !clauses.every((a) => a.fr.includes(id))))
    )
      return '请核实主需求及对应验收，不能按首个编号推断归属。'
    if (
      tokens.length &&
      !/交办|复验|核对|实现|验证|检查|修复|审查|补测|测试|排查|推进|开发|完成/.test(message)
    )
      return '仅提及编号。请说明要交付的目标。'
    if (!tokens.length && /AC-|FR-|规格|Spec/i.test(message)) return '请从需求进展选择准确条款后交办。'
    return ''
  }
  return { tokens, ids, historical, frs, common, explicit: requirements[0], error: problem() }
}
