import { currentTask, isolatedReview } from '../../../../protocol/contracts/bot-channel-plan.js'
import type { ChannelMatter } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { changeVersion } from './matter-actions.js'
import { checkStart, conflict, log, scopeCovers } from './matter-state.js'

// Pin loss is permanent for the old attempt. A later re-approval must not revive
// the withdrawn inputs. Takeover and temporary holds only pause access.
export function markChangedInputs(row: MatterRecord) {
  if (!row.plan || !row.tasks.some(t => t.validation?.snapshot)) return
  const live = new Set(row.repairSource?.retained.filter(r => !r.stale).map(r => r.id) ?? [])
  for (const step of row.plan.steps) {
    const t = currentTask(row, step)
    const ref = t?.validation?.snapshot
    if (!t || !ref || ref.stale) continue
    const grants = row.scopes.filter(s => s.status !== 'pending' && s.assistantId === step.assistantId &&
      s.projectId === ref.projectId)
    if (step.projectChanged || !t.validation?.verified || t.validation.failed || ref.sourceAttempt !== t.attempt ||
        row.revokedRecipientIds?.includes(step.assistantId) ||
        !(ref.candidateFiles ?? ref.allowedFiles).every(path => {
          const grant = grants.findLast(s => scopeCovers(s.scope,path))
          return grant?.status === 'approved' && !grant.withdrawnAt
        })) ref.stale = true
    else live.add(ref.id)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const t of row.tasks) {
      const ref = t.validation?.snapshot
      if (ref && !ref.stale && ref.upstreamSnapshotIds.some(pin => !live.has(pin))) {
        ref.stale = true
        live.delete(ref.id)
        changed = true
      }
    }
  }
  for (const e of row.evidence) {
    if (!e.combination || e.stale || e.combination.snapshots.every(id => live.has(id))) continue
    e.stale = true
    const check = row.checks.find(c => c.evidenceId === e.id)
    if (check) {
      check.status = 'stale'
      check.reason = '原候选已变化或撤权，须在新组合独立复验。'
    }
  }
}

export function bindBaseline(row: MatterRecord, at: string, version: number, validation: NonNullable<ChannelMatter['tasks'][number]['validation']>) {
  const ref = validation.snapshot
  const step = row.plan?.steps.find(s => s.write && s.projectId === ref?.projectId)
  const task = step && currentTask(row,step)
  checkStart(row,true)
  if (row.version !== version || !ref || !task?.readOnly || !row.isolation?.verifying ||
      !row.isolation.reuseProjectIds?.includes(ref.projectId) || row.isolation.suspended || row.isolation.revokedAt ||
      Date.parse(row.isolation.expiresAt) <= Date.parse(at) || ref.sourceTaskId !== task.id || task.attempt !== ref.sourceAttempt)
    conflict('复用分工或授权已变化，未采纳旧版。')
  task.candidate = 'reused'
  task.validation = validation
  log(row,at,'baseline','已复用 ' + ref.projectId + ' 分支 ' + ref.baseline + ' 的 ' + ref.allowedFiles.length + ' 个文件，未派发修改。')
}

export function bindCombination(row: MatterRecord, at: string, version: number, evidence: ChannelMatter['evidence']) {
  const review = isolatedReview(row)
  if (!review || row.version !== version || row.isolation?.suspended || row.isolation?.revokedAt ||
      !row.isolation?.verifying || Date.parse(row.isolation.expiresAt) <= Date.parse(at) ||
      row.takenOver || row.readOnly || row.proposedGoal || row.sourceChange || row.writeHolds?.length || !evidence.length)
    conflict('本次验证的工程、状态或授权已变化，未采纳迟到的结果。')
  checkStart(row,true)
  for (const proof of evidence) {
    const c = row.checks.find(c => c.id === proof.checkId)
    if (!c || !proof.combination || proof.expected !== c.expected || proof.jobId !== review.task.jobId ||
        proof.assistantId !== review.reviewer.assistantId || proof.combination.specDigest !== row.specSource?.version ||
        proof.combination.snapshots.join() !== review.inputs.map(x => x.id).join()) conflict('组合实测与原验收或独立分工不一致。')
    for (const [project, value] of Object.entries(proof.versions)) changeVersion(row, project, value)
    c.evidenceId = proof.id
    c.status = proof.passed ? 'passed' : 'failed'
    c.reason = proof.passed ? null : proof.actual
    row.evidence.push(proof)
  }
  log(row,at,'combination','独立组合实测 ' + evidence.length + ' 项，未通过 ' + evidence.filter(e => !e.passed).length + ' 项。')
}
