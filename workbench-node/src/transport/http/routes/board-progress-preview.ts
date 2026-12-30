import type { Work } from '../../../protocol/acceptance-board.js'
import { acceptanceMethod } from '../../../protocol/acceptance-criteria.js'
import type { EvidencePreview, ProjectCheck, ProjectReview } from '../../../protocol/board-progress.js'
import type { ReaderClause } from '../../../protocol/spec-reader.js'

type PreviewInput = {
  candidate?: { row: ProjectCheck; group: ProjectReview }
  missing?: string
  changed?: string
  issue?: string
}

// Only expose the minimum needed to choose a check. In particular a preview
// never contains a group revision usable by the review endpoint.
export function previewEvidence(task: Work, clause: ReaderClause, input: PreviewInput): EvidencePreview {
  const { revision } = task
  const method = acceptanceMethod(clause)
  const experience = method.kind === 'both' ? ' 仍需' + method.role + '体验。' : ''
  const verify = (reason: string): EvidencePreview => ({ revision, state: 'verify', reason: reason + experience })
  if (method.kind === 'unresolved') return verify('请先核对验收方式。')
  if (method.kind === 'human') return verify('由' + method.role + '体验，不能用实测代替。')
  if (input.missing) return verify(input.missing)
  const candidate = input.candidate
  if (candidate?.row.otherChanges) return verify(candidate.row.otherChanges + '请核实是否影响本条。')
  if (candidate && !candidate.row.needsRetest) {
    const { row, group } = candidate
    const prior = row.reusedFrom
    if (!row.verified?.runtime && group.operations.some(op => op.scope === '跨端联调' && op.checks.includes(row)))
      return verify('缺少运行原件，原版只能单独核对。')
    const deployment = row.deployment?.services.find(s => s.original)
    const note = deployment ? '服务提交已变，本接口的部署产物范围和契约相符。' :
      row.deployment ? '已核对部署实例与契约。' : row.verified?.runtime ? '已核对运行原件，未核实部署。' : ''
    return {
      revision, state: prior ? 'reuse' : 'current',
      reason: (note || (prior ? '上版原件与当前依据相符。' : '本版已有实测。')) + '结束后核对适用范围。' + experience,
      source: { number: prior?.number ?? task.number, version: prior?.version ?? task.scope!.version,
        record: row.record, file: group.source, at: row.at, original: deployment?.original ?? row.commits?.original,
        current: deployment?.head ?? row.commits?.current },
    }
  }
  if (input.changed || candidate?.row.needsRetest)
    return { revision, state: 'affected', reason: (input.changed ?? '已指定单独补验。') + experience }
  return verify(input.issue ?? '未找到适用的工程实测，请确认是否需要实测或补齐原件。')
}
