import { z } from 'zod'
import { historicalJob, terminalJobStatus } from './history.js'
import { identifier, sha256, WorkbenchError } from '../../protocol.js'
import type { WorkbenchStore } from '../../store.js'

const jobRecord = z.looseObject({
  id: identifier, title: z.string(), status: z.string(), roots: z.array(z.string()), updatedAt: z.string(),
  agentSpecId: z.string().nullish(),
  localProjectTask: z.looseObject({ projectId: z.string() }).nullish(),
  homeDismissedFor: z.string().nullish(),
})
type PreviewJob = z.infer<typeof jobRecord>
const projectFilter = z.object({ project: identifier.optional() }).strict()
const visibility = z.object({ expectedUpdatedAt: z.string().min(1), dismissed: z.boolean() }).strict()

function canDismiss(job: PreviewJob) {
  return job.status === 'failed' || job.status === 'recoveryRequired'
}

function priority(status: string) {
  switch (status) {
    case 'waitingInput': return 0
    case 'recoveryRequired': return 1
    case 'failed': return 3
    default: return 2
  }
}

function compare(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function scopedJobs(store: WorkbenchStore, projectId?: string) {
  const jobs = store.extensionRows('job').filter(historicalJob).map(job => {
    // Old maintenance receipts have no project roots. Read them in place
    // without rewriting the receipt or relaxing validation for project jobs.
    const local = job.kind === 'backup' || job.kind === 'restore' || job.kind === 'storageMaintenance'
    return jobRecord.parse(local && job.roots === undefined ? { ...job, roots: [] } : job)
  })
  if (projectId === undefined) return jobs
  const project = store.find('projects', projectId)
  if (!project?.active) return []
  const specIds = new Set(store.rows('specs').filter(spec => spec.projectId === projectId).map(spec => spec.id))
  const root = String(project.rootPath).normalize('NFD').toLowerCase()
  return jobs.filter(job => job.localProjectTask?.projectId === projectId || specIds.has(job.agentSpecId) ||
    job.roots.some(path => path.normalize('NFD').toLowerCase() === root))
}

function preview(jobs: PreviewJob[]) {
  const pending = jobs.filter(job => !terminalJobStatus(job.status) || (canDismiss(job) && job.homeDismissedFor !== job.updatedAt))
  const version = sha256(JSON.stringify(pending.map(job => [
    job.id, job.title, job.status, job.updatedAt, job.roots, job.agentSpecId, job.localProjectTask?.projectId,
  ])))
  pending.sort((left, right) =>
    priority(left.status) - priority(right.status) || compare(right.updatedAt, left.updatedAt) || compare(left.id, right.id))
  const items = pending.slice(0, 5).map(({ id, title, status, roots, updatedAt }) => ({ id, title, status, roots, updatedAt }))
  return { total: pending.length, items, version }
}

export function loadJobPreview(store: WorkbenchStore, query: unknown) {
  return preview(scopedJobs(store, projectFilter.parse(query).project))
}

export function setJobVisibility(store: WorkbenchStore, id: string, input: unknown, query: unknown) {
  const { expectedUpdatedAt, dismissed } = visibility.parse(input)
  const jobs = scopedJobs(store, projectFilter.parse(query).project)
  const job = jobs.find(item => item.id === id)
  if (!job) throw new WorkbenchError('NOT_FOUND', '执行记录不存在。', 404)
  if (!canDismiss(job) || job.updatedAt !== expectedUpdatedAt) {
    throw new WorkbenchError('CONFLICT', '执行状态已变化，请核对后重试。', 409)
  }
  const target = dismissed ? job.updatedAt : undefined
  if ((job.homeDismissedFor ?? undefined) !== target) {
    // Keep all fields of the persisted job, including its original local task binding.
    store.saveExtension('job', id, { ...job, homeDismissedFor: target })
    job.homeDismissedFor = target
  }
  return preview(jobs)
}
