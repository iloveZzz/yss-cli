import type { EvidencePreview, Inspection } from '@yss/protocol/board-progress'
import { previewableSelf, type Work } from '@yss/protocol/acceptance-board'

export const previewLabels = {
  affected: '受影响',
  verify: '待核实',
  reuse: '可复用',
  current: '本版已有实测',
} satisfies Record<EvidencePreview['state'], string>

// Ignore late responses after assignment, scope or status changes.
export function currentPreview(task?: Work, item?: Inspection) {
  if (!task || !previewableSelf(task) || !item?.preview || item.action !== 'resume' || item.task !== task.id ||
      item.preview.revision !== task.revision || !task.scope?.clauses.includes(item.clause)) return
  return item.preview
}

export function readyPreview(task?: Work, item?: Inspection) {
  if (item?.recheck || item?.run) return false
  const preview = currentPreview(task, item)
  return preview?.state === 'current' || preview?.state === 'reuse'
}
