import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  listForgeRemotesForProject,
  normalizeExternalTargetRepo,
  normalizeForgeOrigin,
  readExternalForgeItem,
} from '../../team-forge/index.js'
import { identifier, sha256, WorkbenchError } from '../../../protocol.js'
import { newId, type ModelRow } from '../../../store.js'
import type { JobLedgerPort } from '../../../kernel/storage/job-ledger-repository.js'
import type { SpecGovernanceRepository } from '../infrastructure/spec-governance-repository.js'
import type { Workbench } from '../infrastructure/workbench.js'

const target = z.object({
  provider: z.enum(['github', 'gitlab']), host: z.string().min(1).max(2048), project: z.string().min(1).max(512),
  kind: z.enum(['issue', 'pullRequest', 'pipeline']), number: z.int().positive(),
  projectId: identifier.nullish(), specId: identifier.nullish(),
}).strict()
const refreshRequest = z.object({ id: identifier, requestId: identifier }).strict()

function fields(link: ModelRow) {
  return target.parse(Object.fromEntries(Object.keys(target.shape).flatMap(key =>
    key in link ? [[key, link[key]]] : [])))
}

export class LocalExternal {
  constructor(
    private readonly workbench: Workbench,
    private readonly jobLedger: Pick<JobLedgerPort, 'writeJobInTx'>,
    private readonly repo: SpecGovernanceRepository,
  ) {}

  list() {
    return this.repo.listExternalLinks().filter(row => !row.specId)
  }

  async remotes(projectId: string, signal: AbortSignal) {
    this.workbench.project(projectId)
    return listForgeRemotesForProject(this.workbench.store, projectId, signal, this.repo)
  }

  add(input: unknown) {
    const value = target.parse(input)
    const repo = normalizeExternalTargetRepo(value)
    const selected = { ...value, host: repo.origin, project: repo.slug,
      projectId: value.projectId ?? null, specId: value.specId ?? null }
    if (value.projectId) this.workbench.project(value.projectId)
    if (value.specId) throw new WorkbenchError('GONE', 'Spec 研发关联已停用。', 410)
    const matching = this.list().find(row => row.provider === selected.provider && normalizeForgeOrigin(String(row.host)) === selected.host &&
      (row.provider === 'github' ? String(row.project).toLowerCase() : row.project) === selected.project &&
      row.kind === selected.kind && row.number === selected.number &&
      (row.projectId ?? null) === selected.projectId && (row.specId ?? null) === selected.specId)
    if (matching) return matching
    const id = newId()
    return this.repo.saveExternalLink(id, { id, ...selected,
      status: 'unread', lastAttemptAt: null, lastSuccessAt: null, lastError: null, data: null })
  }

  async refresh(input: unknown, signal: AbortSignal) {
    const { id, requestId } = refreshRequest.parse(input)
    const { store } = this.workbench
    const link = this.repo.findExternalLink(id)
    if (!link || link.specId) throw new WorkbenchError('NOT_FOUND', '找不到可用的项目关联。', 404)
    const fingerprint = sha256(JSON.stringify(['externalRefresh', id]))
    const prior = store.mutationReceipt(requestId)
    if (prior) {
      if (prior.requestDigest !== fingerprint) throw new WorkbenchError('CONFLICT', '请求标识已用于不同操作。', 409)
      return prior.result
    }
    if (Date.now() - Date.parse(String(link.lastAttemptAt)) < 5000)
      throw new WorkbenchError('LOCKED', '请间隔 5 秒后再次读取。', 409)
    const value = fields(link)
    const started = new Date().toISOString()
    const { data, fault } = await readExternalForgeItem(value, signal)
    signal.throwIfAborted()
    return store.mutate(requestId, fingerprint, undefined, () => {
      const current = this.repo.findExternalLink(id)
      if (!current || !isDeepStrictEqual(current, link))
        throw new WorkbenchError('CONCURRENT_CHANGE', '研发关联在读取期间已变化，请重新读取。', 409)
      const finished = new Date().toISOString()
      const hideData = fault && ['authentication', 'permission', 'identityChanged', 'CONCURRENT_CHANGE',
        'invalidSource', 'missingTool'].includes(fault.code)
      const next = { ...link, lastAttemptAt: started, lastSuccessAt: data ? finished : hideData ? null : link.lastSuccessAt,
        lastError: fault?.message ?? null, data: hideData ? null : data ?? link.data,
        status: fault ? 'failed' : 'current' }
      const job = { id: newId(), kind: 'externalRefresh', title: '读取研发关联 #' + value.number,
        status: fault ? 'failed' : 'succeeded', requestId, roots: ['external/' + value.host + '/' + id],
        createdAt: started, updatedAt: finished, result: fault ? null : next, error: fault }
      this.repo.writeExternalLinkInTx(id, next)
      this.jobLedger.writeJobInTx(job.id, job)
      store.appendJobEvent(job.id, 'query', { id, provider: value.provider, host: value.host, project: value.project }, started)
      store.appendJobEvent(job.id, 'finished', { status: job.status, error: fault }, finished)
      return { changed: true, result: job }
    })
  }
}
