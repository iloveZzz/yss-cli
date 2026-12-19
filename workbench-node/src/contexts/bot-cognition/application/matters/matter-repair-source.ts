import { isDeepStrictEqual } from 'node:util'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { currentTask, isolatedProof, isolatedReview } from '../../../../protocol/contracts/bot-channel-plan.js'
import { deliveryIdentity } from '../../../../protocol/contracts/bot-matter-experience.js'
import type { CandidateSnapshotRef, ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import type { IsolationRuntime } from './matter-runtime-ports.js'
import { checkHome } from './matter-home.js'
import { scanStructuredSecrets } from '../../domain/bot-memory-security.js'

type Reader = Pick<IsolationRuntime,'assertRecipient'|'mayShareFiles'> & { service: Pick<IsolationRuntime['service'],'require'> }
type Trees = BotDelegationService['trees']
type Files = ReturnType<Trees['frozen']>['files']
function unavailable(): never {
  throw new WorkbenchError('CONFLICT','无法核对修复所需的原版受测文件或读取权限，未切换到其他版本。',409)
}

export function priorCombination(runtime: Reader, m: ChannelMatter) {
  const source = m.repairSource
  if (!source) unavailable()
  const prior = runtime.service.require(source.matterId)
  const review = isolatedReview(prior)
  if (prior.id === m.id || prior.status !== 'completed' || prior.projectId !== m.projectId ||
      prior.conversationId !== m.conversationId || prior.channelId !== m.channelId ||
      !review || !isolatedProof(prior) || deliveryIdentity(prior) !== source.deliveryId ||
      prior.specSource?.specId !== m.specSource?.specId || prior.specSource?.version !== m.specSource?.version)
    unavailable()
  return { prior, review }
}

function original(runtime:Reader, trees:Trees, prior:ChannelMatter, ref:CandidateSnapshotRef) {
  const { projectId } = ref
  const writer = prior.plan?.steps.find(s => s.write && currentTask(prior,s)?.validation?.snapshot?.id === ref.id)
  const task = writer && currentTask(prior,writer)
  if (!writer || !task?.validation || !runtime.mayShareFiles(writer.assistantId,projectId,ref.allowedFiles)) unavailable()
  runtime.assertRecipient(prior,writer.assistantId,projectId)
  const { files, snapshotRef } = ref.sourceKind === 'baseline' ? trees.frozenBaseline(task)
    : trees.frozen(task.id,task.validation.digest,task.upstreamSnapshotIds ?? [])
  if (!isDeepStrictEqual(snapshotRef,ref) || files.length !== (ref.candidateFiles ?? ref.allowedFiles).length ||
      files.some(f => !ref.allowedFiles.includes(f.path)) || sha256(JSON.stringify(files)) !== ref.contentDigest ||
      !scanStructuredSecrets('candidate-input',JSON.stringify(files)).clean) unavailable()
  return { ref, files, author: writer.assistantId, checks:task.validation.checks }
}

// A project can be carried through multiple repairs. Each file must still
// resolve to an accepted, readable original, including any deletion.
export function previousCandidate(runtime:Reader, trees:Trees, m:ChannelMatter,
    actor:string, projectId:string, retained?:CandidateSnapshotRef) {
  const step = m.plan?.steps.find(s => s.assistantId === actor)
  const dependency = step && m.plan?.steps.find(s => step.needs.includes(s.key) && s.write && s.projectId === projectId)
  if (!step || !checkHome(m,projectId) || (retained
    ? !step.independent || !m.repairSource?.retained.some(ref => isDeepStrictEqual(ref,retained))
    : !dependency && !(step.write && step.projectId === projectId))) unavailable()
  runtime.assertRecipient(m,actor,step.projectId)
  const seen = new Set([m.id])
  const files = new Map<string,Files[number]>()
  let latest:ReturnType<typeof original> | undefined
  let source = m
  let expected = retained
  while (source.repairSource) {
    const { prior, review } = priorCombination(runtime,source)
    if (seen.has(prior.id)) unavailable()
    seen.add(prior.id)
    const ref = review.inputs.find(r => r.projectId === projectId)
    if (!ref || ref.stale || (expected && !isDeepStrictEqual(ref,expected)) ||
        latest && latest.ref.baseline !== ref.baseline || !runtime.mayShareFiles(actor,projectId,ref.allowedFiles))
      unavailable()
    source = prior
    expected = prior.repairSource?.retained.find(r => isDeepStrictEqual(r,ref))
    if (expected) continue
    const revision = original(runtime,trees,prior,ref)
    latest ??= revision
    for (const file of revision.files) if (!files.has(file.path)) files.set(file.path,file)
    if (ref.sourceKind === 'baseline') break
  }
  if (!latest || expected) unavailable()
  return { ...latest,files:[...files.values()] }
}

// The independent reader and the actual verifier see the identical overlay.
// Unchanged files retain their original provenance. They grant no new writes.
export function deliveryFiles(runtime:Reader, trees:Trees, m:ChannelMatter, actor:string, ref:CandidateSnapshotRef, files:Files) {
  if (!m.repairSource || ref.sourceKind === 'baseline') return { files }
  const prior = previousCandidate(runtime,trees,m,actor,ref.projectId)
  if (prior.ref.baseline !== ref.baseline) unavailable()
  const changed = new Set(files.map(f => f.path))
  const remaining = prior.files.filter(f => !changed.has(f.path))
  if (!remaining.length) return { files }
  const writer = m.plan?.steps.find(s => s.write && s.projectId === ref.projectId)
  const paths = remaining.map(f => f.path)
  if (!writer || !runtime.mayShareFiles(writer.assistantId,ref.projectId,paths)) unavailable()
  return { files:[...files,...remaining],inherited:{ deliveryId:m.repairSource.deliveryId,snapshotId:prior.ref.id,paths } }
}
