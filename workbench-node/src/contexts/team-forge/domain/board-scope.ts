import { consistentTitles, impactBasis } from './board-impact.js'
import { active, canReadDelivery, pending, type BoardContext } from './board-context.js'
import { recordedFinding, type PrecheckFinding, type Scope, type Work } from '../../../protocol/acceptance-board.js'
import { removed } from '../../../protocol/acceptance-criteria.js'
import { mentionedClauseIds, type ReaderClause, type SpecReader } from '../../../protocol/spec-reader.js'
import { conflict, fingerprint, inaccessible } from './team-protocol.js'

export const subset = (small: string[], big: string[]) => small.every((id) => big.includes(id))
export { removed }
function selection(view: SpecReader | undefined, clauses: string[], primary: string, inherited = false) {
  if (!view?.version || !view.text || (!clauses.length && !primary)) conflict('请核实原版规格和完整条款。')
  const one = (rows: ReaderClause[], id: string) => {
    const found = rows.filter((c) => c.id === id)
    if (found.length !== 1 || view.issues?.some((i) => i.clauseId === id)) conflict(id + ' 原文缺失或有冲突。')
    return found[0]
  }
  const acs = clauses.map((id) => one(view.acs, id))
  if (acs.some((c) => removed(c) || !c.frRefs?.length)) conflict('条款已移出或未核实对应需求。')
  const requirements = [...new Set(acs.length ? acs.flatMap((c) => c.frRefs!) : [primary])]
  // The group belongs to the parent, even when a subset only cites another FR.
  if (inherited && primary && !requirements.includes(primary)) requirements.push(primary)
  const frs = requirements.map((id) => one(view.frs, id))
  const common = requirements.filter((id) => acs.every((c) => c.frRefs!.includes(id)))
  const main = primary || (common.length === 1 ? common[0] : '')
  if (!inherited && !(common.length ? common : requirements).includes(main))
    conflict('请核对主需求归属及每条验收的对应需求。')
  return { view, text: view.text, version: view.version, requirements, main, selected: [...frs, ...acs] }
}

// A read-only reservation lookup needs the same validated clause and owners
// as a new binding. Only a persisted binding needs both source fingerprints.
export function deliveryClaim(ctx: BoardContext, spec: string, version: string, clause: string, primary: string) {
  const view = ctx.reader(spec, version)
  if (!spec || !version || view?.version !== version || view.specId !== spec) conflict('指定版本无法核实，请选择原件。')
  const clauses = [clause]
  selection(view, clauses, primary)
  return { spec, version, clauses, path: view.sourcePath ?? view.title }
}

function resolve(source: SpecReader | undefined, clauses: string[], primary: string, inherited = false): Scope {
  const { view, text, version, requirements, main, selected } = selection(source, clauses, primary, inherited)
  // New paired tables can contain historical IDs. Use the reader's exact
  // source lines for those rows, preserving previous fingerprints elsewhere.
  const paired = new Set(view.acs.filter(c =>
    c.headers?.[0] === '验收编号' && c.headers[1] === '对应需求' &&
    c.headers[2] === '前提与操作' && c.headers[3] === '可观察结果及不变项' &&
    c.headers[4] === '验收方式').map(c => c.line))
  // Exclude other numbered clauses, never common prose, dependencies or exclusions.
  const shared = text
    .split(/\r?\n/)
    .filter((line, i) => !paired.has(i + 1) && !/^\s*\|\s*[`*]*(?:AC|FR)-[A-Z0-9]+-\d+/.test(line))
    .map((line) => line.trim())
    .filter(Boolean)
  const basis = fingerprint([
    view.sourcePath,
    shared,
    selected.map((c) => [c.id, c.title, c.summary, c.cells, c.frRefs]),
  ])
  return {
    spec: view.specId,
    version,
    path: view.sourcePath ?? view.title,
    clauses,
    requirements,
    primary: main,
    basis,
    impactBasis: impactBasis(view, requirements, clauses),
    lines: selected.map(({ id, line, frRefs }) => ({ id, line, frRefs })),
  }
}
export function bind(
  ctx: BoardContext,
  input: Pick<Scope, 'spec' | 'version' | 'primary' | 'clauses'>,
  message: string,
  inherited = false,
) {
  const ids = mentionedClauseIds(message)
  if (!input.spec) {
    if (ids.length || input.version || input.primary || input.clauses.length || /规格|\bspec\b|旧版/i.test(message))
      conflict('涉及规格，请选择可核实的原件及版本。')
    return
  }
  const view = ctx.reader(input.spec, input.version)
  if (!input.version || view?.version !== input.version) conflict('指定版本无法核实，请选择原件。')
  if (/旧版|上版|历史版本/.test(message) && ctx.reader(input.spec)?.version === input.version)
    conflict('旧版有歧义，请核对版本和全部条款。')
  const scope = resolve(view, input.clauses, input.primary, inherited)
  if (
    !subset(ids, [...scope.clauses, ...scope.requirements]) ||
    ids.some((i) => i.startsWith('FR-') && i !== scope.primary) ||
    ids.some(
      (i) =>
        i.startsWith('FR-') && !scope.clauses.every((ac) => scope.lines.find((c) => c.id === ac)?.frRefs?.includes(i)),
    )
  )
    conflict('消息和所选条款不一致，请核实全部编号。')
  return scope
}
export const conditionsChanged = '条款、对应需求或共同条件变化，请重新核实范围'
export function impact(ctx: BoardContext, scope?: Scope) {
  if (!scope) return {}
  try {
    const view = ctx.reader(scope.spec)
    if (view?.version === scope.version) return {}
    const prior = ctx.reader(scope.spec, scope.version)
    const available = prior?.version === scope.version
    // The local reader is current-only. Compare its frozen, server-derived
    // projection without exposing or synthesizing a historical source.
    if (!available && (ctx.shared !== false || ctx.actor !== 'local' || !scope.impactBasis))
      return { blocked: '原版无法核实，暂停相关动作' }
    const inherited = scope.clauses.some(
      (id) => scope.lines.find((line) => line.id === id)?.frRefs?.includes(scope.primary) === false,
    )
    const current = resolve(view, scope.clauses, scope.primary, inherited)
    const original = available ? resolve(prior, scope.clauses, scope.primary, inherited) : scope
    if (original.basis !== scope.basis) return { blocked: '原版无法核实，暂停相关动作' }
    // A partially parsed paired table must not fall back to the old comparison,
    // which deliberately omits other rows and cannot prove sibling stability.
    const legacy = available && ![prior, view].some(v => v?.text && /^## 需求与验收\s*$/m.test(v.text))
    if (original.impactBasis ? original.impactBasis === current.impactBasis &&
        (!available || consistentTitles(prior, view!)) : legacy && current.basis === scope.basis)
      return available ? { comparison: '条款、映射和共同条件一致，沿用原版' } :
        { comparison: '条款、映射和共同条件一致，仅供对照', blocked: '原版无法回查，暂停相关动作' }
    return { blocked: conditionsChanged }
  } catch {
    return { blocked: '来源、条款或适用范围无法核实' }
  }
}

export function currentScope(ctx: BoardContext, t: Work) {
  if (!t.scope) return true
  try {
    const s = t.scope
    return ctx.reader(s.spec)?.version === s.version && bind(ctx, s, '', t.personal && !!t.parent)?.basis === s.basis
  } catch {
    return false
  }
}

export function precheckFinding(ctx: BoardContext, t: Work, a: PrecheckFinding) {
  const row = t.delivery?.find(d => d.version === a.version && d.run === a.run && d.clause === a.clause)
  if (ctx.shared || !row || !canReadDelivery(ctx, row)) inaccessible()
  if (t.dispatchRequest || active(t) || t.decisions.some(d => pending(d, ctx.now)) || !currentScope(ctx, t) ||
      t.scope?.version !== a.version || !t.scope.clauses.includes(a.clause) || !['blocked', 'failed', 'paused'].includes(row.status))
    conflict('验收范围或执行状态已变化，请重新核对该条款。')
  const previous = recordedFinding(t, row, a.observation)
  if (previous && !(previous === 'observation' && a.category === 'counterexample'))
    conflict('已记录相同的实测内容，无需重复保存。')
  return { clause: a.clause, version: a.version, run: a.run, category: a.category,
    observation: a.observation, projects: row.projects ?? t.projects }
}
