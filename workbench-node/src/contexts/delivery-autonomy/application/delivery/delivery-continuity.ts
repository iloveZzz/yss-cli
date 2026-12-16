import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { WorkbenchStore } from '../../../../store.js'
import {
  readCandidateFileComparison, type CandidateFileChange, type DeliveryCandidate,
} from '../../../execution-sandbox/index.js'
import { isUpstreamSatisfied } from '../../domain/coordinator-state-machine.js'
import { COORDINATOR_MANDATE_KIND, type CoordinatorMandateRecord } from '../../infrastructure/bot-coordinator-mandate.js'
import { DeliveryRepository, MandateRepository } from '../../infrastructure/delivery-autonomy-repositories.js'
import type { StoredMandate } from '../bot-mandate-types.js'
import {
  asDeliveryTask, currentScope, DELIVERY_FROZEN_KIND, DELIVERY_TASK_KIND, frozenDigest,
  type DeliveryWindow, type StoredDeliveryTask, type StoredFrozenSnapshot,
} from '../bot-delivery-types.js'

function pause(reason: string): never {
  throw new WorkbenchError('CONFLICT', reason, 409)
}

export function continuationNote(window?: DeliveryWindow) {
  if (!window || (!window.paused.length && !window.paths?.length)) return ''
  return [
    '本次操作仅限已核实独立的范围。历史目标、旧会话和备注不得扩大下列范围。',
    '继续验收项 ' + window.items.join('、'),
    ...(window.paused.length ? ['暂停原条件下的操作 ' + window.paused.join('、')] : []),
    ...(window.paths?.length ? ['仅在原授权内修改 ' + window.paths.join('、') + '。指定行段不得改变行数。'] : []),
  ].join('\n')
}

type WriteTarget = { path: string, currentDigest: string | null, proposedText?: () => string }

/** Enforce a narrower range against the actual bytes, independently of the model's intent.
 * Stable line coordinates are required. Inserting/deleting a line or editing a binary file
 * cannot be proven independent using a line-range declaration. */
export async function checkIsolatedPath(
  candidate: DeliveryCandidate, paths: readonly string[], file: CandidateFileChange | WriteTarget,
) {
  const path = file.path
  const allowed = (rel: string) => paths.some(p => !p.includes('#L') && (p === rel || rel.startsWith(p + '/')))
  if (allowed(path) && (!('previousPath' in file) || !file.previousPath || allowed(file.previousPath))) return
  const ranges = paths.flatMap(p => {
    const match = /^(.+)#L([1-9]\d*)-L([1-9]\d*)$/.exec(p)
    return match && match[1] === path ? [{ start: Number(match[2]), end: Number(match[3]) }] : []
  })
  if (!ranges.length || ('kind' in file && (file.kind !== 'modified' || file.beforeMode !== file.afterMode))) {
    pause(`操作超出当前可独立续办范围：${path}。`)
  }
  const { baseText, currentText, binary } = await readCandidateFileComparison(candidate, path)
  if (binary || baseText === null || currentText === null || baseText.includes('\uFFFD')) {
    pause(`无法核对 ${path} 原行段，暂停该操作。`)
  }
  const proposed = 'currentDigest' in file ? file.proposedText?.() : currentText
  if (!proposed || proposed.includes('\0') || ('currentDigest' in file && file.currentDigest !== sha256(currentText))) {
    pause(`无法确认 ${path} 的完整改动范围。`)
  }
  const baseline = baseText.split('\n'), current = currentText.split('\n'), after = proposed.split('\n')
  const before = 'currentDigest' in file ? current : baseline
  if (baseline.length !== current.length || before.length !== after.length ||
      before.some((line, i) => line !== after[i] && !ranges.some(range => i + 1 >= range.start && i + 1 <= range.end))) {
    pause(`${path} 改动涉及暂停行段或原行号已变化，须先核对改动。`)
  }
}

type MandateRef = Pick<StoredMandate, 'id' | 'coordinatorId' | 'upstreamFreezeSummaries'>

/** Re-read durable DAG state at every boundary, including direct requests outside the queue.
 * The set of actual transitive inputs is captured with the freeze, never inferred at upload. */
export function deliveryInputs(
  store: WorkbenchStore, task: StoredDeliveryTask, mandate?: MandateRef, frozen?: StoredFrozenSnapshot,
): Pick<StoredFrozenSnapshot, 'inputs' | 'dependencyDigest'> {
  const parents = (new MandateRepository(store).list(COORDINATOR_MANDATE_KIND) as unknown as CoordinatorMandateRecord[])
    .filter(rec => !rec.supersededBy && rec.children.some(c => c.deliveryId === task.id))
  if (parents.length > 1) pause('交付任务存在多份有效跨仓委托，无法核实原依赖。')
  const rec = parents[0]
  if (!rec) {
    if (mandate?.upstreamFreezeSummaries?.length || frozen?.dependencyDigest) pause('原上游交付依赖无法核对。')
    return { inputs: [] }
  }
  const child = rec.children.find(c => c.deliveryId === task.id)!
  if (rec.specId !== task.source.specId || child.projectId !== currentScope(task).implement.projectId ||
      (child.teamBinding?.mode === 'teamBound' && child.teamBinding.bindingId !== task.teamBinding?.bindingId) ||
      ['revoked', 'superseded'].includes(rec.status) ||
      ['paused', 'failedOrSuspended', 'upstreamChanged', 'blockedByDependency', 'revoked', 'revoking', 'revoking_paused'].includes(child.status)) {
    pause(child.suspendedReason || '跨仓委托已暂停、撤权或与原绑定不符。')
  }
  if (frozen && (!isUpstreamSatisfied(child.status) || child.frozenVersionId !== frozen.version.id ||
      child.frozenOid !== frozen.losslessTreeOid)) pause('本次上报与跨仓委托最新冻结版本不符。')
  if (mandate && (mandate.coordinatorId !== rec.id || child.status !== 'running' || (child.activeMandateId && child.activeMandateId !== mandate.id) ||
      (child.dependsOn.length !== (mandate.upstreamFreezeSummaries?.length ?? 0)))) {
    pause('原跨仓委托已变化，禁止沿用旧动作。')
  }
  const inputs: NonNullable<StoredFrozenSnapshot['inputs']> = []
  const deliveries = new DeliveryRepository(store)
  const dependencies = new Map<string, string[]>()
  const pending = new Set(child.dependsOn)
  let complete = true
  for (const id of pending) {
    const up = rec.children.find(row => row.projectId === id)
    if (!up || up.status !== 'frozen' || !up.deliveryId || !up.frozenVersionId || !up.frozenOid) {
      pause(`依赖工程 ${id} 尚无可复核的冻结版本。`)
    }
    if (mandate && child.dependsOn.includes(id) && !mandate.upstreamFreezeSummaries?.some(row =>
      row.projectId === id && row.frozenVersionId === up.frozenVersionId && row.frozenOid === up.frozenOid)) {
      pause(`上游工程 ${id} 已重新冻结，原委托须复核。`)
    }
    const source = asDeliveryTask(deliveries.find(DELIVERY_TASK_KIND, up.deliveryId))
    const snapshot = deliveries.find(DELIVERY_FROZEN_KIND, up.frozenVersionId) as StoredFrozenSnapshot | null
    if (!source || !snapshot || snapshot.version.id !== up.frozenVersionId || snapshot.deliveryId !== source.id ||
        source.freezes.at(-1)?.id !== up.frozenVersionId || source.freezes.at(-1)?.digest !== snapshot.version.digest ||
        (source.freezes.at(-1)?.format === 2 && (snapshot.version.format !== 2 || frozenDigest(snapshot) !== snapshot.version.digest)) ||
        snapshot.losslessTreeOid !== up.frozenOid || currentScope(source).implement.projectId !== id ||
        snapshot.proofVersion !== 1 || !snapshot.verifierRuns?.length || !snapshot.worktreeDigest || source.status === 'returned' ||
        currentScope(source).revision !== snapshot.version.revision ||
        source.status === 'canceled' || source.status === 'canceling' || source.status === 'stopPending') {
      pause(`上游工程 ${id} 的实际冻结材料缺失或已变化。`)
    }
    dependencies.set(id, [snapshot.version.id, snapshot.version.digest, up.frozenOid])
    const repository = source.teamBinding?.repository
    if (repository && source.teamBinding?.mode === 'teamBound' && source.teamBinding.roundId === task.teamBinding?.roundId &&
        source.teamBinding.projectId === task.teamBinding?.projectId && source.teamBinding.bindingId === snapshot.teamBindingId) {
      inputs.push({ repository, version: snapshot.version.digest })
    } else {
      complete = false
    }
    for (const parent of up.dependsOn) pending.add(parent)
  }
  const dependencyDigest = sha256(JSON.stringify([rec.familyId, [...dependencies].sort()]))
  if (frozen && frozen.dependencyDigest !== dependencyDigest && (dependencies.size || frozen.dependencyDigest)) {
    pause('当前上游工程组合与原冻结记录不一致，请重新核对。')
  }
  return { dependencyDigest, ...(complete && { inputs }) }
}
