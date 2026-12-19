import { sha256 } from '../../../../protocol.js'
import { currentScope, type StoredDeliveryTask } from '../bot-delivery-types.js'
import { loadDeliveryJob, loadDeliveryTask, type DeliveryRuntimeContext } from './delivery-helpers.js'
import { prepareDeliveryRound, automaticEdit } from './delivery-round-prepare.js'

// Only resume an explicitly launched, settled inspection. Reading a task or
// restoring an old preview must never dispatch a job.
export function deliveryFollowup(ctx: DeliveryRuntimeContext, task: StoredDeliveryTask, jobId: string) {
  const scope = currentScope(task)
  const attempt = task.attempts.at(-1)
  const frozen = task.freezes.at(-1)
  if (!attempt || attempt.jobId !== jobId || !attempt.settledLocallyAt || attempt.stopRequested ||
      attempt.withdrawn || attempt.revision !== scope.revision || attempt.projectFactsInvalidated ||
      task.status !== 'review' || task.trash || !frozen?.digest || frozen.revision !== scope.revision ||
      frozen.id !== attempt.frozenId || attempt.input.role !== 'implement' || !attempt.input.inspect?.length ||
      !attempt.checks?.length || loadDeliveryJob(ctx,jobId)?.status !== 'completed' ||
      ctx.isMandateOccupied(task.id) || ctx.canceling.has(task.id) || ctx.accepting.has(task.id)) return
  const items = attempt.input.inspect
  const outcomes = task.evidences.filter(e => e.frozenId === frozen.id && e.input.jobId === jobId &&
    e.revision === scope.revision && e.input.kind === 'actual' && items.includes(e.input.itemId) &&
    e.credentialId && attempt.checks?.some(c => c.credentialId === e.credentialId))
  const failed = outcomes.filter(e => e.input.outcome === 'failed')
  if (!failed.length) {
    const measured = ctx.deliveryRepo.forBot(task.id)?.measuredItems
    if (!scope.review || scope.review.assistantId === scope.implement.assistantId ||
        !attempt.checks.every(c=>c.status === 'passed') || !Array.isArray(measured) ||
        !scope.items.every(item => measured.includes(item.id))) return
    return { role:'review' as const, edit:false, note:'独立核对本次冻结版本并报告遗漏和风险。不得代签。' }
  }
  if (!attempt.input.edit || !automaticEdit(ctx,scope)) return
  const ids = [...new Set(failed.map(e=>e.input.itemId))]
  const earlier = task.attempts.filter(a=>a.revision === scope.revision && a.input.edit && a.input.inspect)
  if (earlier.length >= 4 || failed.every(e => task.evidences.some(old =>
    old.input.jobId === earlier.at(-2)?.jobId && old.credentialId && old.input.itemId === e.input.itemId &&
    old.input.outcome === 'failed' && old.input.environment === e.input.environment &&
    old.input.method === e.input.method && old.input.observation === e.input.observation))) return
  // A new freeze cannot inherit the previous version's green checks.
  return { role:'implement' as const, edit:true, inspect:items,
    note:'仅修复原任务中实测失败的条目 ' + JSON.stringify(ids) + '，按原步骤复验。不得改动验收条件或验证命令。' }
}

export async function advanceDelivery(ctx: DeliveryRuntimeContext, id: string, jobId: string,
  dispatch: (requestId:string, previewDigest:string, edit:boolean)=>Promise<unknown>) {
  if (ctx.isClosing()) return
  const task = loadDeliveryTask(ctx,id)
  const next = deliveryFollowup(ctx,task,jobId)
  if (!next) return
  const key = sha256(JSON.stringify([id,jobId,next.role])).slice(0,32)
  if (task.attempts.some(a=>a.requestId === key)) return
  const preview = await prepareDeliveryRound(ctx,task,key,{...next,includeSpec:false,materials:[]})
  const current = loadDeliveryTask(ctx,id)
  if (ctx.isClosing() || current.status !== 'review' || current.version !== task.version ||
      current.attempts.at(-1)?.requestId !== key || current.attempts.at(-2)?.stopRequested ||
      current.freezes.at(-1)?.id !== task.freezes.at(-1)?.id || ctx.canceling.has(id)) return
  await dispatch(key,preview.previewDigest,next.edit)
}
