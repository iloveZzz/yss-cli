import { localReader, readDecisionSource } from '../../../spec-governance/index.js'
import { excerpt, safeHistoryText } from '../handoff/conversation-history.js'
import type { RoundRuntimeContext } from './round-types.js'

export function mainSpecs(ctx: RoundRuntimeContext, projectId: string) {
  const seen = new Set<string>()
  return ctx.workbench.catalog().specs.filter((spec) => {
    const path = String(spec.sourcePath)
    if (
      spec.projectId !== projectId ||
      !spec.active ||
      seen.has(path) ||
      /(?:^|\/)(?:\.agents|\.claude|\.workbuddy|\.template-spec|prototypes|node_modules|tutorials?|examples?|templates?|教程|示例)(?:\/|$)/i.test(
        path,
      ) ||
      /-interaction\.md$/i.test(path)
    )
      return false
    seen.add(path)
    return true
  })
}

// Return only facts about the current, readable document in the authorized checkout.
// A missing or inaccessible source must not become zero requirements or a workflow status.
export function specificationFacts(ctx: RoundRuntimeContext, projectId: string, specId: string) {
  try {
    const spec = ctx.workbench.spec(specId)
    if (spec.projectId !== projectId || !spec.active) return
    const view = localReader(ctx.workbench, specId, new Set([projectId]), false)
    if (view.projectId !== projectId || view.text == null) return
    return {
      title: excerpt(safeHistoryText(view.title), 100),
      source: safeHistoryText(view.sourcePath ?? ''),
      version: view.version,
      requirements: view.frs.length,
      acceptanceCriteria: view.acs.length,
    }
  } catch { return }
}

// A text comparison can describe an edit. It cannot transfer a decision between versions.
export function changedRule(before: string, after: string, path: string) {
  const normalize = (s: string) => s.replace(/\r\n/g, '\n').replace(/\n$/, '')
  const a = normalize(before),
    b = normalize(after)
  if (a === b) return before === after ? '两版正文相同' : '仅换行差异'
  if (/\.md$/i.test(path) && !/\x60\x60\x60|~~~|<[^>]+>/.test(a + b)) {
    const headings = (s: string) => s.replace(/^(#{1,6}) +(?=\S)/gm, '# ')
    if (headings(a) === headings(b)) return '仅标题排版变化'
  }
  const left = a.split('\n'),
    right = b.split('\n')
  let start = 0,
    tail = 0
  while (start < Math.min(left.length, right.length) && left[start] === right[start]) start++
  while (tail < Math.min(left.length, right.length) - start && left.at(-tail - 1) === right.at(-tail - 1)) tail++
  return (
    '仅核对变化部分，第 ' +
    (start + 1) +
    ' 行起。原文 ' +
    excerpt(left.slice(start, left.length - tail).join('\n'), 360) +
    ' → 现文 ' +
    excerpt(right.slice(start, right.length - tail).join('\n'), 360)
  )
}

export function confirmationContext(ctx: RoundRuntimeContext, pid: string, prompt: string) {
  if (!ctx.specGovernance || !ctx.workbench || !/规格|原型|确认|需求|规则|spec|变更|修订|交付|验收/i.test(prompt)) return ''
  const project = ctx.workbench.project(pid)
  if (!project.active || (project.disposition ?? 'registered') !== 'registered') return ''
  const specs = mainSpecs(ctx, pid)
  const selected = specs.filter(spec =>
    (spec.sourcePath && prompt.includes(String(spec.sourcePath))) || (spec.id && prompt.includes(String(spec.id))),
  )
  const relevant = selected.length ? selected : specs.length === 1 ? specs :
    specs.filter(spec => spec.title && prompt.includes(String(spec.title)))
  if (!selected.length && relevant.length > 1) return ''
  const compare = /变更|修订|差异|对照|比较|改动/.test(prompt)
  const decisions = compare || /确认|决定|认可|授权/.test(prompt)
  const out: string[] = []
  for (const spec of relevant.slice(0, 3)) {
    const id = String(spec.id)
    const view = localReader(ctx.workbench, id, new Set([pid]), decisions)
    if (view.projectId !== pid || view.text == null || !view.version) continue
    out.push([view.title, view.sourcePath, '原文 ' + view.version].join(' · '))
    const records = view.evidence.filter(fact => fact.id.startsWith('decision:') || fact.id.startsWith('scope:'))
    for (const fact of records.slice(-3)) {
      out.push([fact.kind, fact.source, fact.actor, fact.at, fact.version, fact.observation, fact.limits]
        .filter(Boolean).join(' · '))
    }
    if (!compare) continue
    const previous = records.findLast(fact => fact.id.startsWith('decision:'))
    let original: ReturnType<typeof readDecisionSource>
    try {
      original = previous && readDecisionSource(ctx.workbench, id, previous.id)
    } catch { /* Do not substitute another version for an unavailable original. */ }
    if (original) {
      out.push('对照原件 ' + original.version + ' · ' + changedRule(original.text, view.text, String(spec.sourcePath)))
    } else {
      out.push('当前可查范围内没有可比对的原件。')
    }
  }
  if (!out.length) return ''
  out.unshift('仅限所列来源与版本。原决定仅适用于其明示范围，阅读或文本相近均不代表授权。')
  return excerpt(safeHistoryText(out.join('\n')), 3000)
}
