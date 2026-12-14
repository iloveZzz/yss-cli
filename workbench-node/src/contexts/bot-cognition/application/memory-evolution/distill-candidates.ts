import { newId } from '../../../../store.js'
import { computeSuppressionFingerprint, detectLiveWorkStatePollution } from '../../domain/bot-memory-security.js'
import { canUseMemory, isActiveFact, sameProject, type MemorySource } from '../../domain/memory-policy.js'
import { parseBotAssistantOptions, validateBotMemoryText } from '../admin/local-bots-admin.js'
import { cleanMaterial } from './evolution-guard.js'
import { distillModelOutputSchema, MAX_DISTILL_CANDIDATES, type DistillServiceDeps, type StoredDistillRun } from './types.js'
import type { DistillSource } from './distill-source.js'

const candidateSchema = distillModelOutputSchema.shape.candidates.unwrap().element

export function coverageNotice(src: DistillSource) {
  const { total, omitted, partial } = src.material.coverage
  const prefix = src.degradedPersonalOnly ? '当前对该项目仅具只读权，已跳过项目共享事实提炼。' : ''
  const skipped = src.material.excluded
  const breakdown = skipped ? [
    skipped.otherModel && '其他模型 ' + skipped.otherModel + ' 轮',
    skipped.unknown && '来源不明 ' + skipped.unknown + ' 轮',
    skipped.obsolete && '失效决定或冲突 ' + skipped.obsolete + ' 轮',
  ].filter(Boolean).join('、') : ''
  const scope = src.material.userOnly ? '仅使用原模型处理的用户原话及有效决定，已排除助手复述。' : ''
  return prefix + scope + (breakdown ? '跳过' + breakdown + '。' : '') + '共 ' + total + ' 项来源，覆盖 ' + (total - omitted) + ' 项（含 ' + partial + ' 项摘录），省略 ' + omitted + ' 项。'
}

// Called only inside the same SQLite transaction as the final run record.
export function writeDistillCandidates(
  deps: DistillServiceDeps, run: StoredDistillRun, src: DistillSource, candidates: unknown[],
): StoredDistillRun {
  const { assistantId, projectId } = src
  const rawOptions = src.allowPersonal && assistantId ? deps.directoryRepo.collection('botAssistantOptions').findByIdForWrite(assistantId) : null
  const opts = parseBotAssistantOptions(rawOptions)
  const facts = src.allowProjectFact && projectId ? deps.memoryFacts.getProjectFacts(projectId).doc.facts : []
  const personal = new Map(opts.memories.filter(m => typeof m.text === 'string' &&
    (canUseMemory(m, projectId) || (m.state === 'candidate' && !m.archived && sameProject(m.projectId, projectId))))
    .map(m => [computeSuppressionFingerprint(String(m.text)), m]))
  const existingFacts = new Set(facts.filter(f => isActiveFact(f) || (f.state === 'candidate' && !f.archived))
    .map(f => computeSuppressionFingerprint(f.text)))
  let changed = false
  let skippedDuplicateCount = 0
  let skippedLiveStateCount = 0
  let invalidSourceCount = 0
  let blockedSecretCount = src.material.blocked
  const createdCandidateIds: string[] = []
  const now = new Date().toISOString()
  const conversationId = run.targetKind === 'conversation' ? run.targetId : null
  for (const raw of candidates.slice(0, 16)) {
    if (createdCandidateIds.length >= MAX_DISTILL_CANDIDATES) break
    if (!cleanMaterial(raw)) { blockedSecretCount++; continue }
    const parsed = candidateSchema.safeParse(raw)
    if (!parsed.success) { invalidSourceCount++; continue }
    const cand = parsed.data
    if (cand.layer === 'personal' ? !src.allowPersonal || !assistantId : !src.allowProjectFact || !projectId) continue
    if (cand.layer === 'project_fact' && (cand.category === 'preference' || cand.category === 'correction')) continue
    const refs = [...new Set(cand.sourceNumbers)].map(number => src.material.references.get(number))
    if (!refs.every((r): r is MemorySource => !!r)) { invalidSourceCount++; continue }
    if (!cleanMaterial(refs)) { blockedSecretCount++; continue }
    if (cand.experience && (cand.layer !== 'project_fact' || !cleanMaterial(cand.experience))) {
      blockedSecretCount++
      continue
    }
    const { text, topic, aliases, pathPrefixes } = cand
    const transientFormat = /只(?:答|输出|回答|回复)|不(?:要|得)?调用工具|禁止调用工具/
    const durable = /长期|固定|一直|以后|后续|今后|总是|始终|偏好|习惯|每次|记住|默认|约定/
    const oneOff = cand.layer === 'personal' && refs.every(ref =>
      transientFormat.test(ref.excerpt ?? '') && !durable.test(ref.excerpt ?? ''))
    if (oneOff || [text, topic, ...aliases ?? [], ...pathPrefixes ?? []].some(value => detectLiveWorkStatePollution(value)) ||
        /本次|这次|本轮|临时|仅一次|例外|暂时|不要记住|别记住/.test(text) ||
        refs.some(ref => /(?:仅限|只限|只在|仅|只)(?:本次|这次|本轮|今天)|临时例外|这次例外|不要记住|别记住/.test(ref.excerpt ?? ''))) {
      skippedLiveStateCount++
      continue
    }
    const fp = computeSuppressionFingerprint(text)
    if (cand.layer === 'personal' && assistantId) {
      try { validateBotMemoryText(text) } catch { blockedSecretCount++; continue }
      const match = personal.get(fp)
      if (match || deps.memoryFacts.isSuppressed('personal', assistantId, text)) {
        // Never revise a confirmed rule or broaden a pending proposal's scope.
        if (match?.state === 'candidate' && !match.locked && !match.legacy && match.scope === (projectId ? 'project' : undefined) &&
            match.reviewStatus === 'pending' && match.lifecycleStatus === 'active') {
          const prior = Array.isArray(match.sourceRefs) ? match.sourceRefs as MemorySource[] : []
          const extra = refs.filter(r => !prior.some(p => p.kind === r.kind && p.id === r.id))
          if (extra.length) {
            match.sourceRefs = [...prior, ...extra]
            match.revision = Number(match.revision ?? 0) + 1
            match.updatedAt = now
            changed = true
          }
        }
        skippedDuplicateCount++
        continue
      }
      const id = 'learn-' + newId().slice(0, 12)
      const item = {
        id, text, topic, aliases, pathPrefixes, pinned: true, locked: false, archived: false,
        scope: projectId ? 'project' : undefined, projectId, reviewStatus: 'pending', lifecycleStatus: 'active',
        category: cand.category ?? 'preference', revision: 1, state: 'candidate', conversationId,
        roundId: refs[0]!.roundId ?? null, sourceRefs: refs, sourceExcerpt: refs[0]!.excerpt ?? null, updatedAt: now,
      }
      opts.memories.push(item)
      personal.set(fp, item)
      changed = true
      createdCandidateIds.push(id)
    } else if (cand.layer === 'project_fact' && projectId) {
      if (existingFacts.has(fp) || deps.memoryFacts.isSuppressed('project_fact', projectId, text)) {
        skippedDuplicateCount++
        continue
      }
      const candidate = deps.memoryFacts.proposeCandidateFact(projectId, {
        text, topic, aliases, pathPrefixes, experience:cand.experience, sourceConversationId: conversationId,
        sourceReviewId: run.targetKind === 'cognitive_review' ? run.targetId : null, sourceRefs: refs,
      }, true)
      existingFacts.add(fp)
      createdCandidateIds.push(candidate.id)
    }
  }
  if (changed && assistantId) deps.directoryRepo.collection('botAssistantOptions').writeInTx(assistantId,
    { ...rawOptions, ...opts, revision: opts.revision + 1 })
  const generatedCount = createdCandidateIds.length
  const notice = coverageNotice(src) + '已生成 ' + generatedCount + ' 条待审候选，跳过 ' + skippedDuplicateCount +
    ' 条重复或近期拒绝项、' + skippedLiveStateCount + ' 条临时工作状态，阻断 ' + blockedSecretCount +
    ' 项敏感内容、' + invalidSourceCount + ' 条来源或格式无效的候选。'
  return { ...run, status: generatedCount ? 'proposalPending' : 'filteredEmpty', generatedCount, notice,
    skippedDuplicateCount, skippedLiveStateCount, invalidSourceCount, blockedSecretCount, createdCandidateIds, updatedAt: now }
}
