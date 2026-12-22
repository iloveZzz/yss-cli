import { z } from 'zod'
import { opaqueId, WorkbenchError, sha256 } from '../../../../protocol.js'
import {
  handoffKeys,
  mergeHandoff,
  type HandoffConflicts,
  type HandoffInput,
} from '../../../../protocol/contracts/bot-handoff.js'
import type { ModelRow } from '../../../../store.js'
import { assertNoMemorySecrets, assertNoStructuredSecrets } from '../../domain/bot-memory-security.js'
import type { StoredHandoffDraft, HandoffSixSections } from './handoff-runtime.js'

export const EDIT = 'botHandoffEdit'
export const ATTEMPT = 'botHandoffAttempt'

export function separateRemark(sections: HandoffSixSections, length: unknown) {
  const mark = '\n交接备注：'
  const text = sections.pendingConstraints
  const at = typeof length === 'number' ? text.length - length - mark.length : -1
  if (length === 0 || (length === undefined && !text.includes(mark))) return { sections, remark: '', ambiguous: false }
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length <= 0 || at < 0 || !text.startsWith(mark, at))
    return { sections: { ...sections, pendingConstraints: '' }, remark: '', ambiguous: true }
  return {
    sections: { ...sections, pendingConstraints: text.slice(0, at) },
    remark: text.slice(at + mark.length),
    ambiguous: false,
  }
}

export function inheritedContent(conv: ModelRow) {
  const raw = conv.handoffSections as HandoffSixSections | undefined
  if (!raw || handoffKeys.some((key) => typeof raw[key] !== 'string')) return
  return separateRemark(raw, conv.handoffRemarkLength)
}

const text = z.string().max(16000)
const version = z.number().int().nonnegative()
export const saveSchema = z.object({
  saveId: opaqueId,
  expectedRevision: version,
  expectedEditRevision: version,
  sections: z.object({
    goalAndStage: text,
    confirmedDecisions: text,
    filesAndState: text,
    excludedAttempts: text,
    pendingConstraints: text,
    nextSteps: text,
  }),
  remark: text,
  note: text,
  rule: z.enum(['mask', 'omit']),
  outcome: z.enum(['resolved', 'excluded']),
  resolved: z
    .array(z.enum([...handoffKeys, 'remark', 'note', 'rule', 'outcome']))
    .max(10)
    .default([]),
})

export interface EditorRecord {
  id: string
  version: number
  changes: Partial<HandoffSixSections>
  remark: string
  note: string
  rule: 'mask' | 'omit'
  outcome: 'resolved' | 'excluded'
  conflicts: HandoffConflicts
  saveId?: string
  fingerprint?: string
}

export function editorInput(draft: StoredHandoffDraft, edit?: EditorRecord | null): HandoffInput {
  return {
    sections: { ...draft.sections, ...edit?.changes },
    remark: edit?.remark ?? '',
    note: edit?.note ?? '',
    rule: edit?.rule ?? 'mask',
    outcome: edit?.outcome ?? 'resolved',
  }
}

export function editRecord(
  draft: StoredHandoffDraft,
  prior: EditorRecord | null,
  input: HandoffInput,
  conflicts: HandoffConflicts,
  saveId?: string,
): EditorRecord {
  const changes: Partial<HandoffSixSections> = {}
  for (const key of handoffKeys) if (input.sections[key] !== draft.sections[key]) changes[key] = input.sections[key]
  const labels = ['目标', '决定', '文件状态', '已排除方案', '约束', '下一步', '备注', '处理结论']
  for (const [i, value] of [...handoffKeys.map((key) => input.sections[key]), input.remark, input.note].entries()) {
    const message = '「' + labels[i] + '」含疑似凭据，请移除后保存。'
    try {
      assertNoMemorySecrets('handoff-edit', value)
      assertNoStructuredSecrets('handoff-edit', value, message)
    } catch (error) {
      if (!(error instanceof WorkbenchError)) throw error
      throw new WorkbenchError('INVALID_INPUT', message, 400)
    }
    if (/DEMO_SECRET|BEGIN [A-Z ]*PRIVATE KEY/i.test(value)) throw new WorkbenchError('INVALID_INPUT', message, 400)
  }
  return {
    id: draft.id,
    version: (prior?.version ?? 0) + 1,
    changes,
    remark: input.remark,
    note: input.note,
    rule: input.rule,
    outcome: input.outcome,
    conflicts,
    saveId,
    fingerprint: saveId ? sha256(JSON.stringify(input)) : undefined,
  }
}

export function mergeEditor(before: StoredHandoffDraft, after: StoredHandoffDraft, edit: EditorRecord) {
  const merged = mergeHandoff(editorInput(before), editorInput(before, edit), editorInput(after))
  return editRecord(after, edit, merged.input, { ...edit.conflicts, ...merged.conflicts })
}

export function confirmationInput(draft: StoredHandoffDraft, edit: EditorRecord | null) {
  if (edit && Object.keys(edit.conflicts).length) throw new WorkbenchError('CONFLICT', '请先处理手稿冲突。', 409)
  const { sections, rule, outcome, note, remark } = editorInput(draft, edit)
  const choice = draft.coverage?.phoneChoice
  if (choice) {
    sections.confirmedDecisions = choice[rule]
    return { sections, review: { kind: rule === 'omit' ? 'excluded' : 'resolved', phoneRule: rule, remark } }
  }
  if (draft.coverage?.sources.some((s) => s.conflict)) {
    if (note.trim())
      sections.pendingConstraints =
        sections.pendingConstraints.trim() +
        '\n' +
        (outcome === 'excluded' ? '本次排除，不执行' : '核对后采用') +
        ' · ' +
        note.trim()
    return { sections, review: { kind: outcome, note: note.trim(), remark } }
  }
  return { sections, review: { kind: 'verified', remark } }
}
