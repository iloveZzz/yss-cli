import { basename } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow, type WorkbenchStore } from '../../../store.js'
import { documentTitle } from '../domain/spec-governance-helpers.js'
import { listPendingLedgerEvents } from './spec-ledger.js'

export function assertRegistrationSettled(store: WorkbenchStore, specId: string) {
  const editing = ['nodeSpecEdit', 'specFileEdit'].some(kind =>
    store.extensionRows(kind, '$.specId', specId).some(row => row.status === 'recoveryRequired'))
  const proposal = store.extensionRows('specDshProposal', '$.basis.specId', specId)
    .some(row => ['generating', 'proposed', 'applying'].includes(String(row.status)))
  if (editing || proposal || listPendingLedgerEvents(store, specId).length)
    throw new WorkbenchError('LOCKED', '所选 Spec 有待处理的文件写入、修改建议或账本记录，请先完成核对。', 409)
}

export type RegistrationUpdate = { before: ModelRow, sourcePath: string, title: string, sourceRemoved?: boolean }

export function registrationKey(projectId: string, sourcePath: string) {
  return sha256(JSON.stringify([projectId, sourcePath.normalize('NFD').toLowerCase()]))
}

export function historyField(before: ModelRow | null, after: ModelRow) {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => before?.[key] !== value)
    .map(([key, value]) => [key, { before: before?.[key] ?? null, after: value }]))
}

export function newSpec(projectId: string, sourcePath: string, document: string, time: string) {
  const title = documentTitle(document) ?? basename(sourcePath)
  return {
    id: newId(), projectId, sourcePath, titleOrigin: 'document', title: title.slice(0, 200),
    active: true, createdAt: time, updatedAt: time,
  }
}

export function reconcileRegistrations(
  store: WorkbenchStore,
  projectId: string,
  root: string,
  updates: ReadonlyArray<RegistrationUpdate>,
  entries: ReadonlyArray<{ readonly sourcePath: string, readonly text: string }>,
): { readonly registeredCount: number, readonly specIds: string[] } {
  if (!entries.length && !updates.length) return { registeredCount: 0, specIds: [] }
  return store.mutateExtension(() => {
    const parent = store.find('projects', projectId)
    if (!parent || parent.rootPath !== root || parent.active !== true || (parent.disposition ?? 'registered') !== 'registered') {
      return { changed: false, result: { registeredCount: 0, specIds: [] } }
    }
    const existingKeys = new Set(
      store.rows('specs')
        .filter(spec => spec.projectId === projectId)
        .map(spec => String(spec.sourcePath).normalize('NFD').toLowerCase()),
    )
    const time = new Date().toISOString()
    const specIds: string[] = []
    for (const { before, sourcePath, title, sourceRemoved } of updates) {
      const id = String(before.id)
      if (!isDeepStrictEqual(store.find('specs', id), before) || (before.active !== true && before.sourceRemoved !== true) ||
          before.projectId !== projectId) throw new WorkbenchError('CONCURRENT_CHANGE', '规格登记已变化，请重新核对。', 409)
      const key = sourcePath.normalize('NFD').toLowerCase()
      if (before.sourcePath !== sourcePath &&
          (existingKeys.has(key) || store.hasExtension('specAutoExclusion', registrationKey(projectId, key))))
        throw new WorkbenchError('CONFLICT', '更名目标已登记或已解除关联。', 409)
      existingKeys.add(key)
      const after = { ...before, id, projectId, sourcePath, title, updatedAt: time,
        ...(sourceRemoved === undefined ? {} : { active: !sourceRemoved, sourceRemoved }) }
      store.saveSpec(after)
      store.appendHistory({ id: newId(), projectId, specId: id, taskId: null, lifecycleStage: null, at: time,
        changes: historyField(before, after) })
    }
    for (const entry of entries) {
      const key = entry.sourcePath.normalize('NFD').toLowerCase()
      if (existingKeys.has(key) || store.hasExtension('specAutoExclusion', registrationKey(projectId, key))) continue
      existingKeys.add(key)
      const record = newSpec(projectId, entry.sourcePath, entry.text, time)
      store.saveSpec(record)
      store.appendHistory({
        id: newId(),
        projectId,
        specId: record.id,
        taskId: null,
        lifecycleStage: null,
        at: time,
        changes: historyField(null, record),
      })
      specIds.push(record.id)
    }
    return {
      changed: specIds.length > 0 || updates.length > 0,
      result: { registeredCount: specIds.length, specIds },
    }
  })
}
