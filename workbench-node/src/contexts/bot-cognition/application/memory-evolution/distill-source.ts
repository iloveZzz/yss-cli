import { historicalJob, recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { asDeliveryTask } from '../../../delivery-autonomy/index.js'
import { parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import { requireAnalysisHost } from './evolution-guard.js'
import { resolvePreferredZeroToolRuntime } from '../handoff/handoff-runtime.js'
import { conversationMaterial, documentMaterial, type DistillMaterial } from './distill-material.js'
import type { DistillServiceDeps, DistillTargetKind, MemoryEvolutionActor } from './types.js'

export interface DistillSource {
  allowPersonal: boolean
  allowProjectFact: boolean
  degradedPersonalOnly: boolean
  assistantId: string | null
  projectId: string | null
  sourceLabel: string
  material: DistillMaterial
}

function rows(value: unknown): ModelRow[] {
  return Array.isArray(value) ? value : []
}

function requireProject(deps: DistillServiceDeps, projectId: unknown, actor?: MemoryEvolutionActor): string {
  if (typeof projectId !== 'string' || deps.store.find('projects', projectId)?.active !== true)
    throw new WorkbenchError('CONFLICT', '提炼来源没有绑定有效工程。', 409)
  if (actor?.allowedProjectIds && !actor.allowedProjectIds.has(projectId))
    throw new WorkbenchError('FORBIDDEN', '无权读取该提炼来源。', 403)
  return projectId
}

function requireDocument(row: ModelRow | null) {
  if (!row || row.archived || row.deleted || row.invalidated || row.invalidatedNeedsFresh ||
      ['revoked', 'invalidated', 'archived', 'deleted'].includes(String(row.status)))
    throw new WorkbenchError('CONFLICT', '提炼来源已失效，请核对原件。', 409)
  return row
}

export function collectDistillSource(
  deps: DistillServiceDeps, targetKind: DistillTargetKind, targetId: string, actor?: MemoryEvolutionActor,
): DistillSource {
  if (actor?.delegatedBy) throw new WorkbenchError('FORBIDDEN', '受托账号不能发起记忆提炼。', 403)
  const id = opaqueId.parse(targetId)
  if (targetKind === 'conversation') {
    const conv = deps.directoryRepo.find('botConversation', id)
    if (!conv) throw new WorkbenchError('NOT_FOUND', '目标会话不存在。', 404)
    requireDocument(conv)
    if (deps.contextSync.isConversationInvalidated(id))
      throw new WorkbenchError('CONFLICT', '话题已失效，不能再从中提炼记忆。', 409)
    if (deps.getCallbacks().isConversationBusy?.(id))
      throw new WorkbenchError('CONFLICT', '会话正在运行或等待答复，请等待本轮结束。', 409)

    const catalog = deps.directoryRepo.find('botCatalog', 'main')
    const channel = rows(catalog?.channels).find(c => c.id === conv.ownerId)
    const owner = channel ?? rows(catalog?.assistants).find(a => a.id === conv.ownerId)
    if (!owner || owner.archived) throw new WorkbenchError('CONFLICT', '所属助手或频道不存在或已归档。', 409)
    const assistantId = channel ? null : String(owner.id)
    const options = assistantId ? parseBotAssistantOptions(deps.directoryRepo.find('botAssistantOptions', assistantId)) : null
    const pid = (conv.checkout as ModelRow | null)?.projectId
    const projectId = pid != null || channel ? requireProject(deps, pid, actor) : null
    if (!projectId && actor?.allowedProjectIds) throw new WorkbenchError('FORBIDDEN', '当前账号不可提炼未绑定工程的话题。', 403)
    const allowPersonal = options?.memoryEnabled === true
    const allowProjectFact = !!projectId && actor?.hasProjectReportPermission !== false
    if (!allowPersonal && !allowProjectFact) {
      if (projectId) throw new WorkbenchError('FORBIDDEN', '当前账号缺少工程报告权限，无法提炼项目事实。', 403)
      throw new WorkbenchError('CONFLICT', '个人记忆已暂停。', 409)
    }

    const jobs = deps.jobLedger.listJobsByConversationId(id).filter(historicalJob).map(recordedJob)
    if (jobs.some(job => !terminalJobStatus(String(job.status))))
      throw new WorkbenchError('CONFLICT', '会话仍有未结束轮次，请等待本轮结束。', 409)
    const receiver = resolvePreferredZeroToolRuntime(deps.runtimeLookup, { conversationId: id, assistantId })
    if (receiver?.host === 'mcode' && (channel || (conv.runtime as ModelRow | undefined)?.host !== 'mcode'))
      requireAnalysisHost(receiver, 'memory-distill', false)
    const material = conversationMaterial(deps, conv, jobs, projectId, assistantId, receiver)
    material.digest = sha256(JSON.stringify([material.digest, options?.revision, options?.memoryEnabled,
      owner.settings, conv.runtime, conv.permission, conv.updatedAt]))
    return { allowPersonal, allowProjectFact, degradedPersonalOnly: !!projectId && !allowProjectFact,
      assistantId, projectId, sourceLabel: channel ? '频道会话' : '单聊会话', material }
  }

  if (actor?.hasProjectReportPermission === false)
    throw new WorkbenchError('FORBIDDEN', '提炼项目事实需要工程报告权限。', 403)
  const common = { allowPersonal: false, allowProjectFact: true, degradedPersonalOnly: false, assistantId: null }
  if (targetKind === 'delivery') {
    const record = requireDocument(deps.findDelivery?.(id) ?? null)
    const task = asDeliveryTask(record)
    if (!task) throw new WorkbenchError('NOT_FOUND', '找不到目标 Spec 交付任务。', 404)
    const latest = task.scopes.at(-1)
    const projectId = requireProject(deps, latest?.implement.projectId, actor)
    const summary = [
      'Spec：' + task.source.title + ' (' + task.source.specId + ')',
      '交付目标：' + (latest?.draft.goal ?? ''),
      '预期交付物：' + (latest?.draft.deliverable ?? ''),
      ...task.receipts.filter(r => r.frozen?.revision === latest?.revision).map(r => (r.passed ? '[通过] ' : '[退回] ') + r.reason),
      ...task.reviews.filter(r => r.revision === latest?.revision).map(r => (r.clear ? '[核对清晰] ' : '[有疑问] ') + r.basis),
    ].join('\n')
    return { ...common, projectId, sourceLabel: 'Spec 交付',
      material: documentMaterial(targetKind, id, summary, [record.version, record.revision, record.updatedAt, task.status]) }
  }
  if (targetKind === 'cognitive_review') {
    const review = requireDocument(deps.directoryRepo.find('botCognitiveReview', id))
    const projectId = requireProject(deps, review.projectId, actor)
    const summary = [
      '复核模式：' + String(review.mode ?? '') + ' · 状态：' + String(review.status ?? ''),
      ...rows(review.consensus).map(c => [c.severity, c.title, c.evidence, c.suggestion].join(' · ')),
      ...rows(review.rounds).flatMap(rd => rows(rd.outputs).map(o => [o.perspective, o.summary].join(' · '))),
    ].join('\n')
    return { ...common, projectId, sourceLabel: '协同复核',
      material: documentMaterial(targetKind, id, summary, [review.version, review.revision, review.updatedAt]) }
  }
  const mandate = requireDocument(deps.findMandate?.(id) ?? null)
  const projectId = requireProject(deps, (mandate.implement as ModelRow)?.projectId, actor)
  const cycle = deps.findDeliveryCycle?.(id)
  if (cycle) requireDocument(cycle)
  const summary = [
    'Mandate v' + String(mandate.revisionNo ?? 1) + ' · Spec ' + String(mandate.specId ?? ''),
    ...rows(cycle?.subTurns).map(st => '第 ' + String(st.roundNo ?? '') + ' 轮总结：' + String(st.textExcerpt ?? '')),
  ].join('\n')
  return { ...common, projectId, sourceLabel: 'Mandate',
    material: documentMaterial(targetKind, id, summary, [mandate.version, mandate.revision, mandate.updatedAt,
      mandate.status, cycle?.revision, cycle?.updatedAt, cycle?.status]) }
}
