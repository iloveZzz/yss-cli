import type { ModelRow, WorkbenchStore } from '../../store.js'
import { terminalJobStatus } from './history.js'
import { extractJobProjectIds } from './local-recovery-disposal.js'
import { SPEC_GOVERNANCE_RECORD_KINDS } from './record-ownership.js'

function row(value: unknown): ModelRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ModelRow : {}
}

function* entries(store: WorkbenchStore, kind: string) {
  for (const { id, rawPayload } of store.extensionRowsRaw(kind))
    yield { id, value: row(JSON.parse(rawPayload)) }
}

const keyedBySpec = new Set(['currentLifecycleGoal', 'lifecycleSyncBinding', 'specMaterialReview',
  'personalSpecProgressAnalysis'])

function detachBindings(store: WorkbenchStore, project: ModelRow) {
  const projectId = project.id
  for (const { id, value } of entries(store, 'homeBinding')) {
    if (!Array.isArray(value.bindings)) continue
    const bindings = value.bindings.filter(item => row(item).projectId !== projectId)
    if (bindings.length !== value.bindings.length)
      store.writeExtension('homeBinding', id, { ...value, bindings, updatedAt: new Date().toISOString() })
  }
  for (const { id, value } of entries(store, 'botConversation')) {
    if (row(value.checkout).projectId !== projectId) continue
    store.writeExtension('botConversation', id, { ...value, checkout: null, version: Number(value.version ?? 0) + 1,
      unavailableProject: { id: projectId, name: project.name, reason: '工程登记已删除，请重新选择工程。' } })
  }
  const preferences = store.extensionById('mergeRequestSources', 'selection')
  if (Array.isArray(preferences?.selected)) {
    const selected = preferences.selected.filter(item => row(item).projectId !== projectId)
    if (selected.length !== preferences.selected.length)
      store.writeExtension('mergeRequestSources', 'selection', { ...preferences, selected,
        generation: Number(preferences.generation) + 1 })
  }
}

// Only the database is touched. A path may no longer exist or now point at a different checkout.
export function deleteProjectData(store: WorkbenchStore, project: ModelRow): boolean {
  const projectId = String(project.id)
  const specIds = new Set(store.rows('specs').filter(s => s.projectId === projectId).map(s => String(s.id)))
  const ownsSpec = (id: unknown) => typeof id === 'string' && specIds.has(id)
  const owned = (record: ModelRow) => record.specId ? ownsSpec(record.specId) : record.projectId === projectId
  const runIds = new Set<string>(), jobIds = new Set<string>(), externalRoots = new Set<string>()
  const records: Array<{ kind: string, id: string }> = []
  for (const { id, value } of entries(store, 'externalLink')) {
    const target = row(value.target)
    if (owned(target)) externalRoots.add('external/' + target.host + '/' + id)
  }
  for (const kind of ['agentRun', 'agentRound', 'agentReviewAttempt']) {
    for (const { id, value } of entries(store, kind)) {
      if (!ownsSpec(value.specId)) continue
      records.push({ kind, id })
      if (typeof value.id === 'string') runIds.add(value.id)
      if (typeof value.jobId === 'string') jobIds.add(value.jobId)
    }
  }
  const requests = new Set<string>()
  for (const { id, value: job } of entries(store, 'job')) {
    const spec = job.agentSpecId ?? job.specId ?? row(job.scope).specId
    const projects = extractJobProjectIds(job)
    const roots = Array.isArray(job.roots) ? job.roots : []
    // Bot conversations and multi-project operations have their own lifetimes.
    if (job.bot || job.kind === 'botRound' || (spec && !ownsSpec(spec)) ||
      (!spec && projects.some(pid => pid !== projectId))) {
      jobIds.delete(id)
      continue
    }
    if (!(ownsSpec(spec) || jobIds.has(id) || runIds.has(String(job.agentRunId)) ||
      projects.includes(projectId) ||
      (job.kind === 'engineering' && roots.length === 1 && roots[0] === project.rootPath) ||
      (job.kind === 'externalRefresh' && roots.length === 1 && externalRoots.has(roots[0])))) continue
    // Do not detach a running worker or erase unresolved recovery evidence.
    if (!terminalJobStatus(String(job.status)) || job.status === 'recoveryRequired') return false
    jobIds.add(id)
    if (typeof job.requestId === 'string') requests.add(job.requestId)
  }

  detachBindings(store, project)
  for (const kind of [...SPEC_GOVERNANCE_RECORD_KINDS, 'projectVerifiers', 'verifierCredential',
    'botProjectFact', 'botProjectFactJournal', 'mutationReceipt']) {
    if (['homeBinding', 'homeImport', 'uiPreference', 'privateSpecDiscussion', 'personalSpecPortfolioAnalysis'].includes(kind)) continue
    for (const { id, value } of entries(store, kind)) {
      const target = row(value.target)
      if (kind === 'externalLink' && target.projectId === projectId && target.specId && !ownsSpec(target.specId)) {
        store.writeExtension(kind, id, { ...value, target: { ...target, projectId: null } })
        continue
      }
      if (owned(value) || (keyedBySpec.has(kind) && ownsSpec(id)) ||
          (kind === 'projectVerifiers' && id === projectId) ||
          (kind === 'draft' && ownsSpec(String(value.targetId).split(':')[0])) ||
          (kind === 'externalLink' && owned(target)) || (kind === 'mutationReceipt' && owned(row(value.result))) ||
          [value.goal, value.basis, value.report, value.confirmation, value.value].some(item => ownsSpec(row(item).specId))) {
        records.push({ kind, id })
        if (kind === 'mutationReceipt') requests.add(id)
      }
    }
  }
  for (const { kind, id } of records) store.deleteExtensionInTx(kind, id)
  for (const id of jobIds) store.deleteExtensionInTx('job', id)
  store.commitEffectsInTx({ deleteJobEvents: [...jobIds] })
  for (const id of store.deleteProjectRegistration(projectId, specIds)) requests.add(id)
  for (const id of requests) {
    store.deleteExtensionInTx('requestAck', id)
    store.deleteExtensionInTx('jobRequest', id)
    store.writeExtension('deletedJobRequest', id, { deleted: true })
  }
  return true
}

// Resume after restart and job settlement. Re-read the intent inside the transaction so a restore wins.
export function resumeProjectDeletions(store: WorkbenchStore) {
  const pending = new Set<string>()
  const waiting = (project: ModelRow | null) => project?.deletionPending === true &&
    project.disposition === 'removed' && project.active === false
  for (const project of store.rows('projects')) if (waiting(project)) pending.add(String(project.id))
  let scheduled = false
  function schedule() {
    if (!pending.size || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      for (const id of [...pending]) {
        try {
          store.mutateExtension(() => {
            const project = store.find('projects', id)
            const changed = !!project && waiting(project) && deleteProjectData(store, project)
            return { changed, result: {} }
          })
        } catch (error) { console.error('待删除工程清理失败', error) }
      }
    })
  }
  store.onPostCommit(({ mutations }) => {
    for (const { kind, id, op } of mutations) {
      if (kind !== 'project') continue
      if (op === 'write' && waiting(store.find('projects', id))) pending.add(id)
      else pending.delete(id)
    }
    if (pending.size && mutations.some(m => {
      if (m.kind !== 'job') return false
      if (m.op === 'delete') return true
      const status = String(store.extensionById('job', m.id)?.status)
      return status !== 'recoveryRequired' && terminalJobStatus(status)
    })) schedule()
  })
  schedule()
}
