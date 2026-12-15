import { fragments, businessCondition, stripFencesAndComments } from '../../spec-governance/index.js'
import { sha256 } from '../../../protocol.js'

interface Clause {
  id: string
  rule: string
  line: number
  frRefs: string[]
  conditionDigest?: string
}
interface Accepted {
  clauses: Clause[]
  unavailable: string[]
}

function suggest(row: Clause, titles: Map<string, string>) {
  const rule = row.rule
  const experience =
    /人工签收|人(?:工|员)体验|本人签收|体验确认|由.{0,8}体验|顺手|直观|美观|舒适|易用性|手感|需人工验收/.test(rule)
  const observable =
    /(?:不[得能]|不能|拒绝|允许|不应|应当|返回|出现|保留|保存|新增|创建|删除|展示|显示|提示|点击|加载|选择|按钮|切换|输入|回焦|焦点|拦截|提交|通过|写入|更新|读取|一致|核对|验证|交接|包含|交付|等于|小于|大于|达到|失败|成功|上报|撤销|撤回|任务|继续|可见|可查|变更|恢复|完成|自动|暂停|重复|可用|禁用|生效|权限|联调|[<>≤≥=]|[0-9]%)/.test(
      rule,
    )
  const mode = experience ? (observable ? 'mixed' : 'experience') : observable ? 'objective' : 'unknown'
  const evidenceKind = /指定环境|部署到|生产环境|验收环境/.test(rule)
    ? 'environment'
    : /(?:真实|前后端|组合|跨仓|集成)联调|端到端|集成验证/.test(rule)
      ? 'integration'
      : 'actual'
  const group = row.frRefs[0] ?? 'implementation'
  return {
    ...row,
    group,
    groupTitle: titles.get(group) || (row.frRefs.length ? group : '实现与验收'),
    manual: experience,
    mode,
    uncertain: mode === 'unknown',
    evidenceKind,
    dependsOn: [] as string[],
  } as const
}

export function teamCatalog(text: string, scope: string, path: string, specDigest: string, partial?: Accepted) {
  const { parsed, parts } = fragments(text)
  const titles = new Map(parsed.frs.map((f) => [f.id, f.title]))
  const ambiguousItems = partial
    ? partial.unavailable
    : [...new Set(parsed.warnings.flatMap((w) => (w.kind === 'duplicateAc' && w.clauseId ? [w.clauseId] : [])))]
  const rows: Clause[] =
    partial?.clauses ??
    parsed.acs.map((ac) => ({
      id: ac.id,
      rule: ac.rawRowText,
      line: ac.line,
      frRefs: ac.frRefs,
    }))
  let kind: 'spec' | 'commission' = 'spec'
  const clauseProblems: string[] = []
  if (!rows.length && text.trim() && !partial && !/\b(?:AC-|AV-AC)\w+/i.test(text)) {
    // Only derive explicit deliverables. A title or an empty template is never a completion condition.
    const visible = stripFencesAndComments(text)
      .map((line) => line.raw)
      .join('\n')
    const section =
      /^(?:#{1,6})\s*(?:验收范围|交付条件|验收条件|完成条件|验收标准)\s*\r?\n([\s\S]*?)(?=^#{1,6}\s+|(?![\s\S]))/m.exec(
        visible,
      )
    const conditions = (section?.[1] ?? '')
      .trim()
      .split(/\r?\n(?=\s*(?:[-*+]|\d+[.)])\s+)/)
      .filter(
        (s) =>
          s.trim() && !/^(?:[-*+]\s*)?(?:\[[ x]\]\s*)?(?:待补充|待定|暂无|无|不适用|todo|tbd|[-—]+)[。.]?$/i.test(s.trim()),
      )
    if (!conditions.length) {
      const commission = [scope, ...visible.split(/\r?\n\s*\r?\n/)].find(
        (value) =>
          /查因|排查|调研|分析|调查/.test(value) &&
          /报告|结论/.test(value) &&
          /复现|交接|交付|原因|根因|包含/.test(value) &&
          !/仅示例|例如|不要求报告|无需报告/.test(value),
      )
      if (visible.trim() && commission) conditions.push(commission.trim())
    }
    if (conditions.length) {
      kind = 'commission'
      for (const rule of conditions)
        rows.push({
          id: 'deliver-' + sha256(rule).slice(0, 16),
          rule,
          line: text.slice(0, Math.max(0, text.indexOf(rule))).split('\n').length,
          frRefs: [],
        })
    }
  }
  if (!rows.length) clauseProblems.push('未能核实可验收条件。请核对来源和本轮明确委托，不能按空清单结案。')
  if (ambiguousItems.length)
    clauseProblems.push('以下条款有冲突或缺少原材料，请核对受影响范围：' + ambiguousItems.join('、'))
  if (rows.length > 200 || rows.some((r) => r.rule.length > 4000) || new Set(rows.map((r) => r.id)).size !== rows.length)
    clauseProblems.push('验收编号重复或超出每轮 200 项、每项 4000 字的范围。请按独立范围采用，不会截断。')
  const clauses = rows.map((row) =>
    suggest({ ...row, conditionDigest: row.conditionDigest ?? businessCondition(row, parts) }, titles),
  )
  const groups = new Set(clauses.map((c) => c.group))
  for (const row of clauses) {
    for (const match of row.rule.matchAll(/(?:依赖|前置|完成后依赖)[ ：:]*\b(FR-[A-Za-z0-9-]+)/g)) {
      if (groups.has(match[1]) && match[1] !== row.group && !row.dependsOn.includes(match[1])) row.dependsOn.push(match[1])
    }
  }
  if (groups.size > 80) clauseProblems.push('建议步骤超过本轮 80 步上限，请合并相关步骤。')
  return {
    clauses,
    scope,
    ambiguousItems,
    clauseProblems,
    coverage: {
      kind,
      source: kind === 'commission' ? scope : path,
      specDigest,
      required: clauses.map((c) => c.id),
      problems: clauseProblems,
    },
  }
}
