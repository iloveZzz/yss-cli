import type { MatterCommand } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import type { MatterContext } from './matter-selection.js'
import { conflict, denied, log, reject } from './matter-state.js'
import { assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'

import { coverage, merge, retainSources, validScope } from './matter-requirements.js'

export function sourceDecision(m: MatterRecord, ctx: MatterContext, cmd: Extract<MatterCommand,
  { action: 'requireSources' | 'proposeSource' | 'replaceSource' | 'keepSource' }>, at: string) {
  if (cmd.action === 'requireSources') {
    const c = m.checks.find(c => c.id === cmd.checkId)
    if (!c || m.sourceChange) conflict('请核对原验收项及待处理的来源变更。')
    if (cmd.files.some(f => !cmd.names.includes(f.projectId) || !validScope(f.path)) ||
        cmd.names.some(n => !ctx.projectIds?.includes(n) && !Object.hasOwn(m.versions, n))) denied('请选择可核对的工程或已登记的契约。')
    if (c.needsSources && new Set(cmd.names.filter(n => ctx.projectIds?.includes(n))).size < 2) reject('请明确参与联调的各工程。')
    retainSources(c, cmd)
    c.needsSources = false
    const e = m.evidence.find(e => e.id === c.evidenceId)
    if (e && coverage(c, { names: e.dependsOn, files: e.files ?? [] })) {
      e.stale = true
      c.status = 'stale'
      c.reason = '已补充必需来源，请按当前条件复验。'
    }
    log(m, at, cmd.action, '明确「' + c.expected + '」的必需来源：' + c.requiredSources!.names.join('、'))
    return
  }
  if (m.deliveries.length || m.deliveryAmbiguous) conflict('正式交付需在原流程核对来源。')
  if (cmd.action === 'proposeSource') {
    if (m.sourceChange) conflict('已有待核对的来源变更。')
    const { from, to, proof, reason, files } = cmd
    assertNoStructuredSecrets('matter-source', JSON.stringify(cmd))
    const checkIds = m.checks.filter(c => c.requiredSources?.names.includes(from)).map(c => c.id)
    if (!checkIds.length || from === to || !ctx.projectIds?.includes(to) ||
        files.some(f => f.projectId !== to || !validScope(f.path)) || !ctx.evidencePins?.[proof]) {
      reject('请提供原必需工程、不同的可读接手工程、对应文件和可核实的交接原件。')
    }
    m.sourceChange = { from, to, proof, reason, files, checkIds, proposedAt: at }
    ;(m.pins ??= {})['move:' + at] = ctx.evidencePins
    log(m, at, cmd.action, '提出来源迁移 ' + from + ' → ' + to + '，待本机确认。')
    return
  }
  const proposal = m.sourceChange
  if (!proposal) conflict('没有待确认的来源迁移。')
  const { from, to, files, proof, reason, checkIds, proposedAt } = proposal
  if (cmd.action === 'replaceSource') {
    if (!ctx.projectIds?.includes(to) || !ctx.evidencePins?.[proof] ||
        m.pins?.['move:' + proposedAt]?.[proof] !== ctx.evidencePins[proof]) conflict('交接依据已变化，请保留原来源并重新核对。')
    const affected = m.checks.filter(c => c.requiredSources?.names.includes(from))
    if (affected.length !== checkIds.length || affected.some(c => !checkIds.includes(c.id))) {
      conflict('受影响条件有变化，请保留原来源并重新提出迁移。')
    }
    for (const c of affected) {
      const old = c.requiredSources!
      c.requiredSources = merge({ names: old.names.filter(n => n !== from), files: old.files.filter(f => f.projectId !== from) },
        { names: [to], files })
      const e = m.evidence.find(v => v.id === c.evidenceId)
      if (e) e.stale = true
      c.status = 'stale'
      c.reason = from + ' → ' + to + '，请按接手工程重新实测。'
    }
    // Retire upstream edges together with their old labels. Fresh label proof is mandatory.
    for (const [name, deps] of Object.entries(m.versionDependencies)) {
      if (!deps.includes(from)) continue
      if (name === to || m.versionDependencies[to]?.length) conflict('新来源存在上游依赖，请先核对并解除循环。')
      m.versionDependencies[name] = [...new Set(deps.map(d => d === from ? to : d))]
      m.verifiedLabels = m.verifiedLabels?.filter(v => v.name !== name)
    }
  }
  log(m, at, cmd.action, (ctx.principal ?? '本机授权用户') + (cmd.action === 'replaceSource' ? '确认迁移 ' : '保留原来源，未采用 ') +
    from + ' → ' + to + '。' + reason + '。依据 ' + proof + '。涉及 ' + checkIds.join('、'))
  m.sourceChange = undefined
}
